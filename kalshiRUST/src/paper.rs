/// Every trade the bot takes, paper or live, from the 15-minute engine ("bot") or the market
/// sniper ("sniper"): logged to trades.jsonl, settled against Kalshi's result, mirrored to
/// Supabase for the HUD. P&L is after the taker fee. (Older logs may hold "shadow" rows from
/// the shadow rule that ran on Nov 4-5; they are paper and take no room in a window.)
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;

use crate::supa::Supa;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Trade {
    pub mode: String,
    #[serde(default = "default_source")]
    pub source: String,
    pub ticker: String,
    #[serde(default)]
    pub title: String,
    pub side: String,
    pub price: f64,
    pub count: u32,
    pub cost: f64,
    #[serde(default)]
    pub fee: f64,
    pub model_prob: f64,
    #[serde(default)]
    pub gbm_prob: f64,
    #[serde(default)]
    pub momentum: f64,
    #[serde(default)]
    pub edge_cents: f64,
    pub spot: f64,
    pub strike: f64,
    pub placed_ts: i64,
    pub close_ts: i64,
    #[serde(default)]
    pub client_order_id: String,
    #[serde(default)]
    pub order_id: Option<String>,
    #[serde(default)]
    pub result: Option<String>,
    #[serde(default)]
    pub pnl: Option<f64>,
    /// Why the engine entered, as shown on the HUD.
    #[serde(default)]
    pub note: String,
    /// Contracts sold before the close by the take-profit exit.
    #[serde(default)]
    pub exit: Option<Exit>,
}

/// What the take-profit exit sold of one trade: contracts, average dollars each, the sell fee, and the orders.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Exit {
    pub count: u32,
    pub price: f64,
    pub fee: f64,
    pub order_ids: Vec<String>,
    pub ts: i64,
}

fn default_source() -> String {
    "bot".to_string()
}

impl Trade {
    pub fn live(&self) -> bool {
        self.mode.starts_with("LIVE")
    }

    pub fn sold(&self) -> u32 {
        self.exit.as_ref().map_or(0, |e| e.count)
    }

    /// P&L after fees had every contract been held to the close.
    pub fn hold_pnl(&self, won: bool) -> f64 {
        let n = self.count as f64;
        if won { (1.0 - self.price) * n - self.fee } else { -self.price * n - self.fee }
    }

    /// P&L after fees with the contracts the exit sold booked at their sale price.
    pub fn settled_pnl(&self, won: bool) -> f64 {
        let Some(e) = &self.exit else { return self.hold_pnl(won) };
        let held = self.count.saturating_sub(e.count) as f64;
        let per = if won { 1.0 - self.price } else { -self.price };
        per * held + (e.price - self.price) * e.count as f64 - self.fee - e.fee
    }

    /// Whether the take-profit exit may sell this trade's remaining contracts at `bid`. The settlement
    /// engine's last-minute buys are left alone: they rest on published prints, not on a reversal risk.
    pub fn exit_due(&self, ticker: &str, side: &str, bid: f64) -> bool {
        self.live()
            && self.source != "shadow"
            && self.ticker == ticker
            && self.side == side
            && self.result.is_none()
            && self.order_id.is_some()
            && !self.client_order_id.starts_with("settle-")
            && self.price < crate::models::TAKE_PROFIT_MAX_ENTRY - 1e-9
            && self.sold() < self.count
            && self.count > 0
            && crate::models::take_profit_due(bid, self.price + self.fee / self.count as f64)
    }
}

pub struct TradeBook {
    path: PathBuf,
    bot_limit: usize,
    sniper_limit: usize,
    pub trades: Vec<Trade>,
    /// Markets where Kalshi's records show an open position.
    pub exchange_open: HashSet<String>,
    /// Real-money P&L of the bot's own orders from Kalshi's records, today and since the live run began, once a check
    /// has run. The loss stops take the worse of these and the book, so a trade the book lost still counts.
    pub exchange_pnl_today: Option<f64>,
    pub exchange_pnl_total: Option<f64>,
}

impl TradeBook {
    pub fn load(path: &str, bot_limit: usize, sniper_limit: usize) -> Self {
        let path = PathBuf::from(path);
        let trades = fs::read_to_string(&path)
            .map(|s| s.lines().filter_map(|l| serde_json::from_str(l).ok()).collect())
            .unwrap_or_default();
        Self { path, bot_limit, sniper_limit, trades, exchange_open: HashSet::new(), exchange_pnl_today: None, exchange_pnl_total: None }
    }

