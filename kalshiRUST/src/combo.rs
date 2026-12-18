//! Combo (parlay) bets on Kalshi's 15-minute crypto and metals markets. Dec 14, the owner first asked for paper
//! combos ("run them on paper first before going live with it"), then real money on one $5 combo (big5, BTC ETH SOL XRP DOGE, since Dec 15). Every POLL_SECS the open window of every 15-minute series is read and written to
//! `kalshirust_markets_2s`. DECIDE_SECS before the close each market's favourite is taken, saved to
//! `kalshirust_combo_picks` (so markets are ranked by how often they are called right) and the combos are built.
//! Each combo is priced by a real request for quote: the bot creates the combo market and asks Kalshi's makers for
//! quotes. For the real-money combo (COMBO_LIVE_RULES, big5) it accepts the cheapest quote when it is below the least
//! likely leg's chance, within a daily loss stop; every other request is deleted without accepting. When no maker
//! quotes, the paper price is the legs' asks multiplied. Results land in `kalshirust_combos` once every leg settles.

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
/// Series that are commodities (the rest are crypto); any series Kalshi lists under Commodities joins them.
pub const COMMODITIES: &[&str] = &["GOLD", "SILVER", "COPPER", "PLATINUM", "BRENT", "WTI", "OIL", "NATGAS"];
/// Oil for the GOLD + SILVER + OIL combo, the first that is open.
pub const OIL: &[&str] = &["BRENT", "WTI", "OIL"];
pub const COMBOS_TABLE: &str = "kalshirust_combos";
pub const MARKETS_TABLE: &str = "kalshirust_markets_2s";
pub const PICKS_TABLE: &str = "kalshirust_combo_picks";
pub const STATS_VIEW: &str = "kalshirust_combo_pick_stats";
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
/// The "best 8" combos take this many of the markets called right most often.
pub const BEST_N: usize = 8;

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

