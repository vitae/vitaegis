//! Shadow-mode pricing upgrades for KXBTC15M: a multi-exchange BRTI proxy with per-feed health, an Asian-option fair
//! value for the settlement average, fee- and slippage-adjusted EV with a maker/taker choice, and a replay log that
//! scores the model against Kalshi's price (Brier) before anything is allowed to touch live orders. Pure functions;
//! the bot only logs their output unless a flag says otherwise.

use crate::guard::taker_fee;
use serde_json::Value;

/// Kalshi settles on the average of the last 60 one-second BRTI prints.
pub const SETTLE_PRINTS: i64 = 60;

#[derive(Debug, Clone, Copy)]
pub struct FeedQuote {
    pub name: &'static str,
    pub px: f64,
    pub age_ms: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct ProxyLimits {
    /// A feed older than this is left out of the proxy and reported stale.
    pub max_age_ms: i64,
    /// A feed this many dollars from the median of the fresh feeds is treated as an outlier.
    pub max_dev: f64,
    /// Fewest fresh feeds for the proxy to count as healthy.
    pub min_feeds: usize,
}

pub const DEFAULT_PROXY_LIMITS: ProxyLimits = ProxyLimits { max_age_ms: 2_000, max_dev: 75.0, min_feeds: 2 };

/// BRTI constituent weights are not public per tick; Coinbase and Kraken carry the most volume among those we can
/// reach, so they weigh more in the weighted proxy. The median ignores weights.
fn weight(name: &str) -> f64 {
    match name {
        "coinbase" => 3.0,
        "kraken" | "bitstamp" => 2.0,
        _ => 1.0,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Proxy {
    pub median: f64,
    pub weighted: f64,
    pub used: Vec<&'static str>,
    /// Feeds left out, and why: (name, age in ms or the dollar deviation as text).
    pub excluded: Vec<(&'static str, String)>,
    pub healthy: bool,
}

pub fn brti_proxy(feeds: &[FeedQuote], l: &ProxyLimits) -> Option<Proxy> {
    let mut excluded = Vec::new();
    let fresh: Vec<&FeedQuote> = feeds
        .iter()
        .filter(|f| {
            let ok = f.px > 0.0 && f.age_ms >= 0 && f.age_ms <= l.max_age_ms;
            if !ok {
                excluded.push((f.name, format!("{} ms old", f.age_ms)));
            }
            ok
        })
        .collect();
    if fresh.is_empty() {
        return None;
    }
    let rough = median(&fresh.iter().map(|f| f.px).collect::<Vec<_>>());
    let kept: Vec<&FeedQuote> = fresh
        .into_iter()
        .filter(|f| {
            let ok = (f.px - rough).abs() <= l.max_dev;
            if !ok {
                excluded.push((f.name, format!("${:+.0} from the median", f.px - rough)));
            }
            ok
        })
        .collect();
    if kept.is_empty() {
        return None;
    }
    let med = median(&kept.iter().map(|f| f.px).collect::<Vec<_>>());
    let (sw, sp) = kept.iter().fold((0.0, 0.0), |(w, p), f| (w + weight(f.name), p + weight(f.name) * f.px));
    Some(Proxy { median: med, weighted: sp / sw, used: kept.iter().map(|f| f.name).collect(), healthy: kept.len() >= l.min_feeds, excluded })
}

fn median(v: &[f64]) -> f64 {
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = s.len();
    if n % 2 == 1 { s[n / 2] } else { (s[n / 2 - 1] + s[n / 2]) / 2.0 }
}

/// Exponentially weighted variance of one-second dollar changes. `sigma()` is dollars per square-root second.
#[derive(Debug, Clone)]
pub struct Ewma {
    lambda: f64,
    var: Option<f64>,
    last: Option<(i64, f64)>,
}

impl Ewma {
    pub fn new(lambda: f64) -> Self {
        Self { lambda: lambda.clamp(0.5, 0.999), var: None, last: None }
    }
    /// Feed a price at a unix second; gaps are scaled to per-second variance.
    pub fn update(&mut self, ts: i64, px: f64) {
        if let Some((t0, p0)) = self.last {
            let dt = (ts - t0) as f64;
            if dt <= 0.0 {
                return;
            }
            let r2 = (px - p0).powi(2) / dt;
            self.var = Some(self.var.map_or(r2, |v| self.lambda * v + (1.0 - self.lambda) * r2));
        }
        self.last = Some((ts, px));
    }
    pub fn sigma(&self) -> Option<f64> {
        self.var.map(f64::sqrt)
    }
}

fn norm_cdf(x: f64) -> f64 {
    // Abramowitz-Stegun 7.1.26 via erf.
    let t = 1.0 / (1.0 + 0.327_591_1 * (x.abs() / std::f64::consts::SQRT_2));
    let y = 1.0 - (((((1.061_405_429 * t - 1.453_152_027) * t) + 1.421_413_741) * t - 0.284_496_736) * t + 0.254_829_592) * t * (-(x * x) / 2.0).exp();
    if x >= 0.0 { 0.5 * (1.0 + y) } else { 0.5 * (1.0 - y) }
}

/// Fair probability that the 60-second settlement average finishes at or above `strike`.
///
/// `known` are the 1 s BRTI prints already inside the settlement minute (oldest first). `secs_left` is the time to the
/// close, `spot` the current index estimate, `sigma` dollars per square-root second (random walk, no drift). The prints
/// still to come are `spot` plus a random walk; their sum has variance sigma^2 * sum over steps of (prints at or past
/// that step)^2, so a print now locked in contributes nothing and the sd falls to zero at the close.
pub fn asian_fair_yes(known: &[f64], secs_left: f64, spot: f64, sigma: f64, strike: f64) -> f64 {
    let known = &known[known.len().saturating_sub(SETTLE_PRINTS as usize)..];
    let n_known = known.len() as i64;
    let unknown = SETTLE_PRINTS - n_known;
    let known_sum: f64 = known.iter().sum();
    if unknown <= 0 {
        return if known_sum / SETTLE_PRINTS as f64 >= strike { 1.0 } else { 0.0 };
    }
    // Offsets (seconds ahead of now) of the unknown prints: the last `unknown` seconds before the close.
    let b = secs_left.round().max(unknown as f64) as i64;
    let a = b - unknown + 1;
    let mean = (known_sum + unknown as f64 * spot) / SETTLE_PRINTS as f64;
    let mut var_sum = 0.0;
    for j in 1..=b {
        let c = (b - a.max(j) + 1) as f64;
        var_sum += c * c;
    }
    let sd = sigma.max(0.0) * var_sum.sqrt() / SETTLE_PRINTS as f64;
    if sd < 0.01 {
        return if mean >= strike { 1.0 } else { 0.0 };
    }
    norm_cdf((mean - strike) / sd).clamp(0.0, 1.0)
}

#[derive(Debug, Clone, Copy)]
pub struct EvInputs {
    /// Model chance the side we buy wins.
    pub p_win: f64,
    pub bid: f64,
    pub ask: f64,
    /// Expected extra cents paid walking the book beyond the ask for our size (0 for a size the top level covers).
    pub slippage: f64,
    /// Chance a resting post-only order at bid + 1c fills before the signal decays.
    pub maker_fill_prob: f64,
    /// Maker fee per contract at the maker price; 0 until Kalshi lists KXBTC15M in its maker schedule.
    pub maker_fee_mult: f64,
    /// Spread at or above which a resting order is preferred.
    pub wide_spread: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Style {
    Taker,
    Maker,
    Skip,
}

#[derive(Debug, Clone, Copy)]
pub struct EntryPlan {
    pub style: Style,
    pub price: f64,
    /// Expected dollars per contract, after fees and slippage (maker: per order placed, so already times fill chance).
    pub ev: f64,
}

pub fn taker_ev(p_win: f64, ask: f64, slippage: f64) -> f64 {
    let px = ask + slippage;
    p_win - px - taker_fee(px.min(0.99))
}

pub fn maker_ev(p_win: f64, price: f64, fill_prob: f64, fee_mult: f64) -> f64 {
    fill_prob.clamp(0.0, 1.0) * (p_win - price - fee_mult * taker_fee(price))
}

/// Chooses between crossing the spread and resting a post-only bid one cent above the best bid. Resting wins when the
/// spread is wide and its expected value after the fill chance beats crossing.
pub fn entry_plan(i: &EvInputs) -> EntryPlan {
    let taker = taker_ev(i.p_win, i.ask, i.slippage);
    let maker_px = (i.bid + 0.01).min(i.ask - 0.01);
    let maker = if maker_px > 0.0 && maker_px < i.ask { maker_ev(i.p_win, maker_px, i.maker_fill_prob, i.maker_fee_mult) } else { f64::MIN };
    let wide = i.ask - i.bid >= i.wide_spread - 1e-9;
    if wide && maker > 0.0 && maker >= taker {
        EntryPlan { style: Style::Maker, price: maker_px, ev: maker }
    } else if taker > 0.0 {
        EntryPlan { style: Style::Taker, price: i.ask, ev: taker }
    } else {
        EntryPlan { style: Style::Skip, price: i.ask, ev: taker.max(maker.min(0.0)) }
    }
}

/// Running Brier scores of the model and of Kalshi's mid, on the same windows.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Brier {
    pub n: usize,
    pub model: f64,
    pub market: f64,
}

impl Brier {
    pub fn add(&mut self, p_model: f64, p_market: f64, yes: bool) {
        let y = if yes { 1.0 } else { 0.0 };
        self.n += 1;
        self.model += (p_model - y).powi(2);
        self.market += (p_market - y).powi(2);
    }
    pub fn model_score(&self) -> Option<f64> {
        (self.n > 0).then(|| self.model / self.n as f64)
    }
    pub fn market_score(&self) -> Option<f64> {
        (self.n > 0).then(|| self.market / self.n as f64)
    }
}

/// One closed window as the calibration report sees it: the last logged prediction at or past `at_secs_left`.
#[derive(Debug, Clone, PartialEq)]
pub struct Obs {
    pub ticker: String,
    pub ts: i64,
    pub p_model: f64,
    pub p_market: f64,
    pub yes: bool,
}

/// Pairs each window's last `tick` with at least `at_secs_left` seconds to go with its `outcome` line.
pub fn window_obs(text: &str, at_secs_left: f64) -> Vec<Obs> {
    use std::collections::HashMap;
    let mut best: HashMap<String, (f64, i64, f64, f64)> = HashMap::new();
    let mut outcomes: HashMap<String, bool> = HashMap::new();
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let Some(t) = v["ticker"].as_str() else { continue };
        match v["kind"].as_str() {
            Some("tick") => {
                let (Some(rem), Some(p), Some(m), Some(ts)) = (v["secs_left"].as_f64(), v["p_fair"].as_f64(), v["p_market"].as_f64(), v["ts"].as_i64()) else { continue };
                if rem < at_secs_left {
                    continue;
                }
                let e = best.entry(t.to_string()).or_insert((f64::MAX, ts, p, m));
                if rem < e.0 {
                    *e = (rem, ts, p, m);
                }
            }
            Some("outcome") => {
                if let Some(y) = v["yes"].as_bool() {
                    outcomes.insert(t.to_string(), y);
                }
            }
            _ => {}
        }
    }
    let mut out: Vec<Obs> = best.into_iter().filter_map(|(t, (_, ts, p, m))| outcomes.get(&t).map(|y| Obs { ticker: t, ts, p_model: p, p_market: m, yes: *y })).collect();
    out.sort_by_key(|o| o.ts);
    out
}

pub fn brier(obs: &[Obs]) -> Brier {
    let mut b = Brier::default();
    for o in obs {
        b.add(o.p_model, o.p_market, o.yes);
    }
    b
}

/// The later `holdout` share of windows by time, which a report treats as out of sample.
pub fn holdout(obs: &[Obs], share: f64) -> &[Obs] {
    let keep = ((obs.len() as f64) * share.clamp(0.0, 1.0)).round() as usize;
    &obs[obs.len() - keep.min(obs.len())..]
}

#[derive(Debug, Clone, PartialEq)]
pub struct Bucket {
    pub lo: f64,
    pub hi: f64,
    pub n: usize,
    pub mean_pred: f64,
    pub win_rate: f64,
}

/// Reliability table: windows grouped by predicted YES chance in `bins` equal steps, and the calibration error
/// (count-weighted mean of |predicted - actual| over buckets).
pub fn reliability(pairs: &[(f64, bool)], bins: usize) -> (Vec<Bucket>, f64) {
    let bins = bins.max(1);
    let mut acc = vec![(0usize, 0.0f64, 0usize); bins];
    for (p, y) in pairs {
        let i = ((p.clamp(0.0, 1.0) * bins as f64) as usize).min(bins - 1);
        acc[i].0 += 1;
        acc[i].1 += p;
        acc[i].2 += *y as usize;
    }
    let mut out = Vec::new();
    let (mut err, mut total) = (0.0, 0usize);
    for (i, (n, sp, w)) in acc.into_iter().enumerate() {
        if n == 0 {
            continue;
        }
        let (mp, wr) = (sp / n as f64, w as f64 / n as f64);
        err += n as f64 * (mp - wr).abs();
        total += n;
        out.push(Bucket { lo: i as f64 / bins as f64, hi: (i + 1) as f64 / bins as f64, n, mean_pred: mp, win_rate: wr });
    }
    (out, if total > 0 { err / total as f64 } else { 0.0 })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn q(name: &'static str, px: f64, age_ms: i64) -> FeedQuote {
        FeedQuote { name, px, age_ms }
    }

    #[test]
    fn the_proxy_drops_stale_and_outlier_feeds() {
        let p = brti_proxy(&[q("coinbase", 100_000.0, 100), q("kraken", 100_010.0, 300), q("bitstamp", 100_020.0, 50), q("gemini", 100_000.0, 5_000), q("hl", 100_500.0, 10)], &DEFAULT_PROXY_LIMITS).unwrap();
        assert_eq!(p.median, 100_010.0);
        assert_eq!(p.used, vec!["coinbase", "kraken", "bitstamp"]);
        assert_eq!(p.excluded.len(), 2);
        assert!(p.healthy);
        assert!(p.weighted > 100_000.0 && p.weighted < 100_020.0);
    }

    #[test]
    fn one_fresh_feed_is_not_healthy_and_none_is_no_proxy() {
        let p = brti_proxy(&[q("coinbase", 100_000.0, 100), q("kraken", 100_000.0, 9_000)], &DEFAULT_PROXY_LIMITS).unwrap();
        assert!(!p.healthy);
        assert!(brti_proxy(&[q("coinbase", 1.0, 9_000)], &DEFAULT_PROXY_LIMITS).is_none());
    }

    #[test]
    fn ewma_tracks_recent_volatility() {
        let mut e = Ewma::new(0.9);
        for i in 0..60 {
            e.update(i, 100.0 + if i % 2 == 0 { 0.0 } else { 1.0 });
        }
        let calm = e.sigma().unwrap();
        for i in 60..90 {
            e.update(i, 100.0 + if i % 2 == 0 { 0.0 } else { 10.0 });
        }
        assert!(calm < 1.1 && e.sigma().unwrap() > 5.0 * calm);
    }

    #[test]
    fn fair_value_is_a_coin_flip_at_the_strike_and_certain_when_locked() {
        let p = asian_fair_yes(&[], 600.0, 100_000.0, 5.0, 100_000.0);
        assert!((p - 0.5).abs() < 0.01, "{p}");
        let locked = vec![100_050.0; 60];
        assert_eq!(asian_fair_yes(&locked, 0.0, 100_000.0, 5.0, 100_000.0), 1.0);
        assert_eq!(asian_fair_yes(&locked, 0.0, 100_000.0, 5.0, 100_100.0), 0.0);
    }

    #[test]
    fn known_prints_shrink_the_uncertainty() {
        let strike = 100_000.0;
        let spot = 100_020.0;
        let early = asian_fair_yes(&[], 60.0, spot, 5.0, strike);
        let known = vec![100_020.0; 40];
        let late = asian_fair_yes(&known, 20.0, spot, 5.0, strike);
        assert!(late > early && late > 0.99, "{early} {late}");
        let below = asian_fair_yes(&known, 20.0, spot, 5.0, 100_040.0);
        assert!(below < 0.02, "{below}");
    }

    #[test]
    fn more_volatility_pulls_the_probability_toward_a_half() {
        let calm = asian_fair_yes(&[], 300.0, 100_050.0, 2.0, 100_000.0);
        let wild = asian_fair_yes(&[], 300.0, 100_050.0, 8.0, 100_000.0);
        assert!(calm > wild && wild > 0.5);
    }

    #[test]
    fn taker_ev_charges_the_fee_and_slippage() {
        let ev = taker_ev(0.90, 0.80, 0.0);
        assert!((ev - (0.10 - 0.07 * 0.8 * 0.2)).abs() < 1e-12);
        assert!(taker_ev(0.90, 0.80, 0.02) < ev);
        assert!(taker_ev(0.80, 0.80, 0.0) < 0.0);
    }

    #[test]
    fn wide_spreads_prefer_a_resting_bid_and_tight_ones_cross() {
        let base = EvInputs { p_win: 0.90, bid: 0.70, ask: 0.76, slippage: 0.0, maker_fill_prob: 0.8, maker_fee_mult: 0.0, wide_spread: 0.03 };
        let wide = entry_plan(&base);
        assert_eq!(wide.style, Style::Maker);
        assert!((wide.price - 0.71).abs() < 1e-9);
        let tight = entry_plan(&EvInputs { bid: 0.75, ask: 0.76, ..base });
        assert_eq!(tight.style, Style::Taker);
        let none = entry_plan(&EvInputs { p_win: 0.70, ..base });
        assert_eq!(none.style, Style::Skip);
    }

    #[test]
    fn replay_scoring_compares_model_and_market_on_windows() {
        let mut log = String::new();
        for (i, (t, p, m, y)) in [("A", 0.9, 0.6, true), ("B", 0.1, 0.5, false), ("C", 0.8, 0.8, false)].into_iter().enumerate() {
            log += &json!({ "kind": "tick", "ticker": t, "ts": 1000 + i as i64, "secs_left": 100.0, "p_fair": p, "p_market": m }).to_string();
            log.push('\n');
            log += &json!({ "kind": "tick", "ticker": t, "ts": 900, "secs_left": 200.0, "p_fair": 0.5, "p_market": 0.5 }).to_string();
            log.push('\n');
            log += &json!({ "kind": "outcome", "ticker": t, "yes": y }).to_string();
            log.push('\n');
        }
        let obs = window_obs(&log, 30.0);
        let b = brier(&obs);
        assert_eq!(b.n, 3);
        assert!((b.model_score().unwrap() - (0.01 + 0.01 + 0.64) / 3.0).abs() < 1e-9);
        assert!((b.market_score().unwrap() - (0.16 + 0.25 + 0.64) / 3.0).abs() < 1e-9);
        assert_eq!(holdout(&obs, 0.34).len(), 1);
        assert_eq!(holdout(&obs, 0.34)[0].ticker, "C", "the latest window is the held-out one");
    }

    #[test]
    fn brier_of_a_perfect_and_a_coin_flip_forecast() {
        let mut b = Brier::default();
        b.add(1.0, 0.5, true);
        b.add(0.0, 0.5, false);
        assert_eq!(b.model_score(), Some(0.0));
        assert_eq!(b.market_score(), Some(0.25));
        assert_eq!(Brier::default().model_score(), None);
    }

    #[test]
    fn reliability_buckets_report_calibration_error() {
        let pairs: Vec<(f64, bool)> = (0..10).map(|i| (0.65, i < 5)).chain((0..10).map(|i| (0.95, i < 9))).collect();
        let (b, ece) = reliability(&pairs, 10);
        assert_eq!(b.len(), 2);
        assert_eq!((b[0].lo, b[0].n, b[0].win_rate), (0.6, 10, 0.5));
        assert!((ece - (0.15 + 0.05) / 2.0).abs() < 1e-9, "{ece}");
    }
}
