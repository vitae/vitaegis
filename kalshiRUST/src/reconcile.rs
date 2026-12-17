/// Kalshi's own records against the bot's: fills and settlements from the exchange, turned into
/// real-money P&L and compared with the trade book. Read-only: nothing here places or cancels orders.
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

use crate::paper::Trade;

const SERIES_PREFIX: &str = "KXBTC15M";
const PAGE_SIZE: &str = "200";
/// Differences under this many dollars are rounding, not a problem.
const TOLERANCE: f64 = 0.02;
/// How long a trade may wait for its fill to appear in Kalshi's records.
const FILL_GRACE_SECS: i64 = 180;
/// How long a fill may wait for the bot to record it.
const RECORD_GRACE_SECS: i64 = 30;

#[derive(Debug, Clone, PartialEq)]
pub struct Fill {
    pub order_id: String,
    pub ticker: String,
    /// The outcome the fill put the account on: a YES buy or a NO sale is "yes", a NO buy or a YES sale is "no".
    pub outcome: String,
    pub count: f64,
    /// Dollars a contract of `outcome`.
    pub price: f64,
    pub fee: f64,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Settlement {
    pub ticker: String,
    pub result: String,
    pub revenue: f64,
    pub settled_ts: i64,
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v[key].as_str().and_then(|s| s.parse().ok()).or_else(|| v[key].as_f64())
}

/// Kalshi's legacy `side` and `action` on fills no longer say which way a fill went (the bot's NO buys come back as
/// "no"/"sell"), so the direction is read from `outcome_side`, then `book_side`, and only then the legacy pair.
fn outcome(v: &Value) -> Option<String> {
    if let Some(o) = v["outcome_side"].as_str() {
        return Some(o.to_string());
    }
    match v["book_side"].as_str() {
        Some("bid") => return Some("yes".into()),
        Some("ask") => return Some("no".into()),
        _ => {}
    }
    let yes = v["side"].as_str()? == "yes";
    let buy = v["action"].as_str()? == "buy";
    Some(if yes == buy { "yes" } else { "no" }.into())
}

pub fn parse_fill(v: &Value) -> Option<Fill> {
    let outcome = outcome(v)?;
    let price = num(v, if outcome == "yes" { "yes_price_dollars" } else { "no_price_dollars" })?;
    let ts = v["ts"].as_i64().or_else(|| v["created_time"].as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp()))?;
    Some(Fill {
        order_id: v["order_id"].as_str()?.to_string(),
        ticker: v["ticker"].as_str()?.to_string(),
        count: num(v, "count_fp")?,
        price,
        fee: num(v, "fee_cost").unwrap_or(0.0),
        ts,
        outcome,
    })
}

pub fn parse_settlement(v: &Value) -> Option<Settlement> {
    Some(Settlement {
        ticker: v["ticker"].as_str()?.to_string(),
        result: v["market_result"].as_str()?.to_string(),
        revenue: v["revenue"].as_f64().unwrap_or(0.0) / 100.0,
        settled_ts: v["settled_time"].as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp())?,
    })
}

/// One market's position, from its fills. Every fill buys contracts of its outcome at that outcome's price; a YES and a NO
/// contract together pay $1 whatever the result, which is how Kalshi nets a sale, so the payout is the count on the
/// winning outcome and a sale needs no sign of its own.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Position {
    pub yes_count: f64,
    pub no_count: f64,
    pub cost: f64,
    pub fees: f64,
    pub fills: usize,
}

impl Position {
    fn add(&mut self, f: &Fill) {
        match f.outcome.as_str() {
            "yes" => self.yes_count += f.count,
            _ => self.no_count += f.count,
        }
        self.cost += f.count * f.price;
        self.fees += f.fee;
        self.fills += 1;
    }

    fn one_sided(&self) -> bool {
        self.yes_count.abs() < 1e-6 || self.no_count.abs() < 1e-6
    }

    pub fn is_open(&self) -> bool {
        (self.yes_count - self.no_count).abs() > 1e-6
    }

    pub fn payout(&self, result: &str) -> f64 {
        if result == "yes" { self.yes_count } else { self.no_count }
    }