/// The side the book favours, at its ask. A one-sided book whose other side is 5c or less from $0 or $1 is a market
/// all but decided: its favourite is the side with no sellers left, priced at $1. None on an empty, crossed or
/// otherwise one-sided book.
pub fn favourite(leg: &Leg) -> Option<Pick> {
    let bid = if leg.yes_bid > 0.0 && leg.yes_bid < 1.0 { leg.yes_bid } else { 0.0 };
    let ask = if leg.yes_ask > 0.0 && leg.yes_ask < 1.0 { leg.yes_ask } else { 1.0 };
    let decided = (bid == 0.0 && ask <= 0.05) || (ask == 1.0 && bid >= 0.95);
    if (bid == 0.0 || ask == 1.0) && !decided || bid > ask {
        return None;
    }
    let leg = &Leg { yes_bid: bid, yes_ask: ask, ..leg.clone() };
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

/// How often a market's favourite was right, smoothed so a market with few windows sits near a coin flip:
/// (right + 1) / (windows + 2).
pub fn score(stats: &HashMap<String, (u32, u32)>, name: &str) -> f64 {
    let (right, n) = stats.get(name).copied().unwrap_or((0, 0));
    (right as f64 + 1.0) / (n as f64 + 2.0)
}

/// The picks, easiest to call first (owner's order on ties, so with no record yet it is the owner's order).
pub fn ranked(picks: &[Pick], stats: &HashMap<String, (u32, u32)>) -> Vec<Pick> {
    let mut out = picks.to_vec();
    out.sort_by(|a, b| score(stats, &b.name).partial_cmp(&score(stats, &a.name)).unwrap_or(std::cmp::Ordering::Equal));
    out
}

/// The coins of the owner's 8-leg combo (Dec 14: "ETH, SOL, XRP, DOGE, BNB, HYPE, ZEC, and recommend another one we
/// can add that we can guess right. remove bitcoin from this combo"). The eighth is the market called right most often
/// over 7 days that is not BTC, oil or one of these.
pub const ALT7: &[&str] = &["ETH", "SOL", "XRP", "DOGE", "BNB", "HYPE", "ZEC"];
/// Markets kept out of every combo; their picks are still tracked. Dec 14 23:53 UTC, the owner: "Remove copper from the
/// combo bets all together".
pub const NEVER_IN_COMBOS: &[&str] = &["COPPER"];
/// The only 15-minute coins any Kalshi maker has priced in a combo (Dec 15 check of 3,000 combo markets: one traded,
/// BTC ETH SOL XRP DOGE). big5 is those five, big4 the same without BTC.
pub const BIG5: &[&str] = &["BTC", "ETH", "SOL", "XRP", "DOGE"];
/// Dec 15 01:13 UTC, the owner: "remove ETH and DOGE since they keep getting guessed wrong"; two minutes later "put ETH
/// and DOGE back in". BTC SOL XRP stays as a paper combo.
pub const BIG3: &[&str] = &["BTC", "SOL", "XRP"];

/// The combos of one window, the real-money one first so a shared quote is taken by it. Dec 15 01:02 UTC, the owner
/// chose real money on big5 (BTC ETH SOL XRP DOGE, the only 15-minute set a maker has priced); best8_mixed went back
/// to paper. Before that (Dec 14 23:00 UTC, the owner:
/// "select the 8 easiest ... bet $5 real money on that combo ... the only 2 live bets should be our btc 15 minute window
/// for $20 bets and our 8 best leg combo", then "remove btc from the 8 combo bets"): best8_mixed, the 8 crypto or
/// metals markets other than BTC called right most often over 7 days. Paper: alt7 (ETH SOL XRP DOGE BNB HYPE ZEC), alt8 (alt7 plus the easiest other market), ETH + BTC,
/// GOLD + SILVER, ETH + DOGE + BNB, BTC + GOLD, BTC ETH GOLD SILVER PLATINUM (Dec 15 01:16 UTC), and "max" (every
/// leg whose favourite is `max_p` or better). Oil joins no combo; its picks are only tracked. A combo needs
/// every leg it names to be open.
pub fn build_combos(picks: &[Pick], max_p: f64, stats: &HashMap<String, (u32, u32)>, _commodities: &HashSet<String>) -> Vec<(&'static str, Vec<Pick>)> {
    let mut out = Vec::new();
    let picks: Vec<Pick> = picks.iter().filter(|p| !NEVER_IN_COMBOS.contains(&p.name.as_str())).cloned().collect();
    let picks = &picks[..];
    let by = |n: &str| picks.iter().find(|p| p.name == n).cloned();
    let named = |names: &[&str]| names.iter().map(|n| by(n)).collect::<Option<Vec<Pick>>>();
    let order = ranked(picks, stats);
    if let Some(c) = named(BIG5) {
        out.push(("big5", c));
    }
    if let Some(c) = named(BIG3) {
        out.push(("big3", c));
    }
    let mixed: Vec<Pick> = order.iter().filter(|p| p.name != "BTC" && !OIL.contains(&p.name.as_str())).take(BEST_N).cloned().collect();
    if mixed.len() >= 2 {
        out.push(("best8_mixed", mixed));
    }
    if let Some(mut c) = named(ALT7) {
        out.push(("alt7", c.clone()));
        if let Some(eighth) = order.iter().find(|p| p.name != "BTC" && !OIL.contains(&p.name.as_str()) && !ALT7.contains(&p.name.as_str())) {
            c.push(eighth.clone());
        }
        out.push(("alt8", c));
    }
    for (rule, names) in [("big4", &BIG5[1..]), ("btc_eth_metals", &["BTC", "ETH", "GOLD", "SILVER", "PLATINUM"][..]), ("btc_eth", &["ETH", "BTC"][..]), ("gold_silver", &["GOLD", "SILVER"][..]), ("eth_doge_bnb", &["ETH", "DOGE", "BNB"][..]), ("btc_gold", &["BTC", "GOLD"][..]), ("btc_eth_gold", &["BTC", "ETH", "GOLD"][..])] {
        if let Some(c) = named(names) {
            out.push((rule, c));
        }
    }
    let max: Vec<Pick> = picks.iter().filter(|p| p.p >= max_p && !OIL.contains(&p.name.as_str())).cloned().collect();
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
    let size_max = match size("size_max", 0) {
        0 => usize::MAX,
        n => n,
    };
    Some(Collection { ticker, title, events, size_min: size("size_min", 2).max(2), size_max })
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
        .max_by_key(|(n, c)| (*n, !c.ticker.to_ascii_uppercase().contains("SPORTS"), c.ticker.to_ascii_uppercase().contains("CROSSCATEGORY")))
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

#[derive(Clone)]
pub struct Config {
    pub max_p: f64,
    pub decide_secs: i64,
    pub stake: f64,
    pub quote_wait_ms: u64,
    pub backfill_days: i64,
    /// Combos bet with real money: a maker's quote is accepted. Empty = paper only.
    pub live_rules: HashSet<String>,
    /// Real-money combos stop for the rest of the Hawaii day once settled losses plus open stakes reach this.
    pub live_daily_stop: f64,
    /// The quote side the RFQ creator accepts to buy YES on the combo (the maker's NO bid).
    pub accept_side: String,
    /// Ask makers to quote paper combos too (COMBO_QUOTE_PAPER, off): each quote creates a combo market, and Kalshi
    /// allows 5,000 a week, which the real-money combo's checks need.
    pub quote_paper: bool,
    pub live_min_leg_p: f64,
    /// Dollars per real-money combo (COMBO_LIVE_STAKE_DOLLARS). Dec 15 01:23 UTC, the owner: "go live on this 5 leg
    /// combo for $20 a bet"; 01:26 UTC: "change the 5 coin combo bet to $5 a bet"; 06:16 UTC: "change the combo bets to $1"; Dec 16 20:34 UTC: "up our combo bet to 10"; 20:36 UTC: "Change combo bets to 5"; 20:36:58 UTC: "Change combo bets to 9"; Dec 17 01:56 UTC: yes to combos at $5 too; Dec 17 15:02 UTC: "Increase my bets on Kalshi combos and crypto to $20"; Dec 18 17:41 UTC: "set combo bets to 5 dollars".
    pub live_stake: f64,
    pub live_min_edge: f64,
    /// Last real-money try (COMBO_LATE_SECS, 0 = off): with this many seconds left the bot asks makers once more and
    /// keeps the request open, checking every second, until `late_until` seconds before the close. Traded 15-minute
    /// crypto combos fill in the last 30 s (median 18 s left, Dec 15 check); an 8 s wait at 2+ minutes never met one.
    pub late_secs: i64,
    pub late_until: i64,
    pub live_floor: f64,
    /// Combos recorded at all (COMBO_RULES, comma list; "all" = every one). Dec 15 18:46 UTC, the owner: "run all of the
    /// ones that were profitable and bet $1 on each" (that morning's review: BTC+ETH, BTC+Gold, every leg 90c+, 5 coins;
    /// plus BTC+ETH+Gold, asked 18:35).
    pub rules: HashSet<String>,
}

/// Dec 16 16:19 UTC, the owner: "keep what was profitable and remove what wasn't" (24 h review: max +3.74, btc_eth_gold +1.62,
/// btc_eth +0.66; btc_gold -1.34 and big5 -7.33 dropped).
pub const DEFAULT_RULES: &str = "btc_eth,btc_eth_gold,max";

impl Config {
    /// True when `rule` is recorded: listed, or "all" listed, or bet with real money.
    pub fn runs(&self, rule: &str) -> bool {
        self.rules.contains("all") || self.rules.contains(rule) || self.live_rules.contains(rule)
    }
}

/// The highest price a real-money combo pays: below its least likely leg (every leg must land, so the combo can't be
/// likelier than that leg) by `margin`, and never above `cap`.
pub fn live_price_cap(picks: &[Pick], margin: f64, cap: f64) -> f64 {
    picks.iter().map(|p| p.p).fold(1.0, f64::min).min(cap) - margin
}

/// How much more often all 8 best legs landed than their chances multiplied say, by seconds left (Dec 14 study of 664
/// windows, research/combo_timing.py: all 8 right / mid product). The coins move together, so the product undercounts.
const LIFT: &[(i64, f64)] = &[(60, 1.087), (120, 1.11), (180, 1.10), (240, 1.18), (300, 1.22), (360, 1.46), (480, 1.66), (600, 2.25), (720, 2.85), (840, 3.84)];
/// Seconds left at which the real-money combo asks makers for a quote before the usual decision (Dec 14, the owner:
/// "have the bot decide when to buy the 8 leg combo for the most profit"). It buys at the first that is priced well.
/// Real-money checks before the 2-minute decision. None since Dec 15 06:17 UTC: both early real combos lost to a coin
/// flipping late, one bought at 6 min left above the legs' price; the owner chose "only in the last 2 minutes".
pub const EARLY_CHECKS: &[i64] = &[];
/// Dec 15 01:15 UTC, the owner: "we want to make sure we win every time 5/5". Real money buys only when every leg's
/// favourite is at least COMBO_LIVE_MIN_LEG_P. At 0.85, over 7 days at 2 minutes left, BTC ETH SOL XRP DOGE all landed
/// in 94% of those windows (250 of 266) against 66% unfiltered; 01:22 UTC the owner: "make the filter actually 80%"
/// (298 windows, 91.6% all landed, legs price 90.8c). The price then sits near the chance, so the edge asked is
/// small: COMBO_LIVE_MIN_EDGE (0.03).
pub const LIVE_MIN_LEG_P: f64 = 0.80;
pub const LIVE_MIN_EDGE: f64 = 0.03;

pub fn lift(secs_left: i64) -> f64 {
    let (first, last) = (LIFT[0], LIFT[LIFT.len() - 1]);
    if secs_left <= first.0 {
        return first.1;
    }
    if secs_left >= last.0 {
        return last.1;
    }
    let i = LIFT.iter().position(|(t, _)| *t >= secs_left).unwrap_or(LIFT.len() - 1);
    let ((t0, l0), (t1, l1)) = (LIFT[i - 1], LIFT[i]);
    l0 + (l1 - l0) * (secs_left - t0) as f64 / (t1 - t0) as f64
}

/// The combo's estimated chance: the legs' chances multiplied, raised by half the measured lift (half, because the lift
/// is from one week and in sample), never above the least likely leg.
pub fn combo_chance(picks: &[Pick], secs_left: i64) -> f64 {
    let min_p = picks.iter().map(|p| p.p).fold(1.0, f64::min);
    (product(picks, |p| p.p) * (1.0 + (lift(secs_left) - 1.0) * 0.5)).min(min_p)
}

/// The most a real-money combo pays at `secs_left`: its estimated chance less `edge` of profit, and the
/// least-likely-leg cap.
/// Never above the legs' asks multiplied either (owner, Dec 15 06:17 UTC: "never above the legs' price").
pub fn live_cap(picks: &[Pick], secs_left: i64, edge: f64) -> f64 {
    (combo_chance(picks, secs_left) / (1.0 + edge)).min(live_price_cap(picks, 0.01, 0.99)).min(product(picks, |p| p.ask))
}

/// Why a real-money combo is too unsure to buy: a leg under `min_p`. None when every leg is sure enough.
pub fn too_unsure(picks: &[Pick], min_p: f64) -> Option<String> {
    let weakest = picks.iter().min_by(|a, b| a.p.partial_cmp(&b.p).unwrap_or(std::cmp::Ordering::Equal))?;
    (weakest.p < min_p).then(|| format!("real money: {} only {:.0}% sure, every leg needs {:.0}%", weakest.name, weakest.p * 100.0, min_p * 100.0))
}

/// Start of today in Hawaii (UTC-10), as a Unix time.
pub fn hawaii_day_start(now: i64) -> i64 {
    let h = now - 10 * 3_600;
    h - h.rem_euclid(86_400) + 10 * 3_600
}

impl Config {
    /// Off with COMBO_PAPER=false. COMBO_DECIDE_SECS (120), COMBO_STAKE_DOLLARS (1), COMBO_QUOTE_WAIT_MS (8000),
    /// COMBO_MAX_P (0.90), COMBO_BACKFILL_DAYS (7, 0 = none). Real money: COMBO_LIVE_RULES (none since Dec 15 06:32 UTC, owner: "keep all combo bets on paper"; e.g. big5; "" or
    /// COMBO_LIVE=false = paper only), COMBO_LIVE_DAILY_STOP_DOLLARS (25), COMBO_ACCEPT_SIDE (no).
    pub fn from_env() -> Option<Self> {
        let on = std::env::var("COMBO_PAPER").map(|v| !v.eq_ignore_ascii_case("false")).unwrap_or(true);
        let num = |k: &str, d: f64| std::env::var(k).ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(d);
        on.then(|| Config { max_p: num("COMBO_MAX_P", MAX_P), decide_secs: num("COMBO_DECIDE_SECS", 120.0) as i64, stake: num("COMBO_STAKE_DOLLARS", 1.0), quote_wait_ms: num("COMBO_QUOTE_WAIT_MS", 8000.0) as u64, backfill_days: num("COMBO_BACKFILL_DAYS", 7.0) as i64,
            live_rules: if std::env::var("COMBO_LIVE").map(|v| v.eq_ignore_ascii_case("false")).unwrap_or(false) {
                HashSet::new()
            } else {
                std::env::var("COMBO_LIVE_RULES").unwrap_or_else(|_| DEFAULT_RULES.into()).split(',').map(|r| r.trim().to_string()).filter(|r| !r.is_empty()).collect()
            },
            live_daily_stop: num("COMBO_LIVE_DAILY_STOP_DOLLARS", 25.0),
            live_min_leg_p: num("COMBO_LIVE_MIN_LEG_P", LIVE_MIN_LEG_P),
            live_stake: num("COMBO_LIVE_STAKE_DOLLARS", 5.0),
            late_secs: num("COMBO_LATE_SECS", 60.0) as i64,
            late_until: num("COMBO_LATE_UNTIL_SECS", 20.0) as i64,
            live_floor: num("COMBO_LIVE_FLOOR", LIVE_FLOOR),
            rules: std::env::var("COMBO_RULES").unwrap_or_else(|_| DEFAULT_RULES.into()).split(',').map(|r| r.trim().to_string()).filter(|r| !r.is_empty()).collect(),
            live_min_edge: num("COMBO_LIVE_MIN_EDGE", LIVE_MIN_EDGE),
            quote_paper: std::env::var("COMBO_QUOTE_PAPER").map(|v| v.eq_ignore_ascii_case("true")).unwrap_or(false),
            accept_side: std::env::var("COMBO_ACCEPT_SIDE").ok().filter(|s| s == "yes" || s == "no").unwrap_or_else(|| "no".into()) })
    }
}

#[derive(Clone)]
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
    fill: Option<Fill>,
}

/// A real-money combo: the quote accepted and how it ended.
#[derive(Clone, Debug)]
struct Fill {
    quote_id: String,
    status: String,
    price: f64,
    contracts: f64,
    /// From the portfolio after the fill: true when the position is YES (the side the bot meant to buy).
    side_ok: Option<bool>,
}

/// Live limits for one quote: the most it may pay. None = paper.
struct LiveAsk {
    max_price: f64,
    /// Keep the request open until this unix time instead of `quote_wait_ms`.
    until: Option<i64>,
    /// The window's close, to re-read the legs just before buying.
    close: i64,
}

/// Never pay less than this share of the legs' asks multiplied (COMBO_LIVE_FLOOR). Dec 15 05:30 UTC: the first real
/// combo was sold to us at 41c while the legs said 93c; XRP flipped seconds later. A maker that cheap sees a leg turning.
pub const LIVE_FLOOR: f64 = 0.80;

/// The last check before accepting a quote, on the legs as they are now: every leg still on our side and sure enough,
/// the quote under the cap the fresh legs give, and not suspiciously far below them.
pub fn recheck(wanted: &[Pick], fresh: &[Pick], price: f64, secs_left: i64, min_p: f64, edge: f64, floor: f64) -> Result<(), String> {
    for w in wanted {
        match fresh.iter().find(|f| f.ticker == w.ticker) {
            None => return Err(format!("{} could not be re-read", w.name)),
            Some(f) if f.side != w.side => return Err(format!("{} turned to {}", w.name, f.side.to_uppercase())),
            Some(f) if f.p < min_p => return Err(format!("{} now only {:.0}% sure", w.name, f.p * 100.0)),
            _ => {}
        }
    }
    let now: Vec<Pick> = wanted.iter().filter_map(|w| fresh.iter().find(|f| f.ticker == w.ticker).cloned()).collect();
    let cap = live_cap(&now, secs_left, edge);
    let legs = product(&now, |p| p.ask);
    if price > cap {
        return Err(format!("quote {:.3} above the {:.3} limit on the legs now", price, cap));
    }
    if price < floor * legs {
        return Err(format!("quote {:.3} under {:.0}% of the legs' {:.3}: a maker that cheap sees a leg turning", price, floor * 100.0, legs));
    }
    Ok(())
}

/// Prices one combo by a request for quote that is never accepted. Every failure is a note, not an error.
async fn quote(api: &Api, cs: &[Collection], picks: &[Pick], cfg: &Config, live: Option<LiveAsk>) -> Quote {
    let mut out = Quote { collection: None, combo_ticker: None, picks: picks.to_vec(), yes_ask: None, quotes: 0, note: String::new(), fill: None };
    let Some(c) = best_collection(cs, picks) else {
        out.note = if cs.is_empty() { "no combo collection holds these markets".into() } else { "no collection takes 2+ of these legs".into() };
        return out;
    };
    let (kept, dropped) = fit_to(c, picks);
    out.collection = Some(c.ticker.clone());
    out.picks = kept;
    let mut notes = dropped;
    if live.is_none() && !cfg.quote_paper {
        out.note = notes.join("; ");
        return out;
    }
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
    let stake = if live.is_some() { cfg.live_stake } else { cfg.stake };
    let body = json!({ "market_ticker": ticker, "rest_remainder": false, "target_cost_dollars": format!("{:.2}", stake) });
    let rfq = match api.signed(reqwest::Method::POST, "/communications/rfqs", Some(&body)).await {
        Ok(v) => v["id"].as_str().map(|s| s.to_string()),
        Err(e) => {
            notes.push(format!("quote request refused: {}", e.chars().take(160).collect::<String>()));
            None
        }
    };
    if let Some(id) = rfq {
        let hold = live.as_ref().and_then(|l| l.until).map(|t| (t - chrono::Utc::now().timestamp()).max(0) as u64 * 1000);
        let until = std::time::Instant::now() + Duration::from_millis(hold.unwrap_or(cfg.quote_wait_ms));
        let poll = if hold.is_some() { 1000 } else { 400 };
        let mut latest: Vec<Value> = Vec::new();
        let mut read_err: Option<String> = None;
        while std::time::Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(poll)).await;
            let read = api.signed(reqwest::Method::GET, &quotes_path(&id), None).await;
            if let Err(e) = &read {
                read_err.get_or_insert_with(|| e.chars().take(120).collect());
            }
            if let Ok(v) = read {
                let qs = v["quotes"].as_array().cloned().unwrap_or_default();
                let (best, n) = best_yes_ask(&qs);
                out.quotes = out.quotes.max(n);
                if best.is_some() {
                    out.yes_ask = match (out.yes_ask, best) {
                        (Some(a), Some(b)) => Some(a.min(b)),
                        (a, b) => a.or(b),
                    };
                    latest = qs;
                }
            }
        }
        let mut accepted = false;
        if let Some(l) = &live {
            let fresh_ok = match best_open_quote(&latest) {
                Some((_, price)) if price <= l.max_price => {
                    let tickers: Vec<&str> = out.picks.iter().map(|p| p.ticker.as_str()).collect();
                    let fresh: Vec<Pick> = match api.public(&format!("/markets?tickers={}&limit=100", tickers.join(","))).await {
                        Ok(v) => v["markets"].as_array().into_iter().flatten().filter_map(|m| {
                            let t = m["ticker"].as_str()?;
                            let name = out.picks.iter().find(|p| p.ticker == t)?.name.clone();
                            favourite(&leg_from_market(&name, m)?)
                        }).collect(),
                        Err(_) => Vec::new(),
                    };
                    let left = l.close - chrono::Utc::now().timestamp();
                    match recheck(&out.picks, &fresh, price, left, cfg.live_min_leg_p, cfg.live_min_edge, cfg.live_floor) {
                        Ok(()) => true,
                        Err(why) => {
                            notes.push(format!("real money: skipped at {}s left, {}", left, why));
                            false
                        }
                    }
                }
                _ => true,
            };
            match best_open_quote(&latest) {
                Some(_) if !fresh_ok => {}
                Some((qid, price)) if price <= l.max_price => {
                    let body = json!({ "accepted_side": cfg.accept_side });
                    match api.signed(reqwest::Method::PUT, &format!("/communications/rfqs/{}/quotes/{}/accept", id, qid), Some(&body)).await {
                        Ok(_) => {
                            accepted = true;
                            out.fill = Some(follow_fill(api, &id, &qid, price, &ticker).await);
                        }
                        Err(e) => notes.push(format!("real money: accept refused: {}", e.chars().take(160).collect::<String>())),
                    }
                }
                Some((_, price)) => notes.push(format!("real money: best quote {:.3} above the {:.3} limit, not bought", price, l.max_price)),
                None => notes.push("real money: no quote to accept".into()),
            }
        }
        let filled = out.fill.as_ref().map(|f| f.status == "executed").unwrap_or(false);
        if !filled {
            if let Err(e) = api.signed(reqwest::Method::DELETE, &format!("/communications/rfqs/{}", id), None).await {
                if !accepted {
                    notes.push(format!("request not deleted: {}", e.chars().take(80).collect::<String>()));
                }
            }
        }
        if let Some(e) = read_err {
            notes.push(format!("quote check failed: {}", e));
        }
        if out.yes_ask.is_none() {
            notes.push("no maker quoted".into());
        }
    }
    out.note = notes.join("; ");
    out
}

