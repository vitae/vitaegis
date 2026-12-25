//! Moves cash from the main Kalshi balance (exchange 0) to the exchange the BTC market trades on, through
//! `POST /portfolio/intra_exchange_instance_transfer`. Off unless AUTO_TOPUP=true. When the BTC exchange holds less
//! than TOPUP_FLOOR_DOLLARS it is filled back to TOPUP_TARGET_DOLLARS, never moving more than TOPUP_DAILY_CAP_DOLLARS
//! in a UTC day. With TOPUP_ADD_DOLLARS set it moves that fixed amount instead of filling to a target (Dec 8, the owner:
//! "If exchange 2 goes under 50, add 49"). With TOPUP_SWEEP=true it moves everything on exchange 0 at every check, whatever
//! exchange 2 holds (Dec 14, the owner: "Everything always should be moved to exchange shard 2 from exchange shard 0"). With COMBO_RESERVE_DOLLARS set, exchange 1
//! (where Kalshi lists combos) is kept at that amount, taken from exchange 0 first and then exchange 2, never leaving exchange 2
//! under BTC_KEEP (Dec 15, the owner: "set $25 for combos"). Every transfer is a line in topups.jsonl, which carries the daily cap across restarts.

use serde_json::{json, Value};
use std::fs;
use std::io::Write;

pub const LEDGER: &str = "topups.jsonl";
pub const MAIN_EXCHANGE_INDEX: i64 = 0;
/// The exchange Kalshi lists combo markets on.
pub const COMBO_EXCHANGE_INDEX: i64 = 1;
/// Filling the combo reserve never takes exchange 2 below this, one $5 BTC bet.
pub const BTC_KEEP: f64 = 5.0;
pub const PATH: &str = "/portfolio/intra_exchange_instance_transfer";
/// No transfer below this many dollars, so a few cents of drift never trigger one.
pub const MIN_TRANSFER: f64 = 1.0;

#[derive(Clone, Debug, PartialEq)]
pub struct TopUp {
    pub floor: f64,
    pub target: f64,
    pub daily_cap: f64,
    /// A fixed amount to move when under the floor; 0 fills to the target instead.
    pub add: f64,
    /// Move all of exchange 0 at every check, ignoring the floor, target and fixed amount.
    pub sweep: bool,
}

impl TopUp {
    /// None unless AUTO_TOPUP=true with a fixed amount or a target at or above the floor. A daily cap of 0 is no cap
    /// (Dec 8, the owner: "Remove the daily limit").
    pub fn from_env() -> Option<TopUp> {
        let on = std::env::var("AUTO_TOPUP").map(|v| v.eq_ignore_ascii_case("true")).unwrap_or(false);
        let num = |k: &str| std::env::var(k).ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
        let t = TopUp { floor: num("TOPUP_FLOOR_DOLLARS"), target: num("TOPUP_TARGET_DOLLARS"), daily_cap: num("TOPUP_DAILY_CAP_DOLLARS"), add: num("TOPUP_ADD_DOLLARS"), sweep: std::env::var("TOPUP_SWEEP").map(|v| v.eq_ignore_ascii_case("true")).unwrap_or(false) };
        (on && (t.sweep || t.add > 0.0 || (t.target > 0.0 && t.target >= t.floor))).then_some(t)
    }

    /// Dollars to move, rounded down to the cent: the fixed amount, or what fills the BTC exchange to the target, limited by the main
    /// balance and what is left of the daily cap. None while the BTC exchange holds the floor or more.
    pub fn plan(&self, main: f64, btc: f64, moved_today: f64, sweep_due: bool) -> Option<f64> {
        let low = self.floor > 0.0 && btc < self.floor;
        let amount = if self.sweep {
            if !(sweep_due || low) {
                return None;
            }
            main
        } else {
            if btc >= self.floor {
                return None;
            }
            if self.add > 0.0 { self.add } else { self.target - btc }.min(main)
        };
        let amount = if self.daily_cap > 0.0 { amount.min(self.daily_cap - moved_today) } else { amount };
        let amount = (amount * 100.0 + 1e-6).floor() / 100.0;
        (amount >= MIN_TRANSFER).then_some(amount)
    }

