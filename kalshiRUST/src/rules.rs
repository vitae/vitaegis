/// The two trading decisions, as pure functions: inputs in, outcome out. No clock, file, network or
/// global is read here; the bot, the tests and replay all call the same code.
use std::collections::VecDeque;
use std::ops::Range;

use crate::models::{self, Edge, Side};

/// Sharp-rise rule, the only trade NORMAL makes: at each check it buys the side whose mid rose over the
/// prior 60 s, if the rise and price fit (smallest rise, lowest price, highest price), once a window.
/// The wide 25c rule (30-82c at 5, 4, 3, 2 and 1 min) with its two losing parts cut: the 2-minute check
/// (65% wins, -$0.08 a trade) and the 50-65c band (61% wins, +$0.07 a trade). On 3,396 windows (Sep 28
/// to Nov 3): 374 trades, 10.1 a day, 74% wins, $0.48 a trade after fees, $0.17 paying 2c more, test
/// third 80% wins, 24 of 37 days up, worst day -$20. The band cut was chosen on the same month, so
/// expect less.
pub const SHARP_RULES: &[(f64, f64, f64)] = &[(0.25, 0.30, 0.49), (0.25, 0.66, 0.82)];
pub const SHARP_CHECKS_SECS_LEFT: &[f64] = &[300.0, 240.0, 180.0, 60.0];
pub const SHARP_LOOKBACK_SECS: i64 = 60;
/// A check this late, or a lookback this far short of 60 s, is skipped.
pub const SHARP_SLACK_SECS: i64 = 5;
/// Win rate above price used for expected profit, below the 7.4c measured.
pub const SHARP_EDGE: f64 = 0.05;
/// The sharp-rise trade must agree with BTC's move over the prior hour: this window's strike against the
/// strike of the window that closed an hour earlier. On the month the trades that agree are 198 of 374,
/// 79% wins, $0.91 a trade, positive in every third (test third 86% wins), worst day -$11; the 171 against
/// are 68% wins and -$0.05 a trade. 15, 30 and 120 minute horizons keep the profit too, so 60 is no knife edge.
pub const TREND_SECS: i64 = 3600;
/// No trade once BTC has moved this share of the strike over that hour. On 6,130 windows (Sep 28 to Dec 3)
/// the trades after a move this big are the whole loss since the rule went live on Nov 5: 45 trades, 47%
/// wins at 66c, -$78 at $5, losing in both halves, against 131 smaller-move trades at 72% wins and +$34.
/// Before Nov 5 they were 34 trades and +$23. Caps from 0.25% to 0.5% all keep the later weeks positive.
pub const TREND_MAX_MOVE: f64 = 0.004;
/// Never buy a side whose mid fell by this much over the lookback.
pub const FALLING_LOOKBACK_SECS: i64 = 30;
pub const FALLING_MOVE: f64 = 0.01;
/// Too little history to rule out a fall counts as falling.
pub const FALLING_MIN_HISTORY_SECS: i64 = 15;

/// Whether `side`'s mid is falling, from (time, YES mid) samples, oldest first.
pub fn side_is_falling(samples: &VecDeque<(i64, f64)>, side: Side, now: i64) -> bool {
    let Some(&(_, latest)) = samples.back() else { return true };
    let Some(&(then_ts, then)) = samples.iter().find(|(t, _)| *t >= now - FALLING_LOOKBACK_SECS) else { return true };
    if now - then_ts < FALLING_MIN_HISTORY_SECS {
        return true;
    }
    let change = match side {
        Side::Yes => latest - then,
        Side::No => then - latest,
    };
    change <= -FALLING_MOVE
}

/// How far the YES mid moved over the sharp-rise lookback, from (time, YES mid) samples, oldest first.
/// None when the samples do not reach back far enough.
pub fn sharp_move(samples: &VecDeque<(i64, f64)>, now: i64) -> Option<f64> {
    let &(_, latest) = samples.back()?;
    let &(then_ts, then) = samples.iter().find(|(t, _)| *t >= now - SHARP_LOOKBACK_SECS)?;
    (now - then_ts >= SHARP_LOOKBACK_SECS - SHARP_SLACK_SECS).then_some(latest - then)
}

pub fn trend_agrees(trend: f64, side: Side) -> bool {
    match side {
        Side::Yes => trend > 0.0,
        Side::No => trend < 0.0,
    }
}

pub fn trend_stretched(trend: f64, strike: f64) -> bool {
    strike > 0.0 && trend.abs() / strike >= TREND_MAX_MOVE
}

