//! The self-learning up/down model (Dec 10, owner: "build the model so it learns every second and improves its own
//! ability to predict up or down"). A logistic model that starts as Kalshi's price: P(up) = sigmoid(w0 * logit(mid) +
//! sum of w_i * x_i), with w0 = 1 and every other weight 0, so on day one it is the market. Every second from 14 to 1
//! minutes left it records the market mid and the live order flow (Coinbase order book imbalance and order flow,
//! taker flow on Coinbase, Kraken, Bitstamp, Gemini, Hyperliquid and Kalshi, Kalshi's book, the perpetual's premium,
//! ETH flow). When the window settles it learns from all of that window's seconds at once: one gradient step on their
//! mean, so 800 near-identical seconds count as one outcome, not 800. Each step also pulls the weights back toward the
//! market (L2 toward the prior) and the weights are clipped. Before learning a window it scores it, model against
//! market, so its record is out of sample. Weights are saved to disk after every window.
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const FEATURES: &[&str] = &[
    "cb_imb10", "cb_imb25", "cb_imb50", "kraken_imb25", "bitstamp_imb25", "cb_ofi10", "cb_ofi60", "cbm_flow60",
    "cbm_flow300", "kraken_flow60", "bitstamp_flow60", "gemini_flow60", "hl_flow60", "kalshi_flow60", "k_book",
    "hl_premium", "eth_flow60", "hl_lead_bps", "basket_lead_bps", "time_frac",
];
const N: usize = 20;
const OLD_N: usize = 17;
const LEARN_RATE: f64 = 0.1;
const PULL_TO_MARKET: f64 = 0.05;
const MAX_WEIGHT: f64 = 3.0;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Learner {
    pub w_market: f64,
    pub w: Vec<f64>,
    pub windows: u64,
    /// Summed log loss over the seconds of the windows scored before learning them, the model's and the market's.
    pub loss_model: f64,
    pub loss_market: f64,
    /// Calls (P >= 50% matched the outcome) per scored second, model and market.
    pub right_model: f64,
    pub right_market: f64,
    pub seconds: f64,
}

impl Default for Learner {
    fn default() -> Self {
        Self { w_market: 1.0, w: vec![0.0; N], windows: 0, loss_model: 0.0, loss_market: 0.0, right_model: 0.0, right_market: 0.0, seconds: 0.0 }
    }
}

/// One second: the market's log-odds and the flow features.
#[derive(Clone, Debug)]
pub struct Sample {
    pub logit_mid: f64,
    pub x: [f64; N],
    pub secs_left: f64,
}

fn sigmoid(z: f64) -> f64 {
    1.0 / (1.0 + (-z).exp())
}

fn ratio(f: &Value, net: &str, vol: &str) -> f64 {
    match (f[net].as_f64(), f[vol].as_f64()) {
        (Some(n), Some(v)) if v > 0.0 => (n / v).clamp(-1.0, 1.0),
        _ => 0.0,
    }
}

/// The sample for this second from the YES mid and a heartbeat `features` object; None when the mid is missing.
pub fn sample(mid: f64, secs_left: f64, f: &Value) -> Option<Sample> {
    if !(mid > 0.0 && mid < 1.0) {
        return None;
    }
    let m = mid.clamp(0.02, 0.98);
    let g = |k: &str| f[k].as_f64().unwrap_or(0.0);
    let k_book = match (f["k_yes_depth5"].as_f64(), f["k_no_depth5"].as_f64()) {
        (Some(y), Some(n)) if y + n > 0.0 => (y - n) / (y + n),
        _ => 0.0,
    };
    let cb_px = f["cbm_px"].as_f64().filter(|p| *p > 0.0);
    let hl_lead_bps = match (f["hl_px"].as_f64().filter(|p| *p > 0.0), cb_px) {
        (Some(hl), Some(cb)) => (((hl - cb) / cb) * 10_000.0 / 10.0).tanh(),
        _ => 0.0,
    };
    let basket_lead_bps = match cb_px {
        Some(cb) => {
            let leads: Vec<f64> = ["kraken_px", "bitstamp_px", "gemini_px"].iter().filter_map(|k| f[*k].as_f64().filter(|p| *p > 0.0)).map(|p| (p - cb) / cb * 10_000.0).collect();
            if leads.is_empty() { 0.0 } else { (leads.iter().sum::<f64>() / leads.len() as f64 / 10.0).tanh() }
        }
        None => 0.0,
    };
    let time_frac = (secs_left / 900.0).clamp(0.0, 1.0) - 0.5;
    let x = [
        g("cb_imb10"),
        g("cb_imb25"),
        g("cb_imb50"),
        g("kraken_imb25"),
        g("bitstamp_imb25"),
        (g("cb_ofi10") / 5.0).tanh(),
        (g("cb_ofi60") / 15.0).tanh(),
        ratio(f, "cbm_net60", "cbm_vol60"),
        ratio(f, "cbm_net300", "cbm_vol300"),
        ratio(f, "kraken_net60", "kraken_vol60"),
        ratio(f, "bitstamp_net60", "bitstamp_vol60"),
        ratio(f, "gemini_net60", "gemini_vol60"),
        ratio(f, "hl_net60", "hl_vol60"),
        ratio(f, "kalshi_net60", "kalshi_vol60"),
        k_book,
        (g("hl_premium") * 2000.0).tanh(),
        ratio(f, "eth_net60", "eth_vol60"),
        hl_lead_bps,
        basket_lead_bps,
        time_frac,
    ];
    Some(Sample { logit_mid: (m / (1.0 - m)).ln(), x, secs_left })
}

