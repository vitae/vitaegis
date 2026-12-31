use kalshi_btc_bot::{analytics, guard, models, paper, scanner, settle, supa, vol};

use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Instant;
use std::{env, fs};
use tokio::sync::Mutex;
use tokio::time::{sleep, Duration};
use tokio_tungstenite::tungstenite::handshake::client::Request;
use tokio_tungstenite::{connect_async, tungstenite::protocol::Message};

use analytics::{ExecutionSignal, KalshiBookTop, KxBtc15mEngine};
use models::{best_edge, clamp_binding, clamp_prob, prob_above, taker_fee, tradable_price, v2_fill_cost, v2_order_terms, Side};
use paper::{Trade, TradeBook};
use kalshi_btc_bot::{analog, breaker, combo, ext, fairvalue, replay, gauge, gold, learn, maker_loop, online, reconcile, regime, topup, ufc, watch};
use scanner::ScanConfig;
use std::collections::VecDeque;
use supa::Supa;
use vol::SharedVol;

/// KXBTC15M settles on the 60-second BRTI average before close; its midpoint is ~30 s out.
const SETTLEMENT_LEAD_SECS: f64 = 30.0;
/// Lookback for the late-window momentum term.
const MOMENTUM_LOOKBACK_SECS: i64 = 120;
/// The settlement engine takes over this many seconds before close.
const SETTLE_WINDOW_SECS: f64 = 90.0;
/// Too close to settlement to get an order through.
const SETTLE_MIN_SECS_LEFT: f64 = 4.0;
/// A window's second settlement trade waits this long after the first, so it is a new
/// opportunity rather than the same one at a worse price.
const SETTLE_REENTRY_SECS: i64 = 10;
/// A window's second trade must rest on this many published settlement prints: a
/// calculation, not a projection.
const SETTLE_SECOND_MIN_KNOWN: usize = 15;
/// Sharp-rise rule, the only trade NORMAL makes: at each check it buys the side whose mid rose over the
/// prior 60 s, if the rise and price fit (smallest rise, lowest price, highest price), once a window.
/// The wide 25c rule (30-82c at 5, 4, 3, 2 and 1 min) with its two losing parts cut: the 2-minute check
/// (65% wins, -$0.08 a trade) and the 50-65c band (61% wins, +$0.07 a trade). On 3,396 windows (Sep 28
/// to Nov 3): 374 trades, 10.1 a day, 74% wins, $0.48 a trade after fees, $0.17 paying 2c more, test
/// third 80% wins, 24 of 37 days up, worst day -$20. The band cut was chosen on the same month, so
/// expect less.
/// Dec 10 (owner: "keep sharp rise but improve it"): the 30-49c band is out. A replay of every window Nov 2 to Dec 10 on
/// the status heartbeats won 20 of 54 there (-$41 at $5) and lost in each of the three periods (Nov 2-19, Nov 20-Dec 4,
/// Dec 5-10); both of the paper account's Dec 10 sharp-rise losses were in it (47c, 41c). The 66-82c band won 171 of 213
/// (+$70) and made money in every period, near the strike too (z under 0.3: 43 of 55, +$20), so no distance floor was added.
/// Dec 11 (owner: "fix sim hermes and sim sharp-rise slot so they perform better with more profit and less losses"): 66-72c
/// only. Same replay: 66-72c won 65 of 78 (83%, +$73 at $5) and made money in every period and at every check; 73-82c won
/// 115 of 146 (79%) for +$4, flat or losing Nov 20-Dec 10. Half the trades, a third of the losses, the same profit.
const SHARP_RULES: &[(f64, f64, f64)] = &[(0.25, 0.66, 0.72)];
const SHARP_CHECKS_SECS_LEFT: &[f64] = &[300.0, 240.0, 180.0, 60.0];
/// The sharp-rise rule was taken out of live trading by the owner on Dec 5 as the least profitable of three:
/// 48 replay trades, 70.8% wins, about $0.55 a day, all of it from the second half of the test.
/// Back Dec 10 17:49 UTC on the $1,000 paper account only (owner: "reinclude sharp rise"), with every check the live rule had.
const SHARP_RISE_LIVE: bool = false;
/// Dec 13 03:44 UTC (owner: "whenever a paper bet is made, make a live bet at the same time"): each paper sharp-rise buy
/// also places a real $20 order (LIVE_STAKE_DOLLARS) on the same side, if the real account's window side allows it. On
/// from the 04:15 UTC restart; Late and Hermes stay paper, never live (owner 03:52 UTC).
/// Dec 17 15:46 UTC (owner: "yes i want it live, restart"): sharp rise real again at the flat stake, one slot per window (paper 2 of 8, +$229.58 since the Dec 10 reset).
const SHARP_REAL: bool = false;
/// Dec 8, the owner: "only keep rules above 65%". Of the rules with real trades, dip (0 of 1), chart (0 of 1), comeback
/// (0 of 3) and comeback8 (1 of 3) are under it. The other three were already paper; this takes the dip rule out of
/// real money too, whatever the tuner's switch says.
const DIP_LIVE: bool = false;
const SHARP_LOOKBACK_SECS: i64 = 60;
/// A check this late, or a lookback this far short of 60 s, is skipped.
const SHARP_SLACK_SECS: i64 = 5;
/// Win rate above price used for expected profit, below the 7.4c measured.
const SHARP_EDGE: f64 = 0.05;
/// The sharp-rise trade must agree with BTC's move over the prior hour: this window's strike against the
/// strike of the window that closed an hour earlier. On the month the trades that agree are 198 of 374,
/// 79% wins, $0.91 a trade, positive in every third (test third 86% wins), worst day -$11; the 171 against
/// are 68% wins and -$0.05 a trade. 15, 30 and 120 minute horizons keep the profit too, so 60 is no knife edge.
const TREND_SECS: i64 = 3600;
/// No trade once BTC has moved this share of the strike over that hour. On 6,130 windows (Sep 28 to Dec 3)
/// the trades after a move this big are the whole loss since the rule went live on Nov 5: 45 trades, 47%
/// wins at 66c, -$78 at $5, losing in both halves, against 131 smaller-move trades at 72% wins and +$34.
/// Before Nov 5 they were 34 trades and +$23. Caps from 0.25% to 0.5% all keep the later weeks positive.
const TREND_MAX_MOVE: f64 = 0.004;
/// The early favourite: buy the side asking 95c to 98c with 8 minutes or more left, in windows that open
/// outside 12:00 to 18:00 UTC. See the Dec 4 read in STRATEGY.md.
const FAV_MIN_PRICE: f64 = 0.95;
const FAV_MAX_PRICE: f64 = 0.98;
const FAV_MIN_SECS_LEFT: f64 = 480.0;
/// Dec 10, owner: "skipping UTC hours 0 to 17, why? remove this". No hours are skipped, and the tuner's
/// fav_skip_hours is ignored (the Dec 8 hour-of-day study found no hour that held out of sample).
const FAV_SKIP_UTC_HOURS: std::ops::Range<u32> = 0..0;
/// The favourite trades only on a win rate the tuner measured over at least this many replay trades. Its
/// lower confidence bound has to beat the resting price plus a taker fee, so with no measurement it does not trade.
const FAV_MIN_SAMPLE: u64 = 100;
/// The favourite is skipped when BTC is closer to the strike than this share of it: 7 such first quotes in the
/// records lost 2, against 6 losses in the other 176. A small sample, kept because the filter only removes trades.
const FAV_MIN_GAP: f64 = 0.0015;
/// The share of the Kelly stake bet on the measured edge.
const FAV_KELLY_FRACTION: f64 = 0.25;
/// How long the favourite's resting bid stays on the book. Kalshi pushes its fills over the websocket and a
/// quote that no longer supports the bid cancels it at once; the order is also read every
/// FAV_REST_POLL_SECS in case a push is missed.
const FAV_REST_SECS: i64 = 60;
const FAV_REST_POLL_SECS: u64 = 2;
/// With no measured edge the favourite still bids this many dollars live (PROBE_DOLLARS, 0 turns it off), so
/// the owner can watch real fills. It is a cost, not a strategy: the measured expectation is about -1c a contract.
const PROBE_DOLLARS_DEFAULT: f64 = 1.0;
/// Off since Dec 8, 11:00 UTC: with real money the favourite took 8 trades, won 6 and lost $8.04, and at 95c to 98c
/// one loss costs twenty or more wins. A live bot skips the slot; a paper bot still runs it.
const FAV_LIVE: bool = false;
/// Paper trades (source "shadow") record what each idea would have made after the taker fee, at this stake.
/// They take no room in a window and never reach Kalshi.
const SHADOW_DOLLARS: f64 = 5.0;
/// The paper ideas that bought the 55c to 80c leader with 5 minutes or more left are all retired. The early leader
/// on BTC's last-minute move (with it, and after a pullback), the BTC jump and the settlement idea at 45 s went
/// Dec 6 morning: scored one trade a window and side, they lost money. The lead idea, which bought that leader once
/// BTC sat 0.12% past the strike its way and kept buying every 30 s, went Dec 6 evening: 408 of 629 (65%) on paper
/// over the 12 hours BTC ran from $43.6k to $47k, for -$258.63, because a 65% win rate at 70c loses after fees and
/// the entries piled up in the 22 windows where BTC crossed back through the strike (-$496 of the loss).
/// What the bot says while a live account waits for its deposit.
fn waiting_message(balance: f64) -> String {
    format!("LIVE_TRADING=true but the Kalshi balance is ${:.2}: waiting for a deposit of ${:.0} or more, checked every window; paper ideas keep scoring meanwhile", balance, MIN_LIVE_BALANCE)
}

const FAV_RETRY_SECS: i64 = 10;
const FAV_MAX_ATTEMPTS: u32 = 3;
const FAV_EARLY_SECS_LEFT: f64 = 600.0;
/// With more than FAV_EARLY_SECS_LEFT left the favourite is taken from this price up: floor 93c took 102 replay trades, 101 wins, $15.79 at +1c against $9.88, both halves ahead.
/// 92c added four losses, so this floor has no room under it.
const FAV_EARLY_MIN_PRICE: f64 = 0.93;
/// The dip rule: the first time in a window a side is offered at 70c to 75c with 3 or more minutes left, it is
/// bought if that same side cost more 45 to 90 seconds earlier. Replay Nov 4 to Dec 5: 65 trades, 83.1% wins
/// against 75.2% needed, ahead in all four quarters. It is one of 14 cuts of a band that loses overall, so the
/// owner put it live on Dec 5 against the advice to paper it first; the tuner switches it off if it loses.
const DIP_MIN_PRICE: f64 = 0.70;
const DIP_MAX_PRICE: f64 = 0.75;
const DIP_MIN_SECS_LEFT: f64 = 180.0;
const DIP_LOOKBACK_MIN_SECS: i64 = 45;
const DIP_LOOKBACK_MAX_SECS: i64 = 90;
const DIP_P_WIN: f64 = 0.80;
const DIP_CUSHION: f64 = 0.01;
/// The chart rule: with 8 minutes or more left, buy a side asking 50c to 89c when a driftless walk on BTC
/// (distance to the strike over the last hour's one-minute volatility) rates it 10c or more above its ask.
/// Replay Nov 2 to Dec 5 on 1,559 windows: 175 trades, 77.7% wins at 68c against 70.5% needed paying 1c more,
/// all three thirds ahead, the same with a fill 15 seconds late. Under 8 minutes the same gap lost and an 8c
/// gap lost in the first third, so both limits were picked on the data they are scored on. It went live on
/// Dec 5 and back to paper within the hour: on one-minute candles from Sep 28 to Nov 2, weeks the rule was not
/// chosen on, it took 201 trades, won 65.2% at 65.5c against 68.1% needed and lost $25. It now records paper
/// trades only (source "shadow", rule "chart") from Dec 5 to Dec 7; since then IDEAS_LIVE mirrors it for real with the
/// other ideas (`mirror_live`).
const CHART_MIN_PRICE: f64 = 0.50;
const CHART_MAX_PRICE: f64 = 0.89;
const CHART_MIN_SECS_LEFT: f64 = 480.0;
const CHART_MIN_EDGE: f64 = 0.10;
/// The gap rule (Dec 9, owner: "bet only on those gaps and skip everything else"), on the simulated account only. A
/// chart-only model, no Kalshi price in it, gives P(up) from BTC's distance to the strike in sigmas (one-hour and
/// fifteen-minute volatility), its 1, 3, 5 and 15 minute moves in sigmas, and the ratio of the two volatilities
/// (logistic fit, no intercept, on 1,793 windows Nov 2 to Dec 9 from the bot's own heartbeats). Alone it calls UP or
/// DOWN no better than the market (70.4% against 70.2% on unseen weeks). Buying the side it rates 8c or more above
/// the ask plus fee, once a window with 14 to 5 minutes left, held on both unseen halves with fills 30 s late and 1c
/// worse: +9.4% on 108 trades (Dec), +7.8% on 307 (Nov). Sides asking 50c or more: about 74% won, +5%. Paper until it
/// has 150 settled trades above break-even.
const GAP_COEF: [f64; 7] = [1.5098, 0.3736, 0.0194, -0.0256, -0.0300, -0.1635, -0.0466];
const GAP_MIN_EDGE: f64 = 0.08;
const GAP_MIN_PRICE: f64 = 0.50;
const GAP_MAX_PRICE: f64 = 0.95;
const GAP_MIN_SECS_LEFT: f64 = 300.0;
/// Dec 9 review of the first paper day (owner: "fix all of these"): the 20%-of-balance rebuys every 30 s took the
/// account from $2,288 to $28, so the rule is back to what was backtested, one fixed bet a window. Entries with 12.5+
/// minutes left won 31% and entries within $50 of the strike 41%, so both are skipped. The model's picks were rated
/// 76% and won 58%: replayed on 1,861 windows, where it disagreed with Kalshi by 8c+ the result landed about halfway
/// between the two in December (model 56%, market 47%, actual 52%), so the model's chance is pulled halfway to the
/// market's mid before the 8c test.
const GAP_MAX_SECS_LEFT: f64 = 720.0;
const GAP_MIN_STRIKE_DOLLARS: f64 = 50.0;
const GAP_MARKET_WEIGHT: f64 = 0.5;
const GAP_STAKE_DOLLARS: f64 = 10.0;
/// The self-learning model (src/online.rs), simulated account and, since Dec 12, the real one: it learns from every second 14 to 1 minutes
/// before the close and bets once a window, 12 to 2 minutes left, on a side asking 20c to 90c that it rates 5c or more
/// over the ask and the fee, $10 flat. It starts as Kalshi's price, so it bets only once its learned weights move it off
/// the price.
const LEARNER_FILE: &str = "learner.json";
const ANALOG_FILE: &str = "analogs.jsonl";
const LEARN_MIN_SECS_LEFT: f64 = 60.0;
const LEARN_MAX_SECS_LEFT: f64 = 840.0;
const LEARN_BET_MIN_SECS_LEFT: f64 = 120.0;
const LEARN_BET_MAX_SECS_LEFT: f64 = 720.0;
/// Dec 16, owner: "the 7 to 10 minute slice is the weakest ... we should remove this". Learn buys Dec 10-16 with 7-10 minutes
/// left won 73% and lost 16% of stake on paper (45 buys) and 9% real (10); 10+ min won 80% (+19%), under 7 min 79% (+18%).
const LEARN_SKIP_FROM_SECS_LEFT: f64 = 420.0;
const LEARN_SKIP_TO_SECS_LEFT: f64 = 600.0;
/// Dec 20, owner "yes" to a paper test: no paper learn buy with BTC LEARN_PAPER_MAX_STRIKE_DOLLARS or more from the strike.
/// Learn buys Dec 10-20 at 50-79c: $100+ away won 70% on paper (-43% on stake, 23 buys) and 50% real (-61%, 6 buys);
/// every nearer band won 72-93% and profited. Paper only so the real leg stays the comparison; real money needs the owner's OK.
const LEARN_PAPER_MAX_STRIKE_DOLLARS: f64 = 100.0;
fn learn_paper_dist_ok(spot: f64, strike: f64) -> bool {
    (spot - strike).abs() < LEARN_PAPER_MAX_STRIKE_DOLLARS
}
/// Dec 20, owner: "predict where the price will end up at the end of the 15 minute window ... create this intricately".
/// Paper rule "forecast": BTC at the close ~ Normal(spot, FORECAST_VOL_SCALE x blended volatility x sqrt(secs left)), the
/// volatility the mean of the last 5 minutes' and last hour's, and P(up) = P(close above the strike). Dec 10-20 replay at 7-10
/// min left: its log loss beat Kalshi's price in both halves (0.4614 vs 0.4654 at 7m, 0.5318 vs 0.5409 at 10m; 5 and 3 min
/// left it did not), and the first 50-79c signal 5c over ask and fee each window won 73% at 67c, +3.7c a buy (+5.3 / +2.6c by
/// half, 464 windows). The 0.8 scale is fitted on the same data, so this is a paper trial. Paper only, once a window.
const FORECAST_ON: bool = true;
const FORECAST_VOL_SCALE: f64 = 0.8;
const FORECAST_MIN_SECS_LEFT: f64 = 405.0;
/// Dec 24 17:20 UTC, owner: Forecast buys from 14 minutes left (was 615 s) and after up to 2 strike crosses (was 1), paper and real.
/// Replay Dec 10-24 (1,306 windows, $100 a bet, fees in): 208-39 +$2,017 against 125-24 +$1,051, better in Dec 10-15, Dec 16-21 and after.
const FORECAST_MAX_SECS_LEFT: f64 = 840.0;
const FORECAST_MAX_CROSSES: u32 = 3;
/// Dec 24 18:32 UTC, owner "Yes" to a second Forecast bet, paper and real: the same side once more when, FORECAST_REBUY_GAP_SECS or
/// more after the first, Forecast still signals it with BTC 1.0+ sigmas ahead (1.0 in RISK too) at 79c or less. Replay Dec 10-24,
/// $100 a bet, fees in: 238-41 +$2,612 against 208-39 +$2,017; the 32 second bets won 30 (+$210 / +$313 / +$79 by period). Small sample.
const FORECAST_MAX_BUYS: u32 = 2;
/// Dec 26 05:10 UTC, owner: "halve forecast's real bet size and bet only when bitcoin is $90 or more from the strike". Real Forecast bets only
/// when BTC is FORECAST_REAL_MIN_DIST_USD or more from the strike and at FORECAST_REAL_SIZE_SHARE of the usual real stake; paper Forecast is
/// unchanged. Paper Forecast Dec 21-26: 85 bets, 70 won, +$707; the $90 line kept 13 (12 won, +$212) and blocks the three real losses of
/// Dec 24-26 (BTC $74, $54 and $60 from the strike); a lower line or a higher sigma line cut winners as fast as losers.
/// Dec 27 08:24 UTC, owner picked "55" (paper Forecast since Dec 21: $55+ from strike = 68 bets, 59 won, +$677 vs 116 bets, 96 won, +$943 with no line); full real stake (owner 08:15).
const FORECAST_REAL_MIN_DIST_USD: f64 = 55.0;
const FORECAST_REAL_SIZE_SHARE: f64 = 1.0;
const FORECAST_REBUY_GAP_SECS: i64 = 120;
/// Dec 25 03:17 UTC, owner: "change that forecast fix to wait only after a sharp move since that brings the most net profit". Forecast's first buy
/// of a window (paper and real) waits FORECAST_HOLD_SECS when BTC has moved FORECAST_SHARP_MOVE_USD or more toward the side in the last 60 s, the pattern
/// behind the Dec 24 4:21 PM HST real loss (NO at 76c after a $60 drop, then BTC came back over). It buys only if the same side still signals after the
/// wait (the 1-sigma gate re-checks then); a gap of 5 s or a side change restarts it, and the window is not dropped. Every other bet stays instant.
/// Replay of 73 paper Forecast bets Dec 21-25 at $100: 7 bets touched at $45, 3 losses, +$772 today -> about +$1,011; it rests on 3 losing trades.
const FORECAST_HOLD_SECS: i64 = 30;
const FORECAST_SHARP_MOVE_USD: f64 = 45.0;
const FORECAST_HOLD_ON: bool = true;
fn forecast_hold_ok(cand: &mut Option<(Side, i64, i64)>, side: Option<Side>, sharp: bool, now: i64, buys: u32) -> bool {
    let Some(s) = side else {
        *cand = None;
        return false;
    };
    if buys > 0 || !FORECAST_HOLD_ON {
        return true;
    }
    match *cand {
        Some((cs, since, seen)) if cs == s && now - seen <= 5 => {
            *cand = Some((cs, since, now));
            now - since >= FORECAST_HOLD_SECS
        }
        _ if sharp => {
            *cand = Some((s, now, now));
            false
        }
        _ => true,
    }
}
fn forecast_buy_due(buys: u32, first_side: Option<Side>, side: Side, secs_since_last: i64, sigmas_ahead: Option<f64>) -> bool {
    match buys {
        0 => true,
        n if n < FORECAST_MAX_BUYS => first_side == Some(side) && secs_since_last >= FORECAST_REBUY_GAP_SECS && sigmas_ahead.map_or(false, |z| z >= ONE_SIGMA_GATE),
        _ => false,
    }
}
/// Dec 21 20:36 UTC, owner: "don't select up when it is an obvious down". Every paper rule except forecast and final skips a
/// buy whose side the whole-window forecast gives under this chance of finishing right. Replay Dec 10-21 (constant volatility
/// approximation): 94 paper bets sat under 35% and 25 won (27%), about their price, so this removes bets that were priced fairly; it
/// is a guard against obvious wrong-way bets, not a measured gain.
const FORECAST_VETO_MIN: f64 = 0.35;
/// Dec 22 02:22 UTC, owner "yes and restart the bot": paper Learn, Fitted, Forecast, Final and Chart buy only with their side at least 1 sigma ahead of the strike.
/// Paper bets Dec 10-21 (Learn, Fitted, Forecast, Final, Chart, Late, Analog): 1-1.5 sigmas ahead won 88% (56) and 86% (29), +26% and +10% a dollar in the two halves;
/// 0-0.5 ahead lost both halves (27%, 50%); 0.5-1 faded from +23% to +0.5%.
const ONE_SIGMA_GATE: f64 = 1.0;
/// Dec 24 17:50 UTC, owner: "change sigma on risk to .9 and put it on paper and live, only if I switch it to risk mode". With the
/// HUD's RISK button on, Forecast needs 0.9 sigmas ahead (paper and real); SAFE keeps 1.0 and no other rule changes. Replay
/// Dec 10-24, $100 a bet, fees in: 381-83 +$2,828 against 208-39 +$2,017; the 217 extra bets won 80% at about +$3.70 each.
const RISK_FORECAST_GATE: f64 = 0.9;
/// Dec 24 18:00 UTC, owner: "Fix analog and chart and learn, optimize them for more profit and less losses. Send them to paper and
/// review them on Hermes after 100 trades". All three are paper only (REAL_RULES). Records Dec 10-23, first bet a window, sigmas
/// recomputed from the 1 s ticks, return on stake after fees, earlier half / later half split at Dec 18:
/// - Learn (204 paper and real bets): 0.6+ sigmas ahead at 60-79c won 73 of 90 (+8%; +5% / +21%); 0.75-1.0 alone lost 4%; the
///   1.0 line left 7 bets in two weeks. Paper Learn needs LEARN_PAPER_GATE.
/// - Chart (118 research and real bets): asks of 60-79c won 55 of 76 (+3%; +10% / -22%); 50-59c and 80-89c won 35 of 42 (+24%;
///   +25% / +19%), and its bets under 0.5 sigmas were its best (+20% / +18%). Paper Chart skips 60-79c and has no sigma line.
/// - Analog: 49 bets in three days under rules since changed; nothing to tune on. It keeps the 1.0 line.
/// Small samples picked and checked on the same days: the Hermes review (research/learn/rule_review.py) judges each at 100 bets.
const LEARN_PAPER_GATE: f64 = 0.6;
const CHART_PAPER_GATE: f64 = 0.0;
fn chart_paper_price_ok(price: f64) -> bool {
    !(0.595..0.795).contains(&price)
}
/// Dec 24 18:07 UTC, owner: "optimizing them for a higher win rate". Of the Chart bets kept above, those placed with 5-minute
/// volatility under the 1-hour one won 19 of 21 (90%, +41% on stake; 15-2 Dec 10-17, 4-0 after); the rest won 16 of 21 (76%, +7%).
/// 21 bets is thin. Unknown volatility (just after a restart) does not pass.
fn chart_paper_calm(sigma_5m: Option<f64>, sigma_1h: Option<f64>) -> bool {
    sigma_5m.zip(sigma_1h).map_or(false, |(a, b)| a < b)
}
fn sigma_gate(rule: &str, risk: bool) -> f64 {
    match rule { "fitted" => FITTED_GATE, "diprule" => DIP_RULE_MIN_SIGMA, "learn" => LEARN_PAPER_GATE, "chart" => CHART_PAPER_GATE, "forecast" if risk => RISK_FORECAST_GATE, _ => ONE_SIGMA_GATE }
}
/// Dec 23 23:44 UTC, owner: "remove ... fitted buys close to the strike, we don't want to lose money". Paper Fitted since the Dec 22 reset: 8 of 9 won, the one loss
/// (NO at 68c, $57 from the strike) was the closest; every bet 1.09+ sigmas ahead on the replay measure won. Fitted now needs 1.25 sigmas ahead.
/// Paper Hermes was already dropped on Dec 21 (SIM_DROPPED_RULES), so nothing runs under 30c with under 5 minutes left.
/// Dec 24 17:11 UTC, owner: "Change the sigma for fitted to .99". Fitted signals Dec 15-24 between 1.0 and 1.25 sigmas ahead won 16 of 18 at about 74c.
const FITTED_GATE: f64 = 0.99;
fn side_sigmas_ahead(spot: f64, strike: f64, secs_left: f64, sigma_short: f64, sigma_long: f64, side: Side) -> Option<f64> {
    let sigma = (sigma_short + sigma_long) / 2.0;
    (spot > 0.0 && strike > 0.0 && secs_left > 0.0 && sigma > 0.0).then(|| {
        let z = (spot / strike).ln() / (sigma * secs_left.sqrt());
        match side { Side::Yes => z, Side::No => -z }
    })
}
/// Dec 30, owner: "Orange should be 15 and 1 as well", then "Keep the rules that allowed 15 wins and 1 loss and apply those rules to green
/// and orange". With REAL_FOLLOWS_PAPER=1 on the host, a real Fitted, Forecast or No Loss bet goes in whenever the paper account took the same
/// bet: the real-only $55 Forecast distance, second sigma reading, cushion and order-flow checks are skipped. The loss stops, the feed and
/// stale-data checks, the news skip, the last-minute guard, the one-side lock and the per-window slots stay. Unset leaves real money as it was.
fn real_follows_paper_from(raw: Option<&str>) -> bool {
    raw.is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"))
}

fn real_follows_paper() -> bool {
    real_follows_paper_from(env::var("REAL_FOLLOWS_PAPER").ok().as_deref())
}

/// Dec 30, owner: "Set a better distance from strike than 55 that allowed 7 wins", then "Remove the outlier" (the day's one Forecast loss,
/// $89 from the strike). The real Forecast bet needs BTC at least FORECAST_REAL_MIN_DIST_USD and under FORECAST_REAL_MAX_DIST_USD from the
/// strike when the host sets them (40 and 70). Paper Forecast Dec 21-30, $100 a bet: $40-69 won 89 of 106 (+$798), $70 and over 42 of 54
/// (-$76), under $40 16 of 21 (+$220); the bands are small. Unset: $55 and no upper line, or no line at all with REAL_FOLLOWS_PAPER.
fn forecast_real_dist_ok(dist: f64, min: Option<f64>, max: Option<f64>, follows: bool) -> bool {
    dist >= min.unwrap_or(if follows { 0.0 } else { FORECAST_REAL_MIN_DIST_USD }) && max.map_or(true, |m| dist < m)
}

fn env_dollars(name: &str) -> Option<f64> {
    env::var(name).ok().and_then(|v| v.trim().parse::<f64>().ok()).filter(|d| d.is_finite() && *d > 0.0)
}

fn real_gate_ok(ctx: &Ctx, rule: &str, spot: f64, strike: f64, secs_left: f64, side: Side) -> bool {
    let now_ts = chrono::Utc::now().timestamp();
    let risk = ctx.mode().name == "RISK";
    let (s5, s60) = { let v = ctx.vol.lock().unwrap(); (v.sigma_per_sec_over(now_ts, 5, 3), v.sigma_per_sec(now_ts)) };
    let ok = s5.zip(s60).and_then(|(a, b)| side_sigmas_ahead(spot, strike, secs_left, a, b, side)).map_or(false, |z| !one_sigma_gate_blocks(rule, z, risk));
    if !ok {
        println!("[LIVE] {} real bet skipped: the side is not {:.2}+ sigmas ahead of the strike (or volatility is not measured yet)", rule, sigma_gate(rule, risk));
    }
    ok
}
/// Paper rule "no loss" (owner, Dec 24 17:38 UTC: "a rule on paper called no loss ... keep losses to near zero while still winning as
/// much as possible"). It buys the leading side once a window when BTC is NO_LOSS_MIN_SIGMA or more ahead of the strike with
/// 5 to 14 minutes left and the ask is 80c to 97c. Replay on 2 s quotes Dec 10-24 ($100 a bet, fees in): 76-2 (97.4%), +$140,
/// average price 95.4c; Dec 10-19 42-0 +$187, Dec 19-24 34-2 -$48; with 1c worse fills +$62. One loss costs about 21 wins and it
/// needs about 95.7% to break even, so 78 bets do not prove it. Real money since Dec 24 18:27 UTC on the owner's words.
const NO_LOSS_ON: bool = true;
const NO_LOSS_MIN_SIGMA: f64 = 2.5;
const NO_LOSS_MIN_SECS_LEFT: f64 = 300.0;
const NO_LOSS_MAX_SECS_LEFT: f64 = 840.0;
const NO_LOSS_MIN_PRICE: f64 = 0.80;
const NO_LOSS_MAX_PRICE: f64 = 0.97;
fn no_loss_entry(spot: f64, strike: f64, secs_left: f64, sigma_short: f64, sigma_long: f64, yes_bid: f64, yes_ask: f64) -> Option<(Side, f64, f64)> {
    let up = side_sigmas_ahead(spot, strike, secs_left, sigma_short, sigma_long, Side::Yes)?;
    let (side, price) = if up >= 0.0 { (Side::Yes, yes_ask) } else { (Side::No, 1.0 - yes_bid) };
    ((NO_LOSS_MIN_SECS_LEFT..=NO_LOSS_MAX_SECS_LEFT).contains(&secs_left) && up.abs() >= NO_LOSS_MIN_SIGMA && (NO_LOSS_MIN_PRICE - 1e-9..=NO_LOSS_MAX_PRICE + 1e-9).contains(&price)).then_some((side, price, up.abs()))
}
fn one_sigma_gate_blocks(rule: &str, z: f64, risk: bool) -> bool {
    matches!(rule, "learn" | "learn wait" | "fitted" | "forecast" | "final" | "chart" | "analog" | "diprule") && z < sigma_gate(rule, risk)
}
fn forecast_veto(sim_rule: &str, p_side: Option<f64>) -> bool {
    let floor = if sim_rule == "doubledown" { DOUBLE_DOWN_FORECAST_MIN } else { FORECAST_VETO_MIN };
    !matches!(sim_rule, "forecast" | "final") && p_side.map_or(false, |p| p < floor)
}
fn forecast_p_up(spot: f64, strike: f64, secs_left: f64, sigma_short: f64, sigma_long: f64) -> Option<f64> {
    let sigma = (sigma_short + sigma_long) / 2.0 * FORECAST_VOL_SCALE;
    (spot > 0.0 && strike > 0.0 && secs_left > 0.0 && sigma > 0.0).then(|| models::norm_cdf((spot / strike).ln() / (sigma * secs_left.sqrt())))
}
/// Dec 21, owner: the final minute settles on the average of 60 one-second BRTI prints, so a late spike moves it only 1/60 a
/// second. The tracker keeps the first print of each of the last 60 seconds and projects the settlement as those prints plus the
/// current price for the seconds still to come; a late entry must sit MIN_STRIKE_CUSHION_USD (default $10) or more on its side of the strike
/// on that projection (inside the last 90 s). The paper rule "final" is exempt: it buys exactly when the projection is near the strike.
const DEFAULT_MIN_STRIKE_CUSHION_USD: f64 = 10.0;
fn parse_min_strike_cushion_usd(raw: Option<&str>) -> f64 {
    raw.and_then(|v| v.trim().parse::<f64>().ok()).filter(|v| v.is_finite() && *v >= 0.0).unwrap_or(DEFAULT_MIN_STRIKE_CUSHION_USD)
}
fn load_min_strike_cushion_usd() -> f64 {
    parse_min_strike_cushion_usd(std::env::var("MIN_STRIKE_CUSHION_USD").ok().as_deref())
}
#[derive(Debug)]
struct FinalMinuteBrtiTracker {
    samples: [Option<f64>; 60],
    count: usize,
    sum: f64,
}
impl Default for FinalMinuteBrtiTracker {
    fn default() -> Self {
        Self { samples: [None; 60], count: 0, sum: 0.0 }
    }
}
impl FinalMinuteBrtiTracker {
    fn new() -> Self {
        Self::default()
    }
    fn update(&mut self, secs_left: f64, composite_spot: f64) {
        if !(0.0..=60.0).contains(&secs_left) || !(composite_spot > 0.0) {
            return;
        }
        let sec_bucket = (secs_left.ceil() as usize).clamp(1, 60);
        let idx = 60 - sec_bucket;
        if self.samples[idx].is_none() {
            self.samples[idx] = Some(composite_spot);
            self.count += 1;
            self.sum += composite_spot;
        }
    }
    fn projected_settlement(&self, current_spot: f64) -> f64 {
        if self.count == 0 {
            return current_spot;
        }
        (self.sum + (60 - self.count) as f64 * current_spot) / 60.0
    }
    fn passes_cushion_guard(&self, side: Side, current_spot: f64, strike: f64, secs_left: f64, min_cushion_usd: f64) -> bool {
        let eval_px = if secs_left <= 60.0 { self.projected_settlement(current_spot) } else { current_spot };
        match side {
            Side::Yes => eval_px - strike >= min_cushion_usd,
            Side::No => strike - eval_px >= min_cushion_usd,
        }
    }
}
fn learn_bet_secs_ok(rem: f64) -> bool {
    (LEARN_BET_MIN_SECS_LEFT..=LEARN_BET_MAX_SECS_LEFT).contains(&rem) && !(LEARN_SKIP_FROM_SECS_LEFT..LEARN_SKIP_TO_SECS_LEFT).contains(&rem)
}
/// Dec 16, owner: "Paper only trial". Learning-model signals Dec 10-16 (131 windows, 6-11 min left): buying at the signal
/// won 69% for +2.0c a buy; when the side's ask fell 2c or more in the next 3 minutes the call won only 54% (78 windows),
/// and when it never did (53 windows) it won 91%, +7.6c a buy bought 3 minutes later at about 82c (+17.4c Dec 10-13,
/// +2.1c after). Paper rule "learn wait": note the first signal, drop the window if the ask falls LEARN_WAIT_DIP under the
/// signal price in the next LEARN_WAIT_SECS, else buy then. Paper only, flat stake; real money needs the owner's OK.
const LEARN_WAIT_ON: bool = false;
const LEARN_WAIT_MIN_SECS_LEFT: f64 = 360.0;
const LEARN_WAIT_MAX_SECS_LEFT: f64 = 660.0;
const LEARN_WAIT_SECS: i64 = 180;
const LEARN_WAIT_DIP: f64 = 0.02;
const LEARN_WAIT_MAX_PRICE: f64 = 0.95;
#[derive(Debug, PartialEq)]
enum LearnWait { Wait, Dipped, Buy }
fn learn_wait_step(sig_price: f64, ask_now: f64, elapsed_secs: i64) -> LearnWait {
    if ask_now <= sig_price - LEARN_WAIT_DIP + 1e-9 {
        LearnWait::Dipped
    } else if elapsed_secs >= LEARN_WAIT_SECS && ask_now >= LEARN_MIN_PRICE - 1e-9 && ask_now <= LEARN_WAIT_MAX_PRICE + 1e-9 {
        LearnWait::Buy
    } else if elapsed_secs >= LEARN_WAIT_SECS {
        LearnWait::Dipped
    } else {
        LearnWait::Wait
    }
}
/// Dec 15, owner: "Remove the underdog". The learning model buys only the favourite, paper and real: its buys under 50c
/// won 3 of 12 on paper and 3 of 9 real Dec 11-14.
const LEARN_MIN_PRICE: f64 = 0.50;
/// Dec 14 12:06 UTC, owner: "We can't risk losing $100 to make $15 unless it's guaranteed, fix our rules so we have less
/// losses". Paper learn buys Dec 11-14 at 0.45+ sigma: 80-89c won 17 of 20 (85%, needs ~85%), -$2 at $100; 70-79c won 22 of
/// 28 (+$206). No learning-model buy above 79c, paper or real.
const LEARN_MAX_PRICE: f64 = 0.79;
const LEARN_MIN_EDGE: f64 = 0.05;
const LEARN_STAKE_DOLLARS: f64 = 10.0;
/// Dec 10, owner: "buy it at the right moment that gives us the most profit per trade and make multiple trades per
/// window when it is really sure". After the first buy the learning model buys the same side again only when its edge
/// beats every earlier buy's by LEARN_REBUY_STEP more (a better moment than the last), at least LEARN_REBUY_GAP_SECS
/// later, up to LEARN_MAX_BUYS a window. Each buy is $10; the Dec 9 paper loss came from rebuys sized on the balance.
/// Paper rule "final" (Dec 12): in the last FINAL_MAX_SECS_LEFT to FINAL_MIN_SECS_LEFT seconds the settlement
/// engine knows most of the 60 one-second prints Kalshi averages. Dec 10-12, in the 21 windows that settled within $10
/// of the strike, its side won 90% at 30-45 s left and 100% at 10 s against Kalshi's favourite's 81%. It buys the side
/// the engine projects, once a window, when that side asks FINAL_MAX_PRICE or less, the projection is FINAL_MIN_DOLLARS
/// or more past the strike, and the engine's chance beats the ask and fee by FINAL_MIN_EDGE. Simulated account only.
const FINAL_MIN_SECS_LEFT: f64 = 10.0;
const FINAL_MAX_SECS_LEFT: f64 = 45.0;
const FINAL_MAX_PRICE: f64 = 0.90;
const FINAL_MIN_DOLLARS: f64 = 2.0;
const FINAL_MIN_EDGE: f64 = 0.05;
const LEARN_MAX_BUYS: u32 = 3;
const LEARN_REBUY_STEP: f64 = 0.03;
const LEARN_REBUY_GAP_SECS: i64 = 30;
/// Dec 12, owner: "allow it to execute live trades", $5 a buy, and no buy while BTC is within $30 of the strike (the 13
/// paper buys that close, Dec 11-12, lost $144 together; 31 paper buys in all, so the cut is the owner's choice and not
/// a proven edge). The live leg keeps the funded check, the ledger, the stops and the mode's bets a window, and tries a
/// window at most LEARN_LIVE_TRIES times, LEARN_REBUY_GAP_SECS apart, until one order fills.
const LEARN_MIN_STRIKE_DOLLARS: f64 = 30.0;
const LEARN_LIVE_STAKE_DOLLARS: f64 = 5.0;
const LEARN_LIVE_TRIES: u32 = 3;
/// Dec 13 03:18 UTC, the owner: "we won 3 times sim gap sim 1 sim 2 should all be live so we can win live". The real
/// account takes the learning model's first and second buys (the second on the paper account's own terms: same side,
/// LEARN_REBUY_STEP more edge, LEARN_REBUY_GAP_SECS later) and the gap rule's one buy a window, each $20 flat
/// (LIVE_STAKE_DOLLARS). These count apart from the mode's bets a window. Paper record since Dec 9 23:15 UTC: learn buy 1
/// 36 of 46 (+21% on stake), buy 2 2 of 3, gap 6 of 8 (+32%); gap lost $959 on Dec 9 before it was cut to one buy a window.
/// Dec 13 03:44 UTC, the owner: "whenever a paper bet is made, make a live bet at the same time": all three buys. On from
/// the 04:15 UTC restart (owner 03:52: "leave late and hermes on paper, never live", "restart the bot").
const LEARN_LIVE_MAX_BUYS: u32 = 1;
const GAP_LIVE: bool = true;
/// Dec 15 01:36 UTC, the owner: "let's only keep the learning model, remove gap, and remove sure... our goal is to make small
/// guaranteed profits over time while minimizing losses". Every real-money BTC 15-minute order goes through enter(), which
/// refuses any rule not listed here. All paper Dec 9-15: learn +$477 on 156 (+3.3%); gap -$840, sure -$250 (3 losses Dec 14
/// at 95-97c), pullback -$57. Paper legs are unchanged. The real-money combos do not use enter() and are not affected.
/// Dec 15 06:38 UTC, the owner: "make the best performing rules live. we want to maximize profit and minimize losses", after
/// asking to hone in on fitted and chart. Research records since Dec 6-8 ($5 each): fitted 91 of 105 won (+29% on stake; first
/// buy a window 81%, repeat buys 33 of 33); chart under 65c 56 of 73 (+28%), 65c and up lost. Both added, chart capped at
/// CHART_REAL_MAX_PRICE.
/// Dec 21 20:40 UTC, owner: "remove any rule that isn't profitable": sharp rise and late leave real money (see SIM_DROPPED_RULES).
/// Dec 24 18:13 UTC, owner: "Move chart live and keep learn on paper". Real Chart buys only what paper Chart just bought (50-59c or
/// 80-89c, calm market, leading side), at the flat real stake; its old 0.5-sigma cushion is dropped so both books take the same bets.
/// Dec 24 18:27 UTC, owner: "Don't cap real money at one bet per window. Add no loss to real money". No Loss orders for real when
/// its paper bet was just recorded, one a window in its own slot, at the flat real stake.
/// Dec 26 03:48 UTC, owner: "add dip rule and analog to green live and orange live real money": Analog and the dip rule (diprule) also trade real
/// money, each in its own slot, on the same signal and conditions as its paper bet and at the flat real stake. The dip rule keeps its own
/// DIP_RULE_MIN_SIGMA (0.30) gate; Analog its 1-sigma gate.
/// Dec 27 06:54 UTC, owner: Analog and the dip rule go back to paper only; their paper bets are unchanged.
/// Dec 27 07:56 UTC, owner: "Remove learn, dip rule, and chart from everything": Chart leaves too (see REMOVED_RULES).
const REAL_RULES: &[&str] = &["fitted", "forecast", "noloss"];
/// Dec 16 23:19 UTC, the owner: "Fitted and chart should be live and real money", after a review of the rules since Dec 12
/// (research: fitted 87 buys 93% +30% of the stake, chart 74 buys 84% +23%). Every chart and fitted paper signal now also
/// goes to real money: chart's real cap went from 64c to CHART_MAX_PRICE and fitted's 55c-64c real skip is off
/// (FITTED_REAL_MID_SKIP). Chart research at 65c and up: Dec 5-9 29 of 48 (-17%), Dec 10-12 21 of 26 (+10%), Dec 13-16
/// 25 of 28 (+17%); all 102 about break-even (-1%), so this rests on the last week. Fitted at 55c-64c: 13 of 19 (+9%).
/// The real-entry guards (cushion, slots, one side a window, stops) are unchanged.
const CHART_REAL_MAX_PRICE: f64 = CHART_MAX_PRICE;
/// Dec 15 06:44 UTC (owner: "do what is best"): at most this many real bot bets a window, whatever the rule.
/// Dec 15 07:48 UTC, the owner said yes to one real bet a window: 2 became 1.
const REAL_MAX_BETS_PER_WINDOW: usize = 1;
/// Dec 15 08:25 UTC, owner card "Fitted's 2nd buy only, max $40": a second real bet is allowed only when the window's one real
/// bet is fitted and fitted buys again (side is held by the window lock). Fitted research repeat buys won 32 of 32, Dec 9-15.
const FITTED_REAL_MAX_BUYS: usize = 2;

/// Dec 16 07:54 UTC, owner chose "Let two rules bet in the same window" (option 1): each real rule has its own slot, so learn,
/// fitted and chart can each place a real bet in one window (learn 1, fitted up to 2, chart 1; at most $80 at $20 a bet). The
/// window's one-side lock and every entry filter are unchanged. Dec 9-16 research: fitted on a learn window's side 19 of 20
/// won (+35c per $1), chart 34 of 39 (+31c).
fn real_slot_open(held_ids: &[String], tag: &str) -> bool {
    let prefix = format!("{}-", tag);
    let own = held_ids.iter().filter(|id| id.starts_with(&prefix)).count();
    let cap = match tag { "fitted" => FITTED_REAL_MAX_BUYS, "forecast" => FORECAST_MAX_BUYS as usize, _ => REAL_MAX_BETS_PER_WINDOW };
    own < cap
}
/// Dec 15 (owner: "can we increase that percentage of wins while maintaining optimal profit?"): fitted's real leg skips
/// asks of 55c-64c. Research: 105 bets 87% +29%/$; without 55-64c 89 bets 90% +33%/$, better before and after Dec 12
/// (71% -> 73%, 94% -> 98%). The research record keeps every buy.
const FITTED_REAL_MID_SKIP: bool = false;
fn fitted_mid_skip(price: f64) -> bool {
    FITTED_REAL_MID_SKIP && (0.55 - 1e-9..=0.64 + 1e-9).contains(&price)
}

/// Dec 12, owner: "if the bot buys up, above the strike target and the price falls below the strike target and increases
/// our gains greatly, buy again at the best price for the highest profit since we already bet up". Once a window, on the
/// real account, the bot buys the side it already holds again when that side asks REBUY_MIN_DROP or more under what it
/// paid, has come REBUY_BOUNCE off its low since (so it is not bought while still falling), and the learning model still
/// rates it LEARN_MIN_EDGE over the ask and fee. It is the one live entry allowed inside the near-strike zone, since
/// the fall puts BTC there; the funded check, the ledger and the stops still apply. $5, never the other side.
/// Off from Dec 14 (owner: "fix our rules so we have less losses"): 0 of 4 real rebuys won (-$19.08), each adding to a side
/// that was already falling.
const REBUY_ON: bool = false;
const REBUY_MIN_DROP: f64 = 0.15;
const REBUY_BOUNCE: f64 = 0.02;

fn rebuy_entry(p_up: f64, side: Side, ask: f64, paid: f64, low: f64) -> Option<models::Edge> {
    let e = models::Edge { side, price: ask, cents: models::ev_cents(p_up, side, ask), p_yes: p_up };
    let ok = ask >= LEARN_MIN_PRICE - 1e-9 && ask <= LEARN_MAX_PRICE + 1e-9 && ask <= paid - REBUY_MIN_DROP + 1e-9 && ask >= low + REBUY_BOUNCE - 1e-9 && learn_net_edge(p_up, &e) >= LEARN_MIN_EDGE - 1e-9;
    ok.then_some(e)
}

/// Dec 13 10:55 UTC (owner: "if these sorts of bets are the ones that keep losing, remove them"): no learning-model buy,
/// paper or real, with BTC under LEARN_MIN_ENGINE_Z engine sigmas from the strike. Paper first buys Dec 11-13: under 0.3
/// won 25 of 38 (66%, +7% on stake); 0.3 or more won 29 of 32 (91%, +20%). The 10:18 UTC Dec 13 loss was 0.24.
/// Dec 13 20:11 UTC, owner chose "Raise line to 0.45 sigma" (card): learn buys Dec 11-13 at 0.30-0.45 won 22 of 30 (+$17 at
/// $100), 0.45+ won 31 of 35 (+$426). Losses 12 -> 4, about the same profit, half the bets.
const LEARN_MIN_ENGINE_Z: f64 = 0.45;

fn learn_far(spot: f64, strike: f64, z: Option<f64>) -> bool {
    spot > 0.0 && strike > 0.0 && (spot - strike).abs() >= LEARN_MIN_STRIKE_DOLLARS && z.map_or(false, |z| z >= LEARN_MIN_ENGINE_Z)
}

/// Dec 15 (owner chose "Skip choppy windows (paper)"): paper learning-model buys skip a window once BTC has crossed the
/// strike CHOPPY_MAX_CROSSES times. A cross is BTC going from more than CHOPPY_BAND_DOLLARS above the strike to more than
/// that below, or back. Learn buys Dec 11-15 after 2+ crosses won 63% (8, -8c per $1) and 71% (42, -4c) vs 74% (+7c)
/// and 76% (+10c) otherwise. Real buys are unchanged and note the cross count, so both legs can be compared.
const CHOPPY_BAND_DOLLARS: f64 = 10.0;
/// Dec 15 (owner chose "Yes, paper trial of 60c floor"): paper learning-model buys need an ask of 60c or more. Learn buys
/// at 50-59c won 3 of 6 (-14c per $1) before Dec 13 and 8 of 25 (-15c) after. Real buys keep LEARN_MIN_PRICE.
/// 11:52 UTC, the owner: "Yes both on real money": real learn buys also need 60c+ and skip windows with 2+ crosses.
/// Dec 24 18:07 UTC, owner: "update these rules after optimizing them for a higher win rate": 0.70 (was 0.60). Learn bets 0.6+ sigmas
/// ahead won 69 of 83 at 70-79c (83%, +10% on stake; 81% Dec 10-17, 93% after) against 4 of 7 at 60-69c.
const LEARN_PAPER_MIN_PRICE: f64 = 0.70;
const CHOPPY_MAX_CROSSES: u32 = 2;

/// Dec 15 18:56 UTC (owner chose "Yes, paper trial"): in a calm hour (the 4 windows before averaged CALM_MAX_CROSSES
/// strike crosses or fewer) paper learning-model buys skip the side BTC moved over the 3 windows before. Learn buys in
/// calm hours Dec 8-15 that went with that move won 71% (38, -7c per $1) before Dec 13 and 61% (62, +15c) after; against
/// it 88% (17, +10c) and 81% (43, +29c). Real buys are unchanged.
const CALM_MAX_CROSSES: f64 = 1.5;
const CALM_TREND_WINDOWS: i64 = 3;

/// Strike crosses of recent windows by close time, filled as windows run; empty after a restart, so no calm read for
/// the first hour.
type ChopHistory = std::collections::BTreeMap<i64, u32>;

fn calm_hour(hist: &ChopHistory, close_ts: i64) -> bool {
    let prev: Vec<u32> = (1..=4).filter_map(|k| hist.get(&(close_ts - k * 900)).copied()).collect();
    prev.len() == 4 && prev.iter().sum::<u32>() as f64 / 4.0 <= CALM_MAX_CROSSES
}

fn calm_trend_skip(hist: &ChopHistory, close_ts: i64, trend: Option<f64>, side: Side) -> bool {
    let Some(t) = trend.filter(|t| *t != 0.0) else { return false };
    calm_hour(hist, close_ts) && (t > 0.0) == (side == Side::Yes)
}

/// Dec 27 07:33 UTC, owner: "Since we lost 3 bets during choppy, skip making bets during choppy windows", "On live and paper": no paper-account
/// or real BTC 15-minute bet in a window the HUD's trade list labels Choppy, i.e. the 4 windows before it averaged CHOPPY_HOUR_MIN (2.75, the
/// HUD's CHOPPY_MIN) or more strike crosses. The three: Fitted, Dip Rule and Forecast, Dec 26 17:00-17:22 HST, hour average 3.25. Paper bets of
/// the current rules under that label: 35 of 49 won, +$990 Dec 19-24; 10 of 15, -$226 since. So the skip is not proven to pay. Combos, manual
/// orders and the paper rules' $5 research records keep going. With a window of the hour missing nothing is skipped.
const CHOPPY_HOUR_MIN: f64 = 2.75;

/// Dec 30, owner: "Remove the choppy skip and set bets to 100 when we are in the win streak zone", then "Only in win streak zone", "$100 per
/// bet", "Paper and live". While the gauge's streak zone is lit and STREAK_ZONE_STAKE_USD is set on the host, no bet is skipped for a choppy
/// hour and each real bet is that many dollars when the balance covers it with its fee. Paper is SIM_STAKE_DOLLARS a bet already. Unset or 0
/// leaves both as they were. The zone comes from the gauge once a second; it is off until volatility has been measured after a restart.
/// Dec 30, owner: "If there's not $100 in the account, bet 45% during a win streak": when the balance does not cover the zone's dollars, the
/// real bet is STREAK_ZONE_SHARE of the balance (0.45 on the host); unset or 0 keeps the usual stake there.
static STREAK_ZONE_NOW: AtomicBool = AtomicBool::new(false);
static STREAK_TOLD: AtomicI64 = AtomicI64::new(0);
const STREAK_STAKE_HEADROOM: f64 = 1.03;

fn streak_zone_stake_from(raw: Option<&str>, in_zone: bool) -> Option<f64> {
    raw.and_then(|v| v.trim().parse::<f64>().ok()).filter(|d| in_zone && d.is_finite() && *d > 0.0)
}

fn streak_zone_stake() -> Option<f64> {
    streak_zone_stake_from(env::var("STREAK_ZONE_STAKE_USD").ok().as_deref(), STREAK_ZONE_NOW.load(Ordering::Relaxed))
}

fn streak_zone_share_from(raw: Option<&str>) -> f64 {
    raw.and_then(|v| v.trim().parse::<f64>().ok()).filter(|s| s.is_finite() && *s > 0.0 && *s <= 1.0).unwrap_or(0.0)
}

/// The real stake in the streak zone: the zone's dollars when the balance covers them, else `share` of the balance, else the usual `normal`.
fn streak_real_stake(zone: Option<f64>, share: f64, balance: f64, normal: f64) -> f64 {
    match zone {
        Some(z) if balance >= z * STREAK_STAKE_HEADROOM => z,
        Some(_) if share > 0.0 => balance * share,
        _ => normal,
    }
}

/// The HUD's settled cross counts, read by `hud_chop_loop`; they win over the bot's own, which restart at zero with the bot.
static HUD_CHOP: std::sync::Mutex<ChopHistory> = std::sync::Mutex::new(ChopHistory::new());
/// Close time of the last window a choppy skip was reported for: one for paper, one for real money.
static CHOPPY_TOLD: [std::sync::atomic::AtomicI64; 2] = [std::sync::atomic::AtomicI64::new(0), std::sync::atomic::AtomicI64::new(0)];

/// Average strike crosses of the 4 windows before the one closing at `close_ts`, or None if one is missing.
fn hour_crosses(hud: &ChopHistory, own: &ChopHistory, close_ts: i64) -> Option<f64> {
    let mut sum = 0;
    for k in 1..=4 {
        let at = close_ts - k * 900;
        sum += *hud.get(&at).or_else(|| own.get(&at))?;
    }
    Some(sum as f64 / 4.0)
}

/// True in a window labelled Choppy; the first skip of each window is logged and sent to the HUD.
fn choppy_window_skip(ctx: &Ctx, ticker: &str, close_ts: i64, rule: &str, sim: bool) -> bool {
    let avg = { let hud = HUD_CHOP.lock().unwrap(); hour_crosses(&hud, &ctx.chop.lock().unwrap(), close_ts) };
    let Some(avg) = avg.filter(|a| *a >= CHOPPY_HOUR_MIN) else { return false };
    if streak_zone_stake().is_some() {
        if STREAK_TOLD.swap(close_ts, Ordering::Relaxed) != close_ts {
            println!("[STREAK] {} | win streak zone: the choppy skip is lifted ({:.2} strike crosses a window over the last hour)", ticker, avg);
        }
        return false;
    }
    if CHOPPY_TOLD[!sim as usize].swap(close_ts, std::sync::atomic::Ordering::Relaxed) != close_ts {
        println!("[CHOPPY] {} | {} {} skipped, and every other {} bet this window: {:.2} strike crosses a window over the last hour (choppy from {:.2})", ticker, if sim { "paper" } else { "real" }, rule, if sim { "paper" } else { "real" }, avg, CHOPPY_HOUR_MIN);
        if let Some(s) = &ctx.supa {
            s.event(json!({ "kind": "skip", "mode": ctx.mode_label(), "live": !sim, "ticker": ticker, "message": format!("{} skipped: choppy window, {:.2} strike crosses a window over the last hour", rule, avg) }));
        }
    }
    true
}

/// Reads the HUD's cross counts at start and 35 s into each window (a settled window is counted 30 s after its close).
async fn hud_chop_loop(s: Supa) {
    loop {
        let open = chrono::Utc::now().timestamp().div_euclid(900) * 900;
        let fresh = match s.window_chop(12).await {
            Ok(rows) => {
                let fresh = rows.iter().any(|(at, _)| *at == open);
                let map: ChopHistory = rows.into_iter().collect();
                if fresh {
                    if let Some(avg) = hour_crosses(&map, &ChopHistory::new(), open + 900) {
                        println!("[CHOPPY] window closing {}: {:.2} strike crosses a window over the last hour{}", chrono::DateTime::from_timestamp(open + 900, 0).map(|d| d.format("%H:%M UTC").to_string()).unwrap_or_default(), avg, if avg >= CHOPPY_HOUR_MIN { ", no bets" } else { "" });
                    }
                }
                *HUD_CHOP.lock().unwrap() = map;
                fresh
            }
            Err(e) => {
                eprintln!("[!] strike crosses not read ({}): using the bot's own count", e);
                false
            }
        };
        let now = chrono::Utc::now().timestamp();
        let wait = if fresh { (open + 935 - now).max(5) } else if now < open + 35 { open + 35 - now } else { 30 };
        tokio::time::sleep(std::time::Duration::from_secs(wait as u64)).await;
    }
}

fn count_strike_cross(last: &mut Option<i8>, crosses: &mut u32, spot: f64, strike: f64) {
    if spot <= 0.0 || strike <= 0.0 {
        return;
    }
    let side = if spot > strike + CHOPPY_BAND_DOLLARS { 1 } else if spot < strike - CHOPPY_BAND_DOLLARS { -1 } else { return };
    if last.map_or(false, |l| l != side) {
        *crosses += 1;
    }
    *last = Some(side);
}
/// Dec 9 (owner: "hone every rule", "maximizing wins and minimizing losses"), from the $5 paper records Dec 5-9 split
/// at Dec 8 12:00 UTC: pullback buys with 10+ minutes left lost on both halves (-12% and -6% at 50-69c and 70-84c,
/// then -57% and -25%; 104 buys, -$91) while 5-10 minutes made +$35 then -$14; comeback8 in the last 5 minutes made money on
/// both halves (+120%, +13%) and 5-10 minutes swung +554% to -90%. Real and simulated legs keep to the slice that held
/// (the $5 paper records stay unfiltered).
/// Hermes and late showed no slice that held on both halves and are unchanged.
const PULLBACK_MAX_SECS_LEFT: f64 = 600.0;
const COMEBACK8_MAX_SECS_LEFT: f64 = 300.0;
/// Rules the simulated account does not trade (none at present; sure was dropped then tightened instead, Dec 9).
/// Dec 21 20:40 UTC, owner: "remove any rule that isn't profitable". Return per bet on the paper account since Dec 10: sure -5.6% (61 bets),
/// late -9.6% (15), gap -8.5% (10), pullback -22.8% (15), hermes -18.6% (11), reversal -19% (46), sharp rise -66% (8, 2 won at 63c),
/// squeeze -104% (1), comeback8 -105% (5). Kept: learn +6%, fitted +14%, analog matcher +17%, forecast +0.6%, final, chart.
/// Dec 27 07:44 UTC, owner: "Remove analog and dip rule from paper and add it to risk": these bet only on the HUD's Risk account, on paper at the
/// same $100 stake and gates. Their ids start "risk-", so the paper account's balance, stops and window side never see them.
/// The dip rule left the same evening (REMOVED_RULES).
const RISK_ONLY_RULES: [&str; 3] = ["analog", "doubledown", "comeback"];

/// Dec 27 07:56 UTC, owner: "Remove learn, dip rule, and chart from everything": no real, paper, Risk or $5 research bet from these, nor from
/// Learn's own variants (learn wait, rebuy). The learning model still scores each window for the HUD; it buys nothing. Records at removal, real
/// and paper: Learn 57-17 +$156 (Dec 12-20) and 15-7 -$288, Chart 11-6 -$26 and 0-1 -$102, Dip Rule none and 14-10 -$495.
const REMOVED_RULES: [&str; 5] = ["learn", "learn wait", "rebuy", "diprule", "chart"];

/// The account a simulated bet belongs to: "risk" for the rules above, "sim" (the paper account) for the rest.
fn sim_account(rule: &str) -> &'static str {
    if RISK_ONLY_RULES.contains(&rule) { "risk" } else { "sim" }
}

/// The first bet's side in this window on the Risk account, which holds the paper account's bets plus its own.
fn risk_window_side(trades: &[paper::Trade], ticker: &str) -> Option<String> {
    trades.iter().filter(|t| t.ticker == ticker && on_risk_account(t)).min_by_key(|t| t.placed_ts).map(|t| t.side.clone())
}

fn on_risk_account(t: &paper::Trade) -> bool {
    t.client_order_id.starts_with("sim-") || t.client_order_id.starts_with("risk-")
}

const SIM_DROPPED_RULES: [&str; 9] = ["sure", "late", "gap", "pullback", "hermes", "reversal", "sharp", "squeeze", "comeback8"];
/// The comeback idea on paper: the trailing side asking 10c to 49c with 2 to 10 minutes left, when a random walk at
/// BTC's realized volatility over the last 15 minutes gives it 10c or more above its ask. Backtested Dec 6 against
/// the 1,591 windows the bot quoted Nov 2 to Dec 6 (Coinbase one-minute candles, $5 a trade, the taker fee):
/// 719 entries 30% won +$518 through Nov 23, 298 entries 29% won +$574 after, 13 of 20 days positive, both sides
/// in profit. The edge is the market calling a window decided while the chart says it is not. Every other chart
/// pattern tested (momentum, breakouts, streaks, VWAP, trend, range fades) lost on both halves.
///
/// Tuned the same day on the same split: it only buys once BTC has turned back toward the strike over the last
/// minute (the trailing side with BTC still running away went 26% and made a sixth of the money), and never in the
/// 22:00 to 23:59 UTC hours (16% and 8% won, losing on both halves). With that it buys again every 15 s while the
/// gap holds, at most 8 times a side: 468 entries 34% won +$700 through Nov 23, 206 entries 35% won +$851 after.
/// Selling early to lift the win rate was tested and rejected: every take-profit level lost money to the second
/// fee and the surrendered four-to-one payout.
const COMEBACK_MIN_PRICE: f64 = 0.10;
const COMEBACK_MAX_PRICE: f64 = 0.29;
const COMEBACK_MIN_SECS_LEFT: f64 = 120.0;
const COMEBACK_MAX_SECS_LEFT: f64 = 600.0;
const COMEBACK_MIN_EDGE: f64 = 0.10;
const COMEBACK_REPEAT_SECS: i64 = 15;
const COMEBACK_MAX_PER_SIDE: u32 = 8;
const COMEBACK_VOL_MINUTES: i64 = 15;
const COMEBACK_MIN_RETURNS: usize = 12;
/// BTC's move over this many seconds must point back toward the strike, and these UTC hours are skipped: 22:00 to
/// 01:59 UTC. The band grew from 22-23 on Dec 7 when the hour-of-day cut of the 1,694-window replay showed 00 and 01
/// UTC losing on both halves too (36 legs, 17% won, -$116; skipping them +$108 train, +$9 test, worst window unchanged).
/// 17 UTC and 21 UTC also lost on both halves but on 23 and 12 legs, isolated or thin, and stay open; four of 22 hours
/// negative on both halves is about what chance gives, so only the contiguous late-US-evening band is skipped.
const COMEBACK_TURN_SECS: i64 = 60;
const COMEBACK_QUIET_HOURS_UTC: [u32; 4] = [22, 23, 0, 1];
/// With LIVE_TRADING=true the comeback idea places real orders once the account holds MIN_LIVE_BALANCE (checked
/// every window); until then, and in paper mode, it logs paper trades. Real entries respect the window's bet
/// limit and the daily stop, and never bet against a side already held in the window.
/// Paper only from Dec 8 (the owner, asked to raise the win rate): 3 real trades, none won, -$41.87.
const COMEBACK_LIVE: bool = false;
/// A second comeback (live since Dec 8, see `comeback8_live`): the same idea taking 8c of edge (asks 10c to 29c since the Dec 7 study). The learn
/// loop's scan of Dec 6 had it ahead of the live constants on every cut (train +$1,194 against +$700, test +$1,009
/// against +$851, last 7 days +$897 against +$813, 14 of 20 days positive) with more entries and a lower win rate
/// (31% against 34%). It runs beside the live rule as "comeback8" so the two are compared on the same windows; it
/// shares the live rule's skip and stake rules below, so the only difference between them is the edge asked.
const COMEBACK8_MIN_EDGE: f64 = 0.08;
const COMEBACK8_MAX_PRICE: f64 = 0.29;
/// comeback8 and Hermes's rule trade live through `comeback_rule_live`, exempt from IDEAS_LIVE_MIN_P (Dec 8, the owner:
/// "75% as the standard, and maximize on all big profit opportunities"); false puts each back to paper.
/// comeback8 back to paper Dec 8 with the first comeback (3 real trades, 1 won, -$4.98); Hermes's rule stays live.
/// Back on Dec 9 23:10 UTC (owner: "go live with real cash"), in the last 5 minutes only (COMEBACK8_MAX_SECS_LEFT).
/// Paper only again Dec 10 17:22 UTC (owner: "move comeback8 to paper trades"); the $1,000 paper account still trades it.
const COMEBACK8_LIVE: bool = false;
/// Off altogether, paper and research records too, from Dec 10 22:19 UTC (owner: "remove comeback8 altogether"): 29 of 137
/// paper wins (21%, -$67) over 14 days and 0 of 7 on the paper account Dec 10, all bought within 0.35 sigmas of the strike.
const COMEBACK8_ON: bool = false;
const HERMES_LIVE: bool = true;
/// Dec 13 03:09 UTC, the owner: "go live and raise bets to $20 with all of the rules that are profitable and have a high win
/// percentage". Hermes won 18% on the paper account (11 buys, -$110) and 19% of 138 research buys (-$259) since Dec 9, so its
/// real-money leg is off; the paper account keeps trading it.
const HERMES_REAL: bool = false;
/// Dec 24 02:24 UTC, owner: "remove the hermes rule completely and restart". Hermes's rule won 12 of 106 (11%, -$364) on research buys since Dec 21.
const HERMES_ON: bool = false;
/// Dec 7 study of the comeback's entries over 1,686 windows (train, test and the last 7 days agree on each point).
/// Asks of 30c to 49c lost on both halves (-$8 then -$82) and are out of both comeback rules: the same money on a
/// third fewer trades. BTC in the top fifth of its 60-minute range against the trade lost on both halves (-$50, -$38)
/// and is skipped. Three signs of a real turn won 42-51% of entries instead of 24-29% and doubled the return on stake
/// on every cut: three or more minute closes in a row toward the side, BTC in the bottom fifth of its 60-minute range the
/// trade's way, or 15-minute volatility under 0.8 of the hour's. The stake is doubled on those entries ($5 flat went
/// +$710 / +$831 / +$812; doubled on strong entries +$1,131 / +$1,326 / +$1,247; worst window -$83 instead of -$42).
/// Raising the cap of 8 a side added nothing: the money in a good window comes from the stake, not more repeats.
const COMEBACK_RANGE_MINUTES: i64 = 60;
const COMEBACK_RANGE_MIN_CLOSES: usize = 40;
const COMEBACK_SKIP_RANGE_POS: f64 = 0.8;
const COMEBACK_STRONG_RANGE_POS: f64 = 0.2;
const COMEBACK_STRONG_STREAK: i64 = 3;
const COMEBACK_STRONG_CALM_RATIO: f64 = 0.8;
/// A strong turn earns its bigger stake only with BTC within this share of the strike. Per-window replay, Dec 7: strong
/// entries inside 0.30% won 46-78% of legs by distance band (113 legs, +$800 over both halves); strong entries 0.30% or
/// more away won 29% (21 legs, 25% on the test half), no better than a plain entry, so they stake the base.
const COMEBACK_STRONG_MAX_DIST: f64 = 0.003;
/// Raised from 2 to 3 on Dec 7 at the owner's call: test half +$1,846 against +$1,351, worst window -$124 against -$83.
const COMEBACK_STRONG_STAKE_MULT: f64 = 3.0;
/// The fourth sign, from the Dec 7 16:45 and 17:00 UTC windows (+$131 and +$114 on paper): BTC had run 0.4% or more
/// away from the trade's side of its 15-minute range of minute closes and was coming back at 0.05% a minute or faster.
/// On the replay, near the strike, those legs won 43% (51 legs; 50% of 34 on the test half) against 30% for the rest,
/// and as a stake sign they added +$47 to the train half and +$326 to the test half. The size of the turn by itself
/// predicts nothing: legs turning under 0.02% won as often as any, and a floor of 0.02% to 0.05% on the turn cut the
/// train half's profit by half or more, so no floor.
const COMEBACK_EXHAUST_RANGE_MINUTES: i64 = 15;
const COMEBACK_EXHAUST_MIN_CLOSES: usize = 10;
const COMEBACK_EXHAUST_EXCURSION: f64 = 0.004;
const COMEBACK_EXHAUST_TURN: f64 = 0.0005;
/// Two or more signs at once, near the strike: two of the first three signs won 7 of 8 legs on the replay, three signs
/// of any kind 11 of 15. x5 on them took the test half from +$1,864 to +$2,717 and the train half from +$1,469 to
/// +$1,694 with the worst window unchanged (-$77 / -$94). x6 did more still; the sample is small, so x5.
const COMEBACK_TWO_SIGN_STAKE_MULT: f64 = 5.0;
/// A live comeback entry stakes the larger of the mode's stake and this share of the Kelly stake on the walk's edge,
/// `(p - price) / (1 - price)`, over the balance; the strong-turn multiplier applies on top. The owner's rule (Dec 7):
/// the likelier the win, the more is risked. Per-window replay over 1,692 windows, cap 8, strong x2, held-side guard:
/// flat $5 made +$1,351 on the test half (worst window -$83); a quarter of Kelly on a $100 bankroll +$1,463 (worst -$83);
/// half Kelly +$2,397 (worst -$132). Removing the cap lost money on every variant. COMEBACK_KELLY in .env; 0 turns it off.
const COMEBACK_KELLY_DEFAULT: f64 = 0.25;
/// The real dollars the comeback family (comeback, comeback8 and Hermes's rule together) may put into one window: this
/// share of the balance, and never more than the daily loss stop, so one window cannot lose more than the day may.
/// Dec 8, 08:42 UTC: three comeback orders of $75, $75 and $50 went out in two seconds on a $205 balance (none
/// filled), and the owner agreed to a cap. Replay, fixed $100 bank, three rules: the cap costs profit at every level,
/// because the family loses about 73% of its windows and is paid by the rest. Whole balance +$4,025 / +$5,455 by
/// half, worst window -$106; half the balance +$1,905 / +$2,857, worst -$53; the mirrored ideas' $15 +$655 /
/// +$1,093, worst -$16. Half is the level where a losing window cannot also end the day.
const COMEBACK_WINDOW_SHARE: f64 = 0.5;
/// Dec 8, the owner: a comeback wins rarely, so a real one stakes at most this, once a window across the comeback
/// rules. At 10c to 29c a $5 loss is the whole risk and a win pays $12 to $45.
const COMEBACK_REAL_MAX_DOLLARS: f64 = 5.0;
/// Dec 8: a real comeback also needs an ask of 20c or more and BTC within 0.15% of the strike. One $5 bet a window
/// on every trailing side at 10c to 29c, 22 days on Kalshi's results, whole days resampled: asks under 20c won 15%
/// and lost $1,343 [-1,988 to -719]; BTC over 0.15% away won 19% and lost $662 [-1,264 to -79]. Paper keeps both.
const COMEBACK_REAL_MIN_PRICE: f64 = 0.20;
const COMEBACK_REAL_MAX_DIST: f64 = 0.0015;
/// What is left of that cap after `spent`. A stake is shrunk to it, not skipped: a Kelly stake can be larger than the cap.
fn comeback_window_room(spent: f64, balance: f64, daily_stop: f64) -> f64 {
    let cap = COMEBACK_WINDOW_SHARE * balance;
    (if daily_stop > 0.0 { cap.min(daily_stop) } else { cap } - spent).max(0.0)
}
/// Hermes's paper rule: the comeback with constants Hermes (the research agent on the other box) last got past the
/// replay gates in `research/learn/tune.js`. The file is written by the unprivileged `hermes` user on this box, read at
/// the start of every window, and every value is clamped here whatever the file says. Live since Dec 8 at the owner's
/// direction (HERMES_LIVE): a bad tune now costs real money, bounded by the clamps and the daily stop. No file, no rule.
const HERMES_TUNE_PATH: &str = "/var/lib/kalshirust-hermes/tune.json";
/// Hermes's tune of the LIVE pullback (Dec 8, at the owner's direction): the lead past the strike, the highest ask and
/// the latest entry, from the file `research/learn/ptune.js` writes once a proposal passes its whole-day replay gates.
/// Read at the start of every window and clamped here to the band the Dec 8 study found profitable, whatever the file
/// says. Entries a window and stakes are not Hermes's to move. Delete the file to return to the built-in constants.
const PULLBACK_TUNE_PATH: &str = "/var/lib/kalshirust-hermes/pullback.json";
const HERMES_PULLBACK_LIVE: bool = true;
/// What Hermes found on its last run, for the HUD's Hermes section: `{"version", "items": [{"headline", "evidence"}]}`.
const HERMES_FINDINGS_PATH: &str = "/var/lib/kalshirust-hermes/findings.json";
/// Hermes's loss review (Dec 10, the owner: "have Hermes study why a trade loses and correct the losses"): conditions
/// under which the $1,000 paper account skips a rule's entry, written by `research/learn/skip.js` only once a proposal
/// passed its day-split gate on the reviewed trades. Paper account only; real money needs the owner's OK and a build.
const HERMES_SKIPS_PATH: &str = "/var/lib/kalshirust-hermes/skips.json";
const HERMES_SKIPS_TOLD_PATH: &str = "hermes_skips_told.txt";
/// The versions of those two files the HUD has already been told about, so a restart does not repeat them.
const HERMES_TOLD_PATH: &str = "hermes_told.json";
/// Three paper ideas from the Dec 6 study of 896 leader entries (Supabase quotes Nov 2 to Dec 6, picked on Nov 2-20,
/// scored on Nov 20-Dec 6, $5 at the ask plus 1c, after fees). The leader is the side asking 55c to 80c with BTC
/// 0.12% or more past the strike its way and 5 to 14.5 minutes left.
/// - pullback: the leader while BTC sits below the top tenth of its 15-minute range on the leader's side. Buying at
///   the 15-minute extreme lost on both halves (-$47 on 234, -$120 on 238); off it, +$33 on 166 and +$19 on 258.
/// - onecross: the leader once BTC has crossed the strike exactly once this window. +$34 on 77, +$20 on 75; one of
///   about 20 cuts, so it may be luck.
/// - late: the leader asking up to 98c with 75 s to 4 minutes left and BTC 2 or more 15-minute sigmas past the
///   strike for the time left. 99.5% of 2,547 won, about +3c a $5 trade; one loss costs about 170 wins.
/// The first buy of each fires on the rule alone, as tested. A repeat needs the walk (`norm_cdf(z)`) to give the
/// current ask IDEA_REPEAT_MIN_EV_CENTS or more a contract after the fee, at least IDEA_REPEAT_SECS after the last
/// buy, and stops at IDEA_WINDOW_DOLLARS of cost per idea per window, so a reversal against all three costs at most
/// $45, inside the $50 daily stop. Paper only (source "shadow").
const LEADER_MIN_PRICE: f64 = 0.55;
/// 90c and 120 s from Dec 8 (were 80c and 300 s): the owner made the old RISK band the standard. With the 0.30% lead it
/// won 92% [89-96] and $31 a day [7 to 61] over 22 days against 89% [82-96] and $12 [2 to 26] for the 80c, 300 s band.
const LEADER_MAX_PRICE: f64 = 0.90;
/// 0.20% from Dec 8 (was 0.12%), after four real NO buys 0.13% to 0.16% under the strike with ten minutes left lost
/// $43.40 when BTC closed $8.84 over it. Replay of the live pullback by minimum lead, later half / last 7 days:
/// 0.12% +$26 / +$242 at 77% / 79% won; 0.20% +$207 / +$287 at 80% / 81%, on about two thirds of the trades.
/// 0.30% later on Dec 8: the 0.20% was picked on the same days it was scored on. Scored again over all 22 days with
/// whole days resampled (95% range), with the average check: 0.20% won 82% [71-90], $11 a day [-12 to 34], worst day
/// -$158; 0.30% won 89% [82-96], $12 a day [2 to 26], worst day -$18, on half the trades. 0.25% and 0.35% sit either
/// side of it and are also up, so it is not a lone peak. Most of the trades come from Dec 1 to 8.
const LEADER_MIN_LEAD: f64 = 0.0030;
const LEADER_MIN_SECS_LEFT: f64 = 120.0;
const LEADER_MAX_SECS_LEFT: f64 = 870.0;
const PULLBACK_RANGE_MINUTES: i64 = 15;
const PULLBACK_MIN_CLOSES: usize = 10;
const PULLBACK_MAX_POS: f64 = 0.9;
/// Dec 8, after the 06:45 window: the pullback also needs BTC on its side of the plain average of the last
/// PULLBACK_AVG_MINUTES one-minute closes, and PULLBACK_EARLY_LEAD past the strike while more than
/// PULLBACK_EARLY_SECS are left. Replay against the 0.20% lead alone, earlier half / later half / last 7 days:
/// SAFE +$1 / +$250 / +$290 against -$71 / +$207 / +$287; RISK -$129 / +$629 / +$711 against -$215 / +$563 / +$682,
/// on about three quarters of the trades. Scored with a volume-weighted average too (better still), but the bot
/// keeps closes without volume.
const PULLBACK_AVG_MINUTES: i64 = 30;
const PULLBACK_AVG_MIN_CLOSES: usize = 24;
const PULLBACK_EARLY_SECS: f64 = 600.0;
const PULLBACK_EARLY_LEAD: f64 = 0.0025;
/// Whether the pullback may buy `side`: BTC on that side of its recent average, and far enough past the strike for
/// the time left.
fn pullback_ok(side: Side, spot: f64, strike: f64, secs_left: f64, avg: Option<f64>) -> bool {
    let sign = match side { Side::Yes => 1.0, Side::No => -1.0 };
    let with_avg = avg.map_or(false, |a| a > 0.0 && sign * (spot / a - 1.0) >= 0.0);
    let lead = sign * (spot / strike - 1.0);
    with_avg && (secs_left <= PULLBACK_EARLY_SECS || lead >= PULLBACK_EARLY_LEAD - 1e-12)
}
/// Dec 8, after real pullback buys read at 77% to 86% lost four windows with BTC 0.13% to 0.31% past the strike: the
/// walk on 15 minutes of one-minute closes runs low on volatility, so the pullback's win chance uses the larger of it
/// and the engine's 15-minute sigma (`sigma_15m`, candles or ticks). Market replay, Nov 2 to Dec 8, leaders at 55c to
/// 89c with 5 to 14.5 minutes left: under 0.6 engine sigmas past the strike the leader lost money in every price band on
/// both halves (about -$1,180 on $5 a window), from 0.6 it mostly paid. The 75% bar on this read needs about 0.67.
fn cautious_sigma(idea_per_sec: Option<f64>, engine_15m: Option<f64>) -> Option<f64> {
    let engine = engine_15m.filter(|s| *s > 0.0).map(|s| s / 900f64.sqrt());
    match (idea_per_sec.filter(|s| *s > 0.0), engine) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    }
}
/// A strike cross counts once BTC is this far past the strike on the other side, so jitter at the strike is not a cross.
const CROSS_BAND: f64 = 0.0002;
/// The late idea, back for real on Dec 8 at the owner's direction (the high win rate rules, live), on a tighter cut
/// than the one retired that morning: the side asking 50c to 94c with 75 s to 4 minutes left and BTC 2.5 or more
/// 15-minute sigmas past the strike, once a window. Replay, first entry a window, $5 paying 1c more: 21 of 21 won
/// +$10.39 before Nov 24, 8 of 8 +$2.81 after. The retired cut (2 sigmas, asks to 98c) won 96% and lost $14.53 on
/// the later half: above 94c one loss costs more than the wins around it pay. 29 trades is a thin record.
const LATE_MIN_SECS_LEFT: f64 = 75.0;
const LATE_MAX_SECS_LEFT: f64 = 240.0;
const LATE_MIN_Z: f64 = 2.5;
const LATE_MAX_ASK: f64 = 0.94;
const IDEA_VOL_MINUTES: i64 = 15;
const IDEA_MIN_RETURNS: usize = 12;
const IDEA_REPEAT_SECS: i64 = 15;
const IDEA_REPEAT_MIN_EV_CENTS: f64 = 1.0;
const IDEA_WINDOW_DOLLARS: f64 = 15.0;
/// The Kalshi exchange KXBTC15M trades on (`exchange_index` on the market and the series).
const BTC_EXCHANGE_INDEX: i64 = 2;
/// A tuner file older than this is ignored, so a tuner that died cannot hold an old decision in place.
const ADAPTIVE_MAX_AGE_SECS: i64 = 6 * 3600;
/// A live stake is this share of the Kalshi balance, capped by the mode's max (MAX_ORDER_DOLLARS): $30
/// funds $4.50 trades and a losing run shrinks the stake instead of emptying the account. STAKE_FRACTION.
const STAKE_FRACTION_DEFAULT: f64 = 0.15;
/// The live run's loss, over all days, that turns the bot to paper (TOTAL_LOSS_LIMIT_DOLLARS).
const TOTAL_LOSS_LIMIT_DEFAULT: f64 = 30.0;
/// A live bot with less than this in the account waits for the deposit instead of trading paper.
const MIN_LIVE_BALANCE: f64 = 5.0;
/// A Kalshi socket that has said nothing this long is treated as dead (ticker, book and pings all count).
const KALSHI_WS_SILENCE: Duration = Duration::from_secs(20);
/// A live order's limit sits this far above the ask it was priced on. The signals are rises, so
/// the ask keeps moving while the order is in flight: 7 of 7 live orders at the exact ask got no
/// fill. The order still fills at the book's price, and paying 2c more keeps the rule positive.
const IOC_CUSHION: f64 = 0.02;
const RECONCILE_SECS: u64 = 120;
/// A failed balance read is tried again no sooner than this, and a good one is repeated this long into the window.
const BALANCE_RETRY: Duration = Duration::from_secs(20);
const BALANCE_SECOND_READ: Duration = Duration::from_secs(120);
const RECONCILE_PUBLISH_SECS: i64 = 3600;
/// The last-90 slot never buys a side whose mid fell by this much over the lookback.
const FALLING_LOOKBACK_SECS: i64 = 30;
const FALLING_MOVE: f64 = 0.01;
/// Too little history to rule out a fall counts as falling.
const FALLING_MIN_HISTORY_SECS: i64 = 15;
/// NORMAL places no settlement or early trades, so these bands only mark its range.
const NORMAL_PRICE_BANDS: &[(f64, f64)] = &[(0.50, 0.82)];
/// At or below this price a $5 stake wins at least $3 (5 * (1 - p) / p >= 3).
const BIG_WIN_MAX_PRICE: f64 = 0.625;

/// Entry rules for one mode. NORMAL (SAFE on the HUD) is the measured-edge default; RISK is the same rules with
/// a looser pullback (RISK_LEADER_MIN_LEAD), switched by the HUD's RISK / SAFE button.
#[derive(Debug, Clone)]
struct ModeParams {
    name: String,
    max_order_dollars: f64,
    min_edge_cents: f64,
    bets_per_window: usize,
    min_secs_left: f64,
    max_secs_left: f64,
    /// Settlement engine, first trade of the window: minimum win probability and minimum
    /// number of published settlement prints behind it. NORMAL waits for prints (a
    /// calculation); RISK may act on the projection before the settlement minute begins.
    settle_min_pwin: f64,
    settle_min_known: usize,
    /// Minimum fee-adjusted edge, in cents per contract, for a settlement trade.
    settle_min_edge_cents: f64,
    /// Second trade of the window.
    settle_second_min_pwin: f64,
    settle_second_min_known: usize,
    /// Stake as a multiple of Kelly on the bankroll; 0 means a flat stake.
    kelly_mult: f64,
    /// Flat stakes: multiplier on a sure bet. 1 keeps every trade the same size.
    sure_mult: f64,
    /// Trades the settlement engine may take in a window.
    settle_trades: usize,
    /// The early engine trades before the settlement minute on a model blend, with no
    /// probability floor. It is not settlement math, so NORMAL keeps it off.
    early_engine: bool,
    /// Highest price the settlement engine will pay in this mode.
    max_price: f64,
    /// Minimum expected profit, in dollars, on the stake it would put down.
    min_ev_dollars: f64,
    /// Whether the sharp-rise slot trades in this mode.
    sharp_slot: bool,
    /// The prices this mode will buy at in the settlement slot.
    price_bands: &'static [(f64, f64)],
}

/// RISK is SAFE (stored as NORMAL) with a looser pullback at the same stakes. Dec 8, the owner: "make SAFE into RISK
/// because it has a higher win percentage and profit over time... and make RISK riskier than RISK". So SAFE took the
/// old RISK band (LEADER_MAX_PRICE, LEADER_MIN_SECS_LEFT, PULLBACK_EXTRA_ENTRIES), and RISK now takes a leader
/// RISK_LEADER_MIN_LEAD past the strike with RISK_EXTRA_ENTRIES more entries a window. Replay over 22 days on Kalshi's
/// results, whole days resampled: SAFE 539 trades, 92% won [89-96], $31 a day [7 to 61], worst day -$27, 4 losing
/// days; RISK 819 trades, 89% [84-94], $32 a day [0 to 73], worst day -$83, 7 losing days. A 0.20% lead (85%, worst
/// day -$244) and asks to 93c or 95c (ranges reach a loss) were scored and left out.
const RISK_LEADER_MIN_LEAD: f64 = 0.0025;
const PULLBACK_EXTRA_ENTRIES: f64 = 3.0;
const RISK_EXTRA_ENTRIES: f64 = 6.0;
fn mode_params(name: &str) -> ModeParams {
    let f = |k: &str, d: f64| env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    if name.eq_ignore_ascii_case("RISK") {
        let safe = mode_params("NORMAL");
        ModeParams { name: "RISK".into(), ..safe }
    } else {
        ModeParams {
            name: "NORMAL".into(),
            max_order_dollars: f("MAX_ORDER_DOLLARS", 5.0),
            min_edge_cents: f("MIN_EDGE_CENTS", 2.0),
            bets_per_window: f("BETS_PER_WINDOW", 1.0) as usize,
            min_secs_left: f("MIN_SECS_LEFT", 90.0),
            max_secs_left: f("MAX_SECS_LEFT", 300.0),
            settle_min_pwin: f("SETTLE_MIN_PWIN", 0.75),
            settle_min_known: f("SETTLE_MIN_KNOWN", 0.0) as usize,
            settle_min_edge_cents: f("SETTLE_MIN_EDGE_CENTS", 2.0),
            settle_second_min_pwin: f("SETTLE_SECOND_MIN_PWIN", 0.95),
            settle_second_min_known: SETTLE_SECOND_MIN_KNOWN,
            kelly_mult: 0.0,
            sure_mult: f("SURE_BET_MULT", 1.0),
            settle_trades: 0,
            early_engine: env::var("EARLY_ENGINE").map(|v| v.eq_ignore_ascii_case("true")).unwrap_or(false),
            max_price: f("SETTLE_MAX_PRICE", 0.97),
            min_ev_dollars: f("MIN_EV_DOLLARS", 0.15),
            sharp_slot: true,
            price_bands: NORMAL_PRICE_BANDS,
        }
    }
}

struct Ctx {
    client: reqwest::Client,
    rest_base: &'static str,
    ws_host: &'static str,
    live: AtomicBool,
    api_key_id: String,
    pem_path: String,
    supa: Option<Supa>,
    vol: SharedVol,
    mode: Arc<std::sync::Mutex<String>>,
    book: Arc<Mutex<TradeBook>>,
    /// Fraction of the last two minutes' move carried into the forecast (0 = pure GBM).
    momentum_weight: f64,
    /// How far the forecast moves from the market mid toward the model (1 = pure model).
    model_weight: f64,
    /// Published 1-second BRTI prints plus the Coinbase anchor for the settlement engine.
    brti: settle::SharedBrti,
    /// Dollar floor on the settlement estimate's spread (feed timing + basis error).
    settle_noise_dollars: f64,
    /// The analytics engine must agree before a settlement trade. Off, it only logs.
    analytics_veto: bool,
    /// Bankroll for Kelly sizing: the env value, capped by the live balance when live.
    bankroll_dollars: f64,
    /// Stop opening live trades once today's realized loss reaches this many dollars.
    daily_loss_limit: f64,
    /// Once the live run's realized loss reaches this many dollars the bot drops to paper for good
    /// (until trades.jsonl is archived); see TOTAL_LOSS_LIMIT_DEFAULT.
    total_loss_limit: f64,
    /// Share of the balance a live trade may use; see STAKE_FRACTION_DEFAULT.
    stake_fraction: f64,
    /// Share of the Kelly stake a live comeback entry may use; see COMEBACK_KELLY_DEFAULT.
    comeback_kelly: f64,
    /// The simulated account's starting dollars (SIM_BANKROLL_DOLLARS; 0 turns it off); see `sim_balance`.
    sim_bankroll: f64,
    /// The simulated account's daily stop (SIM_DAILY_LOSS_LIMIT_DOLLARS).
    sim_daily_loss_limit: f64,
    /// The Kalshi balance, read at startup and again at every window when live.
    balance: std::sync::Mutex<f64>,
    /// Strikes of recent windows for the hour trend.
    strikes: std::sync::Mutex<Strikes>,
    /// Strike crosses of recent windows, for the paper learn calm-hour skip.
    chop: std::sync::Mutex<ChopHistory>,
    /// The win gauge's newest reading for the open window (gauge.rs), for the HUD. Nothing trades on it.
    gauge: std::sync::Mutex<Option<serde_json::Value>>,
    /// Refills the BTC exchange from the main balance; None unless AUTO_TOPUP=true.
    topup: Option<topup::TopUp>,
    /// The open window's top of book, for the site's Buy buttons.
    quote: std::sync::Mutex<Option<LiveQuote>>,
    learner: std::sync::Mutex<online::Learner>,
    analog: std::sync::Mutex<analog::AnalogBook>,
    /// What the HUD's learning log has already been told (learn.rs).
    learn: std::sync::Mutex<learn::Journal>,
    /// Real-money entries rest post-only bids through maker_loop instead of buying at the ask; None unless USE_MAKER_LOOP=true.
    maker: Option<maker_loop::MakerConfig>,
    /// The open window's feeds for the maker loop.
    maker_feeds: std::sync::Mutex<Option<MakerFeeds>>,
    /// Whether a HUD tab is open, which sets how often quotes are pushed.
    viewers: Arc<watch::Viewers>,
}

/// What run_window shares with a maker loop it did not start: the latest tick and book, and a fill channel per loop.
struct MakerFeeds {
    ticker: String,
    tick: tokio::sync::watch::Receiver<maker_loop::MarketTick>,
    book: tokio::sync::watch::Receiver<maker_loop::OrderBookTop>,
    fills: Vec<tokio::sync::mpsc::Sender<maker_loop::FillEvent>>,
    busy: Arc<AtomicBool>,
}

/// Dollars for a settlement trade. A flat stake when the mode's Kelly multiple is 0
/// (NORMAL), scaled by `sure_mult` on a sure bet; otherwise that multiple of Kelly on the bankroll, where
/// Kelly for a binary at price p with win probability q is (q - p) / (1 - p), floored at $5
/// and capped by the mode.
fn settle_size(mode: &ModeParams, p_win: f64, price: f64, bankroll: f64, sure: bool) -> f64 {
    if mode.kelly_mult <= 0.0 {
        return if sure { mode.max_order_dollars * mode.sure_mult } else { mode.max_order_dollars };
    }
    let f_star = ((p_win - price) / (1.0 - price)).max(0.0);
    (mode.kelly_mult * bankroll * f_star).max(5.0).min(mode.max_order_dollars)
}

fn in_price_band(bands: &[(f64, f64)], price: f64) -> bool {
    bands.iter().any(|(lo, hi)| price >= lo - 1e-9 && price <= hi + 1e-9)
}

/// Whether `side`'s mid is falling, from (time, YES mid) samples, oldest first.
fn side_is_falling(samples: &VecDeque<(i64, f64)>, side: Side, now: i64) -> bool {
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
fn sharp_move(samples: &VecDeque<(i64, f64)>, now: i64) -> Option<f64> {
    let &(_, latest) = samples.back()?;
    let &(then_ts, then) = samples.iter().find(|(t, _)| *t >= now - SHARP_LOOKBACK_SECS)?;
    (now - then_ts >= SHARP_LOOKBACK_SECS - SHARP_SLACK_SECS).then_some(latest - then)
}

/// The lag log (`lag_log.jsonl`, read by `research/lag_study.py`): when Coinbase BTC moves LAG_MOVE_DOLLARS or
/// more inside LAG_MOVE_MS while neither side is near certain, the Kalshi quote is recorded then and again at
/// each of LAG_MARKS_MS. It places nothing; it shows whether the book trails the move long enough to trade.
const LAG_MOVE_DOLLARS: f64 = 15.0;
const LAG_MOVE_MS: u128 = 1000;
const LAG_MARKS_MS: [u128; 5] = [250, 500, 1000, 2000, 5000];
const LAG_COOLDOWN_MS: u128 = 2000;
const LAG_FILE: &str = "lag_log.jsonl";
/// Every rule re-checks on each Coinbase tick or Kalshi book change, at most once per EVAL_MIN_GAP; a change that
/// lands inside the gap is checked when the gap ends. Until Dec 8 the rules before the last 90 seconds ran only on a
/// 500 ms timer, so a setup could wait up to half a second to be seen. The timer stays as a fallback for a quiet feed.
const EVAL_MIN_GAP: Duration = Duration::from_millis(100);
const EVAL_FALLBACK: Duration = Duration::from_millis(500);
/// Kalshi closes idle connections, and a new one costs about 50 ms of TCP and TLS from the VPS against about 5 ms on
/// a kept one (measured Dec 8): a light read every KALSHI_WARM keeps one open for the next order.
const KALSHI_WARM: Duration = Duration::from_secs(15);

struct LagEvent {
    at: Instant,
    head: serde_json::Value,
    samples: Vec<serde_json::Value>,
}

#[derive(Default)]
struct LagLog {
    spots: VecDeque<(Instant, f64)>,
    pending: Vec<LagEvent>,
    last_trigger: Option<Instant>,
}

impl LagLog {
    /// Take one reading of BTC and the YES quote. Returns the events whose last mark has now passed.
    #[allow(clippy::too_many_arguments)]
    fn observe(&mut self, now: Instant, ts_ms: i64, ticker: &str, strike: f64, secs_left: f64, spot: f64, bid: f64, ask: f64, book_age_ms: u128) -> Vec<serde_json::Value> {
        let mut done = Vec::new();
        if spot <= 0.0 {
            return done;
        }
        let sample = |ms: u128| json!({ "ms": ms as u64, "bid": bid, "ask": ask, "spot": spot, "book_age_ms": book_age_ms as u64 });
        for e in &mut self.pending {
            let elapsed = now.duration_since(e.at).as_millis();
            while e.samples.len() < LAG_MARKS_MS.len() && elapsed >= LAG_MARKS_MS[e.samples.len()] {
                e.samples.push(sample(elapsed));
            }
        }
        let mut i = 0;
        while i < self.pending.len() {
            if self.pending[i].samples.len() == LAG_MARKS_MS.len() {
                let e = self.pending.remove(i);
                let mut v = e.head;
                v["samples"] = json!(e.samples);
                done.push(v);
            } else {
                i += 1;
            }
        }
        self.spots.push_back((now, spot));
        while self.spots.front().map_or(false, |(t, _)| now.duration_since(*t).as_millis() > LAG_MOVE_MS) {
            self.spots.pop_front();
        }
        let moved = spot - self.spots.front().map_or(spot, |(_, s)| *s);
        let cooled = self.last_trigger.map_or(true, |t| now.duration_since(t).as_millis() >= LAG_COOLDOWN_MS);
        if moved.abs() >= LAG_MOVE_DOLLARS && cooled && ask >= 0.05 && bid <= 0.95 {
            self.pending.push(LagEvent {
                at: now,
                head: json!({ "ts_ms": ts_ms, "ticker": ticker, "strike": strike, "secs_left": secs_left, "move": moved, "spot": spot, "bid": bid, "ask": ask, "book_age_ms": book_age_ms as u64 }),
                samples: Vec::new(),
            });
            self.last_trigger = Some(now);
            self.spots.clear();
            self.spots.push_back((now, spot));
        }
        done
    }
}

/// The limit a live immediate-or-cancel order is sent at, for a signal priced at `price`.
fn ioc_limit(price: f64) -> f64 {
    ((price + IOC_CUSHION).min(0.99) * 100.0).round() / 100.0
}

/// The comeback family's limit: a quarter of the walk's edge over the ask, between IOC_CUSHION and 6c. Dec 8: the
/// family made the paper profit (+$407 comeback8, +$356 Hermes's rule in ten hours) and no real money, because all
/// nine real orders at 2c over the ask found the ask gone; the cheap side reprices fastest on the turn the rule
/// buys. The order still fills at the book's price, and the entry keeps three quarters of its edge at worst.
fn comeback_limit(price: f64, edge_cents: f64) -> f64 {
    ((price + (edge_cents / 400.0).clamp(IOC_CUSHION, 0.06)).min(0.99) * 100.0).round() / 100.0
}

/// Strikes of the windows seen, and of the recent ones fetched at startup, by close time. A strike is
/// BTC at the window's open, so two of them an hour apart give the hour's move.
#[derive(Default)]
struct Strikes(Vec<(i64, f64)>);

impl Strikes {
    fn push(&mut self, close_ts: i64, strike: f64) {
        if self.0.iter().any(|(t, _)| *t == close_ts) {
            return;
        }
        self.0.push((close_ts, strike));
        self.0.sort_by_key(|x| x.0);
        if self.0.len() > 16 {
            self.0.remove(0);
        }
    }

    /// BTC's move, in dollars, from the window that closed TREND_SECS before `close_ts` to `strike`.
    fn hour_trend(&self, close_ts: i64, strike: f64) -> Option<f64> {
        let want = close_ts - TREND_SECS;
        self.0.iter().find(|(t, _)| (*t - want).abs() <= 60).map(|(_, s)| strike - s)
    }
}

fn trend_agrees(trend: f64, side: Side) -> bool {
    match side {
        Side::Yes => trend > 0.0,
        Side::No => trend < 0.0,
    }
}

fn trend_stretched(trend: f64, strike: f64) -> bool {
    strike > 0.0 && trend.abs() / strike >= TREND_MAX_MOVE
}

fn trend_label(trend: Option<f64>) -> String {
    trend.map_or("BTC ? over 60 min".to_string(), |t| format!("BTC {:+.0}$ over 60 min", t))
}

/// The dollars a trade may use: live, a share of the balance capped by the mode's stake; paper, the mode's stake.
fn live_stake(max: f64, live: bool, fraction: f64, balance: f64) -> f64 {
    if live && fraction > 0.0 {
        max.min(fraction * balance)
    } else {
        max
    }
}

/// Every paper idea also trades for real (Dec 7, at the owner's direction: everything from now on is a live trade, with
/// the paper records kept alongside). After a rule's paper record, `mirror_live` buys the same side at the same price
/// with the live stake (`live_stake`, times the rule's multiplier) under the live run's guards: the account funded, the
/// daily stop, the ledger open, and never against a side already held in the window. Each idea keeps its own cap on
/// entries a window (one look, one a side, or IDEA_WINDOW_DOLLARS), so like the live comeback it is not held to the
/// mode's bets a window, which was written for one rule. Off, the ideas are paper only, as before.
/// Dec 8, the owner: "accept high probability win rates, don't enter trades that are losses". An idea trades only
/// when the walk gives its side IDEAS_LIVE_MIN_P or more and the ask still pays after the fee, and never against a
/// side already held in the window; otherwise it is skipped and logged. From IDEAS_LIVE_SURE_P the stake is
/// IDEAS_LIVE_SURE_MULT times the base (or the rule's own multiplier, whichever is larger), and an idea's real spend in a window stays inside its cap (`live_window_room`). The leader ideas may also pass their window cost cap on a read of IDEAS_LIVE_TRIPLE_P or more
/// (`idea_due`, three times IDEA_WINDOW_DOLLARS). The walk is a coin flip near the strike and the ask is sharper than it
/// by 1c to 2c (STRATEGY.md, Dec 7 calibration), so these tiers are the place to tune as the live record comes in.
const IDEAS_LIVE: bool = true;
/// 0.75 from Dec 8 05:41 UTC, the owner's standard (the server had run 0.90 since 02:08 UTC).
const IDEAS_LIVE_MIN_P: f64 = 0.75;
const IDEAS_LIVE_TRIPLE_P: f64 = 0.85;

/// The stake tier of the mirrored ideas. x2 from 75% and x3 from 85% until Dec 8, 08:30 UTC, then flat (the owner:
/// "Flat"), because a walk of 75% to 90% won what the ask already said. From 09:05 UTC, the owner: "If we are really
/// confident and sure about the win probability, increase the stakes". On the 1,732-window replay only reads of 90%
/// or more paid for it: 26 of 31 pullback windows won at about 78c, and x3 there took the full record from +$44 to
/// +$62 with the window's real spend held to its cap. Reads of 85% to 90% won 65% of 34 on the first half, so they
/// stay at x1. A thin sample: the first tier to drop if the live record disagrees.
/// Dec 8, 10:10 UTC, the owner: "earlier we were making multiple trades every window and profiting, let's recreate
/// that era". That hour was 07:00 UTC (15 real pullback trades in 3 windows at about $12, all won, +$39.10) under x2
/// from 75% and x3 from 85%, with no real-money cap but the paper one. Back to those tiers. Replay, $5 base: -$105 /
/// +$60 by half and +$274 on the last 7 days, against +$0 / +$35 / +$144 flat: more in recent weeks, a harder swing.
/// New with it: an idea's real spend a window also stops at IDEAS_WINDOW_SHARE of the balance (`live_window_room`).
const IDEAS_LIVE_DOUBLE_P: f64 = 0.75;
const IDEAS_LIVE_DOUBLE_MULT: f64 = 2.0;
const IDEAS_LIVE_SURE_P: f64 = 0.85;
const IDEAS_LIVE_SURE_MULT: f64 = 3.0;
const IDEAS_WINDOW_SHARE: f64 = 0.5;
/// Entries a window an idea may make: IDEA_WINDOW_DOLLARS of $5 paper entries, and twice that from a read of
/// IDEAS_LIVE_TRIPLE_P. It was three times until Dec 8, 11:00 UTC. Replay of the live pullback with the caps lifted,
/// by entry number in the window (train / test / last 7 days, return per $100 staked): entries 1 to 3 -1.3 / +0.6 /
/// +5.0, entries 4 to 6 -15.0 / +3.3 / +4.1, entries 7 to 9 -44.2 / -15.5 / -14.8 (43% to 64% won), 10 and later
/// -45 on every sample. The seventh entry and on is where a window that is turning keeps getting bought.
const IDEA_BASE_ENTRIES: f64 = 3.0;
const IDEA_SURE_WINDOW_MULT: f64 = 2.0;
/// The pullback's stake follows its own real record (Dec 8, the owner: "scale more trades per window with that high
/// 87% win rate, grow profit"). Over its last FORM_TRADES settled real trades: FORM_HOT or more won and the base
/// stake is the larger of the mode's stake and FORM_HOT_SHARE of the balance, so winnings raise the next stake and
/// losses lower it; under FORM_COLD (about what an 80c entry needs to pay) the x2 and x3 tiers are off. Fewer than
/// FORM_TRADES on the ledger is the base. The replay does not support a fixed raise: the live rule won 75% to 79% of
/// 120 to 230 windows a sample, about break-even, and a bank staking a share of itself fell 66% to 99% from its peak
/// on every setting tried, so the raise is paid for by the record and taken back by it.
const FORM_TRADES: usize = 30;
const FORM_HOT: f64 = 0.87;
const FORM_COLD: f64 = 0.80;
const FORM_HOT_SHARE: f64 = 0.065;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Form {
    Hot,
    Base,
    Cold,
}

impl Form {
    fn label(self) -> &'static str {
        match self {
            Form::Hot => "hot",
            Form::Base => "base",
            Form::Cold => "cold",
        }
    }
}

/// The form of a rule from its settled real results, oldest first.
fn form_of(results: &[bool]) -> Form {
    if results.len() < FORM_TRADES {
        return Form::Base;
    }
    let last = &results[results.len() - FORM_TRADES..];
    let rate = last.iter().filter(|w| **w).count() as f64 / FORM_TRADES as f64;
    if rate >= FORM_HOT - 1e-9 {
        Form::Hot
    } else if rate < FORM_COLD - 1e-9 {
        Form::Cold
    } else {
        Form::Base
    }
}

/// A rule's settled real trades on the ledger, oldest first: won or lost.
fn live_results(trades: &[paper::Trade], rule: &str) -> Vec<bool> {
    let title = format!("BTC 15 min ({})", rule);
    let mut settled: Vec<(i64, bool)> = trades.iter().filter(|t| t.live() && t.title == title).filter_map(|t| t.pnl.map(|p| (t.placed_ts, p > 0.0))).collect();
    settled.sort_by_key(|(ts, _)| *ts);
    settled.into_iter().map(|(_, won)| won).collect()
}

/// The stake multiplier for a win chance: x3 from IDEAS_LIVE_SURE_P, x2 from IDEAS_LIVE_DOUBLE_P, otherwise 1.
fn confidence_mult(p_side: f64) -> f64 {
    if p_side >= IDEAS_LIVE_SURE_P {
        IDEAS_LIVE_SURE_MULT
    } else if p_side >= IDEAS_LIVE_DOUBLE_P {
        IDEAS_LIVE_DOUBLE_MULT
    } else {
        1.0
    }
}

/// Whether a mirrored idea has room for `cost` more real dollars this window: the entries of `idea_due_at` at
/// `entry_dollars` each (the stake after its multiplier), and never more than IDEAS_WINDOW_SHARE of the balance.
fn live_window_room(spent: f64, cost: f64, p_side: f64, entry_dollars: f64, balance: f64, extra_entries: f64) -> bool {
    let entries = if p_side >= IDEAS_LIVE_TRIPLE_P { IDEA_BASE_ENTRIES * IDEA_SURE_WINDOW_MULT } else { IDEA_BASE_ENTRIES } + extra_entries;
    spent + cost <= (entries * entry_dollars).min(IDEAS_WINDOW_SHARE * balance) + 1e-9
}

/// The live rules this build runs, in one line for the HUD's learning log. Built from the constants, so it cannot
/// say something the bot does not do.
fn rules_line() -> String {
    format!("{} | Pullback's research record buys asks up to {:.0}c, the paper account and real money up to {:.0}c, down to {:.0} s left, BTC {:.2}% past the strike, {:.0} more entries a window | RISK: BTC {:.2}% past the strike and {:.0} more entries a window, same stakes", rules_line_safe(), LEADER_MAX_PRICE * 100.0, PULLBACK_MAX_PRICE * 100.0, LEADER_MIN_SECS_LEFT, LEADER_MIN_LEAD * 100.0, PULLBACK_EXTRA_ENTRIES, RISK_LEADER_MIN_LEAD * 100.0, RISK_EXTRA_ENTRIES)
}

fn rules_line_safe() -> String {
    let stake = if IDEAS_LIVE_DOUBLE_MULT <= 1.0 && IDEAS_LIVE_SURE_MULT <= 1.0 {
        format!("flat at every read, up to {:.0}% of the balance a window", IDEAS_WINDOW_SHARE * 100.0)
    } else {
        format!("x{:.0} from a {:.0}% read, x{:.0} from {:.0}%, up to {:.0}% of the balance a window", IDEAS_LIVE_DOUBLE_MULT, IDEAS_LIVE_DOUBLE_P * 100.0, IDEAS_LIVE_SURE_MULT, IDEAS_LIVE_SURE_P * 100.0, IDEAS_WINDOW_SHARE * 100.0)
    };
    let live = |on: bool| if on { "live" } else { "paper" };
    format!(
        "Pullback (last 10 min, 1+ engine sigma past the strike) and sure (93c-95c at 2.0+ engine sigmas, 96c-97c at 2.0+ on the larger of hour and 15-min volatility) trade for real from a {:.0}% read, pullback's on the larger of its walk and the engine sigma; chart, the early favourite, the fitted rule and late are paper | Stake {} | Pullback's base stake is {:.1}% of the balance while {:.0}% of its last {} real trades won, flat under {:.0}% | {:.0} entries a window, {:.0} from a {:.0}% read | Every position holds to the close | comeback8 {} | Hermes's rule {} | Comebacks up to {:.0}% of the balance a window | Buy buttons pay up to {:.0}c over the ask",
        IDEAS_LIVE_MIN_P * 100.0,
        stake,
        FORM_HOT_SHARE * 100.0,
        FORM_HOT * 100.0,
        FORM_TRADES,
        FORM_COLD * 100.0,
        IDEA_BASE_ENTRIES,
        IDEA_BASE_ENTRIES * IDEA_SURE_WINDOW_MULT,
        IDEAS_LIVE_TRIPLE_P * 100.0,
        if COMEBACK8_ON { live(COMEBACK8_LIVE) } else { "off" },
        live(HERMES_REAL),
        COMEBACK_WINDOW_SHARE * 100.0,
        MANUAL_CUSHION * 100.0
    )
}

/// Dec 9, the owner: "i dont have enough in my account to do live trades, but i still want you to do paper trades and
/// record them in CYAN", then "pretend like we are using real money with $1000 in the account", then 05:00 UTC "run both,
/// LIVE and Paper Trades but use the same rules". Every live leg (`mirror_live`, `comeback_rule_live`) also runs on a
/// simulated account, beside the real one and with its own window side and caps: the same gates, tiers, caps and form, with stakes sized on `sim_balance` and the
/// daily stop at SIM_DAILY_LOSS_LIMIT_DEFAULT (the live $30 scaled to the larger account). Its trades are paper (source
/// "shadow", client order id "sim-", title "(sim: rule)"), so they never reach the live ledger, the stops or a rule's
/// own paper record; the HUD shows them in cyan. SIM_BANKROLL_DOLLARS=0 turns it off.
/// Dec 11 23:21 UTC, the owner: "Change our paper bets from $5 to $100 each time and change our balance from 1000 to
/// 10,000". Every paper-account buy is SIM_STAKE_DOLLARS whatever rule or stake tier asked; the daily stop scales with it.
const SIM_BANKROLL_DEFAULT: f64 = 10_000.0;
/// Dec 15 06:51 UTC, the owner: "on paper bet $1000 every time". Stake and daily stop x10.
const SIM_DAILY_LOSS_LIMIT_DEFAULT: f64 = 3_000.0;
/// Dec 15 08:51 UTC, the owner: "bet 5000 for paper hands". 1,000 became 5,000.
/// 11:46 UTC, the owner: "switch paper to $1000 bets". 5,000 became 1,000.
/// Dec 18 02:31 UTC, the owner: "change paper bets to $100". 1,000 became 100; the daily stop scales to 3,000.
const SIM_STAKE_DOLLARS: f64 = 100.0;
/// The simulated account restarts at $10,000 from here (Dec 15 03:00 UTC; owner 02:44: "restart the bot and the hud and clear tables").
/// Older sim trades stay in the records but no longer count toward its balance, stop or form.
/// Analog matcher paper record Dec 21 (42 bets, one day): under 40c 9 of 18 +32%, 40-59c -15%, 60-79c -3%. Only the cheap band is kept; paper only until 100 bets at 70%.
const ANALOG_MAX_PRICE: f64 = 0.90;
/// Dec 25 20:03 UTC, owner: "fix analogs bug": a signal the paper account refuses (sigma gate, 60-69c band, news, the window's other side) no longer
/// ends Analog for the window; it looks again each second until one bet is recorded. Replay Dec 10-22 with the gates as they are: the old
/// give-up left 9 bets in 805 windows; looking again with 100 neighbours gives 63 (50 won, 75c average, -$43 at $100), so about break-even.
/// Owner Dec 22 03:36 UTC ("2"): Double Down is off, and the analog matcher buys only with its side 1+ sigma ahead of the strike (ONE_SIGMA_GATE), which prices it near 75-90c, so the old 40c cap is lifted.
const DOUBLE_DOWN_ON: bool = false;
/// Double Down (owner Dec 21 23:33 UTC): paper only. After the window's first paper buy, buy the held side again whenever its price is 4c or more
/// under the lowest buy so far, at most 2 rebuys, 3 paper bets a window with the first (owner Dec 22 03:10 UTC; each buy must be 4c under the last low), 30 s apart, 60 s or more before the close. Replay (151 windows Dec 10-21, held side at 22c
/// or less): 26 won (17%) at 20.5c, -7.6c a contract Dec 10-15 and -0.7c Dec 16-21, so it is a paper trial to prove itself over about 50 bets.
const DOUBLE_DOWN_MAX_BUYS: u32 = 2;
const DOUBLE_DOWN_GAP_SECS: i64 = 30;
const DOUBLE_DOWN_MIN_SECS: f64 = 60.0;
const DOUBLE_DOWN_MIN_DROP: f64 = 0.04;
const DOUBLE_DOWN_MIN_PRICE: f64 = 0.05;
/// Dec 22 02:17 UTC, after window 26DEC212115 (Analog NO at 40c with BTC $45 above the strike, then 7 Double Down NO buys down to 7c, about -$840):
/// Double Down rebuys only while the close forecast still gives the side at least 25%.
const DOUBLE_DOWN_FORECAST_MIN: f64 = 0.25;
/// Dip rule (owner Dec 22 18:37 UTC, thresholds set to 10c and 5c Dec 24 00:04 UTC): paper only. After the window's first paper buy, if the held side's price falls DIP_RULE_DROP or more under that
/// buy and then recovers DIP_RULE_BOUNCE off its low, buy the side once more at the recovered price, 3 paper bets a window at most with the first.
/// Replay (BTC quotes Dec 14-22, 557 windows, first buy proxied as the first 72-92c side with 4-14 min left): dip buys won 70% at 68c, +2.0c a contract
/// before fees, against +1.9c for the proxy's first buys alone, so it adds no edge yet and is a paper trial. Not the older 70-75c rule "dip".
const DIP_RULE_ON: bool = false;
const DIP_RULE_DROP: f64 = 0.10;
const DIP_RULE_BOUNCE: f64 = 0.05;
const DIP_RULE_MIN_SECS: f64 = 60.0;
const DIP_RULE_MAX_PRICE: f64 = 0.95;
const DIP_RULE_MAX_BETS: usize = 3;
/// Dec 24 owner: only mostly-sure trades. Dip buys (10c/5c, Dec 16-24, 514) with BTC 0.30+ sigmas ahead of the strike: 220 buys, 69% won, +2.7c a contract before fees,
/// positive in both halves; the 1.0 gate would block about 99% of them, so this rule has its own line.
const DIP_RULE_MIN_SIGMA: f64 = 0.30;
fn dip_rule_trigger(first_buy: f64, low: f64, price: f64) -> bool {
    first_buy - low >= DIP_RULE_DROP - 1e-9 && price >= low + DIP_RULE_BOUNCE - 1e-9 && price <= DIP_RULE_MAX_PRICE + 1e-9 && price < first_buy
}
const SIM_START_TS: i64 = 1798314300;

fn is_sim(t: &paper::Trade) -> bool {
    t.client_order_id.starts_with("sim-") && t.placed_ts >= SIM_START_TS
}

/// The simulated account's cash: the start plus its settled P&L, less what its open trades cost.
fn sim_balance(trades: &[paper::Trade], start: f64) -> f64 {
    start + trades.iter().filter(|t| is_sim(t)).map(|t| t.pnl.unwrap_or(-(t.cost + t.fee))).sum::<f64>()
}

fn sim_pnl_today(trades: &[paper::Trade], now: i64) -> f64 {
    let day_start = now - now.rem_euclid(86_400);
    trades.iter().filter(|t| is_sim(t) && t.placed_ts >= day_start).filter_map(|t| t.pnl).sum()
}

/// A rule's settled simulated trades, oldest first: won or lost (the simulated account's `live_results`).
fn sim_results(trades: &[paper::Trade], rule: &str) -> Vec<bool> {
    let title = format!("BTC 15 min (sim: {})", rule);
    let mut settled: Vec<(i64, bool)> = trades.iter().filter(|t| is_sim(t) && t.title == title).filter_map(|t| t.pnl.map(|p| (t.placed_ts, p > 0.0))).collect();
    settled.sort_by_key(|(ts, _)| *ts);
    settled.into_iter().map(|(_, won)| won).collect()
}

/// Whether a leg may trade: the simulated account whenever it is on, the real one when live and funded.
fn leg_on(ctx: &Ctx, sim: bool) -> bool {
    if sim { ctx.sim_bankroll > 0.0 } else { ctx.is_live() && ctx.funded() }
}

/// The simulated account's balance and whether its daily stop leaves room for a trade.
async fn sim_state(ctx: &Ctx) -> (f64, bool) {
    let b = ctx.book.lock().await;
    let now = chrono::Utc::now().timestamp();
    let open = ctx.sim_daily_loss_limit <= 0.0 || sim_pnl_today(&b.trades, now) > -ctx.sim_daily_loss_limit;
    (sim_balance(&b.trades, ctx.sim_bankroll), open)
}

/// Dec 10, the owner: "my bot shouldn't be able to bet UP and DOWN in the same window, we should pick one and stick with
/// the first read signal". The side of the first trade this window, when `side` is the other one; each account has its own.
async fn against_window_side(ctx: &Ctx, ticker: &str, sim: bool, side: Side) -> Option<String> {
    let b = ctx.book.lock().await;
    b.window_side(ticker, sim).filter(|w| *w != side.as_str()).map(str::to_string)
}

/// Dec 12, owner "Yes" to skipping paper entries within $25 of the strike with more than 5 minutes left, then "Apply
/// those rules to Live as well": there the price is right only about 59% of the time (Dec 10-12, 182 windows) and
/// nothing we log predicts it better. Checked in sim_record, enter and rest_fav; hand orders from the HUD are not.
const NEAR_STRIKE_DOLLARS: f64 = 25.0;
const NEAR_STRIKE_SECS_LEFT: i64 = 300;

/// Dec 13: favourites asking 60-69c with 3 to 7 minutes left lost after fees in each of Nov 2-19, Nov 20-Dec 6 and
/// Dec 7-13 (-6.3c, -3.9c, -0.4c a dollar, 1,095 windows), so no entry there.
/// Dec 13, owner "yes" to the news calendar on paper: the simulated account sits out a window when a US high-impact
/// release (Fed, inflation, jobs) lands in it or up to NEWS_SKIP_BEFORE_SECS before it opens. Real money unchanged.
const NEWS_SKIP_BEFORE_SECS: i64 = 120;

fn mid_band_skip(price: f64, secs_left: i64) -> bool {
    (0.595..0.695).contains(&price) && (180..=420).contains(&secs_left)
}

fn near_strike_skip(spot: f64, strike: f64, secs_left: i64) -> bool {
    spot > 0.0 && strike > 0.0 && (spot - strike).abs() < NEAR_STRIKE_DOLLARS && secs_left > NEAR_STRIKE_SECS_LEFT
}

/// Record a simulated-account trade of `dollars` at the edge's price. True when one was recorded.
#[allow(clippy::too_many_arguments)]
async fn sim_record(ctx: &Arc<Ctx>, ticker: &str, strike: f64, close_ts: i64, spot: f64, edge: models::Edge, _rule_dollars: f64, rule: &str, note: &str) -> bool {
    if SIM_DROPPED_RULES.contains(&rule) || REMOVED_RULES.contains(&rule) {
        return false;
    }
    if choppy_window_skip(ctx, ticker, close_ts, rule, true) {
        return false;
    }
    let dollars = SIM_STAKE_DOLLARS;
    let count = (dollars / edge.price).floor() as u32;
    if count < 1 || !(0.01..=0.99).contains(&edge.price) {
        return false;
    }
    let secs_left = close_ts - chrono::Utc::now().timestamp();
    if near_strike_skip(spot, strike, secs_left) {
        println!("[SIM] {} | {} {} @ {:.0}c skipped: BTC ${:.0} from the strike with {}s left", ticker, rule, edge.side.as_str().to_uppercase(), edge.price * 100.0, (spot - strike).abs(), secs_left);
        return false;
    }
    if let Some((at, title)) = ext::high_news_between(close_ts - 900 - NEWS_SKIP_BEFORE_SECS, close_ts) {
        println!("[SIM] {} | {} {} @ {:.0}c skipped: {} at {} falls in this window", ticker, rule, edge.side.as_str().to_uppercase(), edge.price * 100.0, title,
            chrono::DateTime::from_timestamp(at, 0).map(|d| d.format("%H:%M UTC").to_string()).unwrap_or_default());
        return false;
    }
    if mid_band_skip(edge.price, secs_left) {
        println!("[SIM] {} | {} {} @ {:.0}c skipped: 60-69c with {}s left", ticker, rule, edge.side.as_str().to_uppercase(), edge.price * 100.0, secs_left);
        return false;
    }
    {
        let now_ts = chrono::Utc::now().timestamp();
        let (s5, s60) = { let v = ctx.vol.lock().unwrap(); (v.sigma_per_sec_over(now_ts, 5, 3), v.sigma_per_sec(now_ts)) };
        let p_up = s5.zip(s60).and_then(|(a, b)| forecast_p_up(spot, strike, secs_left as f64, a, b));
        let p_side = p_up.map(|p| match edge.side { Side::Yes => p, Side::No => 1.0 - p });
        if s5.zip(s60).is_none() && (rule == "doubledown" || one_sigma_gate_blocks(rule, f64::NEG_INFINITY, false)) {
            println!("[SIM] {} | {} {} @ {:.0}c skipped: volatility not measured yet (after a restart), so the gate and the forecast cannot judge it", ticker, rule, edge.side.as_str().to_uppercase(), edge.price * 100.0);
            return false;
        }
        if let Some(z) = s5.zip(s60).and_then(|(a, b)| side_sigmas_ahead(spot, strike, secs_left as f64, a, b, edge.side)) {
            let risk = ctx.mode().name == "RISK";
            if one_sigma_gate_blocks(rule, z, risk) {
                println!("[SIM] {} | {} {} @ {:.0}c skipped: only {:.2} sigmas ahead of the strike, the gate wants {:.2}", ticker, rule, edge.side.as_str().to_uppercase(), edge.price * 100.0, z, sigma_gate(rule, risk));
                return false;
            }
        }
        if forecast_veto(rule, p_side) {
            println!("[SIM] {} | {} {} @ {:.0}c skipped: the close forecast gives this side only {:.0}%", ticker, rule, edge.side.as_str().to_uppercase(), edge.price * 100.0, p_side.unwrap_or(0.0) * 100.0);
            return false;
        }
    }
    let account = sim_account(rule);
    let against = if account == "risk" {
        risk_window_side(&ctx.book.lock().await.trades, ticker).filter(|w| *w != edge.side.as_str())
    } else {
        against_window_side(ctx, ticker, true, edge.side).await
    };
    if let Some(held) = against {
        println!("[SIM] {} | {} {} @ {:.0}c skipped: this window already bet {}", ticker, rule, edge.side.as_str().to_uppercase(), edge.price * 100.0, held.to_uppercase());
        return false;
    }
    if let Some(txt) = fs::read_to_string(env::var("HERMES_SKIPS_PATH").unwrap_or_else(|_| HERMES_SKIPS_PATH.into())).ok() {
        let now = chrono::Utc::now().timestamp();
        let (_, skips) = hermes_skips_from_json(&txt, now);
        if !skips.is_empty() {
            let depth = ctx.quote.lock().unwrap().as_ref().filter(|q| q.ticker == ticker).and_then(|q| q.depth);
            let f = entry_fields(&ctx.vol.lock().unwrap(), depth, strike, close_ts, spot, edge.side, edge.price, now);
            if let Some(k) = hermes_skip_hit(&skips, note.split(" |").next().unwrap_or(rule), &f) {
                println!("[SIM] {} | {} {} @ {:.0}c skipped by Hermes's loss review ({})", ticker, rule, edge.side.as_str().to_uppercase(), edge.price * 100.0, k.id);
                return false;
            }
        }
    }
    let now = chrono::Utc::now();
    let cost = count as f64 * edge.price;
    println!("[SIM] {} | {} {} x{} @ {:.0}c (${:.2}) | {}", ticker, rule, edge.side.as_str().to_uppercase(), count, edge.price * 100.0, cost, note);
    ctx.book.lock().await.record(
        Trade {
            mode: format!("PAPER-{}", ctx.mode().name),
            source: "shadow".into(),
            ticker: ticker.to_string(),
            title: format!("BTC 15 min ({}: {})", account, rule),
            side: edge.side.as_str().into(),
            price: edge.price,
            count,
            cost,
            fee: order_fee(edge.price, count),
            model_prob: edge.p_yes,
            gbm_prob: edge.p_yes,
            momentum: 0.0,
            edge_cents: edge.cents,
            spot,
            strike,
            placed_ts: now.timestamp(),
            close_ts,
            client_order_id: format!("{}-{}-{}-{}", account, rule, ticker, now.timestamp_millis()),
            order_id: None,
            result: None,
            pnl: None,
            note: String::new(),
            exit: None,
        },
        ctx.supa.as_ref(),
        &format!("{} {}", account, note),
    );
    true
}

#[allow(clippy::too_many_arguments)]
async fn mirror_live(ctx: &Arc<Ctx>, sim: bool, ticker: &str, strike: f64, close_ts: i64, spot: f64, side: Side, price: f64, p_win: Option<f64>, rule: &'static str, note: &str, mult: f64, window_side: &mut Option<&'static str>, live_spent: &mut std::collections::HashMap<&'static str, f64>) {
    if !(IDEAS_LIVE && leg_on(ctx, sim)) || !(0.01..=0.99).contains(&price) || (sim && SIM_DROPPED_RULES.contains(&rule)) {
        return;
    }
    let tag = if sim { "[SIM]" } else { "[LIVE]" };
    if window_side.map_or(false, |w| w != side.as_str()) {
        println!("{} {} | {} {} @ {:.0}c is against the side already held this window, skipped", tag, ticker, rule, side.as_str().to_uppercase(), price * 100.0);
        return;
    }
    let p_side = p_win.unwrap_or(price);
    let p_yes = match side { Side::Yes => p_side, Side::No => 1.0 - p_side };
    let edge = models::Edge { side, price, cents: models::ev_cents(p_yes, side, price), p_yes };
    if p_side < IDEAS_LIVE_MIN_P || edge.cents <= 0.0 {
        println!("{} {} | {} {} @ {:.0}c skipped: win chance {:.0}%, {:+.1}c a contract after the fee", tag, ticker, rule, side.as_str().to_uppercase(), price * 100.0, p_side * 100.0, edge.cents);
        return;
    }
    let form = if rule != "pullback" {
        Form::Base
    } else {
        let b = ctx.book.lock().await;
        form_of(&if sim { sim_results(&b.trades, rule) } else { live_results(&b.trades, rule) })
    };
    let mult = if form == Form::Cold { mult } else { mult.max(confidence_mult(p_side)) };
    let (balance, allowed) = if sim {
        sim_state(ctx).await
    } else {
        let b = ctx.book.lock().await;
        (*ctx.balance.lock().unwrap(), b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit))
    };
    let base = live_stake(ctx.mode().max_order_dollars, true, ctx.stake_fraction, balance);
    let dollars = if form == Form::Hot { base.max(FORM_HOT_SHARE * balance) } else { base } * mult;
    if (dollars / price).floor() < 1.0 || !allowed {
        println!("{} {} | {} {} @ {:.0}c: no room for a trade (stake ${:.2}, ledger {})", tag, ticker, rule, side.as_str().to_uppercase(), price * 100.0, dollars, if allowed { "open" } else { "closed" });
        return;
    }
    let cost = (dollars / price).floor() * price;
    let spent = live_spent.get(rule).copied().unwrap_or(0.0);
    if !live_window_room(spent, cost, p_side, dollars, balance, if rule != "pullback" { 0.0 } else if ctx.mode().name == "RISK" { RISK_EXTRA_ENTRIES } else { PULLBACK_EXTRA_ENTRIES }) {
        println!("{} {} | {} {} @ {:.0}c skipped: ${:.2} more would pass the window's cap (${:.2} spent)", tag, ticker, rule, side.as_str().to_uppercase(), price * 100.0, cost, spent);
        return;
    }
    let note = format!("{} | win chance {:.0}% | stake x{:.0} | form {}", note, p_side * 100.0, mult, form.label());
    let entered = if sim {
        sim_record(ctx, ticker, strike, close_ts, spot, edge, dollars, rule, &format!("{} | sim balance ${:.2}", note, balance)).await
    } else {
        enter(ctx, ticker, strike, close_ts, spot, p_yes, p_yes, 0.0, edge, dollars, &format!("BTC 15 min ({})", rule), rule, &note).await
    };
    if entered {
        *live_spent.entry(rule).or_insert(0.0) += cost;
        if window_side.is_none() {
            *window_side = Some(side.as_str());
        }
    }
}

/// The live leg of comeback8 and Hermes's comeback (Dec 8, at the owner's direction after the 02:30 UTC window, where
/// comeback8 made +$340 on paper and nothing live). A comeback buys the trailing side at 10c to 29c, so `mirror_live`'s 60% win-chance tier can never
/// pass it; it is gated by its own 8c of edge instead. Since Dec 10 it may no longer buy against a side another rule
/// holds in the window (`against_window_side` in `enter` and `sim_record`), and it never buys against its own side (`same_side_as_held` before
/// the call), and keeps the funded check, the daily stop, the ledger and the comeback's stake (base, quarter-Kelly near
/// the strike, times its sign multiplier). It only sets the window's side when no rule has picked one yet.
#[allow(clippy::too_many_arguments)]
async fn comeback_rule_live(ctx: &Arc<Ctx>, sim: bool, rule: &'static str, ticker: &str, strike: f64, close_ts: i64, spot: f64, edge: models::Edge, p_side: f64, note: &str, mult: f64, window_side: &mut Option<&'static str>, comeback_spent: &mut f64) {
    if !leg_on(ctx, sim) || edge.cents <= 0.0 {
        return;
    }
    let (balance, allowed) = if sim {
        sim_state(ctx).await
    } else {
        let b = ctx.book.lock().await;
        (*ctx.balance.lock().unwrap(), b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit))
    };
    let kelly = if comeback_near(spot, strike) { ctx.comeback_kelly } else { 0.0 };
    if *comeback_spent > 0.0 {
        return;
    }
    if edge.price < COMEBACK_REAL_MIN_PRICE - 1e-9 || (spot / strike - 1.0).abs() > COMEBACK_REAL_MAX_DIST {
        return;
    }
    let dollars = (comeback_stake(live_stake(ctx.mode().max_order_dollars, true, ctx.stake_fraction, balance), kelly, p_side, edge.price, balance, true) * mult).min(COMEBACK_REAL_MAX_DOLLARS);
    let dollars = dollars.min(comeback_window_room(*comeback_spent, balance, if sim { ctx.sim_daily_loss_limit } else { ctx.daily_loss_limit }));
    if (dollars / edge.price).floor() < 1.0 || !allowed {
        println!("{} {} | {} {} @ {:.0}c: no room for a trade (stake ${:.2}, ledger {})", if sim { "[SIM]" } else { "[LIVE]" }, ticker, rule, edge.side.as_str().to_uppercase(), edge.price * 100.0, dollars, if allowed { "open" } else { "closed" });
        return;
    }
    let entered = if sim {
        sim_record(ctx, ticker, strike, close_ts, spot, edge, dollars, rule, &format!("{} | sim balance ${:.2}", note, balance)).await
    } else {
        enter(ctx, ticker, strike, close_ts, spot, edge.p_yes, edge.p_yes, 0.0, edge, dollars, &format!("BTC 15 min ({})", rule), rule, note).await
    };
    if entered {
        *comeback_spent += (dollars / edge.price).floor() * edge.price;
        if window_side.is_none() {
            *window_side = Some(edge.side.as_str());
        }
    }
}

/// Dec 11 (owner: "fix sim hermes ... more profit and less losses"): the paper account's Hermes buys only at 24c or less
/// with HERMES_SIM_MIN_SECS_LEFT or more left. Hermes's 147 research buys Dec 7-11: those won 17 of 55 (+$164) and were
/// ahead of the rest in both halves (+77% / -12% of the stake against -15% / -65%); the rest won 15 of 92 (-$253). 25c+
/// lost in both halves (-49%, -75%), and so did under 200 s left (-6%, -67%). The research record and the real-money leg
/// are unchanged.
/// Dec 12 (owner: "test the Hermes on paper and adjust and optimize it"): Hermes's own "chart gives it" estimate is not
/// calibrated. Over 173 settled Hermes buys it said 32% on average and 22% won; at 40%+ it said, 19% won. Market replay of the
/// trailing side at 10c to 29c with 3 to 6 minutes left (Nov 2 to Dec 11, three periods) found one cell ahead after the fee
/// in every period: 15c to 19c with BTC 0.3 to 0.6 engine sigmas from the strike (+2.6c, +5.0c, +7.2c a contract). Hermes's
/// own buys there won 8 of 20 (+96% of the stake); everywhere else 27 of 149 (-26% to -77%). The paper account's Hermes buys
/// only there now, and from Dec 12 03:04 UTC the real-money leg too (owner chose "Same rule for real money").
const HERMES_SIM_MIN_PRICE: f64 = 0.15;
const HERMES_SIM_MAX_PRICE: f64 = 0.19;
const HERMES_SIM_MIN_SECS_LEFT: f64 = 200.0;
const HERMES_SIM_MIN_Z: f64 = 0.3;
const HERMES_SIM_MAX_Z: f64 = 0.6;

fn hermes_sim_ok(price: f64, secs_left: f64, z: Option<f64>) -> bool {
    (HERMES_SIM_MIN_PRICE - 1e-9..=HERMES_SIM_MAX_PRICE + 1e-9).contains(&price)
        && secs_left >= HERMES_SIM_MIN_SECS_LEFT
        && z.map_or(false, |z| (HERMES_SIM_MIN_Z..HERMES_SIM_MAX_Z).contains(&z))
}

/// The dollars a comeback entry uses before the strong-turn multiplier: `base` (the mode's stake), or live, the larger
/// of that and `kelly_fraction` of the Kelly stake on the walk's edge over the balance (COMEBACK_KELLY_DEFAULT). With no
/// edge, or on paper, the base. The stake grows with the balance and with the walk's confidence, never below the base.
fn comeback_stake(base: f64, kelly_fraction: f64, p_win: f64, price: f64, balance: f64, live: bool) -> f64 {
    let kelly = (p_win - price) / (1.0 - price);
    if live && kelly_fraction > 0.0 && kelly > 0.0 && balance > 0.0 {
        base.max(kelly_fraction * kelly * balance)
    } else {
        base
    }
}

/// Strikes and close times of the KXBTC15M windows that closed in the last two hours, newest included.
async fn recent_strikes(client: &reqwest::Client, rest_base: &str) -> Result<Vec<(i64, f64)>, Box<dyn std::error::Error>> {
    let now = chrono::Utc::now().timestamp();
    let url = format!("{}/markets?series_ticker=KXBTC15M&min_close_ts={}&max_close_ts={}&limit=20", rest_base, now - 2 * TREND_SECS, now + 900);
    let resp: serde_json::Value = client.get(&url).send().await?.json().await?;
    let mut out = Vec::new();
    for m in resp["markets"].as_array().into_iter().flatten() {
        let close_ts = m["close_time"].as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp());
        if let (Some(close_ts), Some(strike)) = (close_ts, m["floor_strike"].as_f64()) {
            out.push((close_ts, strike));
        }
    }
    Ok(out)
}

/// What the sharp-rise slot would buy after a 60 s move in the YES mid, or None when the rise and price
/// fit no rule, or expected profit after fees is not positive.
fn sharp_entry(moved: f64, yes_bid: f64, yes_ask: f64) -> Option<models::Edge> {
    rule_entry(SHARP_RULES, moved, yes_bid, yes_ask)
}

/// Dec 20 (owner: "recognize reversals and flips early at the lowest price"): paper-only reversal rule. Buys the trailing
/// side the first time its ask is 10-40c, up 8c or more over the last 45-90 s, with a 2c spread, 60-600 s left, one a window.
/// Replay of every window Nov 2 to Dec 20 (status heartbeats, 182 trades after the near-strike skip): 54% won at 29c,
/// +22c a contract after fees, positive in each of four periods. Not in REAL_RULES.
/// Dec 21 20:35 UTC (owner card "Pause Reversal only"): the rule is off; Squeeze breakout keeps running. Replay Dec 10-21 found it break-even at best.
const REVERSAL_ON: bool = false;
const REVERSAL_MIN_PRICE: f64 = 0.10;
/// Dec 21 18:46 UTC (owner chose "Buy only under 20c"): 40c became 19c. Since Dec 20 under 20c won 3 of 9 for +$1,085; 20-39c won 3 of 28 for -$1,884.
const REVERSAL_MAX_PRICE: f64 = 0.19;
const REVERSAL_MIN_RISE: f64 = 0.08;
const REVERSAL_MAX_SPREAD: f64 = 0.02;
const REVERSAL_MIN_SECS_LEFT: f64 = 60.0;
const REVERSAL_MAX_SECS_LEFT: f64 = 600.0;
const REVERSAL_EDGE: f64 = 0.10;

fn reversal_entry(bid: f64, ask: f64, then_bid: f64, then_ask: f64) -> Option<models::Edge> {
    let in_band = |p: f64| p >= REVERSAL_MIN_PRICE - 1e-9 && p <= REVERSAL_MAX_PRICE + 1e-9;
    let (side, price) = if in_band(ask) && ask - then_ask >= REVERSAL_MIN_RISE - 1e-9 {
        (Side::Yes, ask)
    } else if in_band(1.0 - bid) && then_bid - bid >= REVERSAL_MIN_RISE - 1e-9 {
        (Side::No, 1.0 - bid)
    } else {
        return None;
    };
    if ask - bid > REVERSAL_MAX_SPREAD + 1e-9 {
        return None;
    }
    let p_win = (price + REVERSAL_EDGE).min(1.0);
    let p_yes = match side { Side::Yes => p_win, Side::No => 1.0 - p_win };
    let cents = models::ev_cents(p_yes, side, price);
    (cents > 0.0).then_some(models::Edge { side, price, cents, p_yes })
}


/// The favourite at this quote, if a side asks 95c to 98c: (side, the price a bid would rest at, its ask).
fn fav_quote(yes_bid: f64, yes_ask: f64, secs_left: f64) -> Option<(Side, f64, f64)> {
    let floor = if secs_left > FAV_EARLY_SECS_LEFT { FAV_EARLY_MIN_PRICE } else { FAV_MIN_PRICE };
    let in_band = |p: f64| p >= floor - 1e-9 && p <= FAV_MAX_PRICE + 1e-9;
    let (side, bid, ask) = if in_band(yes_ask) {
        (Side::Yes, yes_bid, yes_ask)
    } else if in_band(1.0 - yes_bid) {
        (Side::No, 1.0 - yes_ask, 1.0 - yes_bid)
    } else {
        return None;
    };
    let price = ((bid + 0.01).min(ask - 0.01).max(bid) * 100.0).round() / 100.0;
    (price >= 0.01).then_some((side, price, ask))
}

/// What the early favourite slot would bid for at this quote: the side asking 95c to 98c, at a resting price
/// 1c over its bid when the spread has room and at its bid otherwise. `p_win` is the measured win rate; None
/// when it does not beat that price plus a taker fee.
fn fav_entry(yes_bid: f64, yes_ask: f64, secs_left: f64, p_win: f64) -> Option<models::Edge> {
    let (side, price, _) = fav_quote(yes_bid, yes_ask, secs_left)?;
    let p_yes = match side {
        Side::Yes => p_win,
        Side::No => 1.0 - p_win,
    };
    let cents = models::ev_cents(p_yes, side, price);
    (cents > 0.0).then_some(models::Edge { side, price, cents, p_yes })
}

/// Whether BTC is far enough from the strike for the favourite to trade.
fn fav_gap_ok(spot: f64, strike: f64) -> bool {
    strike > 0.0 && (spot - strike).abs() / strike >= FAV_MIN_GAP
}

/// Whether a resting favourite bid should be pulled: the quote now has no favourite, the other side, or only a lower price.
fn fav_bid_is_stale(resting: models::Edge, now: Option<(Side, f64, f64)>) -> bool {
    now.map_or(true, |(side, price, _)| side.as_str() != resting.side.as_str() || price < resting.price - 1e-9)
}

/// The dollars the favourite bids with: a share of the Kelly stake on the measured edge, capped by `cap`.
/// No edge, no stake.
fn fav_stake(cap: f64, live: bool, p_win: f64, price: f64, balance: f64) -> f64 {
    let kelly = (p_win - price) / (1.0 - price);
    if !(kelly > 0.0) {
        0.0
    } else if live {
        cap.min(FAV_KELLY_FRACTION * kelly * balance)
    } else {
        cap
    }
}

/// Whether the window closing at `close_ts` opens outside the hours the early favourite skips.
fn fav_hour_ok(close_ts: i64, skip_hours: &[u32]) -> bool {
    use chrono::Timelike;
    chrono::DateTime::from_timestamp(close_ts - 900, 0).map_or(false, |d| !skip_hours.contains(&d.hour()))
}

/// What the hourly tuner (`research/tuner.py`) decided from the recent quotes and live trades: which
/// rules trade, which UTC hours the early favourite skips and the win rate it measured for the favourite.
#[derive(Debug, Clone, PartialEq)]
struct Adaptive {
    fav_enabled: bool,
    /// Lower confidence bound of the favourite's measured win rate; None until enough trades are measured.
    fav_p_win: Option<f64>,
    fav_skip_hours: Vec<u32>,
    sharp_enabled: bool,
    dip_enabled: bool,
    chart_enabled: bool,
    comeback_enabled: bool,
}

impl Default for Adaptive {
    fn default() -> Self {
        Self { fav_enabled: true, fav_p_win: None, fav_skip_hours: FAV_SKIP_UTC_HOURS.collect(), sharp_enabled: true, dip_enabled: true, chart_enabled: true, comeback_enabled: true }
    }
}

/// The tuner's file, or the built-in rules when it is missing, unreadable or older than `ADAPTIVE_MAX_AGE_SECS`.
fn adaptive_from_json(txt: &str, now: i64) -> Adaptive {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(txt) else { return Adaptive::default() };
    let fresh = v["generated_ts"].as_i64().map_or(false, |t| now - t <= ADAPTIVE_MAX_AGE_SECS && t <= now + 60);
    let hours = v["fav_skip_hours"].as_array().map(|a| a.iter().filter_map(|h| h.as_u64()).filter(|h| *h < 24).map(|h| h as u32).collect::<Vec<_>>());
    let fav_p_win = v["fav_p_win_lower"].as_f64().filter(|p| *p > 0.0 && *p < 1.0 && v["fav_n"].as_u64().map_or(false, |n| n >= FAV_MIN_SAMPLE));
    match (fresh, v["fav_enabled"].as_bool(), hours, v["sharp_enabled"].as_bool()) {
        (true, Some(fav_enabled), Some(_), Some(sharp_enabled)) => Adaptive { fav_enabled, fav_p_win, fav_skip_hours: FAV_SKIP_UTC_HOURS.collect(), sharp_enabled, dip_enabled: v["dip_enabled"].as_bool().unwrap_or(true), chart_enabled: v["chart_enabled"].as_bool().unwrap_or(true), comeback_enabled: v["comeback_enabled"].as_bool().unwrap_or(true) },
        _ => Adaptive::default(),
    }
}

fn load_adaptive(now: i64) -> Adaptive {
    std::fs::read_to_string("adaptive.json").map_or_else(|_| Adaptive::default(), |t| adaptive_from_json(&t, now))
}

/// The side offered inside the dip band, if any: (side, its ask).
fn dip_side(yes_bid: f64, yes_ask: f64) -> Option<(Side, f64)> {
    let in_band = |p: f64| p >= DIP_MIN_PRICE - 1e-9 && p <= DIP_MAX_PRICE + 1e-9;
    if in_band(yes_ask) {
        Some((Side::Yes, yes_ask))
    } else if in_band(1.0 - yes_bid) {
        Some((Side::No, 1.0 - yes_bid))
    } else {
        None
    }
}

/// The quote the dip rule compares with: the newest (time, YES bid, YES ask) sample 45 to 90 seconds old.
fn dip_reference(samples: &VecDeque<(i64, f64, f64)>, now: i64) -> Option<(f64, f64)> {
    samples.iter().rev().find(|(t, _, _)| now - *t >= DIP_LOOKBACK_MIN_SECS && now - *t <= DIP_LOOKBACK_MAX_SECS).map(|&(_, bid, ask)| (bid, ask))
}

/// What the dip rule buys: the side in the band, when it cost at least 1c more at the reference quote.
fn dip_entry(yes_bid: f64, yes_ask: f64, then_bid: f64, then_ask: f64) -> Option<models::Edge> {
    let (side, price) = dip_side(yes_bid, yes_ask)?;
    let then = match side {
        Side::Yes => then_ask,
        Side::No => 1.0 - then_bid,
    };
    if then - price < 0.01 - 1e-9 {
        return None;
    }
    let p_yes = match side {
        Side::Yes => DIP_P_WIN,
        Side::No => 1.0 - DIP_P_WIN,
    };
    let cents = models::ev_cents(p_yes, side, price);
    (cents > 0.0).then_some(models::Edge { side, price, cents, p_yes })
}

/// Dec 8: the dip rule's one real loss bought NO at 75c with BTC 0.28 engine sigmas past the strike. On the market
/// replay, leaders at 65c to 80c under 0.6 sigmas lost on both halves; the dip buys only on a IDEAS_LIVE_MIN_P read of
/// the walk on the engine's 15-minute sigma, and not at all without one.
fn dip_far_enough(side: Side, spot: f64, strike: f64, secs_left: f64, sigma_15m: Option<f64>) -> bool {
    cautious_sigma(None, sigma_15m).and_then(|s| walk_p_yes(spot, strike, secs_left, s)).map_or(false, |p| match side { Side::Yes => p, Side::No => 1.0 - p } >= IDEAS_LIVE_MIN_P)
}

/// How many engine sigmas BTC sits past the strike, either way: |ln(spot/strike)| over the walk on `sigma_15m`.
fn engine_z(spot: f64, strike: f64, secs_left: f64, sigma_15m: Option<f64>) -> Option<f64> {
    let s = cautious_sigma(None, sigma_15m)?;
    (spot > 0.0 && strike > 0.0 && secs_left > 0.0).then(|| (spot / strike).ln().abs() / (s * secs_left.sqrt()))
}

/// Dec 11 (owner: "optimize all of our rules based on the gathered data so we are more accurate with predicting up or
/// down"): pullback trades, real and paper, need BTC PULLBACK_MIN_ENGINE_Z engine sigmas past the strike. Market replay of
/// the leader at 10, 7, 5, 3 and 1.5 min left, Nov 2 to Dec 11: at 80-87c the leader under 1 sigma lost after the fee in
/// all three periods (-1 to -8c a contract), from 1 to 1.5 sigmas it made +3c, +9c, +14c; at 60-79c under 0.6 sigmas it
/// lost in every period too. Pullback's own 164 later buys agree: under 0.6 sigmas -26% of the stake, 0.6-1 -4%, 1+ +16%
/// (96% won). Its research record keeps every entry.
const PULLBACK_MIN_ENGINE_Z: f64 = 1.0;

/// Dec 13 (owner: "the late real money bet that lost, analyze that and keep it paper until it wins at least 75%"): late
/// trades the paper account only. Its Dec 12 22:56 UTC real buy read 99% on its walk sigma (2.5+ sigmas, stake x3) while
/// Kalshi asked 73c; BTC fell $61 in the last 3 minutes and it lost $15.07. Its 15 real wins were all at 85c or more.
/// Back to real money once its paper-account trades from the Dec 13 restart number 20+ with 75%+ won (owner's bar).
const LATE_LIVE: bool = false;

/// Dec 13 03:06 UTC, the owner: "raise my bets to $20". Every real-money bot order is LIVE_STAKE_DOLLARS, whatever the rule
/// or stake tier asked (no x2/x3, no balance share), and never more than the balance. Paper stays at SIM_STAKE_DOLLARS.
/// Dec 13, the owner: "put the bets back on $5". 20 became 5; where a comment above says $20 it is this constant.
/// Dec 14 22:39 UTC, the owner: "up the stakes on the btc 15 min window to $20 bets". 5 became 20.
/// Dec 14 23:53 UTC, the owner: "Set the btc bets to $5 real money". 20 became 5.
/// Dec 15 05:08 UTC, the owner: "Make each bet $10 on the 15 minute Bitcoin window"; 05:42 UTC: "set bet to $20 for btc 15 min"; 06:56 UTC: "bet $40 with real money live"; 07:00 UTC: "can we do $30 bets?"; 07:03 UTC: "bet $50 each time real money"; 07:29 UTC: "change our bets to $100"; 07:47 UTC: "make the next bet $50"; 07:57 UTC: "change live bets to $20"; 08:51 UTC: "let's bet max every time for real money": every real order is the whole
/// balance, less LIVE_FEE_ROOM for the fee. 10:42 UTC: "change our bet from 100 to 50": flat $50 again; fee room 6% so a
/// bet sized to a small balance still covers Kalshi's fee down to ~20c. 11:16 UTC: "Bet max": whole balance less fee room.
/// 06:52 UTC, the owner: "lets make each bet $20": flat $20 (capped at 94% of the balance) again.
/// Dec 16 23:27 UTC, the owner: "Change bets to $10": flat $10 (same cap). Real combos keep their own stake.
/// Dec 17 01:56 UTC, the owner: "set bets to $5 and restart bot". 10 became 5.
/// Dec 17 15:02 UTC, the owner: "Increase my bets on Kalshi combos and crypto to $20". 5 became 20 (deployed on the server by another thread; synced to main here).
/// Dec 18 17:41 UTC, the owner: "set combo bets to 5 dollars and set btc bets to 10". BTC 20 became 10 (combos are the combo thread's).
/// Dec 19 18:53 UTC, the owner: "set our bets to $20". BTC 10 became 20 (combos and paper unchanged until the owner says).
/// Dec 19 21:05 UTC, the owner: "bet 30% of our max, each time for btc 15 min markets". The max is the whole usable balance
/// (94%), so every real BTC bet is REAL_MAX_SHARE of that, sized fresh on each bet.
/// Dec 24 01:14 UTC, owner: "make a 30% bet of our max amount in exchange 2 each time live": each real bet is REAL_MAX_SHARE of the max, not a flat $10.
/// Dec 24 18:56 UTC, owner: "bet 100 each time": every real bet is $100, or 94% of the balance when that is less.
/// Dec 25 00:23 UTC, owner: "Change live bets to 102": 100 became 102, same 94% cap.
/// Dec 25 13:45 UTC, owner: "Change bets to 30% of whatever is in exchange 2": no flat dollar size; each real bet is
/// REAL_MAX_SHARE of the cash on exchange 2, a straight 30% (the 70% left covers the fee, so no fee room comes off first).
const LIVE_STAKE_DOLLARS: f64 = f64::INFINITY;
const LIVE_FEE_ROOM: f64 = 0.94;

/// Cents the owner set from the HUD for the second host's bets (0 = none). It wins over REAL_FLAT_DOLLARS.
static HUD_FLAT_CENTS: AtomicI64 = AtomicI64::new(0);

/// REAL_FLAT_DOLLARS, set in one server's environment, makes each real bet that many dollars, or LIVE_FEE_ROOM of the
/// balance when that is less (Dec 25 20:09 UTC, the owner: "on the second bot, set bets at 100 every time"). Unset, the
/// 30% share above applies, so a deploy from main never changes the other server.
fn live_flat_stake(balance: f64) -> f64 {
    let hud = HUD_FLAT_CENTS.load(Ordering::Relaxed);
    let flat = if hud > 0 { Some(hud as f64 / 100.0) } else { env::var("REAL_FLAT_DOLLARS").ok().and_then(|v| v.parse::<f64>().ok()).filter(|d| *d > 0.0) };
    let share = REAL_MAX_SHARE.min(LIVE_FEE_ROOM);
    flat_or_share(flat, balance, share).min(LIVE_STAKE_DOLLARS)
}

fn flat_or_share(flat: Option<f64>, balance: f64, share: f64) -> f64 {
    let b = balance.max(0.0);
    match flat {
        Some(d) => d.min(b * LIVE_FEE_ROOM),
        None => b * share,
    }
}

/// Dec 15 audit: whole-balance bets have negative expected log growth even at the learning model's best record
/// (87% at ~73c: -0.12 a bet), so one loss takes ~94% of the account. Dec 15 11:36 UTC, the owner: "Keep the bets at 50%
/// of the max": each real bet is REAL_MAX_SHARE of the max bet (live_flat_stake), about 47% of the balance; growth stays
/// positive while the rule wins about 80% or more at ~73c. REAL_SIZING=kelly instead sizes at quarter Kelly on the smaller
/// of the model's chance and the Wilson lower bound of the rule's record, at most 10% of the balance (guard.rs);
/// REAL_SIZING=max restores whole-balance bets.
const REAL_PRIOR_RECORD: &[(&str, (usize, usize))] = &[("learn", (48, 55)), ("fitted", (91, 105)), ("chart", (56, 73))];
const BASIS_ALLOW_DOLLARS: f64 = 10.0;
/// Minimum cushion past the strike in one-minute-volatility sigmas of the time left, after BASIS_ALLOW_DOLLARS.
/// Dec 11-15 record (real + paper, 50c+): fitted 0.5-0.75 won 9 of 12 (+11%), 0.75+ won 66 of 69 (+28%); learn showed
/// no gain from a higher cushion (under 0.5 won 48 of 60, +31%), so it only has to be on its side of the strike.
fn min_cushion_z(tag: &str) -> f64 {
    match tag {
        "fitted" => 0.75,
        _ => 0.0,
    }
}

/// Dec 16 02:12 UTC, the owner: "Bet 20% of the maximum each time". 0.5 became 0.2.
/// 06:48 UTC, the owner: "restart the bot and do max bets". 0.2 became 1.0: the whole max stake (94% of the balance).
/// Dec 19 21:05 UTC, the owner: "bet 30% of our max". 1.0 became 0.3, applied inside live_flat_stake so every rule uses it.
/// Dec 25 13:45 UTC, owner: "30% of whatever is in exchange 2". 1.0 became 0.3, a share of the whole exchange 2 balance.
const REAL_MAX_SHARE: f64 = 0.3;

/// Dec 24 17:24 UTC, owner: "I don't want the first real loss to drop bets to 10%, keep it at 30%". Real bets are flat
/// REAL_MAX_SHARE of the balance, before and after losses; this replaces the Dec 24 02:03 UTC switch to quarter Kelly after
/// the first real loss. REAL_SIZING=kelly in the environment still turns Kelly on.
fn real_stake(trades: &[paper::Trade], tag: &str, balance: f64, p_side: f64, price: f64) -> f64 {
    match env::var("REAL_SIZING").as_deref() {
        Ok("kelly") => {}
        _ => return live_flat_stake(balance),
    }
    let rec = live_results(trades, tag);
    let prior = REAL_PRIOR_RECORD.iter().find(|(r, _)| *r == tag).map_or((0, 0), |(_, p)| *p);
    let p = guard::sizing_p(p_side, (rec.iter().filter(|w| **w).count(), rec.len()), prior);
    let mult = env::var("KELLY_MULT").ok().and_then(|v| v.parse::<f64>().ok()).map_or(guard::DEFAULT_SIZING.kelly_mult, |m| m.clamp(0.1, 0.25));
    guard::stake(balance, p, price, &guard::Sizing { kelly_mult: mult, ..guard::DEFAULT_SIZING })
}

/// Unix ms of the newest Coinbase price, for the feed check.
static SPOT_AT_MS: AtomicI64 = AtomicI64::new(0);
/// Receipt times (unix ms) of the newest Kalshi WebSocket message and the newest good BRTI history poll, for the
/// stale-feed breaker.
static KALSHI_WS_RX_MS: AtomicI64 = AtomicI64::new(0);
static BRTI_RX_MS: AtomicI64 = AtomicI64::new(0);

/// Cross-venue order flow pointing against `side`: the reason a buy should wait, or None. Missing fields never block.
fn microstructure_hostile(f: &serde_json::Value, side: Side) -> Option<String> {
    let sign = if side == Side::Yes { 1.0 } else { -1.0 };
    if let Some(ofi) = f["cb_ofi10"].as_f64() {
        if sign * ofi < -3.0 {
            return Some(format!("Coinbase order flow {:+.1} over 10s is against this side", ofi));
        }
    }
    if let (Some(net), Some(vol)) = (f["hl_net60"].as_f64(), f["hl_vol60"].as_f64()) {
        if vol >= 5.0 && sign * (net / vol) < -0.35 {
            return Some(format!("Hyperliquid taker flow {:+.0}% over 60s is against this side", net / vol * 100.0));
        }
    }
    // Dec 24: the lead counts against its own 15-minute average (ext::lead_base). The raw lead sat near +10 bps, so a plain
    // 4 bps limit refused every real NO bet (99.9% of Dec 23) and none of the YES ones.
    if let (Some(hl), Some(cb), Some(base)) = (f["hl_px"].as_f64().filter(|p| *p > 0.0), f["cbm_px"].as_f64().filter(|p| *p > 0.0), f["hl_lead_base"].as_f64()) {
        let lead = (hl - cb) / cb * 10_000.0 - base;
        if sign * lead < -4.0 {
            return Some(format!("Hyperliquid moved {:+.1} bps from its usual gap to Coinbase ({:+.1} bps), against this side", lead, base));
        }
    }
    None
}

/// The squeeze rule has no fitted model: it assumes its side wins this much more often than the ask says.
const SQUEEZE_ASSUMED_EDGE: f64 = 0.08;

/// Paper-only volatility squeeze breakout: 2.5 to 10 minutes left, BTC within 0.35 engine sigmas of the strike, recent
/// volatility at most 75% of the hour's, then Hyperliquid, Coinbase order flow and the Coinbase book all break one way.
fn squeeze_breakout_signal(yes_bid: f64, yes_ask: f64, secs_left: f64, z: Option<f64>, vol_ratio: Option<f64>, f: &serde_json::Value) -> Option<models::Edge> {
    if !(150.0..=600.0).contains(&secs_left) || !z.map_or(false, |z| z <= 0.35) || !vol_ratio.map_or(false, |r| r <= 0.75) {
        return None;
    }
    let (hl, cb) = (f["hl_px"].as_f64().filter(|p| *p > 0.0)?, f["cbm_px"].as_f64().filter(|p| *p > 0.0)?);
    let lead = (hl - cb) / cb * 10_000.0;
    let (ofi, imb) = (f["cb_ofi10"].as_f64()?, f["cb_imb10"].as_f64()?);
    let (side, ask) = if lead >= 4.0 && ofi >= 3.5 && imb >= 0.25 {
        (Side::Yes, yes_ask)
    } else if lead <= -4.0 && ofi <= -3.5 && imb <= -0.25 {
        (Side::No, 1.0 - yes_bid)
    } else {
        return None;
    };
    if !(0.35 - 1e-9..=0.58 + 1e-9).contains(&ask) {
        return None;
    }
    let p_side = ask + SQUEEZE_ASSUMED_EDGE;
    let p_yes = if side == Side::Yes { p_side } else { 1.0 - p_side };
    let cents = models::ev_cents(p_yes, side, ask);
    (cents > 0.0).then_some(models::Edge { side, price: ask, cents, p_yes })
}

/// Every check a real order must pass before it is sent, or the reason it may not go.
/// Stale-feed breaker: every 250 ms reads how old the Coinbase/BRTI proxy, the Kalshi WebSocket and the BRTI history
/// poll are, trips on any lag over BREAKER_MAX_STALE_MS (default 1500) or fewer than 2 healthy spot exchanges, and
/// clears after 3 clean seconds. A trip is always logged and shown in the status features; it blocks real entries only
/// when BREAKER_ENFORCE=true. The Kalshi book is only judged while a window is open.
fn spawn_breaker_monitor(ctx: Arc<Ctx>) {
    tokio::spawn(async move {
        let cfg = breaker::config_from_env();
        let mut tick = tokio::time::interval(Duration::from_millis(250));
        loop {
            tick.tick().await;
            let now_ms = chrono::Utc::now().timestamp_millis();
            let age = |at: i64| (at > 0).then(|| now_ms - at);
            let proxy = kalshi_btc_bot::spotfeeds::board().proxy(now_ms, &fairvalue::ProxyLimits { max_age_ms: cfg.max_stale_ms, ..fairvalue::DEFAULT_PROXY_LIMITS });
            let proxy_age = kalshi_btc_bot::spotfeeds::board().snapshots(now_ms).iter().filter(|e| proxy.as_ref().map_or(false, |p| p.used.contains(&e.name))).map(|e| e.age_ms).min();
            let window_open = ctx.quote.lock().unwrap().as_ref().map_or(false, |q| q.close_ts > now_ms / 1000);
            let readings = breaker::Readings {
                proxy_age_ms: proxy_age,
                kalshi_book_age_ms: if window_open { age(KALSHI_WS_RX_MS.load(Ordering::Relaxed)) } else { Some(0) },
                brti_age_ms: age(BRTI_RX_MS.load(Ordering::Relaxed)),
                healthy_exchanges: proxy.as_ref().map_or(0, |p| p.used.len()),
            };
            let change = breaker::global().lock().unwrap().check(now_ms, &readings, &cfg);
            match change {
                breaker::Change::Tripped(why) => {
                    println!("[BREAKER] tripped: {} ({})", why, if breaker::enforcing() { "real entries paused" } else { "shadow: BREAKER_ENFORCE is off, nothing paused" });
                    if let Some(s) = &ctx.supa {
                        s.event(json!({ "kind": "status", "source": "bot", "mode": ctx.mode_label(), "live": ctx.is_live(), "message": format!("breaker tripped: {}", why) }));
                    }
                }
                breaker::Change::Cleared => println!("[BREAKER] cleared after {} ms of healthy feeds", cfg.recovery_ms),
                breaker::Change::None => {}
            }
        }
    });
}

fn real_entry_problem(ctx: &Ctx, ticker: &str, tag: &str, strike: f64, close_ts: i64, spot: f64, side: Side, _trades: &[paper::Trade]) -> Option<String> {
    let now = chrono::Utc::now().timestamp();
    if breaker::enforcing() {
        if let Some(why) = breaker::tripped_reason() {
            return Some(format!("stale-feed breaker: {}", why));
        }
    }
    let bcfg = breaker::config_from_env();
    if bcfg.max_window_loss_usd > 0.0 || bcfg.max_daily_loss_usd > 0.0 {
        let day_start = now - now.rem_euclid(86_400);
        let at_risk: f64 = _trades.iter().filter(|t| t.live() && t.ticker == ticker).map(|t| t.cost + t.fee).sum();
        let daily: f64 = _trades.iter().filter(|t| t.live() && t.placed_ts >= day_start).filter_map(|t| t.pnl).sum();
        if let Some(why) = breaker::loss_cap_problem(at_risk, 0.0, daily, &bcfg) {
            return Some(why);
        }
    }
    if let Some((_, title)) = ext::high_news_between(close_ts - 900 - NEWS_SKIP_BEFORE_SECS, close_ts) {
        return Some(format!("high-impact US news in window: {}", title));
    }
    // Dec 16 00:36 UTC, the owner: "remove this rule": no pause after a real loss; the other checks below stay.
    let (book_age_ms, spread) = match ctx.quote.lock().unwrap().as_ref().filter(|q| q.ticker == ticker) {
        Some(q) => (Some(q.at.elapsed().as_millis() as i64), q.yes_bid.zip(q.yes_ask).map(|(b, a)| a - b)),
        None => (None, None),
    };
    let (brti_lag, basis, rolling, raw, as_of) = {
        let b = ctx.brti.lock().unwrap();
        ((b.as_of > 0).then(|| now - b.as_of), b.basis(), b.rolling.last().copied(), b.raw.clone(), b.as_of)
    };
    let spot_at = SPOT_AT_MS.load(Ordering::Relaxed);
    let health = guard::FeedHealth {
        spot_age_ms: (spot_at > 0).then(|| chrono::Utc::now().timestamp_millis() - spot_at),
        book_age_ms,
        brti_lag_secs: brti_lag,
        spread,
        basis: basis.map(|b| -b),
    };
    if let Some(p) = guard::feed_problem(&health, &guard::DEFAULT_FEED_LIMITS) {
        return Some(format!("feed check: {}", p));
    }
    let sigma = {
        let v = ctx.vol.lock().unwrap();
        match (v.sigma_per_sec_over(now, 15, 10), v.sigma_per_sec(now)) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        }
    };
    let Some(sigma) = sigma else { return Some("no one-minute volatility yet".into()) };
    let rem = (close_ts - now) as f64;
    let yes = side == Side::Yes;
    let follows = real_follows_paper() && REAL_RULES.contains(&tag);
    match guard::cushion_z(spot, strike, yes, rem, sigma, BASIS_ALLOW_DOLLARS) {
        _ if follows => {}
        Some(z) if z >= min_cushion_z(tag) => {}
        z => return Some(format!("cushion {} sigmas, needs {:.2}", z.map_or("n/a".into(), |z| format!("{:.2}", z)), min_cushion_z(tag))),
    }
    if tag != "settle" && !follows {
        let f = market_features(&ctx.vol.lock().unwrap(), None, now);
        if let Some(why) = microstructure_hostile(&f, side) {
            return Some(format!("microstructure: {}", why));
        }
    }
    guard::final_minute_problem(rem, spot, strike, yes, rolling, &raw, as_of, close_ts, sigma * spot * 60f64.sqrt())
}

fn pullback_far_enough(secs_left: f64, z: Option<f64>) -> bool {
    secs_left <= PULLBACK_MAX_SECS_LEFT && z.map_or(false, |z| z >= PULLBACK_MIN_ENGINE_Z)
}

/// Dec 16 22:40 UTC (owner: "Analyze sim pull back and improve it"): the paper account and real money buy a pullback
/// at PULLBACK_MAX_PRICE or less. In the last 10 minutes pullback's research and real buys (Dec 7-16) won about the
/// same share at every price: 83% at 50-79c (122 buys), 83% at 80-84c (35), 77% at 85-90c (48), so only the cheap ones
/// pay: +10% of the stake under 85c, -14% at 85c or more, in both halves (to Dec 11 +9% / -4%, Dec 12-16 +22% / -23%).
/// The paper account's own 19 buys: 9 of 10 under 85c (+$1,400), 4 of 9 at 85c or more (-$3,893, four of them in the
/// one lost window of Dec 16 20:45 UTC). Thin where it counts: on the buys that already pass the 1-sigma filter the
/// split flips between halves (85c+ won 12 of 12, then 13 of 19). The research record keeps every entry up to
/// LEADER_MAX_PRICE, so the 85-90c buys can be checked again.
const PULLBACK_MAX_PRICE: f64 = 0.84;

fn pullback_cheap_enough(price: f64) -> bool {
    price <= PULLBACK_MAX_PRICE + 1e-9
}

/// Dec 8, the owner: "recognize pattern signals that lead to losses and skip that trade". The first comeback rule's
/// trailing-side buys with BTC 0.6 engine sigmas or more past the strike won 1 of 17 on paper (-$72) and lost its
/// real one (-$22.89); on the market replay (Nov 2 to Dec 8) the trailing side at 10c to 29c there lost on both halves
/// (-$607 / -$517 at $5 a window). It stays on paper there. comeback8 and Hermes's rule are not gated: their paper
/// record past 0.6 sigmas is a handful of windows, mostly winners.
const COMEBACK_MAX_ENGINE_Z: f64 = 0.6;

/// The sure idea (Dec 8, the owner: "take more trades that are guaranteed wins"): the leader asking 93c to 95c with BTC
/// SURE_MIN_Z engine sigmas or more past the strike and 2 to 14.5 minutes left, one buy a window. Market replay, first
/// such quote a window, $5 at the ask with the fee: 94.5% of 420 won (+$5.00) before Nov 28, 96.1% of 255 (+$23.04)
/// after, and 3 of 3 on Dec 8. Over 95c the fee takes the edge; under 1.2 sigmas the 92c to 98c leaders lost on the
/// first half. Its win chance for the live bar is the replay's, SURE_P_WIN, not the walk, which reads 88% to 93% here.
const SURE_MIN_PRICE: f64 = 0.93;
const SURE_MAX_PRICE: f64 = 0.95;
/// Dec 9 (owner: "fix sure so it wins 95%"): at 1.2 sigmas it won 13 of 15 on the paper account and 22 of 25 on paper,
/// both losing, and the heartbeat replay gave 93.8% / 94.5% on the two halves. At 2.0 sigmas the replay won 96.1% of
/// 76 (+1.4%) to Nov 27 and 42 of 42 (+5.4%) after; 1.5 and 1.8 stayed under 95% on one half.
const SURE_MIN_Z: f64 = 2.0;
const SURE_MIN_SECS_LEFT: f64 = 120.0;
const SURE_MAX_SECS_LEFT: f64 = 870.0;
const SURE_P_WIN: f64 = 0.955;
/// The sure idea's top tier (Dec 10, owner chose "Yes, add it live"): the leader asking 96c to 97c with BTC 2.0+ sigmas
/// past the strike on the larger of the one-hour and 15-minute volatility. Heartbeat replay Nov 2-Dec 9, first such
/// quote a window, at the ask with the fee: 99 of 99 won (+3.3%) to Nov 27, 67 of 67 (+3.1%) after. One loss at 97c
/// costs about 30 wins, so its win chance for the live bar is set at 0.99 (break-even is about 97.2%).
const SURE_TOP_MIN_PRICE: f64 = 0.96;
const SURE_TOP_MAX_PRICE: f64 = 0.97;
const SURE_TOP_P_WIN: f64 = 0.99;

/// The sure idea's side and ask at this quote, if any.
fn sure_entry(yes_bid: f64, yes_ask: f64, spot: f64, strike: f64, secs_left: f64, sigma_15m: Option<f64>, sigma_hour: Option<f64>) -> Option<(Side, f64, f64)> {
    if !(SURE_MIN_SECS_LEFT..=SURE_MAX_SECS_LEFT).contains(&secs_left) || !(spot > 0.0 && strike > 0.0) {
        return None;
    }
    let (side, price) = if spot > strike { (Side::Yes, yes_ask) } else { (Side::No, 1.0 - yes_bid) };
    if price >= SURE_MIN_PRICE - 1e-9 && price <= SURE_MAX_PRICE + 1e-9 && engine_z(spot, strike, secs_left, sigma_15m)? >= SURE_MIN_Z {
        return Some((side, price, SURE_P_WIN));
    }
    let s = cautious_sigma(sigma_hour, sigma_15m)?;
    let z = (spot / strike).ln().abs() / (s * secs_left.sqrt());
    (sigma_hour.is_some() && price >= SURE_TOP_MIN_PRICE - 1e-9 && price <= SURE_TOP_MAX_PRICE + 1e-9 && z >= SURE_MIN_Z).then_some((side, price, SURE_TOP_P_WIN))
}

fn dip_limit(price: f64) -> f64 {
    ((price + DIP_CUSHION) * 100.0).round() / 100.0
}

/// What the chart rule buys at this quote: the side asking 50c to 89c that the walk rates 10c or more above
/// its ask. `sigma` is BTC's volatility per square-root second.
fn chart_entry(yes_bid: f64, yes_ask: f64, spot: f64, strike: f64, secs_left: f64, sigma: f64) -> Option<models::Edge> {
    if !(spot > 0.0 && strike > 0.0 && sigma > 0.0 && secs_left > 0.0) {
        return None;
    }
    let p_up = models::norm_cdf((spot / strike).ln() / (sigma * secs_left.sqrt()));
    let in_band = |p: f64| p >= CHART_MIN_PRICE - 1e-9 && p <= CHART_MAX_PRICE + 1e-9;
    let no_ask = 1.0 - yes_bid;
    let (side, price) = if in_band(yes_ask) && p_up - yes_ask >= CHART_MIN_EDGE - 1e-9 {
        (Side::Yes, yes_ask)
    } else if in_band(no_ask) && (1.0 - p_up) - no_ask >= CHART_MIN_EDGE - 1e-9 {
        (Side::No, no_ask)
    } else {
        return None;
    };
    Some(models::Edge { side, price, cents: models::ev_cents(p_up, side, price), p_yes: p_up })
}

/// The gap model's chance BTC closes at or above the strike: `sig_hour` and `sig_15m` are volatility per square-root
/// second, `back` is BTC 1, 3, 5 and 15 minutes ago.
fn gap_p_up(spot: f64, strike: f64, secs_left: f64, sig_hour: f64, sig_15m: f64, back: [f64; 4]) -> Option<f64> {
    if !(spot > 0.0 && strike > 0.0 && secs_left > 0.0 && sig_hour > 0.0 && sig_15m > 0.0 && back.iter().all(|p| *p > 0.0)) {
        return None;
    }
    let x = (spot / strike).ln();
    let mv = |then: f64, secs: f64| (spot / then).ln() / (sig_hour * secs.sqrt());
    let f = [
        x / (sig_hour * secs_left.sqrt()),
        x / (sig_15m * secs_left.sqrt()),
        mv(back[0], 60.0),
        mv(back[1], 180.0),
        mv(back[2], 300.0),
        mv(back[3], 900.0),
        sig_15m / sig_hour,
    ];
    let logit: f64 = f.iter().zip(GAP_COEF.iter()).map(|(a, b)| a * b).sum();
    Some(1.0 / (1.0 + (-logit).exp()))
}

/// What the learning model buys: the side asking `LEARN_MIN_PRICE` to `LEARN_MAX_PRICE` that it rates
/// `LEARN_MIN_EDGE` or more above the ask plus the taker fee.
fn learn_entry(p_up: f64, yes_bid: f64, yes_ask: f64) -> Option<models::Edge> {
    let in_band = |p: f64| p >= LEARN_MIN_PRICE - 1e-9 && p <= LEARN_MAX_PRICE + 1e-9;
    let fee = |p: f64| 0.07 * p * (1.0 - p);
    let no_ask = 1.0 - yes_bid;
    let yes = p_up - yes_ask - fee(yes_ask);
    let no = (1.0 - p_up) - no_ask - fee(no_ask);
    let (side, price) = if in_band(yes_ask) && yes >= LEARN_MIN_EDGE - 1e-9 && yes >= no {
        (Side::Yes, yes_ask)
    } else if in_band(no_ask) && no >= LEARN_MIN_EDGE - 1e-9 {
        (Side::No, no_ask)
    } else {
        return None;
    };
    Some(models::Edge { side, price, cents: models::ev_cents(p_up, side, price), p_yes: p_up })
}

/// What the final rule buys: the side the settlement estimate `mean` is on, at its ask, when the edge holds.
fn final_entry(mean: f64, p_yes: f64, strike: f64, yes_bid: f64, yes_ask: f64) -> Option<models::Edge> {
    if (mean - strike).abs() < FINAL_MIN_DOLLARS {
        return None;
    }
    let (side, price, p_side) = if mean >= strike { (Side::Yes, yes_ask, p_yes) } else { (Side::No, 1.0 - yes_bid, 1.0 - p_yes) };
    if !(0.05..=FINAL_MAX_PRICE + 1e-9).contains(&price) || p_side - price - 0.07 * price * (1.0 - price) < FINAL_MIN_EDGE - 1e-9 {
        return None;
    }
    Some(models::Edge { side, price, cents: models::ev_cents(p_yes, side, price), p_yes })
}

/// The learning model's edge on a buy: its chance for the side less the price and the taker fee.
fn learn_net_edge(p_up: f64, e: &models::Edge) -> f64 {
    let p_side = match e.side { Side::Yes => p_up, Side::No => 1.0 - p_up };
    p_side - e.price - 0.07 * e.price * (1.0 - e.price)
}

/// What the gap rule buys: the side asking `GAP_MIN_PRICE` to `GAP_MAX_PRICE` that the model rates `GAP_MIN_EDGE` or
/// more above its ask plus the taker fee.
fn gap_entry(p_up: f64, yes_bid: f64, yes_ask: f64) -> Option<models::Edge> {
    let mid = (yes_bid + yes_ask) / 2.0;
    let p_up = mid + GAP_MARKET_WEIGHT * (p_up - mid);
    let in_band = |p: f64| p >= GAP_MIN_PRICE - 1e-9 && p <= GAP_MAX_PRICE + 1e-9;
    let fee = |p: f64| 0.07 * p * (1.0 - p);
    let no_ask = 1.0 - yes_bid;
    let (side, price) = if in_band(yes_ask) && p_up - yes_ask - fee(yes_ask) >= GAP_MIN_EDGE - 1e-9 {
        (Side::Yes, yes_ask)
    } else if in_band(no_ask) && (1.0 - p_up) - no_ask - fee(no_ask) >= GAP_MIN_EDGE - 1e-9 {
        (Side::No, no_ask)
    } else {
        return None;
    };
    Some(models::Edge { side, price, cents: models::ev_cents(p_up, side, price), p_yes: p_up })
}

#[derive(Debug, Clone, PartialEq)]
struct HermesTune {
    version: String,
    min_edge: f64,
    min_price: f64,
    max_price: f64,
    min_secs: f64,
    max_secs: f64,
    max_per_side: u32,
    skip_range_pos: f64,
    strong_mult: f64,
    need_turn: bool,
    quiet_hours: Vec<u32>,
}

/// Hermes's tune from its file: `{"version": "...", "params": {"min_edge_c": 10, "min_ask_c": 10, "max_ask_c": 29,
/// "min_secs": 120, "max_secs": 600, "cap_per_side": 8, "skip_range_pos": 0.8, "strong_mult": 2, "need_turn": true,
/// "quiet_hours": [22, 23]}}`. A missing number or an empty band is no tune; everything else is clamped.
fn hermes_tune_from_json(txt: &str) -> Option<HermesTune> {
    let v: serde_json::Value = serde_json::from_str(txt).ok()?;
    let p = v.get("params")?;
    let num = |k: &str, lo: f64, hi: f64| p.get(k).and_then(|x| x.as_f64()).filter(|x| x.is_finite()).map(|x| x.clamp(lo, hi));
    let t = HermesTune {
        version: v.get("version").and_then(|x| x.as_str()).unwrap_or("?").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(24).collect(),
        min_edge: num("min_edge_c", 5.0, 25.0)? / 100.0,
        min_price: num("min_ask_c", 5.0, 30.0)? / 100.0,
        max_price: num("max_ask_c", 15.0, 60.0)? / 100.0,
        min_secs: num("min_secs", 60.0, 400.0)?,
        max_secs: num("max_secs", 200.0, 840.0)?,
        max_per_side: num("cap_per_side", 1.0, 12.0)? as u32,
        skip_range_pos: num("skip_range_pos", 0.5, 1.01)?,
        strong_mult: num("strong_mult", 1.0, 3.0)?,
        need_turn: p.get("need_turn").and_then(|x| x.as_bool()).unwrap_or(true),
        quiet_hours: p.get("quiet_hours").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|h| h.as_u64()).filter(|h| *h < 24).map(|h| h as u32).take(12).collect()).unwrap_or_default(),
    };
    (t.max_price > t.min_price && t.max_secs > t.min_secs).then_some(t)
}

#[derive(Debug, Clone, PartialEq)]
struct PullbackTune {
    version: String,
    min_lead: f64,
    max_price: f64,
    min_secs: f64,
}

fn hermes_text(v: Option<&serde_json::Value>, max: usize) -> String {
    v.and_then(|x| x.as_str()).unwrap_or("").chars().map(|c| if c.is_control() { ' ' } else { c }).take(max).collect::<String>().trim().to_string()
}

fn hermes_version(v: &serde_json::Value) -> String {
    v.get("version").and_then(|x| x.as_str()).unwrap_or("?").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(24).collect()
}

/// Hermes's pullback tune from its file: `{"version": "...", "params": {"lead_pct": 0.30, "max_ask_c": 90,
/// "min_secs": 120}}`. A missing number is no tune; every value is clamped.
fn pullback_tune_from_json(txt: &str) -> Option<PullbackTune> {
    let v: serde_json::Value = serde_json::from_str(txt).ok()?;
    let p = v.get("params")?;
    let num = |k: &str, lo: f64, hi: f64| p.get(k).and_then(|x| x.as_f64()).filter(|x| x.is_finite()).map(|x| x.clamp(lo, hi));
    Some(PullbackTune { version: hermes_version(&v), min_lead: num("lead_pct", 0.25, 0.45)? / 100.0, max_price: num("max_ask_c", 80.0, 90.0)? / 100.0, min_secs: num("min_secs", 120.0, 300.0)? })
}

/// The HUD rows for Hermes's pullback tune and its findings: one per file version, told once. `told` is the pair of
/// versions already reported and is updated in place.
fn hermes_rows(ptune: Option<&str>, findings: Option<&str>, told: &mut (String, String)) -> Vec<serde_json::Value> {
    let row = |title: &str, subtitle: String, message: String| json!({ "kind": "learn", "source": "bot", "title": title, "subtitle": subtitle, "message": message });
    let mut out = Vec::new();
    if let Some((v, t)) = ptune.and_then(|x| serde_json::from_str::<serde_json::Value>(x).ok()).and_then(|v| pullback_tune_from_json(&v.to_string()).map(|t| (v, t))) {
        if t.version != told.0 {
            out.push(row("pullback", format!("Hermes set the live pullback: BTC {:.2}% past the strike, asks up to {:.0}c, down to {:.0} s left", t.min_lead * 100.0, t.max_price * 100.0, t.min_secs), format!("{} | replay: {}", hermes_text(v.get("why"), 200), hermes_text(v.get("replay"), 300))));
            told.0 = t.version;
        }
    }
    if let Some(v) = findings.and_then(|x| serde_json::from_str::<serde_json::Value>(x).ok()) {
        let version = hermes_version(&v);
        if version != told.1 {
            for item in v.get("items").and_then(|x| x.as_array()).map(|a| a.iter().take(8).collect::<Vec<_>>()).unwrap_or_default() {
                let headline = hermes_text(item.get("headline"), 140);
                if !headline.is_empty() {
                    out.push(row("finding", headline, hermes_text(item.get("evidence"), 500)));
                }
            }
            told.1 = version;
        }
    }
    out
}

/// The entry fields Hermes's skips may test, the same ones `kalshirust_trade_reviews` records for every settled trade.
/// Side-signed fields are from the bought side's point of view: positive is in the trade's favour.
const SKIP_FIELDS: [&str; 13] = ["secs_left", "price_c", "lead_pct", "z", "move60", "move180", "move300", "range15", "flow60", "book_imb", "imb25", "ofi60", "k_depth"];

#[derive(Debug, Clone, PartialEq)]
struct SkipCond {
    field: &'static str,
    less: bool,
    value: f64,
}

#[derive(Debug, Clone, PartialEq)]
struct HermesSkip {
    id: String,
    rule: String,
    when: Vec<SkipCond>,
}

/// Hermes's skips in force from `{"version", "skips": [{"id", "rule", "when": [{"field", "op", "value"}], "expires_ts"}]}`.
/// `rule` is the name the trade's note starts with ("gap rule", "pullback") or "*"; `op` is "<" or ">". A skip with an
/// unknown field, no condition or past its expiry is dropped. At most 8.
fn hermes_skips_from_json(txt: &str, now: i64) -> (String, Vec<HermesSkip>) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(txt) else {
        return (String::new(), Vec::new());
    };
    let skips = v.get("skips").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|k| {
        if k.get("expires_ts").and_then(|x| x.as_i64()).map_or(true, |e| e <= now) {
            return None;
        }
        let when: Option<Vec<SkipCond>> = k.get("when")?.as_array()?.iter().take(3).map(|c| {
            let field = SKIP_FIELDS.iter().find(|f| Some(**f) == c.get("field").and_then(|x| x.as_str()))?;
            let less = match c.get("op").and_then(|x| x.as_str())? { "<" | "<=" => true, ">" | ">=" => false, _ => return None };
            let value = c.get("value").and_then(|x| x.as_f64()).filter(|x| x.is_finite())?;
            Some(SkipCond { field, less, value })
        }).collect();
        let when = when.filter(|w| !w.is_empty())?;
        Some(HermesSkip { id: hermes_text(k.get("id"), 24), rule: hermes_text(k.get("rule"), 40).to_lowercase(), when })
    }).take(8).collect()).unwrap_or_default();
    (hermes_version(&v), skips)
}

/// The first skip that covers this rule's entry: every condition's field known and on the skip side of its value.
fn hermes_skip_hit<'a>(skips: &'a [HermesSkip], rule: &str, f: &std::collections::HashMap<&'static str, f64>) -> Option<&'a HermesSkip> {
    let rule = rule.trim().to_lowercase();
    skips.iter().find(|k| (k.rule == "*" || k.rule == rule) && k.when.iter().all(|c| f.get(c.field).map_or(false, |x| if c.less { *x < c.value } else { *x > c.value })))
}

/// The skip fields at this moment for buying `side` at `price`, computed as `kalshirust_review_refresh` does from the
/// heartbeats: z in the engine's sigma to the close, moves and range from Coinbase, flow and books from the features.
fn entry_fields(v: &vol::VolState, depth: Option<[f64; 4]>, strike: f64, close_ts: i64, spot: f64, side: Side, price: f64, now: i64) -> std::collections::HashMap<&'static str, f64> {
    let sg = if side == Side::Yes { 1.0 } else { -1.0 };
    let secs_left = (close_ts - now) as f64;
    let mut f = std::collections::HashMap::new();
    f.insert("secs_left", secs_left);
    f.insert("price_c", (price * 100.0).round());
    if spot > 0.0 && strike > 0.0 {
        f.insert("lead_pct", sg * (spot - strike) / strike * 100.0);
        if let Some(sd) = v.sigma_for((secs_left - SETTLEMENT_LEAD_SECS).max(5.0)).filter(|x| *x > 0.0) {
            f.insert("z", sg * (spot / strike).ln() / sd);
        }
        if let Some((lo, hi)) = v.range_over(now, 15, 5).filter(|(lo, hi)| hi > lo) {
            f.insert("range15", if sg > 0.0 { (spot - lo) / (hi - lo) } else { (hi - spot) / (hi - lo) });
        }
    }
    for (k, secs) in [("move60", 60), ("move180", 180), ("move300", 300)] {
        if let Some(m) = v.momentum(secs) {
            f.insert(k, sg * m * 100.0);
        }
    }
    let feats = market_features(v, depth.map(|d| (d[2], d[3])), now);
    let num = |k: &str| feats.get(k).and_then(|x| x.as_f64()).filter(|x| x.is_finite());
    match (num("cbm_net60"), num("cbm_vol60"), num("cb_net60"), num("cb_vol60")) {
        (Some(n), Some(t), _, _) if t > 0.0 => { f.insert("flow60", sg * n / t); }
        (_, _, Some(n), Some(t)) if t > 0.0 => { f.insert("flow60", sg * n / t); }
        _ => {}
    }
    for (k, src) in [("book_imb", "cb_top_imb"), ("imb25", "cb_imb25"), ("ofi60", "cb_ofi60")] {
        if let Some(x) = num(src) {
            f.insert(k, sg * x);
        }
    }
    if let Some(d) = depth.filter(|d| d[2] + d[3] > 0.0) {
        f.insert("k_depth", sg * (d[2] - d[3]) / (d[2] + d[3]));
    }
    f
}

/// The HUD row for a new set of Hermes's skips, once per version.
fn hermes_skip_row(txt: Option<&str>, now: i64, told: &mut String) -> Option<serde_json::Value> {
    let v: serde_json::Value = serde_json::from_str(txt?).ok()?;
    let (version, skips) = hermes_skips_from_json(txt?, now);
    if version.is_empty() || version == *told {
        return None;
    }
    *told = version;
    let list = skips.iter().map(|k| format!("{} when {}", k.rule, k.when.iter().map(|c| format!("{} {} {}", c.field, if c.less { "<" } else { ">" }, c.value)).collect::<Vec<_>>().join(" and "))).collect::<Vec<_>>().join("; ");
    let headline = if skips.is_empty() { "Hermes's loss review: no skips on the paper account".to_string() } else { hermes_text(Some(&json!(format!("Paper account now skips: {}", list))), 140) };
    Some(json!({ "kind": "learn", "source": "bot", "title": "finding", "subtitle": headline, "message": hermes_text(v.get("why"), 500) }))
}

/// What the comeback idea buys at this quote: the trailing side asking 10c to 49c that the walk rates 10c or more
/// above its ask, once BTC has turned its way. `sigma` is BTC's volatility per square-root second over the last
/// 15 minutes; `turn` is BTC's log return over the last minute, which must point toward the side bought. `min_edge`
/// and `max_price` are the rule's constants: the live rule's or the paper variant's.
fn comeback_entry(yes_bid: f64, yes_ask: f64, spot: f64, strike: f64, secs_left: f64, sigma: f64, turn: f64, min_edge: f64, max_price: f64) -> Option<models::Edge> {
    comeback_entry_in(yes_bid, yes_ask, spot, strike, secs_left, sigma, turn, min_edge, COMEBACK_MIN_PRICE, max_price)
}

/// `comeback_entry` with the bottom of the ask band chosen too (Hermes's rule tunes it).
#[allow(clippy::too_many_arguments)]
fn comeback_entry_in(yes_bid: f64, yes_ask: f64, spot: f64, strike: f64, secs_left: f64, sigma: f64, turn: f64, min_edge: f64, min_price: f64, max_price: f64) -> Option<models::Edge> {
    if !(spot > 0.0 && strike > 0.0 && sigma > 0.0 && secs_left > 0.0) {
        return None;
    }
    let p_up = models::norm_cdf((spot / strike).ln() / (sigma * secs_left.sqrt()));
    let in_band = |p: f64| p >= min_price - 1e-9 && p <= max_price + 1e-9;
    let no_ask = 1.0 - yes_bid;
    let (side, price) = if in_band(yes_ask) && p_up - yes_ask >= min_edge - 1e-9 && turn > 0.0 {
        (Side::Yes, yes_ask)
    } else if in_band(no_ask) && (1.0 - p_up) - no_ask >= min_edge - 1e-9 && turn < 0.0 {
        (Side::No, no_ask)
    } else {
        return None;
    };
    Some(models::Edge { side, price, cents: models::ev_cents(p_up, side, price), p_yes: p_up })
}

/// The leader the pullback and one-cross ideas buy: the side asking 55c to `max_price` with BTC `min_lead` or more
/// past the strike its way, and `min_secs_left` to 14.5 minutes left.
fn leader(yes_bid: f64, yes_ask: f64, spot: f64, strike: f64, secs_left: f64, max_price: f64, min_secs_left: f64, min_lead: f64) -> Option<(Side, f64)> {
    if !(spot > 0.0 && strike > 0.0) || secs_left < min_secs_left || secs_left > LEADER_MAX_SECS_LEFT {
        return None;
    }
    let in_band = |p: f64| p >= LEADER_MIN_PRICE - 1e-9 && p <= max_price + 1e-9;
    let lead = spot / strike - 1.0;
    if in_band(yes_ask) && lead >= min_lead - 1e-12 {
        Some((Side::Yes, yes_ask))
    } else if in_band(1.0 - yes_bid) && -lead >= min_lead - 1e-12 {
        Some((Side::No, 1.0 - yes_bid))
    } else {
        None
    }
}

/// Where BTC sits in its recent range measured from the leader's side: 1 at the high for YES (the low for NO).
fn range_position(side: Side, spot: f64, lo: f64, hi: f64) -> Option<f64> {
    let (lo, hi) = (lo.min(spot), hi.max(spot));
    if hi - lo <= 0.0 {
        return None;
    }
    Some(match side { Side::Yes => (spot - lo) / (hi - lo), Side::No => (hi - spot) / (hi - lo) })
}

/// The comeback's read of the chart behind an entry: `skip` when BTC sits in the top fifth of its hour's range against
/// the trade, and the count of turn signs: the three documented at COMEBACK_STRONG_STAKE_MULT and the exhausted run
/// at COMEBACK_EXHAUST_EXCURSION. `range` is the hour's (low, high) of minute closes, `range15` the last 15 minutes',
/// `streak` the signed run of minute closes, `turn` the log return over the last minute, `sigma15` and `sigma60` the
/// two volatility estimates per square-root second. Returns (skip, signs).
fn comeback_setup(side: Side, spot: f64, range: Option<(f64, f64)>, range15: Option<(f64, f64)>, streak: Option<i64>, turn: Option<f64>, sigma15: Option<f64>, sigma60: Option<f64>) -> (bool, u32) {
    comeback_setup_at(side, spot, range, range15, streak, turn, sigma15, sigma60, COMEBACK_SKIP_RANGE_POS)
}

/// `comeback_setup` with the skip line chosen (Hermes's rule tunes it; above 1 it never skips).
fn comeback_setup_at(side: Side, spot: f64, range: Option<(f64, f64)>, range15: Option<(f64, f64)>, streak: Option<i64>, turn: Option<f64>, sigma15: Option<f64>, sigma60: Option<f64>, skip_pos: f64) -> (bool, u32) {
    let pos = range.and_then(|(lo, hi)| range_position(side, spot, lo, hi));
    let skip = pos.map_or(false, |p| p >= skip_pos);
    let with = streak.map_or(0, |s| match side { Side::Yes => s, Side::No => -s });
    let calm = sigma15.zip(sigma60).map_or(false, |(a, b)| b > 0.0 && a / b < COMEBACK_STRONG_CALM_RATIO);
    let exhausted = range15.zip(turn).map_or(false, |((lo, hi), t)| comeback_exhausted(side, spot, lo, hi, t));
    let signs = (with >= COMEBACK_STRONG_STREAK) as u32 + pos.map_or(false, |p| p < COMEBACK_STRONG_RANGE_POS) as u32 + calm as u32 + exhausted as u32;
    (skip, signs)
}

/// The exhausted run: BTC is COMEBACK_EXHAUST_EXCURSION or more back from the 15-minute extreme on the trade's far side
/// (the high for YES, the low for NO) and the last minute moved at least COMEBACK_EXHAUST_TURN toward the side.
fn comeback_exhausted(side: Side, spot: f64, lo15: f64, hi15: f64, turn: f64) -> bool {
    if spot <= 0.0 {
        return false;
    }
    match side {
        Side::Yes => (hi15 - spot) / spot >= COMEBACK_EXHAUST_EXCURSION && turn >= COMEBACK_EXHAUST_TURN,
        Side::No => (spot - lo15) / spot >= COMEBACK_EXHAUST_EXCURSION && turn <= -COMEBACK_EXHAUST_TURN,
    }
}

/// The stake multiplier for a count of turn signs near the strike: none x1, one x3, two or more x5.
fn comeback_mult(signs: u32) -> f64 {
    match signs {
        0 => 1.0,
        1 => COMEBACK_STRONG_STAKE_MULT,
        _ => COMEBACK_TWO_SIGN_STAKE_MULT,
    }
}

/// Whether a comeback rule may buy `side` in a window where it already holds `held`: never against its own position.
/// Once BTC crosses the strike the other side becomes the trailing side and the walk rates it too, but buying it hedges
/// the position the rule is paid for and gives back the four-to-one payout. Dec 7: of the paper comeback's entries
/// since Dec 6, the 10 placed against a side already held won 3 and lost $9.57; in the 21:30 UTC window the three
/// paper rules gave back $35.69 of a $105 YES win on NO at 18c to 28c. The live rule already skips them (`window_side`).
fn same_side_as_held(held: Option<Side>, side: Side) -> bool {
    held.map_or(true, |h| h == side)
}

/// Whether BTC is close enough to the strike for a strong turn to take the bigger stake (COMEBACK_STRONG_MAX_DIST).
fn comeback_near(spot: f64, strike: f64) -> bool {
    spot > 0.0 && strike > 0.0 && (spot / strike - 1.0).abs() < COMEBACK_STRONG_MAX_DIST
}

/// The walk's chance that YES wins, from BTC's distance to the strike, its volatility per square-root second and
/// the time left.
fn walk_p_yes(spot: f64, strike: f64, secs_left: f64, sigma: f64) -> Option<f64> {
    (spot > 0.0 && strike > 0.0 && sigma > 0.0 && secs_left > 0.0).then(|| models::norm_cdf((spot / strike).ln() / (sigma * secs_left.sqrt())))
}

/// The late idea's side and ask at this quote, if any (LATE_MIN_Z).
fn late_entry(yes_bid: f64, yes_ask: f64, spot: f64, strike: f64, secs_left: f64, sigma: f64) -> Option<(Side, f64)> {
    if !(spot > 0.0 && strike > 0.0 && sigma > 0.0) || secs_left < LATE_MIN_SECS_LEFT || secs_left > LATE_MAX_SECS_LEFT {
        return None;
    }
    let z = (spot / strike).ln() / (sigma * secs_left.sqrt());
    let in_band = |p: f64| p >= 0.5 && p <= LATE_MAX_ASK + 1e-9;
    if z >= LATE_MIN_Z && in_band(yes_ask) {
        Some((Side::Yes, yes_ask))
    } else if -z >= LATE_MIN_Z && in_band(1.0 - yes_bid) {
        Some((Side::No, 1.0 - yes_bid))
    } else {
        None
    }
}

/// The fitted rule, paper only (Dec 8). A logistic fit of "YES wins" on the 18,877 train-half quotes (one a window
/// every 30 s) over seven terms, each odd in the YES/NO swap so there is no intercept: the log odds of the market's
/// mid, the walk's z, BTC's place in its 15-minute range less a half, each of those times the share of the window
/// left, and the place times the size of the market's log odds. On the test half it reads a little better than the
/// market (log loss 0.5363 against 0.5374; the walk alone 0.5438). It buys a side when the fitted chance beats the
/// ask plus 1c and the fee by FIT_MIN_EDGE_CENTS, again no sooner than FIT_REPEAT_SECS, never against the side it
/// holds, up to IDEA_WINDOW_DOLLARS a window. Replay at $5: 143 entries 76% won +$52 on the train half, 76 entries
/// 76% +$22 on the test half, 52 entries 81% +$20 on the last 7 days, in 7% to 9% of windows. The cuts at 2c to 4c
/// lost on the test half and 8c is too thin to read, so 6c is the only level the record supports.
const FIT_W: [f64; 7] = [1.010, -0.187, -0.065, -0.668, 1.378, -0.448, 0.286];
const FIT_MIN_EDGE_CENTS: f64 = 6.0;
const FIT_REPEAT_SECS: i64 = 30;
const FIT_MIN_SECS_LEFT: f64 = 60.0;
const FIT_MAX_SECS_LEFT: f64 = 870.0;
const FIT_MIN_QUOTE: f64 = 0.03;
const FIT_MAX_QUOTE: f64 = 0.97;

/// The fitted chance that YES wins. `z` is the walk's z and `range_pos` BTC's place in its 15-minute range (1 at the high).
fn fitted_p_yes(yes_bid: f64, yes_ask: f64, z: f64, range_pos: Option<f64>, secs_left: f64) -> f64 {
    let mid = ((yes_bid + yes_ask) / 2.0).clamp(0.015, 0.985);
    let lm = (mid / (1.0 - mid)).ln();
    let z = z.clamp(-6.0, 6.0);
    let pos = range_pos.map_or(0.0, |p| p.clamp(0.0, 1.0) - 0.5);
    let tf = secs_left / 900.0;
    let x = [lm, z, pos, lm * tf, z * tf, pos * tf, pos * lm.abs()];
    let s: f64 = FIT_W.iter().zip(x).map(|(w, v)| w * v).sum();
    1.0 / (1.0 + (-s).exp())
}

/// The side the fitted rule would buy at this quote, its ask and its edge in cents after 1c of slippage and the fee.
fn fitted_entry(yes_bid: f64, yes_ask: f64, p_yes: f64, secs_left: f64) -> Option<(Side, f64, f64)> {
    let no_ask = 1.0 - yes_bid;
    let quoted = |p: f64| (FIT_MIN_QUOTE - 1e-9..=FIT_MAX_QUOTE + 1e-9).contains(&p);
    if !(FIT_MIN_SECS_LEFT..=FIT_MAX_SECS_LEFT).contains(&secs_left) || !quoted(yes_ask) || !quoted(no_ask) {
        return None;
    }
    let edge = |p: f64, ask: f64| p * 100.0 - ask * 100.0 - 1.0 - 7.0 * ask * (1.0 - ask);
    let (ey, en) = (edge(p_yes, yes_ask), edge(1.0 - p_yes, no_ask));
    if ey >= FIT_MIN_EDGE_CENTS && ey >= en {
        Some((Side::Yes, yes_ask, ey))
    } else if en >= FIT_MIN_EDGE_CENTS {
        Some((Side::No, no_ask, en))
    } else {
        None
    }
}

/// Whether a paper idea may buy again: past the window's cost limit never; the first buy on the rule alone; a repeat
/// only IDEA_REPEAT_SECS after the last and when the walk gives the current ask IDEA_REPEAT_MIN_EV_CENTS or more.
/// With the walk's chance for the side at IDEAS_LIVE_TRIPLE_P or more the window's cost cap is three times
/// IDEA_WINDOW_DOLLARS: the owner's "no cap on a likely win", bounded at $45 of paper (and the live mirror's stake) an idea.
fn idea_due_at(last: Option<i64>, spent: f64, price: f64, ev_cents: Option<f64>, now: i64, p_side: Option<f64>, extra_entries: f64) -> bool {
    let cost = (SHADOW_DOLLARS / price).floor().max(1.0) * price;
    let cap = if p_side.map_or(false, |p| p >= IDEAS_LIVE_TRIPLE_P) { IDEA_SURE_WINDOW_MULT * IDEA_WINDOW_DOLLARS } else { IDEA_WINDOW_DOLLARS } + extra_entries * SHADOW_DOLLARS;
    if spent + cost > cap + 1e-9 {
        return false;
    }
    match last {
        None => true,
        Some(t) => now - t >= IDEA_REPEAT_SECS && ev_cents.map_or(false, |e| e >= IDEA_REPEAT_MIN_EV_CENTS),
    }
}

/// Strike crosses so far this window: the side BTC was last clearly on, and the count. A cross counts once BTC is
/// CROSS_BAND past the strike on the other side.
fn track_cross(state: (Option<bool>, u32), spot: f64, strike: f64) -> (Option<bool>, u32) {
    if !(spot > 0.0 && strike > 0.0) {
        return state;
    }
    let lead = spot / strike - 1.0;
    let now_above = if lead >= CROSS_BAND { Some(true) } else if lead <= -CROSS_BAND { Some(false) } else { None };
    match (state.0, now_above) {
        (Some(was), Some(is)) if was != is => (Some(is), state.1 + 1),
        (None, Some(is)) => (Some(is), state.1),
        _ => state,
    }
}

fn rule_entry(rules: &[(f64, f64, f64)], moved: f64, yes_bid: f64, yes_ask: f64) -> Option<models::Edge> {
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
    (cents > 0.0).then_some(models::Edge { side, price, cents, p_yes })
}

/// This machine's name for the HUD. systemd services have no HOSTNAME variable.
fn host_label() -> String {
    env::var("COMPUTERNAME")
        .or_else(|_| env::var("HOSTNAME"))
        .ok()
        .or_else(|| fs::read_to_string("/etc/hostname").ok().map(|h| h.trim().to_string()))
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| "bot".into())
}

/// Every open fight market on Kalshi.
async fn ufc_markets(client: &reqwest::Client, rest_base: &str) -> Vec<ufc::FightMarket> {
    let url = format!("{}/markets", rest_base);
    let mut out = Vec::new();
    let mut cursor = String::new();
    loop {
        let mut query = vec![("series_ticker", ufc::SERIES), ("status", "open"), ("limit", "200")];
        if !cursor.is_empty() {
            query.push(("cursor", cursor.as_str()));
        }
        let page = match client.get(&url).query(&query).send().await {
            Ok(r) => r.json::<serde_json::Value>().await.ok(),
            Err(e) => {
                println!("[UFC] Could not read Kalshi's fights: {}", e);
                None
            }
        };
        let Some(page) = page else { break };
        let rows = page["markets"].as_array().cloned().unwrap_or_default();
        let empty = rows.is_empty();
        out.extend(rows.iter().filter_map(ufc::parse_market));
        let next = page["cursor"].as_str().unwrap_or("").to_string();
        if next.is_empty() || empty {
            break;
        }
        cursor = next;
    }
    out
}

/// Copies each new site bet once, if its win chance beats Kalshi's price plus the fee.
async fn ufc_loop(ctx: Arc<Ctx>) {
    let live = ctx.is_live() && env::var("UFC_LIVE").map(|v| v.eq_ignore_ascii_case("true")).unwrap_or(false);
    let number = |key: &str, default: f64| env::var(key).ok().and_then(|v| v.parse().ok()).unwrap_or(default);
    let stake = number("UFC_DOLLARS", 5.0);
    let max_open = number("UFC_MAX_OPEN", 5.0) as usize;
    let poll = number("UFC_POLL_SECS", 900.0) as u64;
    println!("[+] UFC copy from {}: {} | ${:.0} a pick, up to {} open, checked every {} s", ufc::SITE, if live { "LIVE" } else { "paper" }, stake, max_open, poll);
    let mut last_seen = String::new();
    loop {
        let page = match ctx.client.get(ufc::SITE).send().await {
            Ok(r) => r.text().await.ok(),
            Err(e) => {
                println!("[UFC] Could not read the site: {}", e);
                None
            }
        };
        let picks = page.as_deref().map(ufc::parse_picks).unwrap_or_default();
        let markets = if picks.is_empty() { Vec::new() } else { ufc_markets(&ctx.client, ctx.rest_base).await };
        let mut lines = vec![format!("{} pending bets on the site, {} fight markets open on Kalshi", picks.len(), markets.len())];
        for pick in &picks {
            let Some(market) = ufc::find_market(pick, &markets) else {
                lines.push(format!("{} vs {}: no open Kalshi market", pick.fighter_a, pick.fighter_b));
                continue;
            };
            let allowed = {
                let b = ctx.book.lock().await;
                !b.trades.iter().any(|t| t.source == "ufc" && t.ticker.starts_with(&market.event_ticker))
                    && b.open_count("ufc") < max_open
                    && !(live && b.daily_stopped(ctx.daily_loss_limit))
            };
            if !allowed {
                continue;
            }
            let Some(bet) = ufc::decide(pick.ai_win, market.yes_ask, stake) else {
                lines.push(format!("{}: site says {:.1}%, Kalshi asks {}, not profitable", pick.pick, pick.ai_win * 100.0, market.yes_ask.map_or("nothing".to_string(), |a| format!("{:.0}c", a * 100.0))));
                continue;
            };
            let client_order_id = format!("ufc-{}-{}", market.ticker, chrono::Utc::now().timestamp_millis());
            let (mut count, mut price, mut fee, mut order_id) = (bet.count, bet.price, taker_fee(bet.price) * bet.count as f64, None);
            if live {
                let outcome = place_order(&ctx, &market.ticker, Side::Yes, bet.price, bet.count, &client_order_id, None).await.map_err(|e| e.to_string());
                match outcome {
                    Ok(fill) if fill.filled > 0.0 => {
                        count = (fill.filled.round() as u32).max(1);
                        if let Some(avg) = fill.average_price {
                            price = v2_fill_cost(Side::Yes, avg, bet.price);
                        }
                        fee = fill.fee_per_contract.map_or(taker_fee(price) * fill.filled, |per| per * fill.filled);
                        order_id = Some(fill.order_id);
                    }
                    Ok(_) => {
                        lines.push(format!("{}: order got no fill", pick.pick));
                        continue;
                    }
                    Err(e) => {
                        println!("[UFC] Order failed on {}: {}", market.ticker, e);
                        continue;
                    }
                }
            }
            let note = format!(
                "copied from mma-ai.net | {} | site {:.1}% vs Kalshi {:.0}c | edge {:+.1}c{}",
                pick.event, pick.ai_win * 100.0, bet.price * 100.0, bet.edge_cents,
                pick.site_ev.map_or(String::new(), |ev| format!(" | site EV {:+.1}%", ev))
            );
            println!("[UFC] {} {} x{} @ {:.0}c | {}", if live { "LIVE" } else { "PAPER" }, market.fighter, count, price * 100.0, note);
            ctx.book.lock().await.record(
                Trade {
                    mode: if live { "LIVE-UFC".into() } else { "PAPER-UFC".into() },
                    source: "ufc".into(),
                    ticker: market.ticker.clone(),
                    title: format!("{} to beat {}", market.fighter, pick.opponent()),
                    side: "yes".into(),
                    price,
                    count,
                    cost: count as f64 * price,
                    fee,
                    model_prob: pick.ai_win,
                    gbm_prob: pick.ai_win,
                    momentum: 0.0,
                    edge_cents: bet.edge_cents,
                    spot: 0.0,
                    strike: 0.0,
                    placed_ts: chrono::Utc::now().timestamp(),
                    close_ts: market.expected_ts,
                    client_order_id,
                    order_id,
                    result: None,
                    pnl: None,
                    note: String::new(),
                    exit: None,
                },
                ctx.supa.as_ref(),
                &note,
            );
        }
        let summary = lines.join(" | ");
        if summary != last_seen {
            println!("[UFC] {}", summary);
            last_seen = summary;
        }
        sleep(Duration::from_secs(poll)).await;
    }
}

/// Dec 17 18:24 UTC, owner: the HUD must show his Kalshi app bets in real time. Every few seconds this reads only the
/// last half hour of fills and orders and inserts the outside orders it has not listed yet as open; the slower
/// reconcile_loop keeps filling in their final counts and results.
const APP_FILLS_SECS: u64 = 4;
const APP_FILLS_LOOKBACK_SECS: i64 = 1800;
/// Dec 31 19:58 UTC, owner: "it needs to be in real time not every 4 seconds". Kalshi's fill feed wakes this check the
/// moment any order of the account fills, and the check runs APP_FILLS_BURST more times APP_FILLS_BURST_MS apart in case
/// Kalshi's records trail its feed. The APP_FILLS_SECS timer stays as the fallback while the feed is reconnecting.
const APP_FILLS_BURST: u8 = 2;
const APP_FILLS_BURST_MS: u64 = 1_000;
static APP_FILLS_WAKE: std::sync::OnceLock<tokio::sync::Notify> = std::sync::OnceLock::new();

fn app_fills_wake() -> &'static tokio::sync::Notify {
    APP_FILLS_WAKE.get_or_init(tokio::sync::Notify::new)
}

async fn app_fills_loop(ctx: Arc<Ctx>) {
    let Some(supa) = ctx.supa.clone() else { return };
    let mut seen = std::collections::HashSet::new();
    let mut burst = 0u8;
    loop {
        let wait = if burst > 0 { Duration::from_millis(APP_FILLS_BURST_MS) } else { Duration::from_secs(APP_FILLS_SECS) };
        tokio::select! {
            _ = sleep(wait) => burst = burst.saturating_sub(1),
            _ = app_fills_wake().notified() => burst = APP_FILLS_BURST,
        }
        let now = chrono::Utc::now().timestamp();
        let Ok(rec) = reconcile::fetch_recent(&ctx.client, ctx.rest_base, &ctx.api_key_id, &ctx.pem_path, now - APP_FILLS_LOOKBACK_SECS).await else { continue };
        let fresh = {
            let b = ctx.book.lock().await;
            reconcile::reconcile(&rec.fills, &[], &rec.client_ids, &b.trades, now - APP_FILLS_LOOKBACK_SECS, 0, now).app_trades
        };
        let iso = |t: i64| chrono::DateTime::from_timestamp(t, 0).map(|d| d.to_rfc3339());
        let rows: Vec<serde_json::Value> = fresh.iter().filter(|t| seen.insert(t.order_id.clone())).map(|t| json!({
            "order_id": t.order_id, "placed_at": iso(t.placed_ts), "ticker": t.ticker, "side": t.side, "count": t.count,
            "price_cents": t.price_cents, "fee_cents": t.fee_cents, "result": "open",
        })).collect();
        if rows.is_empty() {
            continue;
        }
        match supa.insert_into("kalshirust_app_trades", &rows, true).await {
            Ok(()) => println!("[APP] {} new app bet(s) listed", rows.len()),
            Err(e) => {
                for r in &rows {
                    seen.remove(r["order_id"].as_str().unwrap_or(""));
                }
                println!("[APP] Could not list app bets: {}", e);
            }
        }
    }
}

/// Reads Kalshi's records on a timer, compares them with the book, and publishes the result. Open
/// positions and today's loss from Kalshi feed the per-window limit and the daily stop.
async fn reconcile_loop(ctx: Arc<Ctx>) {
    let started = chrono::Utc::now().timestamp();
    let since = env::var("RECONCILE_SINCE").ok().and_then(|v| v.parse().ok()).unwrap_or(started);
    println!("[+] Exchange check: Kalshi's records since {} against the book, every {} s", since, RECONCILE_SECS);
    let mut last: Option<reconcile::Report> = None;
    let mut last_published = 0i64;
    let mut reported = std::collections::HashSet::new();
    loop {
        match reconcile::fetch(&ctx.client, ctx.rest_base, &ctx.api_key_id, &ctx.pem_path, since).await {
            Err(e) => println!("[RECONCILE] Could not read Kalshi's records: {}", e),
            Ok(rec) => {
                let now = chrono::Utc::now();
                let day_start = paper::stop_day_start();
                let report = {
                    let mut b = ctx.book.lock().await;
                    let r = reconcile::reconcile(&rec.fills, &rec.settlements, &rec.client_ids, &b.trades, since, day_start, now.timestamp());
                    b.exchange_open = r.open_tickers.iter().cloned().collect();
                    b.exchange_pnl_today = Some(r.bot_net_today);
                    b.exchange_pnl_total = Some(r.bot_net);
                    ctx.total_stop(&b);
                    r
                };
                if let Some(s) = &ctx.supa {
                    let iso = |t: i64| chrono::DateTime::from_timestamp(t, 0).map(|d| d.to_rfc3339());
                    let rows: Vec<serde_json::Value> = report.app_trades.iter().map(|t| json!({
                        "order_id": t.order_id, "placed_at": iso(t.placed_ts), "ticker": t.ticker, "side": t.side, "count": t.count,
                        "price_cents": t.price_cents, "fee_cents": t.fee_cents, "settles_at": t.settled_ts.and_then(iso),
                        "result": t.result, "pnl_cents": t.pnl_cents, "settled_at": t.settled_ts.and_then(iso),
                    })).collect();
                    if let Err(e) = s.upsert_into("kalshirust_app_trades", &rows, "order_id").await {
                        println!("[RECONCILE] Could not write the app trades: {}", e);
                    }
                }
                let changed = last.as_ref() != Some(&report);
                if changed || now.timestamp() - last_published >= RECONCILE_PUBLISH_SECS {
                    println!(
                        "[RECONCILE] {} | Kalshi: {} fills, {} settled, net ${:+.2}, today ${:+.2}, bot's orders ${:+.2} (today ${:+.2}), outside ${:+.2} | book: {} settled, net ${:+.2} | open {}",
                        if report.problems.is_empty() { "MATCH" } else { "MISMATCH" },
                        report.fills, report.settled_markets, report.net, report.net_today, report.bot_net, report.bot_net_today, report.outside_net,
                        report.book_settled, report.book_net, report.open_tickers.len()
                    );
                    if let Some(s) = &ctx.supa {
                        s.event(json!({
                            "kind": "reconcile",
                            "source": "bot",
                            "mode": ctx.mode_label(),
                            "live": true,
                            "pnl_cents": (report.net * 100.0).round() as i64,
                            "message": serde_json::to_string(&report).unwrap_or_default(),
                        }));
                    }
                    last_published = now.timestamp();
                }
                for problem in &report.problems {
                    if reported.insert(problem.clone()) {
                        println!("[RECONCILE] PROBLEM {}", problem);
                        if let Some(s) = &ctx.supa {
                            s.event(json!({ "kind": "error", "source": "bot", "mode": ctx.mode_label(), "live": true, "message": format!("exchange check: {}", problem) }));
                        }
                    }
                }
                last = Some(report);
            }
        }
        sleep(Duration::from_secs(RECONCILE_SECS)).await;
    }
}

/// Signed GET against the trade API; `path` is relative to the v2 base (e.g. "/portfolio/balance").
async fn kalshi_get(client: &reqwest::Client, rest_base: &str, api_key_id: &str, pem_path: &str, path: &str) -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    let ts = chrono::Utc::now().timestamp_millis().to_string();
    let signature = sign_message(pem_path, &format!("{}GET/trade-api/v2{}", ts, path))?;
    let resp = client
        .get(format!("{}{}", rest_base, path))
        .header("KALSHI-ACCESS-KEY", api_key_id)
        .header("KALSHI-ACCESS-SIGNATURE", &signature)
        .header("KALSHI-ACCESS-TIMESTAMP", &ts)
        .send()
        .await?;
    let status = resp.status();
    let v: serde_json::Value = resp.json().await.unwrap_or(json!({}));
    if !status.is_success() {
        return Err(format!("{} {}", status, v).into());
    }
    Ok(v)
}

/// Signed POST against the trade API; `path` is relative to the v2 base.
async fn kalshi_post(client: &reqwest::Client, rest_base: &str, api_key_id: &str, pem_path: &str, path: &str, body: &serde_json::Value) -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    let ts = chrono::Utc::now().timestamp_millis().to_string();
    let signature = sign_message(pem_path, &format!("{}POST/trade-api/v2{}", ts, path))?;
    let resp = client
        .post(format!("{}{}", rest_base, path))
        .header("KALSHI-ACCESS-KEY", api_key_id)
        .header("KALSHI-ACCESS-SIGNATURE", &signature)
        .header("KALSHI-ACCESS-TIMESTAMP", &ts)
        .json(body)
        .send()
        .await?;
    let status = resp.status();
    let v: serde_json::Value = resp.json().await.unwrap_or(json!({}));
    if !status.is_success() {
        return Err(format!("{} {}", status, v).into());
    }
    Ok(v)
}

/// With AUTO_TOPUP on, moves cash from the main exchange to the BTC exchange once it falls under the floor (see topup.rs).
/// Kalshi settles the transfer asynchronously, so it waits a few seconds before the caller reads the balance again.
async fn auto_topup(ctx: &Ctx) {
    auto_topup_run(ctx, false).await
}

/// The deposit watcher's check: sweeps whenever there is cash on exchange 0, whatever TOPUP_EVERY_SECS says.
async fn auto_topup_deposit(ctx: &Ctx) {
    auto_topup_run(ctx, true).await
}

async fn auto_topup_run(ctx: &Ctx, deposit: bool) {
    // The window-start call and the deposit watcher share this lock, so the same cash is never sent twice.
    static TOPUP_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = TOPUP_LOCK.lock().await;
    let reserve: f64 = env::var("COMBO_RESERVE_DOLLARS").ok().and_then(|v| v.parse().ok()).unwrap_or(0.0);
    if ctx.topup.is_none() && reserve <= 0.0 {
        return;
    }
    // TOPUP_DAILY_UTC_HOUR sweeps once a day, at the first window start from that UTC hour on (Dec 25, the owner: "check it
    // once a day at 6am", Hawaii, so 16). It reads the balance only then, and counts the day done once the balance was read.
    static LAST_DAILY_CHECK: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(-1);
    let daily: Option<i64> = env::var("TOPUP_DAILY_UTC_HOUR").ok().and_then(|v| v.parse().ok()).filter(|h| (0..24).contains(h));
    let today = chrono::Utc::now().timestamp().div_euclid(86_400);
    if let (Some(h), true) = (daily, reserve <= 0.0 && !deposit) {
        if !topup::daily_due(chrono::Utc::now().timestamp(), h, LAST_DAILY_CHECK.load(Ordering::Relaxed)) {
            return;
        }
    }
    // A window's start is when Kalshi refuses reads for a few seconds, so the balance is asked for up to three times.
    let mut read = kalshi_get(&ctx.client, ctx.rest_base, &ctx.api_key_id, &ctx.pem_path, "/portfolio/balance").await.map_err(|e| e.to_string());
    for wait in [2u64, 4] {
        if read.is_ok() {
            break;
        }
        sleep(Duration::from_secs(wait)).await;
        read = kalshi_get(&ctx.client, ctx.rest_base, &ctx.api_key_id, &ctx.pem_path, "/portfolio/balance").await.map_err(|e| e.to_string());
    }
    let v = match read {
        Ok(v) => v,
        Err(e) => return println!("[TOPUP] Could not read the balance ({}); no transfer", e),
    };
    let (Some(mut main), Some(mut btc)) = (topup::exchange_balance(&v, topup::MAIN_EXCHANGE_INDEX), topup::exchange_balance(&v, BTC_EXCHANGE_INDEX)) else {
        return println!("[TOPUP] The balance has no per-exchange breakdown; no transfer");
    };
    if daily.is_some() && !deposit {
        LAST_DAILY_CHECK.store(today, Ordering::Relaxed);
    }
    let combo = topup::exchange_balance(&v, topup::COMBO_EXCHANGE_INDEX).unwrap_or(0.0);
    let (from_main, from_btc) = topup::reserve_plan(reserve, main, combo, btc);
    for (dollars, from) in [(from_main, topup::MAIN_EXCHANGE_INDEX), (from_btc, BTC_EXCHANGE_INDEX)] {
        if dollars > 0.0 && exchange_transfer(ctx, dollars, from, topup::COMBO_EXCHANGE_INDEX, &format!("combo reserve ${:.2}, exchange {} held ${:.2}", reserve, topup::COMBO_EXCHANGE_INDEX, combo)).await {
            if from == BTC_EXCHANGE_INDEX { btc -= dollars } else { main -= dollars }
        }
    }
    if reserve > 0.0 && combo + from_main + from_btc < reserve - topup::MIN_TRANSFER {
        println!("[TOPUP] Combo reserve: exchange {} holds ${:.2} of ${:.2} after moves; nothing more can move without taking exchange {} under ${:.2}", topup::COMBO_EXCHANGE_INDEX, combo + from_main + from_btc, reserve, BTC_EXCHANGE_INDEX, topup::BTC_KEEP);
    }
    let Some(cfg) = &ctx.topup else { return };
    let moved = topup::moved_today(topup::LEDGER);
    // TOPUP_EVERY_SECS sets how often the sweep takes everything on exchange 0 (Dec 16, the owner: "detect this once every
    // hour"); unset, every window. A balance under TOPUP_FLOOR_DOLLARS on exchange 2 moves at the next window regardless.
    static LAST_SWEEP: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
    let every: i64 = env::var("TOPUP_EVERY_SECS").ok().and_then(|v| v.parse().ok()).unwrap_or(0);
    let now = chrono::Utc::now().timestamp();
    let sweep_due = deposit || daily.is_some() || now - LAST_SWEEP.load(Ordering::Relaxed) >= every;
    let Some(dollars) = cfg.plan(main, btc, moved, sweep_due) else {
        if !cfg.sweep && btc < cfg.floor {
            println!("[TOPUP] Exchange {} holds ${:.2}, under the ${:.2} floor, but nothing can move: ${:.2} on exchange {}, ${:.2} moved today, {}", BTC_EXCHANGE_INDEX, btc, cfg.floor, main, topup::MAIN_EXCHANGE_INDEX, moved, cfg.cap_label());
        }
        return;
    };
    if sweep_due {
        LAST_SWEEP.store(now, Ordering::Relaxed);
    }
    exchange_transfer(ctx, dollars, topup::MAIN_EXCHANGE_INDEX, BTC_EXCHANGE_INDEX, &format!("exchange {} held ${:.2}; ${:.2} moved today, {}", BTC_EXCHANGE_INDEX, btc, moved + dollars, cfg.cap_label())).await;
}

/// One intra-account transfer, logged to topups.jsonl, the journal and the HUD. True once Kalshi accepts it.
async fn exchange_transfer(ctx: &Ctx, dollars: f64, from: i64, to: i64, note: &str) -> bool {
    let id = topup::uuid_v4();
    let body = topup::body(dollars, from, to, &id);
    match kalshi_post(&ctx.client, ctx.rest_base, &ctx.api_key_id, &ctx.pem_path, topup::PATH, &body).await.map_err(|e| e.to_string()) {
        Ok(r) => {
            let transfer_id = r["transfer_id"].as_str().unwrap_or("unknown");
            topup::record(topup::LEDGER, dollars, from, to, transfer_id, &id);
            let msg = format!("Moved ${:.2} from exchange {} to exchange {} ({}); transfer {}", dollars, from, to, note, transfer_id);
            println!("[TOPUP] {}", msg);
            if let Some(s) = &ctx.supa {
                s.event(json!({ "kind": "status", "source": "bot", "mode": ctx.mode_label(), "live": ctx.is_live(), "seconds_to_close": 0, "message": msg }));
            }
            sleep(Duration::from_secs(3)).await;
            true
        }
        Err(e) => {
            println!("[TOPUP] Transfer of ${:.2} from exchange {} to exchange {} failed: {}", dollars, from, to, e);
            false
        }
    }
}

async fn kalshi_balance(client: &reqwest::Client, rest_base: &str, api_key_id: &str, pem_path: &str) -> Result<f64, Box<dyn std::error::Error>> {
    let v = kalshi_get(client, rest_base, api_key_id, pem_path, "/portfolio/balance").await?;
    Ok(spendable_balance(&v))
}

/// The cash this bot can spend. Kalshi keeps a separate balance for each exchange and KXBTC15M trades on
/// exchange 2, so the account total overstates it: on Dec 5 the total read $25.53 with $1.03 on exchange 2,
/// and a $2.88 order was refused for insufficient balance. Falls back to the total when there is no breakdown.
fn spendable_balance(v: &serde_json::Value) -> f64 {
    let bucket = v["balance_breakdown"].as_array().and_then(|a| a.iter().find(|b| b["exchange_index"].as_i64() == Some(BTC_EXCHANGE_INDEX)));
    bucket
        .and_then(|b| b["balance"].as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| b["balance"].as_f64()))
        .or_else(|| v["balance_dollars"].as_str().and_then(|s| s.parse::<f64>().ok()))
        .or_else(|| v["balance"].as_f64().map(|c| c / 100.0))
        .unwrap_or(0.0)
}

impl Ctx {
    /// Takes a fill's cost off the balance the stakes are sized on, so sizing is current between the reads from
    /// Kalshi (one at each window's start and one two minutes in, which corrects any drift).
    fn spend(&self, dollars: f64) {
        let mut b = self.balance.lock().unwrap();
        *b = (*b - dollars).max(0.0);
    }

    fn mode(&self) -> ModeParams {
        mode_params(&self.mode.lock().unwrap())
    }
    fn is_live(&self) -> bool {
        self.live.load(Ordering::Relaxed)
    }
    /// Whether a real order may go out: paper always, live once the account holds MIN_LIVE_BALANCE.
    fn funded(&self) -> bool {
        !self.is_live() || *self.balance.lock().unwrap() >= MIN_LIVE_BALANCE
    }
    fn mode_label(&self) -> String {
        format!("{}-{}", if self.is_live() { "LIVE" } else { "PAPER" }, self.mode().name)
    }
    /// Drops the bot to paper once the live run has lost the total limit. True when it just did.
    fn total_stop(&self, book: &TradeBook) -> bool {
        let lost = book.stop_pnl_total();
        if !self.is_live() || self.total_loss_limit <= 0.0 || lost > -self.total_loss_limit {
            return false;
        }
        self.live.store(false, Ordering::Relaxed);
        let msg = total_stop_message(lost, self.total_loss_limit);
        println!("[STOP] {}", msg);
        if let Some(s) = &self.supa {
            s.event(json!({ "kind": "status", "source": "bot", "mode": self.mode_label(), "live": false, "seconds_to_close": 0, "message": msg }));
        }
        true
    }
}

/// The status line the HUD shows once the total loss stop has tripped; /kalshirust matches its start.
fn total_stop_message(lost: f64, limit: f64) -> String {
    format!(
        "Live trading stopped: the live run lost ${:.2}, past the ${:.0} limit. Recording paper trades only until trades.jsonl is archived and the bot restarted.",
        -lost, limit
    )
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenvy::dotenv().ok();
    dotenvy::from_filename(".env.local").ok();
    env_logger::init();
    println!("[+] KALSHIRUST starting: Kalshi 15m BTC engine + market sniper");
    let min_strike_cushion_usd = load_min_strike_cushion_usd();
    println!("[+] late-window strike cushion guard: ${:.2} (MIN_STRIKE_CUSHION_USD)", min_strike_cushion_usd);

    let env_type = env::var("KALSHI_ENVIRONMENT").unwrap_or_else(|_| "demo".to_string());
    let (rest_base, ws_host): (&'static str, &'static str) = if env_type == "production" {
        ("https://api.elections.kalshi.com/trade-api/v2", "api.elections.kalshi.com")
    } else {
        ("https://demo-api.kalshi.co/trade-api/v2", "demo-api.kalshi.co")
    };
    println!("[+] Kalshi environment: {}", env_type);

    let client = reqwest::Client::builder().timeout(Duration::from_secs(20)).tcp_nodelay(true).build()?;
    let api_key_id = env::var("KALSHI_API_KEY_ID")?;
    let pem_path = env::var("KALSHI_PRIVATE_KEY_PATH")?;
    let mut live = env::var("LIVE_TRADING").map(|v| v.eq_ignore_ascii_case("true")).unwrap_or(false);
    let mut bankroll: f64 = env::var("BANKROLL_DOLLARS").ok().and_then(|v| v.parse().ok()).unwrap_or(100.0);
    let daily_loss_limit: f64 = env::var("DAILY_LOSS_LIMIT_DOLLARS").ok().and_then(|v| v.parse().ok()).unwrap_or(30.0);
    let stake_fraction: f64 = env::var("STAKE_FRACTION").ok().and_then(|v| v.parse().ok()).unwrap_or(STAKE_FRACTION_DEFAULT);
    let comeback_kelly: f64 = env::var("COMEBACK_KELLY").ok().and_then(|v| v.parse().ok()).unwrap_or(COMEBACK_KELLY_DEFAULT);
    let total_loss_limit: f64 = env::var("TOTAL_LOSS_LIMIT_DOLLARS").ok().and_then(|v| v.parse().ok()).unwrap_or(TOTAL_LOSS_LIMIT_DEFAULT);
    let supa = Supa::from_env(&client);
    if supa.is_none() {
        eprintln!("[!] Supabase not configured (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY): HUD will not update.");
    }
    // The trade limit ends a paper run. A live bot stops on STOP, the daily loss limit or the total loss limit.
    let bot_limit: usize = if live { usize::MAX } else { env::var("PAPER_TRADE_LIMIT").ok().and_then(|v| v.parse().ok()).unwrap_or(96) };
    let sniper_limit: usize = env::var("SNIPE_TRADE_LIMIT").ok().and_then(|v| v.parse().ok()).unwrap_or(20);
    let book = TradeBook::load("trades.jsonl", bot_limit, sniper_limit);
    if live && total_loss_limit > 0.0 && book.live_pnl_total() <= -total_loss_limit {
        let msg = total_stop_message(book.live_pnl_total(), total_loss_limit);
        println!("[STOP] {}", msg);
        if let Some(s) = &supa {
            s.event(json!({ "kind": "status", "source": "bot", "mode": "PAPER-NORMAL", "live": false, "seconds_to_close": 0, "message": msg }));
        }
        live = false;
    }
    let mut balance = 0.0;
    if live {
        // An empty account never falls back to paper, which the HUD would read as live. The engine still runs and
        // scores the paper ideas; no real order goes out until the balance reads MIN_LIVE_BALANCE (Ctx::funded),
        // checked again at every window.
        match kalshi_balance(&client, rest_base, &api_key_id, &pem_path).await {
            Ok(bal) if bal >= MIN_LIVE_BALANCE => {
                println!(
                    "[LIVE] Kalshi balance ${:.2} | daily loss stop ${:.0} | total loss stop ${:.0} (${:+.2} so far) | stake {:.0}% of the balance, ${:.2} max",
                    bal, daily_loss_limit, total_loss_limit, book.live_pnl_total(), stake_fraction * 100.0, mode_params(&env::var("MODE").unwrap_or_else(|_| "NORMAL".into()).to_uppercase()).max_order_dollars
                );
                bankroll = bankroll.min(bal);
                balance = bal;
            }
            Ok(bal) => {
                balance = bal;
                let msg = waiting_message(bal);
                println!("[LIVE] {}", msg);
                if let Some(s) = &supa {
                    s.event(json!({ "kind": "status", "source": "bot", "mode": "NORMAL", "live": true, "seconds_to_close": 0, "message": msg }));
                }
            }
            Err(e) => eprintln!("[!] Could not read the Kalshi balance ({}): no live order until it reads ${:.0} or more", e, MIN_LIVE_BALANCE),
        }
    }
    let initial_mode = env::var("MODE").unwrap_or_else(|_| "NORMAL".into()).to_uppercase();
    let strikes = match recent_strikes(&client, rest_base).await {
        Ok(v) => {
            let mut st = Strikes::default();
            for (t, k) in v {
                st.push(t, k);
            }
            println!("[+] Hour trend: {} recent window strikes loaded", st.0.len());
            st
        }
        Err(e) => {
            eprintln!("[!] Could not load recent strikes ({}): the first hour's sharp-rise checks have no trend and will not trade", e);
            Strikes::default()
        }
    };

    let ctx = Arc::new(Ctx {
        client: client.clone(),
        rest_base,
        ws_host,
        live: AtomicBool::new(live),
        api_key_id,
        pem_path,
        supa,
        vol: vol::shared(),
        mode: Arc::new(std::sync::Mutex::new(initial_mode)),
        book: Arc::new(Mutex::new(book)),
        momentum_weight: env::var("MOMENTUM_WEIGHT").ok().and_then(|v| v.parse().ok()).unwrap_or(0.3),
        model_weight: env::var("MODEL_WEIGHT").ok().and_then(|v| v.parse().ok()).unwrap_or(0.15),
        brti: settle::shared(),
        settle_noise_dollars: env::var("SETTLE_NOISE_DOLLARS").ok().and_then(|v| v.parse().ok()).unwrap_or(4.0),
        analytics_veto: env::var("ANALYTICS_VETO").map(|v| !v.eq_ignore_ascii_case("false")).unwrap_or(true),
        bankroll_dollars: bankroll,
        daily_loss_limit,
        total_loss_limit,
        stake_fraction,
        comeback_kelly,
        sim_bankroll: env::var("SIM_BANKROLL_DOLLARS").ok().and_then(|v| v.parse().ok()).unwrap_or(SIM_BANKROLL_DEFAULT),
        sim_daily_loss_limit: env::var("SIM_DAILY_LOSS_LIMIT_DOLLARS").ok().and_then(|v| v.parse().ok()).unwrap_or(SIM_DAILY_LOSS_LIMIT_DEFAULT),
        balance: std::sync::Mutex::new(balance),
        strikes: std::sync::Mutex::new(strikes),
        chop: std::sync::Mutex::new(ChopHistory::new()),
        gauge: std::sync::Mutex::new(None),
        topup: topup::TopUp::from_env(),
        quote: std::sync::Mutex::new(None),
        learner: std::sync::Mutex::new(online::Learner::load(LEARNER_FILE)),
        analog: std::sync::Mutex::new(analog::AnalogBook::load(ANALOG_FILE)),
        learn: Default::default(),
        maker: maker_loop::MakerConfig::from_env(),
        maker_feeds: std::sync::Mutex::new(None),
        viewers: Default::default(),
    });
    match &ctx.maker {
        Some(m) => println!("[MAKER] On: real-money entries rest post-only bids up to {}c, {}c under the ask, cushion max(${:.0}, {:.1} x 1-min sigma x sqrt(min left)), lockout {:.0}s, feed age {} ms, requote debounce {} ms", m.max_entry_cents, m.bid_offset_cents, m.min_cushion_dollars, m.vol_multiplier, m.final_lockout_secs, m.max_feed_age_ms, m.requote_debounce_ms),
        None => println!("[MAKER] Off (USE_MAKER_LOOP): real-money entries buy at the ask, immediate-or-cancel"),
    }
    match &ctx.topup {
        Some(t) if t.sweep => println!("[TOPUP] On: sweep everything on exchange {} to exchange {} at every window; {} (${:.2} moved today)", topup::MAIN_EXCHANGE_INDEX, BTC_EXCHANGE_INDEX, t.cap_label(), topup::moved_today(topup::LEDGER)),
        Some(t) if t.add > 0.0 => println!("[TOPUP] On: when exchange {} holds under ${:.2}, move ${:.2} from exchange {}; {} (${:.2} moved today)", BTC_EXCHANGE_INDEX, t.floor, t.add, topup::MAIN_EXCHANGE_INDEX, t.cap_label(), topup::moved_today(topup::LEDGER)),
        Some(t) => println!("[TOPUP] On: when exchange {} holds under ${:.2}, move up to ${:.2} from exchange {} to fill it to ${:.2}; {} (${:.2} moved today)", BTC_EXCHANGE_INDEX, t.floor, t.target, topup::MAIN_EXCHANGE_INDEX, t.target, t.cap_label(), topup::moved_today(topup::LEDGER)),
        None => println!("[TOPUP] Off (AUTO_TOPUP, TOPUP_FLOOR_DOLLARS, TOPUP_TARGET_DOLLARS or TOPUP_ADD_DOLLARS, TOPUP_DAILY_CAP_DOLLARS, TOPUP_SWEEP)"),
    }
    if let Some(r) = env::var("COMBO_RESERVE_DOLLARS").ok().and_then(|v| v.parse::<f64>().ok()).filter(|r| *r > 0.0) {
        println!("[TOPUP] Combo reserve: keep exchange {} at ${:.2}, from exchange {} first, then exchange {} down to ${:.2}", topup::COMBO_EXCHANGE_INDEX, r, topup::MAIN_EXCHANGE_INDEX, BTC_EXCHANGE_INDEX, topup::BTC_KEEP);
    }
    if let Some(h) = env::var("TOPUP_DAILY_UTC_HOUR").ok().and_then(|v| v.parse::<i64>().ok()).filter(|h| (0..24).contains(h)) {
        println!("[TOPUP] Daily sweep: everything on exchange {} moves to exchange {} once a day, at the first window start from {:02}:00 UTC", topup::MAIN_EXCHANGE_INDEX, BTC_EXCHANGE_INDEX, h);
    }
    // TOPUP_WATCH_SECS (0 = off) checks exchange 0 that often while live, so a deposit is swept within about that long
    // instead of waiting for the hourly check (Dec 25, the owner: "whenever i deposit money and it goes to exchange 0,
    // automatically send it to exchange 2"). The first WATCH_SKIP_SECS of each 15 minute window are left to the
    // window-start check, since Kalshi refuses balance reads then (429).
    let watch: u64 = env::var("TOPUP_WATCH_SECS").ok().and_then(|v| v.parse().ok()).unwrap_or(0);
    if watch > 0 && ctx.topup.as_ref().map_or(false, |t| t.sweep) {
        println!("[TOPUP] Deposit watch: exchange {} is checked every {} s while live, outside the first {} s of a window", topup::MAIN_EXCHANGE_INDEX, watch, topup::WATCH_SKIP_SECS);
        let c = ctx.clone();
        tokio::spawn(async move {
            loop {
                sleep(Duration::from_secs(watch)).await;
                if c.is_live() && topup::watch_ok(chrono::Utc::now().timestamp()) {
                    auto_topup_deposit(&c).await;
                }
            }
        });
    }

    {
        let b = ctx.book.lock().await;
        let m = ctx.mode();
        println!(
            "[+] {} | mode {} (${:.0} max, {:.1}c min edge, {} bet/window, early engine {}, settlement engine {}) | 15m trades {}/{} logged, sniper {}/{}, {} pending",
            if live { "LIVE TRADING" } else { "PAPER" },
            m.name, m.max_order_dollars, m.min_edge_cents, m.bets_per_window,
            if m.early_engine { format!("{}-{}s before close", m.min_secs_left as i64, m.max_secs_left as i64) } else { "off".to_string() },
            if m.settle_trades == 0 { "logging only".to_string() } else { format!("first trade needs P(win) >= {:.0}% on >= {} known prints", m.settle_min_pwin * 100.0, m.settle_min_known) },
            b.count_source("bot"), bot_limit, b.count_source("sniper"), sniper_limit, b.pending()
        );
    }

    println!("[+] Analytics engine: {}", if ctx.analytics_veto { "must agree before any settlement trade" } else { "logging only" });
    let rules = SHARP_RULES.iter().map(|(rise, lo, hi)| format!("{:.0}c+ into {:.0}-{:.0}c", rise * 100.0, lo * 100.0, hi * 100.0)).collect::<Vec<_>>().join(", ");
    println!("[+] Sharp-rise rules: {} over the prior {} s, checked with {:?} s left, only with BTC's move over the prior {} min and only while that move is under {:.1}% of the strike", rules, SHARP_LOOKBACK_SECS, SHARP_CHECKS_SECS_LEFT, TREND_SECS / 60, TREND_MAX_MOVE * 100.0);

    println!("[LEARN] up/down model: {}", ctx.learner.lock().unwrap().summary());
    ext::spawn();
    spawn_breaker_monitor(ctx.clone());

    // One row per second of every feed into kalshirust_ticks_1s, sent in 30 s batches, kept TICKS_KEEP_DAYS; no rule
    // reads it.
    if let Some(supa) = ctx.supa.clone() {
        let c = ctx.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(1));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut rows: Vec<serde_json::Value> = Vec::new();
            let mut done = chrono::Utc::now().timestamp() - 1;
            let mut pruned = 0i64;
            let mut failures = 0u32;
            let mut shadow = regime_shadow_from_env();
            loop {
                tick.tick().await;
                let now = chrono::Utc::now().timestamp();
                for s in (done + 1).max(now - 5)..now {
                    let row = tick_second(&c, s);
                    if let Some(sh) = shadow.as_mut() {
                        for line in sh.on_json(&row) {
                            println!("[REGIME-SHADOW] {}", line);
                        }
                    }
                    rows.push(row);
                }
                done = done.max(now - 1);
                if rows.len() >= TICKS_BATCH {
                    if rows.len() > 600 {
                        rows.drain(..rows.len() - 600);
                    }
                    match supa.insert_into(TICKS_TABLE, &rows, true).await {
                        Ok(()) => rows.clear(),
                        Err(e) => {
                            failures += 1;
                            if failures % 20 == 1 {
                                eprintln!("[!] {} insert ({} rows held): {}", TICKS_TABLE, rows.len(), e);
                            }
                        }
                    }
                }
                if now - pruned >= 3600 {
                    pruned = now;
                    if let Some(cut) = chrono::DateTime::from_timestamp(now - TICKS_KEEP_DAYS * 86_400, 0) {
                        if let Err(e) = supa.delete_before(TICKS_TABLE, &cut.to_rfc3339()).await {
                            eprintln!("[!] {} prune: {}", TICKS_TABLE, e);
                        }
                    }
                }
            }
        });
    }

    // Coinbase spot: feeds both the watch channel and the tick-vol estimator.
    let (spot_tx, spot_rx) = tokio::sync::watch::channel(0.0_f64);
    {
        let vol = ctx.vol.clone();
        let brti = ctx.brti.clone();
        tokio::spawn(async move {
            loop {
                if let Ok((stream, _)) = connect_async("wss://ws-feed.exchange.coinbase.com").await {
                    let (mut w, mut r) = stream.split();
                    let sub = json!({ "type": "subscribe", "product_ids": ["BTC-USD"], "channels": ["ticker"] });
                    if w.send(Message::Text(sub.to_string())).await.is_ok() {
                        // A half-open socket used to freeze the price silently; 10 s without a message reconnects.
                        while let Ok(Some(Ok(Message::Text(txt)))) = tokio::time::timeout(Duration::from_secs(10), r.next()).await {
                            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                                let f = |k: &str| v[k].as_str().and_then(|s| s.parse::<f64>().ok());
                                if let Some(p) = f("price") {
                                    let _ = spot_tx.send(p);
                                    SPOT_AT_MS.store(chrono::Utc::now().timestamp_millis(), Ordering::Relaxed);
                                    {
                                        let mut vs = vol.lock().unwrap();
                                        let now = chrono::Utc::now().timestamp();
                                        vs.push_tick(now, p);
                                        vs.push_flow(now, v["side"].as_str().unwrap_or(""), f("last_size").unwrap_or(0.0), f("best_bid_size").zip(f("best_ask_size")));
                                    }
                                    // Mid of the top of book is the index-like price; the
                                    // exchange timestamp keeps the basis aligned to BRTI's clock.
                                    let mid = match (f("best_bid"), f("best_ask")) {
                                        (Some(b), Some(a)) => (a + b) / 2.0,
                                        _ => p,
                                    };
                                    let ts_ms = v["time"].as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp_millis())
                                        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
                                    brti.lock().unwrap().push_coinbase(ts_ms, mid);
                                }
                            }
                        }
                    }
                }
                sleep(Duration::from_secs(5)).await;
            }
        });
    }

    // A kept connection to Kalshi for the next order (KALSHI_WARM).
    {
        let c = ctx.clone();
        tokio::spawn(async move {
            loop {
                sleep(KALSHI_WARM).await;
                let _ = c.client.get(format!("{}/exchange/status", c.rest_base)).send().await;
            }
        });
    }

    // BRTI: Kalshi republishes the index's last 60 one-second prints every second.
    {
        let c = ctx.clone();
        tokio::spawn(async move {
            let mut announced = false;
            let mut tick = tokio::time::interval(Duration::from_secs(1));
            loop {
                tick.tick().await;
                match settle::poll(&c.client, &c.brti).await {
                    Ok(()) => {
                        BRTI_RX_MS.store(chrono::Utc::now().timestamp_millis(), Ordering::Relaxed);
                        if !announced {
                            let b = c.brti.lock().unwrap();
                            println!("[BRTI] feed live: index {:.2} | 60s avg {:.2} | as of {}s ago", b.raw.last().copied().unwrap_or(0.0), b.rolling.last().copied().unwrap_or(0.0),
                                chrono::Utc::now().timestamp() - b.as_of);
                            announced = true;
                        }
                    }
                    Err(e) => {
                        let mut b = c.brti.lock().unwrap();
                        b.failures += 1;
                        if b.failures % 30 == 1 {
                            eprintln!("[!] BRTI feed: {}", e);
                        }
                    }
                }
            }
        });
    }

    // Candle vol: refreshed every 5 minutes.
    {
        let c = ctx.clone();
        tokio::spawn(async move {
            let mut minutes_seeded = false;
            loop {
                if !minutes_seeded {
                    match vol::fetch_minute_closes(&c.client).await {
                        Ok(rows) => {
                            let mut v = c.vol.lock().unwrap();
                            v.seed_minutes(&rows);
                            minutes_seeded = true;
                            println!("[VOL] one-minute closes loaded for the chart rule: sigma {:.4}% a minute", v.sigma_per_sec(chrono::Utc::now().timestamp()).unwrap_or(0.0) * 60f64.sqrt() * 100.0);
                        }
                        Err(e) => eprintln!("[!] Minute candle fetch failed: {}", e),
                    }
                }
                match vol::fetch_candle_sigma_15m(&c.client).await {
                    Ok(s) => {
                        c.vol.lock().unwrap().set_candle_sigma(s);
                        println!("[VOL] 15m realized sigma from candles: {:.4}% ({:.2}% over 1h)", s * 100.0, s * 2.0 * 100.0);
                    }
                    Err(e) => eprintln!("[!] Candle vol fetch failed: {}", e),
                }
                sleep(Duration::from_secs(300)).await;
            }
        });
    }

    if let Some(s) = &ctx.supa {
        tokio::spawn(s.watch(ctx.viewers.clone()));
        tokio::spawn(hud_chop_loop(s.clone()));
    }

    if let Some(s) = ctx.supa.clone().filter(|_| SITE_ORDERS_ON || CASHOUT_ORDERS_ON) {
        tokio::spawn(manual_orders_loop(ctx.clone(), s, spot_rx.clone()));
    }

    // Mode: the HUD's RISK / SAFE button writes kalshirust_config; poll it every 2 s, heartbeat every 10 s.
    if let Some(s) = ctx.supa.clone() {
        let c = ctx.clone();
        // Startup stamp for the HUD's uptime and trades-since-start readout.
        s.patch_config(json!({
            "bot_started_at": chrono::Utc::now().to_rfc3339(),
            "host_name": host_label(),
            "host_status": "running",
            "host_seen_at": chrono::Utc::now().to_rfc3339(),
        }));
        tokio::spawn(async move {
            let mut beat = 0u32;
            loop {
                if let Some(m) = s.mode().await {
                    let m = m.to_uppercase();
                    let mut cur = c.mode.lock().unwrap();
                    if *cur != m {
                        println!("[MODE] {} -> {} (from HUD)", *cur, m);
                        *cur = m;
                    }
                }
                if let Some(set) = s.flat_dollars().await {
                    let cents = set.map_or(0, |d| (d * 100.0).round() as i64);
                    if HUD_FLAT_CENTS.swap(cents, Ordering::Relaxed) != cents {
                        println!("[STAKE] real bet size {} (from HUD)", if cents > 0 { format!("${:.2} flat", cents as f64 / 100.0) } else { "back to the default".to_string() });
                    }
                }
                // Heartbeat for the HUD's RUN / STOP control: this host, this bot, alive now.
                if beat % 5 == 0 {
                    s.patch_config(json!({
                        "host_name": host_label(),
                        "host_status": "running",
                        "host_seen_at": chrono::Utc::now().to_rfc3339(),
                    }));
                }
                beat = beat.wrapping_add(1);
                sleep(Duration::from_secs(2)).await;
            }
        });
    }

    // Exchange check: Kalshi's fills and settlements against the book, live only.
    if ctx.is_live() {
        let c = ctx.clone();
        tokio::spawn(async move { reconcile_loop(c).await });
        let c = ctx.clone();
        tokio::spawn(async move { app_fills_loop(c).await });
    }

    // Gold's 15-minute market: quotes and results on paper, no orders (gold.rs).
    tokio::spawn(gold::run(ctx.client.clone(), rest_base));

    // Paper combos across every 15-minute crypto and metals market, priced by quotes that are never accepted (combo.rs).
    if let Some(cfg) = combo::Config::from_env() {
        tokio::spawn(combo::run(ctx.client.clone(), rest_base, ctx.api_key_id.clone(), ctx.pem_path.clone(), ctx.supa.clone(), cfg));
    }

    // UFC picks from mma-ai.net, off unless UFC_COPY=true. Paper unless UFC_LIVE=true on a live bot.
    if env::var("UFC_COPY").map(|v| v.eq_ignore_ascii_case("true")).unwrap_or(false) {
        let c = ctx.clone();
        tokio::spawn(async move { ufc_loop(c).await });
    }

    // Sniper: every 60 s, paper only.
    {
        let c = ctx.clone();
        let rx = spot_rx.clone();
        tokio::spawn(async move {
            let cfg = ScanConfig::from_env();
            let mut series = scanner::SeriesCache::default();
            sleep(Duration::from_secs(15)).await;
            loop {
                let spot = *rx.borrow();
                let mode = c.mode().name;
                scanner::scan(&c.client, c.rest_base, &c.vol, spot, c.supa.as_ref(), &c.book, &cfg, &mut series, &mode, false).await;
                sleep(Duration::from_secs(60)).await;
            }
        });
    }

    // Dec 16, the owner saw results a window late: the main loop settles once per window, right as it ends, and when
    // Kalshi has not posted the result yet (or the lookup draws a 429) the trades wait a whole window. Retry every 20 s.
    {
        let c = ctx.clone();
        tokio::spawn(async move {
            loop {
                sleep(Duration::from_secs(20)).await;
                let mut b = c.book.lock().await;
                if b.has_unsettled_past_close() {
                    b.settle(&c.client, c.rest_base, c.supa.as_ref()).await;
                }
            }
        });
    }

    let mut spot_rx = spot_rx;
    let mut windows_seen: Vec<String> = Vec::new();
    let mut last_settled = usize::MAX;
    let mut balance_read_for: Option<String> = None;
    let mut balance_tried: Option<Instant> = None;
    let mut settle_tried: Option<Instant> = None;
    let mut told_no_strike: Option<i64> = None;
    let mut preview = Preview::default();
    loop {
        {
            let mut b = ctx.book.lock().await;
            // Not in a window's first seconds, when no result is out and the lookups would hold up finding the next market.
            if chrono::Utc::now().timestamp().rem_euclid(WINDOW_SECS) >= SETTLE_AFTER_SECS && settle_tried.map_or(true, |t: Instant| t.elapsed() >= DISCOVERY_WAIT) {
                b.settle(&ctx.client, ctx.rest_base, ctx.supa.as_ref()).await;
                settle_tried = Some(Instant::now());
            }
            if !windows_seen.is_empty() && b.settled_bot_count() != last_settled {
                last_settled = b.settled_bot_count();
                let mut traded = 0usize;
                let mut net = 0.0;
                let mut pending = 0usize;
                for w in &windows_seen {
                    let (n, pnl) = b.window_pnl(w);
                    if n > 0 {
                        traded += 1;
                    }
                    match pnl {
                        Some(p) => net += p,
                        None if n > 0 => pending += 1,
                        None => {}
                    }
                }
                let per = net / windows_seen.len() as f64;
                println!(
                    "[WINDOWS] {} observed | {} traded | {} with trades pending | net ${:+.2} | ${:+.2} per window | ${:+.2} per day at 96 windows | target ${:.0}/window ({})",
                    windows_seen.len(), traded, pending, net, per, per * 96.0,
                    if ctx.mode().name == "RISK" { 3.0 } else { 1.0 }, ctx.mode().name
                );
            }
            if b.is_done() {
                b.print_summary();
                println!("[+] {} settled 15m trades and nothing pending. Exiting.", b.bot_limit());
                return Ok(());
            }
            if !b.can_record("bot") {
                println!("[*] 15m trade limit reached; waiting for {} trade(s) to settle...", b.pending());
                drop(b);
                sleep(Duration::from_secs(30)).await;
                continue;
            }
        }

        match discover_active_kxbtc15m(&ctx.client, ctx.rest_base).await {
            Ok(Some(ActiveMarket { ticker, strike: Some(strike), close_ts })) => {
                println!("[+] Active 15m contract: {} | strike ${:.2} | closes in {}s", ticker, strike, close_ts - chrono::Utc::now().timestamp());
                if !windows_seen.contains(&ticker) && close_ts > chrono::Utc::now().timestamp() {
                    windows_seen.push(ticker.clone());
                }
                ctx.strikes.lock().unwrap().push(close_ts, strike);
                // Once a window, not once a pass: at a window's end this loop turns every 3 s until the next market
                // opens, and reading the balance each time drew 429s from Kalshi (27 in 25 minutes on Dec 8).
                let due = balance_read_for.as_deref() != Some(ticker.as_str()) && balance_tried.map_or(true, |t: Instant| t.elapsed() >= BALANCE_RETRY);
                if ctx.is_live() && due {
                    balance_tried = Some(Instant::now());
                    auto_topup(&ctx).await;
                    match kalshi_balance(&ctx.client, ctx.rest_base, &ctx.api_key_id, &ctx.pem_path).await {
                        Ok(bal) => {
                            *ctx.balance.lock().unwrap() = bal;
                            balance_read_for = Some(ticker.clone());
                            // The last window's payout lands a minute or two after its close: read once more then.
                            let c = ctx.clone();
                            tokio::spawn(async move {
                                sleep(BALANCE_SECOND_READ).await;
                                if let Ok(bal) = kalshi_balance(&c.client, c.rest_base, &c.api_key_id, &c.pem_path).await {
                                    *c.balance.lock().unwrap() = bal;
                                }
                            });
                            if bal < MIN_LIVE_BALANCE {
                                let msg = waiting_message(bal);
                                println!("[LIVE] {}", msg);
                                if let Some(s) = &ctx.supa {
                                    s.event(json!({ "kind": "status", "source": "bot", "mode": ctx.mode_label(), "live": true, "seconds_to_close": 0, "message": msg }));
                                }
                            }
                        }
                        Err(e) => {
                            // A window's start is when settlements, discovery and the exchange check all call Kalshi,
                            // so one refused read is common: try again through the window until one lands.
                            println!("[LIVE] Could not refresh the balance ({}); sizing on ${:.2}, trying again", e, *ctx.balance.lock().unwrap());
                            balance_read_for = Some(ticker.clone());
                            let c = ctx.clone();
                            tokio::spawn(async move {
                                for wait in [5u64, 10, 20, 40, 80] {
                                    sleep(Duration::from_secs(wait)).await;
                                    if let Ok(bal) = kalshi_balance(&c.client, c.rest_base, &c.api_key_id, &c.pem_path).await {
                                        *c.balance.lock().unwrap() = bal;
                                        println!("[LIVE] Balance read on a later try: ${:.2}", bal);
                                        break;
                                    }
                                }
                            });
                        }
                    }
                    let b = ctx.book.lock().await;
                    if !ctx.total_stop(&b) && b.daily_stopped(ctx.daily_loss_limit) {
                        println!("[STOP] Daily loss limit ${:.0} reached (${:+.2} realized today). No new live trades until 00:00 UTC.", ctx.daily_loss_limit, b.stop_pnl_today());
                    }
                }
                if let Err(e) = run_window(&ctx, ticker, strike, close_ts, &mut spot_rx, min_strike_cushion_usd).await {
                    eprintln!("[!] WebSocket stream error: {}. Reconnecting in 3s...", e);
                    if let Some(s) = &ctx.supa {
                        s.event(json!({ "kind": "error", "mode": ctx.mode_label(), "live": ctx.is_live(), "message": format!("ws: {}", e) }));
                    }
                    sleep(DISCOVERY_WAIT).await;
                }
                continue;
            }
            Ok(found) => {
                let now = chrono::Utc::now().timestamp();
                let into = now.rem_euclid(WINDOW_SECS);
                let close_ts = found.as_ref().map_or(now - into + WINDOW_SECS, |m| m.close_ts);
                if told_no_strike != Some(close_ts) {
                    told_no_strike = Some(close_ts);
                    println!("[*] No official strike yet for the window closing {}. Retrying...", clock_utc(close_ts));
                }
                if found.is_some() || into < PREVIEW_SECS {
                    preview.run(&ctx, found.as_ref().map(|m| m.ticker.as_str()), close_ts, &spot_rx, discovery_wait(now)).await;
                    continue;
                }
            }
            Err(e) => eprintln!("[!] REST discovery error: {}", e),
        }
        sleep(discovery_wait(chrono::Utc::now().timestamp())).await;
    }
}

const WINDOW_SECS: i64 = 900;
const DISCOVERY_WAIT: Duration = Duration::from_secs(3);
const SETTLE_AFTER_SECS: i64 = 8;
/// With no market listed, the next strike's prediction is pushed this far into the window and no further.
const PREVIEW_SECS: i64 = 180;
/// Seconds between database writes of the live status, and of the status history.
const STATUS_DB_SECS: i64 = 5;

/// Kalshi lists the next market 10 to 40 s after the last one closes.
fn discovery_wait(now: i64) -> Duration {
    match now.rem_euclid(WINDOW_SECS) {
        0..=14 => Duration::from_millis(500),
        15..=59 => Duration::from_secs(1),
        _ => DISCOVERY_WAIT,
    }
}

fn clock_utc(ts: i64) -> String {
    chrono::DateTime::from_timestamp(ts, 0).map_or(String::new(), |d| d.format("%H:%M UTC").to_string())
}

/// The strike Kalshi will post for the window opening at `open_ts`. For the HUD only: no rule reads it.
fn predicted_strike(ctx: &Ctx, now_ms: i64, open_ts: i64) -> Option<settle::StrikePrediction> {
    let candle = ctx.vol.lock().unwrap().sigma_15m().map_or(0.0, |s| s / 30.0);
    let b = ctx.brti.lock().unwrap();
    b.predict_strike(now_ms, open_ts, b.sigma_1s().unwrap_or(0.00005).max(candle))
}

/// A status row as the HUD gets it: stamped, with the settlement index, and the strike predicted for the window opening
/// at `open_ts`. The events table has none of these columns.
fn live_quote(ctx: &Ctx, st: &serde_json::Value, open_ts: i64) -> serde_json::Value {
    let now = chrono::Utc::now();
    let mut q = st.clone();
    q["created_at"] = json!(now.to_rfc3339());
    q["no_bid_cents"] = json!(q["yes_ask_cents"].as_i64().map(|a| 100 - a));
    {
        let b = ctx.brti.lock().unwrap();
        if b.fresh(now.timestamp()) {
            q["brti_last"] = json!(b.raw.last());
            q["brti_avg_60s"] = json!(b.rolling.last());
            q["brti_as_of_ms"] = json!(b.as_of * 1000);
        }
    }
    let predicted = predicted_strike(ctx, now.timestamp_millis(), open_ts);
    if let Some(p) = predicted {
        q["predicted_strike"] = json!((p.strike * 100.0).round() / 100.0);
        q["predicted_strike_sd"] = json!((p.sd * 100.0).round() / 100.0);
        q["predicted_close_time"] = json!(chrono::DateTime::from_timestamp(open_ts + WINDOW_SECS, 0).map(|d| d.to_rfc3339()));
    }
    if let Some(g) = ctx.gauge.lock().unwrap().clone().filter(|g| g["ticker"] == q["ticker"]) {
        q["gauge"] = g;
    }
    q["strike_source"] = if q["strike"].is_number() { json!("official") } else { json!(predicted.map(|_| "predicted")) };
    q
}

/// Pushes the window that has no official strike yet to the HUD, with `strike` null.
#[derive(Default)]
struct Preview {
    pushed_ms: i64,
    saved: i64,
}

impl Preview {
    async fn run(&mut self, ctx: &Ctx, ticker: Option<&str>, close_ts: i64, spot_rx: &tokio::sync::watch::Receiver<f64>, wait: Duration) {
        let until = Instant::now() + wait;
        loop {
            let now_ms = chrono::Utc::now().timestamp_millis();
            if let Some(s) = ctx.supa.as_ref().filter(|_| now_ms - self.pushed_ms >= ctx.viewers.push_gap_ms(now_ms)) {
                let now = now_ms / 1000;
                let spot = *spot_rx.borrow();
                let st = json!({
                    "kind": "status", "source": "bot", "mode": ctx.mode_label(), "live": ctx.is_live(),
                    "ticker": ticker, "close_time": chrono::DateTime::from_timestamp(close_ts, 0).map(|d| d.to_rfc3339()),
                    "seconds_to_close": close_ts - now, "spot": (spot > 0.0).then_some(spot), "strike": null,
                    "message": "waiting for Kalshi's official strike",
                });
                let quote = live_quote(ctx, &st, close_ts - WINDOW_SECS);
                if quote["predicted_strike"].is_number() {
                    self.pushed_ms = now_ms;
                    s.broadcast("kalshirust", "status", &quote);
                    if now - self.saved >= STATUS_DB_SECS {
                        s.patch_config(json!({ "live_status": quote }));
                        self.saved = now;
                    }
                }
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return;
            }
            sleep(left.min(Duration::from_millis(100))).await;
        }
    }
}

/// An open KXBTC15M market; `strike` is Kalshi's `floor_strike`, None until it is posted.
#[derive(Debug, Clone, PartialEq)]
struct ActiveMarket {
    ticker: String,
    strike: Option<f64>,
    close_ts: i64,
}

/// The window to trade from Kalshi's list of open KXBTC15M markets: the one closing soonest that has not closed yet.
/// Dec 17 08:00 UTC: Kalshi kept the 03:00 market listed as open past its close, and taking the first row made the bot
/// re-read that dead window for 1.5 hours (no signals, no results) until it was restarted.
fn pick_active_market(markets: &[serde_json::Value], now: i64) -> Option<ActiveMarket> {
    markets
        .iter()
        .filter_map(|m| {
            let ticker = m["ticker"].as_str().filter(|t| !t.is_empty())?.to_string();
            let strike = m["floor_strike"].as_f64().filter(|s| *s > 0.0);
            let close_ts = m["close_time"].as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp())?;
            (close_ts > now).then_some(ActiveMarket { ticker, strike, close_ts })
        })
        .min_by_key(|m| m.close_ts)
}

async fn discover_active_kxbtc15m(client: &reqwest::Client, rest_base: &str) -> Result<Option<ActiveMarket>, Box<dyn std::error::Error>> {
    let url = format!("{}/markets?series_ticker=KXBTC15M&status=open&limit=10", rest_base);
    let resp: serde_json::Value = client.get(&url).send().await?.json().await?;
    Ok(resp["markets"].as_array().and_then(|a| pick_active_market(a, chrono::Utc::now().timestamp())))
}

/// Kalshi's order book for the open window, from the `orderbook_delta` channel: the resting bids on each side, keyed by
/// price in hundredths of a cent. Dec 8: the ticker channel's quote was up to a second old (`book_age_ms` in the lag
/// log), so signals fired on asks that were gone: every real comeback order of the day got no fill at 2c over the
/// quoted ask, and one signal read "YES at 19c" with BTC already past the strike. The book is current to the message.
/// A gap in `seq` drops it back to the ticker quote until the next window's snapshot.
#[derive(Default)]
struct Book {
    yes: std::collections::BTreeMap<i64, f64>,
    no: std::collections::BTreeMap<i64, f64>,
    seq: Option<u64>,
    live: bool,
}

/// A level smaller than this many contracts is dust and does not make the quote.
const BOOK_MIN_QTY: f64 = 1.0;

impl Book {
    fn key(v: &serde_json::Value) -> Option<i64> {
        v.as_str().and_then(|s| s.parse::<f64>().ok()).map(|p| (p * 10_000.0).round() as i64)
    }

    fn levels(v: &serde_json::Value) -> std::collections::BTreeMap<i64, f64> {
        v.as_array()
            .map(|rows| rows.iter().filter_map(|r| Some((Self::key(&r[0])?, r[1].as_str()?.parse::<f64>().ok()?))).collect())
            .unwrap_or_default()
    }

    /// Applies one feed message; false when it is not an order book message.
    fn apply(&mut self, v: &serde_json::Value) -> bool {
        let m = &v["msg"];
        match v["type"].as_str() {
            Some("orderbook_snapshot") => {
                self.yes = Self::levels(&m["yes_dollars_fp"]);
                self.no = Self::levels(&m["no_dollars_fp"]);
                self.seq = v["seq"].as_u64();
                self.live = true;
                true
            }
            Some("orderbook_delta") => {
                let seq = v["seq"].as_u64();
                if seq.is_none() || seq != self.seq.map(|s| s + 1) {
                    self.live = false;
                }
                self.seq = seq;
                let delta = m["delta_fp"].as_str().and_then(|s| s.parse::<f64>().ok());
                match (Self::key(&m["price_dollars"]), delta, m["side"].as_str()) {
                    (Some(k), Some(d), Some(side @ ("yes" | "no"))) => {
                        let levels = if side == "yes" { &mut self.yes } else { &mut self.no };
                        let q = levels.entry(k).or_insert(0.0);
                        *q += d;
                        if *q < 1e-6 {
                            levels.remove(&k);
                        }
                    }
                    _ => self.live = false,
                }
                true
            }
            _ => false,
        }
    }

    fn best(levels: &std::collections::BTreeMap<i64, f64>) -> Option<i64> {
        levels.iter().rev().find(|(_, q)| **q >= BOOK_MIN_QTY).map(|(k, _)| *k)
    }

    /// Contracts resting within `cents` of the best bid on the YES side and on the NO side; None while not live.
    fn depth(&self, cents: i64) -> Option<(f64, f64)> {
        if !self.live {
            return None;
        }
        let near = |levels: &std::collections::BTreeMap<i64, f64>| {
            Self::best(levels).map_or(0.0, |top| levels.range(top - cents * 100..=top).map(|(_, q)| *q).sum())
        };
        Some((near(&self.yes), near(&self.no)))
    }

    /// The YES bid and ask in dollars, in whole cents rounded against the trader (bid down, ask up). The ask is what
    /// the best NO bid leaves. None while the book is not live or a side is empty at a tradable price.
    fn quote(&self) -> Option<(f64, f64)> {
        if !self.live {
            return None;
        }
        let bid = (Self::best(&self.yes)? as f64 / 100.0 + 1e-9).floor() / 100.0;
        let ask = ((10_000 - Self::best(&self.no)?) as f64 / 100.0 - 1e-9).ceil() / 100.0;
        (bid > 0.0 && ask < 1.0 && bid < ask).then_some((bid, ask))
    }
}

/// Dec 9, owner "a" to logging new data: order-flow features on each heartbeat, for a later test of whether they
/// predict the close better than Kalshi's price. No rule reads them.
const FEATURE_DEPTH_CENTS: i64 = 5;

/// Shadow-only regime model (Dec 21): loads `REGIME_CONFIG` (default `regime_config.json`) if present and valid, and
/// logs its predicted probability, TRADE_YES / TRADE_NO / SKIP and hypothetical PnL per window. It never places orders;
/// nothing reads its output. A missing or invalid file just leaves it off.
fn regime_shadow_from_env() -> Option<regime::Shadow> {
    let path = std::env::var("REGIME_CONFIG").unwrap_or_else(|_| "regime_config.json".into());
    if !std::path::Path::new(&path).exists() {
        return None;
    }
    match regime::RegimeConfig::load(&path) {
        Ok(cfg) => {
            println!("[REGIME-SHADOW] loaded {} ({} approved regimes), shadow only", cfg.model_id, cfg.approved_regimes.len());
            Some(regime::Shadow::new(cfg))
        }
        Err(e) => {
            eprintln!("[!] regime config rejected, shadow off: {}", e);
            None
        }
    }
}

const TICKS_TABLE: &str = "kalshirust_ticks_1s";
const TICKS_BATCH: usize = 30;
const TICKS_KEEP_DAYS: i64 = 60;

/// Second `s` of every feed: the window's Kalshi quote, the settlement index print, Coinbase, and the outside venues.
fn tick_second(ctx: &Ctx, s: i64) -> serde_json::Value {
    let mut m = serde_json::Map::new();
    if let Some(t) = chrono::DateTime::from_timestamp(s, 0) {
        m.insert("ts".into(), json!(t.to_rfc3339()));
    }
    {
        let v = ctx.vol.lock().unwrap();
        let (n, a) = v.flow_in(s);
        m.insert("cb_px".into(), json!(v.last_price()));
        m.insert("cb_net".into(), json!(n));
        m.insert("cb_vol".into(), json!(a));
        m.insert("cb_top_imb".into(), json!(v.top_imbalance()));
    }
    if let Some(q) = ctx.quote.lock().unwrap().as_ref().filter(|q| q.close_ts > s) {
        m.insert("ticker".into(), json!(q.ticker));
        m.insert("secs_left".into(), json!(q.close_ts - s));
        m.insert("strike".into(), json!(q.strike));
        m.insert("yes_bid".into(), json!(q.yes_bid));
        m.insert("yes_ask".into(), json!(q.yes_ask));
        if let Some([yt, nt, y5, n5]) = q.depth {
            m.insert("k_yes_top".into(), json!(yt));
            m.insert("k_no_top".into(), json!(nt));
            m.insert("k_yes_depth5".into(), json!(y5));
            m.insert("k_no_depth5".into(), json!(n5));
        }
    }
    {
        let b = ctx.brti.lock().unwrap();
        if b.fresh(s + 1) {
            m.insert("brti".into(), json!(b.raw.last()));
        }
    }
    ext::second_fields(s, &mut m);
    ext::tick_row(m)
}

fn with_learn_p(mut f: serde_json::Value, p: Option<f64>) -> serde_json::Value {
    if let Some(m) = f.as_object_mut() {
        m.insert("learn_p".into(), json!(p));
    }
    f
}

fn market_features(v: &vol::VolState, depth: Option<(f64, f64)>, now: i64) -> serde_json::Value {
    let (net30, vol30) = v.flow(now, 30);
    let (net60, vol60) = v.flow(now, 60);
    let (net300, vol300) = v.flow(now, 300);
    let mut out = json!({
        "cb_net30": net30, "cb_vol30": vol30, "cb_net60": net60, "cb_vol60": vol60, "cb_net300": net300, "cb_vol300": vol300,
        "cb_top_imb": v.top_imbalance(),
        "k_yes_depth5": depth.map(|d| d.0), "k_no_depth5": depth.map(|d| d.1),
    });
    if let Some(m) = out.as_object_mut() {
        ext::add_features(m);
    }
    out
}

fn price_field(msg: &serde_json::Value, dollars: &str, cents: &str) -> Option<f64> {
    msg[dollars]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .or_else(|| msg[cents].as_f64().map(|c| c / 100.0))
        .filter(|p| *p > 0.0 && *p < 1.0)
}

/// One 15-minute window. Two engines share the stream:
/// - early engine (entry window set by the mode): GBM + momentum forecast blended toward
///   the market, trades only on a fee-adjusted edge;
/// - settlement engine (final 90 s): the published 1-second BRTI prints make part of the
///   settlement average known, so the forecast is a calculation rather than a model.
async fn run_window(
    ctx: &Arc<Ctx>,
    ticker: String,
    strike: f64,
    close_ts: i64,
    spot_rx: &mut tokio::sync::watch::Receiver<f64>,
    min_strike_cushion_usd: f64,
) -> Result<(), Box<dyn std::error::Error>> {
    let ws_url = format!("wss://{}/trade-api/ws/v2", ctx.ws_host);
    let timestamp = chrono::Utc::now().timestamp_millis().to_string();
    let signature = sign_message(&ctx.pem_path, &format!("{}GET/trade-api/ws/v2", timestamp))?;
    let request = Request::builder()
        .method("GET")
        .uri(&ws_url)
        .header("Host", ctx.ws_host)
        .header("KALSHI-ACCESS-KEY", &ctx.api_key_id)
        .header("KALSHI-ACCESS-SIGNATURE", &signature)
        .header("KALSHI-ACCESS-TIMESTAMP", &timestamp)
        .header("Connection", "Upgrade")
        .header("Upgrade", "websocket")
        .header("Sec-WebSocket-Version", "13")
        .header("Sec-WebSocket-Key", tokio_tungstenite::tungstenite::handshake::client::generate_key())
        .body(())?;

    let (ws_stream, _) = connect_async(request).await?;
    let (mut write, mut read) = ws_stream.split();
    write
        .send(Message::Text(json!({ "id": 1, "cmd": "subscribe", "params": { "channels": ["ticker"], "market_tickers": [ticker] } }).to_string()))
        .await?;
    write
        .send(Message::Text(json!({ "id": 2, "cmd": "subscribe", "params": { "channels": ["fill"] } }).to_string()))
        .await?;
    write
        .send(Message::Text(json!({ "id": 3, "cmd": "subscribe", "params": { "channels": ["orderbook_delta"], "market_tickers": [ticker] } }).to_string()))
        .await?;
    ext::reset_kalshi();
    write
        .send(Message::Text(json!({ "id": 4, "cmd": "subscribe", "params": { "channels": ["trade"], "market_tickers": [ticker] } }).to_string()))
        .await?;
    let mut book = Book::default();
    let mut book_notes = 0u32;
    let mut spot_at = tokio::time::Instant::now();
    let maker_tx = ctx.maker.map(|_| {
        let (tick_tx, tick) = tokio::sync::watch::channel(maker_loop::MarketTick { spot: 0.0, brti_avg_60s: None, sigma_1m: None, at: spot_at });
        let (book_tx, book) = tokio::sync::watch::channel(maker_loop::OrderBookTop::default());
        *ctx.maker_feeds.lock().unwrap() = Some(MakerFeeds { ticker: ticker.clone(), tick, book, fills: Vec::new(), busy: Arc::new(AtomicBool::new(false)) });
        (tick_tx, book_tx)
    });

    let mut yes_ask: Option<f64> = None;
    let mut yes_bid: Option<f64> = None;
    let mut bets_early = 0usize;
    let mut bets_settle = 0usize;
    let mut last_settle_entry = 0i64;
    let mut window_side: Option<&'static str> = None;
    let mut live_spent: std::collections::HashMap<&'static str, f64> = std::collections::HashMap::new();
    let mut comeback_spent = 0.0_f64;
    let mut sim_window_side: Option<&'static str> = None;
    let mut sim_spent: std::collections::HashMap<&'static str, f64> = std::collections::HashMap::new();
    let mut sim_comeback_spent = 0.0_f64;
    let mut last_early_attempt = 0i64;
    let mut last_status = 0i64;
    let mut last_live_ms = 0i64;
    let mut last_print = 0i64;
    let mut calib: Vec<(i64, f64, f64, f64, Option<f64>)> = Vec::new();
    let mut engine = KxBtc15mEngine::new(strike, ctx.settle_noise_dollars);
    let mut engine_as_of = 0i64;
    let mut book_updated = Instant::now();
    let mut veto_logged = false;
    let mut sharp_next = 0usize;
    let mut fav_attempts = 0u32;
    let mut dip_done = false;
    let mut reversal_done = false;
    let mut chart_done = false;
    let mut gap_done = false;
    let mut squeeze_done = false;
    let mut analog_done = false;
    let mut dd_buys = 0u32;
    let mut dd_last = 0i64;
    let mut dip_rule_low: Option<f64> = None;
    let mut dip_rule_done = false;
    let mut analog_last = 0i64;
    let mut analog_vecs: Vec<[f64; 7]> = Vec::new();
    let mut learn_samples: Vec<online::Sample> = Vec::new();
    let mut learn_last = 0i64;
    let mut learn_buys = 0u32;
    let mut final_done = false;
    let mut brti_tracker = FinalMinuteBrtiTracker::new();
    let mut replay_ewma = fairvalue::Ewma::new(0.97);
    let mut replay_last = 0i64;
    let mut cushion_told = false;
    let mut learn_best = 0.0_f64;
    let mut learn_side: Option<Side> = None;
    let mut learn_last_buy = 0i64;
    let mut learn_live_tries = 0u32;
    let mut learn_live_last = 0i64;
    let mut learn_live_buys = 0u32;
    let mut learn_live_best = f64::MIN;
    let mut gap_live_done = false;
    let mut rebuy_done = false;
    let mut wait_sig: Option<(Side, f64, i64)> = None;
    let mut wait_done = false;
    let mut forecast_buys = 0u32;
    let mut forecast_last = 0i64;
    let mut forecast_cand: Option<(Side, i64, i64)> = None;
    let mut forecast_side: Option<Side> = None;
    let mut no_loss_done = false;
    let mut rebuy_low: Option<f64> = None;
    let mut learn_p: Option<f64> = None;
    let mut strike_side: Option<i8> = None;
    let mut strike_crosses = 0u32;
    let mut chop_told: Option<u32> = None;
    let (mut gauge_at, mut gauge_streak, mut gauge_streak_at, mut gauge_saved_at, mut gauge_final) = (0i64, 0u32, 0i64, 0i64, false);
    let mut gauge_peak: Option<serde_json::Value> = None;
    let mut quote_samples: VecDeque<(i64, f64, f64)> = VecDeque::new();
    if let Some(s) = &ctx.supa {
        let tune = fs::read_to_string(env::var("HERMES_TUNE_PATH").unwrap_or_else(|_| HERMES_TUNE_PATH.into())).ok();
        let notes = ctx.learn.lock().unwrap().notes(fs::read_to_string("adaptive.json").ok().as_deref(), tune.as_deref(), &rules_line());
        let read = |var: &str, path: &str| fs::read_to_string(env::var(var).unwrap_or_else(|_| path.into())).ok();
        let was: (String, String) = fs::read_to_string(HERMES_TOLD_PATH).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let mut told = was.clone();
        let mut from_hermes = hermes_rows(read("PULLBACK_TUNE_PATH", PULLBACK_TUNE_PATH).as_deref(), read("HERMES_FINDINGS_PATH", HERMES_FINDINGS_PATH).as_deref(), &mut told);
        if told != was {
            let _ = fs::write(HERMES_TOLD_PATH, json!(told).to_string());
        }
        let skips_was = fs::read_to_string(HERMES_SKIPS_TOLD_PATH).unwrap_or_default();
        let mut skips_told = skips_was.clone();
        from_hermes.extend(hermes_skip_row(read("HERMES_SKIPS_PATH", HERMES_SKIPS_PATH).as_deref(), chrono::Utc::now().timestamp(), &mut skips_told));
        if skips_told != skips_was {
            let _ = fs::write(HERMES_SKIPS_TOLD_PATH, &skips_told);
        }
        for mut note in notes.into_iter().chain(from_hermes) {
            note["mode"] = json!(ctx.mode_label());
            note["live"] = json!(ctx.is_live());
            s.event(note);
        }
    }
    let adaptive = load_adaptive(chrono::Utc::now().timestamp());
    if adaptive != Adaptive::default() {
        println!("[ADAPT] {} | tuner settings: early favourite {}, {}, skipping UTC hours {:?} | sharp rise {} | dip {} | chart {} | comeback {}", ticker, if adaptive.fav_enabled { "on" } else { "off" }, adaptive.fav_p_win.map_or("no measured win rate so it does not trade".to_string(), |p| format!("measured win rate at least {:.1}%", p * 100.0)), adaptive.fav_skip_hours, if adaptive.sharp_enabled { "on" } else { "off" }, if adaptive.dip_enabled { "on" } else { "off" }, if adaptive.chart_enabled { "on" } else { "off" }, if adaptive.comeback_enabled { "on" } else { "off" });
    }
    let mut last_fav_attempt = 0i64;
    let fav_filled = Arc::new(AtomicBool::new(false));
    let fav_wake = Arc::new(tokio::sync::Notify::new());
    let mut fav_resting: Option<(models::Edge, i64)> = None;
    let mut lag = LagLog::default();
    let probe_dollars: f64 = env::var("PROBE_DOLLARS").ok().and_then(|v| v.parse().ok()).unwrap_or(PROBE_DOLLARS_DEFAULT);
    let mut comeback_last: Option<i64> = None;
    let mut comeback_n: (u32, u32) = (0, 0);
    let mut comeback_paper_side: Option<Side> = None;
    let mut comeback8_last: Option<i64> = None;
    let mut comeback8_n: (u32, u32) = (0, 0);
    let mut comeback8_side: Option<Side> = None;
    let mut hermes_side: Option<Side> = None;
    let hermes = fs::read_to_string(env::var("HERMES_TUNE_PATH").unwrap_or_else(|_| HERMES_TUNE_PATH.into())).ok().and_then(|t| hermes_tune_from_json(&t));
    if let Some(t) = &hermes {
        println!("[HERMES] {} | rule (live with HERMES_LIVE), tune {}: {:.0}c+ of edge on asks {:.0}c to {:.0}c, {:.0}s to {:.0}s left, {} a side, skip above {:.2} of the hour's range, stake x{:.1} on a strong turn, turn {}, quiet hours {:?}", ticker, t.version, t.min_edge * 100.0, t.min_price * 100.0, t.max_price * 100.0, t.min_secs, t.max_secs, t.max_per_side, t.skip_range_pos, t.strong_mult, if t.need_turn { "needed" } else { "not needed" }, t.quiet_hours);
    }
    let ptune = fs::read_to_string(env::var("PULLBACK_TUNE_PATH").unwrap_or_else(|_| PULLBACK_TUNE_PATH.into())).ok().and_then(|t| pullback_tune_from_json(&t)).filter(|_| HERMES_PULLBACK_LIVE);
    if let Some(t) = &ptune {
        println!("[HERMES] {} | live pullback tune {}: BTC {:.2}% past the strike, asks up to {:.0}c, down to {:.0}s left", ticker, t.version, t.min_lead * 100.0, t.max_price * 100.0, t.min_secs);
    }
    let (lead_max_price, lead_min_secs, lead_min) = ptune.as_ref().map_or((LEADER_MAX_PRICE, LEADER_MIN_SECS_LEFT, LEADER_MIN_LEAD), |t| (t.max_price, t.min_secs, t.min_lead));
    let mut hermes_last: Option<i64> = None;
    let mut hermes_n: (u32, u32) = (0, 0);
    let mut crosses: (Option<bool>, u32) = (None, 0);
    let mut ideas: std::collections::HashMap<&'static str, (Option<i64>, f64, u32)> = std::collections::HashMap::new();
    let mut fitted_side: Option<Side> = None;
    let mut fav_paper: Option<(models::Edge, f64, i64, String)> = None;
    let mut mid_samples: VecDeque<(i64, f64)> = VecDeque::new();
    let mut falling_logged = false;
    let mut maker_logged = false;
    let mut calib_marks: Vec<i64> = vec![60, 45, 30, 15, 5];
    let mut tick = tokio::time::interval(EVAL_FALLBACK);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut last_eval = Instant::now().checked_sub(EVAL_MIN_GAP).unwrap_or_else(Instant::now);
    let mut eval_owed = false;
    let mut last_msg = Instant::now();
    {
        let mut analog_book = ctx.analog.lock().unwrap();
        if analog_book.maybe_reload() {
            println!("[ANALOG] {} | book reloaded from {}: points {} windows {}", ticker, ANALOG_FILE, analog_book.len(), analog_book.unique_windows());
        }
    }

    loop {
        if last_msg.elapsed() > KALSHI_WS_SILENCE {
            return Err(format!("no Kalshi message for {} s: reconnecting", KALSHI_WS_SILENCE.as_secs()).into());
        }
        let owed_at = tokio::time::Instant::from_std(last_eval + EVAL_MIN_GAP);
        let from_feed = tokio::select! {
            msg = read.next() => {
                last_msg = Instant::now();
                KALSHI_WS_RX_MS.store(chrono::Utc::now().timestamp_millis(), Ordering::Relaxed);
                match msg {
                    None => break,
                    Some(Err(e)) => return Err(e.into()),
                    Some(Ok(Message::Text(txt))) => {
                        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                            let is_ticker = v["type"].as_str() == Some("ticker");
                            if v["type"].as_str() == Some("fill") {
                                app_fills_wake().notify_one();
                            }
                            let was_live = book.live;
                            if is_ticker || book.apply(&v) {
                                book_updated = Instant::now();
                                if was_live && !book.live {
                                    println!("[BOOK] {} | the order book feed skipped a message; back on the ticker quote for this window", ticker);
                                }
                                if let Some((b, a)) = book.quote() {
                                    if is_ticker {
                                        if let Some(t) = price_field(&v["msg"], "yes_ask_dollars", "yes_ask").filter(|t| (t - a).abs() >= 0.02 && book_notes < 5) {
                                            book_notes += 1;
                                            println!("[BOOK] {} | the ticker says YES asks {:.0}c, the order book {:.0}c: trading on the book", ticker, t * 100.0, a * 100.0);
                                        }
                                    }
                                    yes_bid = Some(b);
                                    yes_ask = Some(a);
                                } else if is_ticker {
                                    let m = &v["msg"];
                                    if let Some(a) = price_field(m, "yes_ask_dollars", "yes_ask") { yes_ask = Some(a); }
                                    if let Some(b) = price_field(m, "yes_bid_dollars", "yes_bid") { yes_bid = Some(b); }
                                }
                                let depth = book.depth(0).zip(book.depth(FEATURE_DEPTH_CENTS)).map(|((yt, nt), (y5, n5))| [yt, nt, y5, n5]);
                                *ctx.quote.lock().unwrap() = Some(LiveQuote { ticker: ticker.clone(), strike, close_ts, yes_bid, yes_ask, at: book_updated, depth });
                                if let (Some((resting, until)), Some(bid), Some(ask)) = (fav_resting, yes_bid, yes_ask) {
                                    let now = chrono::Utc::now().timestamp();
                                    if now >= until || fav_filled.load(Ordering::Relaxed) {
                                        fav_resting = None;
                                    } else if fav_bid_is_stale(resting, fav_quote(bid, ask, (close_ts - now) as f64)) {
                                        println!("[LIVE] {} | quote moved to {:.0}c/{:.0}c, cancelling the resting bid at {:.0}c", ticker, bid * 100.0, ask * 100.0, resting.price * 100.0);
                                        fav_wake.notify_one();
                                        fav_resting = None;
                                        last_fav_attempt = now;
                                    }
                                }
                            } else if v["type"].as_str() == Some("trade") {
                                if v["msg"]["market_ticker"].as_str() == Some(ticker.as_str()) {
                                    ext::on_kalshi_trade(&v);
                                }
                            } else if v["type"].as_str() == Some("fill") && v["msg"]["market_ticker"].as_str().map_or(true, |t| t == ticker) {
                                fav_wake.notify_one();
                                if let (Some(f), Some(feeds)) = (maker_loop::fill_event_from_ws(&v), ctx.maker_feeds.lock().unwrap().as_mut()) {
                                    feeds.fills.retain(|tx| !tx.is_closed());
                                    for tx in &feeds.fills {
                                        if tx.try_send(f.clone()).is_err() {
                                            eprintln!("[!] {} | maker fill channel full: fill on {} left to the REST read", ticker, f.order_id);
                                        }
                                    }
                                }
                            }
                        }
                        true
                    }
                    Some(Ok(_)) => continue,
                }
            }
            _ = tick.tick() => false,
            _ = tokio::time::sleep_until(owed_at), if eval_owed => false,
            // Coinbase ticks drive the settlement engine: the book lags them by a second or more.
            changed = spot_rx.changed() => { if changed.is_err() { break; } spot_at = tokio::time::Instant::now(); true },
        };
        if let Some((tick_tx, book_tx)) = &maker_tx {
            let now_s = chrono::Utc::now().timestamp();
            let spot = *spot_rx.borrow();
            let sigma_1m = ctx.vol.lock().unwrap().sigma_per_sec_over(now_s, 60, 30).map(|s| s * 60f64.sqrt() * spot);
            let brti_avg_60s = { let b = ctx.brti.lock().unwrap(); b.rolling.last().copied().filter(|_| b.fresh(now_s)) };
            let _ = tick_tx.send(maker_loop::MarketTick { spot, brti_avg_60s, sigma_1m, at: spot_at });
            let top = maker_loop::OrderBookTop { yes_bid_cents: yes_bid.map(|b| (b * 100.0).round() as u32), yes_ask_cents: yes_ask.map(|a| (a * 100.0).round() as u32) };
            book_tx.send_if_modified(|b| if *b != top { *b = top; true } else { false });
        }

        let now = chrono::Utc::now().timestamp();
        let rem = (close_ts - now) as f64;
        if rem <= 0.0 {
            break;
        }
        if now > replay_last {
            replay_last = now;
            if let Some(rp) = replay::global() {
                let now_ms = chrono::Utc::now().timestamp_millis();
                let board = kalshi_btc_bot::spotfeeds::board();
                let proxy = board.proxy(now_ms, &fairvalue::DEFAULT_PROXY_LIMITS);
                if let Some(p) = &proxy {
                    replay_ewma.update(now, p.median);
                }
                let (known, brti_print) = {
                    let b = ctx.brti.lock().unwrap();
                    let n = b.raw.len() as i64;
                    let known: Vec<f64> = b.raw.iter().enumerate().filter(|(i, _)| { let ts = b.as_of - (n - 1 - *i as i64); ts > close_ts - 60 && ts <= close_ts }).map(|(_, p)| *p).collect();
                    (known, b.raw.last().copied())
                };
                let p_fair = proxy.as_ref().zip(replay_ewma.sigma()).map(|(p, sg)| fairvalue::asian_fair_yes(&known, rem, p.median, sg, strike));
                let mids: serde_json::Map<String, serde_json::Value> = board.snapshots(now_ms).iter().map(|e| (e.name.to_string(), json!(e.mid))).collect();
                rp.record("tick", now_ms, json!({
                    "ticker": ticker, "floor_strike": strike, "secs_left": rem, "exchange_mids": mids,
                    "proxy": proxy.as_ref().map(|p| p.median), "proxy_n": proxy.as_ref().map(|p| p.used.len()), "brti": brti_print,
                    "p_fair": p_fair, "p_market": yes_bid.zip(yes_ask).map(|(b, a)| (b + a) / 2.0),
                    "yes_bid": yes_bid, "yes_ask": yes_ask, "no_bid": yes_ask.map(|a| 1.0 - a), "no_ask": yes_bid.map(|b| 1.0 - b),
                    "breaker": breaker::tripped_reason(), "dropped": rp.dropped(),
                }));
            }
        }
        if let (Some(bid), Some(ask)) = (yes_bid, yes_ask) {
            let spot_now = *spot_rx.borrow();
            for event in lag.observe(Instant::now(), chrono::Utc::now().timestamp_millis(), &ticker, strike, rem, spot_now, bid, ask, book_updated.elapsed().as_millis()) {
                let _ = std::fs::OpenOptions::new().create(true).append(true).open(LAG_FILE).and_then(|mut f| {
                    use std::io::Write;
                    writeln!(f, "{}", event)
                });
            }
        }
        let last_minute = rem <= SETTLE_WINDOW_SECS;
        if from_feed && !last_minute && last_eval.elapsed() < EVAL_MIN_GAP {
            eval_owed = true;
            continue;
        }
        last_eval = Instant::now();
        eval_owed = false;
        let no_ask = yes_bid.map(|b| 1.0 - b);
        let spot = *spot_rx.borrow();
        let eval_spot = {
            let now_ms = chrono::Utc::now().timestamp_millis();
            ctx.brti.lock().unwrap().anchor(now_ms).map(|a| a.price).unwrap_or(spot)
        };
        brti_tracker.update(rem, eval_spot);
        count_strike_cross(&mut strike_side, &mut strike_crosses, spot, strike);
        if chop_told != Some(strike_crosses) {
            chop_told = Some(strike_crosses);
            let mut h = ctx.chop.lock().unwrap();
            h.insert(close_ts, strike_crosses);
            while h.len() > 12 {
                h.pop_first();
            }
        }
        // The HUD's win gauge, once a second: sigma score, volatility state, measured win chance, streak zone. Display only.
        if now != gauge_at && rem > 0.0 && spot > 0.0 && strike > 0.0 {
            gauge_at = now;
            if now - gauge_streak_at >= 10 {
                if let Ok(b) = ctx.book.try_lock() {
                    gauge_streak = gauge::trailing_wins(&sim_results(&b.trades, "forecast"));
                    gauge_streak_at = now;
                }
            }
            let (s5, s60) = { let v = ctx.vol.lock().unwrap(); (v.sigma_per_sec_over(now, 5, 3), v.sigma_per_sec(now)) };
            STREAK_ZONE_NOW.store(s5.zip(s60).is_some_and(|(a, b)| gauge::streak_zone(gauge_streak, if b > 0.0 { a / b } else { 1.0 })), Ordering::Relaxed);
            if let Some((s5, s60)) = s5.zip(s60) {
                if let Some(up) = side_sigmas_ahead(spot, strike, rem, s5, s60, Side::Yes) {
                    let g = gauge::snapshot(&ticker, up, rem, s5, s60, spot, strike_crosses, gauge_streak, sigma_gate("forecast", ctx.mode().name == "RISK"));
                    let in_entry = (FORECAST_MIN_SECS_LEFT..=FORECAST_MAX_SECS_LEFT).contains(&rem);
                    if in_entry && gauge_peak.as_ref().map_or(true, |p| g["sigma"].as_f64() > p["sigma"].as_f64()) {
                        gauge_peak = Some(g.clone());
                    }
                    let last_call = rem < FORECAST_MIN_SECS_LEFT && !gauge_final;
                    if let (Some(p), Some(s), true) = (&gauge_peak, &ctx.supa, last_call || (in_entry && now - gauge_saved_at >= 30)) {
                        gauge_saved_at = now;
                        gauge_final = gauge_final || last_call;
                        let mut row = p.clone();
                        row["sigma_peak"] = row["sigma"].take();
                        row["strike"] = json!(strike);
                        row["close_time"] = json!(chrono::DateTime::from_timestamp(close_ts, 0).map(|d| d.to_rfc3339()));
                        if let Some(o) = row.as_object_mut() {
                            o.remove("sigma");
                        }
                        let s = s.clone();
                        tokio::spawn(async move {
                            if let Err(e) = s.upsert_into("kalshirust_window_scores", &[row], "close_time").await {
                                eprintln!("[!] window score not saved: {}", e);
                            }
                        });
                    }
                    *ctx.gauge.lock().unwrap() = Some(g);
                }
            }
        }
        let mode = ctx.mode();
        let gap_p = if (GAP_MIN_SECS_LEFT..=GAP_MAX_SECS_LEFT).contains(&rem) {
            let v = ctx.vol.lock().unwrap();
            let back = [60, 180, 300, 900].map(|secs| v.close_ago(now, secs).unwrap_or(0.0));
            v.sigma_per_sec(now).zip(v.sigma_per_sec_over(now, 15, 10)).and_then(|(h, q)| gap_p_up(spot, strike, rem, h, q, back))
        } else {
            None
        };

        // New BRTI prints go to the analytics engine as they arrive.
        {
            let b = ctx.brti.lock().unwrap();
            if b.as_of > engine_as_of && !b.raw.is_empty() {
                let fresh = if engine_as_of == 0 { b.raw.len() } else { ((b.as_of - engine_as_of) as usize).min(b.raw.len()) };
                let received = Instant::now();
                for p in &b.raw[b.raw.len() - fresh..] {
                    engine.on_brti_second_print(*p, received);
                }
                engine_as_of = b.as_of;
            }
        }

        if let (Some(bid), Some(ask)) = (yes_bid, yes_ask) {
            mid_samples.push_back((now, (bid + ask) / 2.0));
            quote_samples.push_back((now, bid, ask));
            while quote_samples.front().map_or(false, |(t, _, _)| *t < now - DIP_LOOKBACK_MAX_SECS) {
                quote_samples.pop_front();
            }
            while mid_samples.front().map_or(false, |(t, _)| *t < now - SHARP_LOOKBACK_SECS - SHARP_SLACK_SECS) {
                mid_samples.pop_front();
            }
        }

        // ---- early favourite slot -----------------------------------------------------
        // Paper: the resting bid fills once the side is offered at its price.
        if let Some((edge, dollars, deadline, note)) = fav_paper.take() {
            let ask = match edge.side { Side::Yes => yes_ask, Side::No => no_ask };
            if ask.map_or(false, |a| a <= edge.price + 1e-9) {
                if enter(ctx, &ticker, strike, close_ts, spot, edge.p_yes, edge.p_yes, 0.0, edge, dollars, "BTC 15 min (early favourite)", "fav", &note).await {
                    window_side = Some(edge.side.as_str());
                    fav_filled.store(true, Ordering::Relaxed);
                }
            } else if now < deadline {
                fav_paper = Some((edge, dollars, deadline, note));
            }
        }
        if (FAV_LIVE || !ctx.is_live()) && mode.sharp_slot && adaptive.fav_enabled && fav_gap_ok(spot, strike) && fav_paper.is_none() && !fav_filled.load(Ordering::Relaxed) && fav_attempts < FAV_MAX_ATTEMPTS && rem >= FAV_MIN_SECS_LEFT && fav_hour_ok(close_ts, &adaptive.fav_skip_hours) && now - last_fav_attempt >= FAV_RETRY_SECS {
            let quote = yes_bid.zip(yes_ask).and_then(|(bid, ask)| fav_quote(bid, ask, rem));
            let measured = adaptive.fav_p_win.zip(yes_bid.zip(yes_ask)).and_then(|(p, (bid, ask))| fav_entry(bid, ask, rem, p).map(|e| (p, e, false)));
            let probe = quote.filter(|_| probe_dollars > 0.0 && ctx.is_live()).map(|(side, price, _)| {
                let p_win = adaptive.fav_p_win.unwrap_or(price);
                let p_yes = match side { Side::Yes => p_win, Side::No => 1.0 - p_win };
                (p_win, models::Edge { side, price, cents: models::ev_cents(p_yes, side, price), p_yes }, true)
            });
            if let Some((p_win, edge, is_probe)) = measured.or(probe) {
                let balance = *ctx.balance.lock().unwrap();
                let cap = live_stake(mode.max_order_dollars, ctx.is_live(), ctx.stake_fraction, balance);
                let dollars = if is_probe { probe_dollars.min(cap) } else { fav_stake(cap, ctx.is_live(), p_win, edge.price, balance) };
                let allowed = { let b = ctx.book.lock().await; b.can_record("bot") && b.open_on(&ticker) < mode.bets_per_window && !(ctx.is_live() && b.daily_stopped(ctx.daily_loss_limit)) };
                if (dollars / edge.price).floor() >= 1.0 && allowed {
                    fav_attempts += 1;
                    last_fav_attempt = now + FAV_REST_SECS;
                    let note = if is_probe {
                        format!("early favourite | {:.0}s left | resting bid at {:.0}c for {}s | probe stake ${:.2}, no measured edge", rem, edge.price * 100.0, FAV_REST_SECS, dollars)
                    } else {
                        format!("early favourite | {:.0}s left | resting bid at {:.0}c for {}s | measured win rate at least {:.1}% | {:.0}% of the Kelly stake", rem, edge.price * 100.0, FAV_REST_SECS, p_win * 100.0, FAV_KELLY_FRACTION * 100.0)
                    };
                    if !ctx.is_live() {
                        println!("[PAPER] {} | would rest a bid for {} @ {:.0}c, ${:.2} | {}", ticker, edge.side.as_str().to_uppercase(), edge.price * 100.0, dollars, note);
                        fav_paper = Some((edge, dollars, now + FAV_REST_SECS, note));
                    } else if rest_fav(ctx, &ticker, strike, close_ts, spot, edge, dollars, &note, fav_filled.clone(), fav_wake.clone()).await {
                        window_side = Some(edge.side.as_str());
                        fav_resting = Some((edge, now + FAV_REST_SECS));
                    }
                }
            }
        }

        // ---- the comeback idea on paper: the trailing side the chart still gives a real chance -------
        let comeback_hour = chrono::Timelike::hour(&chrono::Utc::now());
        let comeback_open = rem >= COMEBACK_MIN_SECS_LEFT && rem <= COMEBACK_MAX_SECS_LEFT && !COMEBACK_QUIET_HOURS_UTC.contains(&comeback_hour);
        let (sigma, turn, sigma60, range60, range15, streak) = if comeback_open { let v = ctx.vol.lock().unwrap(); (v.sigma_per_sec_over(now, COMEBACK_VOL_MINUTES, COMEBACK_MIN_RETURNS), v.momentum(COMEBACK_TURN_SECS), v.sigma_per_sec_over(now, COMEBACK_RANGE_MINUTES, COMEBACK_RANGE_MIN_CLOSES), v.range_over(now, COMEBACK_RANGE_MINUTES, COMEBACK_RANGE_MIN_CLOSES), v.range_over(now, COMEBACK_EXHAUST_RANGE_MINUTES, COMEBACK_EXHAUST_MIN_CLOSES), v.streak(now)) } else { (None, None, None, None, None, None) };
        let comeback_detail = |edge: &models::Edge, p_side: f64, n: u32, signs: u32, mult: f64| format!("{:.0}s left | chart gives it {:.0}% against an ask of {:.0}c | BTC {:+.3}% from the strike, turned {:+.3}% its way in the last minute | sigma {:.3}% a minute | entry {} this side{}", rem, p_side * 100.0, edge.price * 100.0, (spot / strike - 1.0) * 100.0, turn.unwrap_or(0.0) * 100.0, sigma.unwrap_or(0.0) * 60f64.sqrt() * 100.0, n, if signs > 0 { format!(" | {} sign{} of a turn, stake x{:.0}", signs, if signs == 1 { "" } else { "s" }, mult) } else { String::new() });
        // Signs only count near the strike (COMEBACK_STRONG_MAX_DIST); farther out every entry stakes the base.
        let comeback_read = |edge: &models::Edge| { let (skip, signs) = comeback_setup(edge.side, spot, range60, range15, streak, turn, sigma, sigma60); (skip, if comeback_near(spot, strike) { signs } else { 0 }) };
        if adaptive.comeback_enabled && comeback_open && comeback_last.map_or(true, |t| now - t >= COMEBACK_REPEAT_SECS) {
            if let Some(edge) = yes_bid.zip(yes_ask).zip(sigma).zip(turn).and_then(|(((bid, ask), s), m)| comeback_entry(bid, ask, spot, strike, rem, s, m, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE)) {
                let (skip, signs) = comeback_read(&edge);
                let n = match edge.side { Side::Yes => &mut comeback_n.0, Side::No => &mut comeback_n.1 };
                let paper = !(COMEBACK_LIVE && ctx.is_live() && ctx.funded());
                if skip {
                    println!("[COMEBACK] {} | {:.0}s left | {} @ {:.0}c skipped: BTC is in the top fifth of its hour's range against it", ticker, rem, edge.side.as_str().to_uppercase(), edge.price * 100.0);
                } else if !same_side_as_held(comeback_paper_side, edge.side) {
                    println!("[COMEBACK] {} | {:.0}s left | {} @ {:.0}c is against the side the comeback already bought this window, skipped", ticker, rem, edge.side.as_str().to_uppercase(), edge.price * 100.0);
                } else if *n < COMEBACK_MAX_PER_SIDE {
                    *n += 1;
                    comeback_last = Some(now);
                    let p_side = match edge.side { Side::Yes => edge.p_yes, Side::No => 1.0 - edge.p_yes };
                    let mult = comeback_mult(signs);
                    let detail = comeback_detail(&edge, p_side, *n, signs, mult);
                    if paper {
                        shadow_at(ctx, &ticker, strike, close_ts, spot, edge.side, edge.price, Some(p_side), "comeback", &format!("paper comeback | {}", detail), SHADOW_DOLLARS * mult).await;
                        comeback_paper_side = Some(edge.side);
                    } else if engine_z(spot, strike, rem, ctx.vol.lock().unwrap().sigma_15m()).map_or(false, |z| z >= COMEBACK_MAX_ENGINE_Z) {
                        println!("[COMEBACK] {} | {:.0}s left | {} @ {:.0}c kept to paper: BTC {:.2}+ engine sigmas past the strike against it", ticker, rem, edge.side.as_str().to_uppercase(), edge.price * 100.0, COMEBACK_MAX_ENGINE_Z);
                        shadow_at(ctx, &ticker, strike, close_ts, spot, edge.side, edge.price, Some(p_side), "comeback", &format!("paper comeback | {} | too far for real money", detail), SHADOW_DOLLARS * mult).await;
                        comeback_paper_side = Some(edge.side);
                    } else if window_side.map_or(false, |w| w != edge.side.as_str()) {
                        println!("[COMEBACK] {} | {:.0}s left | {} @ {:.0}c is against the trade already made, skipped", ticker, rem, edge.side.as_str().to_uppercase(), edge.price * 100.0);
                    } else {
                        comeback_paper_side = Some(edge.side);
                        let balance = *ctx.balance.lock().unwrap();
                        // The comeback repeats inside a window up to its own cap, so it is not held to the mode's bets per window.
                        // The Kelly uplift, like the strong-turn stake, only with BTC near the strike (COMEBACK_STRONG_MAX_DIST).
                        let kelly = if comeback_near(spot, strike) { ctx.comeback_kelly } else { 0.0 };
                        let dollars = (comeback_stake(live_stake(mode.max_order_dollars, ctx.is_live(), ctx.stake_fraction, balance), kelly, p_side, edge.price, balance, ctx.is_live()) * mult).min(COMEBACK_REAL_MAX_DOLLARS);
                        let dollars = dollars.min(comeback_window_room(comeback_spent, balance, ctx.daily_loss_limit));
                        let allowed = { let b = ctx.book.lock().await; b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit) };
                        if (dollars / edge.price).floor() >= 1.0 && allowed {
                            if enter(ctx, &ticker, strike, close_ts, spot, edge.p_yes, edge.p_yes, 0.0, edge, dollars, "BTC 15 min (comeback)", "comeback", &format!("comeback | {}", detail)).await {
                                comeback_spent += (dollars / edge.price).floor() * edge.price;
                                if window_side.is_none() {
                                    window_side = Some(edge.side.as_str());
                                }
                            }
                        } else {
                            println!("[COMEBACK] {} | {:.0}s left | {} @ {:.0}c: no room for a trade in this window", ticker, rem, edge.side.as_str().to_uppercase(), edge.price * 100.0);
                        }
                    }
                }
            }
        }

        // ---- the second comeback, paper only: 8c of edge, the same skip and stake rules ------------------
        if COMEBACK8_ON && comeback_open && comeback8_last.map_or(true, |t| now - t >= COMEBACK_REPEAT_SECS) {
            if let Some(edge) = yes_bid.zip(yes_ask).zip(sigma).zip(turn).and_then(|(((bid, ask), s), m)| comeback_entry(bid, ask, spot, strike, rem, s, m, COMEBACK8_MIN_EDGE, COMEBACK8_MAX_PRICE)) {
                let (skip, signs) = comeback_read(&edge);
                let n = match edge.side { Side::Yes => &mut comeback8_n.0, Side::No => &mut comeback8_n.1 };
                if !skip && same_side_as_held(comeback8_side, edge.side) && *n < COMEBACK_MAX_PER_SIDE {
                    *n += 1;
                    comeback8_last = Some(now);
                    let p_side = match edge.side { Side::Yes => edge.p_yes, Side::No => 1.0 - edge.p_yes };
                    let mult = comeback_mult(signs);
                    let note = format!("comeback8 | {}", comeback_detail(&edge, p_side, *n, signs, mult));
                    shadow_at(ctx, &ticker, strike, close_ts, spot, edge.side, edge.price, Some(p_side), "comeback8", &format!("paper {}", note), SHADOW_DOLLARS * mult).await;
                    if rem <= COMEBACK8_MAX_SECS_LEFT {
                        if COMEBACK8_LIVE {
                            comeback_rule_live(ctx, false, "comeback8", &ticker, strike, close_ts, spot, edge, p_side, &note, mult, &mut window_side, &mut comeback_spent).await;
                        }
                        comeback_rule_live(ctx, true, "comeback8", &ticker, strike, close_ts, spot, edge, p_side, &note, mult, &mut sim_window_side, &mut sim_comeback_spent).await;
                    }
                    comeback8_side = Some(edge.side);
                }
            }
        }

        // ---- Hermes's paper rule: the comeback with the constants its research last got past the gates ---
        if let Some(t) = hermes.as_ref().filter(|_| HERMES_ON) {
            if rem >= t.min_secs && rem <= t.max_secs && !t.quiet_hours.contains(&comeback_hour) && hermes_last.map_or(true, |x| now - x >= COMEBACK_REPEAT_SECS) {
                let (sigma, turn, sigma60, range60, range15, streak) = { let v = ctx.vol.lock().unwrap(); (v.sigma_per_sec_over(now, COMEBACK_VOL_MINUTES, COMEBACK_MIN_RETURNS), v.momentum(COMEBACK_TURN_SECS), v.sigma_per_sec_over(now, COMEBACK_RANGE_MINUTES, COMEBACK_RANGE_MIN_CLOSES), v.range_over(now, COMEBACK_RANGE_MINUTES, COMEBACK_RANGE_MIN_CLOSES), v.range_over(now, COMEBACK_EXHAUST_RANGE_MINUTES, COMEBACK_EXHAUST_MIN_CLOSES), v.streak(now)) };
                let entry = yes_bid.zip(yes_ask).zip(sigma).zip(turn).and_then(|(((bid, ask), s), m)| {
                    let at = |m: f64| comeback_entry_in(bid, ask, spot, strike, rem, s, m, t.min_edge, t.min_price, t.max_price);
                    if t.need_turn { at(m) } else { at(1.0).or_else(|| at(-1.0)) }
                });
                if let Some(edge) = entry {
                    let (skip, signs) = comeback_setup_at(edge.side, spot, range60, range15, streak, turn, sigma, sigma60, t.skip_range_pos);
                    let signs = if comeback_near(spot, strike) { signs } else { 0 };
                    let strong = signs >= 1;
                    let n = match edge.side { Side::Yes => &mut hermes_n.0, Side::No => &mut hermes_n.1 };
                    if !skip && same_side_as_held(hermes_side, edge.side) && *n < t.max_per_side {
                        *n += 1;
                        hermes_last = Some(now);
                        hermes_side = Some(edge.side);
                        let p_side = match edge.side { Side::Yes => edge.p_yes, Side::No => 1.0 - edge.p_yes };
                        let mult = if strong { t.strong_mult } else { 1.0 };
                        let note = format!("paper hermes | tune {} | {:.0}s left | chart gives it {:.0}% against an ask of {:.0}c | BTC {:+.3}% from the strike, turned {:+.3}% in the last minute | sigma {:.3}% a minute | entry {} this side{}", t.version, rem, p_side * 100.0, edge.price * 100.0, (spot / strike - 1.0) * 100.0, turn.unwrap_or(0.0) * 100.0, sigma.unwrap_or(0.0) * 60f64.sqrt() * 100.0, n, if strong && mult > 1.0 { format!(" | strong turn, stake x{:.1}", mult) } else { String::new() });
                        shadow_at(ctx, &ticker, strike, close_ts, spot, edge.side, edge.price, Some(p_side), "hermes", &note, SHADOW_DOLLARS * mult).await;
                        if HERMES_LIVE {
                            if hermes_sim_ok(edge.price, rem, engine_z(spot, strike, rem, ctx.vol.lock().unwrap().sigma_15m())) {
                                if HERMES_REAL { comeback_rule_live(ctx, false, "hermes", &ticker, strike, close_ts, spot, edge, p_side, note.trim_start_matches("paper "), mult, &mut window_side, &mut comeback_spent).await; }
                                comeback_rule_live(ctx, true, "hermes", &ticker, strike, close_ts, spot, edge, p_side, note.trim_start_matches("paper "), mult, &mut sim_window_side, &mut sim_comeback_spent).await;
                            }
                        }
                    }
                }
            }
        }

        // ---- pullback (Dec 6 study) and the tighter late (LATE_MIN_Z); one cross was removed Dec 8 for losing on paper ----
        crosses = track_cross(crosses, spot, strike);
        if let Some((bid, ask)) = yes_bid.zip(yes_ask) {
            let (sigma, range) = { let v = ctx.vol.lock().unwrap(); (v.sigma_per_sec_over(now, IDEA_VOL_MINUTES, IDEA_MIN_RETURNS), v.range_over(now, PULLBACK_RANGE_MINUTES, PULLBACK_MIN_CLOSES)) };
            let risk = ctx.mode().name == "RISK";
            let lead = leader(bid, ask, spot, strike, rem, lead_max_price, lead_min_secs, if risk { RISK_LEADER_MIN_LEAD.min(lead_min) } else { lead_min });
            let avg = ctx.vol.lock().unwrap().mean_close(now, PULLBACK_AVG_MINUTES, PULLBACK_AVG_MIN_CLOSES);
            let pullback = lead.filter(|(side, _)| pullback_ok(*side, spot, strike, rem, avg)).and_then(|(side, price)| range.and_then(|(lo, hi)| range_position(side, spot, lo, hi)).filter(|p| *p < PULLBACK_MAX_POS).map(|p| (side, price, format!("{:.0}% up its 15-minute range", p * 100.0))));
            let p_yes = sigma.and_then(|s| walk_p_yes(spot, strike, rem, s));
            let p_pull = cautious_sigma(sigma, ctx.vol.lock().unwrap().sigma_15m()).and_then(|s| walk_p_yes(spot, strike, rem, s));
            let late = sigma.and_then(|s| late_entry(bid, ask, spot, strike, rem, s)).map(|(side, price)| (side, price, format!("BTC {:.1}+ sigmas past the strike", LATE_MIN_Z)));
            let sure_hit = { let v = ctx.vol.lock().unwrap(); sure_entry(bid, ask, spot, strike, rem, v.sigma_15m(), v.sigma_per_sec(now)) };
            let p_sure = sure_hit.map(|(side, _, p)| match side { Side::Yes => p, Side::No => 1.0 - p });
            let sure = sure_hit.map(|(side, price, _)| (side, price, format!("BTC {:.1}+ sigmas past the strike{}", SURE_MIN_Z, if price >= SURE_TOP_MIN_PRICE - 1e-9 { " on the larger of the hour and 15-minute volatility" } else { "" })));
            for (rule, hit) in [("pullback", pullback), ("late", late), ("sure", sure)] {
                let Some((side, price, why)) = hit else { continue };
                if rem <= 90.0 && !brti_tracker.passes_cushion_guard(side, eval_spot, strike, rem, min_strike_cushion_usd) {
                    log::debug!("{} | {} {} @ {:.0}c skipped: under ${:.2} past the strike on the projected settlement with {:.0}s left", ticker, rule, side.as_str(), price * 100.0, min_strike_cushion_usd, rem);
                    continue;
                }
                let p_yes = match rule { "pullback" => p_pull, "sure" => p_sure, _ => p_yes };
                let ev = p_yes.map(|p| models::ev_cents(p, side, price));
                let st = ideas.entry(rule).or_insert((None, 0.0, 0));
                // The late and sure ideas were scored on one entry a window.
                if (rule == "late" || rule == "sure") && st.2 >= 1 {
                    continue;
                }
                let p_side = p_yes.map(|p| match side { Side::Yes => p, Side::No => 1.0 - p });
                if !idea_due_at(st.0, st.1, price, ev, now, p_side, if rule != "pullback" { 0.0 } else if risk { RISK_EXTRA_ENTRIES } else { PULLBACK_EXTRA_ENTRIES }) {
                    continue;
                }
                st.0 = Some(now);
                st.1 += (SHADOW_DOLLARS / price).floor().max(1.0) * price;
                st.2 += 1;
                let detail = format!("{:.0}s left | bought at {:.0}c | {} | BTC {:+.3}% from the strike | walk {} | EV {} | entry {} this window", rem, price * 100.0, why, (spot / strike - 1.0) * 100.0, p_side.map_or("n/a".to_string(), |p| format!("{:.0}%", p * 100.0)), ev.map_or("n/a".to_string(), |e| format!("{:+.1}c", e)), st.2);
                shadow(ctx, &ticker, strike, close_ts, spot, side, price, p_side, rule, &format!("paper {} | {}", rule, detail)).await;
                if !(rule == "pullback" && !(pullback_cheap_enough(price) && pullback_far_enough(rem, engine_z(spot, strike, rem, ctx.vol.lock().unwrap().sigma_15m())))) {
                    if rule != "late" || LATE_LIVE {
                        mirror_live(ctx, false, &ticker, strike, close_ts, spot, side, price, p_side, rule, &format!("{} | {}", rule, detail), 1.0, &mut window_side, &mut live_spent).await;
                    }
                    mirror_live(ctx, true, &ticker, strike, close_ts, spot, side, price, p_side, rule, &format!("{} | {}", rule, detail), 1.0, &mut sim_window_side, &mut sim_spent).await;
                }
            }
            // ---- the fitted rule, paper only (FIT_W) ----
            if let Some(s) = sigma.filter(|s| *s > 0.0 && spot > 0.0 && strike > 0.0 && rem > 0.0) {
                let z = (eval_spot / strike).ln() / (s * rem.sqrt());
                let p_fit = fitted_p_yes(bid, ask, z, range.and_then(|(lo, hi)| range_position(Side::Yes, spot, lo, hi)), rem);
                if let Some((side, price, edge)) = fitted_entry(bid, ask, p_fit, rem).filter(|(side, _, _)| same_side_as_held(fitted_side, *side)) {
                    let st = ideas.entry("fitted").or_insert((None, 0.0, 0));
                    let cost = (SHADOW_DOLLARS / price).floor().max(1.0) * price;
                    if st.0.map_or(true, |t| now - t >= FIT_REPEAT_SECS) && st.1 + cost <= IDEA_WINDOW_DOLLARS + 1e-9 {
                        *st = (Some(now), st.1 + cost, st.2 + 1);
                        fitted_side = Some(side);
                        let p_side = match side { Side::Yes => p_fit, Side::No => 1.0 - p_fit };
                        shadow(ctx, &ticker, strike, close_ts, spot, side, price, Some(p_side), "fitted", &format!("paper fitted | {:.0}s left | bought at {:.0}c | fitted chance {:.0}% | edge {:+.1}c after 1c and the fee | BTC {:+.3}% from the strike | entry {} this window", rem, price * 100.0, p_side * 100.0, edge, (spot / strike - 1.0) * 100.0, st.2)).await;
                        let mut fitted_papered = false;
                        if leg_on(ctx, true) {
                            let sim_edge = models::Edge { side, price, cents: edge, p_yes: p_fit };
                            let sim_note = format!("fitted | {:.0}s left | bought at {:.0}c | fitted chance {:.0}% | edge {:+.1}c after 1c and the fee | BTC {:+.3}% from the strike | entry {} this window", rem, price * 100.0, p_side * 100.0, edge, (spot / strike - 1.0) * 100.0, st.2);
                            fitted_papered = sim_record(ctx, &ticker, strike, close_ts, spot, sim_edge, SIM_STAKE_DOLLARS, "fitted", &sim_note).await;
                        }
                        if !fitted_mid_skip(price) && leg_on(ctx, false) && window_side.map_or(true, |w| w == side.as_str()) && if real_follows_paper() { fitted_papered } else { real_gate_ok(ctx, "fitted", spot, strike, rem, side) } {
                            let real_ok = { let b = ctx.book.lock().await; b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit) };
                            let real = live_flat_stake(*ctx.balance.lock().unwrap());
                            if real_ok && (real / price).floor() >= 1.0 {
                                let e = models::Edge { side, price, cents: edge, p_yes: p_fit };
                                let note = format!("fitted | {:.0}s left | bought at {:.0}c | fitted chance {:.0}% | edge {:+.1}c after 1c and the fee | BTC {:+.3}% from the strike | entry {} this window", rem, price * 100.0, p_side * 100.0, edge, (spot / strike - 1.0) * 100.0, st.2);
                                if enter(ctx, &ticker, strike, close_ts, spot, p_fit, p_fit, 0.0, e, real, "BTC 15 min (fitted)", "fitted", &note).await {
                                    window_side = Some(side.as_str());
                                }
                            }
                        }
                    }
                }
            }
        }

        // ---- dip slot -----------------------------------------------------------------
        if (DIP_LIVE || !ctx.is_live()) && mode.sharp_slot && adaptive.dip_enabled && !dip_done && rem >= DIP_MIN_SECS_LEFT {
            if let Some((bid, ask)) = yes_bid.zip(yes_ask).filter(|(b, a)| dip_side(*b, *a).is_some()) {
                // The rule looks once a window, the first time a side is in the band.
                dip_done = true;
                let entry = dip_reference(&quote_samples, now).and_then(|(then_bid, then_ask)| dip_entry(bid, ask, then_bid, then_ask));
                match entry {
                    None => println!("[DIP] {} | {:.0}s left | a side is at {:.0}c to {:.0}c but it did not dip in the last minute, no trade", ticker, rem, DIP_MIN_PRICE * 100.0, DIP_MAX_PRICE * 100.0),
                    Some(edge) if window_side.map_or(false, |w| w != edge.side.as_str()) => {
                        println!("[DIP] {} | {:.0}s left | {} @ {:.1}c is against the trade already made, skipped", ticker, rem, edge.side.as_str().to_uppercase(), edge.price * 100.0);
                    }
                    Some(edge) if !dip_far_enough(edge.side, spot, strike, rem, ctx.vol.lock().unwrap().sigma_15m()) => {
                        println!("[DIP] {} | {:.0}s left | {} @ {:.1}c skipped: BTC too close to the strike for the volatility (under a {:.0}% read on the engine sigma)", ticker, rem, edge.side.as_str().to_uppercase(), edge.price * 100.0, IDEAS_LIVE_MIN_P * 100.0);
                    }
                    Some(edge) => {
                        let balance = *ctx.balance.lock().unwrap();
                        let dollars = live_stake(mode.max_order_dollars, ctx.is_live(), ctx.stake_fraction, balance);
                        let allowed = { let b = ctx.book.lock().await; b.can_record("bot") && b.open_on(&ticker) < mode.bets_per_window && !(ctx.is_live() && b.daily_stopped(ctx.daily_loss_limit)) };
                        if (dollars / edge.price).floor() >= 1.0 && allowed {
                            let note = format!("dip rule | {:.0}s left | side at {:.0}c to {:.0}c after a dip in the last minute | assumed win rate {:.0}%", rem, DIP_MIN_PRICE * 100.0, DIP_MAX_PRICE * 100.0, DIP_P_WIN * 100.0);
                            if enter(ctx, &ticker, strike, close_ts, spot, edge.p_yes, edge.p_yes, 0.0, edge, dollars, "BTC 15 min (dip)", "dip", &note).await {
                                window_side = Some(edge.side.as_str());
                            }
                        }
                    }
                }
            }
        }

        // ---- chart slot ---------------------------------------------------------------
        if mode.sharp_slot && adaptive.chart_enabled && !chart_done && rem >= CHART_MIN_SECS_LEFT {
            let sigma = ctx.vol.lock().unwrap().sigma_per_sec(now);
            if let Some(edge) = yes_bid.zip(yes_ask).zip(sigma).and_then(|((bid, ask), s)| chart_entry(bid, ask, eval_spot, strike, rem, s)) {
                // One look a window: the first quote the chart beats by the gap.
                chart_done = true;
                let p_side = match edge.side { Side::Yes => edge.p_yes, Side::No => 1.0 - edge.p_yes };
                let note = format!("chart rule | {:.0}s left | chart {:.0}% against an ask of {:.0}c | BTC {:+.3}% from the strike", rem, p_side * 100.0, edge.price * 100.0, (spot / strike - 1.0) * 100.0);
                // Paper only since Dec 8, 11:00 UTC: its one real trade lost $14.12 and the weeks it was not chosen on lost.
                shadow(ctx, &ticker, strike, close_ts, spot, edge.side, edge.price, Some(p_side), "chart", &format!("paper {}", note)).await;
                let chart_calm = { let v = ctx.vol.lock().unwrap(); chart_paper_calm(v.sigma_per_sec_over(now, 5, 3), v.sigma_per_sec(now)) };
                let chart_papered = leg_on(ctx, true) && chart_paper_price_ok(edge.price) && chart_calm && sim_record(ctx, &ticker, strike, close_ts, spot, edge, SIM_STAKE_DOLLARS, "chart", &note).await;
                if chart_papered && REAL_RULES.contains(&"chart") && edge.price <= CHART_REAL_MAX_PRICE + 1e-9 && leg_on(ctx, false) && window_side.map_or(true, |w| w == edge.side.as_str()) && real_gate_ok(ctx, "chart", spot, strike, rem, edge.side) {
                    let real_ok = { let b = ctx.book.lock().await; b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit) };
                    let real = live_flat_stake(*ctx.balance.lock().unwrap());
                    if real_ok && (real / edge.price).floor() >= 1.0 && enter(ctx, &ticker, strike, close_ts, spot, edge.p_yes, edge.p_yes, 0.0, edge, real, "BTC 15 min (chart)", "chart", &note).await {
                        window_side = Some(edge.side.as_str());
                    }
                }
            }
        }

        // ---- gap slot (simulated account only) ------------------------------------------
        if GAP_LIVE && !gap_live_done && leg_on(ctx, false) && (GAP_MIN_SECS_LEFT..=GAP_MAX_SECS_LEFT).contains(&rem) && (spot - strike).abs() >= GAP_MIN_STRIKE_DOLLARS {
            if let (Some(p_up), Some((bid, ask))) = (gap_p, yes_bid.zip(yes_ask)) {
                if let Some(edge) = gap_entry(p_up, bid, ask) {
                    let balance = *ctx.balance.lock().unwrap();
                    let dollars = live_flat_stake(balance);
                    let allowed = { let b = ctx.book.lock().await; b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit) };
                    if (dollars / edge.price).floor() >= 1.0 && allowed {
                        let p_side = match edge.side { Side::Yes => edge.p_yes, Side::No => 1.0 - edge.p_yes };
                        let note = format!("gap rule | {:.0}s left | {:.0}% after pulling halfway to the market, against an ask of {:.0}c | BTC {:+.0} from the strike", rem, p_side * 100.0, edge.price * 100.0, spot - strike);
                        gap_live_done = true;
                        if enter(ctx, &ticker, strike, close_ts, spot, edge.p_yes, edge.p_yes, 0.0, edge, dollars, "BTC 15 min (gap)", "gap", &note).await {
                            window_side = Some(edge.side.as_str());
                        }
                    }
                }
            }
        }
        if !gap_done && leg_on(ctx, true) && (GAP_MIN_SECS_LEFT..=GAP_MAX_SECS_LEFT).contains(&rem) && (spot - strike).abs() >= GAP_MIN_STRIKE_DOLLARS {
            if let (Some(p_up), Some((bid, ask))) = (gap_p, yes_bid.zip(yes_ask)) {
                if let Some(edge) = gap_entry(p_up, bid, ask) {
                    gap_done = true;
                    let (balance, allowed) = sim_state(ctx).await;
                    let p_side = match edge.side { Side::Yes => edge.p_yes, Side::No => 1.0 - edge.p_yes };
                    let note = format!("gap rule | {:.0}s left | chart {:.0}%, {:.0}% after pulling halfway to the market, against an ask of {:.0}c | BTC {:+.0} from the strike | sim balance ${:.2}", rem, match edge.side { Side::Yes => p_up, Side::No => 1.0 - p_up } * 100.0, p_side * 100.0, edge.price * 100.0, spot - strike, balance);
                    if allowed {
                        sim_record(ctx, &ticker, strike, close_ts, spot, edge, GAP_STAKE_DOLLARS.min(balance), "gap", &note).await;
                    } else {
                        println!("[SIM] {} | gap {} @ {:.0}c: the simulated account's daily stop is hit", ticker, edge.side.as_str().to_uppercase(), edge.price * 100.0);
                    }
                }
            }
        }

        // ---- learning model (simulated account, and the real one at $5 a window) ---------
        let learn_tick = now != learn_last;
        learn_last = now;
        {
            if let (Some(bid), Some(ask)) = (yes_bid, yes_ask) {
                let f = market_features(&ctx.vol.lock().unwrap(), book.depth(FEATURE_DEPTH_CENTS), now);
                if let Some(smp) = online::sample((bid + ask) / 2.0, rem, &f) {
                    let p = ctx.learner.lock().unwrap().p_up(&smp);
                    learn_p = Some(p);
                    let learn_z = engine_z(eval_spot, strike, rem, ctx.vol.lock().unwrap().sigma_15m());
                    if learn_tick && (LEARN_MIN_SECS_LEFT..=LEARN_MAX_SECS_LEFT).contains(&rem) {
                        learn_samples.push(smp);
                    }
                    let (sigma_short, sigma_long, back_1m, back_5m) = {
                        let v = ctx.vol.lock().unwrap();
                        (v.sigma_per_sec_over(now, 15, 10), v.sigma_per_sec(now), v.close_ago(now, 60), v.close_ago(now, 300))
                    };
                    if !squeeze_done && leg_on(ctx, true) && !near_strike_skip(spot, strike, rem as i64) {
                        let vol_ratio = sigma_short.zip(sigma_long).filter(|(_, l)| *l > 0.0).map(|(s, l)| s / l);
                        if let Some(edge) = squeeze_breakout_signal(bid, ask, rem, learn_z, vol_ratio, &f) {
                            squeeze_done = true;
                            let (balance, allowed) = sim_state(ctx).await;
                            let note = format!("squeeze breakout | {:.0}s left | {} @ {:.0}c, quiet market breaking out | BTC {:+.0} from the strike | sim balance ${:.2}", rem, edge.side.as_str().to_uppercase(), edge.price * 100.0, spot - strike, balance);
                            if allowed {
                                sim_record(ctx, &ticker, strike, close_ts, spot, edge, LEARN_STAKE_DOLLARS.min(balance), "squeeze", &note).await;
                            }
                        }
                    }
                    if learn_tick && rem > 0.0 && eval_spot > 0.0 && strike > 0.0 {
                        if let (Some(short), Some(long), Some(b1), Some(b5)) = (sigma_short, sigma_long.filter(|l| *l > 0.0), back_1m, back_5m) {
                            let lead = match (f["hl_px"].as_f64().filter(|p| *p > 0.0), f["cbm_px"].as_f64().filter(|p| *p > 0.0)) {
                                (Some(hl), Some(cb)) => (hl - cb) / cb * 10_000.0,
                                _ => 0.0,
                            };
                            let cur = analog::AnalogBook::encode((eval_spot / strike).ln() / (long * rem.sqrt()), rem, short / long,
                                (spot / b1).ln() / (long * 60f64.sqrt()), (spot / b5).ln() / (long * 300f64.sqrt()), lead, f["cb_ofi10"].as_f64().unwrap_or(0.0));
                            if now - analog_last >= 60 {
                                analog_last = now;
                                analog_vecs.push(cur);
                            }
                            if !analog_done && leg_on(ctx, true) && !near_strike_skip(spot, strike, rem as i64) {
                                let predicted = ctx.analog.lock().unwrap().predict(&ticker, cur);
                                let edge = predicted.and_then(|(p_yes, _)| best_edge(p_yes, Some(ask), Some(1.0 - bid))).filter(|e| e.cents >= 10.0 && (0.20..=ANALOG_MAX_PRICE).contains(&e.price));
                                if let Some(edge) = edge {
                                    let (balance, allowed) = sim_state(ctx).await;
                                    let p_side = match edge.side { Side::Yes => edge.p_yes, Side::No => 1.0 - edge.p_yes };
                                    let note = format!("analog matcher | {:.0}s left | {:.0}% of similar past moments against an ask of {:.0}c | BTC {:+.0} from the strike | sim balance ${:.2}", rem, p_side * 100.0, edge.price * 100.0, spot - strike, balance);
                                    if allowed {
                                        analog_done = sim_record(ctx, &ticker, strike, close_ts, spot, edge, LEARN_STAKE_DOLLARS.min(balance), "analog", &note).await;
                                        if analog_done && REAL_RULES.contains(&"analog") && leg_on(ctx, false) && window_side.map_or(true, |w| w == edge.side.as_str()) && real_gate_ok(ctx, "analog", spot, strike, rem, edge.side) {
                                            let real_ok = { let b = ctx.book.lock().await; b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit) };
                                            let real = live_flat_stake(*ctx.balance.lock().unwrap());
                                            if real_ok && (real / edge.price).floor() >= 1.0 {
                                                let rnote = format!("{} | real", note.split(" | sim balance").next().unwrap_or(&note));
                                                if enter(ctx, &ticker, strike, close_ts, spot, edge.p_yes, edge.p_yes, 0.0, edge, real, "BTC 15 min (analog)", "analog", &rnote).await {
                                                    window_side = Some(edge.side.as_str());
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if DOUBLE_DOWN_ON && dd_buys < DOUBLE_DOWN_MAX_BUYS && now - dd_last >= DOUBLE_DOWN_GAP_SECS && rem >= DOUBLE_DOWN_MIN_SECS && strike > 0.0 && leg_on(ctx, true) {
                        let held = {
                            let b = ctx.book.lock().await;
                            b.window_side(&ticker, true).map(str::to_string).map(|side| {
                                let low = b.trades.iter().filter(|t| t.ticker == ticker && t.client_order_id.starts_with("sim-") && t.side == side).map(|t| t.price).fold(f64::MAX, f64::min);
                                (side, low)
                            })
                        };
                        if let Some((side, low)) = held {
                            let (s, price) = if side == "yes" { (Side::Yes, ask) } else { (Side::No, 1.0 - bid) };
                            if price <= low - DOUBLE_DOWN_MIN_DROP + 1e-9 && (DOUBLE_DOWN_MIN_PRICE..=0.95).contains(&price) {
                                dd_buys += 1;
                                dd_last = now;
                                let (balance, allowed) = sim_state(ctx).await;
                                let note = format!("double down | {:.0}s left | {} again at {:.0}c, {:.0}c under the lowest buy so far | BTC {:+.0} from the strike | sim balance ${:.2}", rem, side.to_uppercase(), price * 100.0, (low - price) * 100.0, spot - strike, balance);
                                if allowed {
                                    let edge = models::Edge { side: s, price, cents: 0.0, p_yes: if s == Side::Yes { price } else { 1.0 - price } };
                                    sim_record(ctx, &ticker, strike, close_ts, spot, edge, LEARN_STAKE_DOLLARS.min(balance), "doubledown", &note).await;
                                }
                            }
                        }
                    }
                    if DIP_RULE_ON && !dip_rule_done && rem >= DIP_RULE_MIN_SECS && strike > 0.0 && leg_on(ctx, true) {
                        let held = {
                            let b = ctx.book.lock().await;
                            risk_window_side(&b.trades, &ticker).map(|side| {
                                let mine: Vec<&paper::Trade> = b.trades.iter().filter(|t| t.ticker == ticker && on_risk_account(t) && !t.client_order_id.starts_with("sim-noloss-")).collect();
                                let first = mine.iter().filter(|t| t.side == side).min_by_key(|t| t.placed_ts).map_or(0.0, |t| t.price);
                                (side, first, mine.len())
                            })
                        };
                        if let Some((side, first, bets)) = held.filter(|(_, f, _)| *f > 0.0) {
                            let (s, price) = if side == "yes" { (Side::Yes, ask) } else { (Side::No, 1.0 - bid) };
                            let low = dip_rule_low.map_or(price, |l| l.min(price));
                            dip_rule_low = Some(low);
                            if bets < DIP_RULE_MAX_BETS && dip_rule_trigger(first, low, price) {
                                dip_rule_done = true;
                                let (balance, allowed) = sim_state(ctx).await;
                                let note = format!("dip rule | {:.0}s left | {} again at {:.0}c after it fell to {:.0}c from {:.0}c and recovered | BTC {:+.0} from the strike | sim balance ${:.2}", rem, side.to_uppercase(), price * 100.0, low * 100.0, first * 100.0, spot - strike, balance);
                                if allowed {
                                    let edge = models::Edge { side: s, price, cents: 0.0, p_yes: if s == Side::Yes { price } else { 1.0 - price } };
                                    if sim_record(ctx, &ticker, strike, close_ts, spot, edge, LEARN_STAKE_DOLLARS.min(balance), "diprule", &note).await
                                        && REAL_RULES.contains(&"diprule") && leg_on(ctx, false) && window_side.map_or(true, |w| w == edge.side.as_str()) && real_gate_ok(ctx, "diprule", spot, strike, rem, edge.side)
                                    {
                                        let real_ok = { let b = ctx.book.lock().await; b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit) };
                                        let real = live_flat_stake(*ctx.balance.lock().unwrap());
                                        if real_ok && (real / edge.price).floor() >= 1.0 {
                                            let rnote = format!("{} | real", note.split(" | sim balance").next().unwrap_or(&note));
                                            if enter(ctx, &ticker, strike, close_ts, spot, edge.p_yes, edge.p_yes, 0.0, edge, real, "BTC 15 min (dip rule)", "diprule", &rnote).await {
                                                window_side = Some(edge.side.as_str());
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    let calm_trend = {
                        let v = ctx.vol.lock().unwrap();
                        let open = close_ts - 900;
                        match (v.close_ago(now, now - open), v.close_ago(now, now - open + CALM_TREND_WINDOWS * 900)) {
                            (Some(a), Some(b)) => Some(a - b),
                            _ => None,
                        }
                    };
                    if learn_buys < LEARN_MAX_BUYS && strike_crosses < CHOPPY_MAX_CROSSES && leg_on(ctx, true) && learn_bet_secs_ok(rem) {
                        let entry = learn_entry(p, bid, ask).filter(|e| learn_far(eval_spot, strike, learn_z) && learn_paper_dist_ok(spot, strike) && e.price >= LEARN_PAPER_MIN_PRICE - 1e-9 && !calm_trend_skip(&ctx.chop.lock().unwrap(), close_ts, calm_trend, e.side)).map(|e| (e, learn_net_edge(p, &e)));
                        let better = |e: &models::Edge, net: f64| learn_buys == 0 || (learn_side == Some(e.side) && net >= learn_best + LEARN_REBUY_STEP - 1e-9 && now - learn_last_buy >= LEARN_REBUY_GAP_SECS);
                        if let Some((edge, net)) = entry.filter(|(e, net)| better(e, *net)) {
                            let (balance, allowed) = sim_state(ctx).await;
                            let p_side = match edge.side { Side::Yes => p, Side::No => 1.0 - p };
                            let summary = ctx.learner.lock().unwrap().summary();
                            let note = format!("learning model buy {} | {:.0}s left | model {:.0}% against an ask of {:.0}c (market mid {:.0}c), {:.1}c over ask and fee | BTC {:+.0} from the strike | {} | sim balance ${:.2}",
                                learn_buys + 1, rem, p_side * 100.0, edge.price * 100.0, (bid + ask) / 2.0 * 100.0, net * 100.0, spot - strike, summary, balance);
                            learn_last_buy = now;
                            if allowed {
                                if sim_record(ctx, &ticker, strike, close_ts, spot, edge, LEARN_STAKE_DOLLARS.min(balance), "learn", &note).await {
                                    learn_buys += 1;
                                    learn_best = learn_best.max(net);
                                    learn_side = Some(edge.side);
                                }
                            } else {
                                println!("[SIM] {} | learn {} @ {:.0}c: the simulated account's daily stop is hit", ticker, edge.side.as_str().to_uppercase(), edge.price * 100.0);
                            }
                        }
                    }
                    if FORECAST_ON && forecast_buys < FORECAST_MAX_BUYS && strike_crosses < FORECAST_MAX_CROSSES && leg_on(ctx, true) && (FORECAST_MIN_SECS_LEFT..=FORECAST_MAX_SECS_LEFT).contains(&rem) {
                        let (s5, s60) = { let v = ctx.vol.lock().unwrap(); (v.sigma_per_sec_over(now, 5, 3), v.sigma_per_sec(now)) };
                        if let (Some(s5), Some(s60)) = (s5, s60) {
                            if let Some(pf) = forecast_p_up(spot, strike, rem, s5, s60) {
                                let forecast_cand_edge = learn_entry(pf, bid, ask).filter(|e| forecast_buy_due(forecast_buys, forecast_side, e.side, now - forecast_last, side_sigmas_ahead(spot, strike, rem, s5, s60, e.side)));
                                let forecast_move = ctx.vol.lock().unwrap().momentum(60).map_or(0.0, |m| spot * (m.exp() - 1.0));
                                let forecast_sharp = forecast_cand_edge.as_ref().map_or(false, |e| (if e.side == Side::Yes { forecast_move } else { -forecast_move }) >= FORECAST_SHARP_MOVE_USD);
                                let forecast_was_waiting = forecast_cand.is_some();
                                let forecast_held = forecast_hold_ok(&mut forecast_cand, forecast_cand_edge.as_ref().map(|e| e.side), forecast_sharp, now, forecast_buys);
                                if forecast_cand.is_some() && !forecast_was_waiting {
                                    println!("[FORECAST] {} waiting {} s: BTC moved {:+.0} in the last minute toward {}", ticker, FORECAST_HOLD_SECS, forecast_move, forecast_cand_edge.as_ref().map_or("?", |e| e.side.as_str()));
                                }
                                if forecast_held && forecast_was_waiting && forecast_cand_edge.is_some() && forecast_buys == 0 {
                                    println!("[FORECAST] {} wait over, side still signals, buying", ticker);
                                }
                                if let Some(edge) = forecast_cand_edge.filter(|_| forecast_held) {
                                    let (balance, allowed) = sim_state(ctx).await;
                                    let note = format!("forecast | {:.0}s left | BTC {:+.0} from the strike, close forecast {:.0}% up against an ask of {:.0}c | volatility {:.2}/{:.2} per sqrt-second x {:.1} | sim balance ${:.2}",
                                        rem, spot - strike, pf * 100.0, edge.price * 100.0, s5 * spot, s60 * spot, FORECAST_VOL_SCALE, balance);
                                    if allowed && sim_record(ctx, &ticker, strike, close_ts, spot, edge, LEARN_STAKE_DOLLARS.min(balance), "forecast", &note).await {
                                        forecast_buys += 1;
                                        forecast_last = now;
                                        forecast_side = Some(edge.side);
                                        if leg_on(ctx, false) && forecast_real_dist_ok((spot - strike).abs(), env_dollars("FORECAST_REAL_MIN_DIST_USD"), env_dollars("FORECAST_REAL_MAX_DIST_USD"), real_follows_paper()) && window_side.map_or(true, |w| w == edge.side.as_str()) && (real_follows_paper() || real_gate_ok(ctx, "forecast", spot, strike, rem, edge.side)) {
                                            let real_ok = { let b = ctx.book.lock().await; b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit) };
                                            let real = live_flat_stake(*ctx.balance.lock().unwrap()) * FORECAST_REAL_SIZE_SHARE;
                                            if real_ok && (real / edge.price).floor() >= 1.0 {
                                                let rnote = format!("{} | real", note.split(" | sim balance").next().unwrap_or(&note));
                                                if enter(ctx, &ticker, strike, close_ts, spot, pf, pf, 0.0, edge, real, "BTC 15 min (forecast)", "forecast", &rnote).await {
                                                    window_side = Some(edge.side.as_str());
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if NO_LOSS_ON && !no_loss_done && leg_on(ctx, true) {
                        let (s5, s60) = { let v = ctx.vol.lock().unwrap(); (v.sigma_per_sec_over(now, 5, 3), v.sigma_per_sec(now)) };
                        if let Some((side, price, z)) = s5.zip(s60).and_then(|(a, b)| no_loss_entry(spot, strike, rem, a, b, bid, ask)) {
                            no_loss_done = true;
                            let (balance, allowed) = sim_state(ctx).await;
                            let note = format!("no loss | {:.0}s left | BTC {:+.0} from the strike, {:.2} sigmas ahead, ask {:.0}c | sim balance ${:.2}", rem, spot - strike, z, price * 100.0, balance);
                            if allowed {
                                let edge = models::Edge { side, price, cents: 0.0, p_yes: if side == Side::Yes { price } else { 1.0 - price } };
                                if sim_record(ctx, &ticker, strike, close_ts, spot, edge, LEARN_STAKE_DOLLARS.min(balance), "noloss", &note).await
                                    && REAL_RULES.contains(&"noloss") && leg_on(ctx, false) && window_side.map_or(true, |w| w == edge.side.as_str()) {
                                    let real_ok = { let b = ctx.book.lock().await; b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit) };
                                    let real = live_flat_stake(*ctx.balance.lock().unwrap());
                                    if real_ok && (real / edge.price).floor() >= 1.0 {
                                        let rnote = format!("{} | real", note.split(" | sim balance").next().unwrap_or(&note));
                                        if enter(ctx, &ticker, strike, close_ts, spot, edge.p_yes, edge.p_yes, 0.0, edge, real, "BTC 15 min (no loss)", "noloss", &rnote).await {
                                            window_side = Some(edge.side.as_str());
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if LEARN_WAIT_ON && !wait_done && strike_crosses < CHOPPY_MAX_CROSSES && leg_on(ctx, true) {
                        match wait_sig {
                            None => {
                                if (LEARN_WAIT_MIN_SECS_LEFT..=LEARN_WAIT_MAX_SECS_LEFT).contains(&rem) {
                                    if let Some(e) = learn_entry(p, bid, ask).filter(|e| learn_far(eval_spot, strike, learn_z) && learn_paper_dist_ok(spot, strike) && e.price >= LEARN_PAPER_MIN_PRICE - 1e-9) {
                                        wait_sig = Some((e.side, e.price, now));
                                    }
                                }
                            }
                            Some((side, sig_price, t0)) => {
                                let ask_now = match side { Side::Yes => ask, Side::No => 1.0 - bid };
                                match learn_wait_step(sig_price, ask_now, now - t0) {
                                    LearnWait::Wait => {}
                                    LearnWait::Dipped => {
                                        wait_done = true;
                                        println!("[SIM] {} | learn wait {} skipped: ask {:.0}c against {:.0}c at the signal", ticker, side.as_str().to_uppercase(), ask_now * 100.0, sig_price * 100.0);
                                    }
                                    LearnWait::Buy => {
                                        wait_done = true;
                                        let (balance, allowed) = sim_state(ctx).await;
                                        let edge = models::Edge { side, price: ask_now, cents: models::ev_cents(p, side, ask_now), p_yes: p };
                                        let note = format!("learn wait buy | {:.0}s left | signal at {:.0}c, now {:.0}c with no dip of {:.0}c in {}s | BTC {:+.0} from the strike | sim balance ${:.2}",
                                            rem, sig_price * 100.0, ask_now * 100.0, LEARN_WAIT_DIP * 100.0, now - t0, spot - strike, balance);
                                        if allowed {
                                            sim_record(ctx, &ticker, strike, close_ts, spot, edge, LEARN_STAKE_DOLLARS.min(balance), "learn wait", &note).await;
                                        }
                                    }
                                }
                            }
                        }
                    }
                    let live_try = if learn_live_buys == 0 { learn_live_tries < LEARN_LIVE_TRIES } else { learn_live_buys < LEARN_LIVE_MAX_BUYS };
                    if REAL_RULES.contains(&"learn") && live_try && strike_crosses < CHOPPY_MAX_CROSSES && now - learn_live_last >= LEARN_REBUY_GAP_SECS && leg_on(ctx, false) && learn_bet_secs_ok(rem) {
                        let held = window_side;
                        if let Some(edge) = learn_entry(p, bid, ask).filter(|e| learn_far(eval_spot, strike, learn_z) && e.price >= LEARN_PAPER_MIN_PRICE - 1e-9).filter(|e| learn_live_buys == 0 || (held == Some(e.side.as_str()) && learn_net_edge(p, e) >= learn_live_best + LEARN_REBUY_STEP - 1e-9)) {
                            let net = learn_net_edge(p, &edge);
                            let balance = *ctx.balance.lock().unwrap();
                            let dollars = live_flat_stake(balance);
                            let allowed = { let b = ctx.book.lock().await; b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit) };
                            if (dollars / edge.price).floor() >= 1.0 && allowed && real_gate_ok(ctx, "learn", spot, strike, rem, edge.side) {
                                let p_side = match edge.side { Side::Yes => p, Side::No => 1.0 - p };
                                let note = format!("learning model buy {} | {:.0}s left | model {:.0}% against an ask of {:.0}c (market mid {:.0}c), {:.1}c over ask and fee | BTC {:+.0} from the strike | strike crossed {} times",
                                    learn_live_buys + 1, rem, p_side * 100.0, edge.price * 100.0, (bid + ask) / 2.0 * 100.0, net * 100.0, spot - strike, strike_crosses);
                                learn_live_tries += 1;
                                learn_live_last = now;
                                if enter(ctx, &ticker, strike, close_ts, spot, p, p, 0.0, edge, dollars, "BTC 15 min (learn)", "learn", &note).await {
                                    window_side = Some(edge.side.as_str());
                                    learn_live_tries = LEARN_LIVE_TRIES;
                                    learn_live_buys += 1;
                                    learn_live_best = learn_live_best.max(net);
                                } else if learn_live_buys > 0 {
                                    learn_live_buys = LEARN_LIVE_MAX_BUYS;
                                }
                            }
                        }
                    }
                    if REBUY_ON && !rebuy_done && leg_on(ctx, false) && learn_bet_secs_ok(rem) {
                        let held = { let b = ctx.book.lock().await; b.trades.iter().find(|t| t.live() && t.source == "bot" && t.ticker == ticker && t.result.is_none()).map(|t| (t.side.clone(), t.price)) };
                        if let Some((held_side, paid)) = held {
                            let (side, ask_now) = if held_side == "yes" { (Side::Yes, ask) } else { (Side::No, 1.0 - bid) };
                            let low = rebuy_low.map_or(ask_now, |l| l.min(ask_now));
                            rebuy_low = Some(low);
                            if let Some(edge) = rebuy_entry(p, side, ask_now, paid, low) {
                                let balance = *ctx.balance.lock().unwrap();
                                let dollars = live_stake(LEARN_LIVE_STAKE_DOLLARS.min(mode.max_order_dollars), true, ctx.stake_fraction, balance);
                                let allowed = { let b = ctx.book.lock().await; b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit) };
                                if (dollars / edge.price).floor() >= 1.0 && allowed {
                                    let p_side = match side { Side::Yes => p, Side::No => 1.0 - p };
                                    let note = format!("rebuy | {:.0}s left | paid {:.0}c, low {:.0}c, now {:.0}c | model {:.0}%, {:.1}c over ask and fee | BTC {:+.0} from the strike",
                                        rem, paid * 100.0, low * 100.0, ask_now * 100.0, p_side * 100.0, learn_net_edge(p, &edge) * 100.0, spot - strike);
                                    rebuy_done = true;
                                    enter(ctx, &ticker, strike, close_ts, spot, p, p, 0.0, edge, dollars, "BTC 15 min (rebuy)", "rebuy", &note).await;
                                }
                            }
                        }
                    }
                }
            }
        }

        // ---- sharp-rise slot ----------------------------------------------------------
        let sharp_sim = !SHARP_RISE_LIVE;
        if mode.sharp_slot && (sharp_sim || adaptive.sharp_enabled) && sharp_next < SHARP_CHECKS_SECS_LEFT.len() && rem <= SHARP_CHECKS_SECS_LEFT[sharp_next] {
            let on_time = rem >= SHARP_CHECKS_SECS_LEFT[sharp_next] - SHARP_SLACK_SECS as f64;
            sharp_next += 1;
            let trend = ctx.strikes.lock().unwrap().hour_trend(close_ts, strike);
            match (yes_bid, yes_ask, sharp_move(&mid_samples, now)) {
                (Some(bid), Some(ask), Some(moved)) if on_time => match sharp_entry(moved, bid, ask) {
                    Some(edge) if (if sharp_sim { sim_window_side } else { window_side }).map_or(false, |w| w != edge.side.as_str()) => {
                        println!("[SHARP] {} | {:.0}s left | {} @ {:.1}c is against the trade already made, skipped", ticker, rem, edge.side.as_str().to_uppercase(), edge.price * 100.0);
                    }
                    Some(edge) if !trend.map_or(false, |t| trend_agrees(t, edge.side)) => match trend {
                        Some(t) => println!("[TREND] {} | {:.0}s left | {} @ {:.1}c is against BTC's {:+.0}$ move over the prior hour, no trade", ticker, rem, edge.side.as_str().to_uppercase(), edge.price * 100.0, t),
                        None => println!("[TREND] {} | {:.0}s left | {} @ {:.1}c but no strike from an hour ago, no trade", ticker, rem, edge.side.as_str().to_uppercase(), edge.price * 100.0),
                    },
                    Some(edge) if trend.map_or(false, |t| trend_stretched(t, strike)) => {
                        println!("[TREND] {} | {:.0}s left | {} @ {:.1}c but BTC already moved {:+.0}$ over the prior hour, {:.1}% of the strike or more, no trade", ticker, rem, edge.side.as_str().to_uppercase(), edge.price * 100.0, trend.unwrap_or(0.0), TREND_MAX_MOVE * 100.0);
                    }
                    Some(edge) if side_is_falling(&mid_samples, edge.side, now) => {
                        println!("[FALLING] {} | {} @ {:.1}c has a falling price, no trade", ticker, edge.side.as_str().to_uppercase(), edge.price * 100.0);
                    }
                    Some(edge) if sharp_sim => {
                        let p_win = match edge.side { Side::Yes => edge.p_yes, Side::No => 1.0 - edge.p_yes };
                        let (balance, allowed) = sim_state(ctx).await;
                        let dollars = live_stake(settle_size(&mode, p_win, edge.price, balance, false), true, ctx.stake_fraction, balance);
                        let note = format!("sharp-rise slot | {:.0}s left | YES mid {:+.1}c in {} s | {} | assumed edge {:.2}c | sim balance ${:.2}", rem, moved * 100.0, SHARP_LOOKBACK_SECS, trend_label(trend), SHARP_EDGE * 100.0, balance);
                        if leg_on(ctx, true) && allowed && sim_record(ctx, &ticker, strike, close_ts, spot, edge, dollars, "sharp", &note).await {
                            sim_window_side.get_or_insert(edge.side.as_str());
                            sharp_next = SHARP_CHECKS_SECS_LEFT.len();
                            if SHARP_REAL && leg_on(ctx, false) && window_side.map_or(true, |w| w == edge.side.as_str()) {
                                let real_ok = { let b = ctx.book.lock().await; b.can_record("bot") && !b.daily_stopped(ctx.daily_loss_limit) };
                                let real = live_flat_stake(*ctx.balance.lock().unwrap());
                                if real_ok && (real / edge.price).floor() >= 1.0 {
                                    let real_note = note.split(" | sim balance").next().unwrap_or(&note).to_string();
                                    if enter(ctx, &ticker, strike, close_ts, spot, edge.p_yes, edge.p_yes, moved, edge, real, "BTC 15 min (sharp rise)", "sharp", &real_note).await {
                                        window_side = Some(edge.side.as_str());
                                    }
                                }
                            }
                        }
                    }
                    Some(edge) => {
                        let p_win = match edge.side { Side::Yes => edge.p_yes, Side::No => 1.0 - edge.p_yes };
                        let balance = *ctx.balance.lock().unwrap();
                        let dollars = live_stake(settle_size(&mode, p_win, edge.price, ctx.bankroll_dollars, false), ctx.is_live(), ctx.stake_fraction, balance);
                        let count = (dollars / edge.price).floor();
                        let allowed = { let b = ctx.book.lock().await; b.can_record("bot") && b.open_on(&ticker) < mode.bets_per_window && !(ctx.is_live() && b.daily_stopped(ctx.daily_loss_limit)) };
                        if count >= 1.0 && allowed {
                            let note = format!("sharp-rise slot | {:.0}s left | YES mid {:+.1}c in {} s | {} | assumed edge {:.2}c", rem, moved * 100.0, SHARP_LOOKBACK_SECS, trend_label(trend), SHARP_EDGE * 100.0);
                            if enter(ctx, &ticker, strike, close_ts, spot, edge.p_yes, edge.p_yes, moved, edge, dollars, "BTC 15 min (sharp rise)", "sharp", &note).await {
                                window_side = Some(edge.side.as_str());
                                // One sharp-rise trade a window: the later checks are skipped.
                                sharp_next = SHARP_CHECKS_SECS_LEFT.len();
                            }
                        } else if count < 1.0 {
                            println!("[STAKE] {} | {:.0}s left | ${:.2} buys no contract at {:.1}c (balance ${:.2}), no trade", ticker, rem, dollars, edge.price * 100.0, balance);
                        }
                    }
                    None => println!("[SHARP] {} | {:.0}s left | YES mid {:+.1}c in {} s, YES {:.0}c/{:.0}c | fits no rule, no trade", ticker, rem, moved * 100.0, SHARP_LOOKBACK_SECS, bid * 100.0, ask * 100.0),
                },
                _ => println!("[SHARP] {} | {:.0}s left | no price history for the check, no trade", ticker, rem),
            }
        }

        // ---- reversal slot, paper only ----------------------------------------------
        if REVERSAL_ON && mode.sharp_slot && !reversal_done && rem >= REVERSAL_MIN_SECS_LEFT && rem <= REVERSAL_MAX_SECS_LEFT {
            if let (Some(bid), Some(ask)) = (yes_bid, yes_ask) {
                if let Some(edge) = dip_reference(&quote_samples, now).and_then(|(tb, ta)| reversal_entry(bid, ask, tb, ta)) {
                    reversal_done = true;
                    let (balance, allowed) = sim_state(ctx).await;
                    let note = format!("reversal | {:.0}s left | {} ask up {:.0}c+ in about a minute to {:.0}c | BTC {:+.3}% from the strike | assumed edge {:.0}c | sim balance ${:.2}", rem, edge.side.as_str().to_uppercase(), REVERSAL_MIN_RISE * 100.0, edge.price * 100.0, (spot / strike - 1.0) * 100.0, REVERSAL_EDGE * 100.0, balance);
                    if leg_on(ctx, true) && allowed && sim_record(ctx, &ticker, strike, close_ts, spot, edge, SIM_STAKE_DOLLARS, "reversal", &note).await {
                        sim_window_side.get_or_insert(edge.side.as_str());
                    }
                }
            }
        }

        // ---- settlement engine -------------------------------------------------------
        if last_minute {
            // Millisecond time left and the feed's measured lag keep the known/unknown
            // split aligned to the actual print timestamps.
            let now_ms = chrono::Utc::now().timestamp_millis();
            let rem_s = (close_ts * 1000 - now_ms) as f64 / 1000.0;
            let (est, feed_fresh, sigma_1s, anchor) = {
                let b = ctx.brti.lock().unwrap();
                let fresh = b.fresh(now);
                // Per-second vol: the larger of the last ten minutes of prints and the 15-minute
                // candle vol scaled to one second. The tick estimate alone is built from the calm
                // minutes before close and understated a $40 final-minute move (z = -2.8).
                let s_tick = b.sigma_1s().unwrap_or(0.00005);
                let s_candle = ctx.vol.lock().unwrap().sigma_15m().map(|s| s / 30.0).unwrap_or(0.0);
                let s1 = s_tick.max(s_candle);
                let anchor = b.anchor(now_ms);
                let lag = (now_ms as f64 / 1000.0 - b.as_of as f64).clamp(1.0, 10.0);
                let est = match (fresh, anchor) {
                    (true, Some(a)) => settle::estimate(&b.raw, rem_s, lag, a, s1, ctx.settle_noise_dollars, strike),
                    _ => None,
                };
                (est, fresh, s1, anchor)
            };
            // Analytics engine: the unknown stretch runs from its newest print, not from now.
            let a_secs = rem_s + (now_ms as f64 / 1000.0 - engine_as_of as f64).clamp(1.0, 10.0);
            let a_p = engine.compute_true_yes_probability(a_secs);
            let a_signal = match (yes_bid, yes_ask) {
                (Some(bid), Some(ask)) => engine.evaluate_signal(
                    &KalshiBookTop { yes_bid: bid, yes_ask: ask, no_bid: 1.0 - ask, no_ask: 1.0 - bid, updated_at: book_updated },
                    a_secs,
                    Instant::now(),
                    mode.settle_min_edge_cents,
                ),
                _ => ExecutionSignal::Hold,
            };
            let a_label = format!("analytics P(up) {} {}", a_p.map_or("-".to_string(), |p| format!("{:.1}%", p * 100.0)), match &a_signal {
                ExecutionSignal::Hold => "hold".to_string(),
                ExecutionSignal::PostMaker { side, price_dollars, .. } => format!("maker {:?} @ {:.1}c", side, price_dollars * 100.0),
                ExecutionSignal::SnipeTaker { side, net_edge_cents, .. } => format!("taker {:?} {:+.2}c", side, net_edge_cents),
            });
            // Resting orders need tracking this bot does not have, so that branch only logs.
            if let ExecutionSignal::PostMaker { side, price_dollars, contracts, ev_cents } = &a_signal {
                if !maker_logged {
                    println!("[MAKER IDEA] {} | {:?} x{} @ {:.1}c, {:+.2}c expected | not placed", ticker, side, contracts, price_dollars * 100.0, ev_cents);
                    maker_logged = true;
                }
            }
            let anchor_label = anchor.map_or("-".to_string(), |a| if a.from_coinbase { format!("coinbase+basis {:.2} ({:.1}s old)", a.price, a.age) } else { format!("brti print {:.2} ({:.1}s old)", a.price, a.age) });
            if let Some(est) = est {
                if let Some(mark) = calib_marks.first().copied() {
                    if rem <= mark as f64 {
                        calib.push((rem as i64, est.mean, est.sd, est.p_yes, a_p));
                        calib_marks.remove(0);
                    }
                }
                if !final_done && leg_on(ctx, true) && (FINAL_MIN_SECS_LEFT..=FINAL_MAX_SECS_LEFT).contains(&rem) {
                    if let Some(fe) = yes_bid.zip(yes_ask).and_then(|(bid, ask)| final_entry(est.mean, est.p_yes, strike, bid, ask)) {
                        final_done = true;
                        let note = format!("final rule | {:.0}s left | settlement projected {:.2} ({:+.2} from the strike, known {}/60 prints) | engine {:.1}% against an ask of {:.0}c",
                            rem, est.mean, est.mean - strike, est.known_prints, match fe.side { Side::Yes => est.p_yes, Side::No => 1.0 - est.p_yes } * 100.0, fe.price * 100.0);
                        sim_record(ctx, &ticker, strike, close_ts, spot, fe, SIM_STAKE_DOLLARS, "final", &note).await;
                    }
                }
                let edge = best_edge(est.p_yes, yes_ask, no_ask).filter(|e| e.price >= 0.05 && e.price <= mode.max_price);
                if now - last_print >= 5 {
                    println!(
                        "[SETTLE] {} | {}s left | known {}/60 | est {:.2} ± {:.2} vs strike {:.2} ({:+.2}) | P(up) {:.1}% | yes {}c/{}c | best {} {:+.2}c | sigma1s {:.4}% | anchor {} | {}",
                        ticker, rem as i64, est.known_prints, est.mean, est.sd, strike, est.mean - strike, est.p_yes * 100.0,
                        yes_bid.map_or("-".into(), |b| format!("{:.0}", b * 100.0)), yes_ask.map_or("-".into(), |a| format!("{:.0}", a * 100.0)),
                        edge.map_or("-".into(), |e| e.side.as_str().to_uppercase()), edge.map_or(0.0, |e| e.cents), sigma_1s * 100.0, anchor_label, a_label
                    );
                    last_print = now;
                }
                if let Some(s) = &ctx.supa {
                    let (push, save) = (now_ms - last_live_ms >= ctx.viewers.push_gap_ms(now_ms), now - last_status >= STATUS_DB_SECS);
                    if push || save {
                        let st = json!({
                            "kind": "status", "source": "bot", "mode": ctx.mode_label(), "live": ctx.is_live(),
                            "ticker": ticker, "close_time": chrono::DateTime::from_timestamp(close_ts, 0).map(|d| d.to_rfc3339()),
                            "seconds_to_close": rem as i64, "spot": spot, "strike": strike, "vol_window": est.sd / strike,
                            "yes_bid_cents": yes_bid.map(|b| (b * 100.0).round() as i64),
                            "yes_ask_cents": yes_ask.map(|a| (a * 100.0).round() as i64),
                            "no_ask_cents": no_ask.map(|a| (a * 100.0).round() as i64),
                            "model_prob": est.p_yes, "edge_cents": edge.map(|e| e.cents),
                            "side": edge.map(|e| e.side.as_str()), "price_cents": edge.map(|e| (e.price * 100.0).round() as i64),
                            "message": format!("settlement engine | {}/60 prints known | est {:.2} ± {:.2} | strike {:.2} | {}", est.known_prints, est.mean, est.sd, strike, a_label),                        });
                        let quote = live_quote(ctx, &st, close_ts);
                        s.broadcast("kalshirust", "status", &quote);
                        last_live_ms = now_ms;
                        if save {
                            s.patch_config(json!({ "live_status": quote }));
                            s.event(st);
                            last_status = now;
                        }
                    }
                }
                if let Some(edge) = edge {
                    let settle_p_win = match edge.side { Side::Yes => est.p_yes, Side::No => 1.0 - est.p_yes };
                    let a_agrees = match &a_signal {
                        ExecutionSignal::SnipeTaker { side, .. } => matches!((side, edge.side), (analytics::Side::Yes, Side::Yes) | (analytics::Side::No, Side::No)),
                        _ => false,
                    };
                    let a_p_win = a_p.map(|p| match edge.side { Side::Yes => p, Side::No => 1.0 - p });
                    // With both engines in play the lower win chance is the one that counts.
                    let p_win = if ctx.analytics_veto { a_p_win.map_or(0.0, |a| settle_p_win.min(a)) } else { settle_p_win };
                    // Before 3 settlement prints exist the estimate is a projection, so the bar is
                    // higher: at least 90% and 3c of edge. With prints in hand the mode's floor applies.
                    // Big-win trades (a $5 stake pays $3 or more, i.e. price <= 62.5c) are worth
                    // taking at the mode's floor even on a projection: at 80% they clear +15c a
                    // contract after fees.
                    let projection = est.known_prints < 3 && edge.price > BIG_WIN_MAX_PRICE;
                    let (pwin_floor, known_floor) = if bets_settle == 0 {
                        (if projection { mode.settle_min_pwin.max(0.9) } else { mode.settle_min_pwin }, mode.settle_min_known)
                    } else {
                        (mode.settle_second_min_pwin, mode.settle_second_min_known)
                    };
                    let edge_floor = if projection { mode.settle_min_edge_cents.max(3.0) } else { mode.settle_min_edge_cents };
                    // A sure bet: a near-certain call resting on published settlement prints. In the
                    // live record every call at this level from 45 s down has been right.
                    let sure = p_win >= mode.settle_second_min_pwin && est.known_prints >= mode.settle_second_min_known;
                    let dollars = settle_size(&mode, p_win, edge.price, ctx.bankroll_dollars, sure);
                    // Expected profit on the whole stake: what ranks trades, since a 5c edge on a
                    // 30c contract is worth five times a 5c edge on a 93c one.
                    let ev_dollars = (dollars / edge.price).floor() * edge.cents / 100.0;
                    let settle_ok = in_price_band(mode.price_bands, edge.price) && bets_settle < mode.settle_trades && now - last_settle_entry >= SETTLE_REENTRY_SECS && rem >= SETTLE_MIN_SECS_LEFT && edge.cents >= edge_floor && ev_dollars >= mode.min_ev_dollars && settle_p_win >= pwin_floor && est.known_prints >= known_floor && window_side.map_or(true, |w| w == edge.side.as_str());
                    let analytics_ok = !ctx.analytics_veto || (a_agrees && p_win >= pwin_floor);
                    if settle_ok && !analytics_ok && !veto_logged {
                        println!("[VETO] {} | settlement math: buy {} @ {:.1}c at {:.1}% | {} | no trade", ticker, edge.side.as_str().to_uppercase(), edge.price * 100.0, settle_p_win * 100.0, a_label);
                        veto_logged = true;
                    }
                    let falling = settle_ok && analytics_ok && mode.sharp_slot && side_is_falling(&mid_samples, edge.side, now);
                    if falling && !falling_logged {
                        println!("[FALLING] {} | {} @ {:.1}c has a falling price, no trade", ticker, edge.side.as_str().to_uppercase(), edge.price * 100.0);
                        falling_logged = true;
                    }
                    let cushion_ok = rem > 90.0 || brti_tracker.passes_cushion_guard(edge.side, eval_spot, strike, rem, min_strike_cushion_usd);
                    if settle_ok && analytics_ok && !falling && !cushion_ok && !cushion_told {
                        cushion_told = true;
                        log::debug!("{} | settle {} @ {:.0}c skipped: under ${:.2} past the strike on the projected settlement with {:.0}s left", ticker, edge.side.as_str(), edge.price * 100.0, min_strike_cushion_usd, rem);
                    }
                    if settle_ok && analytics_ok && !falling && cushion_ok {
                        let count = (dollars / edge.price).floor() as u32;
                        let allowed = { let b = ctx.book.lock().await; b.can_record("bot") && b.open_on(&ticker) < mode.bets_per_window && !(ctx.is_live() && b.daily_stopped(ctx.daily_loss_limit)) };
                        if count >= 1 && allowed {
                            last_settle_entry = now;
                            let file_size = match &a_signal { ExecutionSignal::SnipeTaker { contracts, .. } => *contracts, _ => 0 };
                            let note = format!("settlement engine{} | {}s left | {}/60 prints known | est {:.2} ± {:.2} vs strike {:.2} | {} | analytics alone would size {} contracts", if sure && mode.kelly_mult <= 0.0 && mode.sure_mult > 1.0 { " | sure bet, stake raised" } else { "" }, rem as i64, est.known_prints, est.mean, est.sd, strike, a_label, file_size);
                            let p_yes_used = match edge.side { Side::Yes => p_win, Side::No => 1.0 - p_win };
                            if enter(ctx, &ticker, strike, close_ts, spot, p_yes_used, a_p.unwrap_or(est.p_yes), 0.0, edge, dollars, "BTC 15 min (last minute)", "settle", &note).await {
                                bets_settle += 1;
                                window_side = Some(edge.side.as_str());
                            }
                        }
                    }
                }
            } else if now - last_print >= 5 {
                println!("[SETTLE] {} | {}s left | BRTI feed {} | yes {}c/{}c", ticker, rem as i64, if feed_fresh { "ok, warming up" } else { "STALE" },
                    yes_bid.map_or("-".into(), |b| format!("{:.0}", b * 100.0)), yes_ask.map_or("-".into(), |a| format!("{:.0}", a * 100.0)));
                last_print = now;
            }
            continue;
        }

        // ---- early engine -----------------------------------------------------------
        if spot <= 0.0 {
            continue;
        }
        let horizon = (rem - SETTLEMENT_LEAD_SECS).max(5.0);
        let (sigma, momentum) = {
            let v = ctx.vol.lock().unwrap();
            (v.sigma_for(horizon), v.momentum(MOMENTUM_LOOKBACK_SECS))
        };
        let Some(sigma) = sigma else {
            if now - last_print >= 15 {
                println!("[*] waiting for volatility data...");
                last_print = now;
            }
            continue;
        };
        let p_gbm = clamp_prob(prob_above(spot, strike, sigma));
        let mom = momentum.unwrap_or(0.0);
        let p_raw = prob_above(spot * (ctx.momentum_weight * mom).exp(), strike, sigma);
        let market_mid = match (yes_ask, yes_bid) {
            (Some(a), Some(b)) => Some((a + b) / 2.0),
            (a, b) => a.or(b),
        };
        let p_yes = clamp_prob(match market_mid {
            Some(m) => m + ctx.model_weight * (clamp_prob(p_raw) - m),
            None => p_raw,
        });
        let edge = best_edge(p_yes, yes_ask, no_ask).filter(|e| tradable_price(e.price) && !clamp_binding(p_raw));

        if now - last_print >= 15 {
            println!(
                "[TICK] {} | {}s left | spot {:.2} vs strike {:.2} ({:+.3}%) | gbm {:.1}% mom {:+.3}% -> model P(up) {:.1}% | yes {}c/{}c | best {} {:+.2}c | {}",
                ticker, rem as i64, spot, strike, (spot / strike - 1.0) * 100.0, p_gbm * 100.0, mom * 100.0, p_yes * 100.0,
                yes_bid.map_or("-".into(), |b| format!("{:.0}", b * 100.0)),
                yes_ask.map_or("-".into(), |a| format!("{:.0}", a * 100.0)),
                edge.map_or("-".into(), |e| e.side.as_str().to_uppercase()), edge.map_or(0.0, |e| e.cents), mode.name
            );
            last_print = now;
        }
        if let Some(s) = &ctx.supa {
            let now_ms = chrono::Utc::now().timestamp_millis();
            let (push, save) = (now_ms - last_live_ms >= ctx.viewers.push_gap_ms(now_ms), now - last_status >= STATUS_DB_SECS);
            if push || save {
                let mut st = json!({
                    "kind": "status", "source": "bot", "mode": ctx.mode_label(), "live": ctx.is_live(),
                    "ticker": ticker, "close_time": chrono::DateTime::from_timestamp(close_ts, 0).map(|d| d.to_rfc3339()),
                    "seconds_to_close": rem as i64, "spot": spot, "strike": strike, "vol_window": sigma,
                    "yes_bid_cents": yes_bid.map(|b| (b * 100.0).round() as i64),
                    "yes_ask_cents": yes_ask.map(|a| (a * 100.0).round() as i64),
                    "no_ask_cents": no_ask.map(|a| (a * 100.0).round() as i64),
                    "model_prob": p_yes,
                    "chart_prob": gap_p,
                    "edge_cents": edge.map(|e| e.cents),
                    "side": edge.map(|e| e.side.as_str()),
                    "price_cents": edge.map(|e| (e.price * 100.0).round() as i64),
                    "message": format!("gbm {:.1}% | 2m momentum {:+.3}% | momentum weight {:.2} | model weight {:.2}", p_gbm * 100.0, mom * 100.0, ctx.momentum_weight, ctx.model_weight),                });
                let quote = live_quote(ctx, &st, close_ts);
                s.broadcast("kalshirust", "status", &quote);
                last_live_ms = now_ms;
                if save {
                    st["features"] = with_learn_p(market_features(&ctx.vol.lock().unwrap(), book.depth(FEATURE_DEPTH_CENTS), now), learn_p);
                    s.patch_config(json!({ "live_status": quote }));
                    s.event(st);
                    last_status = now;
                }
            }
        }

        let Some(edge) = edge else { continue };
        let in_window = rem >= mode.min_secs_left && rem <= mode.max_secs_left;
        if !mode.early_engine || bets_early >= mode.bets_per_window || !in_window || edge.cents < mode.min_edge_cents || now - last_early_attempt < SETTLE_REENTRY_SECS {
            continue;
        }
        let allowed = { let b = ctx.book.lock().await; b.can_record("bot") && b.open_on(&ticker) < mode.bets_per_window && !(ctx.is_live() && b.daily_stopped(ctx.daily_loss_limit)) };
        // Sized by the odds it just computed, never the mode's whole cap.
        let early_p_win = match edge.side { Side::Yes => p_yes, Side::No => 1.0 - p_yes };
        let early_dollars = settle_size(&mode, early_p_win, edge.price, ctx.bankroll_dollars, false);
        if !allowed || (early_dollars / edge.price).floor() < 1.0 || !in_price_band(mode.price_bands, edge.price) {
            continue;
        }
        last_early_attempt = now;
        let note = format!("early engine | {}s left | gbm {:.1}% | momentum {:+.3}% | model weight {:.2}", rem as i64, p_gbm * 100.0, mom * 100.0, ctx.model_weight);
        if enter(ctx, &ticker, strike, close_ts, spot, p_yes, p_gbm, mom, edge, early_dollars, "BTC 15 min", "vitaegis", &note).await {
            bets_early += 1;
        }
    }

    // Scored on its own task, so the search for the next window starts at the close.
    if !calib.is_empty() || !learn_samples.is_empty() {
        tokio::spawn(score_window(ctx.clone(), ticker, strike, close_ts, calib, learn_samples, analog_vecs));
    }
    Ok(())
}

/// Reads the closed window's settlement value off the feed, scores the estimates against it and learns the window.
async fn score_window(ctx: Arc<Ctx>, ticker: String, strike: f64, close_ts: i64, calib: Vec<(i64, f64, f64, f64, Option<f64>)>, learn_samples: Vec<online::Sample>, analog_vecs: Vec<[f64; 7]>) {
    if !calib.is_empty() {
        sleep(Duration::from_secs(5)).await;
        let settled = {
            let b = ctx.brti.lock().unwrap();
            b.rolling_at_time(close_ts)
        };
        if let Some(s) = settled {
            let outcome = if s >= strike { "YES" } else { "NO" };
            println!("[SETTLE CHECK] {} settled {:.2} vs strike {:.2} -> {}", ticker, s, strike, outcome);
            if let Some(rp) = replay::global() {
                rp.record("outcome", chrono::Utc::now().timestamp_millis(), json!({ "ticker": ticker, "floor_strike": strike, "settled": s, "yes": s >= strike }));
            }
            let mut lines = Vec::new();
            for (secs, mean, sd, p, a) in &calib {
                let z = if *sd > 0.0 { (s - mean) / sd } else { 0.0 };
                let called = if *p >= 0.5 { "YES" } else { "NO" };
                let a_called = a.map(|x| if x >= 0.5 { "YES" } else { "NO" });
                lines.push(format!("{}s: est {:.2} ± {:.2} (z {:+.2}) P(up) {:.0}% -> called {} {} [analytics {} {}]", secs, mean, sd, z, p * 100.0, called, if called == outcome { "ok" } else { "MISS" },
                    a.map_or("-".to_string(), |x| format!("{:.0}%", x * 100.0)), a_called.map_or("-", |c| if c == outcome { "ok" } else { "MISS" })));
                let _ = std::fs::OpenOptions::new().create(true).append(true).open("settle_calib.jsonl").and_then(|mut f| {
                    use std::io::Write;
                    writeln!(f, "{}", json!({ "ticker": ticker, "strike": strike, "settled": s, "secs_left": secs, "mean": mean, "sd": sd, "p_yes": p, "z": z, "correct": called == outcome, "analytics_p_yes": a, "analytics_correct": a_called.map(|c| c == outcome) }))
                });
            }
            for l in &lines {
                println!("               {}", l);
            }
            if let Some(sup) = &ctx.supa {
                sup.event(json!({ "kind": "status", "source": "bot", "mode": ctx.mode_label(), "live": ctx.is_live(), "ticker": ticker, "strike": strike, "spot": s,
                    "seconds_to_close": 0, "message": format!("settled {:.2} ({}) | {}", s, outcome, lines.join(" | ")) }));
            }
        }
    }

    // Learn the window: every second it saw, against how it settled.
    if !learn_samples.is_empty() {
        if calib.is_empty() {
            sleep(Duration::from_secs(5)).await;
        }
        let settled = ctx.brti.lock().unwrap().rolling_at_time(close_ts);
        if let Some(s) = settled {
            ctx.analog.lock().unwrap().record_window(&ticker, &analog_vecs, s >= strike);
            let (summary, windows) = {
                let mut l = ctx.learner.lock().unwrap();
                l.learn(&learn_samples, s >= strike);
                l.save(LEARNER_FILE);
                (l.summary(), l.windows)
            };
            println!("[LEARN] {} | learned {} seconds, settled {} | {}", ticker, learn_samples.len(), if s >= strike { "YES" } else { "NO" }, summary);
            if windows % 4 == 0 {
                if let Some(sup) = &ctx.supa {
                    sup.event(json!({ "kind": "learn", "source": "bot", "mode": ctx.mode_label(), "live": ctx.is_live(), "ticker": ticker,
                        "title": "Up/down model", "subtitle": format!("{} windows learned", windows), "message": summary }));
                }
            }
        }
    }
}

/// Record a trade, placing it first when live. True when a position now exists.
#[allow(clippy::too_many_arguments)]
async fn enter(
    ctx: &Arc<Ctx>,
    ticker: &str,
    strike: f64,
    close_ts: i64,
    spot: f64,
    p_yes: f64,
    p_gbm: f64,
    momentum: f64,
    edge: models::Edge,
    dollars: f64,
    title: &str,
    tag: &str,
    note: &str,
) -> bool {
    if REMOVED_RULES.contains(&tag) {
        return false;
    }
    let now = chrono::Utc::now().timestamp();
    if !ctx.funded() {
        println!("[LIVE] {} {} signal skipped: {}", ticker, tag, waiting_message(*ctx.balance.lock().unwrap()));
        return false;
    }
    if ctx.is_live() && !REAL_RULES.contains(&tag) {
        println!("[LIVE] {} {} signal skipped: real money trades only {:?}", ticker, tag, REAL_RULES);
        return false;
    }
    if choppy_window_skip(ctx, ticker, close_ts, tag, false) {
        return false;
    }
    if ctx.is_live() {
        let held_ids: Vec<String> = { let b = ctx.book.lock().await; b.trades.iter().filter(|t| t.live() && t.source == "bot" && t.ticker == ticker).map(|t| t.client_order_id.clone()).collect() };
        let held = held_ids.len();
        if !real_slot_open(&held_ids, tag) {
            println!("[LIVE] {} {} signal skipped: {} real bets already this window", ticker, tag, held);
            return false;
        }
    }
    if ctx.is_live() && cashed_out(ticker) {
        return false;
    }
    if tag != "rebuy" && near_strike_skip(spot, strike, close_ts - now) {
        println!("[SIGNAL] {} | {} {} @ {:.1}c skipped: BTC ${:.0} from the strike with {}s left", ticker, tag, edge.side.as_str().to_uppercase(), edge.price * 100.0, (spot - strike).abs(), close_ts - now);
        return false;
    }
    if mid_band_skip(edge.price, close_ts - now) {
        println!("[SIGNAL] {} | {} {} @ {:.1}c skipped: 60-69c with {}s left", ticker, tag, edge.side.as_str().to_uppercase(), edge.price * 100.0, close_ts - now);
        return false;
    }
    if let Some(held) = against_window_side(ctx, ticker, false, edge.side).await {
        println!("[SIGNAL] {} | {} {} @ {:.1}c skipped: this window already bet {}", ticker, tag, edge.side.as_str().to_uppercase(), edge.price * 100.0, held.to_uppercase());
        return false;
    }
    let dollars = if ctx.is_live() {
        let b = ctx.book.lock().await;
        if let Some(why) = real_entry_problem(ctx, ticker, tag, strike, close_ts, spot, edge.side, &b.trades) {
            println!("[LIVE] {} {} {} @ {:.1}c skipped: {}", ticker, tag, edge.side.as_str().to_uppercase(), edge.price * 100.0, why);
            if let Some(s) = &ctx.supa {
                s.event(json!({ "kind": "skip", "mode": ctx.mode_label(), "live": true, "ticker": ticker, "message": format!("{} skipped: {}", tag, why) }));
            }
            return false;
        }
        let p_side = match edge.side { Side::Yes => p_yes, Side::No => 1.0 - p_yes };
        let balance = *ctx.balance.lock().unwrap();
        let normal = real_stake(&b.trades, tag, balance, p_side, edge.price);
        let zone = streak_zone_stake();
        let share = streak_zone_share_from(env::var("STREAK_ZONE_SHARE").ok().as_deref());
        let mut d = streak_real_stake(zone, share, balance, normal);
        if let Some(z) = zone {
            if d == z {
                println!("[STREAK] {} {} | win streak zone: real stake ${:.0} (usual ${:.2})", ticker, tag, z, normal);
            } else {
                println!("[STREAK] {} {} | win streak zone, but the balance ${:.2} does not cover ${:.0} and its fee: real stake ${:.2} (usual ${:.2})", ticker, tag, balance, z, d, normal);
            }
        }
        let cap = breaker::config_from_env().max_window_loss_usd;
        if cap > 0.0 {
            let at_risk: f64 = b.trades.iter().filter(|t| t.live() && t.ticker == ticker).map(|t| t.cost + t.fee).sum();
            d = d.min((cap - at_risk).max(0.0));
        }
        d
    } else {
        dollars
    };
    if ctx.is_live() && (dollars / edge.price).floor() < 1.0 {
        println!("[LIVE] {} {} skipped: no stake at {:.0}c on the sizing chance", ticker, tag, edge.price * 100.0);
        return false;
    }
    if ctx.is_live() && ctx.maker.is_some() {
        return start_maker_entry(ctx, ticker, strike, close_ts, spot, p_yes, p_gbm, momentum, edge, dollars, title, tag, note);
    }
    let limit = if !ctx.is_live() { edge.price } else if tag == "dip" || tag == "chart" { dip_limit(edge.price) } else if matches!(tag, "comeback" | "comeback8" | "hermes") { comeback_limit(edge.price, edge.cents) } else { ioc_limit(edge.price) };
    let mut count = (dollars / limit).floor() as u32;
    let mut price = edge.price;
    let mut fee = if tag == "fav" { 0.0 } else { taker_fee(edge.price) * count as f64 };
    let client_order_id = format!("{}-{}-{}", tag, ticker, chrono::Utc::now().timestamp_millis());
    println!(
        "[SIGNAL] {} | buy {} x{} @ {:.1}c (${:.2}, fee ${:.2}) | P(win) {:.1}% | edge {:+.2}c | {} | {}",
        ticker, edge.side.as_str().to_uppercase(), count, price * 100.0, count as f64 * price, fee,
        match edge.side { Side::Yes => p_yes, Side::No => 1.0 - p_yes } * 100.0, edge.cents, note, ctx.mode_label()
    );
    let order_id = if ctx.is_live() {
        let sent = Instant::now();
        let placed = place_order(ctx, ticker, edge.side, limit, count, &client_order_id, None).await;
        let took_ms = sent.elapsed().as_millis();
        match placed {
            Ok(fill) if fill.filled <= 0.0 => {
                println!("[LIVE] order {} got no fill up to {:.1}c (ask was {:.1}c): the book moved, nothing bought | {} ms", fill.order_id, limit * 100.0, edge.price * 100.0, took_ms);
                if let Some(s) = &ctx.supa {
                    s.event(json!({ "kind": "error", "mode": ctx.mode_label(), "live": true, "ticker": ticker, "message": format!("no fill up to {:.1}c, ask was {:.1}c (book moved), nothing bought", limit * 100.0, edge.price * 100.0) }));
                }
                return false;
            }
            Ok(fill) => {
                // Whole contracts on the record; fills smaller than one still count as one.
                count = (fill.filled.round() as u32).max(1);
                if let Some(avg) = fill.average_price {
                    price = v2_fill_cost(edge.side, avg, limit);
                }
                fee = match fill.fee_per_contract {
                    Some(per) => per * fill.filled,
                    None => taker_fee(price) * fill.filled,
                };
                println!("[LIVE ORDER] {} filled {:.2} @ {:.2}c, fee ${:.2} -> order {} | {} ms", ticker, fill.filled, price * 100.0, fee, fill.order_id, took_ms);
                Some(fill.order_id)
            }
            Err(e) => {
                eprintln!("[!] Order failed: {}", e);
                if let Some(s) = &ctx.supa {
                    s.event(json!({ "kind": "error", "mode": ctx.mode_label(), "live": true, "ticker": ticker, "message": format!("order: {}", e) }));
                }
                return false;
            }
        }
    } else {
        println!("[PAPER] would buy {} {} x{} @ {:.1}c (LIVE_TRADING=false)", edge.side.as_str().to_uppercase(), ticker, count, price * 100.0);
        None
    };
    ctx.book.lock().await.record(
        Trade {
            mode: ctx.mode_label(),
            source: "bot".into(),
            ticker: ticker.to_string(),
            title: title.to_string(),
            side: edge.side.as_str().into(),
            price,
            count,
            cost: count as f64 * price,
            fee,
            model_prob: p_yes,
            gbm_prob: p_gbm,
            momentum,
            edge_cents: edge.cents,
            spot,
            strike,
            placed_ts: now,
            close_ts,
            client_order_id,
            order_id,
            result: None,
            pnl: None,
            note: String::new(),
            exit: None,
        },
        ctx.supa.as_ref(),
        note,
    );
    true
}

/// The Buy UP / Buy DOWN buttons on the site queue rows in `kalshirust_orders`; this loop places each one once,
/// live only, as an immediate-or-cancel order near the ask, and writes back what happened. The stakes the site
/// may ask for are fixed, and a request older than MANUAL_MAX_AGE_SECS is refused, not bought late.
const MANUAL_DOLLARS: [f64; 3] = [5.0, 10.0, 20.0];
const MANUAL_MAX_AGE_SECS: i64 = 20;
/// Dec 8, the owner on clicks that stuck when the price moved: pay up to 3c over the ask. The ask is the window's own
/// stream (`LiveQuote`), not a second REST read, which was 2c or more behind on four failed clicks that evening. An order
/// that gets no fill is sent again at the same limit for MANUAL_RETRY, so a click never pays more than 3c over the ask
/// it was priced on. The queue is read every MANUAL_POLL.
const MANUAL_CUSHION: f64 = 0.03;
const MANUAL_RETRY: Duration = Duration::from_millis(2_000);
const MANUAL_RETRY_GAP: Duration = Duration::from_millis(300);
const MANUAL_POLL: Duration = Duration::from_millis(250);
/// The stream only speaks when the book moves; past this age the REST quote is read instead.
const LIVE_QUOTE_MAX_AGE: Duration = Duration::from_secs(10);

/// The open window's top of book as the stream last gave it, shared with the Buy buttons.
#[derive(Clone)]
struct LiveQuote {
    ticker: String,
    strike: f64,
    close_ts: i64,
    yes_bid: Option<f64>,
    yes_ask: Option<f64>,
    at: Instant,
    /// YES and NO bid contracts at the top level and within FEATURE_DEPTH_CENTS of it, logged each second.
    depth: Option<[f64; 4]>,
}

impl LiveQuote {
    /// The ask for `side` of `ticker`, if this is that window's book and it is fresh.
    fn ask(&self, ticker: &str, side: Side, now: Instant) -> Option<f64> {
        if self.ticker != ticker || now.saturating_duration_since(self.at) > LIVE_QUOTE_MAX_AGE {
            return None;
        }
        self.side_ask(side)
    }

    /// The last bid the stream gave for `side` of `ticker`, however old: what a sale of that side is priced on.
    fn bid(&self, ticker: &str, side: Side) -> Option<f64> {
        if self.ticker != ticker {
            return None;
        }
        match side {
            Side::Yes => self.yes_bid,
            Side::No => self.yes_ask.map(|a| ((1.0 - a) * 100.0).round() / 100.0),
        }
    }

    /// The last ask the stream gave for `side`, however old: a quiet book has not moved.
    fn side_ask(&self, side: Side) -> Option<f64> {
        match side {
            Side::Yes => self.yes_ask,
            Side::No => self.yes_bid.map(|b| ((1.0 - b) * 100.0).round() / 100.0),
        }
    }
}

fn manual_limit(ask: f64) -> f64 {
    ((ask + MANUAL_CUSHION).min(0.99) * 100.0).round() / 100.0
}

/// A limit buy from the site (a row with `limit_cents`) that is waiting for its price. Dec 8, the owner: "if it
/// reaches X then buy at that price". The bot holds it (status `waiting`) and, once the stream's ask for the side is
/// at the limit or under, sends an immediate-or-cancel order at the limit, so it never pays more than the price asked.
/// It waits until it fills, the site cancels it, or the window closes. A touch that gets no fill keeps waiting and
/// tries again after MANUAL_LIMIT_RETRY.
struct WaitingLimit {
    id: String,
    ticker: String,
    side: Side,
    dollars: f64,
    limit: f64,
    next_try: Instant,
}
const MANUAL_LIMIT_RETRY: Duration = Duration::from_millis(1_000);

/// The limit a row asks for, in dollars: none for a buy at the ask, 1c to 99c otherwise.
fn manual_limit_price(row: &serde_json::Value) -> Result<Option<f64>, String> {
    match &row["limit_cents"] {
        serde_json::Value::Null => Ok(None),
        v => v.as_i64().filter(|c| (1..=99).contains(c)).map(|c| Some(c as f64 / 100.0)).ok_or_else(|| "the limit must be 1c to 99c".to_string()),
    }
}

fn waiting_from(row: &serde_json::Value) -> Option<WaitingLimit> {
    let side = match row["side"].as_str()? { "yes" => Side::Yes, "no" => Side::No, _ => return None };
    let dollars = row["dollars"].as_f64().or_else(|| row["dollars"].as_str().and_then(|d| d.parse().ok()))?;
    Some(WaitingLimit { id: row["id"].as_str()?.to_string(), ticker: row["ticker"].as_str()?.to_string(), side, dollars, limit: manual_limit_price(row).ok()??, next_try: Instant::now() })
}

/// Whether a waiting limit buy should be sent now: the side's ask is at its limit or under.
fn limit_touched(ask: Option<f64>, limit: f64) -> bool {
    ask.map_or(false, |a| a <= limit + 1e-9)
}

/// Dec 15 11:17 UTC, the owner: "make it so no bets can be made from the hud at all". The bot no longer reads
/// kalshirust_orders, so buys, limit buys and cash-outs from the site are never placed.
const SITE_ORDERS_ON: bool = false;

/// Dec 17 16:47 UTC, the owner: the HUD's yellow cash-out button works again; buying from the HUD stays off. With
/// SITE_ORDERS_ON false the loop claims only action 'cashout' rows and fails every other row without placing anything.
const CASHOUT_ORDERS_ON: bool = true;

fn site_action_allowed(action: Option<&str>) -> bool {
    SITE_ORDERS_ON || (CASHOUT_ORDERS_ON && action == Some("cashout"))
}

async fn manual_orders_loop(ctx: Arc<Ctx>, supa: Supa, spot_rx: tokio::sync::watch::Receiver<f64>) {
    let finish = |id: String, mut patch: serde_json::Value, only_if: &'static str| {
        let supa = supa.clone();
        async move {
            println!("[MANUAL] order {} -> {}", id, patch);
            patch["updated_at"] = json!(chrono::Utc::now().to_rfc3339());
            supa.patch_returning(&format!("kalshirust_orders?id=eq.{}{}", id, only_if), patch).await
        }
    };
    // Limit buys a restart left waiting are picked up again.
    let mut waiting: Vec<WaitingLimit> = if !SITE_ORDERS_ON { Vec::new() } else { supa.get_json("kalshirust_orders?status=eq.waiting&order=created_at.asc&limit=20").await.map_or(Vec::new(), |rows| rows.as_array().into_iter().flatten().filter_map(waiting_from).collect()) };
    loop {
        sleep(MANUAL_POLL).await;
        let quote = ctx.quote.lock().unwrap().clone();
        if let Some(q) = quote.as_ref() {
            let now = chrono::Utc::now().timestamp();
            for mut w in std::mem::take(&mut waiting) {
                let what = format!("{} at {:.0}c or less", if w.side == Side::Yes { "UP" } else { "DOWN" }, w.limit * 100.0);
                if q.ticker != w.ticker || q.close_ts - now < 5 {
                    finish(w.id, json!({ "status": "failed", "message": format!("the window closed before the price reached {}", what) }), "&status=eq.waiting").await;
                    continue;
                }
                if !limit_touched(q.side_ask(w.side), w.limit) || Instant::now() < w.next_try {
                    waiting.push(w);
                    continue;
                }
                // A row the site cancelled is no longer `waiting`, so the claim finds nothing and it is dropped.
                let claimed = supa.patch_returning(&format!("kalshirust_orders?id=eq.{}&status=eq.waiting", w.id), json!({ "status": "placing" })).await;
                if claimed.as_ref().and_then(|v| v.as_array()).map_or(true, |a| a.is_empty()) {
                    continue;
                }
                let ask = q.side_ask(w.side).unwrap_or(w.limit);
                let spot = *spot_rx.borrow();
                match manual_buy(&ctx, &w.ticker, w.side, w.dollars, w.limit, q.close_ts, q.strike, spot, None, &format!("limit buy at {:.0}c", w.limit * 100.0)).await {
                    Ok(Some(done)) => {
                        finish(w.id, done, "").await;
                    }
                    Ok(None) => {
                        finish(w.id.clone(), json!({ "status": "waiting", "message": format!("the ask touched {:.0}c but the order got no fill; still waiting for {}", ask * 100.0, what) }), "").await;
                        w.next_try = Instant::now() + MANUAL_LIMIT_RETRY;
                        waiting.push(w);
                    }
                    Err(message) => {
                        finish(w.id, json!({ "status": "failed", "message": message }), "").await;
                    }
                }
            }
        }
        let Some(rows) = supa.get_json("kalshirust_orders?status=eq.pending&order=created_at.asc&limit=5").await else { continue };
        for row in rows.as_array().into_iter().flatten() {
            let Some(id) = row["id"].as_str() else { continue };
            let claimed = supa.patch_returning(&format!("kalshirust_orders?id=eq.{}&status=eq.pending", id), json!({ "status": "placing" })).await;
            if claimed.as_ref().and_then(|v| v.as_array()).map_or(true, |a| a.is_empty()) {
                continue;
            }
            let spot = *spot_rx.borrow();
            if !site_action_allowed(row["action"].as_str()) {
                finish(id.to_string(), json!({ "status": "failed", "message": "buying from the HUD is switched off; only cash-outs are placed" }), "").await;
                continue;
            }
            let patch = match manual_limit_price(row) {
                _ if row["action"].as_str() == Some("cashout") => manual_cashout(&ctx, row).await.unwrap_or_else(|message| json!({ "status": "failed", "message": message })),
                Ok(Some(limit)) => match manual_wait(&ctx, row, limit) {
                    Ok(w) => {
                        let patch = json!({ "status": "waiting", "message": format!("waiting for {} at {:.0}c or less", if w.side == Side::Yes { "UP" } else { "DOWN" }, limit * 100.0) });
                        waiting.push(w);
                        patch
                    }
                    Err(message) => json!({ "status": "failed", "message": message }),
                },
                Ok(None) => manual_order(&ctx, row, spot).await.unwrap_or_else(|message| json!({ "status": "failed", "message": message })),
                Err(message) => json!({ "status": "failed", "message": message }),
            };
            finish(id.to_string(), patch, "").await;
        }
    }
}

/// The window the owner last cashed out of. Dec 8, the owner: "make a cashout block the bot from buying again that
/// window". Every real order of the bot's own passes `place_order`, which refuses that window; the site's Buy buttons
/// still work. A restart forgets it.
static CASHED_OUT: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

fn cashed_out(ticker: &str) -> bool {
    CASHED_OUT.lock().unwrap().as_deref() == Some(ticker)
}

/// Whether `place_order` refuses this order because its window was cashed out: the bot's orders, not the site's.
fn blocked_by_cashout(cashed: Option<&str>, ticker: &str, client_order_id: &str) -> bool {
    cashed == Some(ticker) && !client_order_id.starts_with("manual-")
}

/// The lowest price a cash-out accepts: the bid less the same cushion a buy pays over the ask, never under 1c.
fn cashout_limit(bid: f64) -> f64 {
    ((bid - MANUAL_CUSHION).max(0.01) * 100.0).round() / 100.0
}

/// The Cash out button (Dec 8, the owner): sell every live contract the book holds on one side of the open window,
/// now, at the bid or up to 3c under it. Reduce-only and immediate-or-cancel, so it can never open a position or
/// leave an order resting. What sells is booked on the trades it came from, oldest first; the rest is still held.
async fn manual_cashout(ctx: &Arc<Ctx>, row: &serde_json::Value) -> Result<serde_json::Value, String> {
    let now = chrono::Utc::now().timestamp();
    let ticker = row["ticker"].as_str().filter(|t| t.starts_with("KXBTC15M-")).ok_or("not a 15 minute BTC market")?.to_string();
    let side = match row["side"].as_str() {
        Some("yes") => Side::Yes,
        Some("no") => Side::No,
        _ => return Err("side must be yes or no".into()),
    };
    let asked = row["created_at"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|d| d.timestamp()).ok_or("no request time")?;
    if now - asked > MANUAL_MAX_AGE_SECS {
        return Err(format!("request was {} seconds old, not sold", now - asked));
    }
    if !ctx.is_live() {
        return Err("the bot is in paper mode".into());
    }
    let held = ctx.book.lock().await.held_live(&ticker, side.as_str(), now);
    if held < 1 {
        return Err("nothing is held on that side to cash out".into());
    }
    let bid = ctx.quote.lock().unwrap().as_ref().and_then(|q| q.bid(&ticker, side)).filter(|b| *b >= 0.01).ok_or("no bid is quoted on that side")?;
    let limit = cashout_limit(bid);
    // V2 quotes the YES book: selling a side is buying the other at 1 - price, and reduce-only keeps it a sale.
    let other = match side { Side::Yes => Side::No, Side::No => Side::Yes };
    let started = Instant::now();
    let (mut sold, mut proceeds, mut fee, mut order_ids) = (0u32, 0.0f64, 0.0f64, Vec::new());
    let mut error = None;
    while sold < held {
        let client_order_id = format!("cashout-{}-{}", ticker, chrono::Utc::now().timestamp_millis());
        match post_order(ctx, &ticker, v2_order_terms(other, 1.0 - limit), held - sold, &client_order_id, None, true).await.map_err(|e| e.to_string()) {
            Ok(fill) if fill.filled > 0.0 => {
                let n = (fill.filled.round() as u32).min(held - sold);
                let price = fill.average_price.map_or(limit, |avg| match side { Side::Yes => avg, Side::No => 1.0 - avg });
                sold += n;
                proceeds += price * n as f64;
                fee += fill.fee_per_contract.map_or_else(|| order_fee(price, n), |per| per * fill.filled);
                order_ids.push(fill.order_id);
            }
            Ok(_) => {}
            Err(e) => {
                error = Some(e);
                break;
            }
        }
        if started.elapsed() >= MANUAL_RETRY {
            break;
        }
        sleep(MANUAL_RETRY_GAP).await;
    }
    if sold == 0 {
        return Err(error.unwrap_or_else(|| format!("no buyer down to {:.0}c over {:.1}s, the bid was {:.0}c", limit * 100.0, MANUAL_RETRY.as_secs_f64(), bid * 100.0)));
    }
    let price = proceeds / sold as f64;
    ctx.book.lock().await.cash_out(&ticker, side.as_str(), sold, price, fee, &order_ids, now);
    *CASHED_OUT.lock().unwrap() = Some(ticker.clone());
    ctx.spend(fee - proceeds);
    println!("[CASHOUT] {} | sold {} x{} of {} at {:.1}c, fee ${:.2}, ${:.2} back", ticker, side.as_str().to_uppercase(), sold, held, price * 100.0, fee, proceeds - fee);
    Ok(json!({ "status": "filled", "price_cents": (price * 100.0).round() as i64, "count": sold, "order_id": order_ids.join(","), "message": format!("cashed out {} x{} at {:.0}c: ${:.2} back after the ${:.2} fee{}. The bot buys nothing more this window", if side == Side::Yes { "UP" } else { "DOWN" }, sold, price * 100.0, proceeds - fee, fee, if sold < held { format!(", {} still held", held - sold) } else { String::new() }) }))
}

/// Accept a limit request: it must be a fresh one for the window the bot has open, live, with a stake that buys a contract.
fn manual_wait(ctx: &Arc<Ctx>, row: &serde_json::Value, limit: f64) -> Result<WaitingLimit, String> {
    let now = chrono::Utc::now().timestamp();
    let (ticker, side, dollars) = manual_request(row, now)?;
    if !ctx.is_live() {
        return Err("the bot is in paper mode".into());
    }
    let open = ctx.quote.lock().unwrap().as_ref().map_or(false, |q| q.ticker == ticker && q.close_ts - now >= 5);
    if !open {
        return Err("that window is not the one open now".into());
    }
    if (dollars / limit).floor() < 1.0 {
        return Err(format!("${:.0} buys no contract at {:.0}c", dollars, limit * 100.0));
    }
    Ok(WaitingLimit { id: row["id"].as_str().unwrap_or_default().to_string(), ticker, side, dollars, limit, next_try: Instant::now() })
}

/// What a queued request asks for, if it is one this bot will place: (ticker, side, dollars).
fn manual_request(row: &serde_json::Value, now: i64) -> Result<(String, Side, f64), String> {
    let ticker = row["ticker"].as_str().filter(|t| t.starts_with("KXBTC15M-")).ok_or("not a 15 minute BTC market")?;
    let side = match row["side"].as_str() {
        Some("yes") => Side::Yes,
        Some("no") => Side::No,
        _ => return Err("side must be yes or no".into()),
    };
    let dollars = row["dollars"].as_f64().or_else(|| row["dollars"].as_str().and_then(|d| d.parse().ok())).filter(|d| MANUAL_DOLLARS.contains(d)).ok_or("stake must be 5, 10 or 20 dollars")?;
    let asked = row["created_at"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|d| d.timestamp()).ok_or("no request time")?;
    if now - asked > MANUAL_MAX_AGE_SECS {
        return Err(format!("request was {} seconds old, not placed", now - asked));
    }
    Ok((ticker.to_string(), side, dollars))
}

async fn manual_order(ctx: &Arc<Ctx>, row: &serde_json::Value, spot: f64) -> Result<serde_json::Value, String> {
    let now = chrono::Utc::now().timestamp();
    let (ticker, side, dollars) = manual_request(row, now)?;
    if !ctx.is_live() {
        return Err("the bot is in paper mode".into());
    }
    let live = ctx.quote.lock().unwrap().clone();
    let (ask, close_ts, strike) = match live.as_ref().and_then(|q| q.ask(&ticker, side, Instant::now()).map(|a| (a, q.close_ts, q.strike))) {
        Some(quote) => quote,
        None => {
            let v: serde_json::Value = ctx.client.get(format!("{}/markets/{}", ctx.rest_base, ticker)).send().await.map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
            let m = &v["market"];
            let ask = match side {
                Side::Yes => price_field(m, "yes_ask_dollars", "yes_ask"),
                Side::No => price_field(m, "no_ask_dollars", "no_ask"),
            }
            .ok_or("no ask is quoted on that side")?;
            let close_ts = m["close_time"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|d| d.timestamp()).ok_or("no close time")?;
            (ask, close_ts, m["floor_strike"].as_f64().unwrap_or(0.0))
        }
    };
    if close_ts - now < 5 {
        return Err("the window is closing".into());
    }
    let limit = manual_limit(ask);
    manual_buy(ctx, &ticker, side, dollars, limit, close_ts, strike, spot, Some(MANUAL_RETRY), "manual buy")
        .await?
        .ok_or_else(|| format!("no fill up to {:.0}c over {:.1}s, the ask was {:.0}c", limit * 100.0, MANUAL_RETRY.as_secs_f64(), ask * 100.0))
}

/// Send a site buy at `limit` and record what filled: `None` when nothing did. With `retry` an order that gets no fill
/// is sent again at the same limit for that long.
#[allow(clippy::too_many_arguments)]
async fn manual_buy(ctx: &Arc<Ctx>, ticker: &str, side: Side, dollars: f64, limit: f64, close_ts: i64, strike: f64, spot: f64, retry: Option<Duration>, what: &str) -> Result<Option<serde_json::Value>, String> {
    let now = chrono::Utc::now().timestamp();
    let ticker = ticker.to_string();
    let count = (dollars / limit).floor() as u32;
    if count < 1 {
        return Err(format!("${:.0} buys no contract at {:.0}c", dollars, limit * 100.0));
    }
    let started = Instant::now();
    let (fill, client_order_id) = loop {
        let client_order_id = format!("manual-{}-{}", ticker, chrono::Utc::now().timestamp_millis());
        let fill = place_order(ctx, &ticker, side, limit, count, &client_order_id, None).await.map_err(|e| e.to_string())?;
        if fill.filled > 0.0 || retry.map_or(true, |r| started.elapsed() >= r) {
            break (fill, client_order_id);
        }
        sleep(MANUAL_RETRY_GAP).await;
    };
    if fill.filled <= 0.0 {
        return Ok(None);
    }
    let count = (fill.filled.round() as u32).max(1);
    let price = fill.average_price.map_or(limit, |avg| v2_fill_cost(side, avg, limit));
    let fee = fill.fee_per_contract.map_or_else(|| order_fee(price, count), |per| per * fill.filled);
    let p_yes = match side { Side::Yes => price, Side::No => 1.0 - price };
    ctx.book.lock().await.record(
        Trade {
            mode: ctx.mode_label(),
            source: "manual".into(),
            ticker: ticker.clone(),
            title: "BTC 15 min (manual)".to_string(),
            side: side.as_str().into(),
            price,
            count,
            cost: count as f64 * price,
            fee,
            model_prob: p_yes,
            gbm_prob: p_yes,
            momentum: 0.0,
            edge_cents: 0.0,
            spot,
            strike,
            placed_ts: now,
            close_ts,
            client_order_id,
            order_id: Some(fill.order_id.clone()),
            result: None,
            pnl: None,
            note: String::new(),
            exit: None,
        },
        ctx.supa.as_ref(),
        &format!("{} | ${:.0} from the site | {:.0}s left", what, dollars, (close_ts - now) as f64),
    );
    Ok(Some(json!({ "status": "filled", "price_cents": (price * 100.0).round() as i64, "count": count, "order_id": fill.order_id, "message": format!("bought {} x{} at {:.0}c, fee ${:.2}", side.as_str().to_uppercase(), count, price * 100.0, fee) })))
}

/// Kalshi's taker fee on `count` contracts at `price`, rounded up to the cent as Kalshi charges it.
fn order_fee(price: f64, count: u32) -> f64 {
    (taker_fee(price) * count as f64 * 100.0 - 1e-9).ceil() / 100.0
}

/// Record a paper trade for an idea the bot is only measuring. `p_win` is the idea's own win estimate, if it has one.
#[allow(clippy::too_many_arguments)]
async fn shadow(ctx: &Arc<Ctx>, ticker: &str, strike: f64, close_ts: i64, spot: f64, side: Side, price: f64, p_win: Option<f64>, rule: &str, note: &str) {
    shadow_at(ctx, ticker, strike, close_ts, spot, side, price, p_win, rule, note, SHADOW_DOLLARS).await
}

/// `shadow` with the stake chosen by the rule (the comeback doubles it on a strong turn).
#[allow(clippy::too_many_arguments)]
async fn shadow_at(ctx: &Arc<Ctx>, ticker: &str, strike: f64, close_ts: i64, spot: f64, side: Side, price: f64, p_win: Option<f64>, rule: &str, note: &str, dollars: f64) {
    if REMOVED_RULES.contains(&rule) || !(0.01..=0.99).contains(&price) {
        return;
    }
    let now = chrono::Utc::now().timestamp();
    let count = ((dollars / price).floor() as u32).max(1);
    let p_yes = match side { Side::Yes => p_win.unwrap_or(price), Side::No => 1.0 - p_win.unwrap_or(price) };
    ctx.book.lock().await.record(
        Trade {
            mode: format!("PAPER-{}", ctx.mode().name),
            source: "shadow".into(),
            ticker: ticker.to_string(),
            title: format!("BTC 15 min (paper: {})", rule),
            side: side.as_str().into(),
            price,
            count,
            cost: count as f64 * price,
            fee: order_fee(price, count),
            model_prob: p_yes,
            gbm_prob: p_yes,
            momentum: 0.0,
            edge_cents: models::ev_cents(p_yes, side, price),
            spot,
            strike,
            placed_ts: now,
            close_ts,
            client_order_id: if RISK_ONLY_RULES.contains(&rule) { format!("risk-{}-{}-{}", rule, ticker, now) } else { format!("shadow-{}-{}-{}", rule, ticker, now) },
            order_id: None,
            result: None,
            pnl: None,
            note: String::new(),
            exit: None,
        },
        ctx.supa.as_ref(),
        note,
    );
}

/// Rest a post-only bid for the early favourite and watch it. True when the order is on the book. The
/// trade is recorded only for what Kalshi reports filled; the rest is cancelled at the first fill, when `wake`
/// fires (a fill pushed by Kalshi, or a quote that no longer supports the bid) or after FAV_REST_SECS, and the
/// order also expires on the exchange in case the bot stops.
#[allow(clippy::too_many_arguments)]
async fn rest_fav(ctx: &Arc<Ctx>, ticker: &str, strike: f64, close_ts: i64, spot: f64, edge: models::Edge, dollars: f64, note: &str, filled_flag: Arc<AtomicBool>, wake: Arc<tokio::sync::Notify>) -> bool {
    if !ctx.funded() {
        println!("[LIVE] {} fav bid skipped: {}", ticker, waiting_message(*ctx.balance.lock().unwrap()));
        return false;
    }
    let placed_ts = chrono::Utc::now().timestamp();
    if near_strike_skip(spot, strike, close_ts - placed_ts) {
        println!("[SIGNAL] {} | fav bid skipped: BTC ${:.0} from the strike with {}s left", ticker, (spot - strike).abs(), close_ts - placed_ts);
        return false;
    }
    if mid_band_skip(edge.price, close_ts - placed_ts) {
        println!("[SIGNAL] {} | fav bid @ {:.0}c skipped: 60-69c with {}s left", ticker, edge.price * 100.0, close_ts - placed_ts);
        return false;
    }
    let count = (dollars / edge.price).floor() as u32;
    let client_order_id = format!("fav-{}-{}", ticker, chrono::Utc::now().timestamp_millis());
    println!("[SIGNAL] {} | rest a bid for {} x{} @ {:.1}c (${:.2}) | edge {:+.2}c | {} | {}", ticker, edge.side.as_str().to_uppercase(), count, edge.price * 100.0, count as f64 * edge.price, edge.cents, note, ctx.mode_label());
    let order_id = match place_order(ctx, ticker, edge.side, edge.price, count, &client_order_id, Some(placed_ts + FAV_REST_SECS + 20)).await {
        Ok(fill) => fill.order_id,
        Err(e) => {
            println!("[LIVE] {} | resting bid at {:.1}c refused: {}", ticker, edge.price * 100.0, e);
            return false;
        }
    };
    let (ctx, ticker, note) = (ctx.clone(), ticker.to_string(), note.to_string());
    tokio::spawn(async move {
        loop {
            if tokio::time::timeout(Duration::from_secs(FAV_REST_POLL_SECS), wake.notified()).await.is_ok() {
                break;
            }
            let state = order_state(&ctx, &order_id).await;
            let done = state.map_or(false, |s| s.filled > 0.0 || !s.resting);
            if done || chrono::Utc::now().timestamp() >= placed_ts + FAV_REST_SECS {
                break;
            }
        }
        let mut last = None;
        for _ in 0..8 {
            let cancelled = cancel_order(&ctx, &ticker, &order_id).await;
            match order_state(&ctx, &order_id).await {
                Ok(s) if !s.resting => {
                    last = Some(s);
                    break;
                }
                Ok(_) => println!("[LIVE] {} | order {} still resting after a cancel ({:?}), trying again", ticker, order_id, cancelled),
                Err(e) => println!("[LIVE] {} | could not read order {}: {}", ticker, order_id, e),
            }
            sleep(Duration::from_millis(250)).await;
        }
        let Some(state) = last else {
            eprintln!("[!] {} | resting order {} could not be confirmed closed", ticker, order_id);
            if let Some(s) = &ctx.supa {
                s.event(json!({ "kind": "error", "mode": ctx.mode_label(), "live": true, "ticker": ticker, "message": format!("resting order {} could not be confirmed closed: check it on Kalshi", order_id) }));
            }
            return;
        };
        if state.filled <= 0.0 {
            println!("[LIVE] {} | resting bid at {:.1}c cancelled with no fill", ticker, edge.price * 100.0);
            return;
        }
        let count = (state.filled.round() as u32).max(1);
        println!("[LIVE ORDER] {} resting bid filled {:.2} @ {:.2}c, fee ${:.2} -> order {}", ticker, state.filled, edge.price * 100.0, state.fees, order_id);
        ctx.spend(state.filled * edge.price + state.fees);
        filled_flag.store(true, Ordering::Relaxed);
        ctx.book.lock().await.record(
            Trade {
                mode: ctx.mode_label(),
                source: "bot".into(),
                ticker: ticker.clone(),
                title: "BTC 15 min (early favourite)".to_string(),
                side: edge.side.as_str().into(),
                price: edge.price,
                count,
                cost: count as f64 * edge.price,
                fee: state.fees,
                model_prob: edge.p_yes,
                gbm_prob: edge.p_yes,
                momentum: 0.0,
                edge_cents: edge.cents,
                spot,
                strike,
                placed_ts,
                close_ts,
                client_order_id,
                order_id: Some(order_id),
                result: None,
                pnl: None,
                note: String::new(),
                exit: None,
            },
            ctx.supa.as_ref(),
            &note,
        );
    });
    true
}

/// Hand a real-money entry to maker_loop on its own task. True when the loop started; the trade is recorded when it
/// ends, for what filled. One maker loop at a time per window, so the window's side and bet slots stay right.
#[allow(clippy::too_many_arguments)]
fn start_maker_entry(ctx: &Arc<Ctx>, ticker: &str, strike: f64, close_ts: i64, spot: f64, p_yes: f64, p_gbm: f64, momentum: f64, edge: models::Edge, dollars: f64, title: &str, tag: &str, note: &str) -> bool {
    let Some(mut cfg) = ctx.maker else { return false };
    cfg.max_entry_cents = cfg.max_entry_cents.min((edge.price * 100.0).round() as u32);
    let (tick, book, fill_rx, busy) = {
        let mut feeds = ctx.maker_feeds.lock().unwrap();
        let Some(f) = feeds.as_mut().filter(|f| f.ticker == ticker) else {
            println!("[MAKER] {} {} skipped: no feeds for this window", ticker, tag);
            return false;
        };
        if f.busy.swap(true, Ordering::SeqCst) {
            println!("[MAKER] {} {} skipped: a maker order is already working this window", ticker, tag);
            return false;
        }
        let (tx, rx) = tokio::sync::mpsc::channel(256);
        f.fills.push(tx);
        (f.tick.clone(), f.book.clone(), rx, f.busy.clone())
    };
    let target = (dollars / edge.price).floor() as u32;
    if target == 0 {
        busy.store(false, Ordering::SeqCst);
        return false;
    }
    let deadline = tokio::time::Instant::now() + Duration::from_secs((close_ts - chrono::Utc::now().timestamp()).max(0) as u64);
    let params = maker_loop::MakerParams { ticker: ticker.to_string(), side: edge.side, strike, deadline, target_contracts: target, tag: tag.to_string() };
    println!("[SIGNAL] {} | {} maker buy {} x{} at most {}c (ask {:.1}c, ${:.2}) | edge {:+.2}c | {} | {}", ticker, tag, edge.side.as_str().to_uppercase(), target, cfg.max_entry_cents, edge.price * 100.0, dollars, edge.cents, note, ctx.mode_label());
    let (ctx, ticker, title, note, tag) = (ctx.clone(), ticker.to_string(), title.to_string(), note.to_string(), tag.to_string());
    tokio::spawn(async move {
        let client = LiveKalshi { ctx: ctx.clone(), close_ts };
        let placed_ts = chrono::Utc::now().timestamp();
        let out = maker_loop::run_maker_loop(&client, cfg, params, tick, book, fill_rx).await;
        busy.store(false, Ordering::SeqCst);
        let filled = out.filled_fp as f64 / 100.0;
        let summary = format!("maker: {} filled of {}, {} orders, {} requotes, avg {}, ask at signal {:.1}c, ended {:?}", filled, target, out.orders.len(), out.requotes, out.avg_price().map_or("-".into(), |p| format!("{:.2}c", p * 100.0)), edge.price * 100.0, out.exit);
        println!("[MAKER] {} | {}", ticker, summary);
        if let Some(s) = &ctx.supa {
            s.event(json!({ "kind": "maker", "source": "bot", "mode": ctx.mode_label(), "live": true, "ticker": ticker, "rule": tag, "filled": filled, "target": target,
                "orders": out.orders.len(), "requotes": out.requotes, "avg_price": out.avg_price(), "ask_at_signal": edge.price, "exit": format!("{:?}", out.exit), "message": summary }));
            if let Some(id) = &out.unconfirmed {
                s.event(json!({ "kind": "error", "mode": ctx.mode_label(), "live": true, "ticker": ticker, "message": format!("maker order {} could not be confirmed cancelled: check it on Kalshi (it expires at the window close)", id) }));
            }
        }
        if out.filled_fp == 0 {
            return;
        }
        let price = out.avg_price().unwrap_or(edge.price);
        ctx.spend(out.cost + out.fees);
        ctx.book.lock().await.record(
            Trade {
                mode: ctx.mode_label(),
                source: "bot".into(),
                ticker: ticker.clone(),
                title,
                side: edge.side.as_str().into(),
                price,
                count: (filled.round() as u32).max(1),
                cost: out.cost,
                fee: out.fees,
                model_prob: p_yes,
                gbm_prob: p_gbm,
                momentum,
                edge_cents: edge.cents,
                spot,
                strike,
                placed_ts,
                close_ts,
                client_order_id: out.client_order_ids.first().cloned().unwrap_or_default(),
                order_id: out.orders.last().cloned(),
                result: None,
                pnl: None,
                note: String::new(),
                exit: None,
            },
            ctx.supa.as_ref(),
            &format!("{} | {}", note, summary),
        );
    });
    true
}

/// maker_loop's Kalshi calls on the bot's signed REST client. Orders also carry `expiration_time` = the window
/// close, so one the bot loses track of still leaves the book.
struct LiveKalshi {
    ctx: Arc<Ctx>,
    close_ts: i64,
}

impl maker_loop::KalshiClient for LiveKalshi {
    async fn place_post_only_limit(&self, ticker: &str, side: Side, price_cents: u32, count_fp: u32, client_order_id: &str) -> Result<Option<String>, String> {
        let ctx = &self.ctx;
        if !ctx.funded() {
            return Err(waiting_message(*ctx.balance.lock().unwrap()));
        }
        if blocked_by_cashout(CASHED_OUT.lock().unwrap().as_deref(), ticker, client_order_id) {
            return Err("the owner cashed out of this window".into());
        }
        let path = "/trade-api/v2/portfolio/events/orders";
        let ts = chrono::Utc::now().timestamp_millis().to_string();
        let signature = sign_message(&ctx.pem_path, &format!("{}POST{}", ts, path)).map_err(|e| e.to_string())?;
        let (book_side, price) = v2_order_terms(side, price_cents as f64 / 100.0);
        let body = json!({
            "ticker": ticker,
            "client_order_id": client_order_id,
            "side": book_side,
            "count": maker_loop::fp_string(count_fp),
            "price": price,
            "time_in_force": "good_till_canceled",
            "post_only": true,
            "expiration_time": self.close_ts,
            "self_trade_prevention_type": "taker_at_cross",
        });
        let resp = ctx
            .client
            .post(format!("{}/portfolio/events/orders", ctx.rest_base))
            .header("KALSHI-ACCESS-KEY", &ctx.api_key_id)
            .header("KALSHI-ACCESS-SIGNATURE", &signature)
            .header("KALSHI-ACCESS-TIMESTAMP", &ts)
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = resp.status();
        let v: serde_json::Value = resp.json().await.unwrap_or(json!({}));
        if maker_loop::is_post_only_cross(status.as_u16(), &v) {
            return Ok(None);
        }
        if !status.is_success() {
            return Err(format!("{} {} | sent {}", status, v, body));
        }
        v["order_id"].as_str().map(|id| Some(id.to_string())).ok_or_else(|| format!("no order_id in order response: {}", v))
    }

    async fn cancel_order(&self, ticker: &str, order_id: &str) -> Result<(), String> {
        cancel_order(&self.ctx, ticker, order_id).await
    }

    async fn fetch_order_filled_count(&self, order_id: &str) -> Result<maker_loop::OrderStatus, String> {
        let s = order_state(&self.ctx, order_id).await?;
        Ok(maker_loop::OrderStatus { filled_fp: maker_loop::fp(s.filled), resting: s.resting })
    }
}

/// A resting order as Kalshi reports it.
#[derive(Debug, Clone, Copy, PartialEq)]
struct OrderState {
    resting: bool,
    filled: f64,
    fees: f64,
}

fn order_state_from_json(v: &serde_json::Value) -> Option<OrderState> {
    let o = &v["order"];
    let num = |k: &str| o[k].as_str().and_then(|x| x.parse::<f64>().ok()).or_else(|| o[k].as_f64());
    Some(OrderState {
        resting: o["status"].as_str()? == "resting",
        filled: num("fill_count_fp")?,
        fees: num("maker_fees_dollars").unwrap_or(0.0) + num("taker_fees_dollars").unwrap_or(0.0),
    })
}

async fn order_state(ctx: &Ctx, order_id: &str) -> Result<OrderState, String> {
    let v = kalshi_get(&ctx.client, ctx.rest_base, &ctx.api_key_id, &ctx.pem_path, &format!("/portfolio/orders/{}", order_id)).await.map_err(|e| e.to_string())?;
    order_state_from_json(&v).ok_or_else(|| format!("unexpected order response: {}", v))
}

/// Cancel what is left of a resting order. An order that already filled or expired answers with an error, which the caller ignores.
async fn cancel_order(ctx: &Ctx, ticker: &str, order_id: &str) -> Result<(), String> {
    let path = format!("/portfolio/events/orders/{}", order_id);
    let ts = chrono::Utc::now().timestamp_millis().to_string();
    let signature = sign_message(&ctx.pem_path, &format!("{}DELETE/trade-api/v2{}", ts, path)).map_err(|e| e.to_string())?;
    let resp = ctx
        .client
        .delete(format!("{}{}", ctx.rest_base, path))
        .query(&[("market_ticker", ticker)])
        .header("KALSHI-ACCESS-KEY", &ctx.api_key_id)
        .header("KALSHI-ACCESS-SIGNATURE", &signature)
        .header("KALSHI-ACCESS-TIMESTAMP", &ts)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if resp.status().is_success() { Ok(()) } else { Err(resp.status().to_string()) }
}

/// What an order did when it was placed. Final for an immediate-or-cancel order.
struct Fill {
    order_id: String,
    filled: f64,
    average_price: Option<f64>,
    fee_per_contract: Option<f64>,
}

/// Buy `side` through the V2 order API. With no `rest_until` it is immediate-or-cancel: it takes what is
/// available at `cost` or better and the rest is cancelled. With one it is post-only and rests at `cost`
/// until that Unix second; `rest_fav` is the only caller that rests, and it records what fills.
async fn place_order(ctx: &Ctx, ticker: &str, side: Side, cost: f64, count: u32, client_order_id: &str, rest_until: Option<i64>) -> Result<Fill, Box<dyn std::error::Error>> {
    if !ctx.funded() {
        return Err(waiting_message(*ctx.balance.lock().unwrap()).into());
    }
    if blocked_by_cashout(CASHED_OUT.lock().unwrap().as_deref(), ticker, client_order_id) {
        return Err("the owner cashed out of this window: the bot buys nothing more in it".into());
    }
    let fill = post_order(ctx, ticker, v2_order_terms(side, cost), count, client_order_id, rest_until, false).await?;
    if rest_until.is_none() && fill.filled > 0.0 {
        ctx.spend(fill.filled * (fill.average_price.unwrap_or(cost) + fill.fee_per_contract.unwrap_or(0.0)));
    }
    Ok(fill)
}

async fn post_order(ctx: &Ctx, ticker: &str, terms: (&'static str, String), count: u32, client_order_id: &str, rest_until: Option<i64>, reduce_only: bool) -> Result<Fill, Box<dyn std::error::Error>> {
    let path = "/trade-api/v2/portfolio/events/orders";
    let ts = chrono::Utc::now().timestamp_millis().to_string();
    let signature = sign_message(&ctx.pem_path, &format!("{}POST{}", ts, path))?;
    let (book_side, price) = terms;
    let mut body = json!({
        "ticker": ticker,
        "client_order_id": client_order_id,
        "side": book_side,
        "count": format!("{}.00", count),
        "price": price,
        "time_in_force": if rest_until.is_some() { "good_till_canceled" } else { "immediate_or_cancel" },
        "self_trade_prevention_type": "taker_at_cross",
    });
    if let Some(until) = rest_until {
        body["post_only"] = json!(true);
        body["expiration_time"] = json!(until);
    }
    if reduce_only {
        body["reduce_only"] = json!(true);
    }
    let resp = ctx
        .client
        .post(format!("{}/portfolio/events/orders", ctx.rest_base))
        .header("KALSHI-ACCESS-KEY", &ctx.api_key_id)
        .header("KALSHI-ACCESS-SIGNATURE", &signature)
        .header("KALSHI-ACCESS-TIMESTAMP", &ts)
        .json(&body)
        .send()
        .await?;
    let status = resp.status();
    let v: serde_json::Value = resp.json().await.unwrap_or(json!({}));
    if !status.is_success() {
        return Err(format!("{} {}", status, v).into());
    }
    let dollars = |k: &str| v[k].as_str().and_then(|x| x.parse::<f64>().ok());
    Ok(Fill {
        order_id: v["order_id"].as_str().unwrap_or("unknown").to_string(),
        filled: dollars("fill_count").ok_or_else(|| format!("no fill_count in order response: {}", v))?,
        average_price: dollars("average_fill_price"),
        fee_per_contract: dollars("average_fee_paid"),
    })
}

fn sign_message(pem_path: &str, msg: &str) -> Result<String, Box<dyn std::error::Error>> {
    Ok(kalshi_btc_bot::signer::sign(pem_path, msg)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sim_trade(title: &str, coid: &str, cost: f64, pnl: Option<f64>, placed_ts: i64) -> paper::Trade {
        serde_json::from_value(json!({
            "mode": "PAPER-NORMAL", "source": "shadow", "ticker": "T", "title": title, "side": "yes", "price": 0.8, "count": 10,
            "cost": cost, "fee": 0.1, "model_prob": 0.8, "spot": 1.0, "strike": 1.0, "placed_ts": placed_ts,
            "close_ts": placed_ts + 900, "client_order_id": coid, "pnl": pnl,
        }))
        .unwrap()
    }

    #[test]
    fn the_simulated_account_counts_only_its_own_trades() {
        let now = SIM_START_TS + 1_000;
        let trades = vec![
            sim_trade("BTC 15 min (sim: gap)", "sim-gap-T-0", 500.0, Some(-500.0), SIM_START_TS - 1),
            sim_trade("BTC 15 min (sim: pullback)", "sim-pullback-T-1", 8.0, Some(1.9), now - 100),
            sim_trade("BTC 15 min (sim: pullback)", "sim-pullback-T-2", 8.0, Some(-8.1), now - 50),
            sim_trade("BTC 15 min (sim: pullback)", "sim-pullback-T-3", 8.0, None, now),
            sim_trade("BTC 15 min (paper: pullback)", "shadow-pullback-T-1", 4.0, Some(-4.1), now),
        ];
        assert!((sim_balance(&trades, 1000.0) - (1000.0 + 1.9 - 8.1 - 8.1)).abs() < 1e-9);
        assert!((sim_pnl_today(&trades, now) - (1.9 - 8.1)).abs() < 1e-9);
        assert_eq!(sim_results(&trades, "pullback"), vec![true, false]);
        assert!(live_results(&trades, "pullback").is_empty());
    }

    #[test]
    fn a_flat_real_bet_is_capped_by_the_balance_and_unset_is_the_share() {
        assert_eq!(flat_or_share(Some(100.0), 500.0, 0.3), 100.0);
        assert!((flat_or_share(Some(100.0), 50.0, 0.3) - 47.0).abs() < 1e-9);
        assert!((flat_or_share(None, 500.0, 0.3) - 150.0).abs() < 1e-9);
        assert_eq!(flat_or_share(Some(100.0), -5.0, 0.3), 0.0);
    }

    #[test]
    fn normal_stakes_are_flat_unless_a_sure_bet_multiplier_is_set() {
        let mut m = mode_params("NORMAL");
        assert_eq!(settle_size(&m, 0.97, 0.90, 100.0, true), m.max_order_dollars);
        m.sure_mult = 2.0;
        assert_eq!(settle_size(&m, 0.85, 0.80, 100.0, false), m.max_order_dollars);
        assert_eq!(settle_size(&m, 0.97, 0.90, 100.0, true), m.max_order_dollars * 2.0);
    }

    #[test]
    fn the_early_favourite_buys_the_side_asking_95_to_98c() {
        let yes = fav_entry(0.95, 0.96, 500.0, 0.99).unwrap();
        assert!(matches!(yes.side, Side::Yes) && (yes.price - 0.95).abs() < 1e-9 && yes.cents > 0.0);
        let no = fav_entry(0.03, 0.04, 500.0, 0.99).unwrap();
        assert!(matches!(no.side, Side::No) && (no.price - 0.96).abs() < 1e-9);
        assert!(fav_entry(0.93, 0.94, 500.0, 0.99).is_none());
        assert!(fav_entry(0.98, 0.99, 500.0, 0.995).is_none());
        assert!(fav_entry(0.00, 0.01, 500.0, 0.99).is_none());
        assert!(fav_entry(0.50, 0.51, 500.0, 0.99).is_none());
        assert!(fav_entry(0.96, 0.98, 500.0, 0.99).is_some());
        assert!(fav_entry(0.05, 0.06, 500.0, 0.99).is_some());
    }

    #[test]
    fn the_early_favourite_rests_inside_the_spread_and_never_crosses() {
        let wide = fav_entry(0.92, 0.96, 500.0, 0.99).unwrap();
        assert!((wide.price - 0.93).abs() < 1e-9);
        let tight = fav_entry(0.95, 0.96, 500.0, 0.99).unwrap();
        assert!((tight.price - 0.95).abs() < 1e-9);
        let no = fav_entry(0.04, 0.08, 500.0, 0.99).unwrap();
        assert!(matches!(no.side, Side::No) && (no.price - 0.93).abs() < 1e-9);
    }

    #[test]
    fn the_early_favourite_needs_a_measured_win_rate_that_beats_price_and_fee() {
        assert!(fav_entry(0.94, 0.95, 500.0, 0.941).is_none());
        assert!(fav_entry(0.94, 0.95, 500.0, 0.911).is_none());
        assert!(fav_entry(0.94, 0.95, 500.0, 0.96).is_some());
        assert_eq!(fav_stake(5.0, true, 0.94, 0.94, 100.0), 0.0);
        assert_eq!(fav_stake(5.0, true, 0.90, 0.94, 100.0), 0.0);
        assert_eq!(fav_stake(5.0, false, 0.90, 0.94, 100.0), 0.0);
        assert!((fav_stake(50.0, true, 0.97, 0.94, 100.0) - 12.5).abs() < 1e-9);
        assert_eq!(fav_stake(5.0, true, 0.97, 0.94, 100.0), 5.0);
        assert_eq!(fav_stake(5.0, false, 0.97, 0.94, 0.0), 5.0);
    }

    #[test]
    fn a_resting_favourite_bid_is_pulled_when_the_quote_stops_supporting_it() {
        let resting = fav_entry(0.95, 0.97, 500.0, 0.99).unwrap();
        assert!(!fav_bid_is_stale(resting, fav_quote(0.95, 0.97, 480.0)));
        assert!(!fav_bid_is_stale(resting, fav_quote(0.96, 0.98, 480.0)));
        assert!(fav_bid_is_stale(resting, fav_quote(0.93, 0.95, 480.0)));
        assert!(fav_bid_is_stale(resting, fav_quote(0.80, 0.85, 480.0)));
        assert!(fav_bid_is_stale(resting, fav_quote(0.03, 0.05, 480.0)));
    }

    #[test]
    fn the_favourite_is_skipped_when_btc_is_within_15_hundredths_of_a_percent_of_the_strike() {
        assert!(fav_gap_ok(43_770.0, 43_700.0));
        assert!(fav_gap_ok(43_630.0, 43_700.0));
        assert!(!fav_gap_ok(43_740.0, 43_700.0));
        assert!(!fav_gap_ok(43_700.0, 0.0));
    }

    #[test]
    fn a_site_order_is_placed_only_for_a_fixed_stake_on_a_btc_window_while_fresh() {
        let now = 1_796_300_000;
        let at = |secs_ago: i64| chrono::DateTime::from_timestamp(now - secs_ago, 0).unwrap().to_rfc3339();
        let row = |ticker: &str, side: &str, dollars: f64, secs_ago: i64| json!({ "ticker": ticker, "side": side, "dollars": dollars, "created_at": at(secs_ago) });
        let (ticker, side, dollars) = manual_request(&row("KXBTC15M-26DEC051715-15", "no", 10.0, 3), now).unwrap();
        assert!(ticker == "KXBTC15M-26DEC051715-15" && matches!(side, Side::No) && dollars == 10.0);
        assert!(manual_request(&json!({ "ticker": "KXBTC15M-X", "side": "yes", "dollars": "20", "created_at": at(1) }), now).is_ok());
        assert!(manual_request(&row("KXBTC15M-X", "yes", 50.0, 1), now).is_err());
        assert!(manual_request(&row("KXBTC15M-X", "yes", 7.0, 1), now).is_err());
        assert!(manual_request(&row("KXUFCFIGHT-X", "yes", 5.0, 1), now).is_err());
        assert!(manual_request(&row("KXBTC15M-X", "up", 5.0, 1), now).is_err());
        assert!(manual_request(&row("KXBTC15M-X", "yes", 5.0, MANUAL_MAX_AGE_SECS + 1), now).is_err());
    }

    #[test]
    fn the_comebacks_share_one_real_money_cap_a_window() {
        assert!((comeback_window_room(0.0, 76.8, 50.0) - 38.4).abs() < 1e-9, "half the balance");
        assert_eq!(comeback_window_room(0.0, 205.5, 50.0), 50.0, "never more than the daily stop: Dec 8, 08:42 UTC sent $200 on this balance");
        assert!((comeback_window_room(30.0, 76.8, 50.0) - 8.4).abs() < 1e-9, "a stake is shrunk to what is left");
        assert_eq!(comeback_window_room(60.0, 205.5, 50.0), 0.0);
        assert_eq!(comeback_window_room(0.0, 200.0, 0.0), 100.0, "with no daily stop, half the balance");
    }

    #[test]
    fn the_rules_line_says_what_the_constants_say() {
        let line = rules_line();
        assert!(line.contains("Comebacks up to 50% of the balance a window"), "{}", line);
        assert!(line.starts_with("Pullback (last 10 min, 1+ engine sigma past the strike) and sure (93c-95c at 2.0+ engine sigmas, 96c-97c at 2.0+ on the larger of hour and 15-min volatility) trade for real from a 75% read, pullback's on the larger of its walk and the engine sigma; chart, the early favourite, the fitted rule and late are paper | Stake x2 from a 75% read, x3 from 85%, up to 50% of the balance a window | Pullback's base stake is 6.5% of the balance while 87% of its last 30 real trades won, flat under 80% | 3 entries a window, 6 from a 85% read"), "{}", line);
        assert!(line.ends_with("Buy buttons pay up to 3c over the ask | Pullback's research record buys asks up to 90c, the paper account and real money up to 84c, down to 120 s left, BTC 0.30% past the strike, 3 more entries a window | RISK: BTC 0.25% past the strike and 6 more entries a window, same stakes"), "{}", line);
    }

    #[test]
    fn a_cash_out_sells_at_the_bid_or_up_to_3c_under_it() {
        assert!((cashout_limit(0.72) - 0.69).abs() < 1e-9 && (cashout_limit(0.02) - 0.01).abs() < 1e-9);
        let q = LiveQuote { ticker: "KXBTC15M-X".into(), strike: 0.0, close_ts: 0, yes_bid: Some(0.70), yes_ask: Some(0.73), at: Instant::now(), depth: None };
        assert_eq!(q.bid("KXBTC15M-X", Side::Yes), Some(0.70));
        assert_eq!(q.bid("KXBTC15M-X", Side::No), Some(0.27), "the NO bid is what the YES ask leaves");
        assert_eq!(q.bid("KXBTC15M-Y", Side::Yes), None, "another window's book prices nothing");
        // Selling YES at 69c is an ask at 69c on the YES book; selling NO at 24c is a bid at 76c.
        assert_eq!(v2_order_terms(Side::No, 1.0 - 0.69), ("ask", "0.6900".to_string()));
        assert_eq!(v2_order_terms(Side::Yes, 1.0 - 0.24), ("bid", "0.7600".to_string()));
        // A cashed-out window takes no more of the bot's orders; the site's own buys and other windows are untouched.
        assert!(blocked_by_cashout(Some("KXBTC15M-X"), "KXBTC15M-X", "pullback-KXBTC15M-X-1"));
        assert!(!blocked_by_cashout(Some("KXBTC15M-X"), "KXBTC15M-X", "manual-KXBTC15M-X-1"));
        assert!(!blocked_by_cashout(Some("KXBTC15M-X"), "KXBTC15M-Y", "pullback-KXBTC15M-Y-1") && !blocked_by_cashout(None, "KXBTC15M-X", "fav-1"));
    }

    #[test]
    fn a_site_order_pays_up_to_3c_over_the_streams_ask() {
        assert_eq!(manual_limit(0.63), 0.66, "Dec 8: four clicks failed at a 65c limit on a 63c REST ask");
        assert_eq!(manual_limit(0.98), 0.99);
        assert_eq!(manual_limit_price(&json!({ "limit_cents": null })), Ok(None), "no limit is a buy at the ask");
        assert_eq!(manual_limit_price(&json!({ "limit_cents": 40 })), Ok(Some(0.40)));
        assert!(manual_limit_price(&json!({ "limit_cents": 0 })).is_err() && manual_limit_price(&json!({ "limit_cents": 100 })).is_err());
        assert!(limit_touched(Some(0.40), 0.40) && limit_touched(Some(0.38), 0.40), "at the limit or under");
        assert!(!limit_touched(Some(0.41), 0.40) && !limit_touched(None, 0.40), "above it, or no quote, it waits");
        let w = waiting_from(&json!({ "id": "a", "ticker": "KXBTC15M-X", "side": "no", "dollars": "10", "limit_cents": 35 })).unwrap();
        assert!(w.side == Side::No && w.dollars == 10.0 && w.limit == 0.35);
        let at = Instant::now();
        let q = LiveQuote { ticker: "KXBTC15M-A".into(), strike: 1.0, close_ts: 9, yes_bid: Some(0.61), yes_ask: Some(0.63), at, depth: None };
        assert_eq!(q.ask("KXBTC15M-A", Side::Yes, at), Some(0.63));
        assert_eq!(q.ask("KXBTC15M-A", Side::No, at), Some(0.39));
        assert_eq!(q.ask("KXBTC15M-B", Side::Yes, at), None, "another window's book");
        assert_eq!(q.ask("KXBTC15M-A", Side::Yes, at + LIVE_QUOTE_MAX_AGE + Duration::from_millis(1)), None, "a book that has gone quiet");
    }

    #[test]
    fn the_comeback_idea_buys_the_trailing_side_the_chart_still_rates() {
        // 0.10% a minute: with 8 minutes left and BTC 0.10% under the strike, the walk gives YES about 36%.
        let sigma = 0.001 / 60f64.sqrt();
        let up = comeback_entry(0.24, 0.25, 49_950.0, 50_000.0, 480.0, sigma, 0.0002, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE).unwrap();
        assert!(matches!(up.side, Side::Yes) && (up.price - 0.25).abs() < 1e-9 && up.p_yes > 0.35 && up.p_yes < 0.37);
        assert!(comeback_entry(0.24, 0.25, 49_950.0, 50_000.0, 480.0, sigma, -0.0002, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE).is_none(), "BTC still running away: wait for the turn");
        assert!(comeback_entry(0.24, 0.25, 49_950.0, 50_000.0, 480.0, sigma, 0.0, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE).is_none(), "no turn yet");
        assert!(comeback_entry(0.27, 0.28, 49_950.0, 50_000.0, 480.0, sigma, 0.0002, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE).is_none(), "less than 10c above the ask");
        let down = comeback_entry(0.75, 0.76, 50_050.0, 50_000.0, 480.0, sigma, -0.0002, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE).unwrap();
        assert!(matches!(down.side, Side::No) && (down.price - 0.25).abs() < 1e-9);
        assert!(comeback_entry(0.75, 0.76, 50_050.0, 50_000.0, 480.0, sigma, 0.0002, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE).is_none(), "NO needs BTC turning down");
        assert!(comeback_entry(0.60, 0.61, 50_050.0, 50_000.0, 480.0, sigma, -0.0002, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE).is_none(), "the favourite is not its trade");
        assert!(comeback_entry(0.05, 0.06, 49_950.0, 50_000.0, 480.0, sigma, 0.0002, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE).is_none(), "under 10c is a lottery ticket");
        assert!(comeback_entry(0.24, 0.25, 49_950.0, 50_000.0, 480.0, 0.00001, 0.0002, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE).is_none(), "a quiet chart gives it no chance");
        assert!(comeback_entry(0.24, 0.25, 49_950.0, 0.0, 480.0, sigma, 0.0002, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE).is_none());
        // The paper variant takes 8c above the ask and stops at 39c: the walk gives YES about 36% here.
        let eight = comeback_entry(0.27, 0.28, 49_950.0, 50_000.0, 480.0, sigma, 0.0002, COMEBACK8_MIN_EDGE, COMEBACK8_MAX_PRICE).unwrap();
        assert!(matches!(eight.side, Side::Yes) && (eight.price - 0.28).abs() < 1e-9);
        assert!(comeback_entry(0.28, 0.29, 49_950.0, 50_000.0, 480.0, sigma, 0.0002, COMEBACK8_MIN_EDGE, COMEBACK8_MAX_PRICE).is_none(), "less than 8c above the ask");
        assert!(comeback_entry(0.59, 0.60, 50_050.0, 50_000.0, 480.0, sigma, -0.0002, COMEBACK8_MIN_EDGE, COMEBACK8_MAX_PRICE).is_none(), "a 40c ask is past the band");
        assert!(comeback_entry(0.69, 0.70, 50_050.0, 50_000.0, 480.0, sigma, -0.0002, COMEBACK_MIN_EDGE, COMEBACK_MAX_PRICE).is_none(), "a 30c ask is past the band since Dec 7");
    }

    #[test]
    fn hermes_tune_is_clamped_and_needs_every_number() {
        let txt = r#"{"version":"20261207-2100","params":{"min_edge_c":12,"min_ask_c":10,"max_ask_c":29,"min_secs":120,"max_secs":480,"cap_per_side":8,"skip_range_pos":0.8,"strong_mult":2,"need_turn":true,"quiet_hours":[22,23,99]}}"#;
        let t = hermes_tune_from_json(txt).unwrap();
        assert!((t.min_edge - 0.12).abs() < 1e-9 && (t.max_price - 0.29).abs() < 1e-9 && t.max_per_side == 8 && t.need_turn && t.quiet_hours == vec![22, 23] && t.version == "20261207-2100");
        let wild = hermes_tune_from_json(&txt.replace("\"strong_mult\":2", "\"strong_mult\":50").replace("\"cap_per_side\":8", "\"cap_per_side\":500").replace("\"min_edge_c\":12", "\"min_edge_c\":-3").replace("\"max_ask_c\":29", "\"max_ask_c\":99")).unwrap();
        assert!(wild.strong_mult == 3.0 && wild.max_per_side == 12 && (wild.min_edge - 0.05).abs() < 1e-9 && (wild.max_price - 0.60).abs() < 1e-9, "values outside the bounds are clamped");
        assert!(hermes_tune_from_json(&txt.replace("\"min_secs\":120,", "")).is_none(), "a missing number is no tune");
        assert!(hermes_tune_from_json(&txt.replace("\"min_ask_c\":10", "\"min_ask_c\":30").replace("\"max_ask_c\":29", "\"max_ask_c\":15")).is_none(), "an empty band is no tune");
        assert!(hermes_tune_from_json("not json").is_none() && hermes_tune_from_json("{}").is_none());
        // Without the turn the rule may buy either side; the band's floor is its own.
        let sigma = 0.001 / 60f64.sqrt();
        assert!(comeback_entry_in(0.24, 0.25, 49_950.0, 50_000.0, 480.0, sigma, 1.0, 0.10, 0.10, 0.29).is_some());
        assert!(comeback_entry_in(0.24, 0.25, 49_950.0, 50_000.0, 480.0, sigma, 1.0, 0.10, 0.26, 0.29).is_none(), "under the band's floor");
        assert_eq!(comeback_setup_at(Side::Yes, 49_900.0, Some((49_000.0, 50_000.0)), None, Some(1), None, None, None, 1.01), (false, 0), "a skip line above 1 never skips");
    }

    #[test]
    fn hermes_pullback_tune_is_clamped_and_its_rows_are_told_once() {
        let txt = r#"{"version":"20261208-21","params":{"lead_pct":0.35,"max_ask_c":85,"min_secs":180},"why":"quiet tape","replay":"200 trades, 91% won"}"#;
        let t = pullback_tune_from_json(txt).unwrap();
        assert!((t.min_lead - 0.0035).abs() < 1e-9 && (t.max_price - 0.85).abs() < 1e-9 && t.min_secs == 180.0 && t.version == "20261208-21");
        let wild = pullback_tune_from_json(&txt.replace("0.35", "0.01").replace("85", "99").replace("180", "5")).unwrap();
        assert!((wild.min_lead - 0.0025).abs() < 1e-9 && (wild.max_price - 0.90).abs() < 1e-9 && wild.min_secs == 120.0, "values outside the bounds are clamped");
        assert!(pullback_tune_from_json(&txt.replace("\"min_secs\":180", "\"x\":1")).is_none() && pullback_tune_from_json("not json").is_none());
        let findings = r#"{"version":"20261208-22","items":[{"headline":"Leads hold better after 20:00 UTC","evidence":"61 windows"},{"headline":""},{"headline":"x\ny"}]}"#;
        let mut told = (String::new(), String::new());
        let rows = hermes_rows(Some(txt), Some(findings), &mut told);
        let heads: Vec<String> = rows.iter().map(|r| format!("{}: {}", r["title"].as_str().unwrap(), r["subtitle"].as_str().unwrap())).collect();
        assert_eq!(heads, ["pullback: Hermes set the live pullback: BTC 0.35% past the strike, asks up to 85c, down to 180 s left", "finding: Leads hold better after 20:00 UTC", "finding: x y"]);
        assert_eq!(rows[0]["message"], "quiet tape | replay: 200 trades, 91% won");
        assert_eq!(told, ("20261208-21".to_string(), "20261208-22".to_string()));
        assert!(hermes_rows(Some(txt), Some(findings), &mut told).is_empty(), "a version is told once");
        assert!(hermes_rows(None, Some("{"), &mut told).is_empty());
    }

    #[test]
    fn hermes_skips_only_cover_their_rule_and_conditions() {
        let txt = r#"{"version":"20261210-21","why":"gap entries under 0.6 sigma lost on both halves","skips":[
            {"id":"near-gap","rule":"Gap rule","when":[{"field":"z","op":"<","value":0.6}],"expires_ts":2000},
            {"id":"old","rule":"*","when":[{"field":"price_c","op":">","value":1}],"expires_ts":1000},
            {"id":"bad","rule":"*","when":[{"field":"hour","op":"<","value":5}],"expires_ts":2000},
            {"id":"both","rule":"*","when":[{"field":"move60","op":"<","value":0},{"field":"flow60","op":"<","value":-0.2}],"expires_ts":2000}]}"#;
        let (version, skips) = hermes_skips_from_json(txt, 1500);
        assert_eq!(version, "20261210-21");
        assert_eq!(skips.iter().map(|k| k.id.as_str()).collect::<Vec<_>>(), ["near-gap", "both"], "expired and unknown-field skips are dropped");
        let f = |pairs: &[(&'static str, f64)]| pairs.iter().cloned().collect::<std::collections::HashMap<_, _>>();
        assert_eq!(hermes_skip_hit(&skips, "gap rule", &f(&[("z", 0.4)])).map(|k| k.id.as_str()), Some("near-gap"));
        assert!(hermes_skip_hit(&skips, "pullback", &f(&[("z", 0.4)])).is_none(), "another rule is not covered");
        assert!(hermes_skip_hit(&skips, "gap rule", &f(&[("z", 0.8)])).is_none());
        assert!(hermes_skip_hit(&skips, "gap rule", &f(&[])).is_none(), "an unknown field never skips");
        assert!(hermes_skip_hit(&skips, "pullback", &f(&[("move60", -0.1), ("flow60", 0.1)])).is_none(), "every condition must hold");
        assert_eq!(hermes_skip_hit(&skips, "pullback", &f(&[("move60", -0.1), ("flow60", -0.5)])).map(|k| k.id.as_str()), Some("both"));
        let mut told = String::new();
        let row = hermes_skip_row(Some(txt), 1500, &mut told).unwrap();
        assert_eq!(row["subtitle"], "Paper account now skips: gap rule when z < 0.6; * when move60 < 0 and flow60 < -0.2");
        assert!(hermes_skip_row(Some(txt), 1500, &mut told).is_none(), "a version is told once");
        assert_eq!(hermes_skips_from_json("nope", 0), (String::new(), Vec::new()));
    }

    #[test]
    fn entry_fields_read_from_the_bought_sides_view() {
        let mut v = vol::VolState::default();
        let now = 1_800_000_000i64;
        for i in 0..20 {
            v.push_tick(now - 1200 + i * 60, 50_000.0 + (i as f64) * 10.0);
        }
        v.set_candle_sigma(0.003);
        let yes = entry_fields(&v, Some([1.0, 1.0, 30.0, 10.0]), 50_000.0, now + 300, 50_150.0, Side::Yes, 0.8, now);
        let no = entry_fields(&v, Some([1.0, 1.0, 30.0, 10.0]), 50_000.0, now + 300, 50_150.0, Side::No, 0.2, now);
        assert_eq!(yes["secs_left"], 300.0);
        assert_eq!(yes["price_c"], 80.0);
        assert!((yes["lead_pct"] - 0.3).abs() < 1e-9 && (no["lead_pct"] + 0.3).abs() < 1e-9);
        assert!(yes["z"] > 0.0 && (yes["z"] + no["z"]).abs() < 1e-9);
        assert!((yes["k_depth"] - 0.5).abs() < 1e-9 && (no["k_depth"] + 0.5).abs() < 1e-9);
    }

    #[test]
    fn the_comeback_skips_the_top_of_the_range_and_doubles_on_a_real_turn() {
        let range = Some((49_000.0, 50_000.0));
        // The hour's closes ran 49,000 to 50,000. A YES bought with BTC at 49,100 is a turn from the bottom of the range;
        // one bought at 49,900 has BTC at the top of its range yet still under the strike, the setup that lost on both halves.
        let read = |side, spot, streak, s15, s60| comeback_setup(side, spot, range, None, streak, None, s15, s60);
        assert_eq!(read(Side::Yes, 49_100.0, Some(1), None, None), (false, 1), "bottom fifth the trade's way is a sign");
        assert_eq!(read(Side::Yes, 49_900.0, Some(1), None, None), (true, 0), "top fifth against the trade is skipped");
        assert_eq!(read(Side::No, 49_900.0, Some(-1), None, None), (false, 1), "NO with BTC at the top of the range: a sign");
        assert_eq!(read(Side::No, 49_100.0, Some(-1), None, None), (true, 0), "NO with BTC at the bottom: skipped");
        assert_eq!(read(Side::Yes, 49_500.0, Some(3), None, None), (false, 1), "three closes up in a row");
        assert_eq!(read(Side::Yes, 49_500.0, Some(-3), None, None), (false, 0), "three closes down is not a turn up");
        assert_eq!(read(Side::No, 49_500.0, Some(-3), None, None), (false, 1));
        assert_eq!(read(Side::Yes, 49_500.0, Some(2), Some(0.7), Some(1.0)), (false, 1), "volatility calming to 0.7 of the hour's");
        assert_eq!(read(Side::Yes, 49_500.0, Some(2), Some(0.9), Some(1.0)), (false, 0));
        assert_eq!(read(Side::Yes, 49_100.0, Some(3), Some(0.7), Some(1.0)), (false, 3), "bottom fifth, three closes up and calm: three signs");
        assert_eq!(comeback_setup(Side::Yes, 49_500.0, None, None, None, None, None, None), (false, 0), "no chart history: plain entry");
    }

    #[test]
    fn an_exhausted_run_back_is_the_fourth_sign_and_two_signs_stake_x5() {
        // The last 15 minutes' closes ran 49,400 to 49,800. A YES with BTC at 49,580 is 0.44% under that high and the
        // last minute rose 0.06%: the run up is spent and coming back. At 0.03% a minute, or from 49,700 (0.20% under
        // the high), it is not. NO mirrors it against the low.
        assert!(comeback_exhausted(Side::Yes, 49_580.0, 49_400.0, 49_800.0, 0.0006));
        assert!(!comeback_exhausted(Side::Yes, 49_580.0, 49_400.0, 49_800.0, 0.0003), "a turn under 0.05% a minute is not enough");
        assert!(!comeback_exhausted(Side::Yes, 49_700.0, 49_400.0, 49_800.0, 0.0006), "0.20% from the high is no excursion");
        assert!(!comeback_exhausted(Side::Yes, 49_580.0, 49_400.0, 49_800.0, -0.0006), "still falling: not a turn");
        assert!(comeback_exhausted(Side::No, 49_620.0, 49_400.0, 49_800.0, -0.0006));
        assert!(!comeback_exhausted(Side::No, 49_620.0, 49_400.0, 49_800.0, 0.0006));
        assert!(!comeback_exhausted(Side::Yes, 0.0, 49_400.0, 49_800.0, 0.0006));
        let r15 = Some((49_400.0, 49_800.0));
        assert_eq!(comeback_setup(Side::Yes, 49_580.0, None, r15, None, Some(0.0006), None, None), (false, 1), "the exhausted run alone is one sign");
        assert_eq!(comeback_setup(Side::Yes, 49_580.0, None, r15, Some(3), Some(0.0006), None, None), (false, 2), "with three closes up: two");
        assert_eq!(comeback_setup(Side::Yes, 49_580.0, None, r15, Some(3), None, None, None), (false, 1), "no turn reading: the run cannot count");
        assert_eq!(comeback_mult(0), 1.0);
        assert_eq!(comeback_mult(1), COMEBACK_STRONG_STAKE_MULT);
        assert_eq!(comeback_mult(2), COMEBACK_TWO_SIGN_STAKE_MULT);
        assert_eq!(comeback_mult(4), COMEBACK_TWO_SIGN_STAKE_MULT, "more than two signs stakes the same x5");
    }

    #[test]
    fn the_comeback_sleeps_from_22_to_02_utc() {
        for h in [22u32, 23, 0, 1] {
            assert!(COMEBACK_QUIET_HOURS_UTC.contains(&h), "{h}:00 UTC is quiet");
        }
        for h in [2u32, 16, 17, 21] {
            assert!(!COMEBACK_QUIET_HOURS_UTC.contains(&h), "{h}:00 UTC trades");
        }
    }

    #[test]
    fn a_strong_turn_only_counts_near_the_strike() {
        assert!(comeback_near(49_900.0, 50_000.0), "0.20% under the strike");
        assert!(comeback_near(50_140.0, 50_000.0), "0.28% over");
        assert!(!comeback_near(49_840.0, 50_000.0), "0.32% away stakes the base");
        assert!(!comeback_near(0.0, 50_000.0));
    }

    #[test]
    fn the_comeback_stakes_more_the_likelier_the_win() {
        // Walk 45% against a 20c ask: Kelly 0.3125 of the balance. A quarter of it on $40 is $3.13, so the $5 base stands;
        // on $200 it is $15.63 and takes over. No edge, or paper, keeps the base.
        assert_eq!(comeback_stake(5.0, 0.25, 0.45, 0.20, 40.0, true), 5.0);
        assert!((comeback_stake(5.0, 0.25, 0.45, 0.20, 200.0, true) - 15.625).abs() < 1e-9);
        assert!(comeback_stake(5.0, 0.25, 0.30, 0.20, 200.0, true) < comeback_stake(5.0, 0.25, 0.45, 0.20, 200.0, true), "a likelier win stakes more");
        assert_eq!(comeback_stake(5.0, 0.25, 0.15, 0.20, 200.0, true), 5.0, "no edge, no Kelly stake");
        assert_eq!(comeback_stake(5.0, 0.0, 0.45, 0.20, 200.0, true), 5.0, "COMEBACK_KELLY=0 turns it off");
        assert_eq!(comeback_stake(5.0, 0.25, 0.45, 0.20, 200.0, false), 5.0, "paper stakes the base");
    }

    #[test]
    fn a_comeback_rule_never_buys_against_the_side_it_holds() {
        assert!(same_side_as_held(None, Side::Yes), "the first entry of a window is free");
        assert!(same_side_as_held(None, Side::No));
        assert!(same_side_as_held(Some(Side::Yes), Side::Yes), "repeats on the held side go on");
        assert!(!same_side_as_held(Some(Side::Yes), Side::No), "NO after YES is a hedge, not a trade");
        assert!(!same_side_as_held(Some(Side::No), Side::Yes));
    }

    #[test]
    fn fees_are_rounded_up_to_the_cent() {
        assert!((order_fee(0.95, 5) - 0.02).abs() < 1e-9);
        assert!((order_fee(0.50, 4) - 0.07).abs() < 1e-9);
        assert!((order_fee(0.50, 10) - 0.18).abs() < 1e-9);
    }

    #[test]
    fn the_lag_log_records_the_quote_after_a_fast_btc_move() {
        let t0 = Instant::now();
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let mut lag = LagLog::default();
        let mut see = |ms: u64, spot: f64, bid: f64, ask: f64| lag.observe(at(ms), ms as i64, "T", 78_000.0, 400.0, spot, bid, ask, 0);
        assert!(see(0, 78_000.0, 0.50, 0.51).is_empty());
        assert!(see(400, 78_010.0, 0.50, 0.51).is_empty());
        assert!(see(800, 78_020.0, 0.50, 0.51).is_empty());
        assert!(see(1_100, 78_022.0, 0.50, 0.51).is_empty());
        assert!(see(1_600, 78_023.0, 0.55, 0.56).is_empty());
        assert!(see(3_000, 78_024.0, 0.58, 0.59).is_empty());
        let done = see(5_900, 78_024.0, 0.60, 0.61);
        assert_eq!(done.len(), 1);
        let e = &done[0];
        assert_eq!(e["move"].as_f64(), Some(20.0));
        assert_eq!(e["ask"].as_f64(), Some(0.51));
        let asks: Vec<f64> = e["samples"].as_array().unwrap().iter().map(|x| x["ask"].as_f64().unwrap()).collect();
        assert_eq!(asks, vec![0.51, 0.56, 0.59, 0.59, 0.61]);
        assert_eq!(e["samples"][0]["ms"].as_u64(), Some(300));
    }

    #[test]
    fn the_lag_log_skips_slow_moves_and_near_certain_books() {
        let t0 = Instant::now();
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let mut slow = LagLog::default();
        for i in 0..20u64 {
            assert!(slow.observe(at(i * 1_000), 0, "T", 78_000.0, 400.0, 78_000.0 + 10.0 * i as f64, 0.50, 0.51, 0).is_empty());
        }
        assert!(slow.pending.is_empty());
        let mut sure = LagLog::default();
        sure.observe(at(0), 0, "T", 78_000.0, 400.0, 78_000.0, 0.97, 0.98, 0);
        sure.observe(at(500), 0, "T", 78_000.0, 400.0, 78_030.0, 0.97, 0.98, 0);
        assert!(sure.pending.is_empty());
    }

    #[test]
    fn an_order_reads_its_fill_and_fees_from_kalshi() {
        let v = json!({"order": {"status": "canceled", "fill_count_fp": "3.00", "maker_fees_dollars": "0.0100", "taker_fees_dollars": "0.0000"}});
        assert_eq!(order_state_from_json(&v), Some(OrderState { resting: false, filled: 3.0, fees: 0.01 }));
        let resting = json!({"order": {"status": "resting", "fill_count_fp": "0.00"}});
        assert_eq!(order_state_from_json(&resting), Some(OrderState { resting: true, filled: 0.0, fees: 0.0 }));
        assert_eq!(order_state_from_json(&json!({"error": "not found"})), None);
    }

    #[test]
    fn the_early_favourite_skips_no_hours() {
        let open = |h: i64, m: i64| 1_796_256_000 + h * 3600 + m * 60 + 900;
        let skip = Adaptive::default().fav_skip_hours;
        assert!((0..24).all(|h| fav_hour_ok(open(h, 0), &skip)));
        assert!(!fav_hour_ok(open(12, 0), &[12]));
    }

    #[test]
    fn the_balance_is_the_cash_on_the_exchange_the_btc_market_trades_on() {
        let v = json!({"balance": 2491, "balance_dollars": "24.9155", "balance_breakdown": [
            {"balance": "24.5000", "exchange_index": 0}, {"balance": "0.0000", "exchange_index": 1}, {"balance": "0.4155", "exchange_index": 2}]});
        assert!((spendable_balance(&v) - 0.4155).abs() < 1e-9);
        assert!((spendable_balance(&json!({"balance_dollars": "24.9155"})) - 24.9155).abs() < 1e-9);
        assert!((spendable_balance(&json!({"balance": 2491})) - 24.91).abs() < 1e-9);
        assert_eq!(spendable_balance(&json!({})), 0.0);
    }

    #[test]
    fn the_dip_rule_buys_a_side_at_70_to_75c_only_after_it_fell() {
        let up = dip_entry(0.71, 0.72, 0.77, 0.78).unwrap();
        assert_eq!(up.side.as_str(), "yes");
        assert!((up.price - 0.72).abs() < 1e-9);
        let down = dip_entry(0.26, 0.27, 0.20, 0.21).unwrap();
        assert_eq!(down.side.as_str(), "no");
        assert!((down.price - 0.74).abs() < 1e-9);
        assert!(dip_entry(0.71, 0.72, 0.71, 0.72).is_none());
        assert!(dip_entry(0.71, 0.72, 0.60, 0.61).is_none());
        assert!(dip_entry(0.75, 0.76, 0.80, 0.81).is_none());
        assert!((dip_limit(0.75) - 0.76).abs() < 1e-9);
    }

    #[test]
    fn the_gap_model_leans_with_the_distance_and_against_the_15_minute_run() {
        let s = 0.0004 / 60f64.sqrt();
        let flat = [100.0; 4];
        assert!((gap_p_up(100.0, 100.0, 600.0, s, s, flat).unwrap() - 0.5).abs() < 0.02);
        let above = gap_p_up(100.1, 100.0, 600.0, s, s, [100.1; 4]).unwrap();
        assert!(above > 0.7, "{}", above);
        let ran_up = gap_p_up(100.1, 100.0, 600.0, s, s, [100.1, 100.1, 100.1, 99.9]).unwrap();
        assert!(ran_up < above);
        assert!(gap_p_up(100.0, 100.0, 600.0, s, s, [0.0, 100.0, 100.0, 100.0]).is_none());
    }

    #[test]
    fn calm_trend_skip_needs_a_calm_hour_and_the_trend_side() {
        let mut h = ChopHistory::new();
        for (k, c) in [(1, 1), (2, 2), (3, 1), (4, 2)] {
            h.insert(9_000 - k * 900, c);
        }
        assert!(calm_trend_skip(&h, 9_000, Some(-80.0), Side::No));
        assert!(!calm_trend_skip(&h, 9_000, Some(-80.0), Side::Yes));
        assert!(!calm_trend_skip(&h, 9_000, None, Side::No));
        h.insert(9_000 - 900, 3);
        assert!(!calm_trend_skip(&h, 9_000, Some(-80.0), Side::No));
        h.remove(&(9_000 - 900));
        assert!(!calm_trend_skip(&h, 9_000, Some(-80.0), Side::No));
    }

    #[test]
    fn analog_bets_on_the_risk_account_only() {
        assert_eq!(["analog", "doubledown", "comeback", "forecast", "fitted", "noloss"].map(sim_account), ["risk", "risk", "risk", "sim", "sim", "sim"]);
        assert!(RISK_ONLY_RULES.iter().all(|r| !REAL_RULES.contains(r)));
        let now = chrono::Utc::now().timestamp();
        let mut a = sim_trade("BTC 15 min (risk: analog)", "risk-analog-T-1", 80.0, Some(-80.0), now - 60);
        a.side = "no".into();
        let mut f = sim_trade("BTC 15 min (sim: forecast)", "sim-forecast-T-2", 8.0, Some(2.0), now);
        f.side = "yes".into();
        let t = a.ticker.clone();
        assert!(!is_sim(&a) && is_sim(&f), "the paper balance leaves the Risk account's bets out");
        assert_eq!(risk_window_side(&[f, a], &t).as_deref(), Some("no"));
    }

    #[test]
    fn the_real_forecast_distance_band_comes_from_the_host() {
        assert!(forecast_real_dist_ok(55.0, None, None, false) && !forecast_real_dist_ok(54.0, None, None, false) && forecast_real_dist_ok(500.0, None, None, false));
        assert!(forecast_real_dist_ok(10.0, None, None, true), "following paper with no line set");
        for follows in [false, true] {
            assert!(forecast_real_dist_ok(41.0, Some(40.0), Some(70.0), follows) && forecast_real_dist_ok(69.0, Some(40.0), Some(70.0), follows));
            assert!(!forecast_real_dist_ok(39.0, Some(40.0), Some(70.0), follows) && !forecast_real_dist_ok(70.0, Some(40.0), Some(70.0), follows) && !forecast_real_dist_ok(89.0, Some(40.0), Some(70.0), follows));
        }
    }

    #[test]
    fn real_money_follows_paper_only_when_the_host_says_so() {
        assert!(real_follows_paper_from(Some("1")) && real_follows_paper_from(Some(" TRUE ")) && real_follows_paper_from(Some("on")));
        assert!(!real_follows_paper_from(None) && !real_follows_paper_from(Some("0")) && !real_follows_paper_from(Some("")) && !real_follows_paper_from(Some("off")));
    }

    #[test]
    fn the_streak_zone_stake_needs_the_zone_the_setting_and_the_balance() {
        assert_eq!(streak_zone_stake_from(Some("100"), true), Some(100.0));
        assert_eq!(streak_zone_stake_from(Some(" 100 "), false), None, "outside the zone nothing changes");
        for off in [None, Some("0"), Some("-5"), Some("abc"), Some("NaN")] {
            assert_eq!(streak_zone_stake_from(off, true), None, "unset or not a positive number leaves it off");
        }
        assert_eq!(streak_real_stake(Some(100.0), 0.45, 500.0, 30.0), 100.0);
        assert_eq!(streak_real_stake(Some(100.0), 0.0, 102.0, 30.0), 30.0, "the balance must cover the stake and its fee");
        assert_eq!(streak_real_stake(Some(100.0), 0.45, 80.0, 24.0), 36.0, "short of the zone's dollars it is the share of the balance");
        assert_eq!(streak_real_stake(None, 0.45, 500.0, 30.0), 30.0, "outside the zone the share changes nothing");
        assert_eq!((streak_zone_share_from(Some("0.45")), streak_zone_share_from(Some("45")), streak_zone_share_from(None)), (0.45, 0.0, 0.0));
    }

    #[test]
    fn a_window_is_choppy_on_the_hour_before_it() {
        let (none, mut hud, mut own) = (ChopHistory::new(), ChopHistory::new(), ChopHistory::new());
        for (k, c) in [(1, 5), (2, 2), (3, 2), (4, 2)] {
            hud.insert(9_000 - k * 900, c);
        }
        assert_eq!(hour_crosses(&hud, &none, 9_000), Some(2.75));
        assert!(hour_crosses(&hud, &none, 9_000).unwrap() >= CHOPPY_HOUR_MIN);
        own.insert(8_100, 0);
        assert_eq!(hour_crosses(&hud, &own, 9_000), Some(2.75), "the HUD's count wins");
        hud.remove(&8_100);
        assert_eq!(hour_crosses(&hud, &own, 9_000), Some(1.5), "the bot's own fills a gap");
        own.remove(&8_100);
        assert_eq!(hour_crosses(&hud, &own, 9_000), None);
    }

    #[test]
    fn strike_crosses_count_only_moves_past_the_band() {
        let (mut last, mut n) = (None, 0u32);
        for spot in [100_020.0, 100_005.0, 99_995.0, 100_008.0, 99_985.0, 100_011.0, 99_000.0, 0.0] {
            count_strike_cross(&mut last, &mut n, spot, 100_000.0);
        }
        assert_eq!(n, 3);
    }

    #[test]
    fn the_gap_rule_buys_a_favourite_8c_under_the_model_pulled_halfway_to_the_market() {
        assert!(mid_band_skip(0.60, 300) && mid_band_skip(0.69, 180) && mid_band_skip(0.65, 420));
        assert!(!mid_band_skip(0.70, 300) && !mid_band_skip(0.59, 300) && !mid_band_skip(0.65, 421) && !mid_band_skip(0.65, 179));
        let e = final_entry(50_004.0, 0.97, 50_000.0, 0.80, 0.82).unwrap();
        assert_eq!((e.side, e.price), (Side::Yes, 0.82));
        let e = final_entry(49_990.0, 0.02, 50_000.0, 0.15, 0.17).unwrap();
        assert_eq!((e.side, e.price), (Side::No, 0.85));
        assert!(final_entry(50_001.0, 0.90, 50_000.0, 0.60, 0.62).is_none(), "under $2 past the strike");
        assert!(final_entry(50_010.0, 0.99, 50_000.0, 0.93, 0.95).is_none(), "95c is over the cap");
        assert!(final_entry(50_005.0, 0.85, 50_000.0, 0.80, 0.82).is_none(), "3c is under the edge");
        assert!(near_strike_skip(50_010.0, 50_000.0, 301));
        assert!(!near_strike_skip(50_010.0, 50_000.0, 300));
        assert!(!near_strike_skip(50_025.0, 50_000.0, 600));
        assert!(near_strike_skip(49_976.0, 50_000.0, 600));
        let e = learn_entry(0.70, 0.59, 0.60).unwrap();
        assert_eq!((e.side, e.price), (Side::Yes, 0.60));
        assert!(learn_entry(0.66, 0.59, 0.60).is_none(), "6c over the ask is under 5c after the fee");
        let e = learn_entry(0.30, 0.39, 0.40).unwrap();
        assert_eq!((e.side, e.price), (Side::No, 0.61));
        assert!(learn_entry(0.99, 0.94, 0.95).is_none(), "95c is out of the band");
        let e = learn_entry(0.70, 0.59, 0.60).unwrap();
        assert!((learn_net_edge(0.70, &e) - (0.10 - 0.07 * 0.6 * 0.4)).abs() < 1e-9);
        assert!(learn_far(50_030.0, 50_000.0, Some(0.45)) && learn_far(49_960.0, 50_000.0, Some(1.0)));
        assert!(!learn_far(50_100.0, 50_000.0, Some(0.44)) && !learn_far(50_100.0, 50_000.0, None));
        assert!(rebuy_entry(0.64, Side::Yes, 0.55, 0.73, 0.53).is_some(), "18c under the buy, 2c off the low, 8c of edge");
        assert!(rebuy_entry(0.64, Side::Yes, 0.63, 0.73, 0.53).is_none(), "only 10c under the buy");
        assert!(rebuy_entry(0.64, Side::Yes, 0.55, 0.73, 0.55).is_none(), "still at its low");
        assert!(rebuy_entry(0.57, Side::Yes, 0.55, 0.73, 0.53).is_none(), "the model no longer rates it");
        assert!(rebuy_entry(0.36, Side::No, 0.55, 0.73, 0.53).is_some() && rebuy_entry(0.52, Side::Yes, 0.42, 0.60, 0.40).is_none());
        assert!(learn_entry(0.45, 0.29, 0.30).is_none(), "under 50c is the underdog");
        let pf = forecast_p_up(50_100.0, 50_000.0, 500.0, 0.0001, 0.0001).unwrap();
        assert!(pf > 0.5 && pf < 1.0 && forecast_p_up(50_000.0, 50_000.0, 500.0, 0.0001, 0.0001).map_or(false, |p| (p - 0.5).abs() < 1e-9));
        assert!(forecast_p_up(49_900.0, 50_000.0, 500.0, 0.0001, 0.0001).unwrap() < 0.5 && forecast_p_up(50_000.0, 50_000.0, 0.0, 0.0001, 0.0001).is_none());
        assert_eq!(parse_min_strike_cushion_usd(None), 10.0);
        assert_eq!(parse_min_strike_cushion_usd(Some("")), 10.0);
        assert_eq!(parse_min_strike_cushion_usd(Some("15.5")), 15.5);
        assert_eq!(parse_min_strike_cushion_usd(Some(" 0 ")), 0.0);
        for bad in ["-5", "abc", "NaN", "inf"] {
            assert_eq!(parse_min_strike_cushion_usd(Some(bad)), 10.0, "{}", bad);
        }
        let mut tr = FinalMinuteBrtiTracker::new();
        for sl in [59.9, 59.5, 59.1] {
            tr.update(sl, 100_000.0 + sl);
        }
        assert_eq!(tr.count, 1);
        assert_eq!(tr.sum, 100_059.9);
        tr.update(60.5, 100_000.0);
        tr.update(0.0, 0.0);
        assert_eq!(tr.count, 1, "outside 0-60 s or a zero price records nothing");
        let mut tr = FinalMinuteBrtiTracker::new();
        for sec in (16..=60).rev() {
            tr.update(sec as f64 - 0.5, 100_000.0);
        }
        assert_eq!(tr.count, 45);
        assert!((tr.projected_settlement(100_020.0) - 100_005.0).abs() < 1e-6, "a $20 spike over the last 15 s moves the settlement $5");
        assert_eq!(FinalMinuteBrtiTracker::new().projected_settlement(99_000.0), 99_000.0);
        let mut tr = FinalMinuteBrtiTracker::new();
        for sec in (1..=60).rev() {
            tr.update(sec as f64 - 0.5, 100_000.0);
        }
        assert!(!tr.passes_cushion_guard(Side::Yes, 100_000.0, 99_990.01, 30.0, 10.0), "+$9.99 is inside the dead zone");
        assert!(tr.passes_cushion_guard(Side::Yes, 100_000.0, 99_990.0, 30.0, 10.0), "+$10.00 passes");
        assert!(!tr.passes_cushion_guard(Side::No, 100_000.0, 100_009.99, 30.0, 10.0), "-$9.99 is inside the dead zone");
        assert!(tr.passes_cushion_guard(Side::No, 100_000.0, 100_010.0, 30.0, 10.0), "-$10.00 passes");
        assert!(tr.passes_cushion_guard(Side::Yes, 100_010.0, 100_000.0, 120.0, 10.0) && !tr.passes_cushion_guard(Side::Yes, 100_009.0, 100_000.0, 120.0, 10.0), "before the last minute the current price is used");
        assert!(learn_paper_dist_ok(50_099.0, 50_000.0) && learn_paper_dist_ok(49_901.0, 50_000.0) && !learn_paper_dist_ok(50_100.0, 50_000.0) && !learn_paper_dist_ok(49_850.0, 50_000.0));
        assert_eq!(learn_wait_step(0.65, 0.66, 60), LearnWait::Wait);
        assert_eq!(learn_wait_step(0.65, 0.63, 60), LearnWait::Dipped);
        assert_eq!(learn_wait_step(0.65, 0.64, 180), LearnWait::Buy);
        assert_eq!(learn_wait_step(0.65, 0.82, 181), LearnWait::Buy);
        assert_eq!(learn_wait_step(0.65, 0.97, 181), LearnWait::Dipped);
        assert!(learn_bet_secs_ok(700.0) && learn_bet_secs_ok(600.0) && learn_bet_secs_ok(419.0) && learn_bet_secs_ok(120.0));
        assert!(!learn_bet_secs_ok(599.0) && !learn_bet_secs_ok(420.0) && !learn_bet_secs_ok(500.0) && !learn_bet_secs_ok(721.0) && !learn_bet_secs_ok(119.0));
        assert!(!learn_far(50_029.0, 50_000.0, Some(1.0)) && !learn_far(49_985.0, 50_000.0, Some(1.0)) && !learn_far(0.0, 50_000.0, Some(1.0)));
        let e = gap_entry(0.80, 0.59, 0.60).unwrap();
        assert_eq!(e.side, Side::Yes);
        assert!((e.price - 0.60).abs() < 1e-9);
        assert!((e.p_yes - 0.6975).abs() < 1e-9);
        assert!(gap_entry(0.72, 0.59, 0.60).is_none(), "8c over the ask raw is only 4c once pulled to the market");
        let e = gap_entry(0.10, 0.39, 0.40).unwrap();
        assert_eq!(e.side, Side::No);
        assert!(gap_entry(0.30, 0.69, 0.70).is_none(), "an underdog is out of the band");
    }

    #[test]
    fn the_chart_rule_buys_a_side_the_walk_rates_10c_above_its_ask() {
        // 0.05% a minute; BTC 0.1% above the strike with 10 minutes left is about 74% up.
        let sigma = 0.0005 / 60f64.sqrt();
        let up = chart_entry(0.59, 0.60, 50_050.0, 50_000.0, 600.0, sigma).unwrap();
        assert_eq!(up.side.as_str(), "yes");
        assert!((up.price - 0.60).abs() < 1e-9 && (up.p_yes - 0.736).abs() < 0.005 && up.cents > 0.0);
        assert!(chart_entry(0.62, 0.63, 50_050.0, 50_000.0, 600.0, sigma).is_some());
        assert!(chart_entry(0.63, 0.64, 50_050.0, 50_000.0, 600.0, sigma).is_none());
        let down = chart_entry(0.40, 0.41, 49_950.0, 50_000.0, 600.0, sigma).unwrap();
        assert_eq!(down.side.as_str(), "no");
        assert!((down.price - 0.60).abs() < 1e-9 && down.p_yes < 0.27);
        assert!(chart_entry(0.44, 0.45, 50_050.0, 50_000.0, 600.0, sigma).is_none());
        assert!(chart_entry(0.88, 0.89, 50_400.0, 50_000.0, 600.0, sigma).is_some());
        assert!(chart_entry(0.89, 0.90, 50_400.0, 50_000.0, 600.0, sigma).is_none());
        assert!(chart_entry(0.59, 0.60, 50_050.0, 0.0, 600.0, sigma).is_none());
        assert!(chart_entry(0.59, 0.60, 50_050.0, 50_000.0, 600.0, 0.0).is_none());
        assert!((dip_limit(0.60) - 0.61).abs() < 1e-9);
    }

    #[test]
    fn the_dip_rule_compares_with_a_quote_45_to_90_seconds_old() {
        let mut s: VecDeque<(i64, f64, f64)> = VecDeque::new();
        s.push_back((900, 0.80, 0.81));
        s.push_back((940, 0.77, 0.78));
        s.push_back((980, 0.73, 0.74));
        assert_eq!(dip_reference(&s, 1000), Some((0.77, 0.78)));
        assert_eq!(dip_reference(&s, 1030), Some((0.73, 0.74)));
        assert_eq!(dip_reference(&s, 1100), None);
    }

    #[test]
    fn an_early_favourite_with_more_than_ten_minutes_left_is_taken_from_93c() {
        assert!(fav_entry(0.92, 0.93, 601.0, 0.99).is_some());
        assert!(fav_entry(0.06, 0.07, 601.0, 0.99).is_some());
        assert!(fav_entry(0.91, 0.92, 601.0, 0.99).is_none());
        assert!(fav_entry(0.92, 0.93, 600.0, 0.99).is_none());
    }

    #[test]
    fn the_tuner_file_sets_the_rules_only_while_it_is_fresh_and_complete() {
        let now = 1_796_300_000;
        let txt = |ts: i64| format!(r#"{{"generated_ts":{},"fav_enabled":true,"fav_skip_hours":[0,1,12],"sharp_enabled":false}}"#, ts);
        let a = adaptive_from_json(&txt(now - 3600), now);
        assert_eq!(a, Adaptive { fav_enabled: true, fav_p_win: None, fav_skip_hours: vec![], sharp_enabled: false, dip_enabled: true, chart_enabled: true, comeback_enabled: true });
        let measured = |n: u64| adaptive_from_json(&txt(now - 3600).replace("}", &format!(",\"fav_p_win_lower\":0.911,\"fav_n\":{}}}", n)), now).fav_p_win;
        assert_eq!(measured(253), Some(0.911));
        assert_eq!(measured(FAV_MIN_SAMPLE - 1), None);
        assert_eq!(Adaptive::default().fav_p_win, None);
        let off = adaptive_from_json(&txt(1000).replace("}", ",\"dip_enabled\":false}"), 1000);
        assert!(!off.dip_enabled);
        assert!(!adaptive_from_json(&txt(1000).replace("}", ",\"chart_enabled\":false}"), 1000).chart_enabled);
        assert!(!adaptive_from_json(&txt(1000).replace("}", ",\"comeback_enabled\":false}"), 1000).comeback_enabled);
        assert!(adaptive_from_json(&txt(1000), 1000).comeback_enabled, "an older tuner file leaves the comeback idea on");
        assert_eq!(adaptive_from_json(&txt(now - ADAPTIVE_MAX_AGE_SECS - 1), now), Adaptive::default());
        assert_eq!(adaptive_from_json(&txt(now + 3600), now), Adaptive::default());
        assert_eq!(adaptive_from_json("not json", now), Adaptive::default());
        assert_eq!(adaptive_from_json(r#"{"generated_ts":1796299000,"fav_enabled":false}"#, now), Adaptive::default());
        assert!(Adaptive::default().fav_skip_hours.is_empty());
    }

    #[test]
    fn normal_checks_the_sharp_rise_at_five_four_three_and_one_minutes() {
        std::env::remove_var("BETS_PER_WINDOW");
        let m = mode_params("NORMAL");
        assert_eq!((m.bets_per_window, m.settle_trades), (1, 0));
        assert_eq!(SHARP_CHECKS_SECS_LEFT, &[300.0, 240.0, 180.0, 60.0]);
    }

    #[test]
    fn hour_trend_is_this_strike_against_the_window_that_closed_an_hour_before() {
        let mut st = Strikes::default();
        for (i, k) in [100.0, 110.0, 90.0, 95.0, 130.0].iter().enumerate() {
            st.push(1_000 + i as i64 * 900, *k);
        }
        assert!((st.hour_trend(1_000 + 4 * 900, 130.0).unwrap() - 30.0).abs() < 1e-9);
        assert!((st.hour_trend(1_000 + 5 * 900, 100.0).unwrap() + 10.0).abs() < 1e-9);
        assert!(st.hour_trend(1_000 + 3 * 900, 95.0).is_none());
        st.push(1_000 + 4 * 900, 999.0);
        assert_eq!(st.0.len(), 5);
    }

    #[test]
    fn the_sharp_trade_must_go_with_the_hour_trend() {
        assert!(trend_agrees(40.0, Side::Yes));
        assert!(!trend_agrees(-40.0, Side::Yes));
        assert!(trend_agrees(-40.0, Side::No));
        assert!(!trend_agrees(0.0, Side::No));
        assert_eq!(trend_label(Some(-123.4)), "BTC -123$ over 60 min");
        assert_eq!(trend_label(None), "BTC ? over 60 min");
    }

    #[test]
    fn the_sharp_trade_is_skipped_after_a_big_hour_move() {
        assert!(!trend_stretched(150.0, 52_000.0));
        assert!(!trend_stretched(-207.0, 52_000.0));
        assert!(trend_stretched(209.0, 52_000.0));
        assert!(trend_stretched(-400.0, 52_000.0));
        assert!(!trend_stretched(400.0, 0.0));
    }

    #[test]
    fn a_live_stake_is_a_share_of_the_balance_capped_by_the_mode() {
        assert!((live_stake(5.0, true, 0.15, 30.0) - 4.5).abs() < 1e-9);
        assert!((live_stake(5.0, true, 0.15, 100.0) - 5.0).abs() < 1e-9);
        assert!((live_stake(5.0, false, 0.15, 30.0) - 5.0).abs() < 1e-9);
        assert!((live_stake(5.0, true, 0.0, 30.0) - 5.0).abs() < 1e-9);
    }

    #[test]
    fn the_sharp_rule_buys_only_from_66c() {
        assert!(sharp_entry(0.25, 0.48, 0.49).is_none());
        assert!(sharp_entry(0.25, 0.49, 0.50).is_none());
        assert!(sharp_entry(0.25, 0.64, 0.65).is_none());
        assert!(sharp_entry(0.25, 0.65, 0.66).is_some());
        assert!(sharp_entry(-0.25, 0.60, 0.61).is_none(), "NO at 40c is in the dropped band");
        assert!(sharp_entry(-0.25, 0.30, 0.31).is_some());
    }

    #[test]
    fn the_reversal_rule_buys_a_cheap_side_that_just_rose() {
        assert!(reversal_entry(0.14, 0.15, 0.06, 0.07).is_some(), "YES 7c to 15c");
        assert!(reversal_entry(0.85, 0.86, 0.93, 0.94).map_or(false, |e| e.side == Side::No), "NO 15c up from 7c");
        assert!(reversal_entry(0.14, 0.15, 0.10, 0.11).is_none(), "only 4c up");
        assert!(reversal_entry(0.29, 0.30, 0.20, 0.21).is_none(), "30c is above the band");
        assert!(reversal_entry(0.19, 0.20, 0.10, 0.11).is_none(), "20c is above the band");
        assert!(reversal_entry(0.05, 0.06, 0.01, 0.02).is_none(), "6c is below the band");
        assert!(reversal_entry(0.11, 0.15, 0.06, 0.07).is_none(), "4c spread");
    }

    #[test]
    fn the_total_loss_stop_turns_the_bot_to_paper_at_thirty_dollars() {
        let mut t: Trade = serde_json::from_value(json!({
            "mode": "LIVE-NORMAL", "source": "bot", "ticker": "KXBTC15M-1", "side": "yes", "price": 0.7, "count": 6,
            "cost": 4.2, "fee": 0.09, "model_prob": 0.7, "spot": 1.0, "strike": 1.0, "placed_ts": 1, "close_ts": 2, "pnl": -4.29
        })).unwrap();
        let mut book = TradeBook::load("/nonexistent/trades.jsonl", usize::MAX, 0);
        for _ in 0..6 {
            book.trades.push(t.clone());
        }
        assert!((book.live_pnl_total() + 25.74).abs() < 1e-9);
        assert!(book.live_pnl_total() > -TOTAL_LOSS_LIMIT_DEFAULT);
        book.trades.push(t.clone());
        assert!(book.live_pnl_total() <= -TOTAL_LOSS_LIMIT_DEFAULT);
        // Paper trades never count toward it.
        t.mode = "PAPER-NORMAL".into();
        let paper = TradeBook::load("/nonexistent/trades.jsonl", usize::MAX, 0);
        let mut paper = paper;
        for _ in 0..10 {
            paper.trades.push(t.clone());
        }
        assert_eq!(paper.live_pnl_total(), 0.0);
        assert!(total_stop_message(-30.12, 30.0).starts_with("Live trading stopped: the live run lost $30.12, past the $30 limit"));
    }

    #[test]
    fn live_orders_are_sent_a_little_above_the_ask_and_sized_to_that_limit() {
        assert!((ioc_limit(0.75) - 0.77).abs() < 1e-9);
        assert!((comeback_limit(0.19, 42.96) - 0.25).abs() < 1e-9, "a big edge pays up to 6c over");
        assert!((comeback_limit(0.27, 10.79) - 0.30).abs() < 1e-9, "a quarter of the edge");
        assert!((comeback_limit(0.27, 4.0) - 0.29).abs() < 1e-9, "never under the usual cushion");
        assert!((ioc_limit(0.98) - 0.99).abs() < 1e-9);
        assert_eq!((5.0 / ioc_limit(0.75)).floor() as u32, 6);
    }

    #[test]
    fn sharp_slot_buys_the_side_that_rose() {
        let up = sharp_entry(0.30, 0.69, 0.70).unwrap();
        assert!(matches!(up.side, Side::Yes));
        assert!((up.price - 0.70).abs() < 1e-9);
        let down = sharp_entry(-0.30, 0.29, 0.30).unwrap();
        assert!(matches!(down.side, Side::No));
        assert!((down.price - 0.71).abs() < 1e-9);
        assert!((down.p_yes - (1.0 - 0.71 - SHARP_EDGE)).abs() < 1e-9);
    }

    #[test]
    fn sharp_slot_needs_a_rise_of_25c_into_66_to_72c() {
        assert!(sharp_entry(0.24, 0.74, 0.75).is_none());
        assert!(sharp_entry(0.25, 0.71, 0.72).is_some());
        assert!(sharp_entry(0.25, 0.72, 0.73).is_none(), "73c and up are out since Dec 11");
        assert!(sharp_entry(-0.25, 0.28, 0.29).is_some());
        assert!(sharp_entry(0.25, 0.29, 0.30).is_none(), "the 30-49c band is out");
        assert!(sharp_entry(0.25, 0.48, 0.49).is_none());
        assert!(sharp_entry(0.25, 0.65, 0.66).is_some());
        assert!(sharp_entry(0.25, 0.64, 0.65).is_none());
        assert!(sharp_entry(0.25, 0.81, 0.82).is_none());
        assert!(sharp_entry(-0.30, 0.10, 0.11).is_none());
    }

    #[test]
    fn sharp_slot_only_trades_with_positive_expected_profit() {
        let e = sharp_entry(0.30, 0.69, 0.70).unwrap();
        assert!(e.cents > 0.0 && e.cents < SHARP_EDGE * 100.0);
    }

    #[test]
    fn the_sure_idea_buys_93_to_95c_leaders_far_past_the_strike() {
        let sig = Some(0.004);
        assert!(matches!(sure_entry(0.93, 0.94, 50_350.0, 50_000.0, 400.0, sig, None), Some((Side::Yes, p, _)) if (p - 0.94).abs() < 1e-9), "0.7% up is 2+ sigmas");
        assert!(matches!(sure_entry(0.05, 0.06, 49_650.0, 50_000.0, 400.0, sig, None), Some((Side::No, p, _)) if (p - 0.95).abs() < 1e-9));
        assert!(sure_entry(0.93, 0.94, 50_200.0, 50_000.0, 400.0, sig, None).is_none(), "0.4% is under 2 sigmas");
        assert!(sure_entry(0.95, 0.96, 50_350.0, 50_000.0, 400.0, sig, None).is_none(), "96c: the fee takes the edge");
        assert!(sure_entry(0.93, 0.94, 50_350.0, 50_000.0, 100.0, sig, None).is_none(), "under 2 minutes");
        assert!(sure_entry(0.93, 0.94, 50_350.0, 50_000.0, 400.0, None, None).is_none(), "no sigma, no trade");
        let hour = Some(0.004 / 900f64.sqrt());
        assert!(matches!(sure_entry(0.96, 0.97, 50_350.0, 50_000.0, 400.0, sig, hour), Some((Side::Yes, p, w)) if (p - 0.97).abs() < 1e-9 && (w - SURE_TOP_P_WIN).abs() < 1e-9), "97c at 2+ sigmas on both");
        assert!(sure_entry(0.96, 0.97, 50_350.0, 50_000.0, 400.0, sig, Some(0.008 / 900f64.sqrt())).is_none(), "a busier hour keeps 97c out");
        assert!(sure_entry(0.96, 0.97, 50_350.0, 50_000.0, 400.0, sig, None).is_none(), "no hour volatility, no top tier");
        assert!(sure_entry(0.97, 0.98, 50_350.0, 50_000.0, 400.0, sig, hour).is_none(), "98c is out");
        let top = models::Edge { side: Side::Yes, price: 0.97, cents: models::ev_cents(SURE_TOP_P_WIN, Side::Yes, 0.97), p_yes: SURE_TOP_P_WIN };
        assert!(top.cents > 0.0, "the top tier clears the fee at 97c");
        let e = models::Edge { side: Side::Yes, price: 0.95, cents: models::ev_cents(SURE_P_WIN, Side::Yes, 0.95), p_yes: SURE_P_WIN };
        assert!(e.cents > 0.0 && SURE_P_WIN >= IDEAS_LIVE_MIN_P, "passes the live bar and the fee at 95c");
    }

    #[test]
    fn the_comeback_stays_on_paper_far_from_the_strike() {
        assert!(engine_z(46_911.26, 46_788.7, 276.0, Some(0.0074)).unwrap() >= COMEBACK_MAX_ENGINE_Z, "the 17:40 UTC Dec 8 loss, NO at 13c");
        assert!(engine_z(46_322.45, 46_368.53, 185.0, Some(0.0074)).unwrap() < COMEBACK_MAX_ENGINE_Z, "the 16:11 UTC comeback8 win was near the strike");
    }

    #[test]
    fn the_dip_needs_btc_far_enough_past_the_strike() {
        assert!(!dip_far_enough(Side::No, 47_763.26, 47_834.75, 479.0, Some(0.0074)), "the 12:07 UTC Dec 8 loss: 0.28 sigmas");
        assert!(dip_far_enough(Side::No, 47_500.0, 47_834.75, 479.0, Some(0.0074)), "0.7% under the strike is far enough");
        assert!(!dip_far_enough(Side::Yes, 47_500.0, 47_834.75, 479.0, Some(0.0074)), "and wrong for YES");
        assert!(!dip_far_enough(Side::No, 47_500.0, 47_834.75, 479.0, None), "no sigma, no trade");
    }

    #[test]
    fn the_pullback_reads_its_chance_on_the_larger_sigma() {
        let idea = 0.0004 / 60f64.sqrt();
        let engine = 0.0077;
        let s = cautious_sigma(Some(idea), Some(engine)).unwrap();
        assert!((s - engine / 30.0).abs() < 1e-12, "the engine's sigma when it is larger");
        assert_eq!(cautious_sigma(Some(idea), None), Some(idea));
        assert!((cautious_sigma(None, Some(engine)).unwrap() - engine / 30.0).abs() < 1e-12);
        assert_eq!(cautious_sigma(None, None), None);
        let p_low = walk_p_yes(47_800.0, 47_876.59, 653.0, idea).unwrap();
        let p_safe = walk_p_yes(47_800.0, 47_876.59, 653.0, s).unwrap();
        assert!(1.0 - p_low > 0.75 && 1.0 - p_safe < 0.75, "the 06:45 UTC NO buys read over 75% on the short walk, under it on the larger sigma");
    }

    #[test]
    fn the_pullback_needs_the_average_behind_it_and_a_bigger_lead_early() {
        assert!(pullback_ok(Side::Yes, 50_110.0, 50_000.0, 500.0, Some(50_050.0)), "over the average, 0.22% up, 500 s left");
        assert!(!pullback_ok(Side::Yes, 50_110.0, 50_000.0, 500.0, Some(50_150.0)), "under its 30-minute average");
        assert!(!pullback_ok(Side::Yes, 50_110.0, 50_000.0, 700.0, Some(50_050.0)), "0.22% is not enough with over 10 minutes left");
        assert!(pullback_ok(Side::Yes, 50_130.0, 50_000.0, 700.0, Some(50_050.0)), "0.26% is");
        assert!(pullback_ok(Side::No, 49_870.0, 50_000.0, 700.0, Some(49_950.0)) && !pullback_ok(Side::No, 49_870.0, 50_000.0, 700.0, Some(49_800.0)), "NO mirrors it");
        assert!(!pullback_ok(Side::Yes, 50_130.0, 50_000.0, 500.0, None), "no average, no trade");
    }

    #[test]
    fn risk_is_safe_with_a_wider_pullback_at_the_same_stakes() {
        let (safe, risk) = (mode_params("NORMAL"), mode_params("RISK"));
        assert!((risk.max_order_dollars - safe.max_order_dollars).abs() < 1e-9);
        assert!(leader(0.87, 0.88, 50_130.0, 50_000.0, 150.0, LEADER_MAX_PRICE, LEADER_MIN_SECS_LEFT, RISK_LEADER_MIN_LEAD).is_some(), "RISK buys a leader 0.26% past the strike");
        assert!(leader(0.87, 0.88, 50_130.0, 50_000.0, 150.0, LEADER_MAX_PRICE, LEADER_MIN_SECS_LEFT, LEADER_MIN_LEAD).is_none(), "SAFE does not");
        assert!(idea_due_at(Some(985), 25.0, 0.70, Some(5.0), 1_000, None, PULLBACK_EXTRA_ENTRIES) && !idea_due_at(Some(985), 29.4, 0.70, Some(5.0), 1_000, None, PULLBACK_EXTRA_ENTRIES), "six entries under an 85% read");
        assert_eq!((risk.settle_min_pwin, risk.settle_trades, risk.early_engine, risk.sharp_slot), (safe.settle_min_pwin, safe.settle_trades, safe.early_engine, safe.sharp_slot));
    }

    #[test]
    fn the_active_window_skips_a_market_listed_open_past_its_close() {
        let m = |t: &str, close: &str| json!({ "ticker": t, "floor_strike": 45000.0, "close_time": close });
        let list = vec![m("OLD", "2026-12-17T08:00:00Z"), m("NEXT", "2026-12-17T08:15:00Z"), m("LATER", "2026-12-17T08:30:00Z")];
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-17T09:27:00Z").unwrap().timestamp();
        assert_eq!(pick_active_market(&list, now), None);
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-17T08:05:00Z").unwrap().timestamp();
        assert_eq!(pick_active_market(&list, now).map(|x| x.ticker), Some("NEXT".to_string()));
        assert_eq!(pick_active_market(&[], now), None);
        let mut waiting = list.clone();
        waiting[1]["floor_strike"] = json!(null);
        assert_eq!(pick_active_market(&waiting, now).map(|x| (x.ticker, x.strike)), Some(("NEXT".to_string(), None)), "listed without a strike it is found, but has none to trade on");
    }

    #[test]
    fn discovery_is_fast_only_right_after_a_close() {
        let close = 1_797_894_000;
        assert_eq!([0, 14, 15, 59, 60, 899].map(|s| discovery_wait(close + s).as_millis()), [500, 500, 1000, 1000, 3000, 3000]);
    }

    #[test]
    fn forecast_takes_one_more_bet_on_the_same_side_after_two_minutes() {
        assert!(forecast_buy_due(0, None, Side::Yes, 0, None));
        assert!(forecast_buy_due(1, Some(Side::Yes), Side::Yes, 120, Some(1.0)));
        assert!(!forecast_buy_due(1, Some(Side::Yes), Side::Yes, 119, Some(1.5)), "too soon");
        assert!(!forecast_buy_due(1, Some(Side::Yes), Side::No, 300, Some(1.5)), "other side");
        assert!(!forecast_buy_due(1, Some(Side::Yes), Side::Yes, 300, Some(0.95)) && !forecast_buy_due(1, Some(Side::Yes), Side::Yes, 300, None), "needs 1.0 sigma, RISK or not");
        assert!(!forecast_buy_due(2, Some(Side::Yes), Side::Yes, 300, Some(2.0)));
        let one = vec!["forecast-T-1".to_string()];
        assert!(real_slot_open(&one, "forecast") && !real_slot_open(&[one.clone(), vec!["forecast-T-2".to_string()]].concat(), "forecast") && !real_slot_open(&["chart-T-1".to_string()], "chart"));
    }

    #[test]
    fn no_loss_buys_only_a_far_ahead_leader_at_80_to_97c() {
        // sigma 0.00002 a root-second, 600 s left: one sigma is about $24.5 at 50,000.
        let go = |spot: f64, secs: f64, bid: f64, ask: f64| no_loss_entry(spot, 50_000.0, secs, 0.00002, 0.00002, bid, ask);
        let (side, price, z) = go(50_070.0, 600.0, 0.94, 0.95).unwrap();
        assert!(side == Side::Yes && (price - 0.95).abs() < 1e-9 && z > 2.8);
        let (side, price, _) = go(49_930.0, 600.0, 0.05, 0.06).unwrap();
        assert!(side == Side::No && (price - 0.95).abs() < 1e-9);
        assert!(go(50_050.0, 600.0, 0.94, 0.95).is_none(), "2.0 sigmas is not far enough");
        assert!(go(50_070.0, 600.0, 0.97, 0.98).is_none() && go(50_070.0, 600.0, 0.78, 0.79).is_none(), "price outside 80-97c");
        assert!(go(50_070.0, 299.0, 0.94, 0.95).is_none() && go(50_150.0, 841.0, 0.94, 0.95).is_none(), "outside 5 to 14 minutes left");
        assert!(REAL_RULES.contains(&"noloss") && real_slot_open(&[], "noloss") && !real_slot_open(&["noloss-T-1".to_string()], "noloss"));
    }

    #[test]
    fn real_bets_stay_at_the_flat_share_after_a_real_loss() {
        let mk = |ts: i64, pnl: f64| -> paper::Trade {
            serde_json::from_value(json!({
                "mode": "LIVE-NORMAL", "source": "bot", "ticker": "T", "title": "BTC 15 min (fitted)", "side": "yes", "price": 0.8, "count": 10,
                "cost": 8.0, "fee": 0.1, "model_prob": 0.8, "spot": 1.0, "strike": 1.0, "placed_ts": ts, "close_ts": ts + 900,
                "client_order_id": "fitted-T-1", "pnl": pnl,
            }))
            .unwrap()
        };
        let ts = 1_798_140_000;
        for trades in [vec![], vec![mk(ts, 5.0)], vec![mk(ts, -9.0)], vec![mk(ts, -9.0), mk(ts + 900, -9.0)]] {
            let d = real_stake(&trades, "forecast", 100.0, 0.9, 0.79);
            assert!((d - live_flat_stake(100.0)).abs() < 1e-9 && (d - 30.0).abs() < 1e-9, "{}", d);
        }
    }

    #[test]
    fn forecast_waits_only_after_a_sharp_move() {
        let mut c = None;
        assert!(forecast_hold_ok(&mut c, Some(Side::No), false, 100, 0), "no sharp move: instant");
        assert!(c.is_none());
        let ok: Vec<bool> = (100..=130).map(|t| forecast_hold_ok(&mut c, Some(Side::No), t == 100, t, 0)).collect();
        assert!(ok[..30].iter().all(|b| !b) && ok[30], "a sharp move waits 30 s even if the move fades");
        let mut c = None;
        assert!(!forecast_hold_ok(&mut c, Some(Side::No), true, 100, 0));
        assert!(!forecast_hold_ok(&mut c, Some(Side::Yes), true, 101, 0), "a side change restarts the wait");
        assert!(!forecast_hold_ok(&mut c, Some(Side::Yes), true, 170, 0), "a gap over 5 s restarts the wait");
        assert!(forecast_hold_ok(&mut c, Some(Side::Yes), true, 171, 1), "the second buy is not delayed");
        assert!(!forecast_hold_ok(&mut c, None, false, 200, 0) && c.is_none());
    }

    #[test]
    fn every_real_order_is_30_percent_of_the_exchange_2_balance() {
        assert!((live_flat_stake(250.0) - 75.0).abs() < 1e-9);
        assert!((live_flat_stake(1000.0) - 300.0).abs() < 1e-9);
        assert!((live_flat_stake(10.0) - 3.0).abs() < 1e-9);
        assert!(live_flat_stake(-1.0).abs() < 1e-9);
    }

    #[test]
    fn each_real_rule_has_its_own_slot_in_a_window() {
        let f = vec!["fitted-KXBTC15M-26DEC150300-00-1".to_string()];
        let l = vec!["learn-KXBTC15M-26DEC150300-00-1".to_string()];
        let c = vec!["chart-KXBTC15M-26DEC150300-00-1".to_string()];
        assert!(real_slot_open(&[], "learn") && real_slot_open(&[], "fitted") && real_slot_open(&[], "chart"));
        assert!(real_slot_open(&f, "fitted") && real_slot_open(&f, "learn") && real_slot_open(&f, "chart"));
        assert!(real_slot_open(&l, "fitted") && !real_slot_open(&l, "learn") && real_slot_open(&l, "chart"));
        assert!(!real_slot_open(&c, "chart"));
        let ff = vec![f[0].clone(), f[0].clone()];
        assert!(!real_slot_open(&ff, "fitted") && real_slot_open(&ff, "learn"));
    }

    #[test]
    fn fitted_and_chart_real_legs_take_every_paper_signal() {
        assert!(!FITTED_REAL_MID_SKIP && !fitted_mid_skip(0.55) && !fitted_mid_skip(0.64) && !fitted_mid_skip(0.54) && !fitted_mid_skip(0.65));
        assert_eq!(CHART_REAL_MAX_PRICE, CHART_MAX_PRICE);
    }

    #[test]
    fn the_one_sigma_gate_only_binds_the_market_side_rules() {
        let z = side_sigmas_ahead(45_100.0, 45_000.0, 300.0, 5e-5, 5e-5, Side::Yes).unwrap();
        assert!(z > 0.0 && (side_sigmas_ahead(45_100.0, 45_000.0, 300.0, 5e-5, 5e-5, Side::No).unwrap() + z).abs() < 1e-9);
        assert!(one_sigma_gate_blocks("learn", 0.59, false) && !one_sigma_gate_blocks("learn", 0.6, false) && one_sigma_gate_blocks("chart", -0.5, false) && !one_sigma_gate_blocks("chart", 0.1, false));
        assert!(one_sigma_gate_blocks("learn wait", 0.9, false) && one_sigma_gate_blocks("final", 0.9, false));
        assert!(chart_paper_price_ok(0.55) && chart_paper_price_ok(0.59) && !chart_paper_price_ok(0.60) && !chart_paper_price_ok(0.79) && chart_paper_price_ok(0.80) && chart_paper_price_ok(0.89));
        assert!(chart_paper_calm(Some(1.0), Some(2.0)) && !chart_paper_calm(Some(2.0), Some(2.0)) && !chart_paper_calm(None, Some(2.0)) && !chart_paper_calm(Some(1.0), None));
        assert!(one_sigma_gate_blocks("fitted", 0.98, false) && !one_sigma_gate_blocks("fitted", 0.99, false) && !one_sigma_gate_blocks("analog", 1.0, false));
        assert!(one_sigma_gate_blocks("analog", 0.5, false) && !one_sigma_gate_blocks("analog", 1.2, false) && !one_sigma_gate_blocks("doubledown", 0.0, false) && one_sigma_gate_blocks("diprule", 0.2, false) && !one_sigma_gate_blocks("diprule", 0.5, false));
        // RISK lowers Forecast's line to 0.9 and nothing else.
        assert!(one_sigma_gate_blocks("forecast", 0.95, false) && !one_sigma_gate_blocks("forecast", 0.95, true) && one_sigma_gate_blocks("forecast", 0.89, true));
        assert!(one_sigma_gate_blocks("final", 0.95, true) && one_sigma_gate_blocks("analog", 0.95, true) && one_sigma_gate_blocks("fitted", 0.95, true) && !one_sigma_gate_blocks("fitted", 0.99, true));
        assert!(dip_rule_trigger(0.80, 0.68, 0.73) && !dip_rule_trigger(0.80, 0.75, 0.80) && !dip_rule_trigger(0.80, 0.68, 0.70) && !dip_rule_trigger(0.80, 0.68, 0.81) && !dip_rule_trigger(0.99, 0.80, 0.96));
    }

    #[test]
    fn the_close_forecast_vetoes_obvious_wrong_way_paper_bets() {
        assert!(forecast_veto("learn", Some(0.20)) && forecast_veto("reversal", Some(0.34)));
        assert!(!forecast_veto("learn", Some(0.35)) && !forecast_veto("learn", Some(0.80)));
        assert!(!forecast_veto("learn", None), "no volatility, no veto");
        assert!(!forecast_veto("forecast", Some(0.05)) && !forecast_veto("final", Some(0.05)));
    }

    #[test]
    fn the_site_may_cash_out_but_not_buy() {
        assert!(site_action_allowed(Some("cashout")));
        assert!(!site_action_allowed(Some("buy")));
        assert!(!site_action_allowed(None));
    }

    #[test]
    fn microstructure_blocks_only_flow_against_the_side() {
        let f = json!({"cb_ofi10": -4.0, "hl_net60": -4.0, "hl_vol60": 10.0, "hl_px": 49_980.0, "cbm_px": 50_000.0, "hl_lead_base": 0.0});
        assert!(microstructure_hostile(&f, Side::Yes).is_some());
        assert!(microstructure_hostile(&f, Side::No).is_none());
        assert!(microstructure_hostile(&json!({"cb_ofi10": -2.9}), Side::Yes).is_none());
        assert!(microstructure_hostile(&json!({"cb_ofi10": 3.1}), Side::No).is_some());
        assert!(microstructure_hostile(&json!({"hl_net60": -3.6, "hl_vol60": 10.0}), Side::Yes).is_some());
        assert!(microstructure_hostile(&json!({"hl_net60": -3.0, "hl_vol60": 4.9}), Side::Yes).is_none(), "thin Hyperliquid volume");
        assert!(microstructure_hostile(&json!({"hl_net60": -3.4, "hl_vol60": 10.0}), Side::Yes).is_none());
        assert!(microstructure_hostile(&json!({"hl_px": 49_979.0, "cbm_px": 50_000.0, "hl_lead_base": 0.0}), Side::Yes).is_some(), "past -4 bps");
        assert!(microstructure_hostile(&json!({"hl_px": 49_981.0, "cbm_px": 50_000.0, "hl_lead_base": 0.0}), Side::Yes).is_none());
        // A standing +10 bps premium is no signal either way; a jump from it is.
        let usual = json!({"hl_px": 50_050.0, "cbm_px": 50_000.0, "hl_lead_base": 10.0});
        assert!(microstructure_hostile(&usual, Side::No).is_none() && microstructure_hostile(&usual, Side::Yes).is_none());
        assert!(microstructure_hostile(&json!({"hl_px": 50_075.0, "cbm_px": 50_000.0, "hl_lead_base": 10.0}), Side::No).is_some());
        assert!(microstructure_hostile(&json!({"hl_px": 50_025.0, "cbm_px": 50_000.0, "hl_lead_base": 10.0}), Side::Yes).is_some());
        assert!(microstructure_hostile(&json!({"hl_px": 50_050.0, "cbm_px": 50_000.0}), Side::No).is_none(), "no baseline yet");
        assert!(microstructure_hostile(&json!({}), Side::Yes).is_none());
    }

    #[test]
    fn squeeze_needs_a_quiet_market_at_the_strike_and_every_flow_one_way() {
        let up = json!({"hl_px": 50_025.0, "cbm_px": 50_000.0, "cb_ofi10": 4.0, "cb_imb10": 0.3});
        let down = json!({"hl_px": 49_975.0, "cbm_px": 50_000.0, "cb_ofi10": -4.0, "cb_imb10": -0.3});
        let go = |bid, ask, secs, z, ratio, f: &serde_json::Value| squeeze_breakout_signal(bid, ask, secs, z, ratio, f);
        let y = go(0.47, 0.48, 300.0, Some(0.2), Some(0.6), &up).unwrap();
        assert!(y.side == Side::Yes && (y.p_yes - 0.56).abs() < 1e-9 && y.cents > 0.0);
        let n = go(0.52, 0.53, 300.0, Some(0.2), Some(0.6), &down).unwrap();
        assert!(n.side == Side::No && (n.price - 0.48).abs() < 1e-9);
        assert!(go(0.47, 0.48, 150.0, Some(0.35), Some(0.75), &up).is_some() && go(0.47, 0.48, 600.0, Some(0.2), Some(0.6), &up).is_some());
        assert!(go(0.47, 0.48, 149.0, Some(0.2), Some(0.6), &up).is_none() && go(0.47, 0.48, 601.0, Some(0.2), Some(0.6), &up).is_none());
        assert!(go(0.47, 0.48, 300.0, Some(0.36), Some(0.6), &up).is_none() && go(0.47, 0.48, 300.0, None, Some(0.6), &up).is_none());
        assert!(go(0.47, 0.48, 300.0, Some(0.2), Some(0.76), &up).is_none() && go(0.47, 0.48, 300.0, Some(0.2), None, &up).is_none());
        assert!(go(0.33, 0.34, 300.0, Some(0.2), Some(0.6), &up).is_none() && go(0.58, 0.59, 300.0, Some(0.2), Some(0.6), &up).is_none());
        for (k, v) in [("hl_px", 50_019.0), ("cb_ofi10", 3.4), ("cb_imb10", 0.24)] {
            let mut weak = up.clone();
            weak[k] = json!(v);
            assert!(go(0.47, 0.48, 300.0, Some(0.2), Some(0.6), &weak).is_none(), "{}", k);
        }
        assert!(go(0.47, 0.48, 300.0, Some(0.2), Some(0.6), &json!({})).is_none());
    }

    #[test]
    fn only_the_learning_model_trades_real_money() {
        assert_eq!(REAL_RULES, &["fitted", "forecast", "noloss"]);
        assert!(REMOVED_RULES.iter().all(|r| !REAL_RULES.contains(r) && !RISK_ONLY_RULES.contains(r)));
        assert_eq!(min_cushion_z("chart"), 0.0);
    }

    #[test]
    fn pullback_needs_one_engine_sigma_and_the_last_ten_minutes() {
        assert!(pullback_far_enough(300.0, Some(1.0)));
        assert!(!pullback_far_enough(300.0, Some(0.99)), "under 1 sigma lost in every period");
        assert!(!pullback_far_enough(300.0, None), "no sigma, no trade");
        assert!(!pullback_far_enough(PULLBACK_MAX_SECS_LEFT + 1.0, Some(2.0)));
    }

    #[test]
    fn pullback_pays_84c_at_most_off_the_research_record() {
        assert!(pullback_cheap_enough(0.84));
        assert!(pullback_cheap_enough(0.60));
        assert!(!pullback_cheap_enough(0.85), "85c and up won 77% and lost 14% of the stake");
        assert!(PULLBACK_MAX_PRICE < LEADER_MAX_PRICE, "the research record still sees the dearer buys");
    }

    #[test]
    fn the_paper_hermes_buys_only_cheap_and_early_enough() {
        assert!(hermes_sim_ok(0.15, 200.0, Some(0.3)) && hermes_sim_ok(0.19, 600.0, Some(0.59)));
        assert!(!hermes_sim_ok(0.20, 300.0, Some(0.4)) && !hermes_sim_ok(0.14, 300.0, Some(0.4)), "15c to 19c only");
        assert!(!hermes_sim_ok(0.17, 300.0, Some(0.29)) && !hermes_sim_ok(0.17, 300.0, Some(0.6)) && !hermes_sim_ok(0.17, 300.0, None), "0.3 to 0.6 sigmas");
        assert!(!hermes_sim_ok(0.17, 199.0, Some(0.4)), "under 200 s left lost in both halves");
    }

    #[test]
    fn every_sharp_rule_expects_a_profit_at_both_ends_of_its_prices() {
        for (rise, lo, hi) in SHARP_RULES {
            for price in [*lo, *hi] {
                assert!(sharp_entry(*rise, price - 0.01, price).is_some(), "{price}");
            }
        }
    }

    #[test]
    fn sharp_move_measures_the_last_60_seconds() {
        let now = 1_000;
        let samples: VecDeque<(i64, f64)> = [(now - 60, 0.60), (now - 30, 0.65), (now, 0.72)].into_iter().collect();
        assert!((sharp_move(&samples, now).unwrap() - 0.12).abs() < 1e-9);
    }

    #[test]
    fn sharp_move_needs_nearly_60_seconds_of_prices() {
        let now = 1_000;
        let samples: VecDeque<(i64, f64)> = [(now - 40, 0.60), (now, 0.72)].into_iter().collect();
        assert!(sharp_move(&samples, now).is_none());
    }

    #[test]
    fn normal_last_90_floor_defaults_to_the_75_percent_target() {
        std::env::remove_var("SETTLE_MIN_PWIN");
        assert_eq!(mode_params("NORMAL").settle_min_pwin, 0.75);
    }

    #[test]
    fn never_buys_a_side_with_a_falling_price() {
        let now = 1_000;
        let down: VecDeque<(i64, f64)> = vec![(now - 25, 0.60), (now - 10, 0.56), (now, 0.54)].into();
        assert!(side_is_falling(&down, Side::Yes, now));
        assert!(!side_is_falling(&down, Side::No, now));
        let up: VecDeque<(i64, f64)> = vec![(now - 25, 0.54), (now, 0.60)].into();
        assert!(!side_is_falling(&up, Side::Yes, now));
        assert!(side_is_falling(&up, Side::No, now));
        let flat: VecDeque<(i64, f64)> = vec![(now - 25, 0.60), (now, 0.60)].into();
        assert!(!side_is_falling(&flat, Side::Yes, now));
    }

    #[test]
    fn too_little_price_history_counts_as_falling() {
        let now = 1_000;
        let short: VecDeque<(i64, f64)> = vec![(now - 5, 0.54), (now, 0.60)].into();
        assert!(side_is_falling(&short, Side::Yes, now));
        assert!(side_is_falling(&VecDeque::new(), Side::Yes, now));
    }

    #[test]
    fn the_order_book_gives_the_quote_and_falls_back_on_a_gap() {
        let mut b = Book::default();
        assert!(!b.apply(&json!({"type": "ticker", "msg": {}})));
        assert!(b.apply(&json!({"type": "orderbook_snapshot", "seq": 1, "msg": {
            "yes_dollars_fp": [["0.5400", "120.00"], ["0.5460", "0.50"], ["0.5300", "40.00"]],
            "no_dollars_fp": [["0.4400", "75.00"], ["0.4350", "10.00"]]}})));
        assert_eq!(b.quote(), Some((0.54, 0.56)), "dust at 54.6c is ignored; the best NO bid of 44c leaves YES at 56c");
        assert!(b.apply(&json!({"type": "orderbook_delta", "seq": 2, "msg": {"price_dollars": "0.4400", "delta_fp": "-75.00", "side": "no"}})));
        assert_eq!(b.quote(), Some((0.54, 0.57)), "the 44c NO bid is gone: 43.5c leaves 56.5c, rounded up to 57c");
        assert!(b.apply(&json!({"type": "orderbook_delta", "seq": 3, "msg": {"price_dollars": "0.5500", "delta_fp": "30.00", "side": "yes"}})));
        assert_eq!(b.quote(), Some((0.55, 0.57)));
        assert_eq!(b.depth(5), Some((190.5, 10.0)), "YES 50.5c to 55c: 30 + 0.5 + 120 + 40; NO 38.5c to 43.5c: 10");
        assert!(b.apply(&json!({"type": "orderbook_delta", "seq": 5, "msg": {"price_dollars": "0.5500", "delta_fp": "1.00", "side": "yes"}})));
        assert_eq!(b.quote(), None, "a skipped message: the book cannot be trusted, the ticker quote takes over");
    }

    #[test]
    fn normal_runs_the_sharp_slot() {
        assert!(mode_params("NORMAL").sharp_slot);
    }

    #[test]
    fn normal_keeps_the_early_engine_off() {
        assert!(!mode_params("NORMAL").early_engine);
    }

    #[test]
    fn the_leader_is_the_55_to_80c_side_btc_already_sits_past_the_strike_for() {
        assert!(matches!(leader(0.62, 0.63, 50_160.0, 50_000.0, 600.0, LEADER_MAX_PRICE, LEADER_MIN_SECS_LEFT, LEADER_MIN_LEAD), Some((Side::Yes, p)) if (p - 0.63).abs() < 1e-9));
        assert!(matches!(leader(0.30, 0.31, 49_840.0, 50_000.0, 600.0, LEADER_MAX_PRICE, LEADER_MIN_SECS_LEFT, LEADER_MIN_LEAD), Some((Side::No, p)) if (p - 0.70).abs() < 1e-9));
        assert!(leader(0.62, 0.63, 50_040.0, 50_000.0, 600.0, LEADER_MAX_PRICE, LEADER_MIN_SECS_LEFT, LEADER_MIN_LEAD).is_none(), "0.08% is not a lead");
        assert!(leader(0.62, 0.63, 50_160.0, 50_000.0, 100.0, LEADER_MAX_PRICE, LEADER_MIN_SECS_LEFT, LEADER_MIN_LEAD).is_none(), "under 2 minutes");
        assert!(leader(0.62, 0.63, 50_160.0, 50_000.0, 890.0, LEADER_MAX_PRICE, LEADER_MIN_SECS_LEFT, LEADER_MIN_LEAD).is_none(), "the first 30 seconds");
        assert!(leader(0.91, 0.92, 50_160.0, 50_000.0, 600.0, LEADER_MAX_PRICE, LEADER_MIN_SECS_LEFT, LEADER_MIN_LEAD).is_none(), "over 90c");
    }

    #[test]
    fn the_pullback_reads_the_range_from_the_leaders_side() {
        assert!((range_position(Side::Yes, 100.0, 90.0, 100.0).unwrap() - 1.0).abs() < 1e-9);
        assert!((range_position(Side::No, 92.0, 90.0, 100.0).unwrap() - 0.8).abs() < 1e-9);
        assert!((range_position(Side::Yes, 105.0, 90.0, 100.0).unwrap() - 1.0).abs() < 1e-9, "a fresh high is the top");
        assert!(range_position(Side::Yes, 100.0, 100.0, 100.0).is_none());
    }

    #[test]
    fn the_late_idea_needs_a_far_strike_and_an_ask_that_still_pays() {
        // 0.3% past the strike with 120 s left at 0.01% a root second is 2.7 sigmas.
        assert_eq!(late_entry(0.90, 0.92, 50_150.0, 50_000.0, 120.0, 0.0001), Some((Side::Yes, 0.92)));
        assert_eq!(late_entry(0.06, 0.08, 49_850.0, 50_000.0, 120.0, 0.0001), Some((Side::No, 0.94)));
        assert_eq!(late_entry(0.94, 0.96, 50_150.0, 50_000.0, 120.0, 0.0001), None, "above 94c a loss costs too much");
        assert_eq!(late_entry(0.90, 0.92, 50_100.0, 50_000.0, 120.0, 0.0001), None, "1.8 sigmas is not far enough");
        assert_eq!(late_entry(0.90, 0.92, 50_150.0, 50_000.0, 300.0, 0.0001), None, "too early");
    }

    #[test]
    fn a_paper_idea_repeats_only_on_fresh_edge_and_within_its_window_limit() {
        assert!(idea_due_at(None, 0.0, 0.70, None, 1_000, None, 0.0), "the first buy is the rule alone");
        assert!(!idea_due_at(Some(990), 4.9, 0.70, Some(5.0), 1_000, None, 0.0), "too soon");
        assert!(idea_due_at(Some(985), 4.9, 0.70, Some(5.0), 1_000, None, 0.0));
        assert!(!idea_due_at(Some(985), 4.9, 0.70, Some(0.5), 1_000, None, 0.0), "the walk no longer pays at this ask");
        assert!(!idea_due_at(Some(985), 4.9, 0.70, None, 1_000, None, 0.0), "no volatility, no repeat");
        assert!(!idea_due_at(Some(985), 10.5, 0.70, Some(5.0), 1_000, None, 0.0), "a third $4.90 would pass $15");
        assert!(!idea_due_at(None, 14.0, 0.97, None, 1_000, None, 0.0));
        assert!(idea_due_at(Some(985), 14.0, 0.97, Some(1.0), 1_000, Some(0.99), 0.0), "a likely win may pass $15");
        assert!(!idea_due_at(Some(985), 29.5, 0.97, Some(1.0), 1_000, Some(0.99), 0.0), "but not $30: entries 7 and later lost on every replay sample");
        assert_eq!(confidence_mult(0.74), 1.0);
        assert_eq!(confidence_mult(0.80), 2.0, "Dec 8, 10:10 UTC, the owner: recreate the 07:00 hour");
        assert_eq!(confidence_mult(0.85), 3.0);
        assert!(live_window_room(20.0, 10.0, 0.80, 10.0, 1_000.0, 0.0) && !live_window_room(30.0, 10.0, 0.80, 10.0, 1_000.0, 0.0), "three x2 entries, $30 a window under an 85% read");
        assert!(live_window_room(75.0, 15.0, 0.92, 15.0, 1_000.0, 0.0) && !live_window_room(90.0, 15.0, 0.92, 15.0, 1_000.0, 0.0), "six x3 entries, $90");
        assert!(live_window_room(15.0, 15.0, 0.92, 15.0, 65.0, 0.0) && !live_window_room(30.0, 15.0, 0.92, 15.0, 65.0, 0.0), "never more than half the balance: $32.50 on $65");
        assert!(live_window_room(50.0, 10.0, 0.80, 10.0, 1_000.0, PULLBACK_EXTRA_ENTRIES) && !live_window_room(60.0, 10.0, 0.80, 10.0, 1_000.0, PULLBACK_EXTRA_ENTRIES), "six $10 entries, $60 a window");
        assert!(live_window_room(52.0, 26.0, 0.80, 26.0, 400.0, 0.0) && !live_window_room(78.0, 26.0, 0.80, 26.0, 400.0, 0.0), "a hot stake of $26 keeps its three entries");
    }

    #[test]
    fn the_pullback_stake_follows_its_last_thirty_real_trades() {
        let run = |wins: usize, n: usize| -> Vec<bool> { (0..n).map(|i| i < wins).collect() };
        assert_eq!(form_of(&run(29, 29)), Form::Base, "fewer than 30 trades is no record");
        assert_eq!(form_of(&run(27, 30)), Form::Hot, "90% won");
        assert_eq!(form_of(&run(26, 30)), Form::Base, "86.7% is under 87%");
        assert_eq!(form_of(&run(24, 30)), Form::Base, "80% is still the base");
        assert_eq!(form_of(&run(23, 30)), Form::Cold, "76.7% does not pay for an 80c entry");
        let mut old_losses = vec![false; 10];
        old_losses.extend(run(30, 30));
        assert_eq!(form_of(&old_losses), Form::Hot, "only the last 30 count");
    }

    #[test]
    fn the_fitted_rule_reads_the_market_the_walk_and_the_range() {
        assert!((fitted_p_yes(0.49, 0.51, 0.0, Some(0.5), 450.0) - 0.5).abs() < 1e-9, "an even market, BTC at the strike, mid range");
        let up = fitted_p_yes(0.69, 0.71, 1.5, Some(0.5), 600.0);
        assert!((up + fitted_p_yes(0.29, 0.31, -1.5, Some(0.5), 600.0) - 1.0).abs() < 1e-9, "the two sides mirror each other");
        assert!(up > 0.70, "a walk ahead of a 70c market lifts it: {}", up);
        assert_eq!(fitted_entry(0.69, 0.71, 0.80, 600.0).map(|(s, p, _)| (s, p)), Some((Side::Yes, 0.71)), "80% against 71c: 8c less 1c and 1.4c of fee");
        assert!(fitted_entry(0.69, 0.71, 0.78, 600.0).is_none(), "5.6c is under 6c");
        assert_eq!(fitted_entry(0.69, 0.71, 0.20, 600.0).map(|(s, _, _)| s), Some(Side::No), "NO at 31c on an 80% read");
        assert!(fitted_entry(0.69, 0.71, 0.80, 30.0).is_none() && fitted_entry(0.69, 0.71, 0.80, 880.0).is_none(), "60 s to 870 s left only");
        assert!(fitted_entry(0.97, 0.99, 0.999, 600.0).is_none(), "no quote past 97c");
    }

    #[test]
    fn a_strike_cross_counts_once_btc_is_clearly_on_the_other_side() {
        let k = 50_000.0;
        let mut s = (None, 0);
        for spot in [50_001.0, 49_999.0, 50_020.0, 50_005.0, 49_995.0, 49_985.0, 50_000.0, 49_980.0, 50_011.0] {
            s = track_cross(s, spot, k);
        }
        assert_eq!(s, (Some(true), 2));
        assert_eq!(track_cross((None, 0), 49_980.0, k), (Some(false), 0), "the first clear side is not a cross");
    }

    #[test]
    fn the_walk_rates_a_spot_on_the_strike_at_even_money() {
        assert!((walk_p_yes(50_000.0, 50_000.0, 300.0, 0.0001).unwrap() - 0.5).abs() < 1e-9);
        assert!(walk_p_yes(50_100.0, 50_000.0, 300.0, 0.00005).unwrap() > 0.9);
        assert!(walk_p_yes(50_000.0, 50_000.0, 300.0, 0.0).is_none());
    }
}
