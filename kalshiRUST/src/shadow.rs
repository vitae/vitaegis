/// Paper rules: the early-favourite family evaluated on every Kalshi quote update and every second,
/// recorded to `shadow_trades.jsonl` and the journal. Nothing here can send an order: this module is
/// handed prices and times only, and holds no client, key or order sender.
use serde::{Deserialize, Serialize};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Sender, SyncSender, TrySendError};
use std::sync::{Mutex, PoisonError};
use std::time::Instant;

use crate::models::Side;
use crate::rules::{builtin_fav_rules, fav_decide, FavCheck, FavOutcome, FavRule, FAV_MAX_S_LEFT};

/// The commit the binary was built from, passed in by the build (the deploy tarball has no .git).
pub const BUILD_COMMIT: &str = match option_env!("KALSHI_BUILD_COMMIT") {
    Some(c) => c,
    None => "unknown",
};
pub const TRADES_FILE: &str = "shadow_trades.jsonl";
/// Every paper trade is sized as this stake.
pub const STAKE_DOLLARS: f64 = 5.0;
pub const FEE_RATE: f64 = 0.07;
pub const PLUS1_CENT: f64 = 0.01;
pub const PLUS1_CAP: f64 = 0.99;
/// Bounds on an extra rule's band.
pub const EXTRA_MIN_LO: f64 = 0.5;
pub const EXTRA_MAX_HI: f64 = 0.99;
/// Signals waiting for the writer; past this they are dropped and counted.
const WRITER_QUEUE: usize = 1024;
const EPS: f64 = 1e-9;

/// Whole contracts the stake buys at `price`.
pub fn contracts(price: f64) -> u32 {
    (STAKE_DOLLARS / price + EPS).floor() as u32
}

/// Taker fee on one order of `n` contracts at `price`, rounded up to the cent.
pub fn fee(n: u32, price: f64) -> f64 {
    (FEE_RATE * n as f64 * price * (1.0 - price) * 100.0 - EPS).ceil() / 100.0
}

/// The entry price one cent worse, capped at 99c.
pub fn plus1(price: f64) -> f64 {
    ((price + PLUS1_CENT).min(PLUS1_CAP) * 1e6).round() / 1e6
}

/// Profit after the fee of `n` contracts bought at `price`.
pub fn pnl(n: u32, price: f64, fee: f64, won: bool) -> f64 {
    if won {
        n as f64 * (1.0 - price) - fee
    } else {
        -(n as f64 * price) - fee
    }
}

/// The extra rules declared in `SHADOW_EXTRA_RULES` (`name:lo:hi:min_s_left:hourblock`, comma separated)
/// and one line for every entry that was ignored.
pub fn parse_extra_rules(setting: &str) -> (Vec<FavRule>, Vec<String>) {
    let mut rules: Vec<FavRule> = Vec::new();
    let mut problems = Vec::new();
    let builtin = builtin_fav_rules();
    for entry in setting.split(',').map(str::trim).filter(|e| !e.is_empty()) {
        let parts: Vec<&str> = entry.split(':').map(str::trim).collect();
        let parsed = (|| {
            let [name, lo, hi, min_s_left, hour_block] = parts[..] else {
                return Err("needs name:lo:hi:min_s_left:hourblock".to_string());
            };
            if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return Err("the name may hold letters, digits and underscore only".to_string());
            }
            if builtin.iter().any(|r| r.name == name) {
                return Err("the name is a built-in rule".to_string());
            }
            if rules.iter().any(|r| r.name == name) {
                return Err("the name is declared twice".to_string());
            }
            let number = |what: &str, v: &str| v.parse::<f64>().map_err(|_| format!("{} is not a number", what));
            let (lo, hi, min_s_left) = (number("lo", lo)?, number("hi", hi)?, number("min_s_left", min_s_left)?);
            if !(EXTRA_MIN_LO < lo && lo < hi && hi <= EXTRA_MAX_HI) {
                return Err(format!("the band needs {} < lo < hi <= {}", EXTRA_MIN_LO, EXTRA_MAX_HI));
            }
            if !(0.0 <= min_s_left && min_s_left <= FAV_MAX_S_LEFT) {
                return Err(format!("min_s_left must be 0 to {}", FAV_MAX_S_LEFT));
            }
            let hour_block = match hour_block {
                "0" => false,
                "1" => true,
                _ => return Err("hourblock must be 0 or 1".to_string()),
            };
            Ok(FavRule { name: name.to_string(), lo, hi, min_s_left, hour_block })
        })();
        match parsed {
            Ok(rule) => rules.push(rule),
            Err(why) => problems.push(format!("ignored \"{}\": {}", entry, why)),
        }
    }
    (rules, problems)
}