    fn save(&self) {
        let body: String = self.trades.iter().filter_map(|t| serde_json::to_string(t).ok()).map(|l| l + "\n").collect();
        if let Err(e) = fs::write(&self.path, body) {
            eprintln!("[!] Could not write {}: {}", self.path.display(), e);
        }
    }

    pub fn count_source(&self, source: &str) -> usize {
        self.trades.iter().filter(|t| t.source == source).count()
    }

    pub fn can_record(&self, source: &str) -> bool {
        let limit = if source == "sniper" { self.sniper_limit } else { self.bot_limit };
        self.count_source(source) < limit
    }

    pub fn bot_limit(&self) -> usize {
        self.bot_limit
    }

    pub fn has_open(&self, ticker: &str) -> bool {
        self.trades.iter().any(|t| t.ticker == ticker && t.result.is_none())
    }

    /// Open trades on one market, so a window can hold up to its mode's allowance. Shadow
    /// trades are not positions and take no room.
    pub fn open_on(&self, ticker: &str) -> usize {
        let local = self.trades.iter().filter(|t| t.ticker == ticker && t.source != "shadow" && t.result.is_none()).count();
        // A position only Kalshi knows about, say from a crash before it was recorded, still counts.
        local.max(usize::from(self.exchange_open.contains(ticker)))
    }

    pub fn open_count(&self, source: &str) -> usize {
        self.trades.iter().filter(|t| t.source == source && t.result.is_none()).count()
    }

    pub fn record(&mut self, mut trade: Trade, supa: Option<&Supa>, note: &str) {
        trade.note = note.to_string();
        if let Some(s) = supa {
            s.event(signal_row(&trade));
        }
        self.trades.push(trade);
        self.save();
        let src = &self.trades.last().unwrap().source;
        if src == "shadow" {
            println!("[BOOK] SHADOW trade {} logged (paper only, no cap)", self.count_source(src));
        } else {
            let limit = if src == "sniper" { self.sniper_limit } else { self.bot_limit };
            println!("[BOOK] {} trade {}/{} logged", src.to_uppercase(), self.count_source(src), limit);
        }
    }

    /// Contracts the take-profit exit may sell on one side of a market at `bid`.
    pub fn exit_count(&self, ticker: &str, side: &str, bid: f64) -> u32 {
        self.trades.iter().filter(|t| t.exit_due(ticker, side, bid)).map(|t| t.count - t.sold()).sum()
    }

    /// Books a take-profit sale of `filled` contracts at `price` each, oldest trades first, with the
    /// sell fee shared by contract.
    pub fn record_exit(&mut self, ticker: &str, side: &str, bid: f64, filled: u32, price: f64, fee: f64, order_id: &str, ts: i64) {
        let mut left = filled;
        let fee_each = if filled > 0 { fee / filled as f64 } else { 0.0 };
        let mut due: Vec<&mut Trade> = self.trades.iter_mut().filter(|t| t.exit_due(ticker, side, bid)).collect();
        due.sort_by_key(|t| t.placed_ts);
        for t in due {
            if left == 0 {
                break;
            }
            let take = (t.count - t.sold()).min(left);
            left -= take;
            let e = t.exit.get_or_insert_with(Exit::default);
            e.price = (e.price * e.count as f64 + price * take as f64) / (e.count + take) as f64;
            e.count += take;
            e.fee += fee_each * take as f64;
            if !e.order_ids.iter().any(|o| o == order_id) {
                e.order_ids.push(order_id.to_string());
            }
            e.ts = ts;
        }
        self.save();
    }

    /// Bot trades on one window and their settled P&L (None while any is pending).
    pub fn window_pnl(&self, ticker: &str) -> (usize, Option<f64>) {
        let ts: Vec<&Trade> = self.trades.iter().filter(|t| t.source == "bot" && t.ticker == ticker).collect();
        if ts.is_empty() {
            return (0, None);
        }
        if ts.iter().any(|t| t.pnl.is_none()) {
            return (ts.len(), None);
        }
        (ts.len(), Some(ts.iter().map(|t| t.pnl.unwrap_or(0.0)).sum()))
    }

    /// Realized P&L of live bot trades placed since 00:00 UTC today.
    pub fn live_pnl_today(&self) -> f64 {
        let day_start = chrono::Utc::now().date_naive().and_hms_opt(0, 0, 0).map(|d| d.and_utc().timestamp()).unwrap_or(0);
        self.trades.iter().filter(|t| t.source == "bot" && t.live() && t.placed_ts >= day_start).filter_map(|t| t.pnl).sum()
    }

