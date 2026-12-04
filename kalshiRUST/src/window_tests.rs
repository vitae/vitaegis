//! The window loop and the main loop's cycle, driven by a script instead of the network: a list of
//! Kalshi text frames, one-second ticks and BTC ticks, each with its time, a counting exchange, and a
//! trade book and balance the test sets up.
use super::order_tests::{mock_exchange, scratch_file, Answer, Requests};
use super::*;
use kalshi_btc_bot::rules::builtin_fav_rules;
use kalshi_btc_bot::shadow::Signal;
use std::cell::Cell;

thread_local! {
    static NOW_MS: Cell<i64> = const { Cell::new(0) };
}

fn script_clock() -> chrono::DateTime<chrono::Utc> {
    chrono::DateTime::from_timestamp_millis(NOW_MS.with(Cell::get)).unwrap()
}

fn set_clock(ms: i64) {
    NOW_MS.with(|c| c.set(ms));
}

#[derive(Clone)]
enum Step {
    Text(String),
    Tick,
    Spot(f64),
    Fail,
}

type Steps = Vec<(i64, Step)>;

struct Script {
    steps: VecDeque<(i64, Step)>,
    spot: f64,
}

impl Events for Script {
    async fn next(&mut self) -> Result<Option<Event>, Box<dyn std::error::Error>> {
        tokio::task::yield_now().await;
        let Some((at, step)) = self.steps.pop_front() else { return Ok(None) };
        set_clock(at);
        Ok(Some(match step {
            Step::Text(txt) => Event::Quote(txt),
            Step::Tick => Event::Tick,
            Step::Spot(p) => {
                self.spot = p;
                Event::Spot
            }
            Step::Fail => return Err("scripted stream error".into()),
        }))
    }

    fn spot(&self) -> f64 {
        self.spot
    }
}

#[derive(Default)]
struct ScriptVenue {
    windows: VecDeque<(String, i64, Steps)>,
}

impl Venue for ScriptVenue {
    type Events = Script;

    async fn discover(&mut self, _ctx: &Ctx) -> Result<Option<(String, f64, i64)>, Box<dyn std::error::Error>> {
        tokio::task::yield_now().await;
        Ok(self.windows.front().map(|(ticker, close_ts, _)| (ticker.clone(), STRIKE, *close_ts)))
    }

    async fn connect(&mut self, _ctx: &Ctx, ticker: &str) -> Result<Script, Box<dyn std::error::Error>> {
        let (name, _, steps) = self.windows.pop_front().unwrap();
        assert_eq!(name, ticker);
        Ok(Script { steps: steps.into(), spot: SPOT })
    }
}

/// What the fake exchange was asked: every order's client id, and the script time of every balance read.
#[derive(Default)]
struct Calls {
    orders: std::sync::Mutex<Vec<String>>,
    balance_reads: std::sync::Mutex<Vec<i64>>,
    balance: std::sync::Mutex<f64>,
    balance_fails: AtomicBool,
    actors_started: AtomicI64,
}

struct CountingExchange(Arc<Calls>);

impl Exchange for CountingExchange {
    fn order<'a>(&'a self, _ctx: &'a Ctx, _ticker: &'a str, _side: Side, _cost: f64, count: u32, client_order_id: &'a str) -> Reply<'a, Fill> {
        self.0.orders.lock().unwrap().push(client_order_id.to_string());
        Box::pin(async move { Ok(Fill { order_id: "counted".to_string(), filled: count as f64, average_price: None, fee_per_contract: None }) })
    }

    fn balance<'a>(&'a self, _ctx: &'a Ctx) -> Reply<'a, f64> {
        self.0.balance_reads.lock().unwrap().push(NOW_MS.with(Cell::get));
        let answer = if self.0.balance_fails.load(Ordering::Relaxed) { Err("scripted balance error".to_string()) } else { Ok(*self.0.balance.lock().unwrap()) };
        Box::pin(async move { answer })
    }
}

