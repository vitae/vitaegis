//! Pre-trade guards for real-money KXBTC15M orders (audit Dec 15): stake sizing on a fraction of Kelly, a pause after
//! any real loss, feed-health checks, a volatility-scaled cushion from the strike, and the final-minute BRTI
//! lock. Everything here is pure so it can be tested without the exchange.

pub const WINDOW_SECS: i64 = 900;

/// Kalshi's taker fee per contract: 0.07 * P * (1 - P). Maker fees are 0.0175 * P * (1 - P) times the series'
/// maker multiplier, which is 0 unless Kalshi's fee schedule lists the series.
pub fn taker_fee(price: f64) -> f64 {
    0.07 * price * (1.0 - price)
}

/// Wilson lower bound on a win rate, `z` standard errors down.
pub fn wilson_lower(wins: usize, n: usize, z: f64) -> f64 {
    if n == 0 {
        return 0.0;
    }
    let n = n as f64;
    let p = wins as f64 / n;
    let z2 = z * z;
    let centre = p + z2 / (2.0 * n);
    let spread = z * (p * (1.0 - p) / n + z2 / (4.0 * n * n)).sqrt();
    ((centre - spread) / (1.0 + z2 / n)).max(0.0)
}

/// Full-Kelly share of the bankroll for buying a binary at `price` that wins with `p_win`, paying `fee` a contract.
pub fn kelly_fraction(p_win: f64, price: f64, fee: f64) -> f64 {
    let cost = price + fee;
    if !(0.0..1.0).contains(&cost) || cost <= 0.0 {
        return 0.0;
    }
    let b = (1.0 - cost) / cost;
    ((p_win * b - (1.0 - p_win)) / b).max(0.0)
}

#[derive(Debug, Clone, Copy)]
pub struct Sizing {
    /// Share of full Kelly to bet (0.25 = quarter Kelly).
    pub kelly_mult: f64,
    /// Never more than this share of the balance on one order, whatever Kelly says.
    pub max_frac: f64,
    /// Orders smaller than this are not worth the fee rounding: bet nothing.
    pub min_dollars: f64,
}

pub const DEFAULT_SIZING: Sizing = Sizing { kelly_mult: 0.25, max_frac: 0.10, min_dollars: 1.0 };

/// The win chance a stake is sized on: the model's, but never above the Wilson lower bound (1 standard error) of the
/// rule's settled real record pooled with a prior record, so a short hot streak cannot inflate the bet.
pub fn sizing_p(p_model: f64, record: (usize, usize), prior: (usize, usize)) -> f64 {
    let (w, n) = (record.0 + prior.0, record.1 + prior.1);
    p_model.min(wilson_lower(w, n, 1.0))
}

/// Dollars to stake: `s.kelly_mult` of Kelly on `p_win`, capped at `s.max_frac` of the balance; 0 when there is no edge.
pub fn stake(balance: f64, p_win: f64, price: f64, s: &Sizing) -> f64 {
    let f = (kelly_fraction(p_win, price, taker_fee(price)) * s.kelly_mult).min(s.max_frac);
    let dollars = balance.max(0.0) * f;
    if dollars < s.min_dollars { 0.0 } else { dollars }
}

/// True while real entries are paused after a real loss: from the losing window's close for `windows` more windows.
pub fn loss_pause(last_loss_close_ts: Option<i64>, now: i64, windows: i64) -> bool {
    last_loss_close_ts.map_or(false, |c| windows > 0 && now < c + windows * WINDOW_SECS)
}

