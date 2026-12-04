mod common;

use kalshi_btc_bot::rules::{builtin_fav_rules, FavOutcome, FavRule};
use kalshi_btc_bot::shadow::{self, PaperEval, Shadow, Signal, Update, Window};
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};

/// A window closing at 07:15 UTC, outside the blocked hours.
const CLOSE_TS: i64 = 4_000_000_500;
const OPEN_MS: i64 = (CLOSE_TS - 900) * 1000;
const TICKER: &str = "KXBTC15M-TEST-A";

fn extra(spec: &str) -> FavRule {
    let (rules, problems) = shadow::parse_extra_rules(spec);
    assert!(problems.is_empty(), "{:?}", problems);
    rules.into_iter().next().unwrap()
}

fn four_rules() -> Vec<FavRule> {
    builtin_fav_rules().into_iter().chain([extra("wide:0.60:0.99:0:0")]).collect()
}

fn names(outcomes: &[FavOutcome]) -> Vec<&'static str> {
    outcomes.iter().map(|o| o.name()).collect()
}

fn scratch(name: &str) -> std::path::PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    std::env::temp_dir().join(format!("kalshirust-shadow-test-{}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed), name))
}

fn file_signals(path: &std::path::Path) -> Vec<Signal> {
    std::fs::read_to_string(path).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
}

#[test]
fn extra_rules_come_only_from_the_setting() {
    let (rules, problems) = shadow::paper_rules(None);
    assert_eq!(rules, builtin_fav_rules(), "absent setting: exactly the three built-in rules");
    assert_eq!(rules.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["early_fav", "early_fav_allhours", "early_fav_93"]);
    assert!(problems.is_empty());
    assert_eq!(shadow::paper_rules(Some("")).0, builtin_fav_rules());

    let (rules, problems) = shadow::paper_rules(Some("stg_wide:0.60:0.99:0:0"));
    assert!(problems.is_empty());
    assert_eq!(rules.len(), 4);
    assert_eq!(rules[3], FavRule { name: "stg_wide".to_string(), lo: 0.60, hi: 0.99, min_s_left: 0.0, hour_block: false });
    assert_eq!(extra("Fav_2:0.9:0.95:900:1"), FavRule { name: "Fav_2".to_string(), lo: 0.9, hi: 0.95, min_s_left: 900.0, hour_block: true });

    let malformed = [
        ("too_few:0.6:0.9:0", "five fields"),
        ("too_many:0.6:0.9:0:0:1", "five fields"),
        (":0.6:0.9:0:0", "empty name"),
        ("bad-name:0.6:0.9:0:0", "name characters"),
        ("bad name:0.6:0.9:0:0", "name characters"),
        ("early_fav:0.6:0.9:0:0", "built-in name"),
        ("early_fav_allhours:0.6:0.9:0:0", "built-in name"),
        ("early_fav_93:0.6:0.9:0:0", "built-in name"),
        ("x:abc:0.9:0:0", "lo not a number"),
        ("x:0.6:abc:0:0", "hi not a number"),
        ("x:0.6:0.9:abc:0", "min_s_left not a number"),
        ("x:nan:0.9:0:0", "lo not a number"),
        ("x:0.5:0.9:0:0", "lo must be above 0.5"),
        ("x:0.4:0.9:0:0", "lo must be above 0.5"),
        ("x:0.9:0.9:0:0", "lo below hi"),
        ("x:0.95:0.9:0:0", "lo below hi"),
        ("x:0.6:0.995:0:0", "hi at most 0.99"),
        ("x:0.6:1:0:0", "hi at most 0.99"),
        ("x:0.6:0.9:-1:0", "min_s_left at least 0"),
        ("x:0.6:0.9:901:0", "min_s_left at most 900"),
        ("x:0.6:0.9:0:2", "hourblock 0 or 1"),
        ("x:0.6:0.9:0:true", "hourblock 0 or 1"),
        ("x:0.6:0.9:0:", "hourblock 0 or 1"),
    ];
    for (entry, what) in malformed {
        let (rules, problems) = shadow::parse_extra_rules(entry);
        assert!(rules.is_empty(), "{} ({}) was accepted", entry, what);
        assert_eq!(problems.len(), 1, "{} ({})", entry, what);
        assert!(problems[0].contains(entry), "{}", problems[0]);
        let (rules, problems) = shadow::paper_rules(Some(&format!("good_a:0.6:0.9:0:0,{},good_b:0.7:0.99:480:1", entry)));
        assert_eq!(rules.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["early_fav", "early_fav_allhours", "early_fav_93", "good_a", "good_b"], "{}", entry);
        assert_eq!(problems.len(), 1, "{}", entry);
    }

    let (rules, problems) = shadow::parse_extra_rules("dup:0.6:0.9:0:0, dup:0.7:0.9:0:0 ,other:0.6:0.99:0:1,");
    assert_eq!(rules.iter().map(|r| (r.name.as_str(), r.lo)).collect::<Vec<_>>(), [("dup", 0.6), ("other", 0.6)]);
    assert_eq!(problems.len(), 1);
    assert!(problems[0].contains("twice"), "{}", problems[0]);
}

#[test]
fn the_build_line_names_the_commit_and_every_paper_rule() {
    assert_eq!(
        shadow::build_line("abc123", &shadow::paper_rules(Some("stg_wide:0.60:0.99:0:0")).0),
        "[BUILD] commit=abc123 paper_rules=4 rules=early_fav:0.95:0.98:480:1,early_fav_allhours:0.95:0.98:480:0,early_fav_93:0.93:0.98:480:1,stg_wide:0.6:0.99:0:0"
    );
    assert_eq!(
        shadow::build_line("unknown", &shadow::paper_rules(None).0),
        "[BUILD] commit=unknown paper_rules=3 rules=early_fav:0.95:0.98:480:1,early_fav_allhours:0.95:0.98:480:0,early_fav_93:0.93:0.98:480:1"
    );
    assert!(!shadow::BUILD_COMMIT.is_empty());
}

#[test]
fn a_quote_in_band_for_one_message_between_two_ticks_fires_on_that_message() {
    let path = scratch("between-ticks.jsonl");
    let sh = Shadow::new(four_rules(), "testbuild", &path);
    let w = Window { ticker: TICKER, strike: 91_250.0, close_ts: CLOSE_TS };
    let t = OPEN_MS + 100_000;
    let quote = |bid, ask| Update::Quote { ticker: TICKER, yes_bid: Some(bid), yes_ask: Some(ask) };
    assert!(sh.pass(&w, quote(0.50, 0.51), t - 400, 91_300.0).is_empty());
    assert!(sh.pass(&w, Update::Tick, t, 91_300.0).is_empty());
    let fired = sh.pass(&w, quote(0.961, 0.962), t + 300, 91_301.0);
    assert!(sh.pass(&w, quote(0.50, 0.51), t + 600, 91_302.0).is_empty());
    assert!(sh.pass(&w, Update::Tick, t + 1000, 91_302.0).is_empty());
    assert_eq!(fired.iter().map(|s| s.rule.as_str()).collect::<Vec<_>>(), ["early_fav", "early_fav_allhours", "early_fav_93", "wide"]);
    for s in &fired {
        assert_eq!((s.side.as_str(), s.ask, s.yes_bid, s.yes_ask, s.signal_ms, s.quote_age_ms), ("yes", 0.962, 0.961, 0.962, t + 300, 0));
        assert_eq!(s.s_left, 799.7);
        assert_eq!(s.spot, 91_301.0);
    }
    sh.flush();
    assert_eq!(file_signals(&path), fired);

    // The same sequence seen only on the ticks never fires.
    let mut ticks_only = PaperEval::new(four_rules());
    ticks_only.start_window(TICKER);
    ticks_only.on_quote(TICKER, Some(0.50), Some(0.51), t - 400);
    let at_tick = ticks_only.evaluate(t, CLOSE_TS);
    ticks_only.on_quote(TICKER, Some(0.961), Some(0.962), t + 300);
    ticks_only.on_quote(TICKER, Some(0.50), Some(0.51), t + 600);
    let at_next_tick = ticks_only.evaluate(t + 1000, CLOSE_TS);
    assert!(names(&at_tick).iter().chain(&names(&at_next_tick)).all(|n| *n == "out_of_band"));
}

#[test]
fn each_rule_fires_once_a_window_and_independently() {
    let mut ev = PaperEval::new(four_rules());
    ev.start_window(TICKER);
    let t = OPEN_MS + 1000;
    ev.on_quote(TICKER, Some(0.935), Some(0.94), t);
    assert_eq!(names(&ev.evaluate(t, CLOSE_TS)), ["out_of_band", "out_of_band", "trade", "trade"]);
    assert_eq!(names(&ev.evaluate(t + 500, CLOSE_TS)), ["out_of_band", "out_of_band", "already_fired", "already_fired"]);
    ev.on_quote(TICKER, Some(0.955), Some(0.96), t + 900);
    assert_eq!(names(&ev.evaluate(t + 900, CLOSE_TS)), ["trade", "trade", "already_fired", "already_fired"]);
    ev.on_quote(TICKER, Some(0.965), Some(0.97), t + 1900);
    assert_eq!(names(&ev.evaluate(t + 1900, CLOSE_TS)), ["already_fired"; 4]);
    // Entering the same window again keeps what has fired; a new window clears it.
    assert!(!ev.start_window(TICKER));
    assert_eq!(names(&ev.evaluate(t + 2000, CLOSE_TS)), ["already_fired"; 4]);
    assert!(ev.start_window("KXBTC15M-TEST-B"));
    ev.on_quote("KXBTC15M-TEST-B", Some(0.965), Some(0.97), t + 900_000);
    assert_eq!(names(&ev.evaluate(t + 900_000, CLOSE_TS + 900)), ["trade"; 4]);
}

/// Every reference window's quotes in order of falling s_left through one stateful evaluator: the trades
/// are the 1,851 reference first trades and nothing else.
#[test]
fn the_stateful_evaluator_gives_the_golden_first_trade_of_every_window_and_no_other() {
    let manifest = common::json("early_fav/manifest.json");
    let raw_cases = common::gunzip("early_fav/cases.jsonl.gz");
    assert_eq!(common::sha256_hex(&raw_cases), manifest["cases_sha256_uncompressed"].as_str().unwrap());
    let raw_trades = common::gunzip("early_fav/window_trades.jsonl.gz");
    assert_eq!(common::sha256_hex(&raw_trades), manifest["window_trades_sha256_uncompressed"].as_str().unwrap());
    let want = common::rows(&raw_trades);

    let mut windows: BTreeMap<(String, String), Vec<Value>> = BTreeMap::new();
    for case in common::rows(&raw_cases) {
        let src = case["src"].as_str().unwrap().to_string();
        if src != "edge" {
            windows.entry((src, case["ticker"].as_str().unwrap().to_string())).or_default().push(case);
        }
    }
    let rules = builtin_fav_rules();
    let mut ev = PaperEval::new(rules.clone());
    let mut got: BTreeMap<(String, String, String), (i64, &'static str, f64)> = BTreeMap::new();
    let mut quotes = 0usize;
    for ((src, ticker), seq) in windows.iter_mut() {
        seq.sort_by_key(|c| -c["s_left"].as_i64().unwrap());
        let key = format!("{}|{}", src, ticker);
        assert!(ev.start_window(&key), "{} seen twice", key);
        for case in seq.iter() {
            let (s_left, close_ts) = (case["s_left"].as_i64().unwrap(), case["close_ts"].as_i64().unwrap());
            let now_ms = (close_ts - s_left) * 1000;
            assert!(ev.on_quote(&key, case["yes_bid"].as_f64(), case["yes_ask"].as_f64(), now_ms));
            quotes += 1;
            for (rule, outcome) in rules.iter().zip(ev.evaluate(now_ms, close_ts)) {
                if let FavOutcome::Trade { side, price } = outcome {
                    let first = got.insert((src.clone(), rule.name.clone(), ticker.clone()), (s_left, side.as_str(), price));
                    assert!(first.is_none(), "{} fired twice in {}", rule.name, key);
                }
            }
        }
    }
    let mut ok = 0usize;
    for w in &want {
        let key = (w["src"].as_str().unwrap().to_string(), w["rule"].as_str().unwrap().to_string(), w["ticker"].as_str().unwrap().to_string());
        let g = got.remove(&key).unwrap_or_else(|| panic!("no trade for {}", w));
        assert_eq!((g.0, g.1), (w["s_left"].as_i64().unwrap(), w["side"].as_str().unwrap()), "{}", w);
        assert!((g.2 - w["ask"].as_f64().unwrap()).abs() < 1e-9, "{}", w);
        ok += 1;
    }
    println!("stateful paper evaluator, golden window trades: {} of {} | extra trades: {} | {} quotes in {} windows", ok, want.len(), got.len(), quotes, windows.len());
    assert_eq!((ok, want.len()), (1_851, 1_851));
    assert!(got.is_empty(), "trades the reference does not have: {:?}", got);
}

#[test]
fn signals_belong_to_the_active_window_only() {
    let mut ev = PaperEval::new(four_rules());
    ev.start_window(TICKER);
    let end_a = CLOSE_TS * 1000 - 1000;
    ev.on_quote(TICKER, Some(0.965), Some(0.97), end_a - 600_000);
    assert_eq!(names(&ev.evaluate(end_a - 600_000, CLOSE_TS)), ["trade"; 4]);
    // The previous window ends with an in-band quote.
    ev.on_quote(TICKER, Some(0.965), Some(0.97), end_a);

    let (b, close_b) = ("KXBTC15M-TEST-B", CLOSE_TS + 900);
    let t = CLOSE_TS * 1000 + 2000;
    ev.start_window(b);
    assert!(ev.quote(t).is_none());
    assert_eq!(names(&ev.evaluate(t, close_b)), ["invalid_quote"; 4], "no message yet in the new window");
    assert!(ev.on_quote(b, Some(0.50), Some(0.51), t + 1000));
    assert_eq!(names(&ev.evaluate(t + 1000, close_b)), ["out_of_band"; 4]);
    assert!(!ev.on_quote(TICKER, Some(0.965), Some(0.97), t + 1500), "a message for the previous ticker");
    assert!(!ev.on_quote("KXBTC15M-OTHER", Some(0.965), Some(0.97), t + 1600), "a message for another ticker");
    assert_eq!(names(&ev.evaluate(t + 1700, close_b)), ["out_of_band"; 4]);
    assert_eq!(ev.quote(t + 1700).unwrap(), (700, Some(0.50), Some(0.51)));
    assert!(ev.on_quote(b, Some(0.965), Some(0.97), t + 2000));
    assert_eq!(names(&ev.evaluate(t + 2000, close_b)), ["trade"; 4]);

    // The same through the bot's entry point: no signal for a quote of another market.
    let path = scratch("other-ticker.jsonl");
    let sh = Shadow::new(four_rules(), "testbuild", &path);
    let w = Window { ticker: b, strike: 1.0, close_ts: close_b };
    assert!(sh.pass(&w, Update::Tick, t, 1.0).is_empty());
    assert!(sh.pass(&w, Update::Quote { ticker: TICKER, yes_bid: Some(0.965), yes_ask: Some(0.97) }, t + 100, 1.0).is_empty());
    assert!(sh.pass(&w, Update::Tick, t + 1000, 1.0).is_empty());
    assert_eq!(sh.pass(&w, Update::Quote { ticker: b, yes_bid: Some(0.965), yes_ask: Some(0.97) }, t + 1100, 1.0).len(), 4);
    sh.flush();
    assert!(file_signals(&path).iter().all(|s| s.ticker == b && s.signal_ms == t + 1100));
}

#[test]
fn a_signal_s_left_is_between_its_own_rule_minimum_and_900() {
    let at = |s_left_ms: i64| CLOSE_TS * 1000 - s_left_ms;
    let fire = |s_left_ms: i64| {
        let mut ev = PaperEval::new(four_rules().into_iter().chain([extra("mid:0.60:0.99:200:0")]).collect());
        ev.start_window(TICKER);
        ev.on_quote(TICKER, Some(0.965), Some(0.97), at(s_left_ms));
        names(&ev.evaluate(at(s_left_ms), CLOSE_TS))
    };
    assert_eq!(fire(900_001), ["not_active"; 5]);
    assert_eq!(fire(900_000), ["trade"; 5]);
    assert_eq!(fire(480_000), ["trade"; 5]);
    assert_eq!(fire(479_999), ["not_active", "not_active", "not_active", "trade", "trade"]);
    assert_eq!(fire(200_000), ["not_active", "not_active", "not_active", "trade", "trade"]);
    assert_eq!(fire(199_999), ["not_active", "not_active", "not_active", "trade", "not_active"]);
    assert_eq!(fire(0), ["not_active", "not_active", "not_active", "trade", "not_active"]);
    assert_eq!(fire(-1), ["not_active"; 5]);
}

#[test]
fn nothing_fires_on_a_quote_older_than_five_seconds() {
    let mut ev = PaperEval::new(four_rules());
    ev.start_window(TICKER);
    let t = OPEN_MS + 10_000;
    ev.on_quote(TICKER, Some(0.965), Some(0.97), t - 5001);
    assert_eq!(ev.quote(t).unwrap().0, 5001);
    assert_eq!(names(&ev.evaluate(t, CLOSE_TS)), ["stale_quote"; 4], "in band, 5,001 ms old");
    assert_eq!(names(&ev.evaluate(t + 3000, CLOSE_TS)), ["stale_quote"; 4]);
    ev.on_quote(TICKER, Some(0.965), Some(0.97), t + 3500);
    assert_eq!(names(&ev.evaluate(t + 3500, CLOSE_TS)), ["trade"; 4], "a new message in band");

    // Through the bot's entry point. The message arrives 5 s before the window opens, where no rule is
    // active, so the first pass that can fire is the tick at the open.
    let sh = Shadow::new(four_rules(), "testbuild", scratch("age.jsonl"));
    let w = Window { ticker: TICKER, strike: 1.0, close_ts: CLOSE_TS };
    assert!(sh.pass(&w, Update::Quote { ticker: TICKER, yes_bid: Some(0.965), yes_ask: Some(0.97) }, OPEN_MS - 5000, 1.0).is_empty());
    let fired = sh.pass(&w, Update::Tick, OPEN_MS, 1.0);
    assert_eq!(fired.len(), 4, "in band, exactly 5,000 ms old");
    assert!(fired.iter().all(|s| s.quote_age_ms == 5000 && s.s_left == 900.0 && s.signal_ms == OPEN_MS));

    let sh = Shadow::new(four_rules(), "testbuild", scratch("age-stale.jsonl"));
    assert!(sh.pass(&w, Update::Quote { ticker: TICKER, yes_bid: Some(0.965), yes_ask: Some(0.97) }, OPEN_MS - 5001, 1.0).is_empty());
    assert!(sh.pass(&w, Update::Tick, OPEN_MS, 1.0).is_empty(), "in band, 5,001 ms old");
    assert_eq!(sh.pass(&w, Update::Quote { ticker: TICKER, yes_bid: Some(0.965), yes_ask: Some(0.97) }, OPEN_MS + 200, 1.0).len(), 4);
}

#[test]
fn a_one_sided_or_out_of_range_message_never_fires() {
    let mut ev = PaperEval::new(four_rules());
    ev.start_window(TICKER);
    let t = OPEN_MS + 1000;
    ev.on_quote(TICKER, Some(0.955), Some(0.999), t);
    assert_eq!(names(&ev.evaluate(t, CLOSE_TS)), ["out_of_band"; 4]);
    // Each of these, merged with the 0.955 bid or the 0.96 ask kept from before, would be in band.
    let one_sided = [(None, Some(0.96)), (Some(0.0), Some(0.96)), (Some(-0.01), Some(0.96)), (Some(0.955), None), (Some(0.955), Some(1.0)), (Some(0.955), Some(1.2)), (None, None)];
    for (i, (bid, ask)) in one_sided.into_iter().enumerate() {
        let at = t + 100 * (i as i64 + 1);
        ev.on_quote(TICKER, bid, ask, at);
        assert_eq!(names(&ev.evaluate(at, CLOSE_TS)), ["invalid_quote"; 4], "{:?} / {:?}", bid, ask);
        assert_eq!(names(&ev.evaluate(at + 50, CLOSE_TS)), ["invalid_quote"; 4], "tick after {:?} / {:?}", bid, ask);
    }
    ev.on_quote(TICKER, Some(0.955), Some(0.96), t + 1000);
    assert_eq!(names(&ev.evaluate(t + 1000, CLOSE_TS)), ["trade"; 4]);
    // A crossed quote is invalid too.
    let mut ev = PaperEval::new(four_rules());
    ev.start_window(TICKER);
    ev.on_quote(TICKER, Some(0.97), Some(0.96), t);
    assert_eq!(names(&ev.evaluate(t, CLOSE_TS)), ["invalid_quote"; 4]);
}

#[test]
fn every_field_of_a_signal_is_recorded_on_both_sides() {
    let path = scratch("fields.jsonl");
    let sh = Shadow::new(four_rules(), "0123abcd", &path);
    let w = Window { ticker: TICKER, strike: 91_250.5, close_ts: CLOSE_TS };
    // The message arrives a second before the open, where no rule is active; the tick 250 ms into the
    // window is the first pass that can fire, with a quote 1,250 ms old.
    let t = OPEN_MS + 250;
    assert!(sh.pass(&w, Update::Quote { ticker: TICKER, yes_bid: Some(0.957), yes_ask: Some(0.958) }, t - 1250, 91_300.0).is_empty());
    let yes = sh.pass(&w, Update::Tick, t, 91_333.25);
    let w2 = Window { ticker: "KXBTC15M-TEST-B", strike: 90_000.0, close_ts: CLOSE_TS + 900 };
    let t2 = OPEN_MS + 900_000 + 30_500;
    let no = sh.pass(&w2, Update::Quote { ticker: "KXBTC15M-TEST-B", yes_bid: Some(0.015), yes_ask: Some(0.03) }, t2, 89_900.0);
    sh.flush();

    let want_yes = Signal {
        ev: "signal".into(), rule: "early_fav".into(), ticker: TICKER.into(), side: "yes".into(), s_left: 899.75, close_ts: CLOSE_TS,
        ask: 0.958, ask_plus1: 0.968, n_ask: 5, fee_ask: 0.02, n_plus1: 5, fee_plus1: 0.02, spot: 91_333.25, strike: 91_250.5,
        yes_bid: 0.957, yes_ask: 0.958, signal_ms: t, quote_age_ms: 1250, build: "0123abcd".into(),
    };
    assert_eq!(yes.len(), 4);
    assert_eq!(yes[0], want_yes);
    // NO at 1 - 0.015 = 0.985: only the wide rule's band holds it, and +1c is capped at 0.99.
    let want_no = Signal {
        ev: "signal".into(), rule: "wide".into(), ticker: "KXBTC15M-TEST-B".into(), side: "no".into(), s_left: 869.5, close_ts: CLOSE_TS + 900,
        ask: 0.985, ask_plus1: 0.99, n_ask: 5, fee_ask: 0.01, n_plus1: 5, fee_plus1: 0.01, spot: 89_900.0, strike: 90_000.0,
        yes_bid: 0.015, yes_ask: 0.03, signal_ms: t2, quote_age_ms: 0, build: "0123abcd".into(),
    };
    assert_eq!(no, vec![want_no.clone()]);

    let lines: Vec<Value> = std::fs::read_to_string(&path).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(lines.len(), 5, "one line per signal, appended");
    let fields = ["ev", "rule", "ticker", "side", "s_left", "close_ts", "ask", "ask_plus1", "n_ask", "fee_ask", "n_plus1", "fee_plus1", "spot", "strike", "yes_bid", "yes_ask", "signal_ms", "quote_age_ms", "build"];
    for line in &lines {
        let mut keys: Vec<&str> = line.as_object().unwrap().keys().map(|k| k.as_str()).collect();
        keys.sort();
        let mut want = fields.to_vec();
        want.sort();
        assert_eq!(keys, want);
    }
    assert_eq!(lines[0], serde_json::json!({
        "ev": "signal", "rule": "early_fav", "ticker": TICKER, "side": "yes", "s_left": 899.75, "close_ts": CLOSE_TS, "ask": 0.958, "ask_plus1": 0.968,
        "n_ask": 5, "fee_ask": 0.02, "n_plus1": 5, "fee_plus1": 0.02, "spot": 91_333.25, "strike": 91_250.5, "yes_bid": 0.957, "yes_ask": 0.958,
        "signal_ms": t, "quote_age_ms": 1250, "build": "0123abcd"
    }));
    assert_eq!(lines[4], serde_json::to_value(&want_no).unwrap());
    assert_eq!(lines.iter().map(|l| l["rule"].as_str().unwrap()).collect::<Vec<_>>(), ["early_fav", "early_fav_allhours", "early_fav_93", "wide", "wide"]);

    assert_eq!(
        want_yes.journal_line(),
        format!("[SHADOW] rule=early_fav ticker={} side=yes ask=0.958 s_left=899.75 ask_plus1=0.968 n_ask=5 fee_ask=0.02 yes_bid=0.957 yes_ask=0.958 quote_age_ms=1250 signal_ms={}", TICKER, t)
    );
    assert!(want_no.journal_line().starts_with("[SHADOW] rule=wide ticker=KXBTC15M-TEST-B side=no ask=0.985 s_left=869.5 "));
}

#[test]
fn a_file_that_cannot_be_written_loses_the_line_and_nothing_else() {
    let sh = Shadow::new(four_rules(), "testbuild", std::env::temp_dir().join("kalshirust-no-such-folder").join("x").join("shadow_trades.jsonl"));
    let w = Window { ticker: TICKER, strike: 1.0, close_ts: CLOSE_TS };
    assert_eq!(sh.pass(&w, Update::Quote { ticker: TICKER, yes_bid: Some(0.965), yes_ask: Some(0.97) }, OPEN_MS + 1000, 1.0).len(), 4);
    sh.flush();
    assert!(sh.pass(&w, Update::Tick, OPEN_MS + 2000, 1.0).is_empty());
    let off = Shadow::off();
    assert!(off.rules().is_empty());
    assert!(off.pass(&w, Update::Quote { ticker: TICKER, yes_bid: Some(0.965), yes_ask: Some(0.97) }, OPEN_MS + 1000, 1.0).is_empty());
    assert!(off.end_window(TICKER).is_none());
}

#[test]
fn contracts_fee_and_profit_for_a_five_dollar_stake_equal_the_reference() {
    assert_eq!((shadow::contracts(0.95), shadow::fee(5, 0.95)), (5, 0.02));
    assert_eq!((shadow::contracts(0.98), shadow::fee(5, 0.98)), (5, 0.01));
    assert_eq!(shadow::plus1(0.985), 0.99);
    assert_eq!(shadow::plus1(0.95), 0.96);
    assert_eq!(shadow::plus1(0.99), 0.99);
    assert_eq!(shadow::contracts(0.5), 10);
    assert_eq!(shadow::contracts(1.0 / 3.0), 15);
    assert_eq!(shadow::fee(10, 0.5), 0.18);
    assert_eq!(shadow::fee(5, 0.93), 0.03);
    assert!((shadow::pnl(5, 0.95, 0.02, true) - 0.23).abs() < 1e-9);
    assert!((shadow::pnl(5, 0.95, 0.02, false) + 4.77).abs() < 1e-9);

    let raw = common::gunzip("early_fav/window_trades.jsonl.gz");
    assert_eq!(common::sha256_hex(&raw), common::json("early_fav/manifest.json")["window_trades_sha256_uncompressed"].as_str().unwrap());
    let want = common::rows(&raw);
    let close = |a: f64, b: f64| (a - b).abs() < 1e-6;
    let mut ok = 0usize;
    for w in &want {
        let (ask, won) = (w["ask"].as_f64().unwrap(), w["won"].as_bool().unwrap());
        let ask_plus1 = shadow::plus1(ask);
        assert!(close(ask_plus1, w["ask_plus1"].as_f64().unwrap()), "{}", w);
        let (n_ask, n_plus1) = (shadow::contracts(ask), shadow::contracts(ask_plus1));
        let (fee_ask, fee_plus1) = (shadow::fee(n_ask, ask), shadow::fee(n_plus1, ask_plus1));
        assert_eq!((n_ask as u64, n_plus1 as u64), (w["n_ask"].as_u64().unwrap(), w["n_plus1"].as_u64().unwrap()), "{}", w);
        assert!(close(fee_ask, w["fee_ask"].as_f64().unwrap()) && close(fee_plus1, w["fee_plus1"].as_f64().unwrap()), "{}: fees {} {}", w, fee_ask, fee_plus1);
        assert!(close(shadow::pnl(n_ask, ask, fee_ask, won), w["pnl_ask"].as_f64().unwrap()), "{}", w);
        assert!(close(shadow::pnl(n_plus1, ask_plus1, fee_plus1, won), w["pnl_plus1"].as_f64().unwrap()), "{}", w);
        // The signal record carries the same numbers.
        let side = if w["side"].as_str().unwrap() == "yes" { kalshi_btc_bot::models::Side::Yes } else { kalshi_btc_bot::models::Side::No };
        let s = Signal::new("r", &Window { ticker: "t", strike: 0.0, close_ts: 0 }, side, ask, 0.0, 0.0, 0.0, 0, 0, "b");
        assert_eq!((s.n_ask, s.n_plus1), (n_ask, n_plus1));
        assert!(close(s.ask_plus1, ask_plus1) && close(s.fee_ask, fee_ask) && close(s.fee_plus1, fee_plus1));
        ok += 1;
    }
    println!("paper money math, golden window trades: {} of {}", ok, want.len());
    assert_eq!((ok, want.len()), (1_851, 1_851));
}

#[test]
fn one_pass_of_every_paper_rule_takes_far_less_than_200_microseconds() {
    let sh = Shadow::new(four_rules(), "testbuild", scratch("timing.jsonl"));
    let w = Window { ticker: TICKER, strike: 91_250.0, close_ts: CLOSE_TS };
    let passes = 100_000i64;
    for i in 0..passes {
        let now_ms = OPEN_MS + i * 4;
        if i % 2 == 0 {
            let ask = 0.40 + (i % 50) as f64 / 100.0;
            sh.pass(&w, Update::Quote { ticker: TICKER, yes_bid: Some(ask - 0.01), yes_ask: Some(ask) }, now_ms, 91_300.0);
        } else {
            sh.pass(&w, Update::Tick, now_ms, 91_300.0);
        }
    }
    let line = sh.end_window(TICKER).unwrap();
    println!("{} passes: {}", passes, line);
    assert!(line.starts_with(&format!("[SHADOW-STATS] ticker={} ticks=50000 quotes=50000 signals=1 p99_us=", TICKER)), "{}", line);
    let p99: f64 = line.split(" p99_us=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
    assert!(p99 < 200.0, "p99 {} microseconds", p99);
    assert!(sh.end_window(TICKER).is_none(), "printed once a window");
    assert_eq!(shadow::p99_micros(&(1..=100).map(|n| n * 1000).collect::<Vec<u32>>()), 99.0);
    assert_eq!(shadow::p99_micros(&[]), 0.0);
}