    /// Realized P&L of every live bot trade in the book, over all days.
    pub fn live_pnl_total(&self) -> f64 {
        self.trades.iter().filter(|t| t.source == "bot" && t.live()).filter_map(|t| t.pnl).sum()
    }

    /// Today's loss as the daily stop sees it: the worse of the book and Kalshi's records of the bot's orders.
    pub fn stop_pnl_today(&self) -> f64 {
        self.live_pnl_today().min(self.exchange_pnl_today.unwrap_or(f64::INFINITY))
    }

    /// The live run's loss as the total stop sees it, the same way.
    pub fn stop_pnl_total(&self) -> f64 {
        self.live_pnl_total().min(self.exchange_pnl_total.unwrap_or(f64::INFINITY))
    }

    /// The daily stop counts the bot's own orders only: bets placed by hand in the same account do not trip it.
    pub fn daily_stopped(&self, limit: f64) -> bool {
        limit > 0.0 && self.stop_pnl_today() <= -limit
    }

    pub fn settled_bot_count(&self) -> usize {
        self.trades.iter().filter(|t| t.source == "bot" && t.pnl.is_some()).count()
    }

    /// Unsettled trades that hold a paper run open. Shadow trades settle on their own and never delay an exit.
    pub fn pending(&self) -> usize {
        self.trades.iter().filter(|t| t.result.is_none() && t.source != "shadow").count()
    }

    pub fn is_done(&self) -> bool {
        self.count_source("bot") >= self.bot_limit && self.pending() == 0
    }

    pub async fn settle(&mut self, client: &reqwest::Client, rest_base: &str, supa: Option<&Supa>) {
        let now = chrono::Utc::now().timestamp();
        let mut changed = false;
        for t in self.trades.iter_mut().filter(|t| t.result.is_none() && t.close_ts < now) {
            let url = format!("{}/markets/{}", rest_base, t.ticker);
            let resp = match client.get(&url).send().await {
                Ok(r) => r,
                Err(e) => {
                    eprintln!("[!] Settlement lookup failed for {}: {}", t.ticker, e);
                    continue;
                }
            };
            let v: serde_json::Value = match resp.json().await {
                Ok(v) => v,
                Err(_) => continue,
            };
            let result = v["market"]["result"].as_str().unwrap_or("").to_string();
            if result != "yes" && result != "no" {
                continue;
            }
            let won = result == t.side;
            let pnl = t.settled_pnl(won);
            t.result = Some(result.clone());
            t.pnl = Some(pnl);
            changed = true;
            println!(
                "[SETTLED] {} {} | {} @ {}c x{} | spot {:.2} vs strike {:.2} | result {} | {} | P&L ${:+.2}",
                t.source.to_uppercase(), t.ticker, t.side.to_uppercase(), (t.price * 100.0).round(), t.count,
                t.spot, t.strike, result.to_uppercase(), if won { "WIN" } else { "LOSS" }, pnl
            );
            if let Some(s) = supa {
                let mut row = signal_row(t);
                row["kind"] = json!("settle");
                row["result"] = json!(result);
                row["pnl_cents"] = json!((pnl * 100.0).round() as i64);
                if let Some(e) = &t.exit {
                    row["message"] = json!(format!("{} | take-profit sold {} of {} at {:.0}c | holding would have made ${:+.2}", t.note, e.count, t.count, e.price * 100.0, t.hold_pnl(won)));
                }
                s.event(row);
            }
        }
        if changed {
            self.save();
        }
    }

    pub fn print_summary(&self) {
        println!("==================== TRADE SUMMARY ====================");
        for (i, t) in self.trades.iter().enumerate() {
            println!(
                "{:>2}. {:<6} {} | {} @ {}c x{} (${:.2}, fee ${:.2}) | model {:.1}% edge {:+.1}c | result {} | P&L {}",
                i + 1, t.source.to_uppercase(), t.ticker, t.side.to_uppercase(), (t.price * 100.0).round(), t.count,
                t.cost, t.fee, t.model_prob * 100.0, t.edge_cents,
                t.result.as_deref().unwrap_or("pending").to_uppercase(),
                t.pnl.map(|p| format!("${:+.2}", p)).unwrap_or_else(|| "-".to_string())
            );
        }
        println!("-------------------------------------------------------");
        for src in ["bot", "sniper", "shadow"] {
            let settled: Vec<&Trade> = self.trades.iter().filter(|t| t.source == src && t.pnl.is_some()).collect();
            if settled.is_empty() && self.count_source(src) == 0 {
                continue;
            }
            let wins = settled.iter().filter(|t| t.pnl.unwrap_or(0.0) > 0.0).count();
            let risked: f64 = settled.iter().map(|t| t.cost).sum();
            let pnl: f64 = settled.iter().map(|t| t.pnl.unwrap_or(0.0)).sum();
            println!(
                "{:<6} settled {} | wins {} | losses {} | hit {:.0}% | risked ${:.2} | net ${:+.2} ({:+.1}%)",
                src.to_uppercase(), settled.len(), wins, settled.len() - wins,
                if settled.is_empty() { 0.0 } else { wins as f64 / settled.len() as f64 * 100.0 },
                risked, pnl, if risked > 0.0 { pnl / risked * 100.0 } else { 0.0 }
            );
        }
        println!("=======================================================");
    }
}