/// Quotes on our own request. Kalshi refuses the list (403) unless it is filtered to a user, so `rfq_user_filter=self`.
fn quotes_path(rfq_id: &str) -> String {
    format!("/communications/quotes?rfq_id={}&rfq_user_filter=self&limit=100", rfq_id)
}

/// The open quote selling YES cheapest: its id and YES price (1 - the maker's NO bid).
pub fn best_open_quote(quotes: &[Value]) -> Option<(String, f64)> {
    quotes
        .iter()
        .filter(|q| q["status"].as_str().map(|s| s == "open").unwrap_or(false))
        .filter_map(|q| Some((q["id"].as_str()?.to_string(), dollars(q, "no_bid_dollars").filter(|b| *b > 0.0 && *b < 1.0)?)))
        .map(|(id, b)| (id, 1.0 - b))
        .min_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
}

/// After accepting: waits up to 15 s for the maker to confirm and the trade to execute, then reads the portfolio to
/// check the position is YES on the combo.
async fn follow_fill(api: &Api, rfq: &str, qid: &str, price: f64, combo_ticker: &str) -> Fill {
    let mut fill = Fill { quote_id: qid.to_string(), status: "accepted".into(), price, contracts: 0.0, side_ok: None };
    let until = std::time::Instant::now() + Duration::from_secs(15);
    while std::time::Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if let Ok(v) = api.signed(reqwest::Method::GET, &format!("/communications/rfqs/{}/quotes/{}", rfq, qid), None).await {
            let q = if v["quote"].is_object() { &v["quote"] } else { &v };
            if let Some(st) = q["status"].as_str() {
                fill.status = st.to_string();
            }
            fill.contracts = dollars(q, "contracts_fp").unwrap_or(fill.contracts);
            if fill.status == "executed" || fill.status == "cancelled" {
                break;
            }
        }
    }
    if fill.status == "executed" {
        tokio::time::sleep(Duration::from_millis(800)).await;
        if let Ok(v) = api.signed(reqwest::Method::GET, &format!("/portfolio/positions?ticker={}&count_filter=position", combo_ticker), None).await {
            let pos = v["market_positions"].as_array().into_iter().flatten().find(|m| m["ticker"].as_str() == Some(combo_ticker)).and_then(|m| dollars(m, "position_fp").or_else(|| m["position"].as_f64()));
            if let Some(p) = pos.filter(|p| *p != 0.0) {
                fill.side_ok = Some(p > 0.0);
                fill.contracts = p.abs();
            }
        }
    }
    fill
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