impl Learner {
    pub fn load(path: &str) -> Self {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str::<Learner>(&s).ok())
            .and_then(|mut l| {
                // A file saved before the lead-lag and time features has 17 weights: keep them, new ones start at 0.
                if l.w.len() == OLD_N {
                    l.w.resize(N, 0.0);
                }
                (l.w.len() == N).then_some(l)
            })
            .unwrap_or_default()
    }

    pub fn save(&self, path: &str) {
        if let Ok(s) = serde_json::to_string_pretty(self) {
            let tmp = format!("{}.tmp", path);
            if std::fs::write(&tmp, s).is_ok() {
                let _ = std::fs::rename(&tmp, path);
            }
        }
    }

    /// The model's chance BTC settles at or above the strike.
    pub fn p_up(&self, s: &Sample) -> f64 {
        sigmoid(self.w_market * s.logit_mid + self.w.iter().zip(s.x.iter()).map(|(w, x)| w * x).sum::<f64>())
    }

    /// Score the window's seconds (out of sample), then take one step on their mean gradient.
    pub fn learn(&mut self, samples: &[Sample], up: bool) {
        if samples.is_empty() {
            return;
        }
        let y = if up { 1.0 } else { 0.0 };
        let mut w_sum = 0.0;
        let mut g_market = 0.0;
        let mut g = [0.0; N];
        for s in samples {
            let p = self.p_up(s).clamp(1e-6, 1.0 - 1e-6);
            let pm = sigmoid(s.logit_mid).clamp(1e-6, 1.0 - 1e-6);
            let ll = |p: f64| -(y * p.ln() + (1.0 - y) * (1.0 - p).ln());
            self.loss_model += ll(p);
            self.loss_market += ll(pm);
            self.right_model += ((p >= 0.5) == up) as u8 as f64;
            self.right_market += ((pm >= 0.5) == up) as u8 as f64;
            self.seconds += 1.0;
            let tf = (s.secs_left / 900.0).clamp(0.0, 1.0);
            let wt = 1.0 / (0.25 + tf);
            w_sum += wt;
            let err = (y - p) * wt;
            g_market += err * s.logit_mid;
            for i in 0..N {
                g[i] += err * s.x[i];
            }
        }
        g_market /= w_sum;
        for gi in g.iter_mut() {
            *gi /= w_sum;
        }
        self.w_market = (self.w_market + LEARN_RATE * (g_market - PULL_TO_MARKET * (self.w_market - 1.0))).clamp(0.5, 1.5);
        for i in 0..N {
            self.w[i] = (self.w[i] + LEARN_RATE * (g[i] - PULL_TO_MARKET * self.w[i])).clamp(-MAX_WEIGHT, MAX_WEIGHT);
        }
        self.windows += 1;
    }

    /// One line on how it is doing: windows learned, accuracy and log loss per second against the market's.
    pub fn summary(&self) -> String {
        if self.seconds == 0.0 {
            return "no windows learned yet; it is the market's price until it learns".to_string();
        }
        let top: Vec<String> = {
            let mut idx: Vec<usize> = (0..N).collect();
            idx.sort_by(|a, b| self.w[*b].abs().partial_cmp(&self.w[*a].abs()).unwrap());
            idx.iter().take(3).map(|i| format!("{} {:+.2}", FEATURES[*i], self.w[*i])).collect()
        };
        format!(
            "{} windows learned | right {:.1}% vs market {:.1}% | log loss {:.4} vs market {:.4} | market weight {:.2} | biggest: {}",
            self.windows,
            self.right_model / self.seconds * 100.0,
            self.right_market / self.seconds * 100.0,
            self.loss_model / self.seconds,
            self.loss_market / self.seconds,
            self.w_market,
            top.join(", ")
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn starts_as_the_market_and_learns_a_real_signal() {
        let mut l = Learner::default();
        let f = json!({"cb_imb10": 0.6, "cbm_net60": 2.0, "cbm_vol60": 4.0, "k_yes_depth5": 300.0, "k_no_depth5": 100.0});
        let s = sample(0.55, 450.0, &f).unwrap();
        assert!((l.p_up(&s) - 0.55).abs() < 1e-9);
        assert_eq!(s.x[0], 0.6);
        assert_eq!(s.x[7], 0.5);
        assert_eq!(s.x[14], 0.5);
        // Windows where the imbalance points the right way: the weight on it grows and the model beats the market.
        for i in 0..200 {
            let up = i % 2 == 0;
            let imb = if up { 0.5 } else { -0.5 };
            let secs: Vec<Sample> = (0..300).map(|_| sample(0.5, 450.0, &json!({"cb_imb10": imb})).unwrap()).collect();
            l.learn(&secs, up);
        }
        assert!(l.w[0] > 0.5, "{:?}", l.w);
        assert!(l.loss_model < l.loss_market);
        assert!(l.w.iter().skip(1).all(|w| w.abs() < 1e-9));
    }

    #[test]
    fn lead_lag_features() {
        let f = json!({"cbm_px": 100_000.0, "hl_px": 100_010.0, "kraken_px": 100_020.0, "bitstamp_px": 100_000.0, "gemini_px": 0.0});
        let s = sample(0.5, 900.0, &f).unwrap();
        assert!((s.x[17] - (1.0f64 / 10.0).tanh()).abs() < 1e-9, "{}", s.x[17]);
        // hl +1bp; kraken +2bps, bitstamp 0, gemini ignored (<=0): average +1bp
        assert!((s.x[18] - (1.0f64 / 10.0).tanh()).abs() < 1e-9, "{}", s.x[18]);
        assert!((s.x[19] - 0.5).abs() < 1e-9);
        let none = sample(0.5, 0.0, &json!({"hl_px": 100_010.0, "kraken_px": 100_020.0})).unwrap();
        assert_eq!((none.x[17], none.x[18]), (0.0, 0.0));
        assert!((none.x[19] + 0.5).abs() < 1e-9);
        assert!((sample(0.5, 5000.0, &json!({})).unwrap().x[19] - 0.5).abs() < 1e-9);
        assert_eq!(FEATURES.len(), N);
    }

    #[test]
    fn late_seconds_weigh_more_than_early_ones() {
        let f = json!({"cb_imb10": 0.5});
        let early = sample(0.5, 840.0, &f).unwrap();
        let late = sample(0.5, 60.0, &f).unwrap();
        let mut a = Learner::default();
        a.learn(&[early.clone(), late.clone()], true);
        // Unweighted mean gradient on w[0]: 0.5 * 0.5 * 0.5 = 0.125 per second; weighting renormalises by w_sum, so a
        // single-sample window gives the same step regardless of its weight.
        let mut b = Learner::default();
        b.learn(&[late.clone()], true);
        let mut c = Learner::default();
        c.learn(&[early.clone()], true);
        assert!((b.w[0] - c.w[0]).abs() < 1e-12);
        // Mixed window: opposite outcomes for early and late seconds; the late (heavier) one dominates the step.
        let early_down = Sample { x: { let mut x = early.x; x[0] = -0.5; x }, ..early.clone() };
        let mut d = Learner::default();
        d.learn(&[early_down, late.clone()], true);
        let mut e = Learner::default();
        e.learn(&[early.clone(), Sample { x: { let mut x = late.x; x[0] = -0.5; x }, ..late }], true);
        assert!(d.w[0] > e.w[0], "{} vs {}", d.w[0], e.w[0]);
    }

    #[test]
    fn noise_stays_near_the_market_and_it_saves() {
        let mut l = Learner::default();
        let mut seed = 7u64;
        let mut rnd = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((seed >> 33) as f64 / (1u64 << 31) as f64) * 2.0 - 1.0
        };
        for i in 0..300 {
            let imb = rnd();
            let up = (i * 7919) % 3 == 0;
            let secs: Vec<Sample> = (0..300).map(|_| sample(0.33, 450.0, &json!({"cb_imb10": imb})).unwrap()).collect();
            l.learn(&secs, up);
        }
        assert!(l.w[0].abs() < 0.3, "{:?}", l.w);
        let path = std::env::temp_dir().join("learner_test.json");
        let path = path.to_str().unwrap();
        l.save(path);
        // serde_json parses floats without exact round-tripping, so allow a last-digit difference.
        let back = Learner::load(path);
        assert_eq!((back.windows, back.w.len()), (l.windows, l.w.len()));
        assert!((back.w_market - l.w_market).abs() < 1e-12 && back.w.iter().zip(&l.w).all(|(a, b)| (a - b).abs() < 1e-12));
        assert!(l.summary().contains("300 windows"));
    }
}