    pub fn net(&self, result: &str) -> f64 {
        self.payout(result) - self.cost - self.fees
    }
}

/// Positions on the bot's series, by market.
pub fn positions(fills: &[Fill]) -> BTreeMap<String, Position> {
    positions_of(fills.iter())
}

fn positions_of<'a>(fills: impl Iterator<Item = &'a Fill>) -> BTreeMap<String, Position> {
    let mut out: BTreeMap<String, Position> = BTreeMap::new();
    for f in fills.filter(|f| f.ticker.starts_with(SERIES_PREFIX)) {
        out.entry(f.ticker.clone()).or_default().add(f);
    }
    out
}

/// Whether a client order id is one the bot gave: "<rule>-<ticker>-<ms>" on the bot's series. The site's Buy
/// buttons use "manual-"; orders from the Kalshi app or site carry neither.
pub fn bot_client_id(client_order_id: &str) -> bool {
    !client_order_id.starts_with("manual-") && client_order_id.contains(&format!("-{}-", SERIES_PREFIX))
}

/// Settled P&L of a set of positions: (all days, settled since `day_start`).
fn settled_net(positions: &BTreeMap<String, Position>, settled: &HashMap<&str, &Settlement>, day_start: i64) -> (f64, f64) {
    let mut net = (0.0, 0.0);
    for (ticker, p) in positions {
        if let Some(s) = settled.get(ticker.as_str()) {
            net.0 += p.net(&s.result);
            if s.settled_ts >= day_start {
                net.1 += p.net(&s.result);
            }
        }
    }
    net
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Report {
    pub since: i64,
    pub fills: usize,
    pub settled_markets: usize,
    pub wins: usize,
    pub losses: usize,
    pub cost: f64,
    pub fees: f64,
    /// Real-money P&L on settled markets, from Kalshi's records alone.
    pub net: f64,
    pub net_today: f64,
    /// The part of `net` from orders the bot placed, whether or not its book still holds them: the loss stops read it.
    pub bot_net: f64,
    pub bot_net_today: f64,
    /// The part from orders placed outside the bot and outside the site's Buy buttons.
    pub outside_net: f64,
    /// The bot's own figure for the same trades.
    pub book_settled: usize,
    pub book_net: f64,
    pub open_tickers: Vec<String>,
    pub problems: Vec<String>,
    /// One row per order placed outside the bot and the site: the owner's own Kalshi app bets.
    #[serde(skip)]
    pub app_trades: Vec<AppTrade>,
}

/// An outside order as the HUD lists it (kalshirust_app_trades).
#[derive(Debug, Clone, PartialEq)]
pub struct AppTrade {
    pub order_id: String,
    pub placed_ts: i64,
    pub ticker: String,
    pub side: String,
    pub count: f64,
    pub price_cents: f64,
    pub fee_cents: f64,
    pub settled_ts: Option<i64>,
    pub result: &'static str,
    pub pnl_cents: Option<i64>,
}

fn app_trades<'a>(fills: impl Iterator<Item = &'a Fill>, settled: &HashMap<&str, &Settlement>) -> Vec<AppTrade> {
    let mut by_order: BTreeMap<&str, Vec<&Fill>> = BTreeMap::new();
    for f in fills.filter(|f| f.ticker.starts_with(SERIES_PREFIX)) {
        by_order.entry(f.order_id.as_str()).or_default().push(f);
    }
    let mut out: Vec<AppTrade> = by_order
        .into_iter()
        .map(|(order_id, fs)| {
            let count: f64 = fs.iter().map(|f| f.count).sum();
            let cost: f64 = fs.iter().map(|f| f.count * f.price).sum();
            let fee: f64 = fs.iter().map(|f| f.fee).sum();
            let side = fs[0].outcome.clone();
            let ticker = fs[0].ticker.clone();
            let s = settled.get(ticker.as_str());
            let pnl = s.map(|s| if s.result == side { count - cost - fee } else { -cost - fee });
            AppTrade {
                order_id: order_id.to_string(),
                placed_ts: fs.iter().map(|f| f.ts).min().unwrap_or(0),
                ticker,
                side,
                count,
                price_cents: if count > 0.0 { cost / count * 100.0 } else { 0.0 },
                fee_cents: fee * 100.0,
                settled_ts: s.map(|s| s.settled_ts),
                result: match pnl { None => "open", Some(p) if p > 0.0 => "won", Some(_) => "lost" },
                pnl_cents: pnl.map(|p| (p * 100.0).round() as i64),
            }
        })
        .collect();
    out.sort_by_key(|t| t.placed_ts);
    out
}

