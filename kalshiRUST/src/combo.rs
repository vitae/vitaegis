//! Paper combo (parlay) bets on Kalshi's 15-minute crypto and metals markets, never an order.
//! Dec 14, the owner: a $5 combo every window for BTC+ETH, for all 10, and for as many legs as possible, measuring
//! BTC, ETH, SOL, XRP, DOGE, BNB, HYPE, ZEC, NEAR, gold, silver, copper and platinum; then "run them on paper first
//! before going live with it". Every POLL_SECS the open window of every 15-minute series is read and written to
//! `kalshirust_markets_2s`. DECIDE_SECS before the close each leg's favourite is taken and the combos are built. Each
//! combo is priced by a real request for quote: the bot creates the combo market, asks Kalshi's makers for quotes,
//! keeps the best YES price and deletes the request without accepting. When no maker quotes (or the legs can't form a
//! combo), the paper price is the legs' asks multiplied. Results land in `kalshirust_combos` once every leg settles.

use crate::supa::Supa;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::time::Duration;

/// The legs in the owner's order. "top10" takes the first ten that are open.
pub const SERIES: &[(&str, &str)] = &[
    ("BTC", "KXBTC15M"),
    ("ETH", "KXETH15M"),
    ("SOL", "KXSOL15M"),
    ("XRP", "KXXRP15M"),
    ("DOGE", "KXDOGE15M"),
    ("BNB", "KXBNB15M"),
    ("HYPE", "KXHYPE15M"),
    ("ZEC", "KXZEC15M"),
    ("NEAR", "KXNEAR15M"),
    ("GOLD", "KXGOLD15M"),
    ("SILVER", "KXSILVER15M"),
    ("COPPER", "KXCOPPER15M"),
    ("PLATINUM", "KXPLATINUM15M"),
];
pub const COMBOS_TABLE: &str = "kalshirust_combos";
pub const MARKETS_TABLE: &str = "kalshirust_markets_2s";
const JOURNAL: &str = "combos.jsonl";
const POLL_SECS: u64 = 2;
const FLUSH_SECS: i64 = 30;
const REDISCOVER_SECS: i64 = 10;
const SERIES_REFRESH_SECS: i64 = 6 * 3_600;
const SETTLE_CHECK_SECS: i64 = 20;
const SETTLE_GIVE_UP_SECS: i64 = 3_600;
const RETENTION_DAYS: i64 = 60;
/// A leg counts toward the "max" combo when its favourite trades at this mid or higher (COMBO_MAX_P).
pub const MAX_P: f64 = 0.90;
const TOP_N: usize = 10;

#[derive(Clone, Debug, PartialEq)]
pub struct Leg {
    pub name: String,
    pub ticker: String,
    pub event: String,
    pub strike: f64,
    pub close_ts: i64,
    pub yes_bid: f64,
    pub yes_ask: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Pick {
    pub name: String,
    pub ticker: String,
    pub event: String,
    pub side: &'static str,
    /// The favourite's mid, read as its chance of winning.
    pub p: f64,
    pub ask: f64,
    pub strike: f64,
}

fn dollars(m: &Value, key: &str) -> Option<f64> {
    m[key].as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| m[key].as_f64())
}

fn close_ts(m: &Value) -> Option<i64> {
    m["close_time"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|d| d.timestamp())
}

/// A leg from Kalshi's market object, or None without a ticker, event, close time or price to beat. The price to beat
/// keeps out 15-minute series that are not UP/DOWN, such as KXCRYPTOLEAD15M (which coin leads).
pub fn leg_from_market(name: &str, m: &Value) -> Option<Leg> {
    Some(Leg {
        name: name.to_string(),
        ticker: m["ticker"].as_str().filter(|t| !t.is_empty())?.to_string(),
        event: m["event_ticker"].as_str().filter(|t| !t.is_empty())?.to_string(),
        strike: m["floor_strike"].as_f64().filter(|k| *k > 0.0)?,
        close_ts: close_ts(m)?,
        yes_bid: dollars(m, "yes_bid_dollars").unwrap_or(0.0),
        yes_ask: dollars(m, "yes_ask_dollars").unwrap_or(0.0),
    })
}

/// The window a series is trading now: the open market that closes first.
pub fn current_market(markets: &[Value], now: i64) -> Option<&Value> {
    markets.iter().filter(|m| close_ts(m).map(|c| c > now).unwrap_or(false)).min_by_key(|m| close_ts(m).unwrap_or(i64::MAX))
}

