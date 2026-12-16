//! Post-only maker execution for one KXBTC15M entry (USE_MAKER_LOOP). Instead of an immediate-or-cancel buy at the
//! ask, the loop rests a post-only bid MAKER_BID_OFFSET_CENTS under the ask (default 1) (never above MAKER_MAX_ENTRY_CENTS), moves it when the
//! book moves, pulls it the moment BTC's cushion from the strike or the 60-second BRTI average stops supporting the
//! side, and counts every fill pushed on Kalshi's `fill` channel so a replacement only asks for what is still unfilled.
//!
//! Fills are counted per order as the larger of what the WebSocket reported and what a REST read of that order
//! reported, so a fill seen by both is never counted twice and a fill that arrives after a cancel still counts.
use crate::models::Side;
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;

/// Coinbase spot, the published 60-second BRTI rolling average and 1-minute realized volatility in dollars.
#[derive(Debug, Clone, Copy)]
pub struct MarketTick {
    pub spot: f64,
    pub brti_avg_60s: Option<f64>,
    pub sigma_1m: Option<f64>,
    /// When the spot price arrived.
    pub at: Instant,
}

/// Kalshi's best YES bid and ask in cents. A NO buyer's ask is 100 - the YES bid.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct OrderBookTop {
    pub yes_bid_cents: Option<u32>,
    pub yes_ask_cents: Option<u32>,
}

impl OrderBookTop {
    pub fn ask_for(&self, side: Side) -> Option<u32> {
        match side {
            Side::Yes => self.yes_ask_cents,
            Side::No => self.yes_bid_cents.map(|b| 100u32.saturating_sub(b)),
        }
    }
}

/// One fill from the private `fill` channel, in hundredths of a contract and in the bought side's dollars.
#[derive(Debug, Clone, PartialEq)]
pub struct FillEvent {
    pub order_id: String,
    pub count_fp: u32,
    pub price: f64,
    pub fee: f64,
}

/// A `fill` message as Kalshi sends it: `count_fp` and `yes_price_dollars` are strings; `outcome_side` is the side
/// bought (a NO buy can arrive as legacy side=no action=sell, see exchange-check notes in reconcile.rs).
pub fn fill_event_from_ws(v: &serde_json::Value) -> Option<FillEvent> {
    if v["type"].as_str() != Some("fill") {
        return None;
    }
    let m = &v["msg"];
    let num = |k: &str| m[k].as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| m[k].as_f64());
    let yes_price = num("yes_price_dollars")?;
    let side = m["outcome_side"].as_str().or_else(|| m["purchased_side"].as_str()).or_else(|| m["side"].as_str())?;
    Some(FillEvent {
        order_id: m["order_id"].as_str()?.to_string(),
        count_fp: fp(num("count_fp")?),
        price: if side == "no" { 1.0 - yes_price } else { yes_price },
        fee: num("fee_cost").unwrap_or(0.0),
    })
}

/// Contracts as hundredths, the precision of Kalshi's `_fp` counts.
pub fn fp(contracts: f64) -> u32 {
    (contracts * 100.0).round().max(0.0) as u32
}

pub fn fp_string(count_fp: u32) -> String {
    format!("{}.{:02}", count_fp / 100, count_fp % 100)
}

/// A REST read of one order.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OrderStatus {
    pub filled_fp: u32,
    pub resting: bool,
}

/// The Kalshi calls the loop makes. `place_post_only_limit` answers Ok(None) when Kalshi refuses the order because it
/// would cross the spread; that is a no-op, not an error.
pub trait KalshiClient: Send + Sync {
    fn place_post_only_limit(&self, ticker: &str, side: Side, price_cents: u32, count_fp: u32, client_order_id: &str) -> impl Future<Output = Result<Option<String>, String>> + Send;
    fn cancel_order(&self, ticker: &str, order_id: &str) -> impl Future<Output = Result<(), String>> + Send;
    fn fetch_order_filled_count(&self, order_id: &str) -> impl Future<Output = Result<OrderStatus, String>> + Send;
}

