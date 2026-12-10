//! Outside market data logged on each heartbeat (Dec 9, owner: "we need to add more data like VOLUME and buying and
//! selling pressure"). Two more exchanges in the index Kalshi settles on (CF Benchmarks BRTI: Kraken, Bitstamp) and
//! the Hyperliquid BTC perpetual (taker flow, funding, open interest, mark against oracle). No rule reads them; a
//! feed that cannot connect leaves its fields empty and retries.
//! Dec 10 (owner on the Pro database: "utilize the most amount of real-time bitcoin chart pattern data"): Gemini (also
//! in BRTI), Kalshi's own trade tape for the window, and one row per second of everything into `kalshirust_ticks_1s`.
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};
use tokio_tungstenite::{connect_async, tungstenite::protocol::Message};

const KEEP_SECS: i64 = 300;

#[derive(Default)]
struct Venue {
    /// (unix seconds, size signed by the taker: + bought, - sold).
    trades: VecDeque<(i64, f64)>,
    last_px: Option<f64>,
    last_ts: i64,
}

#[derive(Default)]
struct Perp {
    funding: Option<f64>,
    open_interest: Option<f64>,
    mark: Option<f64>,
    oracle: Option<f64>,
    oi_hist: VecDeque<(i64, f64)>,
}

#[derive(Default)]
struct State {
    venues: HashMap<&'static str, Venue>,
    perp: Perp,
}

fn state() -> &'static Mutex<State> {
    static S: OnceLock<Mutex<State>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(State::default()))
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn num(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

fn push_trade(venue: &'static str, ts: i64, taker_buy: bool, size: f64, px: Option<f64>) {
    if !(size > 0.0) {
        return;
    }
    let mut s = state().lock().unwrap();
    let v = s.venues.entry(venue).or_default();
    v.trades.push_back((ts, if taker_buy { size } else { -size }));
    while v.trades.front().map_or(false, |(t, _)| ts - t > KEEP_SECS) {
        v.trades.pop_front();
    }
    if let Some(p) = px.filter(|p| *p > 0.0) {
        v.last_px = Some(p);
        v.last_ts = ts;
    }
}

/// Kraken v2 `trade` message: `side` is the taker's.
fn on_kraken(v: &Value) {
    if v["channel"] != "trade" {
        return;
    }
    for t in v["data"].as_array().into_iter().flatten() {
        if let (Some(q), Some(side)) = (num(&t["qty"]), t["side"].as_str()) {
            push_trade("kraken", now(), side == "buy", q, num(&t["price"]));
        }
    }
}

/// Bitstamp `live_trades_btcusd`: `type` 0 is a buy, 1 a sell, by the taker.
fn on_bitstamp(v: &Value) {
    if v["event"] != "trade" {
        return;
    }
    let d = &v["data"];
    if let (Some(q), Some(kind)) = (num(&d["amount"]), d["type"].as_i64()) {
        push_trade("bitstamp", now(), kind == 0, q, num(&d["price"]));
    }
}

/// Gemini v1 market data: `makerSide` "ask" means the taker bought.
fn on_gemini(v: &Value) {
    if v["type"] != "update" {
        return;
    }
    for e in v["events"].as_array().into_iter().flatten() {
        if let (true, Some(q), Some(maker)) = (e["type"] == "trade", num(&e["amount"]), e["makerSide"].as_str()) {
            push_trade("gemini", now(), maker == "ask", q, num(&e["price"]));
        }
    }
}

/// Kalshi `trade` on the window's market: `taker_side` "yes" bought YES. Contracts; the price is YES in dollars.
pub fn on_kalshi_trade(v: &Value) {
    let m = &v["msg"];
    if let (Some(q), Some(side)) = (num(&m["count_fp"]).or_else(|| num(&m["count"])), m["taker_side"].as_str()) {
        let px = num(&m["yes_price_dollars"]).or_else(|| num(&m["yes_price"]).map(|c| c / 100.0));
        push_trade("kalshi", now(), side == "yes", q, px);
    }
}

/// Drops the previous window's Kalshi trades when a new window starts.
pub fn reset_kalshi() {
    state().lock().unwrap().venues.remove("kalshi");
}

/// Hyperliquid `trades` (side "B" taker bought, "A" taker sold) and `activeAssetCtx` (funding, open interest, mark,
/// oracle).
fn on_hyperliquid(v: &Value) {
    match v["channel"].as_str() {
        Some("trades") => {
            for t in v["data"].as_array().into_iter().flatten() {
                if let (Some(q), Some(side)) = (num(&t["sz"]), t["side"].as_str()) {
                    push_trade("hl", now(), side == "B", q, num(&t["px"]));
                }
            }
        }
        Some("activeAssetCtx") => {
            let c = &v["data"]["ctx"];
            let ts = now();
            let mut s = state().lock().unwrap();
            let p = &mut s.perp;
            p.funding = num(&c["funding"]).or(p.funding);
            p.mark = num(&c["markPx"]).or(p.mark);
            p.oracle = num(&c["oraclePx"]).or(p.oracle);
            if let Some(oi) = num(&c["openInterest"]) {
                p.open_interest = Some(oi);
                if p.oi_hist.back().map_or(true, |(t, _)| ts - t >= 5) {
                    p.oi_hist.push_back((ts, oi));
                }
                while p.oi_hist.front().map_or(false, |(t, _)| ts - t > KEEP_SECS + 10) {
                    p.oi_hist.pop_front();
                }
            }
        }
        _ => {}
    }
}

async fn feed(name: &'static str, url: &'static str, subs: Vec<Value>, on: fn(&Value)) {
    let mut wait = 5u64;
    loop {
        match connect_async(url).await {
            Ok((stream, _)) => {
                let (mut w, mut r) = stream.split();
                let mut ok = true;
                for s in &subs {
                    ok &= w.send(Message::Text(s.to_string())).await.is_ok();
                }
                if ok {
                    println!("[EXT] {} feed connected", name);
                    wait = 5;
                    let mut last_ping = std::time::Instant::now();
                    while let Some(Ok(msg)) = r.next().await {
                        if let Message::Text(txt) = msg {
                            if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                                on(&v);
                            }
                        }
                        if name == "hyperliquid" && last_ping.elapsed().as_secs() >= 30 {
                            let _ = w.send(Message::Text(json!({ "method": "ping" }).to_string())).await;
                            last_ping = std::time::Instant::now();
                        }
                    }
                }
                eprintln!("[EXT] {} feed closed; reconnecting", name);
            }
            Err(e) => eprintln!("[EXT] {} feed failed: {}", name, e),
        }
        tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
        wait = (wait * 2).min(300);
    }
}