fn differs(a: f64, b: f64) -> bool {
    (a - b).abs() > TOLERANCE
}

/// Compares Kalshi's fills and settlements since `since` with the book's live bot trades. `client_ids` maps Kalshi
/// order ids to their client order ids, which say who placed an order the book no longer holds.
pub fn reconcile(fills: &[Fill], settlements: &[Settlement], client_ids: &HashMap<String, String>, book: &[Trade], since: i64, day_start: i64, now: i64) -> Report {
    let mut r = Report { since, ..Report::default() };
    let positions_by_market = positions(fills);
    let settled: HashMap<&str, &Settlement> = settlements.iter().map(|s| (s.ticker.as_str(), s)).collect();
    r.fills = positions_by_market.values().map(|p| p.fills).sum();

    for (ticker, p) in &positions_by_market {
        let Some(s) = settled.get(ticker.as_str()) else {
            if p.is_open() {
                r.open_tickers.push(ticker.clone());
            }
            continue;
        };
        let net = p.net(&s.result);
        r.settled_markets += 1;
        r.cost += p.cost;
        r.fees += p.fees;
        r.net += net;
        if s.settled_ts >= day_start {
            r.net_today += net;
        }
        if net > 0.0 {
            r.wins += 1;
        } else {
            r.losses += 1;
        }
        if p.one_sided() && differs(s.revenue, p.payout(&s.result)) {
            r.problems.push(format!("{}: Kalshi paid ${:.2}, the fills imply ${:.2}", ticker, s.revenue, p.payout(&s.result)));
        }
    }

    let live: Vec<&Trade> = book.iter().filter(|t| t.live() && t.source == "bot" && t.placed_ts >= since).collect();
    let mut by_order: HashMap<&str, Vec<&Fill>> = HashMap::new();
    for f in fills {
        by_order.entry(f.order_id.as_str()).or_default().push(f);
    }
    for t in &live {
        if let Some(pnl) = t.pnl {
            r.book_settled += 1;
            r.book_net += pnl;
        }
        let Some(order_id) = t.order_id.as_deref() else {
            r.problems.push(format!("{}: the bot recorded a live trade with no order id", t.ticker));
            continue;
        };
        let Some(order_fills) = by_order.get(order_id) else {
            if now - t.placed_ts > FILL_GRACE_SECS {
                r.problems.push(format!("{}: order {} has no fill in Kalshi's records", t.ticker, order_id));
            }
            continue;
        };
        let count: f64 = order_fills.iter().map(|f| f.count).sum();
        let cost: f64 = order_fills.iter().map(|f| f.count * f.price).sum();
        let fee: f64 = order_fills.iter().map(|f| f.fee).sum();
        if (count - t.count as f64).abs() > 0.005 {
            r.problems.push(format!("{}: Kalshi filled {:.2} contracts, the bot recorded {}", t.ticker, count, t.count));
        }
        if differs(cost, t.cost) {
            r.problems.push(format!("{}: Kalshi's cost is ${:.2}, the bot recorded ${:.2}", t.ticker, cost, t.cost));
        }
        if differs(fee, t.fee) {
            r.problems.push(format!("{}: Kalshi's fee is ${:.2}, the bot recorded ${:.2}", t.ticker, fee, t.fee));
        }
        if let (Some(pnl), Some(s)) = (t.pnl, settled.get(t.ticker.as_str())) {
            let side = order_fills[0].outcome.as_str();
            let (sold, proceeds) = t.exit.as_ref().map_or((0.0, 0.0), |e| (e.count as f64, e.count as f64 * e.price - e.fee));
            let net = if s.result == side { count - sold - cost - fee + proceeds } else { -cost - fee + proceeds };
            if differs(net, pnl) {
                r.problems.push(format!("{}: Kalshi's records give ${:+.2}, the bot recorded ${:+.2}", t.ticker, net, pnl));
            }
        }
    }

    // Orders placed from the site's Buy buttons are in the book under source "manual" and count as recorded.
    // The take-profit exit's sell orders are recorded on the trades they closed.
    let known: HashSet<&str> = book
        .iter()
        .filter(|t| t.live() && t.placed_ts >= since)
        .flat_map(|t| t.order_id.as_deref().into_iter().chain(t.exit.iter().flat_map(|e| e.order_ids.iter().map(|o| o.as_str()))))
        .collect();
    let manual: HashSet<&str> = book.iter().filter(|t| t.source == "manual").filter_map(|t| t.order_id.as_deref()).collect();
    let client = |o: &str| client_ids.get(o).map(|c| c.as_str());
    let by_bot = |f: &&Fill| !manual.contains(f.order_id.as_str()) && (client(&f.order_id).map_or(known.contains(f.order_id.as_str()), bot_client_id));
    let outside = |f: &&Fill| !manual.contains(f.order_id.as_str()) && !by_bot(f) && client(&f.order_id).map_or(true, |c| !c.starts_with("manual-"));
    r.app_trades = app_trades(fills.iter().filter(outside), &settled);
    (r.bot_net, r.bot_net_today) = settled_net(&positions_of(fills.iter().filter(by_bot)), &settled, day_start);
    r.outside_net = settled_net(&positions_of(fills.iter().filter(outside)), &settled, day_start).0;

    let mut unbooked: BTreeMap<&str, usize> = BTreeMap::new();
    let mut unknown: BTreeMap<&str, usize> = BTreeMap::new();
    for f in fills.iter().filter(|f| f.ticker.starts_with(SERIES_PREFIX) && now - f.ts > RECORD_GRACE_SECS) {
        if known.contains(f.order_id.as_str()) {
            continue;
        }
        // The owner's own bets from the Kalshi app or site are counted in `outside_net` and are not a problem.
        match client(&f.order_id) {
            Some(c) if bot_client_id(c) || c.starts_with("manual-") => *unbooked.entry(f.ticker.as_str()).or_default() += 1,
            Some(_) => {}
            None => *unknown.entry(f.ticker.as_str()).or_default() += 1,
        }
    }
    for (ticker, n) in unbooked {
        r.problems.push(format!("{}: {} fill(s) from the bot's own orders that its book no longer holds", ticker, n));
    }
    for (ticker, n) in unknown {
        r.problems.push(format!("{}: {} fill(s) from orders Kalshi's order list does not show", ticker, n));
    }
    r
}