/// The side the book favours, at its ask. None on an empty or crossed book.
pub fn favourite(leg: &Leg) -> Option<Pick> {
    if leg.yes_bid <= 0.0 || leg.yes_ask <= 0.0 || leg.yes_ask > 1.0 || leg.yes_bid > leg.yes_ask {
        return None;
    }
    let mid = (leg.yes_bid + leg.yes_ask) / 2.0;
    let yes = mid >= 0.5;
    Some(Pick {
        name: leg.name.clone(),
        ticker: leg.ticker.clone(),
        event: leg.event.clone(),
        side: if yes { "yes" } else { "no" },
        p: if yes { mid } else { 1.0 - mid },
        ask: if yes { leg.yes_ask } else { 1.0 - leg.yes_bid },
        strike: leg.strike,
    })
}

/// The combos of one window, picks in the owner's order: BTC+ETH, the first ten, every open leg, and "max", the legs
/// whose favourite is `max_p` or better (the most legs the book is sure of). Each needs two legs or more.
pub fn build_combos(picks: &[Pick], max_p: f64) -> Vec<(&'static str, Vec<Pick>)> {
    let mut out = Vec::new();
    let by = |n: &str| picks.iter().find(|p| p.name == n).cloned();
    if let (Some(b), Some(e)) = (by("BTC"), by("ETH")) {
        out.push(("btc_eth", vec![b, e]));
    }
    if picks.len() >= 2 {
        out.push(("top10", picks.iter().take(TOP_N).cloned().collect()));
        out.push(("all", picks.to_vec()));
    }
    let max: Vec<Pick> = picks.iter().filter(|p| p.p >= max_p).cloned().collect();
    if max.len() >= 2 {
        out.push(("max", max));
    }
    out
}

/// One key per set of legs and sides, so a combo asked about twice in a window is quoted once.
pub fn combo_key(picks: &[Pick]) -> String {
    let mut k: Vec<String> = picks.iter().map(|p| format!("{}:{}", p.ticker, p.side)).collect();
    k.sort();
    k.join(",")
}

pub fn product(picks: &[Pick], f: impl Fn(&Pick) -> f64) -> f64 {
    picks.iter().map(f).product()
}

/// What a collection allows: per event, whether only YES may be picked; plus the size limits.
#[derive(Clone, Debug, Default)]
pub struct Collection {
    pub ticker: String,
    pub title: String,
    pub events: HashMap<String, bool>,
    pub size_min: usize,
    pub size_max: usize,
}

pub fn collection_from(v: &Value) -> Option<Collection> {
    let ticker = v["collection_ticker"].as_str()?.to_string();
    let mut events = HashMap::new();
    if let Some(a) = v["associated_events"].as_array() {
        for e in a {
            if let Some(t) = e["ticker"].as_str() {
                events.insert(t.to_string(), e["is_yes_only"].as_bool().unwrap_or(false));
            }
        }
    }
    if events.is_empty() {
        for t in v["associated_event_tickers"].as_array().into_iter().flatten().filter_map(|t| t.as_str()) {
            events.insert(t.to_string(), false);
        }
    }
    let size = |k: &str, d: usize| v[k].as_u64().map(|n| n as usize).unwrap_or(d);
    let title = v["title"].as_str().unwrap_or("").to_string();
    Some(Collection { ticker, title, events, size_min: size("size_min", 2), size_max: size("size_max", usize::MAX) })
}

/// The picks a collection can take, in order, and a note on any it dropped.
pub fn fit_to(c: &Collection, picks: &[Pick]) -> (Vec<Pick>, Vec<String>) {
    let mut kept = Vec::new();
    let mut dropped = Vec::new();
    for p in picks {
        match c.events.get(&p.event) {
            None => dropped.push(format!("{} not in {}", p.name, c.ticker)),
            Some(true) if p.side == "no" => dropped.push(format!("{} needs NO, {} takes YES only", p.name, c.ticker)),
            Some(_) if kept.len() >= c.size_max => dropped.push(format!("{} over the {}-leg limit", p.name, c.size_max)),
            Some(_) => kept.push(p.clone()),
        }
    }
    (kept, dropped)
}

/// A collection whose combos pay even with a leg missed (KXMVECROSSCATEGORY-1MISS-R) settles by other rules than
/// "every leg lands", so the paper record never uses one.
pub fn pays_with_misses(c: &Collection) -> bool {
    c.ticker.to_ascii_uppercase().contains("MISS")
}