    /// The daily cap in words, for the log.
    pub fn cap_label(&self) -> String {
        if self.daily_cap > 0.0 { format!("at most ${:.2} a UTC day", self.daily_cap) } else { "no daily limit".to_string() }
    }
}

fn cents_down(d: f64) -> f64 {
    (d.max(0.0) * 100.0 + 1e-6).floor() / 100.0
}

/// Dollars to move into the combo exchange (from exchange 0, from exchange 2) to bring it to `reserve`. Nothing when it
/// is within MIN_TRANSFER of the reserve; each leg under MIN_TRANSFER is dropped; exchange 2 keeps BTC_KEEP.
pub fn reserve_plan(reserve: f64, main: f64, combo: f64, btc: f64) -> (f64, f64) {
    let need = reserve - combo;
    if reserve <= 0.0 || need < MIN_TRANSFER {
        return (0.0, 0.0);
    }
    let from_main = cents_down(need.min(main));
    let from_main = if from_main >= MIN_TRANSFER { from_main } else { 0.0 };
    let from_btc = cents_down((need - from_main).min(btc - BTC_KEEP));
    (from_main, if from_btc >= MIN_TRANSFER { from_btc } else { 0.0 })
}

/// Whether the daily sweep is due: this UTC day has reached `hour` and no balance read was counted for the day yet.
pub fn daily_due(now: i64, hour: i64, last_checked_day: i64) -> bool {
    now.div_euclid(86_400) != last_checked_day && now.rem_euclid(86_400) / 3600 >= hour
}

/// Seconds at the start of a 15 minute window that the deposit watcher leaves to the window-start check.
pub const WATCH_SKIP_SECS: i64 = 15;

/// Whether the deposit watcher may read the balance at this Unix time.
pub fn watch_ok(now: i64) -> bool {
    now.rem_euclid(900) >= WATCH_SKIP_SECS
}

/// The dollars on one exchange from a GET /portfolio/balance response, if the breakdown lists it.
pub fn exchange_balance(v: &Value, index: i64) -> Option<f64> {
    let b = v["balance_breakdown"].as_array()?.iter().find(|b| b["exchange_index"].as_i64() == Some(index))?;
    b["balance"].as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| b["balance"].as_f64())
}

/// Kalshi takes the amount in centicents: $1 is 10,000.
pub fn centicents(dollars: f64) -> i64 {
    (dollars * 10_000.0).round() as i64
}

pub fn body(dollars: f64, from: i64, to: i64, client_transfer_id: &str) -> Value {
    json!({
        "source": "event_contract",
        "destination": "event_contract",
        "source_exchange_shard": from,
        "destination_exchange_shard": to,
        "amount": centicents(dollars),
        "client_transfer_id": client_transfer_id,
    })
}

/// A random version 4 UUID for `client_transfer_id`.
pub fn uuid_v4() -> String {
    use ring::rand::SecureRandom;
    let mut b = [0u8; 16];
    ring::rand::SystemRandom::new().fill(&mut b).expect("system random");
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{:02x}", x)).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// Dollars already moved on `day` (YYYY-MM-DD, UTC) according to the ledger text.
pub fn moved_on(ledger: &str, day: &str) -> f64 {
    ledger
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|v| v["to"].as_i64() != Some(COMBO_EXCHANGE_INDEX))
        .filter(|v| v["ts"].as_str().map_or(false, |t| t.starts_with(day)))
        .filter_map(|v| v["dollars"].as_f64())
        .sum()
}

pub fn moved_today(path: &str) -> f64 {
    moved_on(&fs::read_to_string(path).unwrap_or_default(), &chrono::Utc::now().format("%Y-%m-%d").to_string())
}