fn sign(pem_path: &str, msg: &str) -> Result<String, String> {
    crate::signer::sign(pem_path, msg)
}

/// All pages of a signed portfolio listing since `since`.
async fn listing(client: &reqwest::Client, base: &str, key_id: &str, pem: &str, path: &str, key: &str, since: i64) -> Result<Vec<Value>, String> {
    let since = since.to_string();
    let mut out = Vec::new();
    let mut cursor = String::new();
    loop {
        let ts = chrono::Utc::now().timestamp_millis().to_string();
        let signature = sign(pem, &format!("{}GET/trade-api/v2{}", ts, path))?;
        let mut query = vec![("limit", PAGE_SIZE), ("min_ts", since.as_str())];
        if !cursor.is_empty() {
            query.push(("cursor", cursor.as_str()));
        }
        let resp = client
            .get(format!("{}{}", base, path))
            .query(&query)
            .header("KALSHI-ACCESS-KEY", key_id)
            .header("KALSHI-ACCESS-SIGNATURE", &signature)
            .header("KALSHI-ACCESS-TIMESTAMP", &ts)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = resp.status();
        let page: Value = resp.json().await.map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("{} on {}", status, path));
        }
        let rows = page[key].as_array().cloned().unwrap_or_default();
        let empty = rows.is_empty();
        out.extend(rows);
        cursor = page["cursor"].as_str().unwrap_or("").to_string();
        if cursor.is_empty() || empty {
            return Ok(out);
        }
    }
}

pub struct Records {
    pub fills: Vec<Fill>,
    pub settlements: Vec<Settlement>,
    /// Kalshi order id to client order id, for every order since the start.
    pub client_ids: HashMap<String, String>,
}

