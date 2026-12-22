//! Offline microstructure and regime learning for KXBTC15M (Dec 21). Learns from the recorded per-second replay rows
//! (`kalshirust_ticks_1s`) WHEN a window has positive out-of-sample edge against Kalshi's price after fees, and when to
//! skip it. Everything here is pure and shared by three callers so they cannot drift apart: the `regime` analysis
//! binary (fit + report + config export), the unit tests, and the bot's shadow hook (`Shadow`), which only logs.
//!
//! Features use only information available at the moment of the row: remaining-second EWMA volatility of the BRTI
//! print, distance from the strike in volatility units, the locked-in share of the final-60-second BRTI average,
//! Kalshi spread and book imbalance, Coinbase book imbalance, and aggressive taker flow (CVD). Slow indicators (on-chain,
//! RSI, MACD) are deliberately absent.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use statrs::distribution::{ContinuousCDF, Normal};
use std::collections::VecDeque;

pub const CONFIG_VERSION: u32 = 1;
pub const NF: usize = 8;
pub const FEATURE_NAMES: [&str; NF] = ["logit_fair", "z", "logit_mid", "spread", "k_imb", "cb_imb", "cvd", "locked_frac"];
/// Checkpoints (seconds left) a window is sampled at: every `step` seconds from `MAX_SECS` down to `MIN_SECS`.
pub const MAX_SECS: f64 = 780.0;
pub const MIN_SECS: f64 = 30.0;
const SETTLE_SECS: f64 = 60.0;

// ---------------------------------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------------------------------

/// One second of the replay log. Missing values are NaN.
#[derive(Clone, Debug)]
pub struct Row {
    pub ts: i64,
    pub ticker: String,
    pub secs_left: f64,
    pub strike: f64,
    pub yes_bid: f64,
    pub yes_ask: f64,
    pub brti: f64,
    pub px: [f64; 4],
    pub net: [f64; 3],
    pub vol: [f64; 3],
    pub cb_bid25: f64,
    pub cb_ask25: f64,
    pub k_yes_depth5: f64,
    pub k_no_depth5: f64,
}

/// Venue order of `Row::px`: Coinbase, Kraken, Bitstamp, Gemini. `net`/`vol` cover the first three.
pub const VENUES: [&str; 4] = ["coinbase", "kraken", "bitstamp", "gemini"];

impl Row {
    pub fn empty() -> Self {
        let n = f64::NAN;
        Row { ts: 0, ticker: String::new(), secs_left: n, strike: n, yes_bid: n, yes_ask: n, brti: n, px: [n; 4], net: [n; 3], vol: [n; 3], cb_bid25: n, cb_ask25: n, k_yes_depth5: n, k_no_depth5: n }
    }

    pub fn set(&mut self, col: &str, v: f64) {
        match col {
            "secs_left" => self.secs_left = v,
            "strike" => self.strike = v,
            "yes_bid" => self.yes_bid = v,
            "yes_ask" => self.yes_ask = v,
            "brti" => self.brti = v,
            "cb_px" => self.px[0] = v,
            "kraken_px" => self.px[1] = v,
            "bitstamp_px" => self.px[2] = v,
            "gemini_px" => self.px[3] = v,
            "cb_net" => self.net[0] = v,
            "kraken_net" => self.net[1] = v,
            "bitstamp_net" => self.net[2] = v,
            "cb_vol" => self.vol[0] = v,
            "kraken_vol" => self.vol[1] = v,
            "bitstamp_vol" => self.vol[2] = v,
            "cb_bid25" => self.cb_bid25 = v,
            "cb_ask25" => self.cb_ask25 = v,
            "k_yes_depth5" => self.k_yes_depth5 = v,
            "k_no_depth5" => self.k_no_depth5 = v,
            _ => {}
        }
    }

    /// A row from the bot's `tick_row` JSON (the exact object inserted into `kalshirust_ticks_1s`).
    pub fn from_json(v: &Value) -> Option<Row> {
        let mut r = Row::empty();
        r.ts = parse_ts(v["ts"].as_str()?)?;
        r.ticker = v["ticker"].as_str().unwrap_or("").to_string();
        for col in COLS {
            if let Some(x) = v[*col].as_f64() {
                r.set(col, x);
            }
        }
        Some(r)
    }
}

const COLS: &[&str] = &[
    "secs_left", "strike", "yes_bid", "yes_ask", "brti", "cb_px", "kraken_px", "bitstamp_px", "gemini_px", "cb_net", "kraken_net", "bitstamp_net",
    "cb_vol", "kraken_vol", "bitstamp_vol", "cb_bid25", "cb_ask25", "k_yes_depth5", "k_no_depth5",
];

/// "2026-12-10 01:00:00+00", RFC 3339, or epoch seconds, to epoch seconds.
pub fn parse_ts(s: &str) -> Option<i64> {
    let s = s.trim();
    if let Ok(n) = s.parse::<i64>() {
        return Some(n);
    }
    let mut t = s.replace(' ', "T");
    if t.ends_with("+00") {
        t.push_str(":00");
    }
    chrono::DateTime::parse_from_rfc3339(&t).ok().map(|d| d.timestamp())
}

/// Reads a CSV export of `kalshirust_ticks_1s` (header required, any column order, extra columns ignored), oldest first.
pub fn read_csv(text: &str) -> Vec<Row> {
    let mut lines = text.lines();
    let Some(header) = lines.next() else { return vec![] };
    let names: Vec<String> = split_csv(header).into_iter().map(|s| s.trim().to_string()).collect();
    let mut rows: Vec<Row> = Vec::new();
    for line in lines {
        if line.trim().is_empty() {
            continue;
        }
        let f = split_csv(line);
        let mut r = Row::empty();
        let mut ok = false;
        for (name, val) in names.iter().zip(f.iter()) {
            match name.as_str() {
                "ts" => match parse_ts(val) {
                    Some(t) => {
                        r.ts = t;
                        ok = true;
                    }
                    None => break,
                },
                "ticker" => r.ticker = val.trim().to_string(),
                c if COLS.contains(&c) => {
                    if let Ok(x) = val.trim().parse::<f64>() {
                        r.set(c, x);
                    }
                }
                _ => {}
            }
        }
        if ok {
            rows.push(r);
        }
    }
    rows.sort_by_key(|r| r.ts);
    rows.dedup_by_key(|r| r.ts);
    rows
}

fn split_csv(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    for c in line.chars() {
        match c {
            '"' => quoted = !quoted,
            ',' if !quoted => out.push(std::mem::take(&mut cur)),
            _ => cur.push(c),
        }
    }
    out.push(cur);
    out
}

// ---------------------------------------------------------------------------------------------------------------------
// Fees and the EV gate
// ---------------------------------------------------------------------------------------------------------------------

