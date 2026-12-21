//! Stale-feed kill switch and loss caps. Pure: callers feed in readings and the current time.

use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Copy)]
pub struct BreakerConfig {
    pub max_stale_ms: i64,
    pub min_exchanges: usize,
    /// Healthy for this long, continuously, before a tripped breaker clears.
    pub recovery_ms: i64,
    /// Dollars at risk in one window; 0 = off.
    pub max_window_loss_usd: f64,
    /// Realized loss for the UTC day; 0 = off.
    pub max_daily_loss_usd: f64,
}

pub const DEFAULT_BREAKER: BreakerConfig = BreakerConfig { max_stale_ms: 1_500, min_exchanges: 2, recovery_ms: 3_000, max_window_loss_usd: 0.0, max_daily_loss_usd: 0.0 };

/// Ages in milliseconds; None means the stream has never delivered.
#[derive(Debug, Clone, Copy, Default)]
pub struct Readings {
    pub proxy_age_ms: Option<i64>,
    pub kalshi_book_age_ms: Option<i64>,
    pub brti_age_ms: Option<i64>,
    pub healthy_exchanges: usize,
}

pub fn feed_problem(r: &Readings, c: &BreakerConfig) -> Option<String> {
    for (name, age) in [("Coinbase/BRTI proxy", r.proxy_age_ms), ("Kalshi order book", r.kalshi_book_age_ms), ("BRTI history", r.brti_age_ms)] {
        match age {
            None => return Some(format!("{} has no data", name)),
            Some(a) if a > c.max_stale_ms => return Some(format!("{} lagging {} ms (limit {} ms)", name, a, c.max_stale_ms)),
            _ => {}
        }
    }
    (r.healthy_exchanges < c.min_exchanges).then(|| format!("only {} spot exchange(s) healthy, need {}", r.healthy_exchanges, c.min_exchanges))
}

#[derive(Debug, Default)]
pub struct Breaker {
    reason: Option<String>,
    healthy_since_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Change {
    Tripped(String),
    Cleared,
    None,
}

impl Breaker {
    pub fn tripped(&self) -> Option<&str> {
        self.reason.as_deref()
    }

    /// Trips at once on any problem; clears after `recovery_ms` of unbroken health.
    pub fn check(&mut self, now_ms: i64, r: &Readings, c: &BreakerConfig) -> Change {
        match feed_problem(r, c) {
            Some(why) => {
                self.healthy_since_ms = None;
                let new = self.reason.is_none();
                self.reason = Some(why.clone());
                if new { Change::Tripped(why) } else { Change::None }
            }
            None => {
                if self.reason.is_none() {
                    return Change::None;
                }
                let since = *self.healthy_since_ms.get_or_insert(now_ms);
                if now_ms - since >= c.recovery_ms {
                    self.reason = None;
                    self.healthy_since_ms = None;
                    Change::Cleared
                } else {
                    Change::None
                }
            }
        }
    }
}

/// Why new orders are halted by a dollar cap, or None. `window_at_risk` is what is already staked in this window;
/// `daily_pnl` today's realized P&L (negative = loss).
pub fn loss_cap_problem(window_at_risk: f64, new_stake: f64, daily_pnl: f64, c: &BreakerConfig) -> Option<String> {
    if c.max_daily_loss_usd > 0.0 && daily_pnl <= -c.max_daily_loss_usd {
        return Some(format!("daily loss ${:.2} reached the ${:.2} cap", -daily_pnl, c.max_daily_loss_usd));
    }
    if c.max_window_loss_usd > 0.0 && window_at_risk + new_stake > c.max_window_loss_usd + 1e-9 {
        return Some(format!("window risk ${:.2} + ${:.2} would pass the ${:.2} cap", window_at_risk, new_stake, c.max_window_loss_usd));
    }
    None
}

pub fn config_from_env() -> BreakerConfig {
    let f = |k: &str, d: f64| std::env::var(k).ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(d);
    BreakerConfig {
        max_stale_ms: f("BREAKER_MAX_STALE_MS", DEFAULT_BREAKER.max_stale_ms as f64) as i64,
        min_exchanges: f("BREAKER_MIN_EXCHANGES", DEFAULT_BREAKER.min_exchanges as f64) as usize,
        recovery_ms: f("BREAKER_RECOVERY_MS", DEFAULT_BREAKER.recovery_ms as f64) as i64,
        max_window_loss_usd: f("MAX_WINDOW_LOSS_USD", 0.0),
        max_daily_loss_usd: f("MAX_DAILY_LOSS_USD", 0.0),
    }
}

/// BREAKER_ENFORCE=true makes a trip block real entries; otherwise it is logged and shown on the HUD only.
pub fn enforcing() -> bool {
    std::env::var("BREAKER_ENFORCE").map_or(false, |v| v == "true" || v == "1")
}

static GLOBAL: OnceLock<Mutex<Breaker>> = OnceLock::new();

pub fn global() -> &'static Mutex<Breaker> {
    GLOBAL.get_or_init(|| Mutex::new(Breaker::default()))
}