/// Starts the four feeds; each reconnects on its own.
pub fn spawn() {
    tokio::spawn(feed(
        "kraken",
        "wss://ws.kraken.com/v2",
        vec![json!({ "method": "subscribe", "params": { "channel": "trade", "symbol": ["BTC/USD"] } })],
        on_kraken,
    ));
    tokio::spawn(feed(
        "bitstamp",
        "wss://ws.bitstamp.net",
        vec![json!({ "event": "bts:subscribe", "data": { "channel": "live_trades_btcusd" } })],
        on_bitstamp,
    ));
    tokio::spawn(feed(
        "gemini",
        "wss://api.gemini.com/v1/marketdata/BTCUSD?trades=true&bids=false&offers=false&heartbeat=true",
        vec![],
        on_gemini,
    ));
    tokio::spawn(feed(
        "hyperliquid",
        "wss://api.hyperliquid.xyz/ws",
        vec![
            json!({ "method": "subscribe", "subscription": { "type": "trades", "coin": "BTC" } }),
            json!({ "method": "subscribe", "subscription": { "type": "activeAssetCtx", "coin": "BTC" } }),
        ],
        on_hyperliquid,
    ));
}

fn flow(v: &Venue, now: i64, secs: i64) -> (f64, f64) {
    v.trades.iter().filter(|(t, _)| now - t < secs).fold((0.0, 0.0), |(n, a), (_, x)| (n + x, a + x.abs()))
}

/// Adds the outside fields to a heartbeat's `features` object: per venue taker flow over 60 and 300 s and the last
/// price (when under 60 s old), and the perpetual's funding, open interest, its change over 5 minutes, and mark
/// against oracle.
pub fn add_features(out: &mut serde_json::Map<String, Value>) {
    let t = now();
    let s = state().lock().unwrap();
    for (name, v) in &s.venues {
        let (n60, a60) = flow(v, t, 60);
        let (n300, a300) = flow(v, t, 300);
        out.insert(format!("{}_net60", name), json!(n60));
        out.insert(format!("{}_vol60", name), json!(a60));
        out.insert(format!("{}_net300", name), json!(n300));
        out.insert(format!("{}_vol300", name), json!(a300));
        if t - v.last_ts < 60 {
            out.insert(format!("{}_px", name), json!(v.last_px));
        }
    }
    let p = &s.perp;
    out.insert("hl_funding".into(), json!(p.funding));
    out.insert("hl_oi".into(), json!(p.open_interest));
    let oi_then = p.oi_hist.iter().find(|(ts, _)| t - ts <= KEEP_SECS).map(|(_, oi)| *oi);
    out.insert("hl_oi_chg300".into(), json!(p.open_interest.zip(oi_then).map(|(a, b)| a - b)));
    out.insert("hl_premium".into(), json!(p.mark.zip(p.oracle).filter(|(_, o)| *o > 0.0).map(|(m, o)| m / o - 1.0)));
}