/// Kalshi's fee for `contracts` bought at `price` (dollars): coef * C * P * (1 - P), rounded UP to the next cent,
/// returned per contract so one-contract and 100-contract orders compare. Taker coef 0.07 (Kalshi fee schedule).
pub fn fee_per_contract(coef: f64, price: f64, contracts: f64) -> f64 {
    let n = contracts.max(1.0);
    let raw_cents = coef * n * price * (1.0 - price) * 100.0;
    ((raw_cents - 1e-9).ceil().max(0.0) / 100.0) / n
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Action {
    #[serde(rename = "TRADE_YES")]
    TradeYes,
    #[serde(rename = "TRADE_NO")]
    TradeNo,
    #[serde(rename = "SKIP")]
    Skip,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct GateConfig {
    pub taker_fee_coef: f64,
    /// Reported only: a resting (maker) order's fee coefficient is not used by the taker gate.
    pub maker_fee_coef: f64,
    /// Dollars per contract assumed lost to the fill being worse than the quote.
    pub slippage: f64,
    /// Extra dollars per contract the calibrated edge must clear on top of fee and slippage.
    pub buffer: f64,
    pub min_price: f64,
    pub max_price: f64,
    pub max_spread: f64,
    /// Order size used to round the fee up to whole cents.
    pub contracts: f64,
    pub min_secs_left: f64,
    pub max_secs_left: f64,
}

impl Default for GateConfig {
    fn default() -> Self {
        GateConfig { taker_fee_coef: 0.07, maker_fee_coef: 0.0175, slippage: 0.01, buffer: 0.01, min_price: 0.05, max_price: 0.95, max_spread: 0.06, contracts: 100.0, min_secs_left: 30.0, max_secs_left: 780.0 }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Decision {
    pub action: Action,
    /// Dollars per contract: the winning chance minus price, fee, slippage and buffer, for the chosen side (or the best
    /// side when skipping).
    pub edge: f64,
    pub price: f64,
}

/// TRADE the side whose calibrated edge clears fee + slippage + buffer, else SKIP. Buys YES at `yes_ask` and NO at
/// `1 - yes_bid`.
pub fn decide(p_yes: f64, yes_bid: f64, yes_ask: f64, secs_left: f64, g: &GateConfig) -> Decision {
    let mut best = Decision { action: Action::Skip, edge: f64::NEG_INFINITY, price: f64::NAN };
    if !(p_yes.is_finite() && yes_bid.is_finite() && yes_ask.is_finite()) || yes_ask < yes_bid || secs_left < g.min_secs_left || secs_left > g.max_secs_left {
        return best;
    }
    if yes_ask - yes_bid > g.max_spread {
        return best;
    }
    for (action, p, price) in [(Action::TradeYes, p_yes, yes_ask), (Action::TradeNo, 1.0 - p_yes, 1.0 - yes_bid)] {
        if price < g.min_price || price > g.max_price {
            continue;
        }
        let edge = p - price - fee_per_contract(g.taker_fee_coef, price, g.contracts) - g.slippage - g.buffer;
        if edge > best.edge {
            best = Decision { action, edge, price };
        }
    }
    if best.edge <= 0.0 {
        best.action = Action::Skip;
    }
    best
}

/// Realized dollars per contract of a taken decision: payoff minus price, fee and slippage.
pub fn pnl_per_contract(action: Action, price: f64, yes_outcome: bool, g: &GateConfig) -> f64 {
    let won = match action {
        Action::TradeYes => yes_outcome,
        Action::TradeNo => !yes_outcome,
        Action::Skip => return 0.0,
    };
    (if won { 1.0 } else { 0.0 }) - price - fee_per_contract(g.taker_fee_coef, price, g.contracts) - g.slippage
}

// ---------------------------------------------------------------------------------------------------------------------
// Features
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct FeatureParams {
    /// Per-second EWMA decay of squared BRTI log returns (0.98 is a ~35 s half-life).
    pub ewma_lambda: f64,
    pub slow_lambda: f64,
    pub flow_secs: usize,
}

impl Default for FeatureParams {
    fn default() -> Self {
        FeatureParams { ewma_lambda: 0.98, slow_lambda: 0.999, flow_secs: 60 }
    }
}

#[derive(Clone, Debug)]
pub struct Features {
    pub ts: i64,
    pub secs_left: f64,
    pub strike: f64,
    pub brti: f64,
    pub yes_bid: f64,
    pub yes_ask: f64,
    pub mid: f64,
    pub spread: f64,
    /// Per-second EWMA volatility of BRTI log returns.
    pub sigma: f64,
    /// ln(BRTI / strike) in volatility units over the time left.
    pub z: f64,
    /// Asian-option fair value: chance the final 60-second BRTI average ends at or above the strike.
    pub fair: f64,
    /// Share of that 60-second average already printed (0 until the final minute).
    pub locked_frac: f64,
    pub k_imb: f64,
    pub cb_imb: f64,
    pub cvd: f64,
}

fn logit(p: f64) -> f64 {
    let p = p.clamp(0.01, 0.99);
    (p / (1.0 - p)).ln()
}

impl Features {
    pub fn vector(&self) -> [f64; NF] {
        [logit(self.fair.clamp(0.001, 0.999)), self.z.clamp(-6.0, 6.0), logit(self.mid), self.spread, self.k_imb, self.cb_imb, self.cvd, self.locked_frac]
    }
}

/// Chance the 60-second average of BRTI prints settles at or above `k`. `t` seconds are left; `locked_n` prints of
/// the window (secs left 60..1) are already known and sum to `locked_sum`. Zero drift, per-second vol `sigma`.
pub fn asian_fair(s: f64, k: f64, sigma: f64, t: f64, locked_sum: f64, locked_n: f64) -> f64 {
    let (mean, var_frac) = if t > SETTLE_SECS {
        (s, (t - SETTLE_SECS) + SETTLE_SECS / 3.0)
    } else {
        let unseen = (SETTLE_SECS - locked_n).max(0.0);
        let mean = (locked_sum + unseen * s) / SETTLE_SECS;
        let sum_min = unseen * (unseen + 1.0) * (2.0 * unseen + 1.0) / 6.0;
        (mean, sum_min / (SETTLE_SECS * SETTLE_SECS))
    };
    let sd = sigma * s * var_frac.max(0.0).sqrt();
    if sd < 1e-9 {
        return if mean >= k { 1.0 } else { 0.0 };
    }
    Normal::new(0.0, 1.0).map(|n| n.cdf((mean - k) / sd)).unwrap_or(0.5)
}

/// Streaming feature state: feed rows oldest first, one per second. Uses only the current and earlier rows.
pub struct FeatureState {
    p: FeatureParams,
    ticker: String,
    last_brti: Option<(i64, f64)>,
    fast: f64,
    slow: f64,
    locked_sum: f64,
    locked_n: f64,
    last_locked_sl: f64,
    flow: VecDeque<(i64, f64, f64)>,
}

impl FeatureState {
    pub fn new(p: FeatureParams) -> Self {
        FeatureState { p, ticker: String::new(), last_brti: None, fast: 0.0, slow: 0.0, locked_sum: 0.0, locked_n: 0.0, last_locked_sl: f64::INFINITY, flow: VecDeque::new() }
    }

    pub fn push(&mut self, row: &Row) -> Option<Features> {
        if row.ticker != self.ticker {
            self.ticker = row.ticker.clone();
            self.locked_sum = 0.0;
            self.locked_n = 0.0;
            self.last_locked_sl = f64::INFINITY;
        }
        if row.brti.is_finite() && row.brti > 1000.0 {
            if let Some((t0, b0)) = self.last_brti {
                if row.ts == t0 + 1 {
                    let r = (row.brti / b0).ln();
                    if r.abs() < 0.01 {
                        let r2 = r * r;
                        self.fast = self.p.ewma_lambda * self.fast + (1.0 - self.p.ewma_lambda) * r2;
                        self.slow = self.p.slow_lambda * self.slow + (1.0 - self.p.slow_lambda) * r2;
                    }
                }
            }
            self.last_brti = Some((row.ts, row.brti));
            if row.secs_left >= 1.0 && row.secs_left <= SETTLE_SECS && row.secs_left < self.last_locked_sl {
                self.locked_sum += row.brti;
                self.locked_n += 1.0;
                self.last_locked_sl = row.secs_left;
            }
        }
        let (mut net, mut vol) = (0.0, 0.0);
        for i in 0..3 {
            if row.net[i].is_finite() && row.vol[i].is_finite() {
                net += row.net[i];
                vol += row.vol[i];
            }
        }
        self.flow.push_back((row.ts, net, vol));
        while self.flow.front().map_or(false, |(t, _, _)| row.ts - t >= self.p.flow_secs as i64) {
            self.flow.pop_front();
        }
        if row.ticker.is_empty() || !(row.secs_left.is_finite() && row.strike.is_finite() && row.strike > 0.0 && row.brti.is_finite() && row.brti > 1000.0 && row.yes_bid.is_finite() && row.yes_ask.is_finite()) {
            return None;
        }
        let sigma = self.fast.max(0.5 * self.slow).sqrt().max(1e-6);
        let t = row.secs_left.max(1.0);
        let z = (row.brti / row.strike).ln() / (sigma * t.sqrt());
        let fair = asian_fair(row.brti, row.strike, sigma, t, self.locked_sum, self.locked_n);
        let (fn_, fv) = self.flow.iter().fold((0.0, 0.0), |(n, v), (_, a, b)| (n + a, v + b));
        let cvd = if fv > 0.0 { (fn_ / fv).clamp(-1.0, 1.0) } else { 0.0 };
        let k_imb = match (row.k_yes_depth5, row.k_no_depth5) {
            (y, n) if y.is_finite() && n.is_finite() && y + n > 0.0 => (y - n) / (y + n),
            _ => 0.0,
        };
        let cb_imb = match (row.cb_bid25, row.cb_ask25) {
            (b, a) if b.is_finite() && a.is_finite() && b + a > 0.0 => (b - a) / (b + a),
            _ => 0.0,
        };
        Some(Features {
            ts: row.ts,
            secs_left: row.secs_left,
            strike: row.strike,
            brti: row.brti,
            yes_bid: row.yes_bid,
            yes_ask: row.yes_ask,
            mid: (row.yes_bid + row.yes_ask) / 2.0,
            spread: row.yes_ask - row.yes_bid,
            sigma,
            z,
            fair,
            locked_frac: (self.locked_n / SETTLE_SECS).min(1.0),
            k_imb,
            cb_imb,
            cvd,
        })
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct WindowData {
    pub ticker: String,
    pub start_ts: i64,
    pub end_ts: i64,
    /// BRTI 60-second average at or above the strike; None when the window's own data cannot say.
    pub yes: Option<bool>,
    pub samples: Vec<Features>,
}

pub fn grid(step: f64) -> Vec<f64> {
    let mut g = Vec::new();
    let mut t = MAX_SECS;
    while t >= MIN_SECS {
        g.push(t);
        t -= step;
    }
    g
}

struct Acc {
    ticker: String,
    start_ts: i64,
    end_ts: i64,
    strike: f64,
    prints: Vec<f64>,
    last_mid: f64,
    rows: u32,
    next_cp: usize,
    samples: Vec<Features>,
}

pub struct PushOut {
    /// A checkpoint sample for this row's window.
    pub emitted: Option<Features>,
    /// The previous window, closed by this row.
    pub closed: Option<WindowData>,
}

/// The one code path from rows to checkpoint samples and settled windows; the analysis binary and the bot's shadow
/// hook both run it.
pub struct Pipeline {
    fs: FeatureState,
    grid: Vec<f64>,
    acc: Option<Acc>,
}

impl Pipeline {
    pub fn new(p: FeatureParams, step: f64) -> Self {
        Pipeline { fs: FeatureState::new(p), grid: grid(step), acc: None }
    }

    pub fn push(&mut self, row: &Row) -> PushOut {
        let feat = self.fs.push(row);
        let mut out = PushOut { emitted: None, closed: None };
        if self.acc.as_ref().map_or(false, |a| a.ticker != row.ticker) {
            out.closed = self.acc.take().and_then(finish);
        }
        if row.ticker.is_empty() {
            return out;
        }
        let a = self.acc.get_or_insert_with(|| Acc { ticker: row.ticker.clone(), start_ts: row.ts, end_ts: row.ts, strike: row.strike, prints: vec![], last_mid: f64::NAN, rows: 0, next_cp: 0, samples: vec![] });
        a.end_ts = row.ts;
        a.rows += 1;
        if row.strike.is_finite() {
            a.strike = row.strike;
        }
        if row.brti.is_finite() && row.secs_left >= 1.0 && row.secs_left <= SETTLE_SECS {
            a.prints.push(row.brti);
        }
        if row.yes_bid.is_finite() && row.yes_ask.is_finite() {
            a.last_mid = (row.yes_bid + row.yes_ask) / 2.0;
        }
        if let Some(f) = feat {
            while a.next_cp < self.grid.len() && f.secs_left <= self.grid[a.next_cp] {
                let cp = self.grid[a.next_cp];
                a.next_cp += 1;
                if f.secs_left > cp - 3.0 {
                    a.samples.push(f.clone());
                    out.emitted = Some(f.clone());
                    break;
                }
            }
        }
        out
    }

    /// Close whatever window is open (end of the replay).
    pub fn finish(&mut self) -> Option<WindowData> {
        self.acc.take().and_then(finish)
    }
}

fn finish(a: Acc) -> Option<WindowData> {
    if a.rows < 600 || a.samples.is_empty() {
        return None;
    }
    let yes = if a.prints.len() >= 45 {
        Some(a.prints.iter().sum::<f64>() / a.prints.len() as f64 >= a.strike)
    } else if a.last_mid >= 0.97 {
        Some(true)
    } else if a.last_mid <= 0.03 {
        Some(false)
    } else {
        None
    };
    Some(WindowData { ticker: a.ticker, start_ts: a.start_ts, end_ts: a.end_ts, yes, samples: a.samples })
}

/// All settled windows of a replay with a known outcome, oldest first.
pub fn build_windows(rows: &[Row], p: &FeatureParams, step: f64) -> Vec<WindowData> {
    let mut pl = Pipeline::new(p.clone(), step);
    let mut out = Vec::new();
    for r in rows {
        if let Some(w) = pl.push(r).closed {
            out.push(w);
        }
    }
    out.extend(pl.finish());
    out.retain(|w| w.yes.is_some());
    out.sort_by_key(|w| w.start_ts);
    out
}

// ---------------------------------------------------------------------------------------------------------------------
// Chronological split
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub struct Split {
    pub train: Vec<usize>,
    pub val: Vec<usize>,
    pub test: Vec<usize>,
}

/// Splits windows already ordered by start time into train / validation / test by position, never shuffling.
/// `embargo` windows are dropped on each side of both boundaries so serial dependence (volatility clusters, the next
/// window's strike being this window's close) cannot cross a boundary.
pub fn chrono_split(n: usize, train_frac: f64, val_frac: f64, embargo: usize) -> Split {
    let a = ((n as f64) * train_frac).floor() as usize;
    let b = ((n as f64) * (train_frac + val_frac)).floor() as usize;
    let a = a.min(n);
    let b = b.clamp(a, n);
    Split { train: (0..a.saturating_sub(embargo)).collect(), val: ((a + embargo).min(b)..b.saturating_sub(embargo).max((a + embargo).min(b))).collect(), test: ((b + embargo).min(n)..n).collect() }
}

// ---------------------------------------------------------------------------------------------------------------------
// Calibration model
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Calibrator {
    pub feature_names: Vec<String>,
    pub mean: Vec<f64>,
    pub std: Vec<f64>,
    pub bias: f64,
    pub coef: Vec<f64>,
    pub l2: f64,
}

fn sigmoid(z: f64) -> f64 {
    1.0 / (1.0 + (-z).exp())
}

impl Calibrator {
    /// L2-regularized logistic regression (IRLS) on standardized features. `w` weights each sample (windows should
    /// count equally); the bias is not penalized.
    pub fn fit(x: &[[f64; NF]], y: &[bool], w: &[f64], l2: f64) -> Calibrator {
        let wsum: f64 = w.iter().sum::<f64>().max(1e-9);
        let mut mean = vec![0.0; NF];
        let mut std = vec![1.0; NF];
        for j in 0..NF {
            mean[j] = x.iter().zip(w).map(|(r, wi)| r[j] * wi).sum::<f64>() / wsum;
            let var = x.iter().zip(w).map(|(r, wi)| wi * (r[j] - mean[j]).powi(2)).sum::<f64>() / wsum;
            std[j] = if var.sqrt() > 1e-9 { var.sqrt() } else { 1.0 };
        }
        let d = NF + 1;
        let mut beta = vec![0.0; d];
        for _ in 0..60 {
            let mut g = vec![0.0; d];
            let mut h = vec![vec![0.0; d]; d];
            for ((r, yi), wi) in x.iter().zip(y).zip(w) {
                let mut v = [1.0; 9];
                for j in 0..NF {
                    v[j + 1] = (r[j] - mean[j]) / std[j];
                }
                let z: f64 = (0..d).map(|j| beta[j] * v[j]).sum();
                let p = sigmoid(z);
                let resid = (if *yi { 1.0 } else { 0.0 }) - p;
                let wt = (p * (1.0 - p)).max(1e-6) * wi;
                for a in 0..d {
                    g[a] += wi * resid * v[a];
                    for b in 0..d {
                        h[a][b] += wt * v[a] * v[b];
                    }
                }
            }
            for j in 1..d {
                g[j] -= l2 * beta[j];
                h[j][j] += l2;
            }
            for j in 0..d {
                h[j][j] += 1e-9;
            }
            let step = solve(h, g);
            let maxd = step.iter().fold(0.0_f64, |m, s| m.max(s.abs()));
            for j in 0..d {
                beta[j] += step[j].clamp(-5.0, 5.0);
            }
            if maxd < 1e-8 {
                break;
            }
        }
        Calibrator { feature_names: FEATURE_NAMES.iter().map(|s| s.to_string()).collect(), mean, std, bias: beta[0], coef: beta[1..].to_vec(), l2 }
    }

    pub fn predict(&self, x: &[f64; NF]) -> f64 {
        let z = self.bias + (0..NF).map(|j| self.coef[j] * (x[j] - self.mean[j]) / self.std[j]).sum::<f64>();
        sigmoid(z).clamp(0.001, 0.999)
    }
}

/// Gaussian elimination with partial pivoting.
fn solve(mut a: Vec<Vec<f64>>, mut b: Vec<f64>) -> Vec<f64> {
    let n = b.len();
    for c in 0..n {
        let p = (c..n).max_by(|&i, &j| a[i][c].abs().partial_cmp(&a[j][c].abs()).unwrap()).unwrap();
        a.swap(c, p);
        b.swap(c, p);
        let piv = a[c][c];
        if piv.abs() < 1e-14 {
            continue;
        }
        for r in c + 1..n {
            let f = a[r][c] / piv;
            for k in c..n {
                a[r][k] -= f * a[c][k];
            }
            b[r] -= f * b[c];
        }
    }
    let mut x = vec![0.0; n];
    for r in (0..n).rev() {
        let s: f64 = (r + 1..n).map(|k| a[r][k] * x[k]).sum();
        x[r] = if a[r][r].abs() < 1e-14 { 0.0 } else { (b[r] - s) / a[r][r] };
    }
    x
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Scores {
    pub brier: f64,
    pub log_loss: f64,
    pub n: usize,
}

/// Brier and log loss with every window weighted equally (a window's samples share its weight).
pub fn score(preds: &[(f64, bool, f64)]) -> Scores {
    let wsum: f64 = preds.iter().map(|p| p.2).sum::<f64>().max(1e-9);
    let (mut b, mut l) = (0.0, 0.0);
    for (p, y, w) in preds {
        let p = p.clamp(1e-4, 1.0 - 1e-4);
        let t = if *y { 1.0 } else { 0.0 };
        b += w * (p - t).powi(2);
        l -= w * if *y { p.ln() } else { (1.0 - p).ln() };
    }
    Scores { brier: b / wsum, log_loss: l / wsum, n: preds.len() }
}

// ---------------------------------------------------------------------------------------------------------------------
// Regimes
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct RegimeCuts {
    pub vol_lo: f64,
    pub vol_hi: f64,
}

/// "time x spread x vol" bucket, e.g. `t120-300:tight:calm`.
pub fn regime_key(f: &Features, c: &RegimeCuts) -> String {
    let t = if f.secs_left > 600.0 {
        "t600+"
    } else if f.secs_left > 300.0 {
        "t300-600"
    } else if f.secs_left > 120.0 {
        "t120-300"
    } else if f.secs_left > 60.0 {
        "t60-120"
    } else {
        "t<60"
    };
    let s = if f.spread <= 0.02 + 1e-9 { "tight" } else if f.spread <= 0.04 + 1e-9 { "mid" } else { "wide" };
    let v = if f.sigma <= c.vol_lo { "calm" } else if f.sigma <= c.vol_hi { "normal" } else { "wild" };
    format!("{}:{}:{}", t, s, v)
}

pub fn vol_cuts(sigmas: &mut Vec<f64>) -> RegimeCuts {
    sigmas.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let q = |p: f64| sigmas.get(((sigmas.len() as f64 - 1.0) * p) as usize).copied().unwrap_or(0.0);
    RegimeCuts { vol_lo: q(1.0 / 3.0), vol_hi: q(2.0 / 3.0) }
}

#[derive(Clone, Debug)]
pub struct Taken {
    pub window: usize,
    pub regime: String,
    pub action: Action,
    pub price: f64,
    pub secs_left: f64,
    pub p_yes: f64,
    pub pnl: f64,
    pub win: bool,
}

/// One decision per window: the first checkpoint that passes the EV gate (and, when `approved` is given, whose regime
/// is approved). Windows with none are skipped.
pub fn simulate(windows: &[&WindowData], model: &Calibrator, gate: &GateConfig, cuts: &RegimeCuts, approved: Option<&[String]>) -> Vec<Taken> {
    let mut out = Vec::new();
    for (i, w) in windows.iter().enumerate() {
        let Some(yes) = w.yes else { continue };
        for f in &w.samples {
            let p = model.predict(&f.vector());
            let d = decide(p, f.yes_bid, f.yes_ask, f.secs_left, gate);
            if d.action == Action::Skip {
                continue;
            }
            let key = regime_key(f, cuts);
            if approved.map_or(false, |a| !a.contains(&key)) {
                continue;
            }
            let win = (d.action == Action::TradeYes) == yes;
            out.push(Taken { window: i, regime: key, action: d.action, price: d.price, secs_left: f.secs_left, p_yes: p, pnl: pnl_per_contract(d.action, d.price, yes, gate), win });
            break;
        }
    }
    out
}

/// Regimes whose validation trades (first passing checkpoint per window per regime) have mean PnL more than `z` standard
/// errors above zero over at least `min_windows` windows.
pub fn pick_regimes(windows: &[&WindowData], model: &Calibrator, gate: &GateConfig, cuts: &RegimeCuts, min_windows: usize, z: f64) -> Vec<String> {
    use std::collections::BTreeMap;
    let mut by: BTreeMap<String, Vec<f64>> = BTreeMap::new();
    for w in windows {
        let Some(yes) = w.yes else { continue };
        let mut seen: Vec<String> = Vec::new();
        for f in &w.samples {
            let d = decide(model.predict(&f.vector()), f.yes_bid, f.yes_ask, f.secs_left, gate);
            if d.action == Action::Skip {
                continue;
            }
            let key = regime_key(f, cuts);
            if seen.contains(&key) {
                continue;
            }
            by.entry(key.clone()).or_default().push(pnl_per_contract(d.action, d.price, yes, gate));
            seen.push(key);
        }
    }
    by.into_iter()
        .filter(|(_, v)| {
            let n = v.len();
            if n < min_windows {
                return false;
            }
            let m = v.iter().sum::<f64>() / n as f64;
            let var = v.iter().map(|x| (x - m).powi(2)).sum::<f64>() / (n as f64 - 1.0).max(1.0);
            m - z * (var / n as f64).sqrt() > 0.0
        })
        .map(|(k, _)| k)
        .collect()
}

// ---------------------------------------------------------------------------------------------------------------------
// Lead-lag
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct LeadLag {
    pub venue: &'static str,
    /// Positive: the venue's moves show up in BRTI this many milliseconds later (the venue leads).
    pub lead_ms: f64,
    pub corr_peak: f64,
    pub corr_zero: f64,
    pub pairs: usize,
    pub curve: Vec<(i64, f64)>,
}

/// Cross-correlation of 1-second log returns, venue at t against the BRTI print at t + k, k in -max_lag..=max_lag
/// seconds. The replay is sampled once a second, so the peak is interpolated (parabola through the peak and its
/// neighbours) to give a sub-second estimate; its precision is limited by that sampling.
pub fn lead_lag(rows: &[Row], max_lag: i64) -> Vec<LeadLag> {
    let mut out = Vec::new();
    for (vi, name) in VENUES.iter().enumerate() {
        let series: Vec<(i64, f64, f64)> = rows.iter().filter(|r| r.brti.is_finite() && r.px[vi].is_finite() && r.brti > 1000.0 && r.px[vi] > 1000.0).map(|r| (r.ts, r.px[vi], r.brti)).collect();
        let mut rv: std::collections::HashMap<i64, (f64, f64)> = std::collections::HashMap::new();
        for w in series.windows(2) {
            if w[1].0 == w[0].0 + 1 {
                let (a, b) = ((w[1].1 / w[0].1).ln(), (w[1].2 / w[0].2).ln());
                if a.abs() < 0.01 && b.abs() < 0.01 {
                    rv.insert(w[1].0, (a, b));
                }
            }
        }
        let mut curve = Vec::new();
        for k in -max_lag..=max_lag {
            let (mut sa, mut sb, mut saa, mut sbb, mut sab, mut n) = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
            for (t, (a, _)) in &rv {
                if let Some((_, b)) = rv.get(&(t + k)) {
                    sa += a;
                    sb += b;
                    saa += a * a;
                    sbb += b * b;
                    sab += a * b;
                    n += 1.0;
                }
            }
            let c = if n > 30.0 {
                let (va, vb) = (saa - sa * sa / n, sbb - sb * sb / n);
                if va > 0.0 && vb > 0.0 { (sab - sa * sb / n) / (va * vb).sqrt() } else { 0.0 }
            } else {
                0.0
            };
            curve.push((k, c));
        }
        let (bi, &(bk, bc)) = curve.iter().enumerate().max_by(|a, b| a.1 .1.partial_cmp(&b.1 .1).unwrap()).unwrap();
        let mut lead = bk as f64;
        if bi > 0 && bi + 1 < curve.len() {
            let (l, r) = (curve[bi - 1].1, curve[bi + 1].1);
            let den = l - 2.0 * bc + r;
            if den.abs() > 1e-12 {
                lead += 0.5 * (l - r) / den;
            }
        }
        out.push(LeadLag { venue: name, lead_ms: lead * 1000.0, corr_peak: bc, corr_zero: curve.iter().find(|c| c.0 == 0).map_or(0.0, |c| c.1), pairs: rv.len(), curve });
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------------
// Versioned config and shadow mode
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct RegimeConfig {
    pub version: u32,
    pub model_id: String,
    pub created_utc: String,
    /// Always true as exported. The bot's shadow hook never places orders whatever this says.
    pub shadow_only: bool,
    /// Off unless explicitly turned on by a person; `live_allowed` also needs REGIME_LIVE=1 in the bot's environment.
    pub enable_live: bool,
    pub grid_step_secs: f64,
    pub features: FeatureParams,
    pub calibrator: Calibrator,
    pub gate: GateConfig,
    pub cuts: RegimeCuts,
    pub approved_regimes: Vec<String>,
    pub notes: String,
}

impl RegimeConfig {
    pub fn validate(&self) -> Result<(), String> {
        let finite = |xs: &[f64]| xs.iter().all(|x| x.is_finite());
        if self.version != CONFIG_VERSION {
            return Err(format!("config version {} not supported (need {})", self.version, CONFIG_VERSION));
        }
        let c = &self.calibrator;
        if c.feature_names != FEATURE_NAMES.to_vec() || c.coef.len() != NF || c.mean.len() != NF || c.std.len() != NF {
            return Err("feature list does not match this build".into());
        }
        if !(finite(&c.coef) && finite(&c.mean) && finite(&c.std) && c.bias.is_finite()) || c.std.iter().any(|s| *s <= 0.0) {
            return Err("calibrator has non-finite or zero-width values".into());
        }
        let g = &self.gate;
        if !finite(&[g.taker_fee_coef, g.maker_fee_coef, g.slippage, g.buffer, g.min_price, g.max_price, g.max_spread, g.contracts, g.min_secs_left, g.max_secs_left, self.grid_step_secs, self.features.ewma_lambda, self.features.slow_lambda])
            || g.slippage < 0.0
            || g.buffer < 0.0
            || !(0.0..=0.25).contains(&g.taker_fee_coef)
            || !(0.0 < g.min_price && g.min_price < g.max_price && g.max_price < 1.0)
            || g.contracts < 1.0
            || self.grid_step_secs < 1.0
            || !(0.0 < self.features.ewma_lambda && self.features.ewma_lambda < 1.0)
        {
            return Err("gate or feature parameters out of range".into());
        }
        if !finite(&[self.cuts.vol_lo, self.cuts.vol_hi]) || self.cuts.vol_lo > self.cuts.vol_hi {
            return Err("vol cuts invalid".into());
        }
        Ok(())
    }

    pub fn load(path: &str) -> Result<Self, String> {
        let s = std::fs::read_to_string(path).map_err(|e| format!("{}: {}", path, e))?;
        let c: RegimeConfig = serde_json::from_str(&s).map_err(|e| format!("{}: {}", path, e))?;
        c.validate()?;
        Ok(c)
    }

    pub fn save(&self, path: &str) -> Result<(), String> {
        let s = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        let tmp = format!("{}.tmp", path);
        std::fs::write(&tmp, s).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())
    }

    /// Whether orders may follow this model. Nothing in the bot calls this yet; it exists so the switch is explicit:
    /// the file must say `enable_live` and `shadow_only: false`, and the environment must carry REGIME_LIVE=1.
    pub fn live_allowed(&self) -> bool {
        self.enable_live && !self.shadow_only && std::env::var("REGIME_LIVE").map_or(false, |v| v == "1")
    }

    pub fn predict(&self, f: &Features) -> (f64, Decision) {
        let p = self.calibrator.predict(&f.vector());
        let mut d = decide(p, f.yes_bid, f.yes_ask, f.secs_left, &self.gate);
        if d.action != Action::Skip && !self.approved_regimes.contains(&regime_key(f, &self.cuts)) {
            d.action = Action::Skip;
        }
        (p, d)
    }
}

/// Shadow mode: runs the model on every live second, logs one JSON line when a window's first TRADE appears and one
/// when the window settles (with the recommended action and hypothetical post-fee PnL). It places no orders.
pub struct Shadow {
    cfg: RegimeConfig,
    pl: Pipeline,
    cur: Option<ShadowWindow>,
}

struct ShadowWindow {
    ticker: String,
    first_p: Option<f64>,
    trade: Option<(Action, f64, f64, f64, f64)>,
}

impl Shadow {
    pub fn new(cfg: RegimeConfig) -> Self {
        let pl = Pipeline::new(cfg.features.clone(), cfg.grid_step_secs);
        Shadow { cfg, pl, cur: None }
    }

    pub fn on_json(&mut self, v: &Value) -> Vec<String> {
        match Row::from_json(v) {
            Some(r) => self.on_row(&r),
            None => vec![],
        }
    }

    pub fn on_row(&mut self, r: &Row) -> Vec<String> {
        let mut lines = Vec::new();
        let out = self.pl.push(r);
        if let Some(w) = out.closed {
            if let Some(sw) = self.cur.take() {
                lines.push(settle_line(&sw, &w, &self.cfg.gate));
            }
        } else if self.cur.as_ref().map_or(false, |c| c.ticker != r.ticker) {
            self.cur = None;
        }
        if let Some(f) = out.emitted {
            let sw = self.cur.get_or_insert_with(|| ShadowWindow { ticker: r.ticker.clone(), first_p: None, trade: None });
            let (p, d) = self.cfg.predict(&f);
            sw.first_p.get_or_insert(p);
            if sw.trade.is_none() && d.action != Action::Skip {
                sw.trade = Some((d.action, d.price, p, f.secs_left, d.edge));
                lines.push(
                    serde_json::json!({"kind": "regime_shadow_trade", "ticker": r.ticker, "ts": f.ts, "action": d.action, "price": d.price, "p_yes": p, "edge": d.edge, "secs_left": f.secs_left, "regime": regime_key(&f, &self.cfg.cuts), "model_id": self.cfg.model_id}).to_string(),
                );
            }
        }
        lines
    }
}

fn settle_line(sw: &ShadowWindow, w: &WindowData, g: &GateConfig) -> String {
    let (action, price, p, secs, pnl) = match (sw.trade, w.yes) {
        (Some((a, price, p, secs, _)), Some(y)) => (a, price, p, secs, Some(pnl_per_contract(a, price, y, g))),
        (Some((a, price, p, secs, _)), None) => (a, price, p, secs, None),
        (None, _) => (Action::Skip, f64::NAN, sw.first_p.unwrap_or(f64::NAN), f64::NAN, Some(0.0)),
    };
    let n = |x: f64| if x.is_finite() { serde_json::json!(x) } else { Value::Null };
    serde_json::json!({"kind": "regime_shadow_window", "ticker": w.ticker, "action": action, "price": n(price), "p_yes": n(p), "secs_left": n(secs), "outcome_yes": w.yes, "hypothetical_pnl_per_contract": pnl}).to_string()
}

// ---------------------------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// A synthetic replay of `n` windows (900 rows each) with a deterministic pseudo-random BRTI walk.
    pub fn synth_rows(n: usize, seed: u64) -> Vec<Row> {
        let mut s = seed;
        let mut rnd = move || {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((s >> 33) as f64) / (1u64 << 31) as f64 - 0.5
        };
        let mut rows = Vec::new();
        let mut px = 90_000.0;
        let t0 = 1_800_000_000i64;
        for w in 0..n {
            let start = t0 + w as i64 * 900;
            let strike = px;
            for i in 0..900 {
                px *= 1.0 + rnd() * 0.0002;
                let mut r = Row::empty();
                r.ts = start + i;
                r.ticker = format!("KXBTC15M-{}", w);
                r.secs_left = (900 - i) as f64;
                r.strike = strike;
                r.brti = px;
                let q = (0.5 + (px / strike - 1.0) * 60.0).clamp(0.03, 0.97);
                r.yes_bid = q - 0.01;
                r.yes_ask = q + 0.01;
                r.px = [px; 4];
                r.net = [rnd(), rnd(), rnd()];
                r.vol = [1.0, 1.0, 1.0];
                r.cb_bid25 = 10.0;
                r.cb_ask25 = 10.0;
                r.k_yes_depth5 = 100.0;
                r.k_no_depth5 = 100.0;
                rows.push(r);
            }
        }
        rows
    }

    #[test]
    fn fee_rounds_up_to_the_cent_like_kalshi() {
        assert!((fee_per_contract(0.07, 0.5, 100.0) - 0.0175).abs() < 1e-12);
        assert!((fee_per_contract(0.07, 0.5, 1.0) - 0.02).abs() < 1e-12);
        assert!((fee_per_contract(0.07, 0.99, 1.0) - 0.01).abs() < 1e-12);
        assert!((fee_per_contract(0.07, 0.6, 100.0) - 0.0168).abs() < 1e-12);
        assert_eq!(fee_per_contract(0.07, 1.0, 100.0), 0.0);
    }

    #[test]
    fn gate_trades_only_when_edge_clears_fee_slippage_and_buffer() {
        let g = GateConfig { slippage: 0.01, buffer: 0.01, contracts: 100.0, ..GateConfig::default() };
        // 100 contracts at 55c: 0.07*100*0.2475 = $1.7325, rounded up to $1.74 -> 0.0174 per contract
        let fee = fee_per_contract(0.07, 0.55, 100.0);
        assert!((fee - 0.0174).abs() < 1e-12, "{}", fee);
        let d = decide(0.60, 0.53, 0.55, 300.0, &g);
        assert_eq!(d.action, Action::TradeYes);
        assert!((d.edge - (0.60 - 0.55 - fee - 0.02)).abs() < 1e-12);
        // Edge of 3c gross does not clear fee + 2c of slippage and buffer.
        assert_eq!(decide(0.58, 0.53, 0.55, 300.0, &g).action, Action::Skip);
        // The NO side is bought at 1 - yes_bid.
        let d = decide(0.30, 0.55, 0.57, 300.0, &g);
        assert_eq!(d.action, Action::TradeNo);
        assert!((d.price - 0.45).abs() < 1e-12);
        // A wide spread, an extreme price, or a late second skips.
        assert_eq!(decide(0.9, 0.50, 0.60, 300.0, &g).action, Action::Skip);
        assert_eq!(decide(0.999, 0.97, 0.98, 300.0, &g).action, Action::Skip);
        assert_eq!(decide(0.60, 0.53, 0.55, 10.0, &g).action, Action::Skip);
        // Raising the buffer by 4c removes the trade.
        let g2 = GateConfig { buffer: 0.05, ..g.clone() };
        assert_eq!(decide(0.60, 0.53, 0.55, 300.0, &g2).action, Action::Skip);
    }

    #[test]
    fn pnl_is_payoff_minus_price_fee_and_slippage() {
        let g = GateConfig::default();
        let fee = fee_per_contract(0.07, 0.6, 100.0);
        assert!((pnl_per_contract(Action::TradeYes, 0.6, true, &g) - (0.4 - fee - 0.01)).abs() < 1e-12);
        assert!((pnl_per_contract(Action::TradeYes, 0.6, false, &g) - (-0.6 - fee - 0.01)).abs() < 1e-12);
        assert!((pnl_per_contract(Action::TradeNo, 0.4, false, &g) - (0.6 - fee_per_contract(0.07, 0.4, 100.0) - 0.01)).abs() < 1e-12);
        assert_eq!(pnl_per_contract(Action::Skip, 0.5, true, &g), 0.0);
    }

    #[test]
    fn asian_fair_locks_in_as_the_average_prints() {
        // 50 of 60 prints already well above the strike: almost certain yes.
        let hi = asian_fair(100.0, 100.0, 0.0002, 10.0, 50.0 * 101.0, 50.0);
        assert!(hi > 0.99, "{}", hi);
        let lo = asian_fair(100.0, 100.0, 0.0002, 10.0, 50.0 * 99.0, 50.0);
        assert!(lo < 0.01, "{}", lo);
        // At the strike with nothing locked it is a coin flip; above it is more likely.
        assert!((asian_fair(100.0, 100.0, 0.0002, 300.0, 0.0, 0.0) - 0.5).abs() < 1e-9);
        assert!(asian_fair(100.5, 100.0, 0.0002, 300.0, 0.0, 0.0) > 0.9);
    }

    #[test]
    fn features_do_not_depend_on_future_rows() {
        let rows = synth_rows(3, 7);
        let cut = 1500;
        let mut a = FeatureState::new(FeatureParams::default());
        let mut b = FeatureState::new(FeatureParams::default());
        let mut tampered = rows.clone();
        for r in tampered.iter_mut().skip(cut + 1) {
            r.brti *= 1.05;
            r.net = [9.0; 3];
            r.yes_ask = 0.99;
        }
        let (mut fa, mut fb) = (None, None);
        for r in rows.iter().take(cut + 1) {
            fa = a.push(r);
        }
        for r in tampered.iter().take(cut + 1) {
            fb = b.push(r);
        }
        let (fa, fb) = (fa.unwrap(), fb.unwrap());
        assert_eq!(fa.vector(), fb.vector());
        assert_eq!(fa.sigma, fb.sigma);
    }

    #[test]
    fn windows_close_with_outcome_from_the_final_minute_average() {
        let ws = build_windows(&synth_rows(4, 3), &FeatureParams::default(), 30.0);
        assert_eq!(ws.len(), 4);
        for w in &ws {
            assert!(w.samples.len() > 20);
            assert!(w.samples.windows(2).all(|p| p[0].secs_left > p[1].secs_left));
            assert!(w.samples.iter().all(|s| s.ts >= w.start_ts && s.ts <= w.end_ts));
        }
    }

    #[test]
    fn chronological_split_never_leaks_across_boundaries() {
        let rows = synth_rows(40, 11);
        let ws = build_windows(&rows, &FeatureParams::default(), 60.0);
        let sp = chrono_split(ws.len(), 0.6, 0.2, 1);
        assert!(!sp.train.is_empty() && !sp.val.is_empty() && !sp.test.is_empty());
        let max = |ix: &[usize], f: fn(&WindowData) -> i64| ix.iter().map(|&i| f(&ws[i])).max().unwrap();
        let min = |ix: &[usize], f: fn(&WindowData) -> i64| ix.iter().map(|&i| f(&ws[i])).min().unwrap();
        // every train window ENDS before any validation window STARTS, and validation before test
        assert!(max(&sp.train, |w| w.end_ts) < min(&sp.val, |w| w.start_ts));
        assert!(max(&sp.val, |w| w.end_ts) < min(&sp.test, |w| w.start_ts));
        // at least one whole window is dropped at each boundary
        assert!(min(&sp.val, |w| w.start_ts) - max(&sp.train, |w| w.end_ts) >= 900);
        assert!(min(&sp.test, |w| w.start_ts) - max(&sp.val, |w| w.end_ts) >= 900);
        // disjoint, ordered, deterministic (no shuffling)
        let all: Vec<usize> = sp.train.iter().chain(&sp.val).chain(&sp.test).copied().collect();
        assert!(all.windows(2).all(|p| p[0] < p[1]));
        assert_eq!(sp, chrono_split(ws.len(), 0.6, 0.2, 1));
    }

    #[test]
    fn split_handles_tiny_inputs() {
        let s = chrono_split(3, 0.6, 0.2, 1);
        assert!(s.train.len() + s.val.len() + s.test.len() <= 3);
        assert_eq!(chrono_split(0, 0.6, 0.2, 1), Split { train: vec![], val: vec![], test: vec![] });
    }

    #[test]
    fn calibrator_recovers_a_known_relationship() {
        let mut s = 99u64;
        let mut rnd = move || {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((s >> 33) as f64) / (1u64 << 31) as f64
        };
        let (mut x, mut y, mut w) = (Vec::new(), Vec::new(), Vec::new());
        for _ in 0..4000 {
            let z = (rnd() - 0.5) * 6.0;
            let mut v = [0.0; NF];
            v[1] = z;
            v[6] = rnd() - 0.5;
            let p = sigmoid(1.5 * z);
            x.push(v);
            y.push(rnd() < p);
            w.push(1.0);
        }
        let m = Calibrator::fit(&x, &y, &w, 1.0);
        let at = |z: f64| {
            let mut v = [0.0; NF];
            v[1] = z;
            m.predict(&v)
        };
        assert!(at(2.0) > 0.9 && at(-2.0) < 0.1 && (at(0.0) - 0.5).abs() < 0.08, "{} {} {}", at(2.0), at(-2.0), at(0.0));
        let l = score(&x.iter().zip(&y).map(|(v, yi)| (m.predict(v), *yi, 1.0)).collect::<Vec<_>>());
        assert!(l.brier < 0.12 && l.log_loss.is_finite());
    }

    #[test]
    fn scores_match_hand_values() {
        let s = score(&[(0.8, true, 1.0), (0.3, false, 1.0)]);
        assert!((s.brier - (0.04 + 0.09) / 2.0).abs() < 1e-12);
        assert!((s.log_loss - (-(0.8f64.ln()) - (0.7f64.ln())) / 2.0).abs() < 1e-12);
    }

    #[test]
    fn lead_lag_finds_a_two_second_lead() {
        // BRTI repeats the exchange two seconds later.
        let mut s = 5u64;
        let mut rnd = move || {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((s >> 33) as f64) / (1u64 << 31) as f64 - 0.5
        };
        let mut ex = vec![90_000.0];
        for _ in 0..3000 {
            let l = *ex.last().unwrap();
            ex.push(l * (1.0 + rnd() * 0.0004));
        }
        let rows: Vec<Row> = (0..ex.len())
            .map(|i| {
                let mut r = Row::empty();
                r.ts = 1_800_000_000 + i as i64;
                r.px[1] = ex[i];
                r.brti = if i >= 2 { ex[i - 2] } else { ex[0] };
                r
            })
            .collect();
        let ll = lead_lag(&rows, 6);
        let k = ll.iter().find(|l| l.venue == "kraken").unwrap();
        assert!((k.lead_ms - 2000.0).abs() < 150.0, "{}", k.lead_ms);
        assert!(k.corr_peak > 0.95);
    }

    #[test]
    fn config_round_trips_and_rejects_bad_values() {
        let rows = synth_rows(30, 21);
        let ws = build_windows(&rows, &FeatureParams::default(), 60.0);
        let x: Vec<[f64; NF]> = ws.iter().flat_map(|w| w.samples.iter().map(|f| f.vector())).collect();
        let y: Vec<bool> = ws.iter().flat_map(|w| w.samples.iter().map(move |_| w.yes.unwrap())).collect();
        let w = vec![1.0; x.len()];
        let cfg = RegimeConfig {
            version: CONFIG_VERSION,
            model_id: "t".into(),
            created_utc: "2026-12-21T00:00:00Z".into(),
            shadow_only: true,
            enable_live: false,
            grid_step_secs: 60.0,
            features: FeatureParams::default(),
            calibrator: Calibrator::fit(&x, &y, &w, 10.0),
            gate: GateConfig::default(),
            cuts: RegimeCuts { vol_lo: 1e-5, vol_hi: 2e-5 },
            approved_regimes: vec![],
            notes: String::new(),
        };
        cfg.validate().unwrap();
        let path = std::env::temp_dir().join("regime_cfg_test.json");
        cfg.save(path.to_str().unwrap()).unwrap();
        let back = RegimeConfig::load(path.to_str().unwrap()).unwrap();
        assert_eq!(serde_json::to_string(&back).unwrap(), serde_json::to_string(&cfg).unwrap());
        assert!((back.calibrator.bias - cfg.calibrator.bias).abs() < 1e-12);
        assert!(!cfg.live_allowed());
        let mut bad = cfg.clone();
        bad.version = 99;
        assert!(bad.validate().is_err());
        let mut bad = cfg.clone();
        bad.calibrator.coef[0] = f64::NAN;
        assert!(bad.validate().is_err());
        let mut bad = cfg.clone();
        bad.gate.buffer = -0.1;
        assert!(bad.validate().is_err());
        assert!(RegimeConfig::load("/nonexistent/regime.json").is_err());
    }

    #[test]
    fn shadow_logs_each_window_and_never_trades_without_approval() {
        let rows = synth_rows(3, 5);
        let ws = build_windows(&rows, &FeatureParams::default(), 60.0);
        let x: Vec<[f64; NF]> = ws.iter().flat_map(|w| w.samples.iter().map(|f| f.vector())).collect();
        let y: Vec<bool> = ws.iter().flat_map(|w| w.samples.iter().map(move |_| w.yes.unwrap())).collect();
        let cfg = RegimeConfig {
            version: CONFIG_VERSION,
            model_id: "t".into(),
            created_utc: String::new(),
            shadow_only: true,
            enable_live: false,
            grid_step_secs: 60.0,
            features: FeatureParams::default(),
            calibrator: Calibrator::fit(&x, &y, &vec![1.0; x.len()], 1.0),
            gate: GateConfig { buffer: 0.0, slippage: 0.0, ..GateConfig::default() },
            cuts: RegimeCuts { vol_lo: 0.0, vol_hi: 1.0 },
            approved_regimes: vec![],
            notes: String::new(),
        };
        let mut sh = Shadow::new(cfg.clone());
        let mut lines: Vec<String> = rows.iter().flat_map(|r| sh.on_row(r)).collect();
        // no approved regimes: no trade lines, and the two settled windows say SKIP
        assert!(lines.iter().all(|l| !l.contains("regime_shadow_trade")));
        assert_eq!(lines.iter().filter(|l| l.contains("regime_shadow_window")).count(), 2);
        assert!(lines.iter().all(|l| l.contains("\"SKIP\"") || !l.contains("regime_shadow_window")));
        // approving every regime lets trades through, with a hypothetical PnL on the settled line
        let mut c2 = cfg;
        let cuts = c2.cuts.clone();
        c2.approved_regimes = ws.iter().flat_map(|w| w.samples.iter().map(|f| regime_key(f, &cuts))).collect();
        let mut sh = Shadow::new(c2);
        lines = rows.iter().flat_map(|r| sh.on_row(r)).collect();
        assert!(lines.iter().any(|l| l.contains("regime_shadow_trade")));
        assert!(lines.iter().filter(|l| l.contains("\"TRADE_")).count() >= 1);
        assert!(lines.iter().any(|l| l.contains("hypothetical_pnl_per_contract")));
    }

    #[test]
    fn csv_and_timestamps_parse() {
        assert_eq!(parse_ts("2026-12-10 01:00:00+00"), parse_ts("2026-12-10T01:00:00Z"));
        assert!(parse_ts("2026-12-10T01:00:00Z").is_some());
        assert_eq!(parse_ts("2026-12-10T01:00:00.250+00:00"), parse_ts("2026-12-10T01:00:00Z"));
        let rows = read_csv("ts,ticker,secs_left,strike,yes_bid,yes_ask,brti,other\n2026-12-10 01:00:01+00,KX-1,899,90000,0.49,0.51,90010.5,zz\n2026-12-10 01:00:00+00,KX-1,900,90000,,0.51,90000,zz\n");
        assert_eq!(rows.len(), 2);
        assert!(rows[0].ts < rows[1].ts);
        assert!(rows[0].yes_bid.is_nan());
        assert_eq!(rows[1].brti, 90010.5);
    }
}
