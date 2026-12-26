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
    /// Contracts sold before the close. The take-profit exit that made these was removed Dec 8; the record stays so those trades settle right.
    #[serde(default)]
    pub exit: Option<Exit>,
}

/// What an early sale took of one trade: contracts, average dollars each, the sell fee, and the orders.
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
}

/// Where the daily stop's day starts: 00:00 UTC, or DAILY_STOP_SINCE_TS (unix seconds) when that is later the same day
/// (Dec 25, the owner: "reset the daily loss stop to zero"). Nothing is deleted; earlier trades just stop counting today.
pub fn stop_day_start() -> i64 {
    let midnight = chrono::Utc::now().date_naive().and_hms_opt(0, 0, 0).map(|d| d.and_utc().timestamp()).unwrap_or(0);
    let since = std::env::var("DAILY_STOP_SINCE_TS").ok().and_then(|v| v.trim().parse::<i64>().ok()).unwrap_or(0);
    midnight.max(since)
}

/// TOTAL_STOP_SINCE_TS (unix seconds) makes the total loss stop count only trades placed from then on, so a server that
/// started on a new account does not count the old account's history (Dec 26, the owner, for the orange bot). 0 counts all.
pub fn total_stop_since() -> i64 {
    std::env::var("TOTAL_STOP_SINCE_TS").ok().and_then(|v| v.trim().parse::<i64>().ok()).unwrap_or(0)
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

    /// The side the bot's first trade in this market took, for the simulated account (`sim`) or the bot's own book,
    /// hand bets and rule-level paper records aside. Every later trade in the window must take the same side.
    pub fn window_side(&self, ticker: &str, sim: bool) -> Option<&str> {
        self.trades
            .iter()
            .filter(|t| t.ticker == ticker && if sim { t.client_order_id.starts_with("sim-") } else { t.source != "shadow" && t.source != "manual" })
            .min_by_key(|t| t.placed_ts)
            .map(|t| t.side.as_str())
    }

    /// Open trades on one market, so a window can hold up to its mode's allowance. Shadow
    /// trades are not positions and take no room.
    pub fn open_on(&self, ticker: &str) -> usize {
        let local = self.trades.iter().filter(|t| t.ticker == ticker && t.source != "shadow" && t.result.is_none()).count();
        // A position only Kalshi knows about, say from a crash before it was recorded, still counts.
        local.max(usize::from(self.exchange_open.contains(ticker)))
    }

    /// Live contracts still held on one side of a market that has not closed: bought, not yet sold.
    pub fn held_live(&self, ticker: &str, side: &str, now: i64) -> u32 {
        self.trades.iter().filter(|t| t.live() && t.source != "shadow" && t.ticker == ticker && t.side == side && t.result.is_none() && t.close_ts > now).map(|t| t.count.saturating_sub(t.sold())).sum()
    }

    /// Book an early sale of `sold` contracts at `price` across the open live trades on that side, oldest first.
    /// The sell fee is shared by contract.
    pub fn cash_out(&mut self, ticker: &str, side: &str, sold: u32, price: f64, fee: f64, order_ids: &[String], ts: i64) {
        let mut left = sold;
        for t in self.trades.iter_mut().filter(|t| t.live() && t.source != "shadow" && t.ticker == ticker && t.side == side && t.result.is_none()) {
            let n = t.count.saturating_sub(t.sold()).min(left);
            if n == 0 {
                continue;
            }
            let e = t.exit.get_or_insert_with(Exit::default);
            e.price = (e.price * e.count as f64 + price * n as f64) / (e.count + n) as f64;
            e.count += n;
            e.fee += fee * n as f64 / sold as f64;
            e.order_ids.extend(order_ids.iter().cloned());
            e.ts = ts;
            left -= n;
        }
        self.save();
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
        let day_start = stop_day_start();
        self.trades.iter().filter(|t| t.source == "bot" && t.live() && t.placed_ts >= day_start).filter_map(|t| t.pnl).sum()
    }

    /// Realized P&L of every live bot trade in the book, over all days.
    pub fn live_pnl_total(&self) -> f64 {
        let since = total_stop_since();
        self.trades.iter().filter(|t| t.source == "bot" && t.live() && t.placed_ts >= since).filter_map(|t| t.pnl).sum()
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
    /// Dec 15 07:08 UTC, the owner: "stop after losing $100". The stop also trips once today's bot P&L falls `limit` below
    /// its best point of the day, so a day that starts with wins still stops after $100 of losses from its high.
    pub fn daily_stopped(&self, limit: f64) -> bool {
        limit > 0.0 && (self.stop_pnl_today() <= -limit || self.live_drawdown_today() >= limit - 1e-9)
    }

    /// How far today's realized bot P&L sits below its best running total since 00:00 UTC (0 at the day's start).
    pub fn live_drawdown_today(&self) -> f64 {
        let day_start = stop_day_start();
        let mut ts: Vec<(i64, f64)> = self.trades.iter().filter(|t| t.source == "bot" && t.live() && t.placed_ts >= day_start).filter_map(|t| t.pnl.map(|p| (t.placed_ts, p))).collect();
        ts.sort_by_key(|(t, _)| *t);
        let (mut run, mut peak, mut dd) = (0.0f64, 0.0f64, 0.0f64);
        for (_, p) in ts {
            run += p;
            peak = peak.max(run);
            dd = dd.max(peak - run);
        }
        dd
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

    /// True when a trade's window has closed and its result has not been written yet.
    pub fn has_unsettled_past_close(&self) -> bool {
        let now = chrono::Utc::now().timestamp();
        self.trades.iter().any(|t| t.result.is_none() && t.close_ts < now)
    }

    pub async fn settle(&mut self, client: &reqwest::Client, rest_base: &str, supa: Option<&Supa>) {
        let now = chrono::Utc::now().timestamp();
        let mut changed = false;
        // One lookup per market per pass, not one per trade: a window can hold dozens of paper trades, and the extra
        // calls drew 429s from Kalshi right when the window ended.
        let mut looked_up: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        for t in self.trades.iter_mut().filter(|t| t.result.is_none() && t.close_ts < now) {
            let result = match looked_up.get(&t.ticker) {
                Some(r) => r.clone(),
                None => {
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
                    let r = v["market"]["result"].as_str().unwrap_or("").to_string();
                    looked_up.insert(t.ticker.clone(), r.clone());
                    r
                }
            };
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
                    row["message"] = json!(format!("{} | cashed out {} of {} at {:.0}c | holding would have made ${:+.2}", t.note, e.count, t.count, e.price * 100.0, t.hold_pnl(won)));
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
    fn a_window_keeps_the_side_of_its_first_bot_trade() {
        let mut book = TradeBook::load("/nonexistent/window-side-test.jsonl", 10, 10);
        assert_eq!(book.window_side("T", false), None);
        let mut hand = trade("no", 0.40, 1, 50, "manual-1");
        hand.source = "manual".into();
        let mut rule_paper = trade("no", 0.20, 1, 60, "shadow-comeback8-T-1");
        rule_paper.source = "shadow".into();
        let mut sim_no = trade("no", 0.23, 1, 90, "sim-comeback8-T-1");
        sim_no.source = "shadow".into();
        let mut sim_yes = trade("yes", 0.86, 1, 80, "sim-pullback-T-1");
        sim_yes.source = "shadow".into();
        book.trades = vec![hand, rule_paper, trade("yes", 0.86, 1, 100, "pullback-T-1"), trade("no", 0.23, 1, 70, "comeback8-T-1"), sim_no, sim_yes];
        assert_eq!(book.window_side("T", false), Some("no"), "the earliest bot trade, not hand bets or rule records");
        assert_eq!(book.window_side("T", true), Some("yes"), "the paper account keeps its own first side");
        assert_eq!(book.window_side("U", true), None);
    }

    #[test]
    fn a_cash_out_sells_the_oldest_live_contracts_on_its_side_first() {
        let mut book = TradeBook::load("/nonexistent/cash-out-test.jsonl", 10, 10);
        let live = |side: &str, count: u32, coid: &str| {
            let mut t = trade(side, 0.60, count, 100, coid);
            t.close_ts = 1_000;
            t
        };
        let mut paper = live("yes", 5, "paper");
        paper.mode = "PAPER-NORMAL".into();
        book.trades = vec![live("yes", 4, "a"), live("no", 9, "b"), live("yes", 6, "c"), paper];
        assert_eq!(book.held_live("T", "yes", 500), 10, "paper trades are not held");
        assert_eq!(book.held_live("T", "yes", 1_000), 0, "a closed window holds nothing to sell");
        book.cash_out("T", "yes", 7, 0.80, 0.14, &["s1".to_string()], 600);
        assert_eq!((book.trades[0].sold(), book.trades[1].sold(), book.trades[2].sold(), book.trades[3].sold()), (4, 0, 3, 0));
        assert!((book.trades[0].exit.as_ref().unwrap().fee - 0.08).abs() < 1e-9 && (book.trades[2].exit.as_ref().unwrap().price - 0.80).abs() < 1e-9);
        assert_eq!(book.held_live("T", "yes", 500), 3);
        book.cash_out("T", "yes", 3, 0.70, 0.03, &["s2".to_string()], 700);
        let e = book.trades[2].exit.clone().unwrap();
        assert!(e.count == 6 && (e.price - 0.75).abs() < 1e-9 && e.order_ids == ["s1", "s2"] && book.held_live("T", "yes", 500) == 0);
    }

    #[test]
    fn a_trade_sold_early_settles_what_it_sold_and_what_it_held() {
        let mut t = trade("yes", 0.70, 4, 2, "fav-T-1");
        t.exit = Some(Exit { count: 2, price: 0.95, fee: 0.02, order_ids: vec!["s1".into()], ts: 10 });
        assert_eq!(t.sold(), 2);
        assert!((t.settled_pnl(false) - (2.0 * 0.25 - 2.0 * 0.70 - 0.07 - 0.02)).abs() < 1e-9);
        assert!((t.settled_pnl(true) - (2.0 * 0.25 + 2.0 * 0.30 - 0.07 - 0.02)).abs() < 1e-9);
        let held = trade("no", 0.40, 7, 5, "dip-T-1");
        assert!((held.settled_pnl(true) - held.hold_pnl(true)).abs() < 1e-12);
    }
}
