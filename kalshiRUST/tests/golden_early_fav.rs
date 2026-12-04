mod common;

use kalshi_btc_bot::rules::{builtin_fav_rules, fav_decide, FavCheck, FavOutcome, FavRule, FAV_MAX_S_LEFT};
use serde_json::Value;
use std::collections::BTreeMap;

fn check(case: &Value, fired: bool) -> FavCheck {
    FavCheck {
        yes_bid: case["yes_bid"].as_f64(),
        yes_ask: case["yes_ask"].as_f64(),
        s_left: case["s_left"].as_f64().unwrap(),
        close_ts: case["close_ts"].as_i64().unwrap(),
        quote_age_ms: case["quote_age_ms"].as_i64().unwrap(),
        fired,
    }
}

fn cases() -> Vec<Value> {
    let raw = common::gunzip("early_fav/cases.jsonl.gz");
    assert_eq!(common::sha256_hex(&raw), common::json("early_fav/manifest.json")["cases_sha256_uncompressed"].as_str().unwrap());
    common::rows(&raw)
}

fn rule(name: &str) -> FavRule {
    builtin_fav_rules().into_iter().find(|r| r.name == name).unwrap_or_else(|| panic!("no built-in rule {}", name))
}

fn every_case_equals_the_reference(name: &str) {
    let rule = rule(name);
    let cases = cases();
    let manifest = common::json("early_fav/manifest.json");
    let mut ok = 0usize;
    let mut counts: BTreeMap<String, u64> = BTreeMap::new();
    for (i, case) in cases.iter().enumerate() {
        let got = fav_decide(&rule, &check(case, case["fired"].as_bool().unwrap()));
        let want = &case["expect"][name];
        assert_eq!(got.name(), want[0].as_str().unwrap(), "{} case {}: {}", name, i, case);
        match got {
            FavOutcome::Trade { side, price } => {
                assert_eq!(side.as_str(), want[1].as_str().unwrap(), "{} case {}: {}", name, i, case);
                assert!((price - want[2].as_f64().unwrap()).abs() < 1e-9, "{} case {}: price {} in {}", name, i, price, case);
            }
            _ => assert!(want[1].is_null() && want[2].is_null(), "{} case {}: {}", name, i, case),
        }
        *counts.entry(got.name().to_string()).or_default() += 1;
        ok += 1;
    }
    println!("{} golden cases: {} of {}", name, ok, cases.len());
    assert_eq!(cases.len(), 146_706);
    assert_eq!(cases.len() as u64, manifest["cases"].as_u64().unwrap());
    let want: BTreeMap<String, u64> = manifest["outcomes"][name].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_u64().unwrap())).collect();
    assert_eq!(counts, want, "{} outcome counts", name);
}

#[test]
fn early_fav_decides_every_golden_case_as_the_reference() {
    every_case_equals_the_reference("early_fav");
}

#[test]
fn early_fav_allhours_decides_every_golden_case_as_the_reference() {
    every_case_equals_the_reference("early_fav_allhours");
}

#[test]
fn early_fav_93_decides_every_golden_case_as_the_reference() {
    every_case_equals_the_reference("early_fav_93");
}

#[test]
fn the_built_in_rules_have_the_reference_parameters() {
    let manifest = common::json("early_fav/manifest.json");
    let want = manifest["rules"].as_object().unwrap();
    let rules = builtin_fav_rules();
    assert_eq!(rules.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["early_fav", "early_fav_allhours", "early_fav_93"]);
    assert_eq!(rules.len(), want.len());
    for r in &rules {
        let w = &want[&r.name];
        assert_eq!((r.lo, r.hi, r.hour_block, r.min_s_left, FAV_MAX_S_LEFT), (w["lo"].as_f64().unwrap(), w["hi"].as_f64().unwrap(), w["hourblock"].as_bool().unwrap(), w["min_s_left"].as_f64().unwrap(), w["max_s_left"].as_f64().unwrap()), "{}", r.name);
    }
}

/// Each window's quotes from latest to earliest s_left, once per source: the first trade of each rule
/// is the reference's first trade, for all 1,851 of them.
#[test]
fn early_fav_replay_gives_the_golden_first_trade_of_every_window() {
    let raw = common::gunzip("early_fav/window_trades.jsonl.gz");
    let manifest = common::json("early_fav/manifest.json");
    assert_eq!(common::sha256_hex(&raw), manifest["window_trades_sha256_uncompressed"].as_str().unwrap());
    let want = common::rows(&raw);
    let mut windows: BTreeMap<(String, String), Vec<Value>> = BTreeMap::new();
    for case in cases() {
        let src = case["src"].as_str().unwrap().to_string();
        if src != "edge" {
            windows.entry((src, case["ticker"].as_str().unwrap().to_string())).or_default().push(case);
        }
    }
    let mut got: BTreeMap<(String, String, String), (i64, &'static str, f64)> = BTreeMap::new();
    for ((src, ticker), seq) in windows.iter_mut() {
        seq.sort_by_key(|c| -c["s_left"].as_i64().unwrap());
        for rule in builtin_fav_rules() {
            let mut fired = false;
            for case in seq.iter() {
                let mut c = check(case, fired);
                c.quote_age_ms = 0;
                if let FavOutcome::Trade { side, price } = fav_decide(&rule, &c) {
                    assert!(!fired);
                    fired = true;
                    got.insert((src.clone(), rule.name.clone(), ticker.clone()), (case["s_left"].as_i64().unwrap(), side.as_str(), price));
                }
            }
        }
    }
    assert_eq!(got.len(), want.len(), "first trades");
    let mut ok = 0usize;
    for w in &want {
        let key = (w["src"].as_str().unwrap().to_string(), w["rule"].as_str().unwrap().to_string(), w["ticker"].as_str().unwrap().to_string());
        let g = got.get(&key).unwrap_or_else(|| panic!("no trade for {}", w));
        assert_eq!((g.0, g.1), (w["s_left"].as_i64().unwrap(), w["side"].as_str().unwrap()), "{}", w);
        assert!((g.2 - w["ask"].as_f64().unwrap()).abs() < 1e-9, "{}", w);
        ok += 1;
    }
    println!("early favourite golden window trades: {} of {}", ok, want.len());
    assert_eq!(want.len(), 1_851);
    assert_eq!(want.len() as u64, manifest["window_trades"].as_u64().unwrap());
}