pub fn tripped_reason() -> Option<String> {
    global().lock().unwrap().tripped().map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok() -> Readings {
        Readings { proxy_age_ms: Some(200), kalshi_book_age_ms: Some(300), brti_age_ms: Some(900), healthy_exchanges: 3 }
    }

    #[test]
    fn any_stale_stream_or_too_few_exchanges_trips_at_once() {
        let c = DEFAULT_BREAKER;
        let mut b = Breaker::default();
        assert_eq!(b.check(0, &ok(), &c), Change::None);
        let why = match b.check(100, &Readings { kalshi_book_age_ms: Some(1_800), ..ok() }, &c) {
            Change::Tripped(w) => w,
            o => panic!("{o:?}"),
        };
        assert!(why.contains("Kalshi order book") && why.contains("1800"), "{why}");
        assert!(b.tripped().is_some());
        assert!(feed_problem(&Readings { healthy_exchanges: 1, ..ok() }, &c).unwrap().contains("only 1"));
        assert!(feed_problem(&Readings { brti_age_ms: None, ..ok() }, &c).unwrap().contains("BRTI history"));
    }

    #[test]
    fn it_clears_only_after_three_clean_seconds() {
        let c = DEFAULT_BREAKER;
        let mut b = Breaker::default();
        b.check(0, &Readings { proxy_age_ms: Some(5_000), ..ok() }, &c);
        assert_eq!(b.check(1_000, &ok(), &c), Change::None);
        assert_eq!(b.check(3_900, &ok(), &c), Change::None, "2.9 s healthy is not enough");
        assert_eq!(b.check(4_000, &ok(), &c), Change::Cleared);
        assert!(b.tripped().is_none());
    }

    #[test]
    fn a_blip_during_recovery_restarts_the_clock() {
        let c = DEFAULT_BREAKER;
        let mut b = Breaker::default();
        b.check(0, &Readings { healthy_exchanges: 0, ..ok() }, &c);
        b.check(1_000, &ok(), &c);
        b.check(2_000, &Readings { proxy_age_ms: Some(9_000), ..ok() }, &c);
        assert_eq!(b.check(4_500, &ok(), &c), Change::None);
        assert_eq!(b.check(7_500, &ok(), &c), Change::Cleared);
    }

    #[test]
    fn loss_caps_halt_new_orders() {
        let c = BreakerConfig { max_window_loss_usd: 20.0, max_daily_loss_usd: 50.0, ..DEFAULT_BREAKER };
        assert!(loss_cap_problem(10.0, 10.0, 0.0, &c).is_none());
        assert!(loss_cap_problem(10.0, 10.5, 0.0, &c).unwrap().contains("window"));
        assert!(loss_cap_problem(0.0, 5.0, -50.0, &c).unwrap().contains("daily"));
        assert!(loss_cap_problem(1e6, 1e6, -1e6, &DEFAULT_BREAKER).is_none(), "caps off by default");
    }
}
