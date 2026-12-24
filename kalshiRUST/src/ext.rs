//! Outside market data logged on each heartbeat (Dec 9, owner: "we need to add more data like VOLUME and buying and
//! selling pressure"). Two more exchanges in the index Kalshi settles on (CF Benchmarks BRTI: Kraken, Bitstamp) and
//! the Hyperliquid BTC perpetual (taker flow, funding, open interest, mark against oracle). No rule reads them; a
//! feed that cannot connect leaves its fields empty and retries.
//! Dec 10 (owner on the Pro database: "utilize the most amount of real-time bitcoin chart pattern data"): Gemini (also
//! in BRTI), Kalshi's own trade tape for the window, and one row per second of everything into `kalshirust_ticks_1s`.
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, VecDeque};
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

/// An order book, price in cents to size in BTC: Coinbase BTC-USD from `level2_batch`, Kraken's top 100 levels,
/// Bitstamp's top 100.
#[derive(Default)]
struct CbBook {
    bids: BTreeMap<i64, f64>,
    asks: BTreeMap<i64, f64>,
    at: i64,
}

/// One second of unconfirmed Bitcoin transactions: count, BTC in their outputs, and the transactions of BIG_TX_BTC or more.
#[derive(Clone, Copy, Default)]
struct MempoolSecond {
    ts: i64,
    n: u32,
    btc: f64,
    big_n: u32,
    big_btc: f64,
    max_btc: f64,
}

/// Dec 24, owner: "add unconfirmed bitcoin transactions straight from the block chain". A transaction whose outputs total
/// this many BTC counts as a large transfer (the sum includes change, so it overstates what moved).
const BIG_TX_BTC: f64 = 100.0;

/// One second of Coinbase `matches`: high, low, trade count, largest trade.
#[derive(Clone, Copy)]
struct CbSecond {
    ts: i64,
    hi: f64,
    lo: f64,
    n: u32,
    max: f64,
}

#[derive(Default)]
struct State {
    venues: HashMap<&'static str, Venue>,
    perp: Perp,
    book: CbBook,
    cb_secs: VecDeque<CbSecond>,
    /// Kraken and Bitstamp books.
    books: HashMap<&'static str, CbBook>,
    /// Coinbase top of book after the last update (bid, bid size, ask, ask size), and order flow imbalance per second.
    top: Option<(i64, f64, i64, f64)>,
    ofi: VecDeque<(i64, f64)>,
    /// Unconfirmed Bitcoin transactions per second, from blockchain.info's websocket.
    mempool: VecDeque<MempoolSecond>,
    /// Deribit's BTC implied volatility index (annualised, as a fraction) and when it was read.
    dvol: Option<(f64, i64)>,
    /// US high-impact economic releases (unix seconds, title), from the weekly calendar.
    news: Vec<(i64, String)>,
    /// Hyperliquid's price over Coinbase's in basis points, once a second, for `lead_base`.
    lead_hist: VecDeque<(i64, f64)>,
}

/// The perpetual trades at a standing premium or discount to spot (about +10 bps for most of Dec 15-23), so a lead only says
/// something against its own recent average. The average covers LEAD_BASE_SECS up to LEAD_BASE_SKIP_SECS ago, so a jump is
/// not measured against itself; None on fewer than LEAD_BASE_MIN_N seconds (the first minutes after a restart).
const LEAD_BASE_SECS: i64 = 900;
const LEAD_BASE_SKIP_SECS: i64 = 60;
const LEAD_BASE_MIN_N: usize = 240;
fn lead_base(hist: &VecDeque<(i64, f64)>, now: i64) -> Option<f64> {
    let v: Vec<f64> = hist.iter().filter(|(t, _)| (LEAD_BASE_SKIP_SECS..=LEAD_BASE_SECS).contains(&(now - t))).map(|(_, x)| *x).collect();
    (v.len() >= LEAD_BASE_MIN_N).then(|| v.iter().sum::<f64>() / v.len() as f64)
}