/// The every-leg-must-land collection that can take the most of these picks.
pub fn best_collection<'a>(cs: &'a [Collection], picks: &[Pick]) -> Option<&'a Collection> {
    cs.iter()
        .filter(|c| !pays_with_misses(c))
        .map(|c| (fit_to(c, picks).0.len(), c))
        .filter(|(n, c)| *n >= 2 && *n >= c.size_min)
        .max_by_key(|(n, _)| *n)
        .map(|(_, c)| c)
}

/// The cheapest YES price among open quotes: a maker's NO bid of b sells YES at 1 - b. Also the number of quotes.
pub fn best_yes_ask(quotes: &[Value]) -> (Option<f64>, usize) {
    let open: Vec<&Value> = quotes.iter().filter(|q| q["status"].as_str().map(|s| s == "open").unwrap_or(true)).collect();
    let best = open.iter().filter_map(|q| dollars(q, "no_bid_dollars")).filter(|b| *b > 0.0 && *b < 1.0).map(|b| 1.0 - b).fold(None, |m: Option<f64>, x| Some(m.map_or(x, |m| m.min(x))));
    (best, open.len())
}

/// Contracts a stake buys at `price` (to 0.01) and Kalshi's taker fee on them, rounded up to the cent.
pub fn paper_fill(stake: f64, price: f64) -> (f64, f64) {
    let contracts = (stake / price * 100.0).floor() / 100.0;
    let fee = (0.07 * price * (1.0 - price) * contracts * 100.0).ceil() / 100.0;
    (contracts, fee)
}

/// Won and profit once every leg has a result; None while any leg is owed one.
pub fn settle(picks: &[(String, String)], results: &HashMap<String, (String, Option<f64>)>, contracts: f64, price: f64, fee: f64) -> Option<(bool, f64)> {
    let mut won = true;
    for (ticker, side) in picks {
        won &= &results.get(ticker)?.0 == side;
    }
    let cost = contracts * price + fee;
    Some((won, if won { contracts - cost } else { -cost }))
}

pub struct Config {
    pub max_p: f64,
    pub decide_secs: i64,
    pub stake: f64,
    pub quote_wait_ms: u64,
}

impl Config {
    /// Off with COMBO_PAPER=false. COMBO_DECIDE_SECS (120), COMBO_STAKE_DOLLARS (5), COMBO_QUOTE_WAIT_MS (8000), COMBO_MAX_P (0.90).
    pub fn from_env() -> Option<Self> {
        let on = std::env::var("COMBO_PAPER").map(|v| !v.eq_ignore_ascii_case("false")).unwrap_or(true);
        let num = |k: &str, d: f64| std::env::var(k).ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(d);
        on.then(|| Config { max_p: num("COMBO_MAX_P", MAX_P), decide_secs: num("COMBO_DECIDE_SECS", 120.0) as i64, stake: num("COMBO_STAKE_DOLLARS", 5.0), quote_wait_ms: num("COMBO_QUOTE_WAIT_MS", 8000.0) as u64 })
    }
}

struct Api {
    client: reqwest::Client,
    rest_base: &'static str,
    key_id: String,
    pem: String,
}

impl Api {
    async fn public(&self, path: &str) -> Result<Value, String> {
        let r = self.client.get(format!("{}{}", self.rest_base, path)).send().await.map_err(|e| e.to_string())?;
        let status = r.status();
        let v: Value = r.json().await.unwrap_or(Value::Null);
        if status.is_success() { Ok(v) } else { Err(format!("{} {}", status, v)) }
    }

    async fn signed(&self, method: reqwest::Method, path: &str, body: Option<&Value>) -> Result<Value, String> {
        let ts = chrono::Utc::now().timestamp_millis().to_string();
        let bare = path.split('?').next().unwrap_or(path);
        let sig = crate::signer::sign(&self.pem, &format!("{}{}/trade-api/v2{}", ts, method.as_str(), bare))?;
        let mut req = self
            .client
            .request(method, format!("{}{}", self.rest_base, path))
            .header("KALSHI-ACCESS-KEY", &self.key_id)
            .header("KALSHI-ACCESS-SIGNATURE", &sig)
            .header("KALSHI-ACCESS-TIMESTAMP", &ts);
        if let Some(b) = body {
            req = req.json(b);
        }
        let r = req.send().await.map_err(|e| e.to_string())?;
        let status = r.status();
        let v: Value = r.json().await.unwrap_or(Value::Null);
        if status.is_success() { Ok(v) } else { Err(format!("{} {}", status, v)) }
    }
}