fn signal_row(t: &Trade) -> serde_json::Value {
    json!({
        "kind": "signal",
        "source": t.source,
        "mode": t.mode,
        "live": t.live(),
        "ticker": t.ticker,
        "title": t.title,
        "close_time": chrono::DateTime::from_timestamp(t.close_ts, 0).map(|d| d.to_rfc3339()),
        "seconds_to_close": (t.close_ts - t.placed_ts).max(0),
        "spot": t.spot,
        "strike": t.strike,
        "model_prob": t.model_prob,
        "edge_cents": t.edge_cents,
        "side": t.side,
        "price_cents": (t.price * 100.0).round() as i64,
        "count": t.count,
        "cost_cents": (t.cost * 100.0).round() as i64,
        "fee_cents": (t.fee * 100.0).round() as i64,
        "client_order_id": t.client_order_id,
        "order_id": t.order_id,
        "message": t.note,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn trade(side: &str, price: f64, count: u32, placed_ts: i64, coid: &str) -> Trade {
        serde_json::from_value(json!({
            "mode": "LIVE-NORMAL", "source": "bot", "ticker": "T", "side": side, "price": price, "count": count,
            "cost": count as f64 * price, "fee": 0.07, "model_prob": 0.8, "spot": 1.0, "strike": 1.0,
            "placed_ts": placed_ts, "close_ts": 9_999, "client_order_id": coid, "order_id": "o",
        }))
        .unwrap()
    }

    #[test]
    fn a_take_profit_sale_is_shared_oldest_first_and_booked_at_its_price() {
        let path = std::env::temp_dir().join(format!("tp-{}.jsonl", std::process::id()));
        let mut b = TradeBook::load(path.to_str().unwrap(), 100, 100);
        b.trades = vec![trade("yes", 0.70, 4, 2, "fav-T-1"), trade("yes", 0.60, 5, 1, "comeback-T-1"), trade("yes", 0.96, 3, 3, "late-T-1"), trade("yes", 0.50, 2, 4, "settle-T-1"), trade("no", 0.40, 7, 5, "dip-T-1")];
        assert_eq!(b.exit_count("T", "yes", 0.94), 0);
        assert_eq!(b.exit_count("T", "yes", 0.95), 9);
        b.record_exit("T", "yes", 0.95, 7, 0.95, 0.07, "s1", 10);
        assert_eq!(b.trades[1].sold(), 5);
        assert_eq!(b.trades[0].sold(), 2);
        assert_eq!(b.exit_count("T", "yes", 0.95), 2);
        let t = &b.trades[0];
        let lost = t.settled_pnl(false);
        assert!((lost - (2.0 * 0.25 - 2.0 * 0.70 - 0.07 - 0.02)).abs() < 1e-9);
        assert!((t.settled_pnl(true) - (2.0 * 0.25 + 2.0 * 0.30 - 0.07 - 0.02)).abs() < 1e-9);
        assert!((b.trades[4].settled_pnl(true) - b.trades[4].hold_pnl(true)).abs() < 1e-12);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn trades_bought_at_90c_or_more_hold_to_the_close() {
        let path = std::env::temp_dir().join(format!("tp90-{}.jsonl", std::process::id()));
        let mut b = TradeBook::load(path.to_str().unwrap(), 100, 100);
        b.trades = vec![trade("yes", 0.89, 4, 1, "pullback-T-1"), trade("yes", 0.90, 5, 2, "late-T-1"), trade("yes", 0.96, 3, 3, "late-T-2")];
        assert_eq!(b.exit_count("T", "yes", 0.99), 4);
        let _ = std::fs::remove_file(path);
    }
}