/// Deribit DVOL `get_volatility_index_data` candles: [ms, open, high, low, close]; the newest close. Deribit quotes
/// it in percent (about 50); a value under 3 is taken as already a fraction.
fn dvol_from(v: &Value) -> Option<f64> {
    let c = v["result"]["data"].as_array()?.iter().filter_map(|r| r[4].as_f64()).last()?;
    Some(if c > 3.0 { c / 100.0 } else { c })
}

/// The weekly calendar's US events marked "High" impact, as (unix seconds, title).
fn news_from(v: &Value) -> Vec<(i64, String)> {
    let mut out: Vec<(i64, String)> = v
        .as_array()
        .into_iter()
        .flatten()
        .filter(|e| e["country"] == "USD" && e["impact"] == "High")
        .filter_map(|e| Some((chrono::DateTime::parse_from_rfc3339(e["date"].as_str()?).ok()?.timestamp(), e["title"].as_str().unwrap_or("").to_string())))
        .collect();
    out.sort();
    out
}

/// The first US high-impact release between `from` and `to` (unix seconds), if any.
pub fn high_news_between(from: i64, to: i64) -> Option<(i64, String)> {
    state().lock().unwrap().news.iter().find(|(t, _)| *t >= from && *t <= to).cloned()
}

async fn poll_dvol(client: reqwest::Client) {
    let mut fails = 0u32;
    loop {
        let end = now() * 1000;
        let url = format!("https://www.deribit.com/api/v2/public/get_volatility_index_data?currency=BTC&start_timestamp={}&end_timestamp={}&resolution=60", end - 600_000, end);
        let read = match client.get(&url).send().await {
            Ok(r) => r.json::<Value>().await.ok().as_ref().and_then(dvol_from),
            Err(_) => None,
        };
        match read {
            Some(d) => {
                if state().lock().unwrap().dvol.replace((d, now())).is_none() {
                    println!("[EXT] deribit DVOL {:.1}%", d * 100.0);
                }
            }
            None => {
                fails += 1;
                if fails == 1 || fails % 60 == 0 {
                    eprintln!("[EXT] deribit DVOL read failed ({} so far)", fails);
                }
            }
        }
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    }
}

async fn poll_news(client: reqwest::Client) {
    loop {
        match client.get("https://nfs.faireconomy.media/ff_calendar_thisweek.json").send().await {
            Ok(r) => match r.json::<Value>().await {
                Ok(v) => {
                    let n = news_from(&v);
                    let mut s = state().lock().unwrap();
                    if s.news.is_empty() || !n.is_empty() {
                        println!("[EXT] news calendar: {} US high-impact releases this week", n.len());
                        s.news = n;
                    }
                }
                Err(e) => eprintln!("[EXT] news calendar unreadable: {}", e),
            },
            Err(e) => eprintln!("[EXT] news calendar failed: {}", e),
        }
        tokio::time::sleep(std::time::Duration::from_secs(1800)).await;
    }
}

/// Levels kept per side of the Kraken and Bitstamp books.
const OUTSIDE_LEVELS: usize = 100;

/// Order flow imbalance of one top-of-book change (Cont, Kukanov and Stoikov 2014): bid size added or bid price up
/// counts as buying pressure, ask size added or ask price down as selling, each in BTC.
fn ofi_step(prev: (i64, f64, i64, f64), cur: (i64, f64, i64, f64)) -> f64 {
    let (pb, pq, pa, paq) = prev;
    let (b, q, a, aq) = cur;
    let bid = if b > pb { q } else if b < pb { -pq } else { q - pq };
    let ask = if a < pa { aq } else if a > pa { -paq } else { aq - paq };
    bid - ask
}

