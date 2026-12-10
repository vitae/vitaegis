/// Realized BTC volatility from two sources: Coinbase 15-minute candles (hours of history,
/// refreshed every few minutes) and the live tick stream (last ~30 minutes). The horizon
/// vol used for pricing takes the larger of the two, which pushes probabilities toward
/// 50% when the market is jumpy and keeps the edge estimate conservative.
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

const TICK_WINDOW_SECS: i64 = 30 * 60;
const TICK_BAR_SECS: i64 = 5;
/// One-minute closes kept for the chart rule, and the fewest one-minute moves it will price on.
const MINUTE_KEEP: usize = 62;
const MINUTE_MIN_RETURNS: usize = 30;

#[derive(Default)]
pub struct VolState {
    /// Stdev of 15-minute log returns from candles.
    candle_sigma_15m: Option<f64>,
    /// Stdev of 5-second log returns from ticks, scaled to 15 minutes.
    tick_sigma_15m: Option<f64>,
    ticks: VecDeque<(i64, f64)>,
    last_bar: Option<(i64, f64)>,
    /// (minute index, last price seen in it), oldest first.
    minute_closes: VecDeque<(i64, f64)>,
    /// Coinbase trades from the ticker channel, (unix seconds, size signed by the taker: + bought, - sold).
    flow: VecDeque<(i64, f64)>,
    /// Coinbase top of book (best bid size, best ask size) in BTC.
    top: Option<(f64, f64)>,
}

/// Coinbase trades kept for the flow features.
const FLOW_KEEP_SECS: i64 = 300;

pub type SharedVol = Arc<Mutex<VolState>>;

pub fn shared() -> SharedVol {
    Arc::new(Mutex::new(VolState::default()))
}

impl VolState {
    pub fn push_tick(&mut self, ts: i64, price: f64) {
        self.push_minute(ts, price);
        let bar = ts - ts.rem_euclid(TICK_BAR_SECS);
        match self.last_bar {
            Some((b, _)) if b == bar => self.last_bar = Some((bar, price)),
            Some((b, p)) => {
                self.ticks.push_back((b, p));
                self.last_bar = Some((bar, price));
                let _ = b;
            }
            None => self.last_bar = Some((bar, price)),
        }
        while self.ticks.front().map_or(false, |(t, _)| ts - t > TICK_WINDOW_SECS) {
            self.ticks.pop_front();
        }
        if self.ticks.len() >= 24 {
            let rets: Vec<f64> = self.ticks.iter().zip(self.ticks.iter().skip(1)).map(|((_, a), (_, b))| (b / a).ln()).collect();
            let sd = stdev(&rets);
            self.tick_sigma_15m = Some(sd * ((900.0 / TICK_BAR_SECS as f64).sqrt()));
        }
    }

    fn push_minute(&mut self, ts: i64, price: f64) {
        let m = ts.div_euclid(60);
        match self.minute_closes.back_mut() {
            Some((last, p)) if *last == m => *p = price,
            Some((last, _)) if *last > m => {}
            _ => self.minute_closes.push_back((m, price)),
        }
        while self.minute_closes.len() > MINUTE_KEEP {
            self.minute_closes.pop_front();
        }
    }

    /// Fill the minutes before the bot's own ticks from Coinbase one-minute candles: (minute start, close).
    pub fn seed_minutes(&mut self, rows: &[(i64, f64)]) {
        let first_own = self.minute_closes.front().map(|(m, _)| *m);
        let mut merged: Vec<(i64, f64)> = rows.iter().map(|(t, p)| (t.div_euclid(60), *p)).filter(|(m, _)| first_own.map_or(true, |f| *m < f)).collect();
        merged.sort_by_key(|(m, _)| *m);
        merged.extend(self.minute_closes.iter().copied());
        let skip = merged.len().saturating_sub(MINUTE_KEEP);
        self.minute_closes = merged.into_iter().skip(skip).collect();
    }

    /// Volatility per square-root second from the completed one-minute closes of the last hour, or None on
    /// fewer than 30 one-minute moves.
    pub fn sigma_per_sec(&self, now: i64) -> Option<f64> {
        self.sigma_per_sec_over(now, 60, MINUTE_MIN_RETURNS)
    }