const STRIKE: f64 = 91_250.0;
const SPOT: f64 = 91_300.0;
/// Closes at 07:15 UTC, outside the hours the built-in rules skip. The year is 2096, so the trade
/// book never asks for a settlement.
const CLOSE_A: i64 = 4_000_000_500;
const CLOSE_B: i64 = CLOSE_A + 900;
const TICKER_A: &str = "KXBTC15M-SCRIPT-A";
const TICKER_B: &str = "KXBTC15M-SCRIPT-B";

struct Setup {
    live: bool,
    balance: f64,
    paper: bool,
    book: Vec<Trade>,
    bot_limit: usize,
    supa: Option<Supa>,
}

impl Setup {
    fn new(live: bool) -> Self {
        Self { live, balance: 100.0, paper: true, book: Vec::new(), bot_limit: usize::MAX, supa: None }
    }
}

struct Bot {
    ctx: Arc<Ctx>,
    calls: Arc<Calls>,
    shadow_file: String,
    trades_file: String,
}

fn four_rules() -> Vec<kalshi_btc_bot::rules::FavRule> {
    let (extra, problems) = shadow::parse_extra_rules("wide:0.60:0.99:0:0");
    assert!(problems.is_empty());
    builtin_fav_rules().into_iter().chain(extra).collect()
}

fn bot(setup: Setup) -> Bot {
    let calls = Arc::new(Calls::default());
    *calls.balance.lock().unwrap() = setup.balance;
    let shadow_file = scratch_file("shadow_trades.jsonl");
    let trades_file = scratch_file("trades.jsonl");
    let mut book = TradeBook::load(&trades_file, setup.bot_limit, 0);
    book.trades = setup.book;
    let mut strikes = Strikes::default();
    for close_ts in [CLOSE_A, CLOSE_B, CLOSE_B + 900] {
        strikes.push(close_ts - TREND_SECS, STRIKE - 100.0);
    }
    let started = calls.clone();
    let ctx = Arc::new(Ctx {
        client: http_client().unwrap(),
        rest_base: "http://127.0.0.1:9/unused",
        ws_host: "127.0.0.1",
        live: AtomicBool::new(setup.live),
        api_key_id: "unused".to_string(),
        pem_path: "unused".to_string(),
        supa: setup.supa,
        vol: vol::shared(),
        mode: Arc::new(std::sync::Mutex::new("NORMAL".to_string())),
        book: Arc::new(Mutex::new(book)),
        momentum_weight: 0.3,
        model_weight: 0.15,
        brti: settle::shared(),
        settle_noise_dollars: 4.0,
        analytics_veto: true,
        bankroll_dollars: std::sync::Mutex::new(100.0),
        daily_loss_limit: 10.0,
        total_loss_limit: 30.0,
        stake_fraction: 0.15,
        balance: std::sync::Mutex::new(0.0),
        strikes: std::sync::Mutex::new(strikes),
        clock: script_clock,
        exchange: Box::new(CountingExchange(calls.clone())),
        shadow: if setup.paper { Shadow::new(four_rules(), "testbuild", &shadow_file) } else { Shadow::off() },
        waiting: AtomicBool::new(false),
        last_deposit_check: AtomicI64::new(0),
        actors: std::sync::Mutex::new(Some(Box::new(move |_ctx: Arc<Ctx>| {
            started.actors_started.fetch_add(1, Ordering::Relaxed);
        }))),
        trace: Default::default(),
    });
    Bot { ctx, calls, shadow_file, trades_file }
}