/// Depth bands, in basis points from the mid, summed on each side of the Coinbase book.
const DEPTH_BPS: [i64; 3] = [10, 25, 50];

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
    if v["channel"] == "book" {
        return on_kraken_book(v);
    }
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
    if v["event"] == "data" && v["channel"] == "order_book_btcusd" {
        return on_bitstamp_book(v);
    }
    if v["event"] != "trade" {
        return;
    }
    let d = &v["data"];
    if let (Some(q), Some(kind)) = (num(&d["amount"]), d["type"].as_i64()) {
        push_trade("bitstamp", now(), kind == 0, q, num(&d["price"]));
    }
}

fn cents(v: &Value) -> Option<i64> {
    num(v).map(|p| (p * 100.0).round() as i64)
}

/// Coinbase `level2_batch` (snapshot, then l2update with each level's new size; 0 removes it) and `matches` (every
/// trade; `side` is the maker's, so "sell" is a taker buy). The ticker feed in main.rs batches trades under load.
fn on_coinbase(v: &Value) {
    if v["type"] == "match" && v["product_id"] == "ETH-USD" {
        if let (Some(q), Some(maker)) = (num(&v["size"]), v["side"].as_str()) {
            push_trade("eth", now(), maker == "sell", q, num(&v["price"]));
        }
        return;
    }
    if v["product_id"].as_str().map_or(false, |p| p != "BTC-USD") {
        return;
    }
    match v["type"].as_str() {
        Some("snapshot") => {
            let side = |k: &str| -> BTreeMap<i64, f64> {
                v[k].as_array().into_iter().flatten().filter_map(|l| Some((cents(&l[0])?, num(&l[1])?))).filter(|(_, q)| *q > 0.0).collect()
            };
            let book = CbBook { bids: side("bids"), asks: side("asks"), at: now() };
            publish_top("coinbase", &book);
            let mut s = state().lock().unwrap();
            s.book = book;
            s.top = None;
        }
        Some("l2update") => {
            let mut s = state().lock().unwrap();
            s.book.at = now();
            for c in v["changes"].as_array().into_iter().flatten() {
                if let (Some(side), Some(px), Some(q)) = (c[0].as_str(), cents(&c[1]), num(&c[2])) {
                    let book = if side == "buy" { &mut s.book.bids } else { &mut s.book.asks };
                    if q > 0.0 {
                        book.insert(px, q);
                    } else {
                        book.remove(&px);
                    }
                }
            }
            publish_top("coinbase", &s.book);
            let top = s.book.bids.iter().next_back().zip(s.book.asks.iter().next()).map(|((b, q), (a, aq))| (*b, *q, *a, *aq));
            if let (Some(prev), Some(cur)) = (s.top, top) {
                let e = ofi_step(prev, cur);
                let ts = now();
                match s.ofi.back_mut() {
                    Some((t, x)) if *t == ts => *x += e,
                    _ => s.ofi.push_back((ts, e)),
                }
                while s.ofi.front().map_or(false, |(t, _)| ts - t > KEEP_SECS) {
                    s.ofi.pop_front();
                }
            }
            s.top = top;
        }
        Some("match") => {
            if let (Some(q), Some(px), Some(maker)) = (num(&v["size"]), num(&v["price"]), v["side"].as_str()) {
                let ts = now();
                push_trade("cbm", ts, maker == "sell", q, Some(px));
                let mut s = state().lock().unwrap();
                match s.cb_secs.back_mut() {
                    Some(c) if c.ts == ts => {
                        c.hi = c.hi.max(px);
                        c.lo = c.lo.min(px);
                        c.n += 1;
                        c.max = c.max.max(q);
                    }
                    _ => s.cb_secs.push_back(CbSecond { ts, hi: px, lo: px, n: 1, max: q }),
                }
                while s.cb_secs.front().map_or(false, |c| ts - c.ts > 60) {
                    s.cb_secs.pop_front();
                }
            }
        }
        _ => {}
    }
}