/// What the sharp-rise slot would buy after a 60 s move in the YES mid, or None when the rise and price
/// fit no rule, or expected profit after fees is not positive.
pub fn sharp_entry(moved: f64, yes_bid: f64, yes_ask: f64) -> Option<Edge> {
    rule_entry(SHARP_RULES, moved, yes_bid, yes_ask)
}

pub fn rule_entry(rules: &[(f64, f64, f64)], moved: f64, yes_bid: f64, yes_ask: f64) -> Option<Edge> {
    let side = if moved > 0.0 { Side::Yes } else { Side::No };
    let price = match side {
        Side::Yes => yes_ask,
        Side::No => 1.0 - yes_bid,
    };
    if !rules.iter().any(|(rise, lo, hi)| moved.abs() >= rise - 1e-9 && price >= lo - 1e-9 && price <= hi + 1e-9) {
        return None;
    }
    let p_win = (price + SHARP_EDGE).min(1.0);
    let p_yes = match side {
        Side::Yes => p_win,
        Side::No => 1.0 - p_win,
    };
    let cents = models::ev_cents(p_yes, side, price);
    (cents > 0.0).then_some(Edge { side, price, cents, p_yes })
}

/// Everything one sharp-rise check reads.
#[derive(Debug, Clone, Copy)]
pub struct SharpCheck<'a> {
    /// Seconds to the window's close when the check runs, and the moment it was due (300, 240, 180 or 60).
    pub secs_left: f64,
    pub check_secs_left: f64,
    pub now: i64,
    pub yes_bid: Option<f64>,
    pub yes_ask: Option<f64>,
    /// (time, YES mid) samples, oldest first.
    pub mid_samples: &'a VecDeque<(i64, f64)>,
    /// BTC's move over the prior hour in dollars, and this window's strike.
    pub hour_trend: Option<f64>,
    pub strike: f64,
    /// The side of a trade already made in this window by another slot. One sharp-rise trade a window is
    /// the caller's job: this function does not know whether the slot has traded.
    pub window_side: Option<Side>,
}

/// What a sharp-rise check decided. The skips are listed in the order they are tested.
#[derive(Debug, Clone, Copy)]
pub enum SharpOutcome {
    LateCheck,
    NoHistory,
    NoRule { moved: f64 },
    AgainstWindowSide { edge: Edge },
    TrendMissing { edge: Edge },
    TrendAgainst { edge: Edge, trend: f64 },
    TrendStretched { edge: Edge, trend: f64 },
    Falling { edge: Edge },
    Trade { edge: Edge, moved: f64 },
}

impl SharpOutcome {
    pub fn name(&self) -> &'static str {
        match self {
            SharpOutcome::LateCheck => "late_check",
            SharpOutcome::NoHistory => "no_history",
            SharpOutcome::NoRule { .. } => "no_rule",
            SharpOutcome::AgainstWindowSide { .. } => "against_window_side",
            SharpOutcome::TrendMissing { .. } => "trend_missing",
            SharpOutcome::TrendAgainst { .. } => "trend_against",
            SharpOutcome::TrendStretched { .. } => "trend_stretched",
            SharpOutcome::Falling { .. } => "falling",
            SharpOutcome::Trade { .. } => "trade",
        }
    }
}

/// The live sharp-rise decision for one check.
pub fn sharp_decide(c: &SharpCheck) -> SharpOutcome {
    if c.secs_left < c.check_secs_left - SHARP_SLACK_SECS as f64 {
        return SharpOutcome::LateCheck;
    }
    let (Some(bid), Some(ask), Some(moved)) = (c.yes_bid, c.yes_ask, sharp_move(c.mid_samples, c.now)) else {
        return SharpOutcome::NoHistory;
    };
    let Some(edge) = sharp_entry(moved, bid, ask) else {
        return SharpOutcome::NoRule { moved };
    };
    if c.window_side.map_or(false, |w| w.as_str() != edge.side.as_str()) {
        return SharpOutcome::AgainstWindowSide { edge };
    }
    let Some(trend) = c.hour_trend else {
        return SharpOutcome::TrendMissing { edge };
    };
    if !trend_agrees(trend, edge.side) {
        return SharpOutcome::TrendAgainst { edge, trend };
    }
    if trend_stretched(trend, c.strike) {
        return SharpOutcome::TrendStretched { edge, trend };
    }
    if side_is_falling(c.mid_samples, edge.side, c.now) {
        return SharpOutcome::Falling { edge };
    }
    SharpOutcome::Trade { edge, moved }
}