/// The three built-in rules, then the extra rules of the setting when it is present.
pub fn paper_rules(setting: Option<&str>) -> (Vec<FavRule>, Vec<String>) {
    let (extra, problems) = parse_extra_rules(setting.unwrap_or(""));
    (builtin_fav_rules().into_iter().chain(extra).collect(), problems)
}

fn rule_spec(r: &FavRule) -> String {
    format!("{}:{}:{}:{}:{}", r.name, r.lo, r.hi, r.min_s_left, u8::from(r.hour_block))
}

/// The startup line: the commit and every paper rule as name:lo:hi:min_s_left:hourblock.
pub fn build_line(commit: &str, rules: &[FavRule]) -> String {
    format!("[BUILD] commit={} paper_rules={} rules={}", commit, rules.len(), rules.iter().map(rule_spec).collect::<Vec<_>>().join(","))
}

#[derive(Debug, Clone, Copy)]
struct Quote {
    yes_bid: Option<f64>,
    yes_ask: Option<f64>,
    recv_ms: i64,
}

/// The paper rules' state for the active window: the last ticker message of that market and which
/// rules have fired. It is kept per ticker, so entering the same window again keeps what has fired.
#[derive(Debug)]
pub struct PaperEval {
    rules: Vec<FavRule>,
    ticker: String,
    fired: Vec<bool>,
    quote: Option<Quote>,
}

impl PaperEval {
    pub fn new(rules: Vec<FavRule>) -> Self {
        let fired = vec![false; rules.len()];
        Self { rules, ticker: String::new(), fired, quote: None }
    }

    pub fn rules(&self) -> &[FavRule] {
        &self.rules
    }

    pub fn ticker(&self) -> &str {
        &self.ticker
    }

    /// Makes `ticker` the active window. A new ticker clears the quote and what has fired. True when new.
    pub fn start_window(&mut self, ticker: &str) -> bool {
        if self.ticker == ticker {
            return false;
        }
        self.ticker = ticker.to_string();
        self.fired.iter_mut().for_each(|f| *f = false);
        self.quote = None;
        true
    }

    /// A ticker message's own bid and ask. A message for another market is ignored (false).
    pub fn on_quote(&mut self, ticker: &str, yes_bid: Option<f64>, yes_ask: Option<f64>, recv_ms: i64) -> bool {
        if ticker != self.ticker {
            return false;
        }
        self.quote = Some(Quote { yes_bid, yes_ask, recv_ms });
        true
    }

    pub fn s_left(now_ms: i64, close_ts: i64) -> f64 {
        (close_ts * 1000 - now_ms) as f64 / 1000.0
    }

    /// The age of the last ticker message, and its bid and ask.
    pub fn quote(&self, now_ms: i64) -> Option<(i64, Option<f64>, Option<f64>)> {
        self.quote.map(|q| (now_ms - q.recv_ms, q.yes_bid, q.yes_ask))
    }

    /// One pass: every rule on the last message. A rule that trades is marked fired.
    pub fn evaluate(&mut self, now_ms: i64, close_ts: i64) -> Vec<FavOutcome> {
        let (quote_age_ms, yes_bid, yes_ask) = self.quote(now_ms).unwrap_or((0, None, None));
        let s_left = Self::s_left(now_ms, close_ts);
        let mut out = Vec::with_capacity(self.rules.len());
        for (rule, fired) in self.rules.iter().zip(self.fired.iter_mut()) {
            let outcome = fav_decide(rule, &FavCheck { yes_bid, yes_ask, s_left, close_ts, quote_age_ms, fired: *fired });
            if matches!(outcome, FavOutcome::Trade { .. }) {
                *fired = true;
            }
            out.push(outcome);
        }
        out
    }
}

/// The window a pass belongs to.
#[derive(Debug, Clone, Copy)]
pub struct Window<'a> {
    pub ticker: &'a str,
    pub strike: f64,
    pub close_ts: i64,
}

/// What caused a pass: a ticker message with its own market, bid and ask, or the one-second tick.
#[derive(Debug, Clone, Copy)]
pub enum Update<'a> {
    Quote { ticker: &'a str, yes_bid: Option<f64>, yes_ask: Option<f64> },
    Tick,
}