/// Coinbase mid, spread, and (bid BTC, ask BTC) within each of `DEPTH_BPS` of the mid.
fn cb_depth(b: &CbBook) -> Option<(f64, f64, [(f64, f64); 3])> {
    if now() - b.at > 10 {
        return None;
    }
    let (&bid, _) = b.bids.iter().next_back()?;
    let (&ask, _) = b.asks.iter().next()?;
    if ask <= bid {
        return None;
    }
    let mid = (bid + ask) as f64 / 2.0;
    let mut out = [(0.0, 0.0); 3];
    for (i, bps) in DEPTH_BPS.iter().enumerate() {
        let off = (mid * *bps as f64 / 10_000.0) as i64;
        let lo = (mid as i64) - off;
        let hi = (mid.ceil() as i64) + off;
        out[i] = (b.bids.range(lo..).map(|(_, q)| q).sum(), b.asks.range(..=hi).map(|(_, q)| q).sum());
    }
    Some((mid / 100.0, (ask - bid) as f64 / 100.0, out))
}

/// Publishes a book's best bid and ask to the lock-free spot board the BRTI proxy reads.
fn publish_top(name: &str, b: &CbBook) {
    if let (Some((&bid, _)), Some((&ask, _))) = (b.bids.iter().next_back(), b.asks.iter().next()) {
        if ask >= bid {
            crate::spotfeeds::publish(name, bid as f64 / 100.0, ask as f64 / 100.0);
        }
    }
}

fn trim(book: &mut CbBook) {
    while book.bids.len() > OUTSIDE_LEVELS {
        let k = *book.bids.keys().next().unwrap();
        book.bids.remove(&k);
    }
    while book.asks.len() > OUTSIDE_LEVELS {
        let k = *book.asks.keys().next_back().unwrap();
        book.asks.remove(&k);
    }
}

fn apply_levels(levels: &BTreeMap<i64, f64>, into: &mut BTreeMap<i64, f64>) {
    for (p, q) in levels {
        if *q > 0.0 {
            into.insert(*p, *q);
        } else {
            into.remove(p);
        }
    }
}

/// Kraken v2 `book` (depth 100): a snapshot, then updates with each level's new size (0 removes it).
fn on_kraken_book(v: &Value) {
    let kind = v["type"].as_str();
    for d in v["data"].as_array().into_iter().flatten() {
        let side = |k: &str| -> BTreeMap<i64, f64> { d[k].as_array().into_iter().flatten().filter_map(|l| Some((cents(&l["price"])?, num(&l["qty"])?))).collect() };
        let mut s = state().lock().unwrap();
        let book = s.books.entry("kraken").or_default();
        if kind == Some("snapshot") {
            *book = CbBook::default();
        }
        apply_levels(&side("bids"), &mut book.bids);
        apply_levels(&side("asks"), &mut book.asks);
        trim(book);
        book.at = now();
        publish_top("kraken", book);
    }
}

/// Bitstamp `order_book_btcusd`: the top 100 levels each side, whole, on every change.
fn on_bitstamp_book(v: &Value) {
    let d = &v["data"];
    let side = |k: &str| -> BTreeMap<i64, f64> { d[k].as_array().into_iter().flatten().filter_map(|l| Some((cents(&l[0])?, num(&l[1])?))).filter(|(_, q)| *q > 0.0).collect() };
    let book = CbBook { bids: side("bids"), asks: side("asks"), at: now() };
    if !book.bids.is_empty() && !book.asks.is_empty() {
        publish_top("bitstamp", &book);
        state().lock().unwrap().books.insert("bitstamp", book);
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
            if let Some(px) = num(&e["price"]) {
                crate::spotfeeds::publish("gemini", px, px);
            }
        }
    }
}