#[derive(Clone, Debug, PartialEq)]
pub struct Series {
    pub name: String,
    pub ticker: String,
    pub commodity: bool,
}

/// Series to watch: the owner's list plus any other 15-minute series Kalshi lists under crypto or commodities.
async fn series_list(api: &Api) -> Vec<Series> {
    let mut out: Vec<Series> = SERIES.iter().map(|(n, s)| Series { name: n.to_string(), ticker: s.to_string(), commodity: COMMODITIES.contains(n) }).collect();
    for cat in ["Crypto", "Commodities"] {
        if let Ok(v) = api.public(&format!("/series?category={}", cat)).await {
            for t in v["series"].as_array().into_iter().flatten().filter_map(|s| s["ticker"].as_str()) {
                if t.ends_with("15M") && !out.iter().any(|s| s.ticker == t) {
                    let name = t.trim_start_matches("KX").trim_end_matches("15M").to_string();
                    let commodity = cat == "Commodities" || COMMODITIES.contains(&name.as_str());
                    out.push(Series { name, ticker: t.to_string(), commodity });
                }
            }
        }
    }
    out
}

/// Per market, (right, windows) over the last 7 days, from the picks table.
async fn stats_from(supa: &Supa) -> Option<HashMap<String, (u32, u32)>> {
    let v = supa.get_json(&format!("{}?select=name,n,right_n", STATS_VIEW)).await?;
    Some(v.as_array()?.iter().filter_map(|r| Some((r["name"].as_str()?.to_string(), (r["right_n"].as_u64()? as u32, r["n"].as_u64()? as u32)))).collect())
}

/// The favourite of a settled market from its last one-minute candle that ended `secs` or more before the close.
pub fn pick_from_candles(name: &str, ticker: &str, strike: f64, close: i64, secs: i64, candles: &[Value]) -> Option<(Pick, i64)> {
    candles
        .iter()
        .filter(|c| c["end_period_ts"].as_i64().map(|t| t <= close - secs).unwrap_or(false))
        .filter_map(|c| {
            let leg = Leg { name: name.into(), ticker: ticker.into(), event: String::new(), strike, close_ts: close, yes_bid: dollars(&c["yes_bid"], "close_dollars")?, yes_ask: dollars(&c["yes_ask"], "close_dollars")? };
            Some((favourite(&leg)?, close - c["end_period_ts"].as_i64()?))
        })
        .last()
}

/// Fills the picks table with the last `days` of settled windows, each market's favourite `secs` before the close
/// (from Kalshi's one-minute candles), so the markets can be ranked from the first window. Runs once, and only when
/// the table does not already reach that far back.
async fn backfill(api: Api, supa: Supa, series: Vec<Series>, days: i64, secs: i64) {
    let now = chrono::Utc::now().timestamp();
    let from = now - days * 86_400;
    let first = supa.get_json(&format!("{}?select=close_ts&order=close_ts.asc&limit=1", PICKS_TABLE)).await;
    let earliest = first.as_ref().and_then(|v| v[0]["close_ts"].as_str()).and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|d| d.timestamp());
    if earliest.map(|e| e <= from + 86_400).unwrap_or(false) {
        return;
    }
    let until = earliest.unwrap_or(now);
    let mut windows: HashMap<i64, Vec<(Series, String, String, Option<f64>, f64)>> = HashMap::new();
    for s in &series {
        let mut cursor = String::new();
        for _ in 0..20 {
            let path = format!("/markets?series_ticker={}&status=settled&min_close_ts={}&limit=1000{}", s.ticker, from, if cursor.is_empty() { String::new() } else { format!("&cursor={}", cursor) });
            let Ok(v) = api.public(&path).await else { break };
            for m in v["markets"].as_array().into_iter().flatten() {
                let (Some(t), Some(c), Some(r)) = (m["ticker"].as_str(), close_ts(m), m["result"].as_str().filter(|r| *r == "yes" || *r == "no")) else { continue };
                let Some(k) = m["floor_strike"].as_f64().filter(|k| *k > 0.0) else { continue };
                if c >= from && c < until {
                    windows.entry(c).or_default().push((s.clone(), t.to_string(), r.to_string(), dollars(m, "expiration_value"), k));
                }
            }
            cursor = v["cursor"].as_str().unwrap_or("").to_string();
            if cursor.is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }
    let mut closes: Vec<i64> = windows.keys().copied().collect();
    closes.sort();
    println!("[COMBO] backfill: {} settled windows over {} days from {} series", closes.len(), days, series.len());
    let (mut rows, mut saved) = (Vec::new(), 0usize);
    for (i, close) in closes.iter().enumerate() {
        let ms = &windows[close];
        let tickers: Vec<&str> = ms.iter().map(|m| m.1.as_str()).collect();
        let path = format!("/markets/candlesticks?market_tickers={}&start_ts={}&end_ts={}&period_interval=1", tickers.join(","), close - 900, close - secs);
        if let Ok(v) = api.signed(reqwest::Method::GET, &path, None).await {
            for mk in v["markets"].as_array().into_iter().flatten() {
                let Some(t) = mk["market_ticker"].as_str() else { continue };
                let Some((s, _, result, settle, strike)) = ms.iter().find(|m| m.1 == t) else { continue };
                let candles = mk["candlesticks"].as_array().cloned().unwrap_or_default();
                if let Some((p, left)) = pick_from_candles(&s.name, t, *strike, *close, secs, &candles) {
                    rows.push(json!({
                        "close_ts": iso_z(*close), "name": s.name, "ticker": t, "side": p.side, "p": p.p, "ask": p.ask, "strike": strike,
                        "secs_left": left, "commodity": s.commodity, "source": "backfill", "result": result, "settle": settle,
                        "hit": result == p.side, "settled_at": iso_z(*close),
                    }));
                }
            }
        }
        if rows.len() >= 200 || i + 1 == closes.len() {
            match supa.insert_into(PICKS_TABLE, &rows, true).await {
                Ok(()) => saved += rows.len(),
                Err(e) => eprintln!("[COMBO] backfill rows not saved: {}", e),
            }
            rows.clear();
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
    println!("[COMBO] backfill done: {} market picks saved", saved);
}

struct OwedPick {
    close_ts: i64,
    name: String,
    ticker: String,
    side: String,
}

/// Picks from before a restart that still need a result.
async fn owed_picks_from(supa: &Supa, now: i64) -> Vec<OwedPick> {
    let rows = supa.get_json(&format!("{}?hit=is.null&close_ts=gte.{}&select=close_ts,name,ticker,side&limit=500", PICKS_TABLE, iso_z(now - SETTLE_GIVE_UP_SECS))).await.unwrap_or(Value::Null);
    rows.as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| Some(OwedPick { close_ts: chrono::DateTime::parse_from_rfc3339(r["close_ts"].as_str()?).ok()?.timestamp(), name: r["name"].as_str()?.into(), ticker: r["ticker"].as_str()?.into(), side: r["side"].as_str()?.into() }))
        .collect()
}

struct Pending {
    id: String,
    legs: Vec<(String, String)>,
    close_ts: i64,
    contracts: f64,
    price: f64,
    fee: f64,
    /// Real money, and whether the position is YES (false only if a fill came back on the wrong side).
    live: bool,
    yes: bool,
}

fn append(row: &Value) {
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(JOURNAL) {
        let _ = writeln!(f, "{}", row);
    }
}

fn iso(ts: i64) -> String {
    chrono::DateTime::from_timestamp(ts, 0).map(|d| d.to_rfc3339()).unwrap_or_default()
}

/// RFC 3339 ending in Z, safe inside a URL filter (no "+").
fn iso_z(ts: i64) -> String {
    chrono::DateTime::from_timestamp(ts, 0).map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)).unwrap_or_default()
}

/// Unsettled combos from before a restart, so their results are still written.
async fn owed_from(supa: &Supa) -> Vec<Pending> {
    let rows = supa.get_json(&format!("{}?won=is.null&select=id,legs,close_ts,contracts,price,fee,live,live_side_ok&order=close_ts.desc&limit=200", COMBOS_TABLE)).await.unwrap_or(Value::Null);
    rows.as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let legs = r["legs"].as_array()?.iter().filter_map(|l| Some((l["ticker"].as_str()?.to_string(), l["side"].as_str()?.to_string()))).collect();
            let close = chrono::DateTime::parse_from_rfc3339(r["close_ts"].as_str()?).ok()?.timestamp();
            Some(Pending { id: r["id"].as_str()?.to_string(), legs, close_ts: close, contracts: r["contracts"].as_f64()?, price: r["price"].as_f64()?, fee: r["fee"].as_f64().unwrap_or(0.0), live: r["live"].as_bool().unwrap_or(false), yes: r["live_side_ok"].as_bool().unwrap_or(true) })
        })
        .collect()
}

