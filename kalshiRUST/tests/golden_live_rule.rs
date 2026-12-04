mod common;

use kalshi_btc_bot::models::Side;
use kalshi_btc_bot::rules::{sharp_decide, SharpCheck, SharpOutcome, SHARP_LOOKBACK_SECS};
use serde_json::Value;
use std::collections::{BTreeMap, VecDeque};

/// One golden case as the check the bot would run. The case gives the YES mid 60 s ago and now; the
/// history between them is a straight line sampled once a second, as the bot samples it.
fn decide(case: &Value) -> SharpOutcome {
    let secs_left = case["secs_left"].as_f64().unwrap();
    let now = case["close_ts"].as_i64().unwrap() - secs_left as i64;
    let (yes_bid, yes_ask) = (case["yes_bid"].as_f64(), case["yes_ask"].as_f64());
    let mut mid_samples = VecDeque::new();
    if let (Some(bid), Some(ask), Some(then)) = (yes_bid, yes_ask, case["yes_mid_60s_ago"].as_f64()) {
        let latest = (bid + ask) / 2.0;
        mid_samples.push_back((now - SHARP_LOOKBACK_SECS, then));
        for k in 1..SHARP_LOOKBACK_SECS {
            mid_samples.push_back((now - SHARP_LOOKBACK_SECS + k, then + (latest - then) * k as f64 / SHARP_LOOKBACK_SECS as f64));
        }
        mid_samples.push_back((now, latest));
    }
    sharp_decide(&SharpCheck {
        secs_left,
        check_secs_left: secs_left,
        now,
        yes_bid,
        yes_ask,
        mid_samples: &mid_samples,
        hour_trend: case["hour_trend"].as_f64(),
        strike: case["strike"].as_f64().unwrap_or(0.0),
        window_side: None,
    })
}

fn side_and_price(outcome: &SharpOutcome) -> Option<(Side, f64)> {
    match outcome {
        SharpOutcome::Trade { edge, .. }
        | SharpOutcome::AgainstWindowSide { edge }
        | SharpOutcome::TrendMissing { edge }
        | SharpOutcome::TrendAgainst { edge, .. }
        | SharpOutcome::TrendStretched { edge, .. }
        | SharpOutcome::Falling { edge } => Some((edge.side, edge.price)),
        _ => None,
    }
}

fn cases() -> Vec<Value> {
    let raw = common::gunzip("live_rule/cases.jsonl.gz");
    assert_eq!(common::sha256_hex(&raw), common::json("live_rule/manifest.json")["cases"]["sha256_uncompressed"].as_str().unwrap());
    common::rows(&raw)
}

#[test]
fn live_rule_decides_every_golden_case_as_the_pre_mission_rule() {
    let cases = cases();
    let manifest = common::json("live_rule/manifest.json");
    let mut ok = 0usize;
    let mut counts: BTreeMap<String, u64> = BTreeMap::new();
    let mut after_trade = 0usize;
    for (i, case) in cases.iter().enumerate() {
        let got = decide(case);
        let want = case["expected"].as_str().unwrap();
        assert_eq!(got.name(), want, "case {}: {}", i, case);
        match (side_and_price(&got), case["side"].as_str(), case["price"].as_f64()) {
            (Some((side, price)), Some(want_side), Some(want_price)) => {
                assert_eq!(side.as_str(), want_side, "case {}: {}", i, case);
                assert!((price - want_price).abs() < 1e-9, "case {}: price {} in {}", i, price, case);
            }
            (None, None, None) => {}
            other => panic!("case {}: {:?} against {}", i, other, case),
        }
        if let (SharpOutcome::Trade { moved, .. }, Some(want_moved)) = (&got, case["moved"].as_f64()) {
            assert!((moved - want_moved).abs() < 1e-12, "case {}: moved {} in {}", i, moved, case);
        }
        // The decision does not know the window has traded: these still come out as trades.
        if case["after_trade"].as_bool().unwrap() && got.name() == "trade" {
            after_trade += 1;
        }
        *counts.entry(got.name().to_string()).or_default() += 1;
        ok += 1;
    }
    println!("live rule golden cases: {} of {}", ok, cases.len());
    assert_eq!(cases.len(), 24_520);
    assert_eq!(cases.len() as u64, manifest["cases"]["n"].as_u64().unwrap());
    assert_eq!(after_trade, 10);
    let want: BTreeMap<String, u64> = manifest["counts"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_u64().unwrap())).collect();
    assert_eq!(counts, want);
}

#[test]
fn live_rule_replay_gives_the_golden_first_trade_of_every_window() {
    let raw = common::gunzip("live_rule/window_trades.jsonl.gz");
    let manifest = common::json("live_rule/manifest.json");
    assert_eq!(common::sha256_hex(&raw), manifest["window_trades"]["sha256_uncompressed"].as_str().unwrap());
    let want = common::rows(&raw);
    // The caller's part of the rule: checks in order, and no more checks in a window once it has traded.
    let mut got: Vec<(String, i64, i64, &'static str, f64)> = Vec::new();
    let mut traded_window: Option<String> = None;
    for case in cases() {
        let ticker = case["ticker"].as_str().unwrap().to_string();
        if traded_window.as_deref() == Some(ticker.as_str()) {
            continue;
        }
        if let SharpOutcome::Trade { edge, .. } = decide(&case) {
            got.push((ticker.clone(), case["close_ts"].as_i64().unwrap(), case["secs_left"].as_i64().unwrap(), edge.side.as_str(), edge.price));
            traded_window = Some(ticker);
        }
    }
    assert_eq!(got.len(), want.len(), "windows that trade");
    let mut ok = 0usize;
    for (g, w) in got.iter().zip(&want) {
        assert_eq!((g.0.as_str(), g.1, g.2, g.3), (w["ticker"].as_str().unwrap(), w["close_ts"].as_i64().unwrap(), w["secs_left"].as_i64().unwrap(), w["side"].as_str().unwrap()), "{}", w);
        assert!((g.4 - w["price"].as_f64().unwrap()).abs() < 1e-9, "{}", w);
        ok += 1;
    }
    println!("live rule golden window trades: {} of {}", ok, want.len());
    assert_eq!(want.len(), 315);
    assert_eq!(want.len() as u64, manifest["window_trades"]["n"].as_u64().unwrap());
}