/// blockchain.info `utx`: one unconfirmed transaction; `out[].value` is in satoshi.
fn on_mempool(v: &Value) {
    if v["op"] != "utx" {
        return;
    }
    let btc: f64 = v["x"]["out"].as_array().into_iter().flatten().filter_map(|o| o["value"].as_f64()).sum::<f64>() / 1e8;
    if btc <= 0.0 {
        return;
    }
    let ts = now();
    let mut s = state().lock().unwrap();
    if s.mempool.back().map_or(true, |m| m.ts != ts) {
        s.mempool.push_back(MempoolSecond { ts, ..Default::default() });
    }
    let m = s.mempool.back_mut().unwrap();
    m.n += 1;
    m.btc += btc;
    m.max_btc = m.max_btc.max(btc);
    if btc >= BIG_TX_BTC {
        m.big_n += 1;
        m.big_btc += btc;
    }
    while s.mempool.front().map_or(false, |m| ts - m.ts > 120) {
        s.mempool.pop_front();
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

/// Starts the five feeds; each reconnects on its own.
pub fn spawn() {
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).build().unwrap_or_default();
    tokio::spawn(poll_dvol(client.clone()));
    tokio::spawn(poll_news(client));
    tokio::spawn(feed(
        "coinbase book",
        "wss://ws-feed.exchange.coinbase.com",
        vec![json!({ "type": "subscribe", "channels": [{ "name": "level2_batch", "product_ids": ["BTC-USD"] }, { "name": "matches", "product_ids": ["BTC-USD", "ETH-USD"] }] })],
        on_coinbase,
    ));
    tokio::spawn(feed(
        "kraken",
        "wss://ws.kraken.com/v2",
        vec![
            json!({ "method": "subscribe", "params": { "channel": "trade", "symbol": ["BTC/USD"] } }),
            json!({ "method": "subscribe", "params": { "channel": "book", "symbol": ["BTC/USD"], "depth": 100 } }),
        ],
        on_kraken,
    ));
    tokio::spawn(feed(
        "bitstamp",
        "wss://ws.bitstamp.net",
        vec![
            json!({ "event": "bts:subscribe", "data": { "channel": "live_trades_btcusd" } }),
            json!({ "event": "bts:subscribe", "data": { "channel": "order_book_btcusd" } }),
        ],
        on_bitstamp,
    ));
    tokio::spawn(feed(
        "gemini",
        "wss://api.gemini.com/v1/marketdata/BTCUSD?trades=true&bids=false&offers=false&heartbeat=true",
        vec![],
        on_gemini,
    ));
    tokio::spawn(feed("bitcoin mempool", "wss://ws.blockchain.info/inv", vec![json!({ "op": "unconfirmed_sub" })], on_mempool));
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
    let now_ms = chrono::Utc::now().timestamp_millis();
    let snaps = crate::spotfeeds::board().snapshots(now_ms);
    for e in &snaps {
        out.insert(format!("{}_mid", e.name), json!(e.mid));
        out.insert(format!("{}_rx_age_ms", e.name), json!(e.age_ms));
    }
    if let Some(p) = crate::spotfeeds::board().proxy(now_ms, &crate::fairvalue::DEFAULT_PROXY_LIMITS) {
        out.insert("proxy_px".into(), json!(p.median));
        out.insert("proxy_wpx".into(), json!(p.weighted));
        out.insert("proxy_n".into(), json!(p.used.len()));
    }
    out.insert("breaker_tripped".into(), json!(crate::breaker::tripped_reason()));
    if let Some((_, spread, d)) = cb_depth(&s.book) {
        out.insert("cb_spread".into(), json!(spread));
        for (i, bps) in DEPTH_BPS.iter().enumerate() {
            let (b, a) = d[i];
            out.insert(format!("cb_bid{}", bps), json!(b));
            out.insert(format!("cb_ask{}", bps), json!(a));
            if b + a > 0.0 {
                out.insert(format!("cb_imb{}", bps), json!((b - a) / (b + a)));
            }
        }
    }
    for secs in [10, 60, 300] {
        out.insert(format!("cb_ofi{}", secs), json!(s.ofi.iter().filter(|(ts, _)| t - ts < secs).map(|(_, x)| x).sum::<f64>()));
    }
    for (name, b) in &s.books {
        if let Some((_, _, d)) = cb_depth(b) {
            let (bid, ask) = d[1];
            if bid + ask > 0.0 {
                out.insert(format!("{}_imb25", name), json!((bid - ask) / (bid + ask)));
            }
        }
    }
    if let Some((d, at)) = s.dvol.filter(|(_, at)| t - at < 600) {
        let _ = at;
        out.insert("dvol".into(), json!(d));
    }
    if let Some((nt, _)) = s.news.iter().find(|(nt, _)| *nt >= t - 3600) {
        out.insert("news_next_secs".into(), json!(nt - t));
    }
    out.insert("hl_lead_base".into(), json!(lead_base(&s.lead_hist, t)));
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
    "kalshi_net", "kalshi_vol", "cbm_px", "cbm_net", "cbm_vol", "cb_trades", "cb_hi", "cb_lo", "cb_max_trade",
    "cb_spread", "cb_bid10", "cb_ask10", "cb_bid25", "cb_ask25", "cb_bid50", "cb_ask50", "cb_ofi", "kraken_bid10",
    "kraken_ask10", "kraken_bid25", "kraken_ask25", "kraken_bid50", "kraken_ask50", "bitstamp_bid10", "bitstamp_ask10",
    "bitstamp_bid25", "bitstamp_ask25", "bitstamp_bid50", "bitstamp_ask50", "k_yes_top", "k_no_top", "k_yes_depth5",
    "k_no_depth5", "eth_px", "eth_net", "eth_vol", "dvol", "news_next_secs", "mp_n", "mp_btc", "mp_big_n", "mp_big_btc", "mp_max_btc",
];

/// Adds each venue's last price (under 60 s old) and taker flow during second `s`, and the perpetual's state.
pub fn second_fields(s: i64, out: &mut serde_json::Map<String, Value>) {
    let mut st = state().lock().unwrap();
    let px = |n: &str| st.venues.get(n).filter(|v| s - v.last_ts < 60).and_then(|v| v.last_px).filter(|p| *p > 0.0);
    if let Some((hl, cb)) = px("hl").zip(px("cbm")) {
        if st.lead_hist.back().map_or(true, |(t, _)| s > *t) {
            st.lead_hist.push_back((s, (hl - cb) / cb * 10_000.0));
        }
        while st.lead_hist.front().map_or(false, |(t, _)| s - t > LEAD_BASE_SECS + 10) {
            st.lead_hist.pop_front();
        }
    }
    for (name, v) in &st.venues {
        let (n, a) = v.trades.iter().filter(|(t, _)| *t == s).fold((0.0, 0.0), |(n, a), (_, x)| (n + x, a + x.abs()));
        out.insert(format!("{}_net", name), json!(n));
        out.insert(format!("{}_vol", name), json!(a));
        if s - v.last_ts < 60 {
            out.insert(format!("{}_px", name), json!(v.last_px));
        }
    }
    if let Some(c) = st.cb_secs.iter().rev().find(|c| c.ts == s) {
        out.insert("cb_trades".into(), json!(c.n));
        out.insert("cb_hi".into(), json!(c.hi));
        out.insert("cb_lo".into(), json!(c.lo));
        out.insert("cb_max_trade".into(), json!(c.max));
    } else {
        out.insert("cb_trades".into(), json!(0));
    }
    if let Some((_, spread, d)) = cb_depth(&st.book) {
        out.insert("cb_spread".into(), json!(spread));
        for (i, bps) in DEPTH_BPS.iter().enumerate() {
            out.insert(format!("cb_bid{}", bps), json!(d[i].0));
            out.insert(format!("cb_ask{}", bps), json!(d[i].1));
        }
    }
    out.insert("cb_ofi".into(), json!(st.ofi.iter().rev().find(|(t, _)| *t == s).map_or(0.0, |(_, x)| *x)));
    for (name, b) in &st.books {
        if let Some((_, _, d)) = cb_depth(b) {
            for (i, bps) in DEPTH_BPS.iter().enumerate() {
                out.insert(format!("{}_bid{}", name, bps), json!(d[i].0));
                out.insert(format!("{}_ask{}", name, bps), json!(d[i].1));
            }
        }
    }
    let mp = st.mempool.iter().rev().find(|m| m.ts == s).copied().unwrap_or_default();
    if st.mempool.back().map_or(false, |m| s - m.ts < 60) {
        out.insert("mp_n".into(), json!(mp.n));
        out.insert("mp_btc".into(), json!(mp.btc));
        out.insert("mp_big_n".into(), json!(mp.big_n));
        out.insert("mp_big_btc".into(), json!(mp.big_btc));
        out.insert("mp_max_btc".into(), json!(mp.max_btc));
    }
    if let Some((d, _)) = st.dvol.filter(|(_, at)| s - at < 600) {
        out.insert("dvol".into(), json!(d));
    }
    if let Some((nt, _)) = st.news.iter().find(|(nt, _)| *nt >= s - 3600) {
        out.insert("news_next_secs".into(), json!(nt - s));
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
    fn the_lead_baseline_is_the_recent_average_without_the_last_minute() {
        let h: VecDeque<(i64, f64)> = (0..1000).map(|t| (t, if t > 940 { 30.0 } else { 10.0 })).collect();
        assert!((lead_base(&h, 1000).unwrap() - 10.0).abs() < 1e-9, "a jump in the last minute is not in its own baseline");
        assert!(lead_base(&h, 299).map_or(false, |b| (b - 10.0).abs() < 1e-9));
        assert!(lead_base(&(0..200).map(|t| (t, 10.0)).collect(), 260).is_none(), "too few seconds after a restart");
        assert!(lead_base(&VecDeque::new(), 0).is_none());
    }

    #[test]
    fn unconfirmed_transactions_are_counted_per_second_and_large_ones_split_out() {
        let t = now();
        on_mempool(&json!({"op": "utx", "x": {"out": [{"value": 5_000_000_000u64}, {"value": 100_000_000u64}]}}));
        on_mempool(&json!({"op": "utx", "x": {"out": [{"value": 30_000_000_000u64}]}}));
        on_mempool(&json!({"op": "pong"}));
        on_mempool(&json!({"op": "utx", "x": {"out": []}}));
        let st = state().lock().unwrap();
        let (n, btc, big_n, big_btc, max) = st.mempool.iter().filter(|m| m.ts >= t).fold((0, 0.0, 0, 0.0, 0.0_f64), |a, m| (a.0 + m.n, a.1 + m.btc, a.2 + m.big_n, a.3 + m.big_btc, a.4.max(m.max_btc)));
        assert_eq!(n, 2);
        assert!((btc - 351.0).abs() < 1e-6);
        assert_eq!((big_n, big_btc, max), (1, 300.0, 300.0));
    }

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
        on_coinbase(&json!({"type": "snapshot", "product_id": "BTC-USD", "bids": [["50000.00", "1.0"], ["49990.00", "2.0"], ["49900.00", "5.0"]], "asks": [["50000.02", "0.5"], ["50020.00", "3.0"]]}));
        on_coinbase(&json!({"type": "l2update", "product_id": "BTC-USD", "changes": [["buy", "49990.00", "0"], ["sell", "50001.00", "0.25"]]}));
        on_coinbase(&json!({"type": "match", "product_id": "BTC-USD", "size": "0.1", "price": "50000.02", "side": "sell"}));
        on_coinbase(&json!({"type": "match", "product_id": "BTC-USD", "size": "0.3", "price": "50000.00", "side": "buy"}));
        let (mid, spread, d) = cb_depth(&state().lock().unwrap().book).unwrap();
        assert!((mid - 50000.01).abs() < 1e-6 && (spread - 0.02).abs() < 1e-9);
        assert_eq!(d[0], (1.0, 3.75));
        assert_eq!(d[1], (6.0, 3.75));
        assert_eq!(d[2], (6.0, 3.75));
        let mut m = serde_json::Map::new();
        second_fields(now(), &mut m);
        assert!(!m.contains_key("kalshi_net"));
        assert!((m["cbm_net"].as_f64().unwrap() + 0.2).abs() < 1e-9);
        assert_eq!(m["cb_trades"], json!(2));
        assert_eq!(m["cb_hi"], json!(50000.02));
        assert_eq!(m["cb_max_trade"], json!(0.3));
        assert_eq!(m["cb_bid10"], json!(1.0));
    }

    #[test]
    fn dvol_and_news_calendar() {
        let v = json!({"result": {"data": [[1, 50.0, 51.0, 49.0, 50.5], [2, 50.5, 52.0, 50.0, 51.2]], "continuation": null}});
        assert!((dvol_from(&v).unwrap() - 0.512).abs() < 1e-9);
        let v = json!([
            {"title": "CPI m/m", "country": "USD", "date": "2026-12-10T08:30:00-05:00", "impact": "High"},
            {"title": "German ZEW", "country": "EUR", "date": "2026-12-09T05:00:00-05:00", "impact": "High"},
            {"title": "Crude Oil Inventories", "country": "USD", "date": "2026-12-10T10:30:00-05:00", "impact": "Medium"},
            {"title": "FOMC Statement", "country": "USD", "date": "2026-12-09T14:00:00-05:00", "impact": "High"}
        ]);
        let n = news_from(&v);
        assert_eq!(n.len(), 2);
        assert_eq!(n[0].1, "FOMC Statement");
        assert_eq!(n[1].0, chrono::DateTime::parse_from_rfc3339("2026-12-10T13:30:00Z").unwrap().timestamp());
        state().lock().unwrap().news = n.clone();
        assert_eq!(high_news_between(n[1].0 - 60, n[1].0 + 60).map(|x| x.1), Some("CPI m/m".to_string()));
        assert!(high_news_between(n[1].0 + 1, n[1].0 + 600).is_none());
    }

    #[test]
    fn order_flow_imbalance_and_outside_books() {
        assert_eq!(ofi_step((100, 1.0, 101, 2.0), (100, 1.5, 101, 2.0)), 0.5);
        assert_eq!(ofi_step((100, 1.0, 101, 2.0), (99, 3.0, 101, 2.0)), -1.0);
        assert_eq!(ofi_step((100, 1.0, 101, 2.0), (100, 1.0, 102, 4.0)), 2.0);
        assert_eq!(ofi_step((100, 1.0, 101, 2.0), (100, 1.0, 100, 0.5)), -0.5);
        on_kraken(&json!({"channel": "book", "type": "snapshot", "data": [{"symbol": "BTC/USD", "bids": [{"price": 50000.0, "qty": 1.0}], "asks": [{"price": 50001.0, "qty": 2.0}]}]}));
        on_kraken(&json!({"channel": "book", "type": "update", "data": [{"symbol": "BTC/USD", "bids": [{"price": 49999.0, "qty": 0.5}], "asks": [{"price": 50001.0, "qty": 0.0}, {"price": 50002.0, "qty": 1.0}]}]}));
        on_bitstamp(&json!({"event": "data", "channel": "order_book_btcusd", "data": {"bids": [["50000", "2"]], "asks": [["50001", "1"]]}}));
        on_coinbase(&json!({"type": "match", "product_id": "ETH-USD", "size": "3", "price": "2000", "side": "buy"}));
        let s = state().lock().unwrap();
        let (_, _, d) = cb_depth(&s.books["kraken"]).unwrap();
        assert_eq!(d[0], (1.5, 1.0));
        let (_, _, d) = cb_depth(&s.books["bitstamp"]).unwrap();
        assert_eq!(d[0], (2.0, 1.0));
        assert_eq!(s.venues["eth"].last_px, Some(2000.0));
        assert!(s.venues.get("cbm").map_or(true, |v| v.last_px != Some(2000.0)));
    }
}