/// The table row and the pending settlement of one combo bet.
#[allow(clippy::too_many_arguments)]
fn combo_row(rule: &str, q: &Quote, wanted: usize, now: i64, close: i64, left: i64, stake: f64, fill: Option<&Fill>, extra_note: &str) -> Option<(Value, Pending)> {
    let executed = fill.filter(|f| f.status == "executed" && f.contracts > 0.0);
    let (price, by) = match (executed, q.yes_ask) {
        (Some(f), _) => (f.price, "quote"),
        (None, Some(a)) => (a, "quote"),
        (None, None) => (product(&q.picks, |p| p.ask), "legs"),
    };
    if price <= 0.0 || price >= 1.0 {
        return None;
    }
    let (contracts, fee) = match executed {
        Some(f) => (f.contracts, (0.07 * f.price * (1.0 - f.price) * f.contracts * 100.0).ceil() / 100.0),
        None => paper_fill(stake, price),
    };
    let note = [q.note.as_str(), extra_note].iter().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join("; ");
    let id = crate::topup::uuid_v4();
    let leg_rows: Vec<Value> = q.picks.iter().map(|p| json!({ "name": p.name, "ticker": p.ticker, "side": p.side, "p": p.p, "ask": p.ask, "strike": p.strike })).collect();
    let row = json!({
        "id": id, "ts": iso(now), "close_ts": iso(close), "rule": rule, "secs_left": left,
        "legs": leg_rows, "n_legs": q.picks.len(), "wanted_legs": wanted,
        "collection": q.collection, "combo_ticker": q.combo_ticker, "quotes": q.quotes,
        "quoted_ask": q.yes_ask, "legs_ask": product(&q.picks, |p| p.ask), "legs_mid": product(&q.picks, |p| p.p),
        "price": price, "priced_by": by, "stake": stake, "contracts": contracts, "fee": fee, "note": note,
        "live": executed.is_some(), "live_status": fill.map(|f| f.status.clone()), "live_quote_id": fill.map(|f| f.quote_id.clone()),
        "live_side_ok": executed.and_then(|f| f.side_ok),
    });
    println!("[COMBO] {} {} legs at {:.3} ({}; legs mid {:.3}; {} quotes; {}s left){}", rule, q.picks.len(), price, by, product(&q.picks, |p| p.p), q.quotes, left, if note.is_empty() { String::new() } else { format!(" — {}", note) });
    let legs = q.picks.iter().map(|p| (p.ticker.clone(), p.side.to_string())).collect();
    Some((row, Pending { id, legs, close_ts: close, contracts, price, fee, live: executed.is_some(), yes: executed.and_then(|f| f.side_ok).unwrap_or(true) }))
}

/// Today's (Hawaii day) settled real-money combo profit, from the table, so a restart keeps the daily stop.
async fn live_pnl_today(supa: &Supa, now: i64) -> f64 {
    let v = supa.get_json(&format!("{}?live=is.true&won=not.is.null&ts=gte.{}&select=pnl&limit=1000", COMBOS_TABLE, iso_z(hawaii_day_start(now)))).await.unwrap_or(Value::Null);
    v.as_array().into_iter().flatten().filter_map(|r| r["pnl"].as_f64()).sum()
}