/// Columns of `kalshirust_ticks_1s`, one row per second (migration 20261210013000).
pub const TICK_COLUMNS: &[&str] = &[
    "ts", "ticker", "secs_left", "strike", "yes_bid", "yes_ask", "brti", "cb_px", "cb_net", "cb_vol", "cb_top_imb",
    "kraken_px", "kraken_net", "kraken_vol", "bitstamp_px", "bitstamp_net", "bitstamp_vol", "gemini_px", "gemini_net",
    "gemini_vol", "hl_px", "hl_net", "hl_vol", "hl_mark", "hl_oracle", "hl_funding", "hl_oi", "kalshi_px",
    "kalshi_net", "kalshi_vol",
];

/// Adds each venue's last price (under 60 s old) and taker flow during second `s`, and the perpetual's state.
pub fn second_fields(s: i64, out: &mut serde_json::Map<String, Value>) {
    let st = state().lock().unwrap();
    for (name, v) in &st.venues {
        let (n, a) = v.trades.iter().filter(|(t, _)| *t == s).fold((0.0, 0.0), |(n, a), (_, x)| (n + x, a + x.abs()));
        out.insert(format!("{}_net", name), json!(n));
        out.insert(format!("{}_vol", name), json!(a));
        if s - v.last_ts < 60 {
            out.insert(format!("{}_px", name), json!(v.last_px));
        }
    }
    let p = &st.perp;
    out.insert("hl_mark".into(), json!(p.mark));
    out.insert("hl_oracle".into(), json!(p.oracle));
    out.insert("hl_funding".into(), json!(p.funding));
    out.insert("hl_oi".into(), json!(p.open_interest));
}

/// A row with exactly `TICK_COLUMNS` (bulk inserts need the same keys on every row); missing ones are null.
pub fn tick_row(mut m: serde_json::Map<String, Value>) -> Value {
    Value::Object(TICK_COLUMNS.iter().map(|c| (c.to_string(), m.remove(*c).unwrap_or(Value::Null))).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_each_feed_and_fills_the_features() {
        on_kraken(&json!({"channel": "trade", "type": "update", "data": [{"symbol": "BTC/USD", "side": "buy", "price": 48000.0, "qty": 0.5}, {"side": "sell", "price": 48001.0, "qty": 0.2}]}));
        on_bitstamp(&json!({"event": "trade", "channel": "live_trades_btcusd", "data": {"amount": 0.1, "price": 48002.0, "type": 1}}));
        on_hyperliquid(&json!({"channel": "trades", "data": [{"coin": "BTC", "side": "B", "px": "48003", "sz": "1.5"}]}));
        on_hyperliquid(&json!({"channel": "activeAssetCtx", "data": {"coin": "BTC", "ctx": {"funding": "0.0000125", "openInterest": "30000.5", "markPx": "48010", "oraclePx": "48000"}}}));
        let mut m = serde_json::Map::new();
        add_features(&mut m);
        assert!((m["kraken_net60"].as_f64().unwrap() - 0.3).abs() < 1e-9);
        assert!((m["kraken_vol60"].as_f64().unwrap() - 0.7).abs() < 1e-9);
        assert!((m["bitstamp_net60"].as_f64().unwrap() + 0.1).abs() < 1e-9);
        assert!((m["hl_net60"].as_f64().unwrap() - 1.5).abs() < 1e-9);
        assert_eq!(m["kraken_px"], json!(48001.0));
        assert!((m["hl_premium"].as_f64().unwrap() - 10.0 / 48000.0).abs() < 1e-12);
        assert_eq!(m["hl_oi_chg300"], json!(0.0));
        assert_eq!(m["hl_funding"], json!(0.0000125));
    }

    #[test]
    fn gemini_kalshi_and_the_one_second_row() {
        on_gemini(&json!({"type": "update", "events": [{"type": "trade", "price": "48005", "amount": "0.25", "makerSide": "ask"}, {"type": "trade", "price": "48004", "amount": "0.05", "makerSide": "bid"}]}));
        on_kalshi_trade(&json!({"type": "trade", "msg": {"market_ticker": "KXBTC15M-X", "yes_price_dollars": "0.6200", "count_fp": "40.00", "taker_side": "no"}}));
        let mut m = serde_json::Map::new();
        second_fields(now(), &mut m);
        assert!((m["gemini_net"].as_f64().unwrap() - 0.2).abs() < 1e-9);
        assert!((m["gemini_vol"].as_f64().unwrap() - 0.3).abs() < 1e-9);
        assert_eq!(m["kalshi_net"], json!(-40.0));
        assert_eq!(m["kalshi_px"], json!(0.62));
        m.insert("not_a_column".into(), json!(1));
        let row = tick_row(m);
        let o = row.as_object().unwrap();
        assert_eq!(o.len(), TICK_COLUMNS.len());
        assert!(o["ticker"].is_null() && !o.contains_key("not_a_column"));
        reset_kalshi();
        let mut m = serde_json::Map::new();
        second_fields(now(), &mut m);
        assert!(!m.contains_key("kalshi_net"));
    }
}