    /// Volatility per square-root second from the completed one-minute closes of the last `minutes`, or None on
    /// fewer than `min_returns` one-minute moves.
    pub fn sigma_per_sec_over(&self, now: i64, minutes: i64, min_returns: usize) -> Option<f64> {
        let cur = now.div_euclid(60);
        let done: Vec<(i64, f64)> = self.minute_closes.iter().copied().filter(|(m, _)| *m < cur && *m >= cur - minutes).collect();
        let sq: Vec<f64> = done.windows(2).filter(|w| w[1].0 == w[0].0 + 1 && w[0].1 > 0.0 && w[1].1 > 0.0).map(|w| (w[1].1 / w[0].1).ln().powi(2)).collect();
        if sq.len() < min_returns {
            return None;
        }
        Some((sq.iter().sum::<f64>() / sq.len() as f64 / 60.0).sqrt()).filter(|s| *s > 0.0)
    }

    pub fn set_candle_sigma(&mut self, sigma_15m: f64) {
        self.candle_sigma_15m = Some(sigma_15m);
    }

    /// 15-minute sigma used for pricing, or None until either source has data.
    pub fn sigma_15m(&self) -> Option<f64> {
        match (self.candle_sigma_15m, self.tick_sigma_15m) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        }
    }

    /// Total vol over `secs` seconds (sigma_15m * sqrt(secs / 900)).
    pub fn sigma_for(&self, secs: f64) -> Option<f64> {
        self.sigma_15m().map(|s| s * (secs.max(1.0) / 900.0).sqrt())
    }

    /// Log return of spot over the last `secs` seconds, from the tick bars.
    pub fn momentum(&self, secs: i64) -> Option<f64> {
        let (now_bar, now_price) = self.last_bar?;
        let cutoff = now_bar - secs;
        let (_, then_price) = self.ticks.iter().find(|(t, _)| *t >= cutoff).copied()?;
        if then_price <= 0.0 {
            return None;
        }
        Some((now_price / then_price).ln())
    }

    /// The signed run of completed one-minute closes: +3 means the last three closes each rose, -2 that the last two fell.
    pub fn streak(&self, now: i64) -> Option<i64> {
        let cur = now.div_euclid(60);
        let px: Vec<f64> = self.minute_closes.iter().filter(|(m, p)| *m < cur && *p > 0.0).map(|(_, p)| *p).collect();
        if px.len() < 2 {
            return None;
        }
        let mut run = 0i64;
        for i in (1..px.len()).rev() {
            let up = px[i] > px[i - 1];
            if px[i] == px[i - 1] {
                break;
            }
            if run == 0 {
                run = if up { 1 } else { -1 };
            } else if (run > 0) == up {
                run += if up { 1 } else { -1 };
            } else {
                break;
            }
        }
        Some(run)
    }

    /// The plain average of the last `minutes` completed one-minute closes, or None on fewer than `min_closes`.
    pub fn mean_close(&self, now: i64, minutes: i64, min_closes: usize) -> Option<f64> {
        let cur = now.div_euclid(60);
        let px: Vec<f64> = self.minute_closes.iter().filter(|(m, p)| *m < cur && *m >= cur - minutes && *p > 0.0).map(|(_, p)| *p).collect();
        if px.len() < min_closes {
            return None;
        }
        Some(px.iter().sum::<f64>() / px.len() as f64)
    }

    /// One Coinbase ticker message: on the ticker channel `side` is the taker's, so "buy" is a taker buy (until Dec 10
    /// it was read as the maker's and `cb_net*` logged before then has the opposite sign; the matches channel's `cbm_*`
    /// agrees with this). Logged as features only; no rule reads them.
    pub fn push_flow(&mut self, ts: i64, taker_side: &str, size: f64, top: Option<(f64, f64)>) {
        let signed = match taker_side {
            "buy" => size,
            "sell" => -size,
            _ => 0.0,
        };
        if size > 0.0 && signed != 0.0 {
            self.flow.push_back((ts, signed));
        }
        while self.flow.front().map_or(false, |(t, _)| ts - t > FLOW_KEEP_SECS) {
            self.flow.pop_front();
        }
        if let Some(t) = top.filter(|(b, a)| *b >= 0.0 && *a >= 0.0) {
            self.top = Some(t);
        }
    }

    /// Taker buys minus taker sells and their total, in BTC, over the last `secs` seconds.
    pub fn flow(&self, now: i64, secs: i64) -> (f64, f64) {
        self.flow.iter().filter(|(t, _)| now - t < secs).fold((0.0, 0.0), |(n, v), (_, x)| (n + x, v + x.abs()))
    }

    /// Taker buys minus taker sells and their total, in BTC, during second `s`.
    pub fn flow_in(&self, s: i64) -> (f64, f64) {
        self.flow.iter().filter(|(t, _)| *t == s).fold((0.0, 0.0), |(n, v), (_, x)| (n + x, v + x.abs()))
    }

    /// The newest Coinbase price seen.
    pub fn last_price(&self) -> Option<f64> {
        self.minute_closes.back().map(|(_, p)| *p)
    }

    /// Coinbase top-of-book imbalance, (bid size - ask size) / (bid size + ask size).
    pub fn top_imbalance(&self) -> Option<f64> {
        self.top.filter(|(b, a)| b + a > 0.0).map(|(b, a)| (b - a) / (b + a))
    }

    /// BTC about `secs` seconds ago: the close of the last completed minute at or before then, or None when that
    /// minute is missing.
    pub fn close_ago(&self, now: i64, secs: i64) -> Option<f64> {
        let want = (now - secs).div_euclid(60) - 1;
        self.minute_closes.iter().rev().find(|(m, _)| *m == want).map(|(_, p)| *p).filter(|p| *p > 0.0)
    }

    /// Low and high of the one-minute closes of the last `minutes`, the current minute included, or None on fewer
    /// than `min_closes` of them.
    pub fn range_over(&self, now: i64, minutes: i64, min_closes: usize) -> Option<(f64, f64)> {
        let cur = now.div_euclid(60);
        let px: Vec<f64> = self.minute_closes.iter().filter(|(m, p)| *m >= cur - minutes && *m <= cur && *p > 0.0).map(|(_, p)| *p).collect();
        if px.len() < min_closes {
            return None;
        }
        Some((px.iter().cloned().fold(f64::INFINITY, f64::min), px.iter().cloned().fold(f64::NEG_INFINITY, f64::max)))
    }
}