/// Runs for the life of the bot. Prints when the record starts and once per window, not on every read.
pub async fn run(client: reqwest::Client, rest_base: &'static str, key_id: String, pem: String, supa: Option<Supa>, cfg: Config) {
    let api = Api { client, rest_base, key_id, pem };
    let mut live_rules: Vec<&String> = cfg.live_rules.iter().collect();
    live_rules.sort();
    println!(
        "[COMBO] Combos on: ${:.2} each on paper, decided {}s before the close. REAL MONEY ${:.2} on {} (accept side {}, daily stop ${:.0}, every leg {:.0}%+, last try from {}s to {}s left); the rest paper",
        cfg.stake, cfg.decide_secs, cfg.live_stake, if live_rules.is_empty() { "none".to_string() } else { live_rules.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ") }, cfg.accept_side, cfg.live_daily_stop, cfg.live_min_leg_p * 100.0, cfg.late_secs, cfg.late_until
    );
    let mut series = series_list(&api).await;
    let mut series_at = chrono::Utc::now().timestamp();
    if let (Some(s), true) = (&supa, cfg.backfill_days > 0) {
        tokio::spawn(backfill(api.clone(), s.clone(), series.clone(), cfg.backfill_days, cfg.decide_secs));
    }
    let mut stats: HashMap<String, (u32, u32)> = HashMap::new();
    let mut owed_picks: Vec<OwedPick> = match &supa {
        Some(s) => owed_picks_from(s, series_at).await,
        None => Vec::new(),
    };
    let mut legs: HashMap<String, Leg> = HashMap::new();
    let mut looked: HashMap<String, i64> = HashMap::new();
    let mut decided: HashSet<i64> = HashSet::new();
    let mut owed: Vec<Pending> = match &supa {
        Some(s) => owed_from(s).await,
        None => Vec::new(),
    };
    let mut results: HashMap<String, (String, Option<f64>)> = HashMap::new();
    let mut live_day = hawaii_day_start(chrono::Utc::now().timestamp());
    let mut live_pnl = match &supa {
        Some(s) => live_pnl_today(s, live_day).await,
        None => 0.0,
    };
    let mut live_off: Option<String> = None;
    let mut bought: HashSet<(i64, String)> = HashSet::new();
    let mut early_done: HashSet<(i64, i64)> = HashSet::new();
    let mut late_done: HashSet<i64> = HashSet::new();
    let (late_tx, mut late_rx) = tokio::sync::mpsc::unbounded_channel::<(&'static str, Vec<Pick>, Quote, i64, i64, f64)>();
    let mut rows: Vec<Value> = Vec::new();
    let (mut flushed, mut settled_at, mut pruned) = (0i64, 0i64, 0i64);
    loop {
        tokio::time::sleep(Duration::from_secs(POLL_SECS)).await;
        let now = chrono::Utc::now().timestamp();
        if now - series_at >= SERIES_REFRESH_SECS {
            series = series_list(&api).await;
            series_at = now;
        }
        for Series { name, ticker: s, .. } in &series {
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
        if let (Some(close), false) = (close, cfg.live_rules.is_empty()) {
            let left = close - now;
            let due = EARLY_CHECKS.iter().copied().find(|t| left <= *t && left > *t - 30 && left > cfg.decide_secs);
            if due.filter(|t| early_done.insert((close, *t))).is_some() {
                if hawaii_day_start(now) != live_day {
                    live_day = hawaii_day_start(now);
                    live_pnl = 0.0;
                }
                let open_cost: f64 = owed.iter().filter(|p| p.live).map(|p| p.contracts * p.price + p.fee).sum();
                let blocked = live_off.clone().map(|w| format!("real money off: {}", w)).or_else(|| ((-live_pnl).max(0.0) + open_cost + cfg.live_stake > cfg.live_daily_stop).then(|| "daily stop".to_string()));
                let picks: Vec<Pick> = series.iter().filter_map(|s| legs.get(&s.name)).filter(|l| l.close_ts == close).filter_map(favourite).collect();
                let commodities: HashSet<String> = series.iter().filter(|s| s.commodity).map(|s| s.name.clone()).collect();
                if stats.is_empty() {
                    if let Some(fresh) = match &supa { Some(s) => stats_from(s).await, None => None } {
                        stats = fresh;
                    }
                }
                let best = build_combos(&picks, cfg.max_p, &stats, &commodities).into_iter().find(|(r, _)| cfg.live_rules.contains(*r) && !bought.contains(&(close, r.to_string())));
                let blocked = blocked.or_else(|| best.as_ref().and_then(|(_, c)| too_unsure(c, cfg.live_min_leg_p)));
                match (best, blocked) {
                    (_, Some(why)) => println!("[COMBO] real-money check {}s left: {}", left, why),
                    (None, _) => println!("[COMBO] real-money check {}s left: its legs are not all open", left),
                    (Some((rule, combo)), None) => {
                        let events: Vec<String> = combo.iter().map(|p| p.event.clone()).collect();
                        let cs = collections(&api, &events).await;
                        let cap = live_cap(&combo, left, cfg.live_min_edge);
                        let q = quote(&api, &cs, &combo, &cfg, Some(LiveAsk { max_price: cap, until: None, close })).await;
                        let fill = q.fill.as_ref();
                        println!("[COMBO] {} check {}s left ({} legs, legs ask {:.3}, est. chance {:.3}, pays up to {:.3}): {}", rule, left, q.picks.len(), product(&q.picks, |p| p.ask), combo_chance(&q.picks, left), cap, if q.note.is_empty() { "-" } else { &q.note });
                        if let Some(f) = fill.filter(|f| f.status == "executed" && f.contracts > 0.0) {
                            bought.insert((close, rule.to_string()));
                            println!("[COMBO] REAL MONEY {} {} legs at {}s left: bought {:.2} at {:.3} (quote {})", rule, q.picks.len(), left, f.contracts, f.price, f.quote_id);
                            if f.side_ok == Some(false) {
                                live_off = Some(format!("the {} fill came back as NO, check COMBO_ACCEPT_SIDE", rule));
                                eprintln!("[COMBO] REAL MONEY STOPPED: accepting side {} bought NO", cfg.accept_side);
                            }
                            if let Some((row, pending)) = combo_row(rule, &q, combo.len(), now, close, left, cfg.live_stake, fill, "") {
                                append(&row);
                                if let Some(s) = &supa {
                                    if let Err(e) = s.insert_into(COMBOS_TABLE, &[row], false).await {
                                        eprintln!("[COMBO] combo not saved: {}", e);
                                    }
                                }
                                owed.push(pending);
                            }
                        }
                    }
                }
                early_done.retain(|(c, _)| *c > now - 7_200);
                bought.retain(|(c, _)| *c > now - 7_200);
            }
        }
        if let (Some(close), false) = (close, cfg.live_rules.is_empty()) {
            let left = close - now;
            if cfg.late_secs > 0 && left <= cfg.late_secs && left > cfg.late_until + 5 && late_done.insert(close) {
                if hawaii_day_start(now) != live_day {
                    live_day = hawaii_day_start(now);
                    live_pnl = 0.0;
                }
                let open_cost: f64 = owed.iter().filter(|p| p.live).map(|p| p.contracts * p.price + p.fee).sum();
                let blocked = live_off.clone().map(|w| format!("real money off: {}", w)).or_else(|| ((-live_pnl).max(0.0) + open_cost + cfg.live_stake > cfg.live_daily_stop).then(|| "daily stop".to_string()));
                let picks: Vec<Pick> = series.iter().filter_map(|s| legs.get(&s.name)).filter(|l| l.close_ts == close).filter_map(favourite).collect();
                let commodities: HashSet<String> = series.iter().filter(|s| s.commodity).map(|s| s.name.clone()).collect();
                let wanted: Vec<(&'static str, Vec<Pick>)> = build_combos(&picks, cfg.max_p, &stats, &commodities).into_iter().filter(|(r, _)| cfg.live_rules.contains(*r) && !bought.contains(&(close, r.to_string()))).collect();
                if let Some(why) = &blocked {
                    println!("[COMBO] last real-money try {}s left: {}", left, why);
                }
                let mut seen: HashSet<String> = HashSet::new();
                for (rule, combo) in wanted.into_iter().filter(|_| blocked.is_none()).filter(|(_, c)| seen.insert(combo_key(c))) {
                    if let Some(why) = too_unsure(&combo, cfg.live_min_leg_p) {
                        println!("[COMBO] last real-money try {}s left, {}: {}", left, rule, why);
                        continue;
                    }
                    {
                        let cap = live_cap(&combo, left, cfg.live_min_edge);
                        let ask = LiveAsk { max_price: cap, until: Some(close - cfg.late_until), close };
                        println!("[COMBO] last real-money try {}s left: {} asks makers, open until {}s left, pays up to {:.3}", left, rule, cfg.late_until, cap);
                        let (api, cfg_c, tx) = (api.clone(), cfg.clone(), late_tx.clone());
                        tokio::spawn(async move {
                            let events: Vec<String> = combo.iter().map(|p| p.event.clone()).collect();
                            let cs = collections(&api, &events).await;
                            let q = quote(&api, &cs, &combo, &cfg_c, Some(ask)).await;
                            let _ = tx.send((rule, combo, q, close, left, cap));
                        });
                    }
                }
                late_done.retain(|c| *c > now - 7_200);
            }
        }
        while let Ok((rule, combo, q, close, left, cap)) = late_rx.try_recv() {
            let fill = q.fill.as_ref();
            println!("[COMBO] {} last try from {}s left ({} legs, legs ask {:.3}, pays up to {:.3}, {} quotes): {}", rule, left, q.picks.len(), product(&q.picks, |p| p.ask), cap, q.quotes, if q.note.is_empty() { "-" } else { &q.note });
            if let Some(f) = fill.filter(|f| f.status == "executed" && f.contracts > 0.0) {
                bought.insert((close, rule.to_string()));
                println!("[COMBO] REAL MONEY {} {} legs, last try: bought {:.2} at {:.3} (quote {})", rule, q.picks.len(), f.contracts, f.price, f.quote_id);
                if f.side_ok == Some(false) {
                    live_off = Some(format!("the {} fill came back as NO, check COMBO_ACCEPT_SIDE", rule));
                    eprintln!("[COMBO] REAL MONEY STOPPED: accepting side {} bought NO", cfg.accept_side);
                }
                if let Some((row, pending)) = combo_row(rule, &q, combo.len(), chrono::Utc::now().timestamp(), close, left, cfg.live_stake, fill, "") {
                    append(&row);
                    if let Some(s) = &supa {
                        if let Err(e) = s.insert_into(COMBOS_TABLE, &[row], false).await {
                            eprintln!("[COMBO] combo not saved: {}", e);
                        }
                    }
                    owed.push(pending);
                }
            }
        }
        if let Some(close) = close {
            let left = close - now;
            if left <= cfg.decide_secs && left > 15 && decided.insert(close) {
                let picks: Vec<Pick> = series.iter().filter_map(|s| legs.get(&s.name)).filter(|l| l.close_ts == close).filter_map(favourite).collect();
                let commodities: HashSet<String> = series.iter().filter(|s| s.commodity).map(|s| s.name.clone()).collect();
                if let Some(s) = &supa {
                    if let Some(fresh) = stats_from(s).await {
                        stats = fresh;
                    }
                    let pick_rows: Vec<Value> = picks.iter().map(|p| json!({
                        "close_ts": iso_z(close), "name": p.name, "ticker": p.ticker, "side": p.side, "p": p.p, "ask": p.ask,
                        "strike": p.strike, "secs_left": left, "commodity": commodities.contains(&p.name), "source": "live",
                    })).collect();
                    if let Err(e) = s.insert_into(PICKS_TABLE, &pick_rows, true).await {
                        eprintln!("[COMBO] picks not saved: {}", e);
                    }
                }
                owed_picks.extend(picks.iter().map(|p| OwedPick { close_ts: close, name: p.name.clone(), ticker: p.ticker.clone(), side: p.side.to_string() }));
                let order: Vec<String> = ranked(&picks, &stats).iter().map(|p| { let (r, n) = stats.get(&p.name).copied().unwrap_or((0, 0)); format!("{} {}/{}", p.name, r, n) }).collect();
                println!("[COMBO] easiest first (right/windows, 7 days): {}", order.join(", "));
                let events: Vec<String> = picks.iter().map(|p| p.event.clone()).collect();
                let cs = collections(&api, &events).await;
                let seen: Vec<String> = cs.iter().map(|c| format!("{} \"{}\" {}-{} legs, holds {} of ours{}", c.ticker, c.title, c.size_min, c.size_max, picks.iter().filter(|p| c.events.contains_key(&p.event)).count(), if pays_with_misses(c) { ", pays with a miss: skipped" } else { "" })).collect();
                println!("[COMBO] {} legs picked; collections: {}", picks.len(), if seen.is_empty() { "none".to_string() } else { seen.join(" | ") });
                append(&json!({ "t": now, "close_ts": close, "collections": seen }));
                let mut priced: HashMap<String, Quote> = HashMap::new();
                let mut filled_keys: HashSet<String> = HashSet::new();
                if hawaii_day_start(now) != live_day {
                    live_day = hawaii_day_start(now);
                    live_pnl = 0.0;
                }
                for (rule, combo) in build_combos(&picks, cfg.max_p, &stats, &commodities).into_iter().filter(|(r, _)| cfg.runs(r)) {
                    let key = combo_key(&combo);
                    let mut live_note = String::new();
                    let wants_live = cfg.live_rules.contains(rule) && !bought.contains(&(close, rule.to_string()));
                    if cfg.live_rules.contains(rule) && bought.contains(&(close, rule.to_string())) {
                        live_note = "real money already bought earlier this window".into();
                    }
                    if !priced.contains_key(&key) {
                        let open_cost: f64 = owed.iter().filter(|p| p.live).map(|p| p.contracts * p.price + p.fee).sum();
                        let live = if !wants_live {
                            None
                        } else if let Some(why) = &live_off {
                            live_note = format!("real money off: {}", why);
                            None
                        } else if (-live_pnl).max(0.0) + open_cost + cfg.live_stake > cfg.live_daily_stop {
                            live_note = format!("real money: daily stop (${:.2} lost today, ${:.2} open, stop ${:.0})", (-live_pnl).max(0.0), open_cost, cfg.live_daily_stop);
                            None
                        } else if let Some(why) = too_unsure(&combo, cfg.live_min_leg_p) {
                            live_note = why;
                            None
                        } else {
                            Some(LiveAsk { max_price: live_cap(&combo, left, cfg.live_min_edge), until: None, close })
                        };
                        let q = quote(&api, &cs, &combo, &cfg, live).await;
                        priced.insert(key.clone(), q);
                    }
                    let q = &priced[&key];
                    let fill = q.fill.as_ref().filter(|_| wants_live && !filled_keys.contains(&key));
                    if fill.is_some() {
                        filled_keys.insert(key.clone());
                    }
                    if let Some(f) = fill.filter(|f| f.status == "executed" && f.contracts > 0.0) {
                        bought.insert((close, rule.to_string()));
                        println!("[COMBO] REAL MONEY {} {} legs: bought {:.2} at {:.3} (quote {}){}", rule, q.picks.len(), f.contracts, f.price, f.quote_id, if f.side_ok == Some(false) { " — POSITION IS NO, real money combos stopped" } else { "" });
                        if f.side_ok == Some(false) {
                            live_off = Some(format!("the {} fill came back as NO, check COMBO_ACCEPT_SIDE", rule));
                            eprintln!("[COMBO] REAL MONEY STOPPED: accepting side {} bought NO on {}", cfg.accept_side, q.combo_ticker.clone().unwrap_or_default());
                        }
                    }
                    if let Some((row, pending)) = combo_row(rule, q, combo.len(), now, close, left, if cfg.live_rules.contains(rule) { cfg.live_stake } else { cfg.stake }, fill, &live_note) {
                        append(&row);
                        if let Some(s) = &supa {
                            if let Err(e) = s.insert_into(COMBOS_TABLE, &[row], false).await {
                                eprintln!("[COMBO] combo not saved: {}", e);
                            }
                        }
                        owed.push(pending);
                    }
                }
                decided.retain(|c| *c > now - 7_200);
            }
        }

        if now - settled_at >= SETTLE_CHECK_SECS && (owed.iter().any(|p| now > p.close_ts + 30) || owed_picks.iter().any(|p| now > p.close_ts + 30)) {
            settled_at = now;
            let want: HashSet<String> = owed
                .iter()
                .filter(|p| now > p.close_ts + 30)
                .flat_map(|p| p.legs.iter().map(|(t, _)| t.clone()))
                .chain(owed_picks.iter().filter(|p| now > p.close_ts + 30).map(|p| p.ticker.clone()))
                .filter(|t| !results.contains_key(t))
                .collect();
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
                        let (won, pnl) = if p.yes { (won, pnl) } else { (!won, if won { -(p.contracts * p.price + p.fee) } else { p.contracts - p.contracts * p.price - p.fee }) };
                        if p.live {
                            live_pnl += pnl;
                            println!("[COMBO] REAL MONEY combo {} {} {:+.2} (today {:+.2})", p.id, if won { "won" } else { "lost" }, pnl, live_pnl);
                        }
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
            let mut waiting = Vec::new();
            for p in owed_picks.drain(..) {
                match results.get(&p.ticker) {
                    Some((r, settle)) => {
                        let hit = r == &p.side;
                        let e = stats.entry(p.name.clone()).or_insert((0, 0));
                        *e = (e.0 + hit as u32, e.1 + 1);
                        if let Some(s) = &supa {
                            let upd = json!({ "result": r, "settle": settle, "hit": hit, "settled_at": iso_z(now) });
                            if s.patch_returning(&format!("{}?close_ts=eq.{}&name=eq.{}", PICKS_TABLE, iso_z(p.close_ts), p.name), upd).await.is_none() {
                                eprintln!("[COMBO] pick result for {} not saved", p.ticker);
                            }
                        }
                    }
                    None if now - p.close_ts < SETTLE_GIVE_UP_SECS => waiting.push(p),
                    None => {}
                }
            }
            owed_picks = waiting;
            let live: HashSet<&String> = owed.iter().flat_map(|p| p.legs.iter().map(|(t, _)| t)).chain(owed_picks.iter().map(|p| &p.ticker)).collect();
            results.retain(|t, _| live.contains(t));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pk(name: &str, side: &'static str, p: f64, ask: f64) -> Pick {
        Pick { name: name.into(), ticker: format!("T-{}", name), event: format!("E-{}", name), side, p, ask, strike: 1.0 }
    }

    #[test]
    fn the_profitable_combos_run_by_default() {
        let r: Vec<&str> = DEFAULT_RULES.split(',').collect();
        assert_eq!(r, vec!["btc_eth", "btc_eth_gold", "max"]);
    }

    #[test]
    fn real_money_never_pays_above_the_legs() {
        let legs = vec![pk("BTC", "no", 0.95, 0.96), pk("ETH", "no", 0.9, 0.91), pk("SOL", "no", 0.85, 0.86)];
        let asks = 0.96 * 0.91 * 0.86;
        assert!(live_cap(&legs, 360, 0.03) <= asks + 1e-9);
        assert!(EARLY_CHECKS.is_empty());
    }

    #[test]
    fn the_last_check_refuses_a_quote_far_under_the_legs() {
        let legs = vec![pk("BTC", "no", 0.99, 0.995), pk("ETH", "no", 0.98, 0.99), pk("SOL", "no", 0.98, 0.99), pk("XRP", "no", 0.96, 0.97), pk("DOGE", "no", 0.99, 0.995)];
        let e = recheck(&legs, &legs, 0.414, 15, 0.80, 0.03, 0.80).unwrap_err();
        assert!(e.contains("sees a leg turning"), "{}", e);
        assert!(recheck(&legs, &legs, 0.90, 15, 0.80, 0.03, 0.80).is_ok());
    }

    #[test]
    fn the_last_check_refuses_a_leg_that_turned_or_slipped() {
        let wanted = vec![pk("BTC", "no", 0.95, 0.96), pk("XRP", "no", 0.90, 0.91)];
        let turned = vec![pk("BTC", "no", 0.95, 0.96), pk("XRP", "yes", 0.60, 0.61)];
        assert!(recheck(&wanted, &turned, 0.5, 15, 0.80, 0.03, 0.80).unwrap_err().contains("XRP turned to YES"));
        let slipped = vec![pk("BTC", "no", 0.95, 0.96), pk("XRP", "no", 0.70, 0.71)];
        assert!(recheck(&wanted, &slipped, 0.5, 15, 0.80, 0.03, 0.80).unwrap_err().contains("XRP now only 70% sure"));
        assert!(recheck(&wanted, &wanted[..1], 0.8, 15, 0.80, 0.03, 0.80).unwrap_err().contains("could not be re-read"));
    }

    #[test]
    fn quote_check_reads_our_own_requests() {
        assert_eq!(quotes_path("r1"), "/communications/quotes?rfq_id=r1&rfq_user_filter=self&limit=100");
    }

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

    fn commodities() -> HashSet<String> {
        COMMODITIES.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_window_has_every_named_combo_and_max() {
        let names = ["BTC", "ETH", "SOL", "XRP", "DOGE", "BNB", "HYPE", "ZEC", "NEAR", "GOLD", "SILVER", "BRENT"];
        let picks: Vec<Pick> = names.iter().enumerate().map(|(i, n)| favourite(&leg(n, if i < 3 { 0.94 } else { 0.60 }, if i < 3 { 0.96 } else { 0.62 })).unwrap()).collect();
        let none = HashMap::new();
        let c = build_combos(&picks, MAX_P, &none, &commodities());
        let names_of = |r: &str| c.iter().find(|(x, _)| *x == r).map(|(_, p)| p.iter().map(|p| p.name.clone()).collect::<Vec<_>>());
        assert_eq!(c[0].0, "big5", "the real-money combo is priced first");
        assert_eq!(names_of("big3").unwrap(), vec!["BTC", "SOL", "XRP"]);
        assert!(names_of("btc_eth_metals").is_none(), "no platinum open: no BTC ETH metals combo");
        let mut with_pt = picks.clone();
        with_pt.push(favourite(&leg("PLATINUM", 0.7, 0.72)).unwrap());
        let c2 = build_combos(&with_pt, MAX_P, &none, &commodities());
        assert_eq!(c2.iter().find(|(r, _)| *r == "btc_eth_metals").unwrap().1.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), vec!["BTC", "ETH", "GOLD", "SILVER", "PLATINUM"]);
        assert_eq!(names_of("big5").unwrap(), vec!["BTC", "ETH", "SOL", "XRP", "DOGE"]);
        assert_eq!(names_of("big4").unwrap(), vec!["ETH", "SOL", "XRP", "DOGE"]);
        assert_eq!(names_of("alt7").unwrap(), vec!["ETH", "SOL", "XRP", "DOGE", "BNB", "HYPE", "ZEC"]);
        assert_eq!(names_of("alt8").unwrap(), vec!["ETH", "SOL", "XRP", "DOGE", "BNB", "HYPE", "ZEC", "NEAR"], "no record yet: the eighth is the next in the owner's order, never BTC");
        assert_eq!(names_of("btc_eth").unwrap(), vec!["ETH", "BTC"]);
        assert_eq!(names_of("gold_silver").unwrap(), vec!["GOLD", "SILVER"]);
        assert_eq!(names_of("eth_doge_bnb").unwrap(), vec!["ETH", "DOGE", "BNB"]);
        assert_eq!(names_of("btc_gold").unwrap(), vec!["BTC", "GOLD"]);
        assert_eq!(names_of("btc_eth_gold").unwrap(), vec!["BTC", "ETH", "GOLD"]);
        assert_eq!(names_of("max").unwrap(), vec!["BTC", "ETH", "SOL"]);
        assert_eq!(names_of("best8_mixed").unwrap().len(), 8);
        assert!(c.iter().all(|(_, p)| p.iter().all(|p| p.name != "BRENT")), "oil is tracked, never in a combo");
        let mut with_copper = picks.clone();
        with_copper.insert(0, favourite(&leg("COPPER", 0.98, 0.99)).unwrap());
        let mut top: HashMap<String, (u32, u32)> = HashMap::new();
        top.insert("COPPER".into(), (100, 100));
        assert!(build_combos(&with_copper, MAX_P, &top, &commodities()).iter().all(|(_, p)| p.iter().all(|p| p.name != "COPPER")), "copper is never in a combo");
        for gone in ["all", "top10", "metals_oil", "best8_crypto"] {
            assert!(names_of(gone).is_none(), "{} retired", gone);
        }
        assert!(build_combos(&picks[..1], MAX_P, &none, &commodities()).is_empty(), "one leg is not a combo");
        let no_gold: Vec<Pick> = picks.iter().filter(|p| p.name != "GOLD").cloned().collect();
        let c = build_combos(&no_gold, MAX_P, &none, &commodities());
        assert!(!c.iter().any(|(r, _)| *r == "btc_gold" || *r == "gold_silver"), "gold closed: no gold combos");
        let no_sol: Vec<Pick> = picks.iter().filter(|p| p.name != "SOL").cloned().collect();
        assert!(!build_combos(&no_sol, MAX_P, &none, &commodities()).iter().any(|(r, _)| r.starts_with("alt")), "a missing coin: no alt combo");
    }

    #[test]
    fn the_eighth_leg_and_best_eight_follow_the_record() {
        let names = ["BTC", "ETH", "SOL", "XRP", "DOGE", "BNB", "HYPE", "ZEC", "NEAR", "GOLD", "SILVER"];
        let picks: Vec<Pick> = names.iter().map(|n| favourite(&leg(n, 0.7, 0.72)).unwrap()).collect();
        let mut stats: HashMap<String, (u32, u32)> = names.iter().map(|n| (n.to_string(), (80, 100))).collect();
        stats.insert("SOL".into(), (60, 100));
        stats.insert("BTC".into(), (99, 100));
        stats.insert("SILVER".into(), (95, 100));
        stats.insert("NEAR".into(), (70, 100));
        let c = build_combos(&picks, MAX_P, &stats, &commodities());
        let names_of = |r: &str| c.iter().find(|(x, _)| *x == r).map(|(_, p)| p.iter().map(|p| p.name.clone()).collect::<Vec<_>>()).unwrap();
        assert_eq!(names_of("alt8")[7], "SILVER", "the easiest market that is not BTC");
        let mixed = names_of("best8_mixed");
        assert_eq!(mixed[0], "SILVER", "BTC is never in the best 8");
        assert!(!mixed.contains(&"BTC".to_string()));
        assert!(!mixed.contains(&"SOL".to_string()), "the hardest market is left out");
        assert!(score(&stats, "UNSEEN") == 0.5, "no record is a coin flip");
    }

    #[test]
    fn a_one_sided_book_is_an_all_but_decided_favourite() {
        let down = favourite(&leg("ETH", 0.0, 0.02)).unwrap();
        assert_eq!((down.side, down.ask), ("no", 1.0));
        assert!((down.p - 0.99).abs() < 1e-9);
        let up = favourite(&leg("ETH", 0.98, 0.0)).unwrap();
        assert_eq!((up.side, up.ask), ("yes", 1.0));
        assert!(favourite(&leg("ETH", 0.0, 0.0)).is_none());
    }

    #[test]
    fn real_money_pays_less_than_the_least_likely_leg_and_the_day_is_hawaii_time() {
        let picks = vec![favourite(&leg("ETH", 0.94, 0.96)).unwrap(), favourite(&leg("SOL", 0.88, 0.90)).unwrap()];
        assert!((live_price_cap(&picks, 0.02, 0.97) - 0.87).abs() < 1e-9);
        let qs = vec![json!({ "id": "a", "status": "open", "no_bid_dollars": "0.20" }), json!({ "id": "b", "status": "open", "no_bid_dollars": "0.25" }), json!({ "id": "c", "status": "cancelled", "no_bid_dollars": "0.50" })];
        let (id, price) = best_open_quote(&qs).unwrap();
        assert_eq!(id, "b");
        assert!((price - 0.75).abs() < 1e-9);
        let t = chrono::DateTime::parse_from_rfc3339("2026-12-14T09:30:00Z").unwrap().timestamp();
        assert_eq!(iso_z(hawaii_day_start(t)), "2026-12-13T10:00:00Z", "11:30 PM Dec 13 in Hawaii");
        let t = chrono::DateTime::parse_from_rfc3339("2026-12-14T22:30:00Z").unwrap().timestamp();
        assert_eq!(iso_z(hawaii_day_start(t)), "2026-12-14T10:00:00Z");
    }

    #[test]
    fn the_bot_pays_less_for_a_combo_the_less_sure_it_is_and_buys_only_sure_legs() {
        assert!((lift(120) - 1.11).abs() < 1e-9 && (lift(30) - 1.087).abs() < 1e-9 && (lift(900) - 3.84).abs() < 1e-9);
        assert!((lift(540) - (1.66 + (2.25 - 1.66) * 0.5)).abs() < 1e-9);
        let picks: Vec<Pick> = (0..8).map(|i| favourite(&leg(&format!("C{}", i), 0.90, 0.92)).unwrap()).collect();
        let mid = 0.91f64.powi(8);
        assert!((combo_chance(&picks, 120) - mid * 1.055).abs() < 1e-9);
        assert!((live_cap(&picks, 120, 0.10) - mid * 1.055 / 1.10).abs() < 1e-9);
        assert!(live_cap(&picks, 600, 0.10) > live_cap(&picks, 120, 0.10), "same legs, more lift earlier");
        let sure: Vec<Pick> = (0..2).map(|i| favourite(&leg(&format!("S{}", i), 0.97, 0.99)).unwrap()).collect();
        assert!(combo_chance(&sure, 840) <= 0.98 + 1e-9, "never above the least likely leg");
        assert!(live_cap(&sure, 840, 0.03) <= 0.97 + 1e-9);
        assert!(too_unsure(&sure, LIVE_MIN_LEG_P).is_none());
        let shaky = vec![sure[0].clone(), favourite(&leg("ETH", 0.80, 0.82)).unwrap()];
        assert!(too_unsure(&shaky, 0.85).unwrap().contains("ETH only 81% sure"));
        assert!(too_unsure(&shaky, LIVE_MIN_LEG_P).is_none(), "81% passes the 80% line");
    }

    #[test]
    fn a_collection_with_no_size_limit_takes_every_leg() {
        let c = collection_from(&json!({ "collection_ticker": "KXMVECROSSCATEGORY-R", "size_min": 2, "size_max": 0, "associated_events": [{ "ticker": "KXBTC15M-E" }, { "ticker": "KXETH15M-E" }, { "ticker": "KXSOL15M-E" }] })).unwrap();
        assert_eq!(c.size_max, usize::MAX);
        let picks = vec![favourite(&leg("BTC", 0.7, 0.72)).unwrap(), favourite(&leg("ETH", 0.7, 0.72)).unwrap(), favourite(&leg("SOL", 0.7, 0.72)).unwrap()];
        assert_eq!(fit_to(&c, &picks).0.len(), 3);
        let sports = Collection { ticker: "KXMVESPORTSMULTIGAMEEXTENDED-R".into(), ..c.clone() };
        assert_eq!(best_collection(&[c.clone(), sports.clone()], &picks).unwrap().ticker, "KXMVECROSSCATEGORY-R");
        assert_eq!(best_collection(&[sports, c], &picks).unwrap().ticker, "KXMVECROSSCATEGORY-R");
    }

    #[test]
    fn a_backfilled_pick_is_the_favourite_on_the_last_candle_before_the_decision() {
        let c = |t: i64, b: &str, a: &str| json!({ "end_period_ts": t, "yes_bid": { "close_dollars": b }, "yes_ask": { "close_dollars": a } });
        let candles = vec![c(1_000 - 240, "0.40", "0.42"), c(1_000 - 180, "0.30", "0.32"), c(1_000 - 120, "0.20", "0.22"), c(1_000 - 60, "0.90", "0.92")];
        let (p, left) = pick_from_candles("ETH", "T", 1.0, 1_000, 120, &candles).unwrap();
        assert_eq!((p.side, left), ("no", 120));
        assert!((p.p - 0.79).abs() < 1e-9);
        assert!(pick_from_candles("ETH", "T", 1.0, 1_000, 120, &[c(1_000 - 60, "0.9", "0.92")]).is_none(), "only candles after the decision");
        let (p, left) = pick_from_candles("ETH", "T", 1.0, 1_000, 120, &[c(700, "0.6", "0.62"), json!({ "end_period_ts": 880, "yes_bid": {}, "yes_ask": {} })]).unwrap();
        assert_eq!((p.side, left), ("yes", 300), "an empty candle is skipped");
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
