//! Outside market data logged on each heartbeat (Dec 9, owner: "we need to add more data like VOLUME and buying and
//! selling pressure"). Two more exchanges in the index Kalshi settles on (CF Benchmarks BRTI: Kraken, Bitstamp) and
//! the Hyperliquid BTC perpetual (taker flow, funding, open interest, mark against oracle). No rule reads them; a
//! feed that cannot connect leaves its fields empty and retries.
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

/// Starts the three feeds; each reconnects on its own.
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
}