struct Quote {
    collection: Option<String>,
    combo_ticker: Option<String>,
    picks: Vec<Pick>,
    yes_ask: Option<f64>,
    quotes: usize,
    note: String,
}

/// Prices one combo by a request for quote that is never accepted. Every failure is a note, not an error.
async fn quote(api: &Api, cs: &[Collection], picks: &[Pick], cfg: &Config) -> Quote {
    let mut out = Quote { collection: None, combo_ticker: None, picks: picks.to_vec(), yes_ask: None, quotes: 0, note: String::new() };
    let Some(c) = best_collection(cs, picks) else {
        out.note = if cs.is_empty() { "no combo collection holds these markets".into() } else { "no collection takes 2+ of these legs".into() };
        return out;
    };
    let (kept, dropped) = fit_to(c, picks);
    out.collection = Some(c.ticker.clone());
    out.picks = kept;
    let mut notes = dropped;
    let selected: Vec<Value> = out.picks.iter().map(|p| json!({ "market_ticker": p.ticker, "event_ticker": p.event, "side": p.side })).collect();
    let made = api.signed(reqwest::Method::POST, &format!("/multivariate_event_collections/{}", c.ticker), Some(&json!({ "selected_markets": selected }))).await;
    let ticker = match made.as_ref().ok().and_then(|v| v["market_ticker"].as_str()) {
        Some(t) => t.to_string(),
        None => {
            notes.push(format!("combo market not created: {}", made.err().unwrap_or_default().chars().take(160).collect::<String>()));
            out.note = notes.join("; ");
            return out;
        }
    };
    out.combo_ticker = Some(ticker.clone());
    let body = json!({ "market_ticker": ticker, "rest_remainder": false, "target_cost_dollars": format!("{:.2}", cfg.stake) });
    let rfq = match api.signed(reqwest::Method::POST, "/communications/rfqs", Some(&body)).await {
        Ok(v) => v["id"].as_str().map(|s| s.to_string()),
        Err(e) => {
            notes.push(format!("quote request refused: {}", e.chars().take(160).collect::<String>()));
            None
        }
    };
    if let Some(id) = rfq {
        let until = std::time::Instant::now() + Duration::from_millis(cfg.quote_wait_ms);
        while std::time::Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(400)).await;
            if let Ok(v) = api.signed(reqwest::Method::GET, &format!("/communications/quotes?rfq_id={}&limit=100", id), None).await {
                let qs = v["quotes"].as_array().cloned().unwrap_or_default();
                let (best, n) = best_yes_ask(&qs);
                out.quotes = out.quotes.max(n);
                if best.is_some() {
                    out.yes_ask = match (out.yes_ask, best) {
                        (Some(a), Some(b)) => Some(a.min(b)),
                        (a, b) => a.or(b),
                    };
                }
            }
        }
        if let Err(e) = api.signed(reqwest::Method::DELETE, &format!("/communications/rfqs/{}", id), None).await {
            notes.push(format!("request not deleted: {}", e.chars().take(80).collect::<String>()));
        }
        if out.yes_ask.is_none() {
            notes.push("no maker quoted".into());
        }
    }
    out.note = notes.join("; ");
    out
}

async fn collections(api: &Api, events: &[String]) -> Vec<Collection> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for e in events {
        if let Ok(v) = api.public(&format!("/multivariate_event_collections?status=open&associated_event_ticker={}&limit=50", e)).await {
            for c in v["multivariate_contracts"].as_array().into_iter().flatten().filter_map(collection_from) {
                if seen.insert(c.ticker.clone()) {
                    out.push(c);
                }
            }
        }
    }
    out
}

/// Series to watch: the owner's list plus any other 15-minute series Kalshi lists under crypto or commodities.
async fn series_list(api: &Api) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = SERIES.iter().map(|(n, s)| (n.to_string(), s.to_string())).collect();
    for cat in ["Crypto", "Commodities"] {
        if let Ok(v) = api.public(&format!("/series?category={}", cat)).await {
            for t in v["series"].as_array().into_iter().flatten().filter_map(|s| s["ticker"].as_str()) {
                if t.ends_with("15M") && !out.iter().any(|(_, s)| s == t) {
                    out.push((t.trim_start_matches("KX").trim_end_matches("15M").to_string(), t.to_string()));
                }
            }
        }
    }
    out
}

struct Pending {
    id: String,
    legs: Vec<(String, String)>,
    close_ts: i64,
    contracts: f64,
    price: f64,
    fee: f64,
}

fn append(row: &Value) {
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(JOURNAL) {
        let _ = writeln!(f, "{}", row);
    }
}