/// One line of `shadow_trades.jsonl`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Signal {
    pub ev: String,
    pub rule: String,
    pub ticker: String,
    pub side: String,
    pub s_left: f64,
    pub close_ts: i64,
    pub ask: f64,
    pub ask_plus1: f64,
    pub n_ask: u32,
    pub fee_ask: f64,
    pub n_plus1: u32,
    pub fee_plus1: f64,
    pub spot: f64,
    pub strike: f64,
    pub yes_bid: f64,
    pub yes_ask: f64,
    pub signal_ms: i64,
    pub quote_age_ms: i64,
    pub build: String,
}

impl Signal {
    #[allow(clippy::too_many_arguments)]
    pub fn new(rule: &str, w: &Window, side: Side, ask: f64, yes_bid: f64, yes_ask: f64, spot: f64, signal_ms: i64, quote_age_ms: i64, build: &str) -> Self {
        let ask_plus1 = plus1(ask);
        let (n_ask, n_plus1) = (contracts(ask), contracts(ask_plus1));
        Self {
            ev: "signal".to_string(),
            rule: rule.to_string(),
            ticker: w.ticker.to_string(),
            side: side.as_str().to_string(),
            s_left: PaperEval::s_left(signal_ms, w.close_ts),
            close_ts: w.close_ts,
            ask,
            ask_plus1,
            n_ask,
            fee_ask: fee(n_ask, ask),
            n_plus1,
            fee_plus1: fee(n_plus1, ask_plus1),
            spot,
            strike: w.strike,
            yes_bid,
            yes_ask,
            signal_ms,
            quote_age_ms,
            build: build.to_string(),
        }
    }

    pub fn journal_line(&self) -> String {
        format!(
            "[SHADOW] rule={} ticker={} side={} ask={} s_left={} ask_plus1={} n_ask={} fee_ask={} yes_bid={} yes_ask={} quote_age_ms={} signal_ms={}",
            self.rule, self.ticker, self.side, self.ask, self.s_left, self.ask_plus1, self.n_ask, self.fee_ask, self.yes_bid, self.yes_ask, self.quote_age_ms, self.signal_ms
        )
    }
}

/// The 99th percentile of pass times, in microseconds.
pub fn p99_micros(nanos: &[u32]) -> f64 {
    if nanos.is_empty() {
        return 0.0;
    }
    let mut sorted = nanos.to_vec();
    sorted.sort_unstable();
    let rank = ((sorted.len() as f64) * 0.99).ceil() as usize;
    sorted[rank.clamp(1, sorted.len()) - 1] as f64 / 1000.0
}

#[derive(Debug, Default)]
struct Stats {
    ticks: u64,
    quotes: u64,
    signals: u64,
    pass_nanos: Vec<u32>,
    printed: bool,
    panicked: bool,
}

enum Msg {
    Line(String),
    Flush(Sender<()>),
}

/// The background writer of `shadow_trades.jsonl`: append only, one line per signal, never waited on.
struct Sink {
    tx: Option<SyncSender<Msg>>,
    dropped: AtomicU64,
}

impl Sink {
    fn spawn(path: PathBuf) -> Self {
        let (tx, rx) = sync_channel::<Msg>(WRITER_QUEUE);
        let writer = std::thread::Builder::new().name("shadow-writer".to_string()).spawn(move || {
            let mut failing = false;
            for msg in rx {
                match msg {
                    Msg::Line(line) => {
                        use std::io::Write;
                        match std::fs::OpenOptions::new().create(true).append(true).open(&path).and_then(|mut f| writeln!(f, "{}", line)) {
                            Ok(()) => failing = false,
                            Err(e) if !failing => {
                                eprintln!("[!] paper rules: could not write {}: {}", path.display(), e);
                                failing = true;
                            }
                            Err(_) => {}
                        }
                    }
                    Msg::Flush(done) => {
                        let _ = done.send(());
                    }
                }
            }
        });
        if let Err(e) = &writer {
            eprintln!("[!] paper rules: no writer thread ({}): signals go to the journal only", e);
        }
        Self { tx: writer.ok().map(|_| tx), dropped: AtomicU64::new(0) }
    }