/// Early-favourite family: buy the favourite early in the window when its ask sits in a high band.
/// A rule is active from the window's open (900 s left) until its own cutoff.
pub const FAV_MAX_S_LEFT: f64 = 900.0;
pub const FAV_MIN_S_LEFT: f64 = 480.0;
pub const FAV_BAND: (f64, f64) = (0.95, 0.98);
/// The comparison rule's wider band starts here.
pub const FAV_WIDE_LO: f64 = 0.93;
/// Windows whose close falls in these UTC hours (12:00 through 17:45) are skipped by a rule with the hour block.
pub const FAV_BLOCKED_HOURS_UTC: Range<i64> = 12..18;
/// A quote older than this is not acted on.
pub const FAV_MAX_QUOTE_AGE_MS: i64 = 5000;
const FAV_EPS: f64 = 1e-9;

#[derive(Debug, Clone, PartialEq)]
pub struct FavRule {
    pub name: String,
    /// Lowest and highest ask of the favourite the rule buys at.
    pub lo: f64,
    pub hi: f64,
    /// The rule stops looking once fewer seconds than this are left.
    pub min_s_left: f64,
    pub hour_block: bool,
}

/// The three built-in paper rules.
pub fn builtin_fav_rules() -> Vec<FavRule> {
    let rule = |name: &str, lo: f64, hour_block: bool| FavRule { name: name.to_string(), lo, hi: FAV_BAND.1, min_s_left: FAV_MIN_S_LEFT, hour_block };
    vec![rule("early_fav", FAV_BAND.0, true), rule("early_fav_allhours", FAV_BAND.0, false), rule("early_fav_93", FAV_WIDE_LO, true)]
}

/// Everything one early-favourite evaluation reads.
#[derive(Debug, Clone, Copy)]
pub struct FavCheck {
    pub yes_bid: Option<f64>,
    pub yes_ask: Option<f64>,
    pub s_left: f64,
    pub close_ts: i64,
    pub quote_age_ms: i64,
    /// Whether this rule has already fired in this window.
    pub fired: bool,
}

/// What an early-favourite evaluation decided. The skips are listed in the order they are tested.
#[derive(Debug, Clone, Copy)]
pub enum FavOutcome {
    AlreadyFired,
    NotActive,
    InvalidQuote,
    StaleQuote,
    NoFavourite,
    OutOfBand,
    BlockedHour,
    Trade { side: Side, price: f64 },
}

impl FavOutcome {
    pub fn name(&self) -> &'static str {
        match self {
            FavOutcome::AlreadyFired => "already_fired",
            FavOutcome::NotActive => "not_active",
            FavOutcome::InvalidQuote => "invalid_quote",
            FavOutcome::StaleQuote => "stale_quote",
            FavOutcome::NoFavourite => "no_favourite",
            FavOutcome::OutOfBand => "out_of_band",
            FavOutcome::BlockedHour => "blocked_hour",
            FavOutcome::Trade { .. } => "trade",
        }
    }
}

/// The early-favourite decision for one rule on one quote.
pub fn fav_decide(rule: &FavRule, c: &FavCheck) -> FavOutcome {
    if c.fired {
        return FavOutcome::AlreadyFired;
    }
    if c.s_left < rule.min_s_left || c.s_left > FAV_MAX_S_LEFT {
        return FavOutcome::NotActive;
    }
    let (Some(bid), Some(ask)) = (c.yes_bid, c.yes_ask) else {
        return FavOutcome::InvalidQuote;
    };
    if !(0.0 < bid && bid <= ask && ask < 1.0) {
        return FavOutcome::InvalidQuote;
    }
    if c.quote_age_ms > FAV_MAX_QUOTE_AGE_MS {
        return FavOutcome::StaleQuote;
    }
    let mid = (bid + ask) / 2.0;
    if (mid - 0.5).abs() <= FAV_EPS {
        return FavOutcome::NoFavourite;
    }
    let side = if mid > 0.5 { Side::Yes } else { Side::No };
    let price = match side {
        Side::Yes => ask,
        Side::No => 1.0 - bid,
    };
    if price < rule.lo - FAV_EPS || price > rule.hi + FAV_EPS {
        return FavOutcome::OutOfBand;
    }
    if rule.hour_block && FAV_BLOCKED_HOURS_UTC.contains(&(c.close_ts.rem_euclid(86_400) / 3600)) {
        return FavOutcome::BlockedHour;
    }
    FavOutcome::Trade { side, price: (price * 1e6).round() / 1e6 }
}