fn stdev(xs: &[f64]) -> f64 {
    if xs.len() < 2 {
        return 0.0;
    }
    let n = xs.len() as f64;
    let mean = xs.iter().sum::<f64>() / n;
    (xs.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / (n - 1.0)).sqrt()
}

/// Pull the last ~3.5 days of 15-minute candles from Coinbase and return the stdev of
/// close-to-close log returns.
pub async fn fetch_candle_sigma_15m(client: &reqwest::Client) -> Result<f64, Box<dyn std::error::Error>> {
    let v: serde_json::Value = client
        .get("https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=900")
        .header("User-Agent", "kalshirust/0.1")
        .send()
        .await?
        .json()
        .await?;
    let mut closes: Vec<f64> = v
        .as_array()
        .ok_or("candles: not an array")?
        .iter()
        .filter_map(|c| c.get(4).and_then(|x| x.as_f64()))
        .collect();
    closes.reverse();
    if closes.len() < 20 {
        return Err("candles: too few rows".into());
    }
    let rets: Vec<f64> = closes.windows(2).map(|w| (w[1] / w[0]).ln()).collect();
    Ok(stdev(&rets))
}

/// The last five hours of Coinbase one-minute candles as (minute start, close).
pub async fn fetch_minute_closes(client: &reqwest::Client) -> Result<Vec<(i64, f64)>, Box<dyn std::error::Error>> {
    let v: serde_json::Value = client
        .get("https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60")
        .header("User-Agent", "kalshirust/0.1")
        .send()
        .await?
        .json()
        .await?;
    let rows: Vec<(i64, f64)> = v
        .as_array()
        .ok_or("minute candles: not an array")?
        .iter()
        .filter_map(|c| Some((c.get(0)?.as_i64()?, c.get(4)?.as_f64()?)))
        .collect();
    if rows.len() < MINUTE_MIN_RETURNS {
        return Err("minute candles: too few rows".into());
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flow_signs_trades_by_the_taker() {
        let mut s = VolState::default();
        s.push_flow(100, "buy", 2.0, Some((3.0, 1.0)));
        s.push_flow(110, "sell", 0.5, None);
        s.push_flow(500, "buy", 1.0, None);
        assert_eq!(s.flow(500, 60), (1.0, 1.0));
        s.push_flow(130, "buy", 0.0, None);
        assert_eq!(s.flow(130, 60), (1.0, 1.0));
        assert_eq!(s.top_imbalance(), Some(0.5));
    }

    #[test]
    fn close_ago_reads_the_minute_that_ended_by_then() {
        let mut s = VolState::default();
        for m in 0..20i64 {
            s.push_tick(m * 60 + 30, 100.0 + m as f64);
        }
        assert_eq!(s.close_ago(19 * 60 + 10, 60), Some(117.0));
        assert_eq!(s.close_ago(19 * 60 + 10, 900), Some(103.0));
        assert_eq!(s.close_ago(19 * 60 + 10, 3600), None);
    }

    #[test]
    fn minute_vol_reads_completed_one_minute_closes() {
        let mut s = VolState::default();
        assert!(s.sigma_per_sec(0).is_none());
        for m in 0..40i64 {
            s.push_tick(m * 60 + 5, 100.0);
            s.push_tick(m * 60 + 55, if m % 2 == 0 { 100.0 } else { 100.1 });
        }
        let want = (100.1f64 / 100.0).ln() / 60f64.sqrt();
        assert!((s.sigma_per_sec(40 * 60 + 1).unwrap() - want).abs() < 1e-12);
        assert!(s.sigma_per_sec(20 * 60).is_none());
    }

    #[test]
    fn the_streak_counts_consecutive_minute_closes_one_way() {
        let mut s = VolState::default();
        assert!(s.streak(600).is_none());
        for (m, p) in [(0, 100.0), (1, 101.0), (2, 100.5), (3, 100.7), (4, 100.9), (5, 101.2)] {
            s.push_tick(m * 60 + 30, p);
        }
        assert_eq!(s.streak(6 * 60 + 1), Some(3), "closes 100.5 -> 100.7 -> 100.9 -> 101.2: three rises");
        s.push_tick(6 * 60 + 30, 101.0);
        assert_eq!(s.streak(7 * 60 + 1), Some(-1));
        assert_eq!(s.streak(6 * 60 + 1), Some(3), "the minute in progress is not counted");
    }

    #[test]
    fn a_shorter_minute_vol_reads_only_its_own_minutes() {
        let mut s = VolState::default();
        // A quiet first half hour, then a loud quarter hour: the 15-minute sigma sees only the loud part.
        for m in 0..45i64 {
            let p = if m < 30 { 100.0 } else if m % 2 == 0 { 100.0 } else { 101.0 };
            s.push_tick(m * 60 + 30, p);
        }
        let now = 45 * 60 + 1;
        let loud = (101.0f64 / 100.0).ln() / 60f64.sqrt();
        assert!((s.sigma_per_sec_over(now, 15, 12).unwrap() - loud).abs() < 1e-12);
        assert!(s.sigma_per_sec_over(now, 60, 30).unwrap() < loud);
        assert!(s.sigma_per_sec_over(now, 15, 15).is_none(), "fourteen moves is not fifteen");
    }

    #[test]
    fn minute_vol_is_seeded_from_candles_before_the_first_tick() {
        let mut s = VolState::default();
        s.push_tick(50 * 60 + 1, 100.0);
        let rows: Vec<(i64, f64)> = (0..55i64).map(|m| (m * 60, if m % 2 == 0 { 100.0 } else { 100.1 })).collect();
        s.seed_minutes(&rows);
        assert_eq!(s.minute_closes.len(), 51);
        assert!(s.sigma_per_sec(51 * 60).is_some());
    }

    #[test]
    fn tick_vol_builds_after_enough_bars() {
        let mut s = VolState::default();
        let mut p = 100.0;
        for i in 0..400 {
            p *= if i % 2 == 0 { 1.001 } else { 0.999 };
            s.push_tick(i * 5, p);
        }
        assert!(s.sigma_15m().unwrap() > 0.0);
    }

    #[test]
    fn horizon_scaling_is_sqrt_time() {
        let mut s = VolState::default();
        s.set_candle_sigma(0.002);
        let a = s.sigma_for(900.0).unwrap();
        let b = s.sigma_for(3600.0).unwrap();
        assert!((b / a - 2.0).abs() < 1e-9);
    }
}
