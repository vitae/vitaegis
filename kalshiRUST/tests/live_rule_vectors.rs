//! Hand-written vectors for the sharp-rise skips the golden cases cannot reach, in the order the
//! pre-mission `run_window` tested them (src/main.rs at 0cf69983, lines 1074-1113): a late check or
//! missing history, no rule, against the side already traded, the hour trend, its cap, the falling price.

use kalshi_btc_bot::models::Side;
use kalshi_btc_bot::rules::{sharp_decide, SharpCheck, SharpOutcome};
use std::collections::VecDeque;

const NOW: i64 = 1_796_400_000;
const STRIKE: f64 = 90_000.0;

#[derive(Clone)]
struct Vector {
    secs_left: f64,
    check_secs_left: f64,
    yes_bid: Option<f64>,
    yes_ask: Option<f64>,
    /// (seconds before now, YES mid)
    history: Vec<(i64, f64)>,
    hour_trend: Option<f64>,
    window_side: Option<Side>,
}

/// YES rose 27c in a minute to 71c/73c with BTC up $100 on the hour: a trade.
fn rise() -> Vector {
    Vector {
        secs_left: 300.0,
        check_secs_left: 300.0,
        yes_bid: Some(0.71),
        yes_ask: Some(0.73),
        history: vec![(60, 0.45), (30, 0.60), (0, 0.72)],
        hour_trend: Some(100.0),
        window_side: None,
    }
}

/// The mirror: YES fell 27c to 27c/29c, so NO costs 73c, with BTC down $100.
fn fall() -> Vector {
    Vector { yes_bid: Some(0.27), yes_ask: Some(0.29), history: vec![(60, 0.55), (30, 0.40), (0, 0.28)], hour_trend: Some(-100.0), ..rise() }
}

fn decide(v: &Vector) -> SharpOutcome {
    let mid_samples: VecDeque<(i64, f64)> = v.history.iter().map(|(ago, mid)| (NOW - ago, *mid)).collect();
    sharp_decide(&SharpCheck {
        secs_left: v.secs_left,
        check_secs_left: v.check_secs_left,
        now: NOW,
        yes_bid: v.yes_bid,
        yes_ask: v.yes_ask,
        mid_samples: &mid_samples,
        hour_trend: v.hour_trend,
        strike: STRIKE,
        window_side: v.window_side,
    })
}

fn name(v: &Vector) -> &'static str {
    decide(v).name()
}

#[test]
fn the_base_vectors_trade() {
    match decide(&rise()) {
        SharpOutcome::Trade { edge, moved } => {
            assert_eq!(edge.side.as_str(), "yes");
            assert!((edge.price - 0.73).abs() < 1e-9 && (moved - 0.27).abs() < 1e-9);
        }
        other => panic!("{:?}", other),
    }
    match decide(&fall()) {
        SharpOutcome::Trade { edge, moved } => {
            assert_eq!(edge.side.as_str(), "no");
            assert!((edge.price - 0.73).abs() < 1e-9 && (moved + 0.27).abs() < 1e-9);
        }
        other => panic!("{:?}", other),
    }
}

#[test]
fn a_check_more_than_five_seconds_late_is_skipped_before_anything_else() {
    assert_eq!(name(&Vector { secs_left: 295.0, ..rise() }), "trade");
    assert_eq!(name(&Vector { secs_left: 294.9, ..rise() }), "late_check");
    assert_eq!(name(&Vector { secs_left: 54.0, check_secs_left: 60.0, ..rise() }), "late_check");
    assert_eq!(name(&Vector { secs_left: 55.0, check_secs_left: 60.0, ..rise() }), "trade");
    // Late outranks every later skip.
    assert_eq!(name(&Vector { secs_left: 290.0, window_side: Some(Side::No), hour_trend: None, ..rise() }), "late_check");
}

#[test]
fn price_history_shorter_than_55_seconds_is_no_history() {
    assert_eq!(name(&Vector { history: vec![(55, 0.45), (30, 0.60), (0, 0.72)], ..rise() }), "trade");
    assert_eq!(name(&Vector { history: vec![(54, 0.45), (30, 0.60), (0, 0.72)], ..rise() }), "no_history");
    assert_eq!(name(&Vector { history: vec![(0, 0.72)], ..rise() }), "no_history");
    assert_eq!(name(&Vector { history: vec![], ..rise() }), "no_history");
    assert_eq!(name(&Vector { yes_bid: None, ..rise() }), "no_history");
    assert_eq!(name(&Vector { yes_ask: None, ..rise() }), "no_history");
    // No history outranks every later skip.
    assert_eq!(name(&Vector { history: vec![(54, 0.45), (0, 0.72)], window_side: Some(Side::No), hour_trend: Some(-900.0), ..rise() }), "no_history");
}