fn iso(ts: i64) -> String {
    chrono::DateTime::from_timestamp(ts, 0).map(|d| d.to_rfc3339()).unwrap_or_default()
}

/// Unsettled combos from before a restart, so their results are still written.
async fn owed_from(supa: &Supa) -> Vec<Pending> {
    let rows = supa.get_json(&format!("{}?won=is.null&select=id,legs,close_ts,contracts,price,fee&order=close_ts.desc&limit=200", COMBOS_TABLE)).await.unwrap_or(Value::Null);
    rows.as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let legs = r["legs"].as_array()?.iter().filter_map(|l| Some((l["ticker"].as_str()?.to_string(), l["side"].as_str()?.to_string()))).collect();
            let close = chrono::DateTime::parse_from_rfc3339(r["close_ts"].as_str()?).ok()?.timestamp();
            Some(Pending { id: r["id"].as_str()?.to_string(), legs, close_ts: close, contracts: r["contracts"].as_f64()?, price: r["price"].as_f64()?, fee: r["fee"].as_f64().unwrap_or(0.0) })
        })
        .collect()
}

/// Runs for the life of the bot. Prints when the record starts and once per window, not on every read.
pub async fn run(client: reqwest::Client, rest_base: &'static str, key_id: String, pem: String, supa: Option<Supa>, cfg: Config) {
    let api = Api { client, rest_base, key_id, pem };
    println!("[COMBO] Paper combos on: ${:.2} each, decided {}s before the close, priced by quotes that are never accepted", cfg.stake, cfg.decide_secs);
    let mut series = series_list(&api).await;
    let mut series_at = chrono::Utc::now().timestamp();
    let mut legs: HashMap<String, Leg> = HashMap::new();
    let mut looked: HashMap<String, i64> = HashMap::new();
    let mut decided: HashSet<i64> = HashSet::new();
    let mut owed: Vec<Pending> = match &supa {
        Some(s) => owed_from(s).await,
        None => Vec::new(),
    };
    let mut results: HashMap<String, (String, Option<f64>)> = HashMap::new();
    let mut rows: Vec<Value> = Vec::new();
    let (mut flushed, mut settled_at, mut pruned) = (0i64, 0i64, 0i64);
    loop {
        tokio::time::sleep(Duration::from_secs(POLL_SECS)).await;
        let now = chrono::Utc::now().timestamp();
        if now - series_at >= SERIES_REFRESH_SECS {
            series = series_list(&api).await;
            series_at = now;
        }
        for (name, s) in &series {
            let stale = legs.get(name).map(|l| l.close_ts <= now).unwrap_or(true);
            if stale && now - looked.get(name).copied().unwrap_or(0) >= REDISCOVER_SECS {
                looked.insert(name.clone(), now);
                legs.remove(name);
                if let Ok(v) = api.public(&format!("/markets?series_ticker={}&status=open&limit=10", s)).await {
                    let ms = v["markets"].as_array().cloned().unwrap_or_default();
                    if let Some(l) = current_market(&ms, now).and_then(|m| leg_from_market(name, m)) {
                        legs.insert(name.clone(), l);
                    }
                }
            }
        }
        if !legs.is_empty() {
            let tickers: Vec<&str> = legs.values().map(|l| l.ticker.as_str()).collect();
            if let Ok(v) = api.public(&format!("/markets?tickers={}&limit=100", tickers.join(","))).await {
                for m in v["markets"].as_array().into_iter().flatten() {
                    let Some(t) = m["ticker"].as_str() else { continue };
                    if let Some(l) = legs.values_mut().find(|l| l.ticker == t) {
                        if let Some(fresh) = leg_from_market(&l.name.clone(), m) {
                            *l = fresh;
                        }
                    }
                }
            }
            let data: serde_json::Map<String, Value> = legs.values().map(|l| (l.name.clone(), json!({ "t": l.ticker, "k": l.strike, "b": l.yes_bid, "a": l.yes_ask, "s": l.close_ts - now }))).collect();
            rows.push(json!({ "ts": iso(now), "data": data }));
        }
        if let Some(s) = &supa {
            if now - flushed >= FLUSH_SECS && !rows.is_empty() {
                flushed = now;
                if let Err(e) = s.insert_into(MARKETS_TABLE, &rows, true).await {
                    eprintln!("[COMBO] market rows not saved: {}", e);
                }
                rows.clear();
            }
            if now - pruned >= 3_600 {
                pruned = now;
                let _ = s.delete_before(MARKETS_TABLE, &iso(now - RETENTION_DAYS * 86_400)).await;
            }
        } else {
            rows.clear();
        }

        let close = legs.get("BTC").map(|l| l.close_ts).or_else(|| legs.values().map(|l| l.close_ts).min());
        if let Some(close) = close {
            let left = close - now;
            if left <= cfg.decide_secs && left > 15 && decided.insert(close) {
                let picks: Vec<Pick> = series.iter().filter_map(|(n, _)| legs.get(n)).filter(|l| l.close_ts == close).filter_map(favourite).collect();
                let events: Vec<String> = picks.iter().map(|p| p.event.clone()).collect();
                let cs = collections(&api, &events).await;
                let seen: Vec<String> = cs.iter().map(|c| format!("{} \"{}\" {}-{} legs, holds {} of ours{}", c.ticker, c.title, c.size_min, c.size_max, picks.iter().filter(|p| c.events.contains_key(&p.event)).count(), if pays_with_misses(c) { ", pays with a miss: skipped" } else { "" })).collect();
                println!("[COMBO] {} legs picked; collections: {}", picks.len(), if seen.is_empty() { "none".to_string() } else { seen.join(" | ") });
                append(&json!({ "t": now, "close_ts": close, "collections": seen }));
                let mut priced: HashMap<String, Quote> = HashMap::new();
                for (rule, combo) in build_combos(&picks, cfg.max_p) {
                    let key = combo_key(&combo);
                    if !priced.contains_key(&key) {
                        let q = quote(&api, &cs, &combo, &cfg).await;
                        priced.insert(key.clone(), q);
                    }
                    let q = &priced[&key];
                    let (price, by) = match q.yes_ask {
                        Some(a) => (a, "quote"),
                        None => (product(&q.picks, |p| p.ask), "legs"),
                    };
                    if price <= 0.0 || price >= 1.0 {
                        continue;
                    }
                    let (contracts, fee) = paper_fill(cfg.stake, price);
                    let id = crate::topup::uuid_v4();
                    let leg_rows: Vec<Value> = q.picks.iter().map(|p| json!({ "name": p.name, "ticker": p.ticker, "side": p.side, "p": p.p, "ask": p.ask, "strike": p.strike })).collect();
                    let row = json!({
                        "id": id, "ts": iso(now), "close_ts": iso(close), "rule": rule, "secs_left": left,
                        "legs": leg_rows, "n_legs": q.picks.len(), "wanted_legs": combo.len(),
                        "collection": q.collection, "combo_ticker": q.combo_ticker, "quotes": q.quotes,
                        "quoted_ask": q.yes_ask, "legs_ask": product(&q.picks, |p| p.ask), "legs_mid": product(&q.picks, |p| p.p),
                        "price": price, "priced_by": by, "stake": cfg.stake, "contracts": contracts, "fee": fee, "note": q.note,
                    });
                    println!("[COMBO] {} {} legs at {:.3} ({}; legs mid {:.3}; {} quotes){}", rule, q.picks.len(), price, by, product(&q.picks, |p| p.p), q.quotes, if q.note.is_empty() { String::new() } else { format!(" — {}", q.note) });
                    append(&row);
                    if let Some(s) = &supa {
                        if let Err(e) = s.insert_into(COMBOS_TABLE, &[row.clone()], false).await {
                            eprintln!("[COMBO] combo not saved: {}", e);
                        }
                    }
                    let legs_sides = q.picks.iter().map(|p| (p.ticker.clone(), p.side.to_string())).collect();
                    owed.push(Pending { id, legs: legs_sides, close_ts: close, contracts, price, fee });
                }
                decided.retain(|c| *c > now - 7_200);
            }
        }

        if now - settled_at >= SETTLE_CHECK_SECS && owed.iter().any(|p| now > p.close_ts + 30) {
            settled_at = now;
            let want: HashSet<String> = owed.iter().filter(|p| now > p.close_ts + 30).flat_map(|p| p.legs.iter().map(|(t, _)| t.clone())).filter(|t| !results.contains_key(t)).collect();
            for t in want {
                if let Ok(v) = api.public(&format!("/markets/{}", t)).await {
                    if let Some(r) = v["market"]["result"].as_str().filter(|r| *r == "yes" || *r == "no") {
                        results.insert(t, (r.to_string(), dollars(&v["market"], "expiration_value")));
                    }
                }
            }
            let mut still = Vec::new();
            for p in owed.drain(..) {
                match settle(&p.legs, &results, p.contracts, p.price, p.fee) {
                    Some((won, pnl)) => {
                        let leg_results: Vec<Value> = p.legs.iter().map(|(t, side)| {
                            let (r, settle) = results.get(t).cloned().unwrap_or_default();
                            json!({ "ticker": t, "side": side, "result": r, "settle": settle, "hit": &r == side })
                        }).collect();
                        let upd = json!({ "won": won, "pnl": (pnl * 100.0).round() / 100.0, "settled_at": iso(now), "leg_results": leg_results });
                        append(&json!({ "id": p.id, "settled": upd }));
                        if let Some(s) = &supa {
                            if s.patch_returning(&format!("{}?id=eq.{}", COMBOS_TABLE, p.id), upd).await.is_none() {
                                eprintln!("[COMBO] result for {} not saved", p.id);
                            }
                        }
                    }
                    None if now - p.close_ts < SETTLE_GIVE_UP_SECS => still.push(p),
                    None => eprintln!("[COMBO] combo {} had a leg with no result an hour after the close, dropped", p.id),
                }
            }
            owed = still;
            let live: HashSet<&String> = owed.iter().flat_map(|p| p.legs.iter().map(|(t, _)| t)).collect();
            results.retain(|t, _| live.contains(t));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leg(name: &str, bid: f64, ask: f64) -> Leg {
        Leg { name: name.into(), ticker: format!("KX{}15M-T", name), event: format!("KX{}15M-E", name), strike: 1.0, close_ts: 900, yes_bid: bid, yes_ask: ask }
    }

    #[test]
    fn the_favourite_is_the_side_the_mid_leans_to_at_its_ask() {
        let up = favourite(&leg("BTC", 0.70, 0.72)).unwrap();
        assert_eq!((up.side, up.ask), ("yes", 0.72));
        assert!((up.p - 0.71).abs() < 1e-9);
        let down = favourite(&leg("ETH", 0.20, 0.22)).unwrap();
        assert_eq!(down.side, "no");
        assert!((down.ask - 0.80).abs() < 1e-9 && (down.p - 0.79).abs() < 1e-9);
        assert!(favourite(&leg("SOL", 0.0, 0.5)).is_none(), "empty bid, no pick");
        assert!(favourite(&leg("SOL", 0.6, 0.5)).is_none(), "crossed book, no pick");
    }

    #[test]
    fn a_market_object_becomes_a_leg_and_the_earliest_open_window_is_current() {
        let a = json!({ "ticker": "KXETH15M-A", "event_ticker": "KXETH15M-EA", "floor_strike": 1472.78, "close_time": "2026-12-14T22:30:00Z", "yes_bid_dollars": "0.3300", "yes_ask_dollars": "0.3500" });
        let b = json!({ "ticker": "KXETH15M-B", "event_ticker": "KXETH15M-EB", "close_time": "2026-12-14T22:45:00Z" });
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-14T22:20:00Z").unwrap().timestamp();
        let ms = vec![b.clone(), a.clone()];
        let l = leg_from_market("ETH", current_market(&ms, now).unwrap()).unwrap();
        assert_eq!((l.ticker.as_str(), l.event.as_str(), l.yes_bid, l.yes_ask, l.strike), ("KXETH15M-A", "KXETH15M-EA", 0.33, 0.35, 1472.78));
        assert!(leg_from_market("X", &json!({ "ticker": "T" })).is_none());
        let lead = json!({ "ticker": "KXCRYPTOLEAD15M-26DEC141730-XRP", "event_ticker": "KXCRYPTOLEAD15M-26DEC141730", "floor_strike": 0, "close_time": "2026-12-14T22:30:00Z" });
        assert!(leg_from_market("CRYPTOLEAD", &lead).is_none(), "not an UP/DOWN market");
    }

    #[test]
    fn the_window_has_btc_eth_top_ten_all_and_max_combos() {
        let names = ["BTC", "ETH", "SOL", "XRP", "DOGE", "BNB", "HYPE", "ZEC", "NEAR", "GOLD", "SILVER"];
        let picks: Vec<Pick> = names.iter().enumerate().map(|(i, n)| favourite(&leg(n, if i < 3 { 0.94 } else { 0.60 }, if i < 3 { 0.96 } else { 0.62 })).unwrap()).collect();
        let c = build_combos(&picks, MAX_P);
        let names_of = |r: &str| c.iter().find(|(x, _)| *x == r).map(|(_, p)| p.iter().map(|p| p.name.clone()).collect::<Vec<_>>());
        assert_eq!(names_of("btc_eth").unwrap(), vec!["BTC", "ETH"]);
        assert_eq!(names_of("top10").unwrap().len(), 10);
        assert_eq!(names_of("top10").unwrap()[9], "GOLD");
        assert_eq!(names_of("all").unwrap().len(), 11);
        assert_eq!(names_of("max").unwrap(), vec!["BTC", "ETH", "SOL"]);
        assert!(build_combos(&picks[..1], MAX_P).is_empty(), "one leg is not a combo");
    }

    #[test]
    fn the_same_legs_and_sides_share_a_key_in_any_order() {
        let a = favourite(&leg("BTC", 0.7, 0.72)).unwrap();
        let b = favourite(&leg("ETH", 0.2, 0.22)).unwrap();
        assert_eq!(combo_key(&[a.clone(), b.clone()]), combo_key(&[b, a]));
    }

    #[test]
    fn a_collection_drops_legs_it_does_not_hold_or_cannot_take() {
        let c = collection_from(&json!({
            "collection_ticker": "KXMVECRYPTO15M", "size_min": 2, "size_max": 2,
            "associated_events": [{ "ticker": "KXBTC15M-E", "is_yes_only": false }, { "ticker": "KXETH15M-E", "is_yes_only": true }, { "ticker": "KXSOL15M-E", "is_yes_only": false }],
        }))
        .unwrap();
        let picks = vec![favourite(&leg("BTC", 0.7, 0.72)).unwrap(), favourite(&leg("ETH", 0.2, 0.22)).unwrap(), favourite(&leg("SOL", 0.6, 0.62)).unwrap(), favourite(&leg("XRP", 0.6, 0.62)).unwrap(), favourite(&leg("ZEC", 0.6, 0.62)).unwrap()];
        let (kept, dropped) = fit_to(&c, &picks);
        assert_eq!(kept.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), vec!["BTC", "SOL"]);
        assert_eq!(dropped.len(), 3);
        assert!(dropped[0].contains("YES only") && dropped[1].contains("not in") && dropped[2].contains("not in"));
        assert_eq!(best_collection(&[c.clone()], &picks).unwrap().ticker, "KXMVECRYPTO15M");
        assert!(best_collection(&[c.clone()], &picks[3..]).is_none(), "no legs it holds, no collection");
        let miss = Collection { ticker: "KXMVECROSSCATEGORY-1MISS-R".into(), ..c };
        assert!(best_collection(&[miss], &picks).is_none(), "a combo that pays with a miss is never used");
    }

    #[test]
    fn the_best_quote_is_the_highest_no_bid_turned_into_a_yes_price() {
        let qs = vec![json!({ "status": "open", "no_bid_dollars": "0.40", "yes_bid_dollars": "0.50" }), json!({ "status": "open", "no_bid_dollars": "0.45" }), json!({ "status": "cancelled", "no_bid_dollars": "0.90" }), json!({ "status": "open", "no_bid_dollars": "0" })];
        let (best, n) = best_yes_ask(&qs);
        assert!((best.unwrap() - 0.55).abs() < 1e-9);
        assert_eq!(n, 3);
        assert_eq!(best_yes_ask(&[]), (None, 0));
    }

    #[test]
    fn five_dollars_buys_whole_cents_of_contracts_and_pays_the_taker_fee() {
        let (c, fee) = paper_fill(5.0, 0.42);
        assert!((c - 11.90).abs() < 1e-9);
        assert!((fee - 0.21).abs() < 1e-9, "0.07 x 0.42 x 0.58 x 11.9 = 0.2029, rounded up");
    }

    #[test]
    fn a_combo_wins_only_when_every_leg_lands_and_waits_for_every_result() {
        let legs = vec![("A".to_string(), "yes".to_string()), ("B".to_string(), "no".to_string())];
        let mut r = HashMap::new();
        r.insert("A".to_string(), ("yes".to_string(), Some(1.0)));
        assert!(settle(&legs, &r, 10.0, 0.5, 0.1).is_none());
        r.insert("B".to_string(), ("no".to_string(), None));
        let (won, pnl) = settle(&legs, &r, 10.0, 0.5, 0.1).unwrap();
        assert!(won && (pnl - 4.9).abs() < 1e-9);
        r.insert("B".to_string(), ("yes".to_string(), None));
        let (won, pnl) = settle(&legs, &r, 10.0, 0.5, 0.1).unwrap();
        assert!(!won && (pnl + 5.1).abs() < 1e-9);
    }
}