impl Bot {
    fn signals(&self) -> Vec<Signal> {
        self.ctx.shadow.flush();
        fs::read_to_string(&self.shadow_file).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    fn orders(&self) -> Vec<String> {
        self.calls.orders.lock().unwrap().clone()
    }

    fn trace(&self) -> Trace {
        self.ctx.trace.lock().unwrap().clone()
    }

    async fn entries(&self, ticker: &str) -> Vec<Trade> {
        self.ctx.book.lock().await.trades.iter().filter(|t| t.ticker == ticker).cloned().collect()
    }

    /// One turn of the main loop on one scripted window.
    async fn cycle(&self, cycle: &mut Cycle, ticker: &str, close_ts: i64, steps: Steps) {
        let first = steps.first().map_or(close_ts * 1000, |(at, _)| *at);
        set_clock(first - 2000);
        let mut venue = ScriptVenue { windows: [(ticker.to_string(), close_ts, steps)].into() };
        run_cycle(&self.ctx, cycle, &mut venue).await;
        assert!(venue.windows.is_empty(), "the window was not entered");
    }
}

fn open_ms(close_ts: i64) -> i64 {
    (close_ts - 900) * 1000
}

fn msg(market: &str, bid: Option<&str>, ask: Option<&str>) -> Step {
    let mut m = json!({ "market_ticker": market, "price_dollars": "0.5000" });
    if let Some(bid) = bid {
        m["yes_bid_dollars"] = json!(bid);
    }
    if let Some(ask) = ask {
        m["yes_ask_dollars"] = json!(ask);
    }
    Step::Text(json!({ "type": "ticker", "sid": 1, "msg": m }).to_string())
}

/// A whole window: a tick every second from the open to the close, plus `extra` at milliseconds after
/// the open. A tick and a message at the same millisecond keep that order.
fn window(close_ts: i64, extra: Vec<(i64, Step)>) -> Steps {
    let open = open_ms(close_ts);
    let mut steps: Steps = (0..=900).map(|s| (open + s * 1000, Step::Tick)).collect();
    steps.extend(extra.into_iter().map(|(after, step)| (open + after, step)));
    steps.sort_by_key(|(at, _)| *at);
    steps
}

/// YES at 3c/4c from the open, so NO asks 97c and all four paper rules fire on the first message; then
/// YES jumps to 70c/71c with 330 s left, which the live rule buys at its 300 s check.
fn sharp_window(ticker: &str, close_ts: i64) -> Steps {
    window(close_ts, vec![(300, msg(ticker, Some("0.0300"), Some("0.0400"))), (120_400, Step::Spot(SPOT + 5.0)), (570_300, msg(ticker, Some("0.7000"), Some("0.7100")))])
}

/// The same start with no jump: the paper rules fire, the live rule has nothing to buy.
fn quiet_window(ticker: &str, close_ts: i64) -> Steps {
    window(close_ts, (0..90).map(|i| (300 + i * 10_000, msg(ticker, Some("0.0300"), Some("0.0400")))).collect())
}

fn settled(mode: &str, placed_ts: i64, pnl: f64) -> Trade {
    serde_json::from_value(json!({
        "mode": mode, "source": "bot", "ticker": "KXBTC15M-OLD", "side": "yes", "price": 0.7, "count": 6, "cost": 4.2, "fee": 0.09,
        "model_prob": 0.7, "spot": 1.0, "strike": 1.0, "placed_ts": placed_ts, "close_ts": placed_ts + 60, "result": "no", "pnl": pnl
    }))
    .unwrap()
}

fn rule_names(signals: &[Signal]) -> Vec<&str> {
    signals.iter().map(|s| s.rule.as_str()).collect()
}

const ALL_FOUR: [&str; 4] = ["early_fav", "early_fav_allhours", "early_fav_93", "wide"];

#[tokio::test]
async fn a_quote_in_band_for_one_message_between_two_ticks_fires_in_the_window_loop() {
    let b = bot(Setup::new(false));
    let steps = window(CLOSE_A, vec![
        (100, msg(TICKER_A, Some("0.5000"), Some("0.5100"))),
        (100_300, msg(TICKER_A, Some("0.9610"), Some("0.9620"))),
        (100_600, msg(TICKER_A, Some("0.5000"), Some("0.5100"))),
    ]);
    b.cycle(&mut Cycle::new(), TICKER_A, CLOSE_A, steps).await;
    let signals = b.signals();
    assert_eq!(rule_names(&signals), ALL_FOUR);
    for s in &signals {
        assert_eq!((s.ticker.as_str(), s.side.as_str(), s.ask, s.yes_bid, s.yes_ask), (TICKER_A, "yes", 0.962, 0.961, 0.962));
        assert_eq!((s.signal_ms, s.s_left, s.quote_age_ms), (open_ms(CLOSE_A) + 100_300, 799.7, 0));
        assert_eq!((s.spot, s.strike, s.close_ts, s.build.as_str()), (SPOT, STRIKE, CLOSE_A, "testbuild"));
    }
    // The live rule sampled once a second and never saw the in-band quote: every sample is the 50.5c mid.
    let trace = b.trace();
    assert!(trace.samples.len() >= 899 && trace.samples.iter().all(|(_, mid)| (*mid - 0.505).abs() < 1e-9), "{:?}", &trace.samples[..3]);
}

#[tokio::test]
async fn a_stream_error_and_re_entry_for_the_same_ticker_fires_no_rule_twice() {
    let b = bot(Setup::new(false));
    let open = open_ms(CLOSE_A);
    let in_band = || msg(TICKER_A, Some("0.9610"), Some("0.9620"));
    let mut cycle = Cycle::new();
    b.cycle(&mut cycle, TICKER_A, CLOSE_A, vec![(open, Step::Tick), (open + 300, in_band()), (open + 1000, Step::Tick), (open + 1500, Step::Fail)]).await;
    assert_eq!(rule_names(&b.signals()), ALL_FOUR, "the signals before the stream error");

    let mut again: Steps = (4..30).map(|s| (open + s * 1000, Step::Tick)).collect();
    again.extend([(open + 4300, in_band()), (open + 9300, in_band())]);
    again.sort_by_key(|(at, _)| *at);
    b.cycle(&mut cycle, TICKER_A, CLOSE_A, again).await;
    assert_eq!(b.signals().len(), 4, "the same ticker entered again: no second signal");

    b.cycle(&mut cycle, TICKER_B, CLOSE_B, vec![(open_ms(CLOSE_B), Step::Tick), (open_ms(CLOSE_B) + 300, msg(TICKER_B, Some("0.9610"), Some("0.9620")))]).await;
    let signals = b.signals();
    assert_eq!(signals.len(), 8, "a new ticker fires again");
    assert!(signals[4..].iter().all(|s| s.ticker == TICKER_B));
}

#[tokio::test]
async fn a_new_window_never_uses_a_quote_of_the_previous_window_or_of_another_ticker() {
    let b = bot(Setup::new(false));
    let mut cycle = Cycle::new();
    let in_band = |market: &str| msg(market, Some("0.9610"), Some("0.9620"));
    // The previous window ends in band.
    b.cycle(&mut cycle, TICKER_A, CLOSE_A, window(CLOSE_A, vec![(300, in_band(TICKER_A)), (898_300, in_band(TICKER_A))])).await;
    assert_eq!(rule_names(&b.signals()), ALL_FOUR);

    let steps = window(CLOSE_B, vec![
        (5_300, msg(TICKER_B, Some("0.5000"), Some("0.5100"))),
        (6_300, in_band(TICKER_A)),
        (7_300, in_band("KXBTC15M-SOMETHING-ELSE")),
        (8_300, in_band(TICKER_B)),
    ]);
    b.cycle(&mut cycle, TICKER_B, CLOSE_B, steps).await;
    let signals = b.signals();
    assert_eq!(signals.len(), 8);
    for s in &signals[4..] {
        assert_eq!((s.ticker.as_str(), s.signal_ms, s.s_left), (TICKER_B, open_ms(CLOSE_B) + 8_300, 891.7), "{:?}", s);
    }
}

#[tokio::test]
async fn a_one_sided_message_fires_nothing_although_the_merged_quote_is_in_band() {
    let b = bot(Setup::new(false));
    let steps = window(CLOSE_A, vec![
        (1_300, msg(TICKER_A, Some("0.9550"), Some("0.9990"))),
        (2_300, msg(TICKER_A, None, Some("0.9600"))),
        (3_300, msg(TICKER_A, Some("0.0000"), Some("0.9600"))),
        (4_300, msg(TICKER_A, Some("0.9550"), Some("1.0000"))),
        (5_300, msg(TICKER_A, Some("0.9550"), None)),
        (6_300, msg(TICKER_A, Some("0.9550"), Some("0.9600"))),
    ]);
    b.cycle(&mut Cycle::new(), TICKER_A, CLOSE_A, steps).await;
    let signals = b.signals();
    assert_eq!(rule_names(&signals), ALL_FOUR);
    for s in &signals {
        assert_eq!((s.signal_ms, s.yes_bid, s.yes_ask, s.ask), (open_ms(CLOSE_A) + 6_300, 0.955, 0.96, 0.96), "{:?}", s);
    }
    // What the live rule saw is what it saw before: the merged 95.5c/96c from the tick after the ask-only message.
    let open_s = CLOSE_A - 900;
    let trace = b.trace();
    let mid_at = |sec: i64| trace.samples.iter().find(|(t, _)| *t == open_s + sec).map(|(_, mid)| *mid).unwrap();
    assert!((mid_at(2) - 0.977).abs() < 1e-9);
    for sec in 3..=7 {
        assert!((mid_at(sec) - 0.9575).abs() < 1e-9, "second {}: {}", sec, mid_at(sec));
    }
}

#[tokio::test]
async fn paper_rules_never_call_the_order_sender_with_the_live_flag_on_or_off() {
    for live in [false, true] {
        let b = bot(Setup::new(live));
        start_up(&b.ctx).await;
        b.cycle(&mut Cycle::new(), TICKER_A, CLOSE_A, quiet_window(TICKER_A, CLOSE_A)).await;
        let signals = b.signals();
        assert_eq!(rule_names(&signals), ALL_FOUR, "live {}", live);
        assert_eq!(b.orders().len(), 0, "live {}: order-sender calls while four paper rules fired", live);
        assert!(b.entries(TICKER_A).await.is_empty(), "live {}: a paper rule reached the trade book", live);
        assert!(!std::path::Path::new(&b.trades_file).exists(), "live {}: trades.jsonl was written", live);
        println!("live flag {}: {} paper signals ({}), {} order-sender calls", live, signals.len(), rule_names(&signals).join(", "), b.orders().len());

        // The counter does count: in a window where the live rule trades, the only call is the live rule's.
        b.cycle(&mut Cycle::new(), TICKER_B, CLOSE_B, sharp_window(TICKER_B, CLOSE_B)).await;
        assert_eq!(b.signals().len(), 8);
        let orders = b.orders();
        assert_eq!(orders.len(), usize::from(live), "live {}", live);
        assert!(orders.iter().all(|id| id.starts_with("sharp-KXBTC15M-SCRIPT-B-")), "{:?}", orders);
        assert_eq!(b.entries(TICKER_B).await.len(), 1);
    }
}

/// A window with messages between the ticks at changing prices, one-sided messages and BTC ticks.
fn busy_window(ticker: &str, close_ts: i64) -> Steps {
    let mut extra = Vec::new();
    let mut seed = 12345u64;
    let mut next = move || {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (seed >> 33) as i64
    };
    for sec in 0..900i64 {
        // The favourite's ask drifts between 90c and 99c early on, then the price moves across the board.
        let cents = if sec < 500 { 900 + next() % 95 } else { 300 + (sec - 500) + next() % 40 };
        let (bid, ask) = (format!("{:.4}", (cents - 5) as f64 / 1000.0), format!("{:.4}", cents as f64 / 1000.0));
        extra.push((sec * 1000 + 137, msg(ticker, Some(&bid), Some(&ask))));
        match next() % 4 {
            0 => extra.push((sec * 1000 + 613, msg(ticker, None, Some(&ask)))),
            1 => extra.push((sec * 1000 + 613, msg(ticker, Some(&bid), None))),
            2 => extra.push((sec * 1000 + 450, Step::Spot(SPOT + (next() % 50) as f64))),
            _ => {}
        }
    }
    window(close_ts, extra)
}

async fn live_rule_view(paper: bool, ticker: &str, close_ts: i64, steps: Steps) -> (Trace, Vec<serde_json::Value>, Vec<String>, usize) {
    let b = bot(Setup { paper, ..Setup::new(true) });
    start_up(&b.ctx).await;
    b.cycle(&mut Cycle::new(), ticker, close_ts, steps).await;
    let entries = b.entries(ticker).await.iter().map(|t| serde_json::to_value(t).unwrap()).collect();
    (b.trace(), entries, b.orders(), b.signals().len())
}

#[tokio::test]
async fn the_live_rule_sees_the_same_samples_checks_and_outcomes_with_paper_rules_on_and_off() {
    let no_trade = window(CLOSE_A, vec![(300, msg(TICKER_A, Some("0.5000"), Some("0.5100"))), (570_300, msg(TICKER_A, Some("0.6000"), Some("0.6100")))]);
    let cases = [
        ("a live-rule trade", sharp_window(TICKER_A, CLOSE_A), true),
        ("no live-rule trade", no_trade, false),
        ("messages between ticks", busy_window(TICKER_A, CLOSE_A), false),
    ];
    for (name, steps, trades) in cases {
        let (on, on_entries, on_orders, on_signals) = live_rule_view(true, TICKER_A, CLOSE_A, steps.clone()).await;
        let (off, off_entries, off_orders, off_signals) = live_rule_view(false, TICKER_A, CLOSE_A, steps).await;
        assert!(on_signals > 0, "{}: the paper rules never fired, so the comparison would prove nothing", name);
        assert_eq!(off_signals, 0, "{}", name);
        assert!(on.samples.len() >= 899 && !on.checks.is_empty(), "{}: {} samples, {} checks", name, on.samples.len(), on.checks.len());
        assert_eq!(on.samples, off.samples, "{}: price samples", name);
        assert_eq!(on.checks, off.checks, "{}: check times and outcomes", name);
        assert_eq!(on_entries, off_entries, "{}: trades", name);
        assert_eq!(on_orders, off_orders, "{}: orders", name);
        assert_eq!(on_orders.len(), usize::from(trades), "{}", name);
        assert_eq!(on.checks.iter().any(|(_, _, outcome)| outcome.starts_with("Trade")), trades, "{}: {:?}", name, on.checks);
        println!(
            "{}: {} samples, checks at {:?} s left ({}), {} trade(s), {} paper signals with paper on: identical with paper off",
            name, on.samples.len(), on.checks.iter().map(|c| c.1).collect::<Vec<_>>(),
            on.checks.iter().map(|c| c.2.split([' ', '{']).next().unwrap_or("")).collect::<Vec<_>>().join(", "), on_entries.len(), on_signals
        );
    }
}

async fn posted_rows(requests: &Requests, at_least: usize) -> Vec<serde_json::Value> {
    for _ in 0..40 {
        if requests.lock().unwrap().len() >= at_least {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    requests.lock().unwrap().iter().filter(|r| r.method == "POST" && r.path.ends_with("/rest/v1/kalshirust_events")).map(|r| serde_json::from_slice(&r.body).unwrap()).collect()
}

/// The control: in the normal state the scripted window's sharp rise is traded, once.
#[tokio::test]
async fn in_the_normal_state_the_scripted_sharp_rise_is_one_entry() {
    for live in [true, false] {
        let b = bot(Setup::new(live));
        start_up(&b.ctx).await;
        assert!(!b.ctx.waiting());
        assert_eq!(b.calls.actors_started.load(Ordering::Relaxed), 1, "the acting tasks start at start-up");
        b.cycle(&mut Cycle::new(), TICKER_A, CLOSE_A, sharp_window(TICKER_A, CLOSE_A)).await;
        let entries = b.entries(TICKER_A).await;
        assert_eq!(entries.len(), 1, "live {}", live);
        assert_eq!((entries[0].mode.as_str(), entries[0].side.as_str(), entries[0].count), (if live { "LIVE-NORMAL" } else { "PAPER-NORMAL" }, "yes", if live { 6 } else { 7 }));
        assert_eq!(b.orders().len(), usize::from(live));
        assert_eq!(rule_names(&b.signals()), ALL_FOUR);
        assert_eq!(b.trace().checks.len(), 1);
        assert!(b.trace().checks[0].2.starts_with("Trade"), "{:?}", b.trace().checks);
    }
}

#[tokio::test]
async fn a_live_bot_waiting_for_a_deposit_runs_the_paper_rules_and_nothing_else() {
    let (base, requests) = mock_exchange(Answer::Json(201, "")).await;
    let b = bot(Setup { balance: 3.0, supa: Some(Supa::at(&http_client().unwrap(), base, "test-key")), ..Setup::new(true) });
    set_clock(open_ms(CLOSE_A) - 2000);
    start_up(&b.ctx).await;
    assert!(b.ctx.waiting() && b.ctx.is_live());
    assert_eq!(b.calls.actors_started.load(Ordering::Relaxed), 0, "sniper, UFC copy, exchange check and heartbeat must not start");

    let mut cycle = Cycle::new();
    b.cycle(&mut cycle, TICKER_A, CLOSE_A, sharp_window(TICKER_A, CLOSE_A)).await;
    assert_eq!(rule_names(&b.signals()), ALL_FOUR, "the window was entered and the paper rules evaluated");
    assert!(b.entries(TICKER_A).await.is_empty(), "no live-rule trade of any kind");
    assert_eq!(b.orders().len(), 0);
    assert_eq!(b.trace(), Trace::default(), "the live rule sampled or checked while waiting");
    assert!(!std::path::Path::new(&b.trades_file).exists(), "trades.jsonl was written while waiting");
    assert_eq!(b.calls.actors_started.load(Ordering::Relaxed), 0);
    assert!(b.ctx.waiting());

    let reads = b.calls.balance_reads.lock().unwrap().clone();
    assert!(reads.len() >= 16, "{} balance reads in a 15-minute window", reads.len());
    assert!(reads.windows(2).all(|w| w[1] - w[0] <= 60_000), "a gap above 60 s: {:?}", reads);
    let rows = posted_rows(&requests, reads.len()).await;
    assert_eq!(rows.len(), reads.len(), "one waiting message per balance read and no other row");
    for row in &rows {
        assert_eq!((row["kind"].as_str(), row["source"].as_str(), row["live"].as_bool()), (Some("status"), Some("bot"), Some(true)));
        assert_eq!(row["message"].as_str().unwrap(), "LIVE_TRADING=true but the Kalshi balance is $3.00: waiting for a deposit of $5 or more, checking every 60 s");
    }
    println!("waiting for a deposit: {} paper signals, 0 entries, 0 order-sender calls, {} balance reads, {} status rows (all the waiting message), acting tasks started 0", b.signals().len(), reads.len(), rows.len());

    // The deposit arrives: the next balance read ends the wait, the acting tasks start, the live rule trades.
    *b.calls.balance.lock().unwrap() = 50.0;
    b.cycle(&mut cycle, TICKER_B, CLOSE_B, sharp_window(TICKER_B, CLOSE_B)).await;
    assert!(!b.ctx.waiting());
    assert_eq!(b.calls.actors_started.load(Ordering::Relaxed), 1);
    assert_eq!(*b.ctx.balance.lock().unwrap(), 50.0);
    assert_eq!(b.ctx.bankroll(), 50.0);
    let entries = b.entries(TICKER_B).await;
    assert_eq!((entries.len(), entries[0].mode.as_str()), (1, "LIVE-NORMAL"));
    assert_eq!(b.orders().len(), 1);
    assert_eq!(b.signals().len(), 8);
}

#[tokio::test]
async fn a_balance_that_cannot_be_read_is_a_wait_too() {
    let b = bot(Setup::new(true));
    b.calls.balance_fails.store(true, Ordering::Relaxed);
    set_clock(open_ms(CLOSE_A) - 2000);
    start_up(&b.ctx).await;
    assert!(b.ctx.waiting());
    b.cycle(&mut Cycle::new(), TICKER_A, CLOSE_A, sharp_window(TICKER_A, CLOSE_A)).await;
    assert_eq!(rule_names(&b.signals()), ALL_FOUR);
    assert!(b.entries(TICKER_A).await.is_empty() && b.orders().is_empty());
    assert_eq!(b.calls.actors_started.load(Ordering::Relaxed), 0);
    assert!(b.calls.balance_reads.lock().unwrap().len() >= 16);
}

#[tokio::test]
async fn after_the_total_loss_stop_the_live_rule_trades_on_paper_only() {
    // Tripped before start-up: the bot starts as paper, as before.
    let b = bot(Setup { book: vec![settled("LIVE-NORMAL", 1, -31.0)], ..Setup::new(true) });
    start_up(&b.ctx).await;
    assert!(!b.ctx.is_live() && !b.ctx.waiting());
    assert!(b.calls.balance_reads.lock().unwrap().is_empty());
    assert_eq!(b.calls.actors_started.load(Ordering::Relaxed), 1);
    b.cycle(&mut Cycle::new(), TICKER_A, CLOSE_A, sharp_window(TICKER_A, CLOSE_A)).await;
    let entries = b.entries(TICKER_A).await;
    assert_eq!((entries.len(), entries[0].mode.as_str(), entries[0].order_id.clone()), (1, "PAPER-NORMAL", None));
    assert_eq!(b.orders().len(), 0);
    assert_eq!(rule_names(&b.signals()), ALL_FOUR);

    // Tripped while running: the next window's check turns the bot to paper.
    let b = bot(Setup::new(true));
    start_up(&b.ctx).await;
    assert!(b.ctx.is_live());
    b.ctx.book.lock().await.trades.push(settled("LIVE-NORMAL", 1, -31.0));
    b.cycle(&mut Cycle::new(), TICKER_A, CLOSE_A, sharp_window(TICKER_A, CLOSE_A)).await;
    assert!(!b.ctx.is_live());
    let entries = b.entries(TICKER_A).await;
    assert_eq!((entries.len(), entries[0].mode.as_str()), (1, "PAPER-NORMAL"));
    assert_eq!(b.orders().len(), 0);
    assert_eq!(rule_names(&b.signals()), ALL_FOUR);
}

#[tokio::test]
async fn after_the_daily_loss_stop_the_live_rule_places_nothing_and_paper_rules_run() {
    let b = bot(Setup { book: vec![settled("LIVE-NORMAL", chrono::Utc::now().timestamp(), -11.0)], ..Setup::new(true) });
    start_up(&b.ctx).await;
    assert!(b.ctx.is_live() && !b.ctx.waiting());
    b.cycle(&mut Cycle::new(), TICKER_A, CLOSE_A, sharp_window(TICKER_A, CLOSE_A)).await;
    assert!(b.ctx.is_live());
    assert!(b.entries(TICKER_A).await.is_empty());
    assert_eq!(b.orders().len(), 0);
    assert!(b.trace().checks[0].2.starts_with("Trade"), "the sharp rise was there to trade: {:?}", b.trace().checks);
    assert_eq!(rule_names(&b.signals()), ALL_FOUR);
}

#[tokio::test]
async fn at_the_paper_trade_limit_the_loop_keeps_entering_windows_and_the_live_rule_records_nothing() {
    for limit in [0usize, 2] {
        let book: Vec<Trade> = (0..limit).map(|_| settled("PAPER-NORMAL", 1, 1.0)).collect();
        let b = bot(Setup { book, bot_limit: limit, ..Setup::new(false) });
        start_up(&b.ctx).await;
        assert!(b.ctx.book.lock().await.is_done());
        let mut cycle = Cycle::new();
        b.cycle(&mut cycle, TICKER_A, CLOSE_A, sharp_window(TICKER_A, CLOSE_A)).await;
        b.cycle(&mut cycle, TICKER_B, CLOSE_B, sharp_window(TICKER_B, CLOSE_B)).await;
        assert_eq!(b.ctx.book.lock().await.trades.len(), limit, "limit {}: a trade was recorded past the limit", limit);
        assert_eq!(b.orders().len(), 0);
        assert!(!std::path::Path::new(&b.trades_file).exists());
        let trace = b.trace();
        assert_eq!(trace.checks.iter().filter(|c| c.2.starts_with("Trade")).count(), 2, "the sharp rise was there in both windows: {:?}", trace.checks);
        let signals = b.signals();
        assert_eq!(signals.len(), 8, "limit {}: paper rules in both windows", limit);
        assert!(signals[..4].iter().all(|s| s.ticker == TICKER_A) && signals[4..].iter().all(|s| s.ticker == TICKER_B));
    }
}