#[test]
fn no_rule_comes_before_the_side_already_traded() {
    let small = Vector { history: vec![(60, 0.62), (30, 0.67), (0, 0.72)], ..rise() };
    assert_eq!(name(&small), "no_rule");
    assert_eq!(name(&Vector { window_side: Some(Side::No), hour_trend: None, ..small }), "no_rule");
}

#[test]
fn a_signal_against_the_side_already_traded_is_skipped_before_the_trend_is_read() {
    assert_eq!(name(&Vector { window_side: Some(Side::Yes), ..rise() }), "trade");
    assert_eq!(name(&Vector { window_side: Some(Side::No), ..rise() }), "against_window_side");
    assert_eq!(name(&Vector { window_side: Some(Side::Yes), ..fall() }), "against_window_side");
    assert_eq!(name(&Vector { window_side: Some(Side::No), ..fall() }), "trade");
    assert_eq!(name(&Vector { window_side: Some(Side::No), hour_trend: None, ..rise() }), "against_window_side");
    assert_eq!(name(&Vector { window_side: Some(Side::No), hour_trend: Some(-100.0), ..rise() }), "against_window_side");
    assert_eq!(name(&Vector { window_side: Some(Side::No), hour_trend: Some(900.0), ..rise() }), "against_window_side");
}

#[test]
fn the_trend_must_exist_and_agree_before_its_size_is_tested() {
    assert_eq!(name(&Vector { hour_trend: None, ..rise() }), "trend_missing");
    assert_eq!(name(&Vector { hour_trend: Some(-100.0), ..rise() }), "trend_against");
    assert_eq!(name(&Vector { hour_trend: Some(0.0), ..rise() }), "trend_against");
    assert_eq!(name(&Vector { hour_trend: Some(0.0), ..fall() }), "trend_against");
    assert_eq!(name(&Vector { hour_trend: Some(100.0), ..fall() }), "trend_against");
    // Against and past the cap: against is the reason.
    assert_eq!(name(&Vector { hour_trend: Some(-900.0), ..rise() }), "trend_against");
}

#[test]
fn a_move_of_0_4_percent_of_the_strike_is_stretched_before_the_falling_price_is_tested() {
    assert_eq!(name(&Vector { hour_trend: Some(359.0), ..rise() }), "trade");
    assert_eq!(name(&Vector { hour_trend: Some(360.0), ..rise() }), "trend_stretched");
    assert_eq!(name(&Vector { hour_trend: Some(-359.0), ..fall() }), "trade");
    assert_eq!(name(&Vector { hour_trend: Some(-360.0), ..fall() }), "trend_stretched");
    let falling = vec![(60, 0.45), (30, 0.74), (0, 0.72)];
    assert_eq!(name(&Vector { hour_trend: Some(900.0), history: falling, ..rise() }), "trend_stretched");
}

#[test]
fn a_side_whose_price_fell_over_the_last_30_seconds_is_not_bought() {
    assert_eq!(name(&Vector { history: vec![(60, 0.45), (30, 0.74), (0, 0.72)], ..rise() }), "falling");
    assert_eq!(name(&Vector { history: vec![(60, 0.45), (30, 0.725), (0, 0.72)], ..rise() }), "trade");
    assert_eq!(name(&Vector { history: vec![(60, 0.55), (30, 0.26), (0, 0.28)], ..fall() }), "falling");
    assert_eq!(name(&Vector { history: vec![(60, 0.55), (30, 0.275), (0, 0.28)], ..fall() }), "trade");
    // The fall is measured from the first sample inside the 30 s, not from the 60 s one.
    assert_eq!(name(&Vector { history: vec![(60, 0.45), (31, 0.90), (29, 0.74), (0, 0.72)], ..rise() }), "falling");
    assert_eq!(name(&Vector { history: vec![(60, 0.45), (31, 0.90), (29, 0.72), (0, 0.72)], ..rise() }), "trade");
}

#[test]
fn under_15_seconds_of_history_inside_the_30_counts_as_falling() {
    assert_eq!(name(&Vector { history: vec![(60, 0.45), (14, 0.60), (0, 0.72)], ..rise() }), "falling");
    assert_eq!(name(&Vector { history: vec![(60, 0.45), (15, 0.60), (0, 0.72)], ..rise() }), "trade");
    assert_eq!(name(&Vector { history: vec![(60, 0.45), (0, 0.72)], ..rise() }), "falling");
    assert_eq!(name(&Vector { history: vec![(60, 0.55), (10, 0.40), (0, 0.28)], ..fall() }), "falling");
}