/// True for Kalshi's answer to a post-only order that would take liquidity: 400 `invalid_order`, details "post only cross".
pub fn is_post_only_cross(status: u16, body: &serde_json::Value) -> bool {
    let err = &body["error"];
    let code = err["code"].as_str().or_else(|| body["code"].as_str()).unwrap_or("");
    status == 400 && code == "invalid_order" && body.to_string().to_lowercase().contains("post only")
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MakerConfig {
    pub max_feed_age_ms: u64,
    pub final_lockout_secs: f64,
    pub min_cushion_dollars: f64,
    pub vol_multiplier: f64,
    pub max_entry_cents: u32,
    /// Cents under the ask the bid rests at (MAKER_BID_OFFSET_CENTS; 1 = one cent under, the original behaviour).
    pub bid_offset_cents: u32,
    pub requote_debounce_ms: u64,
}

impl Default for MakerConfig {
    fn default() -> Self {
        MakerConfig { max_feed_age_ms: 400, final_lockout_secs: 15.0, min_cushion_dollars: 25.0, vol_multiplier: 1.5, max_entry_cents: 92, bid_offset_cents: 1, requote_debounce_ms: 300 }
    }
}

impl MakerConfig {
    /// None unless USE_MAKER_LOOP=true; MAKER_* variables override the defaults.
    pub fn from_env() -> Option<Self> {
        let on = std::env::var("USE_MAKER_LOOP").map(|v| v.eq_ignore_ascii_case("true")).unwrap_or(false);
        if !on {
            return None;
        }
        fn get<T: std::str::FromStr>(k: &str, d: T) -> T {
            std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d)
        }
        let d = Self::default();
        Some(MakerConfig {
            max_feed_age_ms: get("MAKER_MAX_FEED_AGE_MS", d.max_feed_age_ms),
            final_lockout_secs: get("MAKER_FINAL_LOCKOUT_SECS", d.final_lockout_secs),
            min_cushion_dollars: get("MAKER_MIN_CUSHION_DOLLARS", d.min_cushion_dollars),
            vol_multiplier: get("MAKER_VOL_MULTIPLIER", d.vol_multiplier),
            max_entry_cents: get("MAKER_MAX_ENTRY_CENTS", d.max_entry_cents),
            bid_offset_cents: get("MAKER_BID_OFFSET_CENTS", d.bid_offset_cents).max(1),
            requote_debounce_ms: get("MAKER_REQUOTE_DEBOUNCE_MS", d.requote_debounce_ms),
        })
    }

    /// Dollars BTC must be past the strike: max(floor, k * sigma_1m * sqrt(minutes left), with minutes at least 0.25).
    pub fn cushion(&self, sigma_1m: f64, secs_remaining: f64) -> f64 {
        self.min_cushion_dollars.max(self.vol_multiplier * sigma_1m * (secs_remaining / 60.0).max(0.25).sqrt())
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Unsafe {
    StaleFeed,
    FinalLockout,
    InsideCushion,
    BrtiWrongSide,
    NoVolatility,
    NoBook,
    PriceTooLow,
}

/// The cents to bid now, or why not to have an order on the book at all.
pub fn evaluate_safety(cfg: &MakerConfig, tick: &MarketTick, book: &OrderBookTop, strike: f64, side: Side, secs_remaining: f64, now: Instant) -> Result<u32, Unsafe> {
    if secs_remaining <= cfg.final_lockout_secs {
        return Err(Unsafe::FinalLockout);
    }
    if now.saturating_duration_since(tick.at) > Duration::from_millis(cfg.max_feed_age_ms) || tick.spot <= 0.0 {
        return Err(Unsafe::StaleFeed);
    }
    let sigma = tick.sigma_1m.ok_or(Unsafe::NoVolatility)?;
    let past = match side {
        Side::Yes => tick.spot - strike,
        Side::No => strike - tick.spot,
    };
    if past < cfg.cushion(sigma, secs_remaining) {
        return Err(Unsafe::InsideCushion);
    }
    let favorable = |p: f64| match side {
        Side::Yes => p > strike,
        Side::No => p < strike,
    };
    if !tick.brti_avg_60s.map_or(false, favorable) {
        return Err(Unsafe::BrtiWrongSide);
    }
    let ask = book.ask_for(side).ok_or(Unsafe::NoBook)?;
    let price = ask.saturating_sub(cfg.bid_offset_cents.max(1)).min(cfg.max_entry_cents);
    if price < 1 {
        return Err(Unsafe::PriceTooLow);
    }
    Ok(price)
}

#[derive(Debug, Clone)]
pub struct MakerParams {
    pub ticker: String,
    pub side: Side,
    pub strike: f64,
    /// Window close.
    pub deadline: Instant,
    pub target_contracts: u32,
    /// Rule name, first part of each client order id.
    pub tag: String,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Exit {
    Filled,
    Lockout,
    WindowEnd,
    FeedClosed,
    TooManyErrors,
}

#[derive(Debug, Clone)]
pub struct MakerOutcome {
    pub filled_fp: u32,
    /// Dollars paid for the filled contracts, before fees.
    pub cost: f64,
    pub fees: f64,
    pub orders: Vec<String>,
    pub client_order_ids: Vec<String>,
    pub requotes: u32,
    pub exit: Exit,
    /// An order whose cancel could not be confirmed (it expires on the exchange at the window close).
    pub unconfirmed: Option<String>,
}

impl MakerOutcome {
    pub fn avg_price(&self) -> Option<f64> {
        (self.filled_fp > 0).then(|| self.cost / (self.filled_fp as f64 / 100.0))
    }
}

#[derive(Debug, Clone)]
struct Active {
    order_id: String,
    price_cents: u32,
}

#[derive(Default)]
struct Fills {
    known_orders: HashSet<String>,
    price_cents: HashMap<String, u32>,
    ws: HashMap<String, (u32, f64, f64)>,
    rest: HashMap<String, u32>,
    /// Fills for orders not (yet) known: ours can beat the create-order response over the WebSocket.
    orphans: HashMap<String, (u32, f64, f64)>,
}

impl Fills {
    fn on_fill(&mut self, f: FillEvent) {
        let to = if self.known_orders.contains(&f.order_id) { &mut self.ws } else { &mut self.orphans };
        let e = to.entry(f.order_id).or_insert((0, 0.0, 0.0));
        e.0 += f.count_fp;
        e.1 += f.price * f.count_fp as f64 / 100.0;
        e.2 += f.fee;
    }

    fn know(&mut self, order_id: &str, price_cents: u32) {
        self.known_orders.insert(order_id.to_string());
        self.price_cents.insert(order_id.to_string(), price_cents);
        if let Some(o) = self.orphans.remove(order_id) {
            self.ws.insert(order_id.to_string(), o);
        }
    }

    fn filled(&self, id: &str) -> u32 {
        self.ws.get(id).map_or(0, |w| w.0).max(self.rest.get(id).copied().unwrap_or(0))
    }

    fn total(&self) -> u32 {
        self.known_orders.iter().map(|id| self.filled(id)).sum()
    }

    fn cost_and_fees(&self) -> (f64, f64) {
        self.known_orders.iter().fold((0.0, 0.0), |(c, f), id| {
            let (wfp, wcost, wfee) = self.ws.get(id).copied().unwrap_or((0, 0.0, 0.0));
            let extra = self.filled(id).saturating_sub(wfp) as f64 / 100.0 * self.price_cents.get(id).copied().unwrap_or(0) as f64 / 100.0;
            (c + wcost + extra, f + wfee)
        })
    }
}

/// A fresh random (v4) UUID.
pub fn fresh_uuid() -> String {
    use ring::rand::SecureRandom;
    let mut b = [0u8; 16];
    ring::rand::SystemRandom::new().fill(&mut b).expect("system random");
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{:02x}", x)).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

struct Loop<'a, C: KalshiClient> {
    client: &'a C,
    cfg: MakerConfig,
    p: &'a MakerParams,
    fills: Fills,
    active: Option<Active>,
    /// An order cancelled but whose final fill count is not read yet: nothing new is placed until it is.
    unreconciled: Option<String>,
    last_action: Option<Instant>,
    /// After a cancel that left the order resting, the next try waits out the debounce.
    retry_cancel_after: Option<Instant>,
    out: MakerOutcome,
    errors: u32,
}

impl<'a, C: KalshiClient> Loop<'a, C> {
    fn remaining(&self) -> u32 {
        (self.p.target_contracts * 100).saturating_sub(self.fills.total())
    }

    fn drain(&mut self, rx: &mut mpsc::Receiver<FillEvent>) {
        while let Ok(f) = rx.try_recv() {
            self.fills.on_fill(f);
        }
    }

    fn debounced(&self, now: Instant) -> bool {
        self.last_action.map_or(false, |t| now.saturating_duration_since(t) < Duration::from_millis(self.cfg.requote_debounce_ms))
    }

    async fn reconcile(&mut self, id: &str) -> Result<OrderStatus, String> {
        let s = self.client.fetch_order_filled_count(id).await?;
        let r = self.fills.rest.entry(id.to_string()).or_insert(0);
        *r = (*r).max(s.filled_fp);
        Ok(s)
    }

    /// Pull the resting order. The order is forgotten only once Kalshi says it is no longer resting, and its fill
    /// count is read from REST either way so the replacement is sized on what really filled.
    async fn cancel_active(&mut self, why: &str) {
        let Some(a) = self.active.clone() else { return };
        self.last_action = Some(Instant::now());
        self.retry_cancel_after = Some(Instant::now() + Duration::from_millis(self.cfg.requote_debounce_ms));
        match self.client.cancel_order(&self.p.ticker, &a.order_id).await {
            Ok(()) => {
                self.active = None;
                if let Err(e) = self.reconcile(&a.order_id).await {
                    println!("[MAKER] {} | cancelled {} ({}), fill count not read yet: {}", self.p.ticker, a.order_id, why, e);
                    self.unreconciled = Some(a.order_id.clone());
                } else {
                    println!("[MAKER] {} | cancelled {} @ {}c ({}) | filled {} of {}", self.p.ticker, a.order_id, a.price_cents, why, fp_string(self.fills.total()), self.p.target_contracts);
                }
            }
            Err(e) => match self.reconcile(&a.order_id).await {
                Ok(s) if !s.resting => {
                    println!("[MAKER] {} | cancel of {} failed ({}); it is closed with {} filled", self.p.ticker, a.order_id, e, fp_string(s.filled_fp));
                    self.active = None;
                }
                Ok(_) => println!("[MAKER] {} | cancel of {} failed ({}); still resting, trying again", self.p.ticker, a.order_id, e),
                Err(e2) => println!("[MAKER] {} | cancel of {} failed ({}) and the order could not be read ({})", self.p.ticker, a.order_id, e, e2),
            },
        }
    }

    async fn place(&mut self, price_cents: u32) {
        if let Some(id) = self.unreconciled.clone() {
            match self.reconcile(&id).await {
                Ok(_) => self.unreconciled = None,
                Err(_) => return,
            }
        }
        let count_fp = self.remaining();
        if count_fp == 0 {
            return;
        }
        self.last_action = Some(Instant::now());
        let coid = format!("{}-{}-{}", self.p.tag, self.p.ticker, &fresh_uuid().replace('-', "")[..12]);
        match self.client.place_post_only_limit(&self.p.ticker, self.p.side, price_cents, count_fp, &coid).await {
            Ok(Some(id)) => {
                if !self.out.orders.is_empty() {
                    self.out.requotes += 1;
                }
                println!("[MAKER] {} | resting {} x{} @ {}c post-only -> order {}", self.p.ticker, self.p.side.as_str().to_uppercase(), fp_string(count_fp), price_cents, id);
                self.fills.know(&id, price_cents);
                self.out.orders.push(id.clone());
                self.out.client_order_ids.push(coid);
                self.active = Some(Active { order_id: id, price_cents });
            }
            Ok(None) => println!("[MAKER] {} | {}c would have crossed the spread; waiting for the book", self.p.ticker, price_cents),
            Err(e) => {
                self.errors += 1;
                println!("[MAKER] {} | order at {}c refused: {}", self.p.ticker, price_cents, e);
            }
        }
    }

    /// One decision on the latest tick and book.
    async fn step(&mut self, tick: MarketTick, book: OrderBookTop) -> Option<Exit> {
        if self.remaining() == 0 {
            return Some(Exit::Filled);
        }
        let now = Instant::now();
        if now >= self.p.deadline {
            return Some(Exit::WindowEnd);
        }
        let secs = self.p.deadline.saturating_duration_since(now).as_secs_f64();
        match evaluate_safety(&self.cfg, &tick, &book, self.p.strike, self.p.side, secs, now) {
            Err(Unsafe::FinalLockout) => return Some(Exit::Lockout),
            Err(why) => {
                if self.active.is_some() && self.retry_cancel_after.map_or(true, |t| now >= t) {
                    self.cancel_active(&format!("{:?}", why)).await;
                }
            }
            Ok(price) => match &self.active {
                Some(a) if a.price_cents == price => {}
                Some(_) => {
                    if !self.debounced(now) {
                        self.cancel_active("book moved").await;
                        if self.active.is_none() && self.remaining() > 0 {
                            self.place(price).await;
                        }
                    }
                }
                None => {
                    if !self.debounced(now) {
                        self.place(price).await;
                    }
                }
            },
        }
        if self.errors >= 3 {
            return Some(Exit::TooManyErrors);
        }
        None
    }
}

/// Work one entry until `target_contracts` fill, the final lockout or the window close. Any order still resting
/// when the loop ends is cancelled.
pub async fn run_maker_loop<C: KalshiClient>(
    client: &C,
    cfg: MakerConfig,
    params: MakerParams,
    mut tick_rx: watch::Receiver<MarketTick>,
    mut book_rx: watch::Receiver<OrderBookTop>,
    mut fill_rx: mpsc::Receiver<FillEvent>,
) -> MakerOutcome {
    let mut l = Loop {
        client,
        cfg,
        p: &params,
        fills: Fills::default(),
        active: None,
        unreconciled: None,
        last_action: None,
        retry_cancel_after: None,
        out: MakerOutcome { filled_fp: 0, cost: 0.0, fees: 0.0, orders: vec![], client_order_ids: vec![], requotes: 0, exit: Exit::WindowEnd, unconfirmed: None },
        errors: 0,
    };
    let mut timer = tokio::time::interval(Duration::from_millis(50));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut fills_open = true;
    let exit = loop {
        l.drain(&mut fill_rx);
        let (tick, book) = (*tick_rx.borrow_and_update(), *book_rx.borrow_and_update());
        if let Some(exit) = l.step(tick, book).await {
            break exit;
        }
        tokio::select! {
            biased;
            f = fill_rx.recv(), if fills_open => match f {
                Some(f) => l.fills.on_fill(f),
                None => fills_open = false,
            },
            r = tick_rx.changed() => if r.is_err() { break Exit::FeedClosed },
            r = book_rx.changed() => if r.is_err() { break Exit::FeedClosed },
            _ = timer.tick() => {}
        }
        if !fills_open {
            break Exit::FeedClosed;
        }
    };
    for _ in 0..4 {
        if l.active.is_none() {
            break;
        }
        l.cancel_active(&format!("loop ended: {:?}", exit)).await;
        if l.active.is_some() {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }
    l.out.unconfirmed = l.active.as_ref().map(|a| a.order_id.clone());
    if let Some(id) = l.unreconciled.clone() {
        let _ = l.reconcile(&id).await;
    }
    l.drain(&mut fill_rx);
    let (cost, fees) = l.fills.cost_and_fees();
    l.out.filled_fp = l.fills.total();
    l.out.cost = cost;
    l.out.fees = fees;
    l.out.exit = exit;
    l.out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex;

    #[derive(Default)]
    struct Mock {
        placed: Mutex<Vec<(u32, u32, String)>>,
        cancels: Mutex<Vec<String>>,
        cancel_fails: Mutex<bool>,
        status: Mutex<HashMap<String, OrderStatus>>,
        cross: Mutex<bool>,
        /// Sent on the fill channel while a cancel is in flight: a late fill.
        late_fill: Mutex<Option<(mpsc::Sender<FillEvent>, FillEvent)>>,
    }

    impl KalshiClient for Mock {
        async fn place_post_only_limit(&self, _t: &str, _s: Side, price_cents: u32, count_fp: u32, coid: &str) -> Result<Option<String>, String> {
            if *self.cross.lock().unwrap() {
                return Ok(None);
            }
            let mut p = self.placed.lock().unwrap();
            let id = format!("o{}", p.len() + 1);
            p.push((price_cents, count_fp, coid.to_string()));
            self.status.lock().unwrap().insert(id.clone(), OrderStatus { filled_fp: 0, resting: true });
            Ok(Some(id))
        }
        async fn cancel_order(&self, _t: &str, order_id: &str) -> Result<(), String> {
            self.cancels.lock().unwrap().push(order_id.to_string());
            let late = self.late_fill.lock().unwrap().take();
            if let Some((tx, f)) = late {
                tx.try_send(f).unwrap();
            }
            if *self.cancel_fails.lock().unwrap() {
                if let Some(s) = self.status.lock().unwrap().get_mut(order_id) {
                    s.resting = false;
                }
                return Err("404 not_found".into());
            }
            if let Some(s) = self.status.lock().unwrap().get_mut(order_id) {
                s.resting = false;
            }
            Ok(())
        }
        async fn fetch_order_filled_count(&self, order_id: &str) -> Result<OrderStatus, String> {
            self.status.lock().unwrap().get(order_id).copied().ok_or_else(|| "no such order".into())
        }
    }

    const STRIKE: f64 = 100_000.0;

    fn tick(spot: f64) -> MarketTick {
        MarketTick { spot, brti_avg_60s: Some(spot), sigma_1m: Some(20.0), at: Instant::now() }
    }

    fn book(bid: u32, ask: u32) -> OrderBookTop {
        OrderBookTop { yes_bid_cents: Some(bid), yes_ask_cents: Some(ask) }
    }

    fn params(target: u32) -> MakerParams {
        MakerParams { ticker: "KXBTC15M-T".into(), side: Side::Yes, strike: STRIKE, deadline: Instant::now() + Duration::from_secs(300), target_contracts: target, tag: "learn".into() }
    }

    fn calm() -> MakerConfig {
        MakerConfig { max_feed_age_ms: 60_000, ..MakerConfig::default() }
    }

    fn fill(order: &str, count_fp: u32, price: f64) -> FillEvent {
        FillEvent { order_id: order.into(), count_fp, price, fee: 0.0 }
    }

    async fn settle() {
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(Duration::from_millis(60)).await;
    }

    #[test]
    fn cushion_scales_with_volatility_and_time_left() {
        let c = MakerConfig::default();
        assert_eq!(c.cushion(1.0, 600.0), 25.0);
        assert!((c.cushion(20.0, 240.0) - 1.5 * 20.0 * 2.0).abs() < 1e-9);
        assert!((c.cushion(40.0, 1.0) - 1.5 * 40.0 * 0.5).abs() < 1e-9);
    }

    #[tokio::test(start_paused = true)]
    async fn safety_caps_the_price_and_refuses_stale_or_close_quotes() {
        let c = MakerConfig::default();
        let now = Instant::now();
        assert_eq!(evaluate_safety(&c, &tick(STRIKE + 200.0), &book(80, 85), STRIKE, Side::Yes, 300.0, now), Ok(84));
        assert_eq!(evaluate_safety(&c, &tick(STRIKE + 200.0), &book(96, 97), STRIKE, Side::Yes, 300.0, now), Ok(92));
        let five = MakerConfig { bid_offset_cents: 5, ..c };
        assert_eq!(evaluate_safety(&five, &tick(STRIKE + 200.0), &book(80, 85), STRIKE, Side::Yes, 300.0, now), Ok(80));
        assert_eq!(evaluate_safety(&five, &tick(STRIKE - 200.0), &book(15, 20), STRIKE, Side::No, 300.0, now), Ok(80));
        assert_eq!(evaluate_safety(&five, &tick(STRIKE + 200.0), &book(1, 3), STRIKE, Side::Yes, 300.0, now), Err(Unsafe::PriceTooLow));
        assert_eq!(evaluate_safety(&c, &tick(STRIKE - 200.0), &book(15, 20), STRIKE, Side::No, 300.0, now), Ok(84));
        assert_eq!(evaluate_safety(&c, &tick(STRIKE + 200.0), &book(80, 85), STRIKE, Side::Yes, 15.0, now), Err(Unsafe::FinalLockout));
        assert_eq!(evaluate_safety(&c, &tick(STRIKE + 30.0), &book(80, 85), STRIKE, Side::Yes, 300.0, now), Err(Unsafe::InsideCushion));
        let mut t = tick(STRIKE + 200.0);
        t.brti_avg_60s = Some(STRIKE - 1.0);
        assert_eq!(evaluate_safety(&c, &t, &book(80, 85), STRIKE, Side::Yes, 300.0, now), Err(Unsafe::BrtiWrongSide));
        let old = tick(STRIKE + 200.0);
        tokio::time::advance(Duration::from_millis(401)).await;
        assert_eq!(evaluate_safety(&c, &old, &book(80, 85), STRIKE, Side::Yes, 300.0, Instant::now()), Err(Unsafe::StaleFeed));
    }

    #[test]
    fn reads_kalshi_fill_messages_and_post_only_crosses() {
        let yes = json!({ "type": "fill", "msg": { "order_id": "a", "count_fp": "3.50", "yes_price_dollars": "0.8400", "outcome_side": "yes", "fee_cost": "0.0000" } });
        assert_eq!(fill_event_from_ws(&yes), Some(FillEvent { order_id: "a".into(), count_fp: 350, price: 0.84, fee: 0.0 }));
        let no = json!({ "type": "fill", "msg": { "order_id": "b", "count_fp": "1.00", "yes_price_dollars": "0.2000", "side": "no", "action": "sell", "outcome_side": "no" } });
        assert!((fill_event_from_ws(&no).unwrap().price - 0.80).abs() < 1e-9);
        assert!(is_post_only_cross(400, &json!({ "error": { "code": "invalid_order", "message": "invalid order", "details": "post only cross" } })));
        assert!(!is_post_only_cross(400, &json!({ "error": { "code": "invalid_order", "details": "bad price" } })));
        assert!(!is_post_only_cross(409, &json!({ "error": { "code": "order_already_exists" } })));
        assert_ne!(fresh_uuid(), fresh_uuid());
        assert_eq!(fresh_uuid().len(), 36);
    }

    #[tokio::test(start_paused = true)]
    async fn a_cushion_breach_cancels_the_resting_order_at_once() {
        let mock = std::sync::Arc::new(Mock::default());
        let (tick_tx, tick_rx) = watch::channel(tick(STRIKE + 200.0));
        let (_book_tx, book_rx) = watch::channel(book(80, 85));
        let (_fill_tx, fill_rx) = mpsc::channel(16);
        let m = mock.clone();
        let task = tokio::spawn(async move { run_maker_loop(&*m, MakerConfig::default(), params(10), tick_rx, book_rx, fill_rx).await });
        settle().await;
        assert_eq!(mock.placed.lock().unwrap().clone().into_iter().map(|p| (p.0, p.1)).collect::<Vec<_>>(), vec![(84, 1000)]);
        tick_tx.send(tick(STRIKE + 10.0)).unwrap();
        settle().await;
        assert_eq!(*mock.cancels.lock().unwrap(), vec!["o1".to_string()]);
        assert_eq!(mock.placed.lock().unwrap().len(), 1, "no new quote inside the cushion");
        drop(tick_tx);
        let out = task.await.unwrap();
        assert_eq!(out.exit, Exit::FeedClosed);
        assert_eq!(out.filled_fp, 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_partial_fill_shrinks_the_replacement_order() {
        let mock = std::sync::Arc::new(Mock::default());
        let (tick_tx, tick_rx) = watch::channel(tick(STRIKE + 200.0));
        let (book_tx, book_rx) = watch::channel(book(80, 85));
        let (fill_tx, fill_rx) = mpsc::channel(16);
        let m = mock.clone();
        let task = tokio::spawn(async move { run_maker_loop(&*m, calm(), params(10), tick_rx, book_rx, fill_rx).await });
        settle().await;
        fill_tx.send(fill("o1", 400, 0.84)).await.unwrap();
        mock.status.lock().unwrap().insert("o1".into(), OrderStatus { filled_fp: 400, resting: true });
        tokio::time::sleep(Duration::from_millis(400)).await;
        let _ = tick_tx.send(tick(STRIKE + 200.0));
        book_tx.send(book(82, 87)).unwrap();
        settle().await;
        let placed: Vec<(u32, u32)> = mock.placed.lock().unwrap().iter().map(|p| (p.0, p.1)).collect();
        assert_eq!(placed, vec![(84, 1000), (86, 600)]);
        fill_tx.send(fill("o2", 600, 0.86)).await.unwrap();
        let out = task.await.unwrap();
        assert_eq!(out.exit, Exit::Filled);
        assert_eq!(out.filled_fp, 1000);
        assert!((out.cost - (4.0 * 0.84 + 6.0 * 0.86)).abs() < 1e-9);
        assert_eq!(out.requotes, 1);
        let coids: Vec<String> = mock.placed.lock().unwrap().iter().map(|p| p.2.clone()).collect();
        assert_ne!(coids[0], coids[1]);
        assert!(coids.iter().all(|c| c.starts_with("learn-KXBTC15M-T-")));
    }

    #[tokio::test(start_paused = true)]
    async fn a_late_fill_during_a_failed_cancel_is_not_bought_twice() {
        let mock = std::sync::Arc::new(Mock::default());
        let (tick_tx, tick_rx) = watch::channel(tick(STRIKE + 200.0));
        let (book_tx, book_rx) = watch::channel(book(80, 85));
        let (fill_tx, fill_rx) = mpsc::channel(16);
        let m = mock.clone();
        let task = tokio::spawn(async move { run_maker_loop(&*m, calm(), params(10), tick_rx, book_rx, fill_rx).await });
        settle().await;
        // The whole order fills while the cancel is on its way: the cancel fails (404) and the fill arrives late.
        *mock.cancel_fails.lock().unwrap() = true;
        *mock.late_fill.lock().unwrap() = Some((fill_tx.clone(), fill("o1", 1000, 0.84)));
        mock.status.lock().unwrap().insert("o1".into(), OrderStatus { filled_fp: 1000, resting: true });
        tokio::time::sleep(Duration::from_millis(400)).await;
        let _ = tick_tx.send(tick(STRIKE + 200.0));
        book_tx.send(book(82, 87)).unwrap();
        let out = task.await.unwrap();
        assert_eq!(mock.placed.lock().unwrap().len(), 1, "no replacement after the order filled");
        assert_eq!(out.exit, Exit::Filled);
        assert_eq!(out.filled_fp, 1000, "the REST count and the late WebSocket fill are the same contracts");
        assert!((out.cost - 8.4).abs() < 1e-9);
    }

    #[tokio::test(start_paused = true)]
    async fn a_crossing_quote_is_a_no_op_and_the_lockout_ends_the_loop() {
        let mock = std::sync::Arc::new(Mock::default());
        *mock.cross.lock().unwrap() = true;
        let (_tick_tx, tick_rx) = watch::channel(tick(STRIKE + 200.0));
        let (_book_tx, book_rx) = watch::channel(book(80, 85));
        let (_fill_tx, fill_rx) = mpsc::channel(16);
        let mut p = params(10);
        p.deadline = Instant::now() + Duration::from_secs(16);
        let out = run_maker_loop(&*mock, calm(), p, tick_rx, book_rx, fill_rx).await;
        assert_eq!(out.exit, Exit::Lockout);
        assert!(out.orders.is_empty());
    }
}