pub fn record(path: &str, dollars: f64, from: i64, to: i64, transfer_id: &str, client_transfer_id: &str) {
    let line = json!({
        "ts": chrono::Utc::now().to_rfc3339(),
        "dollars": dollars,
        "from": from,
        "to": to,
        "transfer_id": transfer_id,
        "client_transfer_id": client_transfer_id,
    });
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{}", line);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> TopUp {
        TopUp { floor: 10.0, target: 30.0, daily_cap: 50.0, add: 0.0, sweep: false }
    }

    #[test]
    fn a_fixed_amount_moves_whole_when_under_the_floor() {
        let t = TopUp { floor: 50.0, target: 0.0, daily_cap: 60.0, add: 49.0, sweep: false };
        assert_eq!(t.plan(500.0, 50.0, 0.0, true), None);
        assert_eq!(t.plan(500.0, 41.42, 0.0, true), Some(49.0));
        assert_eq!(t.plan(500.0, 3.0, 0.0, true), Some(49.0), "the amount is fixed, not a fill");
        assert_eq!(t.plan(500.0, 41.42, 49.0, true), Some(11.0), "what is left of the daily cap");
        assert_eq!(t.plan(20.0, 41.42, 0.0, true), Some(20.0));
        let free = TopUp { daily_cap: 0.0, ..t };
        assert_eq!(free.plan(500.0, 41.42, 980.0, true), Some(49.0), "a cap of 0 is no cap");
        assert_eq!(free.cap_label(), "no daily limit");
    }

    #[test]
    fn the_combo_reserve_comes_from_exchange_0_first_then_exchange_2_down_to_5_dollars() {
        assert_eq!(reserve_plan(25.0, 0.0, 0.0, 19.63), (0.0, 14.63));
        assert_eq!(reserve_plan(25.0, 100.0, 0.0, 19.63), (25.0, 0.0));
        assert_eq!(reserve_plan(25.0, 10.0, 0.0, 50.0), (10.0, 15.0));
        assert_eq!(reserve_plan(25.0, 0.5, 20.0, 50.0), (0.0, 5.0));
        assert_eq!(reserve_plan(25.0, 100.0, 24.5, 50.0), (0.0, 0.0), "within $1 of the reserve");
        assert_eq!(reserve_plan(25.0, 0.0, 0.0, 5.5), (0.0, 0.0), "exchange 2 keeps $5");
        assert_eq!(reserve_plan(0.0, 100.0, 0.0, 50.0), (0.0, 0.0));
    }

    #[test]
    fn combo_moves_do_not_count_toward_the_daily_cap() {
        let ledger = "{\"ts\":\"2026-12-15T00:00:00+00:00\",\"dollars\":20.0,\"to\":2}\n{\"ts\":\"2026-12-15T00:01:00+00:00\",\"dollars\":25.0,\"to\":1}\n";
        assert_eq!(moved_on(ledger, "2026-12-15"), 20.0);
    }

    #[test]
    fn the_daily_sweep_is_due_once_per_utc_day_from_its_hour() {
        let day = 20_000 * 86_400;
        assert!(!daily_due(day + 15 * 3600 + 3599, 16, -1));
        assert!(daily_due(day + 16 * 3600, 16, -1));
        assert!(daily_due(day + 23 * 3600, 16, 19_999));
        assert!(!daily_due(day + 16 * 3600, 16, 20_000), "done today");
        assert!(daily_due(day + 86_400 + 16 * 3600, 16, 20_000), "due again the next day");
    }

    #[test]
    fn the_deposit_watcher_skips_the_first_seconds_of_each_window() {
        assert!(!watch_ok(900 * 5));
        assert!(!watch_ok(900 * 5 + 14));
        assert!(watch_ok(900 * 5 + 15));
        assert!(watch_ok(900 * 5 + 899));
    }

    #[test]
    fn a_sweep_runs_when_due_and_otherwise_only_while_exchange_2_is_under_the_floor() {
        let t = TopUp { floor: 5.0, target: 0.0, daily_cap: 0.0, add: 0.0, sweep: true };
        assert_eq!(t.plan(20.0, 42.0, 0.0, false), None, "deposits wait for the hourly sweep");
        assert_eq!(t.plan(20.0, 42.0, 0.0, true), Some(20.0));
        assert_eq!(t.plan(20.0, 4.99, 0.0, false), Some(20.0), "under the floor moves at once");
        assert_eq!(t.plan(0.5, 4.0, 0.0, false), None);
    }

    #[test]
    fn a_sweep_moves_all_of_exchange_0_whatever_exchange_2_holds() {
        let t = TopUp { floor: 0.0, target: 0.0, daily_cap: 0.0, add: 0.0, sweep: true };
        assert_eq!(t.plan(123.456, 500.0, 0.0, true), Some(123.45));
        assert_eq!(t.plan(123.456, 0.0, 9000.0, true), Some(123.45));
        assert_eq!(t.plan(0.99, 0.0, 0.0, true), None, "under $1 stays");
        assert_eq!(TopUp { daily_cap: 50.0, ..t }.plan(123.0, 0.0, 20.0, true), Some(30.0), "a set daily cap still holds");
    }

    #[test]
    fn fills_the_btc_exchange_to_the_target_only_below_the_floor() {
        assert_eq!(cfg().plan(100.0, 10.0, 0.0, true), None);
        assert_eq!(cfg().plan(100.0, 3.27, 0.0, true), Some(26.73));
        assert_eq!(cfg().plan(100.0, 0.0, 0.0, true), Some(30.0));
    }

    #[test]
    fn never_moves_more_than_the_main_balance_or_what_is_left_of_the_daily_cap() {
        assert_eq!(cfg().plan(12.345, 2.0, 0.0, true), Some(12.34));
        assert_eq!(cfg().plan(100.0, 2.0, 40.0, true), Some(10.0));
        assert_eq!(cfg().plan(100.0, 2.0, 49.5, true), None);
        assert_eq!(cfg().plan(0.5, 2.0, 0.0, true), None);
    }

    #[test]
    fn reads_each_exchange_from_the_balance_breakdown() {
        let v = json!({"balance": 2491, "balance_breakdown": [
            {"balance": "24.5000", "exchange_index": 0}, {"balance": "0.0000", "exchange_index": 1}, {"balance": "0.4155", "exchange_index": 2}]});
        assert_eq!(exchange_balance(&v, 0), Some(24.5));
        assert_eq!(exchange_balance(&v, 2), Some(0.4155));
        assert_eq!(exchange_balance(&v, 3), None);
        assert_eq!(exchange_balance(&json!({"balance": 2491}), 0), None);
    }

    #[test]
    fn the_request_moves_centicents_from_exchange_0_to_2() {
        let b = body(26.73, 0, 2, "id");
        assert_eq!(b["amount"], 267_300);
        assert_eq!(b["source_exchange_shard"], 0);
        assert_eq!(b["destination_exchange_shard"], 2);
        assert_eq!(b["source"], "event_contract");
        assert_eq!(b["destination"], "event_contract");
    }

    #[test]
    fn the_daily_total_counts_only_that_utc_day() {
        let ledger = "{\"ts\":\"2026-12-08T05:00:00+00:00\",\"dollars\":20.0}\n{\"ts\":\"2026-12-07T23:00:00+00:00\",\"dollars\":30.0}\nbad\n{\"ts\":\"2026-12-08T06:00:00+00:00\",\"dollars\":5.5}\n";
        assert_eq!(moved_on(ledger, "2026-12-08"), 25.5);
    }

    #[test]
    fn transfer_ids_are_version_4_uuids() {
        let id = uuid_v4();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert_ne!(id, uuid_v4());
    }
}