    fn send(&self, line: String) {
        let sent = self.tx.as_ref().map(|tx| tx.try_send(Msg::Line(line)));
        if !matches!(sent, Some(Ok(()))) {
            self.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn flush(&self) {
        let (done, wait) = std::sync::mpsc::channel();
        if let Some(tx) = &self.tx {
            if !matches!(tx.try_send(Msg::Flush(done)), Err(TrySendError::Full(_) | TrySendError::Disconnected(_))) {
                let _ = wait.recv_timeout(std::time::Duration::from_secs(5));
            }
        }
    }
}

struct Inner {
    eval: PaperEval,
    stats: Stats,
}

/// The paper rules as the bot runs them: evaluation, the signal file, the journal lines and the
/// per-window statistics. A panic or a failed write inside stays inside.
pub struct Shadow {
    build: String,
    inner: Option<Mutex<Inner>>,
    sink: Option<Sink>,
}

impl Shadow {
    pub fn new(rules: Vec<FavRule>, build: &str, path: impl Into<PathBuf>) -> Self {
        Self { build: build.to_string(), inner: Some(Mutex::new(Inner { eval: PaperEval::new(rules), stats: Stats::default() })), sink: Some(Sink::spawn(path.into())) }
    }

    /// No paper rules at all: every call returns at once.
    pub fn off() -> Self {
        Self { build: String::new(), inner: None, sink: None }
    }

    pub fn rules(&self) -> Vec<FavRule> {
        self.inner.as_ref().map_or_else(Vec::new, |m| m.lock().unwrap_or_else(PoisonError::into_inner).eval.rules().to_vec())
    }

    /// Waits until the writer has written every signal sent so far.
    pub fn flush(&self) {
        if let Some(sink) = &self.sink {
            sink.flush();
        }
    }

    /// One evaluation pass for one update of window `w`. Returns the signals it recorded.
    pub fn pass(&self, w: &Window, update: Update, now_ms: i64, spot: f64) -> Vec<Signal> {
        let Some(inner) = &self.inner else { return Vec::new() };
        let mut inner = inner.lock().unwrap_or_else(PoisonError::into_inner);
        match catch_unwind(AssertUnwindSafe(|| self.pass_inner(&mut inner, w, update, now_ms, spot))) {
            Ok(signals) => signals,
            Err(_) => {
                if !inner.stats.panicked {
                    eprintln!("[!] paper rules: evaluation panicked on {}; the live rule is not affected", w.ticker);
                    inner.stats.panicked = true;
                }
                Vec::new()
            }
        }
    }

    fn pass_inner(&self, inner: &mut Inner, w: &Window, update: Update, now_ms: i64, spot: f64) -> Vec<Signal> {
        if inner.eval.ticker() != w.ticker {
            let previous = std::mem::take(&mut inner.stats);
            if !previous.printed && previous.ticks + previous.quotes > 0 {
                println!("{}", self.stats_line(inner.eval.ticker(), &previous));
            }
            inner.eval.start_window(w.ticker);
        }
        let started = Instant::now();
        match update {
            Update::Quote { ticker, yes_bid, yes_ask } => {
                if !inner.eval.on_quote(ticker, yes_bid, yes_ask, now_ms) {
                    return Vec::new();
                }
                inner.stats.quotes += 1;
            }
            Update::Tick => inner.stats.ticks += 1,
        }
        let outcomes = inner.eval.evaluate(now_ms, w.close_ts);
        let mut signals = Vec::new();
        for (i, outcome) in outcomes.iter().enumerate() {
            let FavOutcome::Trade { side, price } = *outcome else { continue };
            let Some((age, Some(bid), Some(ask))) = inner.eval.quote(now_ms) else { continue };
            signals.push(Signal::new(&inner.eval.rules()[i].name, w, side, price, bid, ask, spot, now_ms, age, &self.build));
        }
        inner.stats.pass_nanos.push(started.elapsed().as_nanos().min(u32::MAX as u128) as u32);
        inner.stats.signals += signals.len() as u64;
        for s in &signals {
            println!("{}", s.journal_line());
            if let (Ok(line), Some(sink)) = (serde_json::to_string(s), &self.sink) {
                sink.send(line);
            }
        }
        signals
    }

    fn stats_line(&self, ticker: &str, s: &Stats) -> String {
        format!(
            "[SHADOW-STATS] ticker={} ticks={} quotes={} signals={} p99_us={:.1} dropped_writes={}",
            ticker, s.ticks, s.quotes, s.signals, p99_micros(&s.pass_nanos), self.sink.as_ref().map_or(0, |k| k.dropped.load(Ordering::Relaxed))
        )
    }

    /// The window closed: prints its statistics, once. Returns the line.
    pub fn end_window(&self, ticker: &str) -> Option<String> {
        let mut inner = self.inner.as_ref()?.lock().unwrap_or_else(PoisonError::into_inner);
        if inner.eval.ticker() != ticker || inner.stats.printed {
            return None;
        }
        inner.stats.printed = true;
        let line = self.stats_line(ticker, &inner.stats);
        println!("{}", line);
        Some(line)
    }
}
