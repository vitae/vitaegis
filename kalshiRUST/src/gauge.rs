//! Win gauge for the HUD (owner, Dec 24: "add a ranking gauge that analyzes the chart patterns and bitcoin volatility and gives
//! us a scale ... of how likely we are to take winning trades vs skipping them. We want to track the sigma score for each window").
//! It describes the window. No rule, stake or order reads it.
use serde_json::{json, Value};

/// Upper edges of the sigma bands of `LEADER_WIN`; the last band is everything above.
const SIGMA_EDGES: [f64; 9] = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0];
/// How often the leading side went on to win, by sigmas ahead of the strike (columns) and time left (rows: 10-15 minutes,
/// 5-10, under 5). Measured on 1,306 windows of Dec 10-24, one reading a window a cell; the two halves of the period agree
/// within 3 points wherever a cell has 100+ windows. Thin cells (2+ sigmas early) are held at 0.97, and nothing reads above 0.99.
const LEADER_WIN: [[f64; 10]; 3] = [
    [0.54, 0.64, 0.72, 0.77, 0.85, 0.90, 0.95, 0.95, 0.97, 0.97],
    [0.59, 0.69, 0.77, 0.84, 0.89, 0.93, 0.95, 0.96, 0.98, 0.99],
    [0.55, 0.69, 0.77, 0.86, 0.90, 0.94, 0.96, 0.98, 0.99, 0.99],
];
/// Five-minute volatility against the hour's: under CALM_BELOW is calm, CHOPPY_FROM or more is choppy.
pub const CALM_BELOW: f64 = 0.8;
pub const CHOPPY_FROM: f64 = 1.25;
/// Win-streak zone: the last STREAK_MIN_WINS Forecast paper bets all won and the market is calm. Forecast replay Dec 10-24:
/// 70 of 77 bets placed in it won (91%; 90% and 92% by half) against 27 of 37 (73%) with under two wins behind them.
pub const STREAK_MIN_WINS: u32 = 2;
pub const MAX_MULT: f64 = 10.0;

pub fn leader_win_chance(sigmas_ahead: f64, secs_left: f64) -> f64 {
    let row = if secs_left >= 600.0 { 0 } else if secs_left >= 300.0 { 1 } else { 2 };
    let col = SIGMA_EDGES.iter().position(|e| sigmas_ahead.abs() < *e).unwrap_or(SIGMA_EDGES.len());
    LEADER_WIN[row][col]
}

/// Wins a loss at that chance, capped at MAX_MULT: 85% is 5.7x, 90% is 9x, 91% and up read 10x.
pub fn multiplier(win_chance: f64) -> f64 {
    if win_chance >= 1.0 { MAX_MULT } else { (win_chance / (1.0 - win_chance)).clamp(0.0, MAX_MULT) }
}

pub fn vol_state(ratio: f64) -> &'static str {
    if ratio < CALM_BELOW { "calm" } else if ratio < CHOPPY_FROM { "normal" } else { "choppy" }
}

pub fn streak_zone(streak: u32, ratio: f64) -> bool {
    streak >= STREAK_MIN_WINS && ratio < CALM_BELOW
}

/// Wins at the end of `results` (oldest first).
pub fn trailing_wins(results: &[bool]) -> u32 {
    results.iter().rev().take_while(|w| **w).count() as u32
}

/// One reading. `sigma_up` is BTC's distance above the strike in sigmas of the move still to come (negative below), the same
/// measure as the bot's sigma gates; `gate` is the line Forecast needs in the current mode.
#[allow(clippy::too_many_arguments)]
pub fn snapshot(ticker: &str, sigma_up: f64, secs_left: f64, sigma_5m: f64, sigma_1h: f64, spot: f64, crosses: u32, streak: u32, gate: f64) -> Value {
    let ratio = if sigma_1h > 0.0 { sigma_5m / sigma_1h } else { 1.0 };
    let sigma = sigma_up.abs();
    let p = leader_win_chance(sigma, secs_left);
    let r2 = |x: f64| (x * 100.0).round() / 100.0;
    json!({
        "ticker": ticker, "secs_left": secs_left.round() as i64, "side": if sigma_up >= 0.0 { "yes" } else { "no" },
        "sigma": r2(sigma), "gate": gate, "zone": if sigma >= gate { "trade" } else { "skip" },
        "win_chance": p, "mult": (multiplier(p) * 10.0).round() / 10.0,
        "vol_ratio": r2(ratio), "vol_state": vol_state(ratio), "vol_1h_usd": r2(sigma_1h * spot * 60f64.sqrt()),
        "crosses": crosses, "streak": streak, "streak_zone": streak_zone(streak, ratio),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_chance_rises_with_sigmas_and_as_time_runs_out() {
        assert_eq!(leader_win_chance(0.1, 700.0), 0.54);
        assert_eq!(leader_win_chance(1.0, 700.0), 0.85);
        assert_eq!(leader_win_chance(-1.0, 400.0), 0.89, "the side does not matter, only the distance");
        assert_eq!(leader_win_chance(1.1, 100.0), 0.90);
        assert_eq!(leader_win_chance(9.0, 700.0), 0.97);
        assert_eq!(leader_win_chance(9.0, 100.0), 0.99);
        for row in LEADER_WIN {
            assert!(row.windows(2).all(|w| w[1] >= w[0]));
        }
    }

    #[test]
    fn the_multiplier_is_wins_a_loss_capped_at_ten() {
        assert!((multiplier(0.5) - 1.0).abs() < 1e-9);
        assert!((multiplier(0.85) - 5.666).abs() < 0.01);
        assert!((multiplier(0.9) - 9.0).abs() < 1e-9);
        assert_eq!(multiplier(0.95), 10.0);
        assert_eq!(multiplier(1.0), 10.0);
    }

    #[test]
    fn labels_zone_and_streak() {
        assert_eq!((vol_state(0.5), vol_state(0.8), vol_state(1.24), vol_state(1.25)), ("calm", "normal", "normal", "choppy"));
        assert!(streak_zone(2, 0.7) && !streak_zone(1, 0.7) && !streak_zone(5, 0.8));
        assert_eq!(trailing_wins(&[true, false, true, true]), 2);
        assert_eq!(trailing_wins(&[true, false]), 0);
        assert_eq!(trailing_wins(&[]), 0);
        let s = snapshot("T", -1.3, 700.0, 0.00001, 0.00002, 50_000.0, 1, 3, 1.0);
        assert_eq!((s["side"].as_str(), s["zone"].as_str(), s["vol_state"].as_str()), (Some("no"), Some("trade"), Some("calm")));
        assert_eq!((s["win_chance"].as_f64(), s["mult"].as_f64(), s["streak_zone"].as_bool()), (Some(0.90), Some(9.0), Some(true)));
        assert_eq!(snapshot("T", 0.4, 700.0, 0.00003, 0.00002, 50_000.0, 0, 0, 1.0)["zone"], "skip");
    }
}