/// How fresh the inputs to a real order are, as measured just before it is sent.
#[derive(Debug, Clone, Copy, Default)]
pub struct FeedHealth {
    /// Milliseconds since the last Coinbase price.
    pub spot_age_ms: Option<i64>,
    /// Milliseconds since the last Kalshi book or ticker message for this window.
    pub book_age_ms: Option<i64>,
    /// Local clock less the newest published BRTI print, in seconds. Kalshi's file runs ~3 s behind; a large or
    /// negative value means the feed stalled or the VPS clock drifted.
    pub brti_lag_secs: Option<i64>,
    /// YES ask less YES bid, in dollars.
    pub spread: Option<f64>,
    /// Coinbase less BRTI, in dollars.
    pub basis: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
pub struct FeedLimits {
    pub max_spot_age_ms: i64,
    pub max_book_age_ms: i64,
    pub max_brti_lag_secs: i64,
    pub min_brti_lag_secs: i64,
    pub max_spread: f64,
    pub max_basis: f64,
}

/// Dec 15 data: Coinbase-BRTI basis sd $11, 99th percentile $40 over 24 h; Kalshi's BRTI file 1-3 s behind.
pub const DEFAULT_FEED_LIMITS: FeedLimits = FeedLimits { max_spot_age_ms: 3_000, max_book_age_ms: 10_000, max_brti_lag_secs: 8, min_brti_lag_secs: -2, max_spread: 0.04, max_basis: 40.0 };

/// Why the feeds are not fit to trade on, or None when they are. A missing reading counts as a problem.
pub fn feed_problem(h: &FeedHealth, l: &FeedLimits) -> Option<String> {
    match h.spot_age_ms {
        None => return Some("no Coinbase price yet".into()),
        Some(a) if a > l.max_spot_age_ms => return Some(format!("Coinbase price {} ms old", a)),
        _ => {}
    }
    match h.book_age_ms {
        None => return Some("no Kalshi quote for this window".into()),
        Some(a) if a > l.max_book_age_ms => return Some(format!("Kalshi quote {} ms old", a)),
        _ => {}
    }
    match h.brti_lag_secs {
        None => return Some("no BRTI print yet".into()),
        Some(lag) if lag > l.max_brti_lag_secs || lag < l.min_brti_lag_secs => return Some(format!("BRTI print {} s from the local clock (feed stall or clock drift)", lag)),
        _ => {}
    }
    match h.spread {
        None => return Some("no two-sided quote".into()),
        Some(s) if s > l.max_spread + 1e-9 => return Some(format!("spread {:.0}c", s * 100.0)),
        _ => {}
    }
    match h.basis {
        Some(b) if b.abs() > l.max_basis => Some(format!("Coinbase ${:+.0} from BRTI", b)),
        _ => None,
    }
}

/// BTC's distance past the strike on `yes`'s side, less `basis_allow` dollars, in standard deviations of the move
/// still to come. `sigma_per_sec` is log-return volatility per square-root second (one-minute realized).
pub fn cushion_z(spot: f64, strike: f64, yes: bool, secs_left: f64, sigma_per_sec: f64, basis_allow: f64) -> Option<f64> {
    if !(spot > 0.0 && strike > 0.0 && secs_left > 0.0 && sigma_per_sec > 0.0) {
        return None;
    }
    let signed = if yes { spot - strike } else { strike - spot };
    Some((signed - basis_allow) / (sigma_per_sec * spot * secs_left.sqrt()))
}

/// The settlement value if BTC stays at `spot` for the rest of the window: the BRTI prints already inside the final
/// 60 seconds plus `spot` for each second still to come. `raw` is the last prints, oldest first, the newest at `as_of`.
pub fn projected_settlement(raw: &[f64], as_of: i64, close_ts: i64, spot: f64) -> f64 {
    let start = close_ts - 60;
    let known: Vec<f64> = raw.iter().enumerate().filter_map(|(i, p)| {
        let ts = as_of - (raw.len() as i64 - 1 - i as i64);
        (ts > start && ts <= close_ts).then_some(*p)
    }).collect();
    let rest = (60 - known.len() as i64).max(0) as f64;
    (known.iter().sum::<f64>() + rest * spot) / 60.0
}

pub const FINAL_LOCK_SECS: f64 = 120.0;
pub const FINAL_DIVERGE_SIGMAS: f64 = 1.0;
pub const FINAL_MIN_SIGMAS: f64 = 2.0;

/// The final-minute BRTI lock, for entries with FINAL_LOCK_SECS or less left. `rolling60` is the published 60-second
/// average now; `sigma_1m` is the one-minute standard deviation of BTC in dollars. Blocks when spot runs more than
/// FINAL_DIVERGE_SIGMAS from the average (a spike the average has not caught up with), and when the projected
/// settlement is fewer than FINAL_MIN_SIGMAS of its remaining uncertainty past the strike.
#[allow(clippy::too_many_arguments)]
pub fn final_minute_problem(secs_left: f64, spot: f64, strike: f64, yes: bool, rolling60: Option<f64>, raw: &[f64], as_of: i64, close_ts: i64, sigma_1m: f64) -> Option<String> {
    if secs_left > FINAL_LOCK_SECS {
        return None;
    }
    let Some(avg) = rolling60 else { return Some("no BRTI 60-second average".into()) };
    if sigma_1m <= 0.0 {
        return Some("no one-minute volatility".into());
    }
    if (spot - avg).abs() > FINAL_DIVERGE_SIGMAS * sigma_1m {
        return Some(format!("spot ${:+.0} from the 60 s BRTI average (over {:.1} one-minute sigmas)", spot - avg, FINAL_DIVERGE_SIGMAS));
    }
    let proj = projected_settlement(raw, as_of, close_ts, spot);
    let r = secs_left.clamp(0.0, 60.0);
    // The average of the remaining r seconds of a random walk moves sd * sqrt(r/60) / sqrt(3), scaled by r/60 of the
    // average; before the final minute the whole average is still open.
    let unknown_sd = if secs_left > 60.0 { sigma_1m * (secs_left / 60.0).sqrt() } else { sigma_1m * (r / 60.0).sqrt() / 3f64.sqrt() * (r / 60.0) };
    let margin = if yes { proj - strike } else { strike - proj };
    if margin < FINAL_MIN_SIGMAS * unknown_sd.max(1.0) {
        return Some(format!("projected settlement ${:+.0} past the strike, under {:.0} sigmas (${:.0})", margin, FINAL_MIN_SIGMAS, FINAL_MIN_SIGMAS * unknown_sd));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wilson_is_below_the_raw_rate_and_tightens_with_n() {
        let a = wilson_lower(48, 55, 1.0);
        assert!(a < 48.0 / 55.0 && (a - 0.821).abs() < 0.002, "{a}");
        assert!(wilson_lower(480, 550, 1.0) > a);
        assert_eq!(wilson_lower(0, 0, 1.0), 0.0);
    }

    #[test]
    fn kelly_needs_an_edge_after_the_fee() {
        assert_eq!(kelly_fraction(0.73, 0.73, taker_fee(0.73)), 0.0);
        let f = kelly_fraction(0.87, 0.73, taker_fee(0.73));
        assert!((f - 0.493).abs() < 0.005, "{f}");
    }

    #[test]
    fn stakes_are_quarter_kelly_capped_at_ten_percent() {
        let s = stake(1_000.0, 0.82, 0.73, &DEFAULT_SIZING);
        assert!((s - 1_000.0 * 0.297 / 4.0).abs() < 2.0, "{s}");
        assert_eq!(stake(1_000.0, 0.99, 0.73, &DEFAULT_SIZING), 100.0);
        assert_eq!(stake(1_000.0, 0.70, 0.73, &DEFAULT_SIZING), 0.0);
        assert_eq!(stake(5.0, 0.82, 0.73, &DEFAULT_SIZING), 0.0, "under a dollar is skipped");
    }

    #[test]
    fn a_hot_streak_does_not_raise_the_sizing_chance() {
        assert!((sizing_p(0.95, (13, 13), (48, 55)) - wilson_lower(61, 68, 1.0)).abs() < 1e-12);
        assert_eq!(sizing_p(0.75, (13, 13), (48, 55)), 0.75);
    }

    #[test]
    fn a_loss_pauses_the_next_windows() {
        let close = 1_000_000;
        assert!(loss_pause(Some(close), close + 10, 3));
        assert!(loss_pause(Some(close), close + 3 * 900 - 1, 3));
        assert!(!loss_pause(Some(close), close + 3 * 900, 3));
        assert!(!loss_pause(None, close, 3));
    }

    #[test]
    fn stale_or_wide_feeds_block() {
        let ok = FeedHealth { spot_age_ms: Some(200), book_age_ms: Some(800), brti_lag_secs: Some(3), spread: Some(0.01), basis: Some(5.0) };
        let l = DEFAULT_FEED_LIMITS;
        assert!(feed_problem(&ok, &l).is_none());
        assert!(feed_problem(&FeedHealth { spot_age_ms: Some(4_000), ..ok }, &l).is_some());
        assert!(feed_problem(&FeedHealth { book_age_ms: None, ..ok }, &l).is_some());
        assert!(feed_problem(&FeedHealth { brti_lag_secs: Some(12), ..ok }, &l).is_some());
        assert!(feed_problem(&FeedHealth { brti_lag_secs: Some(-5), ..ok }, &l).is_some(), "local clock behind the index");
        assert!(feed_problem(&FeedHealth { spread: Some(0.06), ..ok }, &l).is_some());
        assert!(feed_problem(&FeedHealth { basis: Some(-55.0), ..ok }, &l).is_some());
    }

    #[test]
    fn cushion_scales_with_volatility_and_time() {
        let s = 28.0 / 45_000.0 / 60f64.sqrt();
        let calm = cushion_z(45_060.0, 45_000.0, true, 600.0, s, 10.0).unwrap();
        let wild = cushion_z(45_060.0, 45_000.0, true, 600.0, 2.0 * s, 10.0).unwrap();
        assert!((calm - 50.0 / (28.0 * 10f64.sqrt())).abs() < 0.01 && (wild - calm / 2.0).abs() < 1e-9);
        assert!(cushion_z(45_060.0, 45_000.0, false, 600.0, s, 10.0).unwrap() < 0.0, "the losing side is negative");
    }

    #[test]
    fn projected_settlement_mixes_known_prints_and_spot() {
        let close = 10_000;
        let raw: Vec<f64> = (0..60).map(|_| 100.0).collect();
        assert!((projected_settlement(&raw, close - 30, close, 130.0) - 115.0).abs() < 1e-9, "30 known at 100, 30 to come at 130");
        assert!((projected_settlement(&raw, close - 70, close, 130.0) - 130.0).abs() < 1e-9, "none known yet");
    }

    #[test]
    fn the_final_minute_lock_blocks_spikes_and_thin_margins() {
        let close = 10_000;
        let raw: Vec<f64> = vec![45_100.0; 60];
        assert!(final_minute_problem(300.0, 45_000.0, 44_000.0, true, None, &raw, close - 300, close, 30.0).is_none(), "outside the lock");
        assert!(final_minute_problem(90.0, 45_100.0, 45_000.0, true, Some(45_100.0), &raw, close - 93, close, 30.0).is_none(), "$100 clear with 90 s left");
        assert!(final_minute_problem(90.0, 45_150.0, 45_000.0, true, Some(45_100.0), &raw, close - 93, close, 30.0).is_some(), "spot $50 off the average");
        assert!(final_minute_problem(90.0, 45_040.0, 45_000.0, true, Some(45_040.0), &raw, close - 93, close, 30.0).is_some(), "$40 is under 2 sigmas of 90 s");
        assert!(final_minute_problem(30.0, 45_020.0, 45_000.0, true, Some(45_020.0), &[45_020.0; 60], close - 33, close, 30.0).is_none(), "half known, $20 clear");
    }
}