/// Kalshi's fills, settlements and orders since `since`.
pub async fn fetch(client: &reqwest::Client, base: &str, key_id: &str, pem: &str, since: i64) -> Result<Records, String> {
    let fills = listing(client, base, key_id, pem, "/portfolio/fills", "fills", since).await?;
    let settlements = listing(client, base, key_id, pem, "/portfolio/settlements", "settlements", since).await?;
    let orders = listing(client, base, key_id, pem, "/portfolio/orders", "orders", since).await?;
    Ok(Records {
        fills: fills.iter().filter_map(parse_fill).collect(),
        settlements: settlements.iter().filter_map(parse_settlement).collect(),
        client_ids: orders
            .iter()
            .filter_map(|o| Some((o["order_id"].as_str()?.to_string(), o["client_order_id"].as_str().unwrap_or("").to_string())))
            .collect(),
    })
}

/// Fills and orders only, for a quick check of what was just placed.
pub async fn fetch_recent(client: &reqwest::Client, base: &str, key_id: &str, pem: &str, since: i64) -> Result<Records, String> {
    let fills = listing(client, base, key_id, pem, "/portfolio/fills", "fills", since).await?;
    let orders = listing(client, base, key_id, pem, "/portfolio/orders", "orders", since).await?;
    Ok(Records {
        fills: fills.iter().filter_map(parse_fill).collect(),
        settlements: Vec::new(),
        client_ids: orders.iter().filter_map(|o| Some((o["order_id"].as_str()?.to_string(), o["client_order_id"].as_str().unwrap_or("").to_string()))).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paper::TradeBook;
    use serde_json::json;

    const T: &str = "KXBTC15M-26NOV020300-00";
    const SINCE: i64 = 1_000;
    const NOW: i64 = 100_000;
    const TODAY: i64 = 50_000;

    /// A buy of `side` at `price`, or a sale of it, which Kalshi records as a buy of the other outcome at 1 - `price`.
    fn fill(order: &str, ticker: &str, side: &str, buy: bool, count: f64, price: f64, fee: f64, ts: i64) -> Fill {
        let other = if side == "yes" { "no" } else { "yes" };
        let (outcome, price) = if buy { (side, price) } else { (other, 1.0 - price) };
        Fill { order_id: order.into(), ticker: ticker.into(), outcome: outcome.into(), count, price, fee, ts }
    }

    fn none() -> HashMap<String, String> {
        HashMap::new()
    }

    fn settled(ticker: &str, result: &str, revenue: f64, ts: i64) -> Settlement {
        Settlement { ticker: ticker.into(), result: result.into(), revenue, settled_ts: ts }
    }

    fn trade(order: Option<&str>, count: u32, price: f64, fee: f64, pnl: Option<f64>) -> Trade {
        serde_json::from_value(json!({
            "mode": "LIVE-NORMAL", "source": "bot", "ticker": T, "side": "yes", "price": price, "count": count,
            "cost": count as f64 * price, "fee": fee, "model_prob": 0.8, "spot": 78000.0, "strike": 77900.0,
            "placed_ts": 2_000, "close_ts": 3_000, "client_order_id": "sharp-1", "order_id": order, "pnl": pnl,
        }))
        .unwrap()
    }

    #[test]
    fn outside_orders_are_listed_one_by_one_open_then_settled() {
        let fill = |o: &str, c: f64, p: f64, ts: i64| Fill { order_id: o.into(), ticker: T.into(), outcome: "yes".into(), count: c, price: p, fee: 0.10, ts };
        let fills = vec![fill("app1", 10.0, 0.60, 100), fill("app1", 5.0, 0.62, 101), fill("bot1", 3.0, 0.70, 102)];
        let ids: HashMap<String, String> = [("bot1".to_string(), format!("learn-{}-1", T))].into();
        let r = reconcile(&fills, &[], &ids, &[], 0, 0, 1_000);
        assert_eq!(r.app_trades.len(), 1);
        let t = &r.app_trades[0];
        assert_eq!((t.order_id.as_str(), t.result, t.pnl_cents, t.placed_ts), ("app1", "open", None, 100));
        assert!((t.count - 15.0).abs() < 1e-9 && (t.price_cents - 60.666_666).abs() < 1e-3 && (t.fee_cents - 20.0).abs() < 1e-9);
        let r = reconcile(&fills, &[settled(T, "yes", 18.0, 900)], &ids, &[], 0, 0, 1_000);
        assert_eq!((r.app_trades[0].result, r.app_trades[0].pnl_cents), ("won", Some(570)));
        let r = reconcile(&fills, &[settled(T, "no", 0.0, 900)], &ids, &[], 0, 0, 1_000);
        assert_eq!((r.app_trades[0].result, r.app_trades[0].pnl_cents), ("lost", Some(-930)));
    }

    #[test]
    fn parses_kalshis_fill_and_settlement_rows() {
        let f = parse_fill(&json!({"action":"buy","count_fp":"57.00","fee_cost":"0.748200","no_price_dollars":"0.7500","order_id":"o1","side":"yes","ticker":T,"ts":1793503117,"yes_price_dollars":"0.2500"})).unwrap();
        assert_eq!((f.outcome.as_str(), f.count, f.price, f.ts), ("yes", 57.0, 0.25, 1793503117));
        assert!((f.fee - 0.7482).abs() < 1e-9);
        let n = parse_fill(&json!({"action":"sell","count_fp":"12.00","no_price_dollars":"0.6500","order_id":"o2","side":"no","ticker":T,"ts":5,"yes_price_dollars":"0.3500"})).unwrap();
        assert_eq!((n.outcome.as_str(), n.price), ("yes", 0.35));
        let s = parse_settlement(&json!({"market_result":"no","revenue":1200,"settled_time":"2026-11-01T03:30:03.607259Z","ticker":T})).unwrap();
        assert_eq!((s.result.as_str(), s.revenue), ("no", 12.0));
        assert!(s.settled_ts > 0);
    }

    #[test]
    fn reads_the_direction_from_outcome_side_over_the_legacy_fields() {
        // How Kalshi returned the bot's NO buys on Dec 8: legacy fields say "sell no", outcome_side says NO.
        let bot = parse_fill(&json!({"action":"sell","side":"no","outcome_side":"no","book_side":"ask","count_fp":"8.00","fee_cost":"0.12","no_price_dollars":"0.6100","yes_price_dollars":"0.3900","order_id":"o","ticker":T,"ts":5})).unwrap();
        assert_eq!((bot.outcome.as_str(), bot.price), ("no", 0.61));
        let bid = parse_fill(&json!({"book_side":"bid","count_fp":"42.16","no_price_dollars":"0.986","yes_price_dollars":"0.014","order_id":"o","ticker":T,"created_time":"2026-12-08T01:27:29Z"})).unwrap();
        assert_eq!((bid.outcome.as_str(), bid.price, bid.ts), ("yes", 0.014, 1796693249));
    }

    #[test]
    fn a_sale_of_no_on_a_no_win_books_the_sale_price() {
        // 072030 on Dec 8: 28 NO bought at about 66c, then all of it sold at 98.6c before a NO result.
        let fills = [fill("o1", T, "no", true, 28.0, 0.66, 0.4, 2_000), fill("s", T, "no", false, 28.0, 0.986, 0.03, 2_500)];
        let r = reconcile(&fills, &[settled(T, "no", 0.0, 3_000)], &none(), &[], SINCE, TODAY, NOW);
        assert!((r.net - (28.0 * (0.986 - 0.66) - 0.43)).abs() < 1e-9, "{}", r.net);
        assert!(r.open_tickers.is_empty());
    }

    #[test]
    fn splits_the_bots_orders_from_orders_placed_elsewhere() {
        let other = "KXBTC15M-26NOV020315-15";
        let fills = [
            fill("archived", T, "no", true, 6.0, 0.70, 0.1, 2_000),
            fill("app", T, "no", true, 7.62, 0.62, 0.12, 2_100),
            fill("site", other, "yes", true, 5.0, 0.60, 0.05, 2_200),
        ];
        let ids: HashMap<String, String> = [
            ("archived".to_string(), format!("pullback-{}-1796690000000", T)),
            ("app".to_string(), "3f1c2a90-77d4-4b1e-9c51-0d6c2b8b6a10".to_string()),
            ("site".to_string(), format!("manual-{}-1796690000000", other)),
        ]
        .into_iter()
        .collect();
        let setts = [settled(T, "yes", 0.0, 60_000), settled(other, "yes", 5.0, 60_000)];
        let r = reconcile(&fills, &setts, &ids, &[], SINCE, TODAY, NOW);
        assert!((r.bot_net - (-4.2 - 0.1)).abs() < 1e-9 && (r.bot_net_today - r.bot_net).abs() < 1e-9);
        assert!((r.outside_net - (-7.62 * 0.62 - 0.12)).abs() < 1e-9);
        let text = r.problems.join(" | ");
        assert!(text.contains(&format!("{}: 1 fill(s) from the bot's own orders that its book no longer holds", T)), "{text}");
        assert!(!text.contains("does not show"), "the owner's own app bet is not a problem: {text}");
    }

    #[test]
    fn knows_the_bots_client_order_ids() {
        assert!(bot_client_id("pullback-KXBTC15M-26DEC072030-30-1796692832000"));
        assert!(bot_client_id("tp-KXBTC15M-26DEC072030-30-1796692832000"));
        assert!(!bot_client_id("manual-KXBTC15M-26DEC072030-30-1796692832000"));
        assert!(!bot_client_id("3f1c2a90-77d4-4b1e-9c51-0d6c2b8b6a10"));
        assert!(!bot_client_id(""));
    }

    #[test]
    fn a_win_and_a_loss_net_out_from_kalshis_records() {
        let other = "KXBTC15M-26NOV020315-15";
        let fills = [fill("o1", T, "yes", true, 6.0, 0.78, 0.07, 2_000), fill("o2", other, "no", true, 6.0, 0.80, 0.06, 2_100)];
        let setts = [settled(T, "yes", 6.0, 60_000), settled(other, "yes", 0.0, 3_000)];
        let r = reconcile(&fills, &setts, &none(), &[], SINCE, TODAY, NOW);
        assert_eq!((r.settled_markets, r.wins, r.losses), (2, 1, 1));
        let win = 6.0 - 6.0 * 0.78 - 0.07;
        let loss = -(6.0 * 0.80) - 0.06;
        assert!((r.net - (win + loss)).abs() < 1e-9);
        assert!((r.net_today - win).abs() < 1e-9);
    }

    #[test]
    fn a_matching_book_has_no_problems() {
        let fills = [fill("o1", T, "yes", true, 6.0, 0.78, 0.07, 2_000)];
        let setts = [settled(T, "yes", 6.0, 3_000)];
        let book = [trade(Some("o1"), 6, 0.78, 0.07, Some(6.0 - 6.0 * 0.78 - 0.07))];
        let r = reconcile(&fills, &setts, &none(), &book, SINCE, TODAY, NOW);
        assert_eq!(r.problems, Vec::<String>::new());
        assert_eq!(r.book_settled, 1);
        assert!((r.book_net - r.net).abs() < 1e-9);
    }

    #[test]
    fn a_take_profit_sale_matches_kalshis_records() {
        let fills = [fill("o1", T, "yes", true, 6.0, 0.78, 0.07, 2_000), fill("s1", T, "yes", false, 6.0, 0.95, 0.02, 2_500)];
        let setts = [settled(T, "no", 0.0, 3_000)];
        let mut t = trade(Some("o1"), 6, 0.78, 0.07, None);
        t.exit = Some(crate::paper::Exit { count: 6, price: 0.95, fee: 0.02, order_ids: vec!["s1".into()], ts: 2_500 });
        t.pnl = Some(t.settled_pnl(false));
        let r = reconcile(&fills, &setts, &none(), &[t], SINCE, TODAY, NOW);
        assert_eq!(r.problems, Vec::<String>::new());
        assert!((r.book_net - r.net).abs() < 1e-9 && (r.net - (6.0 * 0.17 - 0.09)).abs() < 1e-9);
    }

    #[test]
    fn flags_a_different_count_cost_fee_or_result() {
        let fills = [fill("o1", T, "yes", true, 5.0, 0.80, 0.20, 2_000)];
        let setts = [settled(T, "no", 0.0, 3_000)];
        let book = [trade(Some("o1"), 6, 0.78, 0.07, Some(1.25))];
        let r = reconcile(&fills, &setts, &none(), &book, SINCE, TODAY, NOW);
        let text = r.problems.join(" | ");
        assert!(text.contains("filled 5.00 contracts, the bot recorded 6"), "{text}");
        assert!(text.contains("cost is $4.00"), "{text}");
        assert!(text.contains("fee is $0.20"), "{text}");
        assert!(text.contains("the bot recorded $+1.25"), "{text}");
    }

    #[test]
    fn flags_a_fill_the_bot_did_not_record_after_the_grace_period() {
        let old = [fill("x", T, "yes", true, 6.0, 0.78, 0.07, NOW - 100)];
        assert!(reconcile(&old, &[], &none(), &[], SINCE, TODAY, NOW).problems[0].contains("does not show"));
        let fresh = [fill("x", T, "yes", true, 6.0, 0.78, 0.07, NOW - 5)];
        assert!(reconcile(&fresh, &[], &none(), &[], SINCE, TODAY, NOW).problems.is_empty());
    }

    #[test]
    fn flags_a_recorded_order_with_no_fill_after_the_grace_period() {
        let book = [trade(Some("o1"), 6, 0.78, 0.07, None)];
        assert!(reconcile(&[], &[], &none(), &book, SINCE, TODAY, NOW).problems[0].contains("no fill"));
        assert!(reconcile(&[], &[], &none(), &book, SINCE, TODAY, 2_010).problems.is_empty());
    }

    #[test]
    fn ignores_paper_trades_and_trades_before_the_start_time() {
        let mut paper = trade(Some("p"), 6, 0.78, 0.07, Some(1.25));
        paper.mode = "PAPER-NORMAL".into();
        let mut old = trade(Some("q"), 6, 0.78, 0.07, Some(1.25));
        old.placed_ts = SINCE - 1;
        let r = reconcile(&[], &[], &none(), &[paper, old], SINCE, TODAY, NOW);
        assert!(r.problems.is_empty());
        assert_eq!(r.book_settled, 0);
    }

    #[test]
    fn ignores_other_markets_but_reports_open_positions_here() {
        let fills = [fill("o", "KXETH15M-1", "yes", true, 5.0, 0.5, 0.0, 2_000), fill("x", T, "yes", true, 5.0, 0.5, 0.0, NOW - 5)];
        let r = reconcile(&fills, &[], &none(), &[], SINCE, TODAY, NOW);
        assert_eq!(r.fills, 1);
        assert_eq!(r.open_tickers, vec![T.to_string()]);
    }

    #[test]
    fn checks_what_kalshi_paid_on_a_one_sided_position() {
        let fills = [fill("o1", T, "yes", true, 6.0, 0.78, 0.07, 2_000)];
        let r = reconcile(&fills, &[settled(T, "yes", 5.0, 3_000)], &none(), &[trade(Some("o1"), 6, 0.78, 0.07, None)], SINCE, TODAY, NOW);
        assert!(r.problems[0].contains("Kalshi paid $5.00"));
    }

    #[test]
    fn a_position_only_kalshi_knows_about_uses_the_windows_trade() {
        let path = std::env::temp_dir().join("kalshirust_reconcile_test_missing.jsonl");
        let mut book = TradeBook::load(path.to_str().unwrap(), 10, 10);
        assert_eq!(book.open_on(T), 0);
        book.exchange_open.insert(T.to_string());
        assert_eq!(book.open_on(T), 1);
    }

    #[test]
    fn the_loss_stops_count_the_bots_orders_its_book_lost() {
        let path = std::env::temp_dir().join("kalshirust_reconcile_test_missing2.jsonl");
        let mut book = TradeBook::load(path.to_str().unwrap(), 10, 10);
        assert!(!book.daily_stopped(30.0));
        book.exchange_pnl_today = Some(-31.0);
        book.exchange_pnl_total = Some(-31.0);
        assert!(book.daily_stopped(30.0));
        assert_eq!(book.stop_pnl_total(), -31.0);
        book.exchange_pnl_today = Some(5.0);
        assert!(!book.daily_stopped(30.0));
    }
}
