# KALSHIRUST strategy notes

## What the evidence says (Nov 2026 literature review)

- **Settlement.** KXBTC15M resolves YES when the 60-second average of CF Benchmarks' BRTI
  before close is at least the 60-second average before open. Ties resolve YES. Coinbase
  spot is a proxy for BRTI, not the index itself.
- **Fees.** Taker fee per contract = 0.07 × P × (1 − P), max 1.75¢ at 50¢. No maker fee on
  this series. The fee is the dominant cost; in three independent backtests it flipped most
  small-edge strategies from positive to negative.
- **Calibration.** Two ~6,000-window studies (one vendor, one independent with bootstrap
  tests) found buying the favorite at the ask earns about +0.7¢ gross and is negative after
  fees at every entry time. The market is slightly over-confident 2–3 minutes before close
  (calibration slope ≈ 0.91), which is the only documented pocket of mispricing, and it is
  small.
- **Model.** Driftless GBM, P(up) = Φ(ln(S/K)/σ√τ), with realized vol from the spot feed,
  clamped to [0.10, 0.90]. Clamping improved the Brier score in 9 of 9 walk-forward folds in
  one study.
- **No verifiable profitable bot exists in public.** Every profit claim reviewed was either
  in-sample, unaudited, or retracted.

## What this bot does about it

1. **Measures the edge instead of assuming it.** Every entry is gated on fee-adjusted
   expected value: `EV = p_win·(1 − price) − (1 − p_win)·price − 0.07·price·(1 − price)`.
   NORMAL mode needs ≥ 2¢ per contract; RISK mode needs ≥ 1¢.
2. **Prices both sides.** YES at the ask or NO at (1 − YES bid), whichever has the edge.
3. **Enters late.** NORMAL: a check every minute from 5 minutes out, one trade a window. RISK: the last 90 s, plus the early engine from 7 minutes out.
4. **Caps size.** NORMAL $5 per trade, up to 2 per window, and live trading stops for the UTC day after a $30 loss. RISK up to $100, 2 per window.
5. **Paper first.** `LIVE_TRADING=false` logs every signal to `trades.jsonl` and
   Supabase, settles against Kalshi's result, and reports P&L after fees. The run stops
   after 96 settled 15-minute trades (`PAPER_TRADE_LIMIT`) so the edge can be read before any money moves.
6. **Sniper (paper only).** Every 60 s it prices every open Kalshi Bitcoin price market except the
   15-minute one, found from Kalshi's series list. Markets that pay on touching a level use twice
   the chance of ending beyond it. It lists YES picks with a 75%+ win chance and 3¢ of edge at
   0.75x, 1x and 1.5x volatility, with a 45% a year volatility floor beyond a day, top 15 by
   expected profit. Picks closing within a day get a $5 paper trade, up to 5 open.

## Modes

The HUD's red RISK button writes `kalshirust_config.mode`; the bot polls it every 10 s.

| | NORMAL | RISK |
|---|---|---|
| Trades a window | up to 2 | 2 |
| Entry | checks at 5, 4, 3 and 1 minutes left, one trade a window, with the hour's BTC trend while that move is under 0.4% | last 90 s, plus the early engine from 7 min out |
| Last-90 trade | none, settlement math only logs | 60%+ win chance, 5c of edge |
| Second last-90 trade | none | 70%+, same side, 10 s later |
| Stake | live: 15% of the Kalshi balance, $5 max (`STAKE_FRACTION`, `MAX_ORDER_DOLLARS`); paper: $5 flat | 0.75 Kelly on the bankroll, $5 to $100 |
| Other floors | the rules below | $0.50 expected profit, 97c top price |

NORMAL makes one trade a window. It checks with 5, 4, 3 and 1 minutes left and buys the side whose mid
rose over the prior 60 s if the rise is 25c or more, the price is 30c to 49c or 66c to 82c, and the side
agrees with BTC's move over the prior hour (this window's strike against the strike of the window that
closed an hour earlier; YES needs BTC up, NO needs BTC down) and that move is under 0.4% of the strike
(`TREND_MAX_MOVE`, added Dec 3, see the Dec 3 read); after a trade the later checks are skipped.
Live, the stake is 15% of the Kalshi balance up to $5, read again at every window, so $30 funds $4.50
trades and a losing run shrinks the stake. (From Nov 4 19:00 to Nov 5 it also checked at 2 minutes, took
50-65c and had no trend condition; before that it checked at 2 and 1 minutes for rises of 10c into 70-82c or
18c into 50-70c. See the Nov 4 and Nov 5 reads.)

With `LIVE_TRADING=true` and under $5 in the account the bot waits for the deposit, checking every 60 s and
posting the wait to the HUD, rather than trading paper under a live flag. The strikes of the last two hours
of windows are fetched at startup so the trend is known from the first check.

A check skips a side whose mid fell 1c or more over the last 30 s. Settlement math still runs and logs in
NORMAL, but places no trades.

**Early favourite (live from Dec 4).** With 8 minutes or more left, NORMAL also buys whichever side asks
95c to 98c, in windows that open outside 12:00 to 18:00 UTC (`FAV_*` in `main.rs`, order tag `fav`). It shares
the one trade a window with the sharp-rise rule, so a window that takes the favourite takes no sharp rise.
The live order pays at most 1c over the ask and never more than 98c, with up to three tries a window.
Evidence: 359 trades at 99.4% wins on the 6,130-window candle study, and 95 trades at 98.9% on the bot's own
15-second quotes from Nov 5 to Dec 4 (+$0.15 a $5 trade at the ask, +$0.10 paying 1c more; Dec 3-4 alone
16 of 16). From 12:00 to 18:00 UTC the same trade won 91% and lost money, which is why those hours are out.
Break-even is about 96% wins and one loss costs about 25 wins, so the $10 daily stop is two losses. The band
and the hours were chosen on the data they are scored on. The user chose to go live on Dec 4 before the
200-trade paper record; judge it on 200 live trades.

**The tuner (live from Dec 5).** `research/tuner.py` runs every hour on the VPS (`kalshi-tuner.timer`). It
replays both live rules on the bot's own quotes from the last 30 days, reads the settled live trades of the
last 14 days from `trades.jsonl`, and writes `adaptive.json` beside it; the bot reads that file before every
window and logs `[ADAPT]` when it differs from the built-in rules. What it can change: each 6-hour UTC block
of the early favourite goes off after 2 or more losses and a loss paying 1c more over 25+ replay trades, and
comes back when that no longer holds; a whole rule goes off when 30+ replay trades lose paying 1c more, or
when its live trades (30 for the favourite, 20 for the sharp rise) are down over 14 days. What it cannot
change: stakes, price bands, the stops, or anything when its file is missing, broken or over 6 hours old,
in which case the bot uses the built-in rules. Its hourly report is `sudo journalctl -u kalshi-tuner`.

**Dec 4 read: what the market pays for.** On the same 1,193 windows of quotes, buying any side from 20c to 94c
at the ask loses $0.02 to $0.37 per $5 after fees in every time bucket. Sides at 5c or less won 3.7% (34 of
921) and at 6-10c 7.7%, both below their price. Speed of the fall, the earlier high, the hour, volatility,
a bounce in the price and a 30-second BTC move toward the strike do not pick the reversals. One untested
lead: a side at 10c or less while BTC is within 1.5 typical moves of the strike won 10.1% at 8.7c (345 cases),
flat paying 1c more.

**Total loss stop.** `TOTAL_LOSS_LIMIT_DOLLARS` (default 30) is the live run's realized loss, over all
days, at which the bot turns itself to paper: it posts "Live trading stopped: the live run lost $X, past
the $30 limit" to the HUD, records only paper trades from then on, and stays paper across restarts
because the check reads `trades.jsonl` at startup. Archiving `trades.jsonl` and restarting starts a fresh
live run. The daily stop (`DAILY_LOSS_LIMIT_DOLLARS`, $50 on the VPS since Dec 5) still pauses live trading until 00:00 UTC;
it counts the bot's own trades only, so bets placed by hand in the same account do not trip it. The total loss stop on the
VPS was raised to $100 the same day (`TOTAL_LOSS_LIMIT_DOLLARS`; the code default is still 30). One trade
a window (`BETS_PER_WINDOW` defaults to 1), so the HUD shows one row per window with its P&L and return.

**Dec 3 read: the hour-move cap.** The account sat empty from Nov 5 to Dec 3 (deposits went to manual bets),
so the rule's only record since it was chosen is a replay on public candles: 6,130 windows, Sep 28 to Dec 3,
$5 a trade, taker at the quote, after fees.

| | To Nov 5 (rule chosen here) | Nov 5-18 | Nov 19-Dec 3 |
|---|---|---|---|
| Rule as deployed Nov 5 | 214 trades, 77% wins, +$169 | 80, 66%, -$2 | 96, 65%, -$42 |
| Hour move under 0.4% | 180, 77%, +$145 | 67, 70%, +$19 | 64, 73%, +$15 |
| Hour move 0.4% or more | 34, 79%, +$23 | 13, 46%, -$21 | 32, 47%, -$57 |

BTC fell from $77k to $51k over those weeks and its typical 15-minute move doubled. Higher volatility did
not help: the market reprices for it, and a sharp rise that follows an hour in which BTC already ran 0.4%
(about $210 at $52k) won 47% at an average 66c. Both price bands lose there (30-49c: 1 win in 11). The cap
was picked on the same weeks it is scored on, so the +$34 is not proof of an edge; what it has going for it
is that every cap from 0.25% to 0.5% keeps both later halves positive and none costs much before Nov 5.
After the cap the later weeks are 131 trades, 72% wins at 66c, +$0.26 a trade, +$0.14 paying 2c more, about
4.6 trades a day. Other cuts looked at and not taken: dropping the 30-49c band (it is flat, not negative,
once the cap is on), a volatility gate on the prior 24 hours (it removes the same losers less cleanly),
and dropping the trend condition (twice the trades at zero). Judge the capped rule on about 200 live trades.

**Shadow rule (Nov 4-5, removed Nov 5).** For a day the bot also logged the wide Nov 4 rule as paper trades
under source `shadow`. It doubled every window's row on the HUD and the user wanted one trade a window, so
it was removed; older rows stay in `kalshirust_events_archive`.

**Going live with $30.** The stake is now 15% of the balance up to $5 ($4.50 at $30), re-read every window,
and the daily loss stop is set to $10 in `.env`. At 5.4 trades a day, 79% wins and $0.91 a trade the month
says about +$4.90 a day at a full $5 stake, less at $4.50 and less again for the 2c the live book costs
(about +$2.50 a day). A run of four losses, which 100 trades at 79% produce about one time in five, costs
about $14 and drops the stake to $2.40, which is the point of the fraction. Later on Nov 5 the user asked
for one trade a window, no duplicate rows, a fresh `kalshirust_events` table, and a hard stop: lose $30 of
real money and the bot records paper trades only. That is the total loss stop above; the table was reset
(every row moved to `kalshirust_events_archive`) and `trades.jsonl` archived on the VPS at the same time.

**Stake for $10 a day (Nov 4, before the trend condition).** The month's edge is about $4.90 a day at $5 before slippage and $2.24 at 2c
more. $10 a day needs $10 a trade before slippage or $20 at 2c, and the worst day scales with it: -$68
at $10 (4 days past the $30 daily stop), -$139 at $20 (10 days). The paper run at $5 says what the fills
actually cost; the stake is set after it, not before.

**Other coins.** Kalshi runs the same market, with the same CF Benchmarks settlement, on ETH, SOL, XRP,
DOGE and others. On 7-13 days of public data none of them carries either rule: ETH loses under both (a 4c
spread at the last minute against 1c on BTC), the wide rule loses on XRP (-$0.34 a trade) and SOL (-$0.18)
and is flat on DOGE, and the narrow rule is positive on SOL and XRP only in windows that mostly have no
quote in the last minute. BTC is the only market with the depth for this.

## Dec 5: the balance the bot can spend

Kalshi keeps one balance per exchange. KXBTC15M trades on exchange 2. On Dec 5 the account total was $24.92 with $24.50 on exchange 0 and $0.42 on exchange 2, and every order was refused for insufficient balance. The bot now reads the exchange 2 balance for stake sizing and for the deposit wait. Funds have to be moved to that balance by hand.

## Dec 5: doubling the stake on the surest trades

Tested on the 129 early favourite replay trades. No subset is proven safer. Entries with more than 10 minutes left won 34 of 34 in all hours, but 34 straight wins still allows a true rate near 92% and break-even is 97%. Distance from the strike does not help: two of the four losses were 0.6% away. One loss at a $10 stake costs about $9.70, or about 45 wins. On Dec 5 the owner asked for it anyway: an early favourite bought with more than 10 minutes left gets twice the stake (`FAV_DOUBLE_SECS_LEFT`, `FAV_DOUBLE_MULT`). Revisit after 100 live trades.

Kalshi will not fund a BTC order from the exchange 0 balance. API orders spend the balance of the market's own exchange and fail with `insufficient_shard_balance` otherwise. Only app and web orders move funds between exchanges automatically.

## Dec 5: a wider price range while more than 10 minutes remain

The owner asked for a slightly riskier range that still breaks even. Replay outside 12-18 UTC, $5 stake, fills at +1c:

| Rule | Trades | Wins | Needs | Profit |
|---|---|---|---|---|
| 95-98c, 8+ min | 95 | 98.9% | 96.7% | +$9.88 |
| 93-98c, 8+ min | 143 | 95.8% | 95.0% | +$5.39 |
| 90-98c, 8+ min | 254 | 92.5% | 92.3% | +$1.96 |
| 93c floor above 10 min, 95c from 10 to 8 min | 102 | 99.0% | 95.8% | +$15.79 |
| 92c floor above 10 min, 95c from 10 to 8 min | 112 | 95.5% | 95.0% | +$2.29 |

Lowering the floor everywhere cuts profit. Adopted: 93c floor while more than 10 minutes remain (`FAV_EARLY_MIN_PRICE`), single stake below 95c, double at 95c and up. The drop at 92c says this is fragile.

## Dec 5: the dip rule, live

The owner asked whether 70c to 75c can be traded. Replay of 1,289 windows, $5 stake, fills at +1c: buying a side there loses in every time slot (71.9% wins against 74.3% needed, about -$15 a day), with or against the hour trend, and worst after a 10c jump (69.6%).

One cut was ahead: the first time in a window a side is at 70c to 75c with 3 or more minutes left, buy it if the same side cost more 45 to 90 seconds earlier. 65 trades, 83.1% wins against 75.2% needed, +$2.28 a day, ahead in all four quarters. It is one of 14 cuts tried, so luck is a real possibility.

The advice was to paper it for 100 trades. The owner put it live on Dec 5 instead (`DIP_*` in `src/main.rs`, order tag `dip`, limit 1c over the ask, single stake). The tuner replays it hourly and switches it off when 30 or more replay trades lose at +1c, or when 15 or more live trades in 14 days are net negative.

## Dec 5: sharp rise removed

The owner removed the sharp rise rule as the least profitable of the three live rules: 48 replay trades, 70.8% wins, about $0.55 a day, all of it from the second half of the test. `SHARP_RISE_LIVE` is false in `src/main.rs` and the tuner reports it as removed while still scoring it. Live rules are now the early favourite and the dip rule.

## Dec 5: the early favourite trades on its measured win rate, with resting bids

The first 7 live favourite trades won 5 and lost $8.22: at 93c to 95c the rule needs about 95% wins and the assumed 99% was wrong. Over 1,508 recorded windows the first favourite quote at 93c to 98c with 8 or more minutes left won 94.1% of 253, which is break-even.

Three changes in `src/main.rs`:

- No assumed win rate. The tuner writes `fav_n`, `fav_p_win` and `fav_p_win_lower` (the 95% one-sided Wilson lower bound over its kept replay trades) to `adaptive.json`. The bot trades the favourite only when that file is fresh, `fav_n` is 100 or more, and the lower bound beats the resting price plus a taker fee. On the Dec 5 data the bound is about 91%, so the rule does not trade.
- Resting bids. The order is post-only at 1c over the side's bid when the spread has room, at the bid otherwise, good for 60 seconds (`FAV_REST_SECS`), with an exchange-side expiry 20 seconds later. Kalshi pushes fills over the websocket (`fill` channel), and every quote update re-checks the bid: if the quote no longer supports it (no entry, the other side, or only a lower price) it is cancelled at once. The order is also read every 2 seconds in case a push is missed. The rest is cancelled at the first fill or at 60 seconds, and only what Kalshi reports filled is recorded, with the fee Kalshi charged. Paper mode fills the bid when the side is offered at its price.
- Stake by edge. Stake is a quarter of the Kelly stake on the lower bound, `(p - price) / (1 - price)`, capped by the mode's stake. No edge gives no stake. The double stake for entries with more than 10 minutes left is gone.

Known limit: the win rate is measured on quotes taken at the ask. A resting bid fills more often when price moves against it, so its true win rate is somewhat lower; the lower bound and the fee margin are the allowance for that.

## Dec 5: buying earlier at 60c to 75c, and the chart call

The owner asked whether the favourite can be predicted sooner and bought at 60c to 75c with the same win rate. Replay on the bot's 15-second quotes, 1,559 windows, Nov 2 to Dec 5, $5 stake, fills at +1c.

Plain buying loses at every price and time. Win rate tracks price: 60-64c won 62.1%, 65-69c 66.3%, 70-75c 71.0%, each about 2.5 points under break-even. Of 1,544 sides first seen at 60c to 75c, 843 later reached 95c and won 96.0%; the 701 that never did won 24.8%. BTC's 1-minute, 5-minute and 1-hour move, volatility, UTC hour, the price's own move and the bot's blended model do not separate the two groups.

One signal did: a driftless random walk on BTC, `P(up) = Φ(ln(spot/strike) / (σ√secs))`, with σ from one-minute moves over the prior hour. First tick in a window where a side asks 50c to 89c with 8 minutes or more left and that chance is 10c or more above the ask:

| Fill | Trades | Wins | Price | Needs | Profit |
|---|---|---|---|---|---|
| At the tick | 175 | 77.7% | 68.0c | 70.5% | +$94.34 |
| 15 seconds later | 175 | 77.7% | 68.9c | 71.4% | +$75.25 |

All three thirds are ahead under both fills, 15 of 19 trading days are up, longest losing run 2, about 5 trades a day. Limits: with under 8 minutes left the same gap loses (58 trades, 62% wins); an 8c gap loses in the first third; a 12c gap holds (118 trades, 79.7%). The 8-minute floor and the 10c gap were picked on the data they are scored on, about 2.3 standard errors over break-even after roughly 60 cuts. It is not the 96% of the favourite: it is a 78% trade at 68c that pays about $0.50 a $5 trade if it holds.

The HUD shows it beside the timer as the chart call (`chartCall` in `lib/kalshirust.ts`).

**It failed out of sample, and it is a paper rule.** The owner put it live on Dec 5 (`CHART_*` in `src/main.rs`, order tag `chart`). The same evening it was tested on Coinbase one-minute candles for Sep 28 to Nov 2, weeks it was not chosen on, with Kalshi's own one-minute quotes:

| Test | Trades | Won | Avg ask | Needed | Profit at +1c, $5 |
|---|---|---|---|---|---|
| Sep 28 to Nov 2, gap 10c or more | 201 | 65.2% | 65.5c | 68.1% | -$25.22 |
| Nov 2 to Dec 5 on the same candles | 109 | 68.8% | about 68c | about 70.5% | -$4.84 |
| Sep 28 to Nov 2, gap 12c or more | | | | | about +$6 |
| Sep 28 to Nov 2, gap 15c or more | 46 | | | | +$15 |
| Sep 28 to Nov 2, asks 76c to 89c only | | | | | -$43.90 |
| Sep 28 to Nov 2, asks 50c to 59c only | | | | | +$26.52 |

All three thirds of the earlier period lost. The candle test also does not reproduce the tick result on the same weeks, so some of the 77.7% came from the choice of limits and some from second-by-second quotes the candle test cannot see. No live chart trade was placed. `CHART_LIVE` is false: the bot records each chart call as a paper trade (source `shadow`, rule `chart`) and the tuner scores it hourly. Bar to go live: 200 paper trades profitable at +1c.

Open research, in order: Kalshi's implied volatility against a HAR forecast of realised volatility; the settlement is a 60-second average of BRTI, so the walk overstates the chance of a late cross; an empirical fat-tailed distribution in place of the normal; the Coinbase to BRTI basis. Each is expected to shrink the chart gap, not widen it.

## Dec 6: the lead idea retired, the comeback idea on paper

The lead idea (buy the 55c to 80c leader once BTC sits 0.12% past the strike its way, again every
30 s while it holds) ran for twelve hours on paper during the Dec 6 rally from $43.6k to $47k and
went 408 of 629 (65%) for -$258.63. A 65% win rate at 70c loses after fees, and the repeat entries
piled up in the 22 windows where BTC crossed back through the strike (-$496 of the loss). Retired.

The comeback idea replaces it. It came from a backtest of Coinbase one-minute candles against the
1,591 settled windows the bot quoted Nov 2 to Dec 6 (about 70 Kalshi quotes a window, $5 a trade,
the taker fee, trained to Nov 23 and tested after). Every classic chart pattern lost on both halves:
momentum over 1 to 60 minutes, breakouts to a 15-minute high, streaks of up closes, VWAP deviation,
the hourly trend, range-top fades. The one thing that beat the quote was pricing the window from
BTC's own realized volatility: the trailing side asking 10c to 49c, with 2 to 10 minutes left,
when a random walk at the last 15 minutes' sigma gives it 10c or more above its ask. One entry a
window: +$218 train, +$185 test. Buying again every 30 s while the gap holds, at most 6 a side:
719 entries 30% won +$518 train, 298 entries 29% won +$574 test, 13 of 20 days positive, YES and
NO both in profit. The 0c to 9c asks lose and are excluded; the 50c and up favourite band at the
same gap made +$21 over the whole month and is left to the chart rule.

Constants: COMEBACK_* in main.rs; the sigma comes from VolState::sigma_per_sec_over(now, 15, 12).
Paper only (source "shadow", rule "comeback"). Depth at a 15c ask is the open question before any
real order: $5 is 33 contracts there, and the backtest assumes the quoted ask fills.

## Dec 6, later: the comeback idea tuned

On the same train/test split, two filters held on both halves and were added. BTC must have turned
back toward the strike over the last minute (VolState::momentum(60) pointing the side's way): with
BTC still running away the trailing side won 26% and made a sixth of the money. The 22:00 to 23:59
UTC hours are skipped (16% and 8% won, -$143 and -$84). With the turn filter the cadence tightens to
every 15 s and the cap to 8 a side: 468 entries 34% won +$700 train, 206 entries 35% won +$851 test,
13 of 20 days positive. Tighter still (turn over 1 and 3 minutes) reaches 37% to 39% won but gives
back a third of the money, so it was not taken.

Selling before the close was tested as a way to lift the win rate and rejected. Take-profit exits
at +5c to +40c lift the win rate to 46% to 64% and lose money at every level on the training half,
because the second fee and the surrendered four-to-one payout cost more than the extra wins; adding
a stop-loss makes it worse. The idea holds to settlement.

COMEBACK_LIVE is on: with LIVE_TRADING=true the comeback idea places real orders as soon as the account
holds $5 (the balance is read every window), through enter() with the window bet limit, the daily stop
and the no-bet-against-a-held-side rule; until then it keeps logging paper trades. The HUD section
"Comeback idea and the daily book" lists its entries as they land and tallies each day.

## Principle: repeat entries multiply the edge per entry, whatever its sign

Firing several times a window raises profit only when each entry has positive expectancy on its
own. The comeback idea re-enters every 15 s at a fresh quote while the gap to the chart holds, so
each repeat carries the first entry's edge: one entry a window made +$185 on the test half, the
15-second cadence +$851 at the same win rate, and nothing more past 8 a side. The lead idea's
repeats did the opposite because its edge per entry was negative (-$258 in twelve hours).

Repeats inside a window are the same bet taken several times, not independent bets: when the
window goes against the idea every entry loses together. So the health check for any repeating
idea is the daily table on /kalshirust: realized wins should track the wins the chart expected.
When that gap stays open for several days, cut the cadence first, before touching the rule.

## Dec 6, evening: the learn loop on the VPS, and Hermes's door

The research harness that found the comeback idea now lives on the VPS and rebuilds itself every hour (`research/learn/` in
this repo is the versioned copy; the live copy runs as the unprivileged `hermes` user in its home, under
`kalshirust/research/comeback_study/`). Each run appends the bot's newest quotes (from its journal), settled windows (from
`settle_calib.jsonl`) and Coinbase candles, rebuilds the chart features, re-scores every rule in `rules.json` on train / test /
last 7 days, tallies every live and paper rule in `trades.jsonl` against its own win estimate (z-score of wins against the sum
of the estimates), scans the comeback constants against their neighbours, and writes `REPORT.md`.

Hermes reaches it over SSH with one subcommand a connection (`report`, `score` with a rules JSON on stdin, `data`, `pull`,
`export`, `log`); its key is forced to `~ubuntu/hermes/export.sh`, which hands off to `/home/hermes/bin/hermes-dispatch`
as `hermes`: no sudo, no shell, nothing writable outside its home. `HERMES.md` in `research/learn/` is its brief. Hermes
itself does not run on the box (909 MB RAM beside a money bot); it reads online, writes rules, scores them here, and hands
the owner paper rules.

First report (21:15 UTC): the live comeback row reproduces (468t 34% +$700 train, 206t 35% +$851 test). Its neighbour at
edge >= 8c with asks capped at 39c beats it on every cut: 653t 31% +$1,194 train, 302t 30% +$1,009 test, 294t +$897 over
the last 7 days, 14 of 20 days positive, +$2.31 an entry against +$2.30. Lower win rate, more entries, more money; a
candidate for a second paper rule, not a swap, until the two have been compared live.

## Dec 6, night: what drove the losses, three paper ideas, and a scoreboard

**Why trades lost on Dec 5-6.** Real money: 8 live favourite trades, 6 won, -$8.05. Paper: -$289 over 786 trades, of
which the lead idea -$241, and -$231 of that from its repeat buys (its first buy a window was -$7). Volatility did not
explain it: by quartile of 15-minute realized volatility the lead idea went +$41, -$222, +$50, -$110. What did: windows
where BTC crossed the strike 3+ times lost -$474, windows where it never crossed made +$271 (140 of 140). That is only
known after the close.

**Entry-time study** (Supabase status rows Nov 2 to Dec 6, 896 leader first-buys, picked on Nov 2-20, scored on
Nov 20-Dec 6, $5 at the ask plus 1c, after fees). Baseline -$14 then -$101. Skipping 2+ crosses so far or z under 0.55
cut the test loss to -$19, still negative: the kept trades cost more. Buying while BTC sits at its 15-minute extreme
lost on both halves (-$47 on 234, -$120 on 238); off it, +$33 on 166 and +$19 on 258. Exactly one strike cross so far:
+$34 on 77, +$20 on 75. Late buys (4 to 1 minutes left): only BTC 2+ sigmas past the strike breaks even, 99.5% of
2,547 won at 99c for about +3c a $5 trade; 95c to 97c lost on both halves; holding past the strike for 3 minutes added
nothing. Previous window's direction, 15 and 60-minute trend, volatility ratio and range compression flipped sign.
The edges are 1 to 2 points of win rate, inside the error; they do not support bigger stakes.

**Paper ideas added** (`LEADER_*`, `PULLBACK_*`, `LATE_*`, `IDEA_*` in `main.rs`; rules `pullback`, `onecross`, `late`,
source `shadow`). The first buy of each fires on the rule as tested. The owner wants repeats while the math says they
pay, so a repeat needs the random walk at the last 15 minutes' volatility to give the current ask 1c or more a
contract after the fee, 15 s after the last buy, and each idea stops at $15 of cost a window: a reversal against all
three costs at most $45, inside the $50 daily stop. The live bot counts strike crosses on its 1-second feed with a
0.02% band, stricter than the study's 12-second samples, so its one-cross idea is not the exact tested rule.
The pullback, chase and late rules are also in `research/learn/rules.json` for the hourly report.

**Tuner.** It now replays the comeback idea (every 15 s, 8 a side, as live) and writes `comeback_enabled`, which the
bot reads: off when 30+ replay entries lose paying 1c more, or when 60+ recorded comeback entries (live and paper) in
14 days are net negative. Off stops its paper record too; it comes back when the replay recovers and the old record
ages out. It also writes `rule_scores`: every rule's live and paper record over 14 days with a window's net as the
unit (repeats in a window are one bet), a 95% lower bound on the mean window net, `proven` at 50+ windows with that
bound above zero, and a quarter-Kelly stake on the Wilson lower bound of its win rate for proven rules. Nothing trades
on the scoreboard: it is the bar a paper rule has to clear before the owner is asked to put it live.

## Dec 7: the second comeback goes on paper as `comeback8`

The 8c / 10-39c neighbour from the first learn-loop report runs beside the live comeback as a paper rule named
`comeback8` (`COMEBACK8_MIN_EDGE`, `COMEBACK8_MAX_PRICE` in `src/main.rs`; the same vol estimate, turn filter, 15 s repeat,
cap of 8 a side and quiet hours). It is paper only and has no live switch. Both rules see the same quotes, so the book in
`REPORT.md` and the paper-ideas table on the HUD compare them on the same windows: the question is whether comeback8's
extra entries at 8c and 9c of edge pay their way (+$2.31 an entry in the backtest against +$2.30) or merely lower the win
rate. It needs 200 paper trades ahead at +1c before anything changes on the live side.

## Dec 7, evening: where the comeback's losses come from, and betting more on the real turns

**The paper record so far:** 101 comeback entries in 40 windows since Dec 6, 27% won, +$64. Three windows (Dec 7 09:45,
11:45 and 12:00 UTC) made +$342 between them; the other 37 lost $278, including four windows that ran to the cap of 8
entries a side and lost $41 each. The idea is built that way: a side bought at 10-29c wins a third of the time and pays
three to eight times when it does. "Eliminating the losses" is not on the table; cutting the entries that lose on every
cut of the data, and staking more on the ones that win more often, is.

**What separates the losers, on 717 replayed entries over 1,686 windows (train before Nov 24, test after, last 7 days):**
- Asks of 30c to 49c: -$8 on train, -$82 on test. Dropped from both comeback rules (asks 10-29c now). Same money on a
  third fewer entries: train +$694 vs +$700, test +$806 vs +$733.
- BTC in the top fifth of its 60-minute range *against* the trade (the window's strike was set at a local peak and BTC
  is still up there): 31% / 22% won, -$50 / -$38. Skipped.
- Three signs of a real turn, each positive on train, test and the last 7 days: three or more minute closes in a row
  toward the side (45% / 49% / 52% won, +$3.94 / +$6.39 / +$8.11 an entry), BTC in the bottom fifth of its hour's range
  the trade's way (55% / 50% / 50%, +$4.89 / +$11.49 / +$10.72), and 15-minute volatility under 0.8 of the hour's
  (51% / 48% / 67%). Together these "strong" entries won 42% / 48% / 51% and returned 108% / 177% / 193% on stake; the
  rest won 24% / 26% / 29% and returned 26% / 51% / 77%. The bot now stakes double on a strong entry.
- Everything else flips sign between the halves and was left alone: hour of day, how far BTC sits from the strike, raw
  volatility, the 5-minute return, EMA direction, how big the edge is. Entries later in a window earn more per entry
  than the first (the gap persisting is itself information), but raising the cap of 8 adds nothing: no window ran out.

**Result on the replay, $5 a trade and $10 on a strong turn, Dec 6 rule in brackets:** train +$1,131 (+$700), test
+$1,326 (+$733), last 7 days +$1,247 (+$818); 12 of 20 days positive; worst window -$83 (-$42). Return on stake 60% /
109% / 133% against 30% / 59% / 100%. The strong-turn signs were chosen with both halves in view, so the paper book
is the real test: the live and paper comeback rows in REPORT.md now carry these rules, and the scan's first row keeps
the Dec 6 rule for the before and after.

**Live changes that follow from this, in `src/main.rs`:** COMEBACK_MAX_PRICE 0.29, the skip and the x2 stake
(COMEBACK_* constants under COMEBACK8_MAX_PRICE), and the live comeback is no longer held to the mode's one bet a
window: it repeats up to its own cap of 8 a side, inside the daily stop. With LIVE_TRADING on and a funded account
that is $5 or $10 an entry, up to $80 a side in a window before the $50 daily stop ends the day. The account is
unfunded today, so all of this is on paper until it is funded.

## Dec 7, night: Hermes gets a paper rule it tunes itself

Hermes (the research agent on the second box) already read the trade log every hour; what it lacked was a way to act on
it. The bot now runs a paper rule named `hermes`: the comeback idea on constants read at the start of every window from
`/var/lib/kalshirust-hermes/tune.json` (`HermesTune` in `src/main.rs`; every value clamped again by the bot; no file, no
rule; no live switch). Hermes writes that file only through `ssh kalshi-bot tune`, which runs `research/learn/tune.js` as
the unprivileged `hermes` user: the proposal is replayed over the harness at the ask and at +1c and is accepted only with
100+ entries in each half, $0.50+ per $5 staked at +1c in each half and the last 7 days positive. An accepted tune holds
3 hours. `status` and REPORT.md show each tune's paper record beside the live comeback's over the same period, and count
the proposals, because every proposal is another look at the same replay data. The learn loop now runs every 15 minutes.
The first tune is the live comeback's constants. Hermes proposes; the paper book decides; the owner changes the live rule.

## Dec 7, late: the $69.45 paper window, and what the replay says about trading more

The window closing 21:30 UTC (11:15 to 11:30 Hawaii) on Dec 7 was the paper book's best so far: +$69.45 over eleven
paper entries from the comeback, comeback8, hermes and pullback rules. The chart: the strike was 47,532.83; BTC drifted
down from 21:18, flushed to 47,332 at 21:22 (0.42% under), then printed three rising minute closes (47,375, 47,403,
47,441). At 21:25:45, with 255 s left and BTC 0.129% under the strike, the market still asked 19c for YES while the walk
at the last 15 minutes' volatility (0.110% a minute) gave it 28%; the three closes made it a strong turn and the stake
doubled. A second later BTC jumped to 47,517 (0.033% under, walk 44%, ask 24c) and the comeback and hermes rules bought
too. BTC crossed the strike at 21:26 and closed at 47,645. Those three YES entries paid $102.81 on $29.56 staked.

**The NO entries that followed.** Once BTC was above the strike, NO was the trailing side at 25c to 28c, the walk gave
it 34% to 38%, and a one-minute move of -0.014% (a tenth of a one-minute sigma) counted as a turn its way. The three
paper rules bought NO seven times between 21:26:46 and 21:27:53 and lost $35.69. Holding both sides of one window is a
hedge: it caps the four-to-one payout the rule exists for. The live comeback already refuses an entry against the side
it holds in the window (`window_side`); the paper rules did not. They now do (`same_side_as_held` in `src/main.rs`,
one held side per rule per window), so the paper record is the record of the rule as it trades live. Over all paper
comeback entries since Dec 6 the entries against a held side were 10, won 3, lost $9.57.

**Why none of it was live.** The bot has run with LIVE_TRADING=true all day, but Kalshi's balance breakdown shows the
$59 deposit on exchange 0 and $0.01 on exchange 2, where KXBTC15M trades (see the Dec 5 note). Every window it logs
that it is waiting for a $5 deposit on that balance. Moving the money to the BTC balance is the only step between the
paper comeback and the live one.

**Cuts tested and not taken.** The owner asked for sharper entries near the strike and no limit on repeats in a window
that is going to win. Two days of paper (105 entries) said entries with BTC 0.30% or more from the strike lost (1 of 21
won, -$71) and entries with 7 to 10 minutes left lost (2 of 16, -$61). The replay over all 1,691 windows
(`ssh` to the bot box, `sudo -u hermes node backtest.js --rules` in the comeback_study folder) disagrees: the far entries
made +$353 on the test half and +$379 over the last 7 days, and the 7-to-10-minute entries were flat (+$9, +$30). Neither
cut is in. A minimum size for the one-minute turn (a quarter of a one-minute sigma) also lost money against the plain
rule (+$782 against +$1,014 on the test half). On repeats: the four windows that hit the cap of 8 a side since Dec 6 all
lost every leg (-$166); the winning windows ended at 4 to 6 legs on their own, because once BTC crosses the strike the
ask leaves the 10c to 29c band. More repeats would have added losers only. The entries that do carry a high win rate are
the strong turns (three closes toward the side, or the bottom fifth of the hour's range, or calming volatility): 43 test
entries won 51% at about 20c, +$370, and the last 7 days 36 entries, 50%, +$327. Their stake is already doubled and
scales with the balance (15% of it, capped at $5, times 2); a bigger bankroll is what buys more of them.

**Repeats and stake, replayed window by window (Dec 7, late).** The owner's rule: no repeat cap when the win is likely,
and the likelier the win, the more to risk. A per-window replay of the live comeback (cap, strong x2, held-side guard,
15 s between legs; `research/learn` harness data, 1,692 windows, scratch script `capsim.js`) and Hermes's own cap study
(`comeback_cap.py`, Dec 7) say the same thing about the cap:

| Variant | Test half | Worst window | Last 7 days |
|---|---|---|---|
| cap 8, strong x2 (live) | 188 legs, 73 windows, +$1,351 | -$83 | +$1,273 |
| cap 4 | +$975 | -$42 | +$881 |
| cap 16 or no cap | +$1,289 | -$114 | +$1,210 |
| cap 8, strong x3 | +$1,846 | -$124 | +$1,707 |
| cap 8, strong x4 | +$2,341 | -$165 | +$2,142 |
| cap 8, strong x2, quarter Kelly on $100 | +$1,463 | -$83 | +$1,381 |
| cap 8, strong x2, half Kelly on $100 | +$2,397 | -$132 | +$2,236 |
| strong turns only, cap 8, $5 flat | 57 legs, 49% won, +$508 on $285 | -$41 | +$435 |

Legs 5 to 8 carry the profit (cap 4 gives up $376 of it); legs past 8 lose on every variant, and only 4 of 73 test
windows ever reach them, so the cap stays at 8. What does scale is the stake on the entries the walk rates higher:
every variant that bets more on the likelier entries makes more, and its worst window grows in step. Adopted: a live
comeback entry stakes the larger of the mode's stake and COMEBACK_KELLY (default 0.25) of the Kelly stake on the walk's
edge over the balance, times 2 on a strong turn (`comeback_stake` in `src/main.rs`). At $40 that is still $5 and $10
(a quarter of Kelly on a 45% walk against 20c is $3.13); it takes over as the balance grows ($15.63 at $200), so the
account's own growth is what raises the bets. Hermes's study adds a warning the replay cannot see: of the 8 window-sides
that hit the cap over both halves, 4 won (+$757) and 4 lost (-$164), and the middle third of the sample lost all three
of its capped windows, so a capped window is a coin flip for about $40 a side at $5 flat, more at the Kelly stake.

**Dec 7, later:** the owner set the strong-turn multiplier to x3 (`COMEBACK_STRONG_STAKE_MULT`), knowing the worst replay window goes from -$83 to -$124.

**Dec 7, later: the big stake only near the strike.** The owner asked that the bigger bets go only where the win is
sure. The strong-turn entries split by distance on the per-window replay (both halves, cap 8, guard):

| Strong turn, BTC from strike | Legs | Won | P&L | Per $5 leg |
|---|---|---|---|---|
| under 0.10% | 87 | 46% | +$532 | $6.11 |
| 0.10 to 0.20% | 20 | 55% | +$228 | $11.38 |
| 0.20 to 0.30% | 6 | 50% | +$40 | $6.66 |
| 0.30% or more | 21 | 29% | +$116 | $5.53 (test half 25%, $3.82) |

A strong turn 0.30% or more from the strike wins no more often than a plain entry (25-29%), so it now stakes the base:
the x3 multiplier and the Kelly uplift apply only within 0.30% (`COMEBACK_STRONG_MAX_DIST`, `comeback_near`). By sign,
the bottom fifth of the hour's range (50% of 46 legs) and calming volatility (50% of 30) beat the streak alone (38% of
58); two signs at once won 8 of 9 legs, too few to size on yet. Strong legs 5 to 8 won 67% of 21, the first strong leg
32% of 66, which is why the repeats stay. Two plain-entry notes for Hermes, not acted on: plain entries 0.10 to 0.20%
from the strike lost on both halves (74 legs, 14% won, -$115) while the bands either side made money, and plain entries
under 0.10% were flat on the test half (40 legs, -$1).

**Dec 7, late: the two big paper windows, and the exhausted run as a fourth sign.** The owner asked what made the
16:45 and 17:00 UTC windows (+$130.75 and +$113.83 on paper, six and five $5 legs) win, and to recreate it at a bigger
stake. Both were the same chart: BTC ran a long way from the strike inside the window and snapped back with two to four
minutes left while the market still priced the trailing side at 15c to 29c.

- 16:45 (strike 47,422.76): BTC opened at the strike, ran to +0.42% with 12.7 min left, fell straight back through it to
  -0.23% at 5 min, a 0.65% round trip; YES dumped to 15-20c. Six YES legs at 4.0 to 2.6 min left, BTC -0.18% to -0.02%,
  last-minute turns of +0.03% to +0.16%, the walk 30-47%. BTC crossed at 2.2 min, sat on the strike, then rose 0.17% in
  the last 45 s.
- 17:00 (strike 47,480.10): BTC dipped to -0.27%, spiked to +0.43% with 4.7 min left (0.7% in 4.5 min), rolled over.
  Five NO legs at 3.8 to 2.2 min left, BTC +0.15% to +0.03%, turns of -0.03% to -0.31%, the walk 26-43%. BTC fell to
  -0.22% at 1.7 min and settled -0.06%.
- The loser between them, 16:00: NO four times at +0.17% to +0.32% above the strike with 6 min left, in a steady climb,
  turns of -0.002% to -0.02%. The chart had not run anywhere to come back from.

What the full replay (1,694 windows, live rule, cap 8, held-side guard) says about the pieces:

| Near the strike (<0.30%), by | Legs | Won | Per $5 leg | Test half |
|---|---|---|---|---|
| turn under 0.02% | 143 | 34% | $4.28 | 30% |
| turn 0.02-0.05% | 123 | 33% | $3.17 | 34% |
| turn 0.05-0.10% | 94 | 31% | $2.71 | 42% |
| turn 0.10% or more | 123 | 25% | $2.60 | 30% (train 15%) |
| run back 0.4%+ from the 15-min extreme and turn 0.05%+ ("exhausted") | 51 | 43% | $7.15 | 50% of 34 |
| every other near entry | 361 | 30% | $2.50 | 31% |
| one of the first three signs | 105 | 45% | $6.00 | 56% |
| two of the first three signs | 8 | 88% | $21.21 | 4 of 4 |
| three signs of any kind | 15 | 73% | $13.12 | 9 of 13 |

The size of the turn alone predicts nothing: the smallest turns win as often as the biggest, and requiring a turn of
0.02%, 0.03% or 0.05% cut the train half from +$1,469 to +$675, +$291 and +$119 while barely moving the test half. So
no floor on the turn. The exhausted run is the pattern behind both windows and is the one new piece that wins on both
halves. Per window, stake variants on top of today's rule (x3 on one sign near the strike, quarter Kelly, cap 8):

| Variant | Train | Test | Worst window |
|---|---|---|---|
| today | +$1,469 (63% on stake) | +$1,864 (138%) | -$77 / -$51 |
| exhausted run as a fourth sign | +$1,516 (61%) | +$2,190 (140%) | -$77 / -$94 |
| + x5 on two or more signs | +$1,694 (67%) | +$2,717 (157%) | -$77 / -$94 |
| + x6 on two or more signs | +$1,783 (70%) | +$2,980 (164%) | -$77 / -$94 |
| momentum (turn 0.05%+) as a sign | +$1,429 (46%) | +$2,191 (124%) | -$95 / -$94 |
| strong legs may run to 12 or 16 | +$1,539 | +$1,848 | -$77 / -$67 |
| strong entries only | +$1,205 | +$1,822 | -$95 / -$125 |

Adopted: the exhausted run (`COMEBACK_EXHAUST_*`: 15-minute range of closes, 0.4% excursion, 0.05% turn) is the fourth
sign in `comeback_setup`, which now returns the sign count, and two or more signs near the strike stake x5
(`COMEBACK_TWO_SIGN_STAKE_MULT`, `comeback_mult`); x6 did more but on 15 to 23 legs x5 is far enough. The thresholds
are not fragile: 0.3% or 0.5% for the excursion and 0.03% for the turn all beat today's rule on both halves, 0.4% and
0.05% most. Left alone: the cap of 8 (a ninth strong leg happened in three windows of 1,694; raising it changed +$70
train, -$16 test), a floor on the turn, momentum as a sign (worse on the train half), strong-only entries (loses the
plain legs' +$600). On the replay's own quotes the 16:45 window shows one sign (bottom of the hour's range) then two
(the exhausted run joins at 2.7 min): x3 then x5. The 17:00 window shows no sign on the replay's candles (its run back
reads 0.38%, streak 2) and would have staked the base; the bot's own minute closes may read it differently. Nothing here
is a guarantee: the best bucket with a real sample wins about half its legs at 15-29c, which is where the money is.

**Dec 7, late: what the chart call's calibration says, and what the replay lets us do about it.** The chart call (the
walk with two minutes of momentum, clamped 10-90%) was scored at every tick of the last 7 days against the bot's own
close: 273 windows, 53% closed up, `kalshirust_events` kind status.

| What was measured (7 days) | Reading |
|---|---|
| Near the strike, 10-15 min left, walk 40-60% | right 54-61%; a coin flip |
| Near the strike, 5-10 min left, walk 40-50% | right 43% |
| Walk leaning 60-80%, 2-15 min left | UP calls right 73-77%, DOWN calls 58-64% (BTC rose this week; the walk is driftless) |
| Trailing UP side, walk 20-30% at 2-5 min | came back 37%; walk 30-40% came back 47% |
| Trailing DOWN side, walk 20-30% at 2-5 min | came back 12% (UP won 88% where the walk gave it 70-80%) |
| Under 2 min, leader the walk gives 50-60% / 60-70% | won 82% / 87%; a trailing side at 20-30% won 11%, 10-20% won 4% |
| 2-5 min, leader at 70-80% | won 88% |
| Walk below the ask, 16,600 ticks | paying the ask for the leader lost 1-2c a contract in every time band |
| Walk 0-5c above the ask | +5 to +10c a contract (57-319 ticks a band) |

Each reading was turned into a rule and scored per window on the 1,694-window replay with the comeback as deployed
(cap 8, held-side guard, four signs, x3 / x5 near the strike, quarter Kelly): today +$1,694 train, +$2,717 test, worst
window -$77 / -$94.

| Rule | Train | Test | Verdict |
|---|---|---|---|
| entries only with the 30-min trend | +$292 (139 legs) | +$908 (85 legs) | no: the comeback is a reversion; its against-trend legs make the money |
| entries only against the 30-min trend | +$1,339 | +$1,788 | no: drops +$355 / +$929 of with-trend legs |
| 60-min trend, either way | +$645 / +$992 | +$393 / +$2,309 | no |
| walk shifted by the hour's drift, k = 0.25 | +$983 | +$2,293 | no, and k = 0.5, 1, 2 worse still (k = 2 loses on test) |
| time floor 150 s instead of 120 | +$1,644 (72% on stake) | +$2,558 (172%) | no: the 120-150 s legs made +$50 / +$159 |
| time floor 180 s / 240 s | +$1,563 / +$929 | +$1,756 / +$1,522 | no |
| late leader: ask 50-92c, 60-150 s left, \|z\| >= 1, one a window | +$16 (148 legs, 89% won) | -$7 (93 legs, 87%) | not worth it: the ask already carries the win rate |
| late leader at ask <= 85c or 90c, \|z\| >= 1 to 3 | +$2 to +$22 | -$3 to +$7 | not worth it |
| skip 00 and 01 UTC as well | +$1,802 | +$2,726 | adopted: 36 legs 17% won, -$116, contiguous with 22-23 |
| skip 17 UTC (23 legs, -$23 / -$32) | +$1,717 | +$2,749 | not adopted: isolated hour, thin |
| skip 21 UTC as well (12 legs) | +$1,811 | +$2,778 | not adopted: 12 legs |

So the week's direction bias is drift, and leaning the walk on drift hurts on both halves: the comeback earns its money
betting against the recent move, and a driftless walk is the right one for it. The late-window timidity is real but
already in the ask: a leader at 85-92c with two minutes left wins 87-89% and returns nothing after the fee. The one
change is the quiet band, now 22:00 to 01:59 UTC (`COMEBACK_QUIET_HOURS_UTC`). For Hermes: the walk-above-ask reading
(+5 to +10c on 57-319 ticks) is the only unexploited edge in the table and needs a larger sample before a rule.

**Dec 7, late: how sure is a comeback window, and the owner's "80% sure, then 10 bets of $5.30".** The owner asked for
a window-level confidence, and where it clears 80%, as many bets as the cap allows: 10 legs of $5.30 instead of 8 of
$5. Every candidate tier was scored per window (a window counts once the tier fires on any leg; it wins when that side
settles) and per leg, on the replay with the comeback as deployed (193 windows with comeback legs):

| Tier, near the strike unless said | Train windows | Test windows | Legs in tier, both halves |
|---|---|---|---|
| two or more signs (the x5 tier) | 3 of 4 (75%) | 7 of 11 (64%) | 21 legs, 76% won, +$337 |
| two of the first three signs | 2 of 3 | 3 of 3 | 8 legs, 88% |
| three or more signs | none | 1 of 1 | 1 leg |
| exhausted run within 0.20% | 1 of 4 (25%) | 3 of 8 (38%) | 23 legs, 52% |
| exhausted run plus another sign | 1 of 1 | 5 of 9 (56%) | 14 legs, 71% |
| a strong leg 5 to 8 | 3 of 7 (43%) | 2 of 6 (33%) | 22 legs, 55% |
| one or more signs within 0.10% | 13 of 40 (33%) | 8 of 16 (50%) | 83 legs, 48% |
| one or more signs (the x3 tier) | 16 of 51 (31%) | 14 of 31 (45%) | 144 legs, 46%, +$1,016 |

No tier reaches 80% per window on both halves with a sample to speak of. The strongest real tier, two or more signs
near the strike, wins about two windows in three (10 of 15) and three legs in four; its test half is 64%, under the 70%
the owner's rule was to be gated on, so the 10 x $5.30 cap was not built. It would also change nothing: a ninth or tenth
leg occurred in one two-sign window out of 1,694 (it lost), and letting any tier run to 10 legs moved the replay by
+$5 to +$163 on the train half while the worst test window went from -$94 to -$130 on three of the tiers. The cap of 8
is not what limits a good window; the 15-second repeat inside a 2-to-4-minute setup is, and that is the right limit. In
chart terms the surest window the bot can name today is: BTC within 0.30% of the strike with two to ten minutes left,
the trailing side at 10-29c and the walk 10c above it, the last minute turned toward the strike, and two of these at
once: three minute closes in a row toward the side, BTC in its hour's bottom fifth the trade's way, 15-minute volatility
under 0.8 of the hour's, or a run of 0.4%+ from the 15-minute extreme coming back at 0.05% a minute. That window wins
two in three and stakes x5. Nothing the data can see is 80% sure.

## Dec 7, 23:00 UTC: a fresh start, and every idea goes live

The owner asked for the bot to start over and for everything from now on to be a live trade, with paper trades still
tracked separately. The book (`trades.jsonl`, `settle_calib.jsonl`, `lag_log.jsonl`) was archived under
`archive/20261207T230549Z-*` and the bot restarted, so the daily and total loss tallies start from zero; the HUD hides
every row recorded before `kalshirust_config.shown_since` (set at the same moment) without deleting any.

`IDEAS_LIVE` (main.rs) mirrors each paper idea for real through `mirror_live`: fav-ask, fav-bid, comeback8, pullback,
onecross, late and chart. The paper record is written first, as before, then the same side is bought at the same price
with the live stake (15% of the balance up to $5, times the comeback's strong-turn multiplier for comeback8). The live
guards hold: the account funded, the $50 daily stop and $100 total stop, the ledger open, and never against a side
already held in the window, so the first live entry in a window picks the side and the ideas on the other side are
skipped and logged. Each idea keeps its own cap on entries a window, so the mode's one bet a window does not apply, as
it never did to the comeback. Not live: Hermes's rule (its constants come from a file the unprivileged `hermes` user
writes, so it has no live switch) and the sharp-rise slot (`SHARP_RISE_LIVE`, off since November). The chart rule's own
switch (`CHART_LIVE`) is gone; it is one of the mirrored ideas now.

**The owner's tiers (same evening).** "If there are no good trades with a high win probability, skip the window; if
there is one, double and triple down; no cap on trades a window as long as the win is likely." In `mirror_live` an idea
goes live only when the walk gives its side 60% or more and the ask still pays after the fee (so a favourite at 97c with
no measured win rate stays paper, and comeback8's 30% to 45% trailing sides stay paper beside the live comeback). From
75% the stake doubles and from 85% it triples (`confidence_mult`), and the leader ideas may spend three times their $15
window cap on an 85%+ read (`idea_due_at`). The walk is what the bot has for a win chance; the Dec 7 calibration says it
is a coin flip near the strike and 1c to 2c softer than the ask, so these three numbers are the first thing to retune
from the live record.

What this costs if the ideas are no better than their records: the chart rule lost on out-of-sample candles (65.2% at
65.5c against 68.1% needed), and the Dec 6 scoreboard has comeback8 and the leader ideas ahead on paper but on few
windows. The owner chose to find out with real money; the daily stop bounds a bad day at about $50 of realized loss,
though several ideas can be open in one window before any settles.

## Dec 8: the take-profit exit at 95c

The owner asked for the bot to cash out once a held side is nearly won, so a last-minute reversal cannot take it
back: "if we are within 95% of our target, let's cash out". It is a guard on positions, not a rule of its own: no
entry, stake or cap changes. On every book update (at most once a second, from 2 s before the close), each live
trade whose side bids 95c or more is sold at that bid, immediate-or-cancel and reduce-only, when the sale beats what
the contracts cost after both fees. What does not fill is tried again on the next update. The settlement engine's
last-minute buys are left alone, since they rest on published prints. Paper trades still hold to the close, so the
paper record is the hold-to-expiry baseline. A sold trade still settles at the close: its P&L books the sale, and the
settle row's message says what holding would have made.

What it costs, on Supabase status rows Nov 2 to Dec 8 (1,763 windows, outcome from the last spot against the strike,
which matched all 179 windows with a settle row): the first time a side bid 95c+ (1,801 times) it went on to win
96.2%, so 68 were reversals. Selling there instead of holding gave -0.51c a contract after the fee (train -0.55c,
test -0.47c, standard error about 0.45c): close to a fair price for the insurance. On the bot's 62 live trades the
exit would have lifted the win rate from 63% to 68% and the P&L from -$30.44 to -$26.14. The bot's own model sits far
under the market near 95c (88% against 96c), so "sell when the model is below the bid" adds nothing.

## Dec 8: automatic top-up of exchange 2

KXBTC15M orders only spend the cash on exchange 2 (Kalshi's crypto shard), and on Dec 8 that held $2 to $4 while
the main balance sat on exchange 0, so stakes (15% of the exchange 2 balance) were cents. The owner asked for the bot
to move money into exchange 2 itself. With AUTO_TOPUP=true, at each window start (live only) the bot reads the
per-exchange balance and, if exchange 2 holds under TOPUP_FLOOR_DOLLARS, calls POST
/portfolio/intra_exchange_instance_transfer (event_contract to event_contract, shard 0 to 2, amount in centicents) to
fill it to TOPUP_TARGET_DOLLARS. It never moves more than exchange 0 holds or more than TOPUP_DAILY_CAP_DOLLARS in a
UTC day, nor under $1. Each transfer is a line in topups.jsonl (keeps the daily cap across restarts), a [TOPUP] log
line and a HUD status row. Off by default; the amounts are the owner's to set.

## Dec 8: every rule live, the losing paper rules removed

The 02:30 UTC window (4:30 to 4:45 PM Hawaii) on Dec 8: BTC opened 0.5% over the strike, the live chart rule bought
YES 17 at 82c, then BTC fell back through the strike and closed under it. comeback8 and hermes bought NO 8 times each at
10c to 22c on paper (+$340 and +$285 net; the "$631" on the HUD is both, before fees). None of it was live: the chart
rule's YES held the window's side, `mirror_live`'s 60% win-chance floor can never pass a 19% to 33% comeback, Hermes had
no live switch, and the balance was $1.78 to $4 that evening. Replay of comeback8 on Supabase quotes Nov 2 to Dec 8 (332
windows with entries, $5 a leg, no multipliers, fill at the ask): 910 legs, 32% won, +$2,895; train +$1,618, test
+$1,277; 98 of 332 windows profitable, worst -$41.88. "Big early lead, then a reversal" did no better than other comeback
windows.

The owner: "I want all trades to be live, no more paper trades" and "whichever paper trades have proven losses, remove
the rules that profit the least". Paper records since Nov (settle rows, source shadow): comeback8 +$392 (13), hermes
+$351 (13), comeback +$110 (105), chart +$25.70 (42), pullback +$23.68 (68), fav-ask +$2.56 (31), fav-bid +$2.48 (30),
late -$10.44 (19), onecross -$21.47 (26). Removed: onecross and late (losses), and the favourite's paper/mirror pair
(the two smallest profits; the live early-favourite rule is untouched). Live: comeback8 and hermes through
`comeback_rule_live` (own 8c / tuned edge, no 60% floor), and `mirror_live` lost its 60% floor, its after-fee check and
its one-side-a-window guard, so chart and pullback trade every signal. The live comeback no longer skips a side another
rule holds. Each rule still never buys against its own side in a window. Guards kept: funded balance, $50 daily and
$100 total stop, the ledger, per-rule caps and the 95c take-profit. Known gap: the daily stop is undercounting (7 fills
missed on Dec 7), and three comeback rules can now stack on the same window.

**Same night, revised.** The owner, an hour later: "Accept high probability win rates. Don't enter trades that are
losses." So `mirror_live` keeps its win-chance floor (90%, the value already set on the server), its after-fee check and its one-side guard; comeback8 and
hermes stay paper (`COMEBACK8_LIVE`, `HERMES_LIVE` false, `comeback_rule_live` ready) until the owner says whether
comebacks, which win 20% to 35% of legs but made money on the replay, are exempt. The live comeback is unchanged from
before Dec 8. What ships: onecross, late and the favourite paper pair removed.

**Later still (05:41 UTC).** The owner: "75% as the standard and it should maximize on all big profit opportunities".
`IDEAS_LIVE_MIN_P` is 0.75 (the server had run 0.90 since 02:08 UTC), so every mirrored live idea now stakes at least x2
(`IDEAS_LIVE_DOUBLE_P` 0.75) and x3 from 85%. comeback8 and hermes go live through `comeback_rule_live`, exempt from the
floor: their own edge test (8c, or Hermes's tune) is the gate, about a third of legs win, and they may buy against a
side another rule holds but never against their own.

## Dec 8: the exchange check reads fills by outcome, and the loss stops read Kalshi

The owner saw Kalshi at about -$30 for the day while the bot's book said -$4.41. A read-only look at the VPS found
three causes. (1) Kalshi now returns the bot's NO buys with the legacy fields `side: no, action: sell`, so the check
counted them as sales and printed -$29.69; read by `outcome_side` (then `book_side`) Kalshi's net since the 23:46 UTC
fresh start was -$10.23. (2) `trades.jsonl` was archived again at 01:55 UTC while the 21:00 ET window was open, so
22 live trades (and four that never settled) left the book, and the daily stop no longer saw them. (3) Seven orders
between 01:08 and 01:34 UTC (NO buys of 7.62, 15.47, 7.85, 6.31, 7.09 and 14.38 contracts, and a sale of the whole
42.16 NO on the 20:30 ET window at 98.6c) came from outside the bot: their sizes are dollar amounts and no journal
holds them. Net of all three windows they lost about $26. The owner placed them by hand and asked for them to be ignored: they stay out of the stops and the problem list, and show only as `outside_net`.

Now each fill counts as a buy of its outcome at that outcome's price, and a market pays the count on the winning
outcome (a YES and a NO contract together pay $1, which is how Kalshi nets a sale). The check also reads
`/portfolio/orders` for client order ids: `<rule>-KXBTC15M-...` is the bot, `manual-` is the site's Buy buttons, and
anything else is outside the bot. The report carries `bot_net`, `bot_net_today` and `outside_net`. The daily and
total stops take the worse of the book and Kalshi's figure for the bot's own orders, so an archived or lost trade
still counts, while bets placed by hand still do not. The total runs from `RECONCILE_SINCE`, so a fresh start
should move that too. The HUD's Live P&L shows Kalshi's figure for the bot's orders once a check has run.

**No cash-out on 90c+ entries (Dec 8).** From 02:06 to 06:24 UTC the exit sold 16 of the bot's trades, all of which
went on to win: +$9.71 against +$14.96 held. The "late" rule's ten 91-98c buys sold at 95-99c for +$2.85 against
+$7.50 held, since a near-certain entry has a cent or two left to protect and the sale pays a second fee. The owner
agreed to hold any trade bought at 90c or more to the close (`TAKE_PROFIT_MAX_ENTRY`); cheaper entries still sell at 95c.

**Hold to the close (Dec 8, 07:40 UTC).** Then the owner: "never cash out. Hold to the end to maximize profits." The
take-profit exit is now off unless `TAKE_PROFIT=true` is set; the code and the 90c entry limit stay for that switch.

## Dec 8: the live stake is flat

08:30 UTC. Asked whether to keep the x2 and x3 stake tiers on the mirrored live ideas, the owner: "Flat".
`IDEAS_LIVE_TIERS` is false, so `confidence_mult` returns 1 and every mirrored idea (pullback, chart) stakes `live_stake`
once, whatever the walk reads. The reason is the Dec 7 calibration: on leader quotes a walk of 75% to 90% won 75% to
78%, what the ask already said, so the tiers put two and three times the money where the read was least proven, and
with the live bar at 75% every entry was at least doubled. Unchanged: the 75% bar, the repeat entries, the window cost
cap that triples on a read of 85% or more (`idea_due_at`), and the comeback rules' own turn-sign multipliers. Set
`IDEAS_LIVE_TIERS` to true to bring the tiers back once the live record shows the high reads win at their rate.

## Dec 8: take-profit removed, the Buy buttons pay 3c, gold on paper

08:45 UTC, three owner decisions.

**Take-profit removed.** The owner: "Remove take profit". The exit had been off since 07:40 UTC ("never cash out");
now the code is gone: `take_profit`, the `TAKE_PROFIT=true` switch, `sell_order` and the 95c and 90c constants. The bot
has no way to sell. `Trade.exit` and its settlement math stay, so the 16 trades sold between 02:06 and 06:24 UTC keep
settling and reconciling right.

**Buy buttons.** Clicks stuck when the price moved: four on Dec 8 failed with "no fill up to 65c, the ask was 63c", a
REST quote already 2c behind the book. A click is now priced on the window's own stream (`LiveQuote`; the REST quote
only if the stream has been silent 10 s), may pay 3c over that ask (`MANUAL_CUSHION`, the owner's number), and is sent
again at the same limit for 2 s before it fails. The queue is read every 250 ms, not every second. A click never pays
more than 3c over the ask it was priced on: it retries, it does not chase.

**Gold on paper.** The owner: "start paper record gold because I want to start combo trading". `src/gold.rs` writes
KXGOLD15M's top of book every 5 s to `/var/lib/kalshirust/gold_quotes.jsonl` and each window's result to
`gold_closes.jsonl`. It places no orders. There is no gold price inside the window, since Pyth's gold feed needs a paid
key, so the record is the quotes, the strikes (each is the last window's settle) and the results: enough to measure how
often gold's ask is right and how its results line up with BTC's windows on the same clock before a combo is tried.

## Dec 8: the bot reports what it learns, the HUD starts over

The owner: "Start everything on the hud from Scratch and move anything about Gold to The bottom. For the Hermes
Section, instead of tracking trades... I want you to document the bot learning and evolving to make our trades more
profitable based on the data gathered in real time".

**Learning log.** `src/learn.rs` turns what the bot has learned into `kind: "learn"` rows in `kalshirust_events`, and the
Hermes section of /kalshirust reads them. Each window `run_window` hands `Journal::notes` the tuner's `adaptive.json`,
Hermes's tune file and `rules_line()`, and sends only what is new: a tuner decision that was not in the last run
(`title: tuner`, the headline is the reason before the colon, the message the trades behind it), a rule that became
proven or stopped being (`proven`), every rule's score once per tuner run (`scorecard`, the message is the
`rule_scores` array), a tune Hermes put in force (`hermes`) and the rules this build runs when they differ from the
last line sent (`rules`). A restart tells everything once. Nothing in it trades. The table's kind check allows `learn`
from migration `20261208090000_kalshirust_learn.sql`.

**Fresh start.** The book (`trades.jsonl`, `settle_calib.jsonl`, `lag_log.jsonl`) was archived under
`/var/lib/kalshirust/archive/` and `kalshirust_config.shown_since` moved to the restart, so every number on the HUD
counts from there (08:53:42 UTC). The tuner's on/off decisions replay 30 days of the journal, so they keep their history; its rule
scorecard reads `trades.jsonl`, so every rule's score and its count toward proven also start over.

**Gold on the HUD.** Section 10, the last one, shows KXGOLD15M's open window and its last 24 closed ones from Kalshi's
public market data. It is a view of the same market `src/gold.rs` records; no gold order is placed.

## Dec 8: x3 on reads of 90% or more, real-money window cap

09:05 UTC. The owner: "Why is the bot only making one trade per window? If we are really confident and sure about the
win probability, increase the stakes and add more trades per window. Especially when we know it's a guaranteed win
early".

**What the log says.** Since the 75% bar went in (05:45 UTC) the bot traded 5 of 14 windows with 2, 3, 3, 6 and 7 real
orders; the other 9 had no read of 75% that still paid after the fee. An order is $5 at most (15% of the balance, the
mode's cap) and a window stops at $15, or $45 from a read of 85%.

**What the replay says** (`confident.js` on the Hermes harness, 1,732 windows, first half before Nov 24, second after):

| Question | First half | Second half |
|---|---|---|
| Early leader read at 95-98%, ask 55-89c: won | 89% of 46 | 88% of 52 |
| Early leader read at 98%+, ask 90-98c: won, at | 94% of 85, 94c | 96% of 68, 95c |
| Pullback now ($5, $15 / $45 a window) | -$1.95 | +$45.99 |
| Pullback, caps doubled ($30 / $90) | -$6.60 | +$22.16 |
| Pullback, $45 flat cap | -$32.24 | -$21.19 |
| Pullback, $10 from an 85% read | -$38.99 | +$73.89 |
| Pullback, $15 from a 90% read | -$15.23 | +$77.54 |
| Pullback, only 90%+ reads at $5: windows won | 6 of 8 | 20 of 23 |

No read is a sure thing: the walk's 95% and up won 88% to 96%, and at 90c and over the ask already charges for it
(about +0.5c a contract; one loss costs 15 to 20 wins). More entries a window lose on both halves: the later buys are
the same bet at a worse price. The one step the record supports is more stake on reads of 90% or more, and thinly (31
windows).

**What changed.** `IDEAS_LIVE_SURE_P` 0.90 and `IDEAS_LIVE_SURE_MULT` 3: a mirrored idea stakes x3 on a read of 90% or
more, x1 below. `live_window_room` holds each idea's real spend in a window to the paper cap ($15, $45 from an 85%
read); before it a x3 stake could spend three times the cap, because the paper record counts $5 an entry. The window
caps and the 75% bar are unchanged. Worst replay window: -$43 (was -$33), inside the $50 daily stop.

## Dec 8: the comebacks share a real-money cap a window

09:12 UTC. At 08:42 UTC three comeback orders of $75.62, $75.62 and $50.35 went out in two seconds on a $205 balance
(none filled). Asked whether to cap the comeback and Hermes rules' real spend a window, the owner: "Yes".

`COMEBACK_WINDOW_SHARE` 0.5: comeback, comeback8 and Hermes's rule together may put half the balance into one window,
and never more than the daily loss stop (`comeback_window_room`). A stake larger than the room is shrunk to it.

The mirrored ideas' $15 cap was not used, because the replay says what it costs (`comeback_cap.js`, the three rules
with their Kelly stake and x3 / x5 turn signs, fixed $100 bank, fills at the ask):

| Cap a window | First half | Second half | Worst window |
|---|---|---|---|
| The whole balance (what ran before) | +$4,025 | +$5,455 | -$106 |
| 75% of the balance | +$3,018 | +$4,089 | -$80 |
| Half the balance (now) | +$1,905 | +$2,857 | -$53 |
| 25% | +$1,063 | +$1,514 | -$27 |
| 15%, about the mirrored ideas' $15 | +$655 | +$1,093 | -$16 |

The family won 50 of 195 windows on the first half and 30 of 103 on the second: it loses about three windows in four
and is paid by the rest, so every dollar a cap holds back comes off the profit in proportion. The cap buys a bounded
worst window, nothing else. These totals assume every order fills at the ask; the 08:42 orders show that at 10c to 29c
on a moving book many do not. Raise the share only with the daily stop in mind: above it a single window ends the day.

## Dec 8: the pullback reads its chance on the larger sigma

18:00 UTC. The owner: "look at our losses, you see how we are losing because the strike target is so close?" and
"avoid losses at all costs and just focus on smaller guaranteed wins ... eventually if it has high win rate, we can bet
more".

**What the losses were.** Since 23:00 UTC Dec 7 the real pullback lost five windows (06:45, 07:30, 11:00, 11:15 UTC
Dec 8 and 01:15 UTC): BTC sat 0.13% to 0.32% past the strike at entry, and the walk read 77% to 86% for every one of
them. Measured against the engine's sigma (the `vol_window` on status rows) they were only 0.2 to 0.6 sigmas past the
strike: about a 58% to 72% chance, with asks at 68c to 80c. The walk's sigma, 15 minutes of one-minute closes, ran low,
so the read was overconfident exactly when BTC was close to the strike for the volatility of the hour. Every winning
real pullback at 0.75 engine sigmas or more (04:34, 04:50 UTC Dec 8) won.

**What the market replay says** (status rows Nov 2 to Dec 8, 1,822 settled windows, leader at 55c to 89c with 5 to
14.5 minutes left, first quote per window in each bucket, $5 at the ask with the fee, halves split Nov 28):

| Engine sigmas past the strike | 55-64c | 65-74c | 75-80c | 81-89c |
|---|---|---|---|---|
| under 0.6, first / second half | -$235 / -$182 | -$155 / -$189 | -$58 / -$223 | -$33 / -$102 |
| 0.6 to 0.9 | +$25 / +$4 (thin) | +$8 / +$22 | -$75 / +$28 | -$103 / -$44 |
| 0.9 or more | thin | +$10 / +$10 | +$16 / +$2 | -$26 / +$3 |

Under 0.6 sigmas the leader lost in every price band on both halves: the ask charges for a lead the volatility does not
support. Distance in dollars alone does not separate them (0.40%+ leads still lost on the second half), because the
same 0.25% is a safe lead in a quiet hour and a coin flip in a busy one. On the current pullback (0.20% / 0.25% early,
30-minute average, 15-minute range), first entry a window: -$22 / -$28 / Dec 8 -$11 on 39 / 250 / 27 windows at 69% /
72% / 70% won; the trades under 0.6 sigmas lost on all three samples, and the 75% bar on the engine sigma (about 0.67
sigmas) kept 24 / 50 / 3 windows at 75% / 78% / 100% won, -$4 / +$1 / +$4.

**The chart and UP or DOWN.** At 9 to 10 minutes left the side BTC is on wins 58% under 0.3 sigmas, 71% at 0.3 to 0.6,
82% at 0.6 to 1 and 92% from 1, each within about 2 points of what the ask already charged. BTC on its side of the
30-minute average flipped sign between halves (74% vs 61% then 71% vs 76% at 0.3 to 0.6). The data predicts direction
only as well as the distance in sigmas does, and the market prices that; what it can do is say when not to bet.

**What changed.** The pullback's win chance (the 75% live bar, the EV check, the repeat and window-cap tiers, and the
x2 / x3 stake tiers) is the walk on the larger of its own sigma and the engine's (`cautious_sigma`); the paper record
still logs every entry. The owner kept the stake tiers ("the stake price being doubled or tripled is irrelevant to
increasing the win rate"); on the cautious read fewer entries reach 85%, so x3 is rarer. Expect about a third as many
pullback trades, winning about 75% to 80% at about 77c, near break-even per trade.

**The dip rule gets the same check.** Its one real loss (12:07 UTC Dec 8) bought NO at 75c with BTC 0.28 engine sigmas
under the strike. It now buys only when the walk on the engine sigma gives its side 75% or more (`dip_far_enough`);
on the replay the 65c to 80c leaders under 0.6 sigmas lost on both halves. Chart and the early favourite are already
paper, so their losses (-$14.12, -$8.05) are not repeated live.

## Dec 8: the sure idea, and the first comeback kept off real money far from the strike

18:12 UTC, the owner: "we need to take more trades that are guaranteed wins ... recognize pattern signals that lead to
losses and skip that trade all together ... time is on our side". Market replay (status rows Nov 2 to Dec 8, first
quote a window, $5 at the ask with the fee, halves split Nov 28, then Dec 8 alone):

| Entry | Won | P&L |
|---|---|---|
| Leader 93c-95c, 1.2+ engine sigmas, 2-14.5 min left (`sure`) | 94.5% of 420 / 96.1% of 255 / 3 of 3 | +$5.00 / +$23.04 / +$1.00 |
| Same at 1.5+ sigmas | 96.0% of 200 / 95.6% of 114 | +$16.41 / +$6.48 |
| Leader 92c-98c, 2-4 min left, under 1.2 sigmas | 93.9% / 95.3% | -$8.02 / +$11.78 |
| Trailing side 10c-29c, 0.6-0.9 sigmas behind | 21% / 20% | -$173 / -$246 |
| Trailing side 10c-29c, 0.9+ sigmas behind | 14% / 13% | -$433 / -$271 |
| Trailing side 10c-29c, under 0.3 sigmas | 29% / 33% | -$2 / +$168 |

**Sure.** A new idea, paper and live like pullback: one buy a window of the 93c-95c leader with BTC 1.2 engine
sigmas or more past the strike. Its live bar uses the replay's 95.5% (`SURE_P_WIN`), which also puts it on the x3
tier. It still loses about 1 in 25, and one x3 loss at 95c costs about 20 wins; that is the price of the volume.

**Comeback.** The first comeback rule's real buys with BTC 0.6 engine sigmas or more past the strike against it go
to paper (`COMEBACK_MAX_ENGINE_Z`): 1 of 17 won on paper, its one real one lost $22.89, and the market lost there on
both halves. comeback8 and Hermes are left alone: their paper record there (11 and 7 entries) is mostly one window.

## Dec 8: speed (rules on every tick, warm order connection)

18:42 UTC, the owner: analyze the chart "in real-time ... with the lowest ms". Measured on the VPS (read-only, Dec 8):
Kalshi API 4-5 ms a request on a kept connection, 50-57 ms on a new one; signal line to Kalshi's answer median 33 ms,
p90 51 ms, max 98 ms over 137 signals since Dec 7 (95 filled, 30 no fill, 15 `insufficient_balance`). The lag log
(1,806 moves of $15+ in a second) shows Kalshi's mid follows BTC by about 0.2c at every mark from 250 ms to 2 s, with
the book 0-2 ms old: there is no lag to trade, so speed buys no new edge.

What changed: every rule now re-checks on each Coinbase tick or Kalshi book change, at most every 100 ms
(`EVAL_MIN_GAP`); before, rules outside the last 90 s ran on a 500 ms timer, so a setup and the near-strike check could
be up to half a second old. The signing key is parsed once, a read every 15 s keeps a Kalshi connection open for the
next order (`KALSHI_WARM`), and `[LIVE ORDER]` and no-fill lines carry the order's round trip in ms.

## Dec 9: a $1,000 paper account while the real one is too low

04:38 UTC, the owner: "i dont have enough in my acccount to do live trades, but i still want you to do paper trades and
record them in CYAN", then "pretend like we are using real money with $1000 in the account instead of the usual $100".
While no real order can go out (paper mode, or a live account under `MIN_LIVE_BALANCE`), `mirror_live` and
`comeback_rule_live` trade a simulated account instead of returning: the same gates (75% read, edge after the fee,
never against the window's side), the same tiers, form, window caps and comeback caps, sized on `sim_balance` (start
`SIM_BANKROLL_DOLLARS`, default 1000, plus settled P&L less open cost) with a daily stop of `SIM_DAILY_LOSS_LIMIT_DOLLARS`
(default 300, the live $30 scaled up). Its trades are paper rows (source "shadow", client order id `sim-`, title
`(sim: rule)`), so the live ledger, both stops, the tuner's own per-rule paper records and the reconcile never see them.
Once the account is funded real orders take over and the simulated account stops. `SIM_BANKROLL_DOLLARS=0` turns it
off. The HUD ledger shows these trades in cyan with the paper balance.

05:00 UTC, the owner: "run both, LIVE and Paper Trades but use the same rules". The simulated account now trades every
window beside the real one, not only while the account is too low: each live leg runs twice, once for real (live and
funded) and once on the simulated account, each with its own window side and caps.

## Dec 9: the gap rule, and every rule to paper

06:58 UTC, the owner asked for an UP or DOWN call in every window, scored whether or not the bot bets. The HUD's "Up or
down calls" section scores the bot's `model_prob` from its heartbeats each minute from 14 to 5 minutes left. On 388
windows it was right 56% at 14 minutes, 69% at 10, 79% at 5, the same as Kalshi's favourite, and it agreed with the
favourite on 99.7% of calls: the bot's model is the market's price.

A chart-only model (no Kalshi price in it: distance to the strike in one-hour and fifteen-minute sigmas, 1/3/5/15
minute moves in sigmas, the volatility ratio; logistic, no intercept) was fit on 1,793 windows Nov 2 to Dec 9 from the
bot's heartbeats, each half scored on the other. It calls direction no better than the market (70.4% against 70.2%),
but buying the side it rates 8c or more above the ask plus fee, once a window with 14 to 5 minutes left, filled 30 s
late and 1c worse, returned +9.4% on 108 trades (Dec) and +7.8% on 307 (Nov). Sides at 50c or more: about 74% won,
about +5%; under 30c: 25% won, +34%. Report and scripts in the project files (kalshirust/chart-model-dec9).

07:46 UTC, the owner: "bet only on those gaps and skip everything else"; 07:56 UTC: "do what is best, yes" to paper
trading the gap rule on favourites 50c+ and moving the live rules to paper (real balance $20, live rules net losers
since Dec 8). `GAP_*` in `src/main.rs`, rule "gap", simulated account only; heartbeats carry `chart_prob`, which the
HUD scores in a "Chart model" column. Live rules go to paper by `LIVE_TRADING=false` on the VPS. Bar for real money:
150 settled gap trades above break-even.

07:58 UTC, the owner: "bet 20% of the maximum value in the paper trade account" and "no cap on trades per window" when
the chart says it will win. Each gap entry stakes 20% of the simulated balance at that moment (cash after open trades),
buys again on the same side every 30 s while the gap holds, and is not held by the simulated daily stop. Other paper
rules keep their sizes and caps.

## Dec 9: the first paper day, and the gap rule cut back

The $1,000 paper account ended the day at $28.24 (peak $2,288 at 12:30 UTC). The gap rule lost $958.93 on 59 buys in
21 windows (12 windows won); sure 13 of 15 for -$18.76, hermes 1 of 4 -$3.37, pullback 6 of 7 +$8.46, late 1 of 1.
Buys every 30 s at 20% of what was left put about 60% of the account on single windows (12:45-13:00 UTC -$1,371).
Even at equal stakes the gap buys returned -17%.

Replaying the gap model on 1,861 windows (Nov 2-Dec 9 heartbeats; the replay matches the live chart_prob, r = 0.997):
one bet a window returned +14% in November and -6% Dec 1-8; skipping the first 3 minutes and BTC within $50 of the
strike did not rescue December. Where the model and Kalshi's mid differed by 8-12c, the result landed about halfway
in December (model 56%, market 47%, actual 52%) and nearer the model in November. On Dec 9 the live picks were rated
76% and won 58%.

Owner: "fix all of these", then "remove the rules that failed", "do whatever is best". Paper account only:
- Simulated account restarts at $1,000 from Dec 10 00:00 UTC (`SIM_START_TS`, HUD `PAPER_START`).
- Gap: one $10 bet a window, 5 to 12 minutes left, BTC $50+ from the strike, model pulled halfway to the market's mid
  before the 8c test (`GAP_MARKET_WEIGHT`). Expect a bet or two a week; in the replay this setting made 5 bets in 5 weeks, all won, too few to prove anything.
- Sure off the simulated account (`SIM_DROPPED_RULES`): a 93-95c buy needs about 94% and its records are 13/15 and
  22/25, both losing.
- Kept: hermes (+$232.87 on 63 paper buys since Dec 7, the best record), comeback8 (+$378.17 on 104), pullback (70% won
  but -6.4% on 227 paper buys, +0.8% on 64 live: not strong enough to raise), late (14 of 14 live, +$6.74).

Follow-up the same evening (owner: "start it back from 1000 right now. fix sure so it wins 95%"): the reset moved to
Dec 9 23:15 UTC, and sure is back on the paper account at 2.0 engine sigmas past the strike (was 1.2). Heartbeat
replay, first 93-95c leader quote a window: 1.2 sigmas 93.8% / 94.5% won; 2.0 sigmas 96.1% of 76 (+1.4%) to Nov 27,
42 of 42 (+5.4%) after. Fewer sure bets, about 3 a day.

Then "hone every rule" ("maximizing wins and minimizing losses"). Only cuts that held on both halves of the $5 paper
records (Dec 5-9, split at Dec 8 12:00 UTC) went in, on the simulated account: pullback only with 10 minutes or less
left (10+ minutes lost on both halves, 104 buys, -$91), comeback8 only in the last 5 minutes (made money on both
halves; 5-10 minutes swung from +554% to -90%). Hermes and late had no slice that held and are unchanged; the $5 paper
records keep running unfiltered so the cuts can be checked.

Dec 9 23:10 UTC, owner: "go live with real cash, but still keep track of our $1000 paper trades separately". The real
leg now takes the same cuts as the paper account: pullback in the last 10 minutes, comeback8 back live in the last 5
minutes, sure at 2.0 sigmas; hermes and late live as before; the first comeback stays off. The gap rule stays on the
paper account only (it lost money Dec 1-8 in every setting replayed). LIVE_TRADING=true is set on the VPS.

## Dec 9, late: nothing the bot sees beats Kalshi's price; logging order flow

23:16 UTC, the owner: "improve the bots ability to determine if it will be up or down". Walk-forward by day (each day
predicted by a model fit only on earlier days; 16 days, 1,240 windows, calls 14 to 5 minutes left): Kalshi's mid alone
72.4% right, log loss 0.5240. The price recalibrated, plus chart features, plus lag and momentum (its own 30 and 60 s
change, BTC's 30 s move, the walk against the price), and gradient boosting with time left, distance and hour all scored
the same or worse (0.525 to 0.537). In the last 90 s the settlement engine also lost to the price. The market is
calibrated by price and time in both November and December. Report in the project files (kalshirust/predictor-dec9).

23:19 UTC, the owner chose to log new data. Each heartbeat now carries `features`: Coinbase taker flow over 30, 60 and
300 s (from the ticker channel's maker side and size), Coinbase top-of-book imbalance, and Kalshi contracts within 5c
of each side's best bid. No rule reads them; they are tested against the price after a few days.

23:25 UTC, the owner: "we need to add more data like VOLUME and buying and selling pressure". Kalshi settles these
markets on CF Benchmarks' BRTI, the 60 one-second prints of the last minute averaged; BRTI is built from several US
exchanges' order books (Coinbase, Kraken, Bitstamp, Gemini, LMAX, Bullish, Crypto.com). `src/ext.rs` adds Kraken and
Bitstamp taker flow and last price, and the Hyperliquid BTC perpetual's taker flow, funding, open interest (and its
5-minute change) and mark against oracle, to each heartbeat's `features`. Each feed reconnects on its own; none is
read by a rule.

## Dec 10: sure's 96-97c tier

Owner chose "Yes, add it live". Heartbeat replay (Nov 2-Dec 9, first qualifying quote a window, at the ask with the
fee), comparing the distance to the strike against 15-minute, one-hour and the larger of the two volatilities: at
2.0 sigmas on the larger, 96-97c leaders won 99 of 99 (+3.3%) to Nov 27 and 67 of 67 (+3.1%) after. Today's 93-95c
tier on 15-minute volatility won 116 of 119. Thresholds over 2.0 leave a handful of bets; 1.5 wins about 95%, near
break-even. Strike crosses so far added about one point of win rate, not built. Under 93c too few bets to judge.
The top tier's live win chance is set at 0.99 (break-even about 97.2% at 97c); one loss costs about 30 wins.

## Dec 10: one row per second of every feed

Owner, after moving the database to Pro: "utilize the most amount of real-time bitcoin chart pattern data". Logging
only, no rule reads it. Added Gemini (another BRTI exchange) and Kalshi's own trade tape for the window (contracts
bought on YES vs NO, `kalshi_*` in `features`). Every second the bot writes one row to `kalshirust_ticks_1s`: the
window's quote, strike and seconds left, the BRTI print, Coinbase price, taker flow and top-of-book imbalance, each
outside venue's price and flow in that second, and the perpetual's mark, oracle, funding and open interest. Rows go
in 15-second batches (duplicate seconds skipped), and rows older than 60 days are deleted hourly: about 86,400 rows
and 15-20 MB a day. Not stored: every raw trade and full order books (hundreds of MB a day for data the per-second
sums already hold), paid liquidation and CME futures feeds, and Binance/Bybit/OKX (they block US connections).

Dec 10 01:18 UTC, owner: "skipping UTC hours 0 to 17, why? remove this". The early favourite (paper only) no longer
skips any hour, and the bot ignores the tuner's fav_skip_hours (the Dec 8 hour-of-day study found no hour that held).
The comeback family's quiet hours (22-01 UTC) are separate and unchanged.

## Dec 10 17:22 UTC: comeback8 back to paper only

Owner: "move comeback8 to paper trades". Since going live at Dec 9 23:15 UTC comeback8 lost both real bets
(-$4.80 and -$3.82); it wins about 28% of the time by design, against the goal of maximum wins and minimum losses.
COMEBACK8_LIVE is false: no real comeback8 orders. The $1,000 paper account still trades it in the last 5 minutes,
so its record keeps building. Real money stays on pullback (last 10 min), sure, late and Hermes's rule.

## Dec 10 17:49 UTC: sharp rise back, paper only

Owner: "reinclude sharp rise". Off since Dec 5 (least profitable of the three live rules then: 48 replay trades,
70.8% wins, about $0.55 a day). With SHARP_RISE_LIVE false it now trades the $1,000 paper account with every check
the live rule had (25c+ rise in 60 s into 30-49c or 66-82c, checks at 5, 4, 3 and 1 min left, hour trend agrees and
under 0.4%, price not falling, one trade a window), staked as the live rule would be on the paper balance. It skips
the tuner's sharp switch so the paper record builds. Real money needs the owner's OK and SHARP_RISE_LIVE true.

## Dec 10 18:40 UTC: one side a window, for every rule

Owner: "my bot shouldn't be able to bet UP and DOWN in the same window, we should pick one and stick with the first
read signal". In the 18:15-18:30 UTC window the paper account bought pullback YES at 86c (+$2.23) and then comeback8
NO at 23c (-$5.10): the comeback rules were allowed to buy against a side another rule held (the reversal they were
built for), and the gap and sharp paper legs never checked the side. Now `enter` (real money) and `sim_record`
(the $1,000 paper account) refuse any trade against the side of the window's first bot trade on that account. Hand
bets and the rules' own research records (shadow-) don't set the side.

## Dec 10: Coinbase order book and every trade

Owner: "maximize how fast it can transmit data from coinbase bitcoin charts and the volume of orders in real time".
Logging only. A second Coinbase connection reads `level2_batch` (the full order book, public) and `matches` (every
trade; the ticker channel batches trades under load, so its volume runs short). Each second's row adds the matches
price and taker flow (`cbm_*`), trade count, high, low and largest trade, the spread, and BTC resting on each side
within 10, 25 and 50 basis points of the mid; heartbeats get the same depth and imbalance (`cb_imb10/25/50`) and
`cbm_net/vol` over 60 and 300 s. Same one row per second, now sent in 30-second batches (half the requests); the
database jam of Dec 10 06:28-17:07 UTC came from the Small compute's disk-burst limit, and on Medium the per-second
inserts are about 13% of write volume.

## Dec 10: order flow imbalance, outside books, Kalshi book, ETH

Owner "yes" to the next four signals. Logging only. `cb_ofi`: Coinbase top-of-book order flow imbalance per second
(Cont, Kukanov and Stoikov 2014: bids added or bid price up minus asks added or ask price down, in BTC; heartbeats
carry 10/60/300 s sums). Kraken (v2 `book`, depth 100) and Bitstamp (`order_book_btcusd`, top 100) books: BTC
within 10/25/50 bps of the mid each second, `{venue}_imb25` on heartbeats. Kalshi's book each second: YES and NO bid
contracts at the top level and within 5c (`k_yes_top`, `k_no_top`, `k_yes_depth5`, `k_no_depth5`). ETH-USD trades
from the same Coinbase connection (`eth_px`, `eth_net`, `eth_vol`), to test whether ETH leads BTC.

## Dec 10: the self-learning up/down model (paper)

Owner: "i want it to start placing paper bets already... build the model so it learns every second and improves its
own ability to predict up or down". `src/online.rs`: logistic, P(up) = sigmoid(w0 logit(mid) + sum w_i x_i), starting
at w0 = 1 and the rest 0, so it begins as Kalshi's price. Inputs each second: Coinbase book imbalance at 10/25/50 bps,
Kraken and Bitstamp imbalance at 25 bps, Coinbase order flow imbalance over 10 and 60 s, taker flow over 60 s on
Coinbase (also 300 s), Kraken, Bitstamp, Gemini, Hyperliquid, Kalshi and ETH, Kalshi's book within 5c, the perpetual's
premium. It keeps every second from 14 to 1 minutes left; at the settle (BRTI 60 s average against the strike) it
first scores them, model against market, then takes one gradient step on their mean (rate 0.1), pulled 5% toward the
market each window, weights clipped to +-3. One window is one outcome whatever its seconds, so it cannot learn the
noise of single seconds. `learner.json` holds the weights and its out-of-sample record; `[LEARN]` lines and a
`learn` row every fourth window report windows learned, accuracy and log loss per second against the market's, and the
three biggest weights. Rule "learn", simulated account only: once a window, 12 to 2 minutes left, a side at 20-90c it
rates 5c or more over ask plus fee, $10 flat, one side per window. It bets only once learning moves it off the price.
Same day, owner: "buy it at the right moment that gives us the most profit per trade and make multiple trades per
window when it is really sure". The learning model may now buy the same side up to three times a window, $10 each:
the first time its edge over ask plus fee reaches 5c, then again only when its edge beats every earlier buy's by 3c
more and 30 s or more have passed, so each extra buy is at a better moment than the one before. No balance-sized
rebuys (the Dec 9 paper loss).

## Dec 10 21:00 UTC: Hermes's loss review, and skips for the paper account

Owner: "have Hermes study why a trade loses and to correct the losses and turn them into wins". Supabase now keeps a
review of every settled bot trade (`kalshirust_trade_reviews`, migration `20261210210000`, filled incrementally by
`kalshirust_review_refresh()` when `/api/kalshirust/reviews` is read): the chart at entry (distance in % and in the
engine's sigmas, 60/180/300 s moves, 15-minute range position, Coinbase taker flow and books, Kalshi depth), what BTC did
afterwards (when it first went the wrong way, strike crossings, worst distance) and a cause for each loss. Hermes reads it
with `ssh kalshi-bot losses` and proposes skips with `ssh kalshi-bot skip`; `research/learn/skip.js` accepts a skip only
when the trades it covers lost money a trade on the earlier and the later days (20+ each), did worse a dollar staked than
the trades kept, still lose 15% either side of the threshold and did not make money in the last 3 days. Accepted skips go
to `/var/lib/kalshirust-hermes/skips.json`; `sim_record` reads it and skips matching entries on the $1,000 paper account
only, and the HUD's Hermes section shows each new set. Real money does not read it.

First review (1,811 trades Dec 5-10): 381 of 418 leader losses were bought under 0.6 sigma. Leader entries under 0.6
sigma won 66% / 68% and lost 6.0% / 4.7% a trade (before / from Dec 8); above 0.6 sigma they won 91% / 85% and were within
2% of break-even. The gate accepts "skip leaders under 0.6 sigma" on that record and rejects 0.3 (half 1 no worse than the
kept trades). Losses at 2+ sigma that reverse with minutes left had no entry field that separated them; they are counted
as chance until one does. Comeback losses are the design (about 1 win in 4).

Data note: the Coinbase ticker-channel flow (`cb_net*` since Dec 9) has its sign flipped (the ticker's `side` is the taker's,
not the maker's); `cbm_net*` (matches channel) is right. vol.rs was fixed the same evening (b81fff7). Reviews use `cbm_net60`, or `-cb_net60` on heartbeats from before it existed; the bot uses `cbm_net60`, or `cb_net60` after the fix.

## Dec 10 22:19 UTC: comeback8 removed, sharp rise drops its 30-49c band

Owner: "keep sharp rise but improve it and remove comeback8 altogether".

- comeback8: COMEBACK8_ON false. No real, paper-account or research (shadow) entries. Its 14-day paper record was 29 of
  137 wins (21%, -$67), 0 of 7 on the paper account Dec 10, every entry within 0.35 sigmas of the strike.
- Sharp rise (still paper only): replayed on the status heartbeats for every window Nov 2 to Dec 10 (first check at
  5, 4, 3, 1 min left with a 25c+ move of the YES mid over ~60 s, without the hour-trend and falling-price checks, so
  a superset of what the bot takes). 30-49c: 20 of 54 won, -$41 at $5, losing in Nov 2-19, Nov 20-Dec 4 and Dec 5-10.
  66-82c: 171 of 213 (80%), +$70, positive in all three periods. Both Dec 10 paper losses were 47c and 41c. The 30-49c
  band is dropped. A distance floor was tested and not added: 66-82c entries within 0.3 sigmas won 43 of 55 (+$20).

## Dec 11 23:00 UTC: paper Hermes and sharp rise narrowed

Owner: "fix sim hermes and sim sharp-rise slot so they perform better with more profit and less losses".

- Sharp rise (paper only) is down to 66-72c. Same heartbeat replay as Dec 10: 66-72c won 65 of 78 (83%, +$73 at $5),
  positive in every period (Nov 2-19, Nov 20-Dec 4, Dec 5-10) and at every check. 73-82c won 115 of 146 (79%), +$4,
  flat or losing after Nov 19. The band was picked on the same data it was scored on, so expect less.
- Hermes on the $1,000 paper account now buys only at 24c or less with 200 s or more left (`hermes_sim_ok`). From its
  147 research buys Dec 7-11: kept 17 of 55 won, +$164 (+77% then -12% of the stake by half); cut 15 of 92, -$253
  (-15% then -65%). 25c+ and under 200 s left each lost in both halves. Hermes's research record and its real-money
  leg are unchanged. Since the 05:00 UTC reset its paper trades were 2 of 10, -$4.51; 6 of its 8 losses fail the new check.

## Dec 11 23:20 UTC: pullback needs 1 engine sigma; the other rules checked

Owner: "Optimize all of our rules based on the gathered data so we are more accurate with predicting up or down".
Market replay of the leader at 10, 7, 5, 3 and 1.5 min left on every window Nov 2 to Dec 11, by price and engine sigmas
past the strike, scored per contract after the fee in three periods (Nov 2-19, Nov 20-Dec 4, Dec 5-11):

- 80-87c under 1 sigma lost in all three (-1 to -8c); 1 to 1.5 sigmas made +3, +9, +14c. 60-79c under 0.6 sigmas lost
  in all three. Pullback (real and paper legs) now needs PULLBACK_MIN_ENGINE_Z = 1.0; its research record keeps every
  entry. Its own buys agreed: under 0.6 sigmas -26% of the stake, 0.6-1 -4%, 1+ +16% (96% won).
- Sure as built holds up: 93-95c at 1.5+ sigmas and 96-98c at 2+ were positive in every period. Unchanged.
- Late: 15 of 15 real wins. Unchanged.
- Gap (paper): no cut was positive in every period (see Dec 9). Unchanged.
- learn belongs to the predictions thread; Hermes and sharp rise were narrowed earlier today.

## Dec 11 23:25 UTC: paper account $10,000, $100 a paper buy

Owner: "Change our paper bets from $5 to $100 each time and change our balance from 1000 to 10,000". SIM_BANKROLL_DEFAULT
10,000, SIM_STAKE_DOLLARS 100 for every paper-account buy (every rule, every stake tier, gap's and learn's fixed stakes
too), sim daily stop 3,000. HUD PAPER_BANKROLL_CENTS 1,000,000. Real-money stakes and the rules' research records unchanged.

## Dec 12 02:35 UTC: paper Hermes only at 15-19c, 0.3-0.6 sigmas

Owner: "test the Hermes on paper and adjust and optimize it". Hermes's "chart gives it" estimate was not calibrated: 173
settled buys, 32% estimated, 22% won; the 40%+ estimates won 19%. Market replay of the trailing side at 10-29c with 3-6
min left found one cell ahead after the fee in all three periods: 15-19c at 0.3-0.6 engine sigmas (+2.6, +5.0, +7.2c a
contract). Hermes's own buys there: 8 of 20 won (+96% of the stake); the rest 27 of 149. The paper account's Hermes
now buys only there (and with 200 s+ left). Real-money Hermes and its research record are unchanged. Paper/HUD reset
to 02:45 UTC with the restart.

Dec 12 03:04 UTC: the owner chose "Same rule for real money", so real-money Hermes also buys only at 15-19c and 0.3-0.6 sigmas with 200 s+ left.

## Dec 12: no entries near the strike with time left

Owner "Yes" to skipping paper entries within $25 of the strike with more than 5 minutes left, then "Apply those rules
to Live as well". Dec 10-12 (182 windows, 30 s marks): within $25 of the strike Kalshi's price called the side right
59% of the time and the learning model 56%; none of the logged order-flow data predicted it better. Checked in
`sim_record` (paper), `enter` and `rest_fav` (real money); hand orders from the HUD are not touched. Over the last
10 days no real-money bot trade was placed in that zone (11 hand orders were, all lost, -$50.57).

## Dec 12: paper rule "final", the last 45 seconds

Owner chose "Yes, paper only". Kalshi settles on the average of the last 60 one-second BRTI prints, so with 30 s left
half of it is known: over 188 windows (Dec 10-12) the settlement engine's projection was off by a median $1.10 at 30 s
and $0.10 at 10 s, against $8 at one minute and $45 at ten. In the 21 windows that settled within $10 of the strike
its side won 90% at 30-45 s left and 100% at 10 s, Kalshi's favourite 81%. Rule "final", simulated account only,
once a window, 10 to 45 s left: buy the side the projection is on when it is $2 or more past the strike, that side
asks 90c or less, and the engine's chance beats ask plus fee by 5c. Small sample; real fills at the end are the test.

## Dec 13 02:40 UTC: main synced with the running build; late paper only

The VPS had run a main.rs that was not on GitHub since Dec 12 22:17 UTC (built from the owner's PC copy): real-money
learn at $5 (one filled buy a window, 2-12 min left, 20-90c, 5c+ model edge, BTC $30+ from the strike), the $30
strike filter on paper learn too, and a once-a-window $5 real "rebuy" of the held side after a 15c drop and 2c bounce
(exempt from the near-strike skip). That file is now committed as is. Owner Dec 13 02:26 UTC: "they were all wins,
keep it live" (learn: 10 of 10 real, +$12.07).

Late: owner "keep it paper until it wins at least 75%". LATE_LIVE false. Its Dec 12 22:56 UTC real buy at 73-74c read
99% on its walk sigma while the market said 73%; BTC fell $61 in 3 minutes (-$15.07). Bar: 20+ paper-account late
trades from the next restart with 75%+ won.

## Dec 13 03:10 UTC: real-money bets $20 flat

Owner: "raise my bets to $20". `enter` sizes every real-money bot order at LIVE_STAKE_DOLLARS = 20, capped at the
balance, for every rule (learn and rebuy, pullback, sure, Hermes); the x2/x3 tiers and the 15%-of-balance share no
longer change a real order. The window caps still count the smaller pre-flat stakes, so a busy window can hold more than
before: learn 1 + rebuy 1 + pullback 3 (6 from an 85% read) + sure 1 + Hermes 1. Paper stays at $100 flat.

## Dec 13: real money = $20 on the profitable, high-win rules only
Owner 03:09 UTC: "Go live and raise bets to $20 with All of the rules that are profitable and have a high win percentage".
Records since Dec 9 23:15 UTC: learn real 11/11 +$12.63, paper 46 at 76% +$502; pullback paper 3/3, research 32 at 91%;
sure real 1/1, paper 8/8, research 8/8. Real money: learn (+ its rebuy), pullback, sure at $20 flat (LIVE_STAKE_DOLLARS).
Hermes real leg off (HERMES_REAL false: paper 18% -$110, research 19% -$259). Late stays paper until 20+ paper trades at 75%.
Sharp rise, gap, final stay paper (too few trades). $100 total stop unchanged, no daily stop.

## Dec 13: gap and the learning model's first two buys on real money
Owner 03:18 UTC: "we won 3 times sim gap sim 1 sim 2 should all be live so we can win live". Real account now takes the
learning model's buys 1 and 2 (buy 2 same side, 3c more edge, 30 s later, as on paper) and gap's one buy a window, $20 each
(GAP_LIVE, LEARN_LIVE_MAX_BUYS). They count apart from BETS_PER_WINDOW. Paper since Dec 9 23:15 UTC: learn buy 1 36/46
(+21%), buy 2 2/3, gap 6/8 (+32%). Gap lost $959 on Dec 9 before it was cut to one buy a window.

## Dec 13: no 60-69c favourites with 3-7 minutes left

Owner chose "Yes, paper and real money". Favourite bought at the ask, Nov 2-Dec 13 (events + archive), at 12, 10, 8,
6 and 4 minutes left in 5c bands, three periods: early favourite buys lose 1-4c a dollar after fees on average and no
time and price cell is positive in all three periods more often than chance. 60-69c with 3 to 7 minutes left lost in
each period (-6.3c, -3.9c, -0.4c a dollar, 1,095 windows). `mid_band_skip` in sim_record, enter and rest_fav.
Same day, owner: "remove the last 45 seconds rule". The paper rule "final" is gone (it had not traded since Dec 12
21:00 UTC).

## Dec 13: news calendar and Deribit volatility (paper trial)

Owner "yes" to adding a free economic calendar and Deribit implied volatility on paper. `ext.rs` reads Deribit's BTC
DVOL (30-day implied volatility, annualised) once a minute and the weekly calendar's US high-impact releases (Fed,
inflation, jobs) every 30 minutes. Logged as `dvol` and `news_next_secs` on heartbeats and in `kalshirust_ticks_1s`.
Paper account only: `sim_record` sits out a window when a release lands in it or within 2 minutes before it opens.
Real-money entries do not read either. To be tested against Kalshi's price with the other feeds.

## Dec 13: real-money bets back to $5 flat

Owner: "put the bets back on $5". LIVE_STAKE_DOLLARS is 5 (was 20 since 03:10 UTC), so every real-money bot order, on
every rule that goes through `live_flat_stake` (learn and its rebuy, gap, sharp rise, pullback, sure), is $5 capped at
the balance. No rule, switch, cap or stop changed. Paper stays at $100 flat. The Buy buttons on the HUD are the owner's
own bets and keep their $5, $10 and $20 sizes.

## Dec 13: learning model skips buys under 0.3 sigma from the strike
Owner 10:55 UTC: "if these sorts of bets are the ones that keep losing, remove them". Paper first buys Dec 11-13: under 0.3
engine sigmas won 25/38 (66%, +7% on stake); 0.3+ won 29/32 (91%, +20%). LEARN_MIN_ENGINE_Z 0.3 on every learn buy, paper
and real (rebuy unchanged). Trigger: 10:18 UTC paper buy at 65c, BTC +$30 (0.24 sigma), lost $101.89. Small sample.

## Dec 13 20:11 UTC: learning model line raised to 0.45 sigma
Owner asked what causes the losses ("minimize losses at all costs"). All 10 paper losses since 08:15 UTC were learn buys at
63-77c, 0.3-0.7 sigma. Learn Dec 11-13 at 0.30-0.45: 22/30 (+$17 at $100); 0.45-0.6: 15/17 (+$164); 0.6+: 16/18 (+$262).
Owner chose 0.45 on a card (losses 12 -> 4, +$426 vs +$443). Paper and real. Mostly one day of data.

## Dec 14: fewer lopsided losses
Owner 12:06 UTC: "We can't risk losing $100 to make $15 unless it's guaranteed, fix our rules so we have less losses".
Paper Dec 11-14 by price: learn (0.45+ sigma) 80-89c won 17/20, break-even (-$2 at $100); 70-79c 22/28 +$206. Sure 93-97c at
2+ sigma 16/16 (kept: the near-guaranteed case). Changes: LEARN_MAX_PRICE 0.79 (paper and real); REBUY_ON false (0/4 real,
-$19); SHARP_REAL false (1/3 paper since Dec 11; sharp stays on paper). Late, Hermes still paper only.

## Dec 14: paper combos across every 15-minute crypto and metals market (combo.rs)
Owner 22:07 UTC: $5 combos every window for BTC+ETH, all 10, and as many legs as possible, measuring BTC ETH SOL XRP DOGE
BNB HYPE ZEC NEAR gold silver copper platinum, goal 10/10; 22:09 UTC: "run them on paper first before going live with it".
Study first (project files kalshirust/combos-dec14): each leg's favourite wins about as often as its price; BTC/ETH 15-min
moves correlate 0.90, so same-direction combos win more often than the legs multiplied (80% vs 70c at 5 min). Edge exists
only if Kalshi's makers price legs as independent. Built: every 2 s each 15-minute series' open window is read
(kalshirust_markets_2s); 120 s before the close (COMBO_DECIDE_SECS) every leg's favourite is taken and four paper combos are
recorded: btc_eth, top10, all, max (legs at 90c+ mid, COMBO_MAX_P). Each is priced by a real request for quote that is never accepted
(create combo market, RFQ for $5, best NO bid -> YES price, delete); with no quote the price is the legs' asks multiplied
(priced_by "legs"). Results in kalshirust_combos once every leg settles. No order path exists; COMBO_PAPER=false turns it off.

## Dec 14: real-money bets back to $20
Owner 22:39 UTC: "up the stakes on the btc 15 min window to $20 bets". LIVE_STAKE_DOLLARS 20 (capped at the balance).
Real rules: learning model (0.45+ sigma, 79c max), gap, pullback, sure. Rebuy off; sharp, late, Hermes paper only.
## Dec 14 (later): combo sets the owner named, picks ranked, real money on one 7-leg combo
- Owner, 12:34-12:46 PM HST: best 8 crypto / crypto+commodities, BTC + GOLD, ETH + BTC, GOLD + SILVER, ETH + DOGE + BNB,
  an 8-leg ETH SOL XRP DOGE BNB HYPE ZEC + "another one we can guess right" (no BTC), oil tracked only; then
  "only bet real money on 7 legs ETH, SOL, XRP, DOGE, BNB, HYPE, ZEC".
- Every market's favourite each window goes to `kalshirust_combo_picks`; 7 days of past windows are backfilled at startup
  from Kalshi's one-minute candles. Markets rank by (right + 1) / (windows + 2) over 7 days (view kalshirust_combo_pick_stats).
- Combos: alt7 (REAL MONEY, $5), alt8 (alt7 + easiest other market, not BTC or oil), btc_eth, gold_silver, eth_doge_bnb,
  btc_gold, best8_mixed, max. Retired: all, top10, metals_oil.
- Real money accepts the cheapest maker quote only when its YES price is 2c or more under the least likely leg's chance
  (the combo can't be likelier than that leg), at most 97c; COMBO_LIVE_DAILY_STOP_DOLLARS (25) of losses plus open stakes
  per Hawaii day. accepted_side "no" takes the maker's NO bid (buy YES), per Kalshi FIX ("BUY accepts the maker's NO
  quote"); the position is read back and a NO position stops real-money combos (COMBO_ACCEPT_SIDE to flip).
- Collections with size_max 0 have no leg limit (was read as 0 legs). One-sided books 5c from $0/$1 count as decided legs.
- 23:24 UTC, owner: "have the bot decide when to buy the 8 leg combo for the most profit". The real-money best 8 now
  asks makers at 10, 8, 6 and 4 minutes left and at the 2-minute decision, and buys the first quote at or under
  min(estimated chance / 1.10, least likely leg - 2c, 97c). Estimated chance = legs' chances multiplied x (1 + half the
  measured lift), lift = all-8-right / mid product by minute (2.25 at 10 min, 1.46 at 6, 1.11 at 2; 664 windows,
  research/combo_timing.py), never above the least likely leg. One real buy per window. Paper combos no longer ask for
  quotes (COMBO_QUOTE_PAPER=true to restore) so the checks fit Kalshi's 5,000 combo markets a week.
- Paper account, HUD and combo tables count from 23:45 UTC Dec 14 (owner: "clear all tables to start from scratch").
  Picks history (the ranking) is kept.

## Dec 15: learning model buys favourites only

Owner: "Remove the underdog". LEARN_MIN_PRICE 0.20 -> 0.50, so learn buys (paper and real) and rebuys take only the
side asking 50-79c. Underdog learn buys Dec 11-14 won 3 of 12 on paper (-26% on stake) and 3 of 9 real (-54%); the
$30 / 0.45 sigma filters meant they were only bought with BTC far behind the strike.
- Dec 15 01:02-01:16 UTC: real-money combo = big5 (BTC ETH SOL XRP DOGE), the only 15-minute set a Kalshi maker has
  priced (one trade, 248 @ 1.5c). Owner: "we want to make sure we win every time 5/5": real money only when every leg's
  favourite is 85%+ (COMBO_LIVE_MIN_LEG_P); 7 days at 2 min left: all 5 landed 250 of 266 such windows (94%) at ~93c
  legs price, vs 448 of 674 (66%) at 63c unfiltered. Edge asked 3% (COMBO_LIVE_MIN_EDGE). Paper adds big3 (BTC SOL XRP),
  big4 (no BTC) and btc_eth_metals (BTC ETH GOLD SILVER PLATINUM).
- 01:22 UTC owner: "make the filter actually 80%": COMBO_LIVE_MIN_LEG_P 0.80 (298 windows, 91.6% all 5, legs 90.8c).
- 01:23 UTC owner: "go live on this 5 leg combo for $20 a bet and stay live with BTC 15 minute windows for $5": COMBO_LIVE_STAKE_DOLLARS 20 (paper combos stay $5). Daily combo stop stays $25 (one $20 loss ends real combos for the Hawaii day).
- 01:26 UTC owner: "change the 5 coin combo bet to $5 a bet": COMBO_LIVE_STAKE_DOLLARS default 5.

## Dec 15: real money on the learning model only
Owner 01:36 UTC: "let's only keep the learning model, remove gap, and remove sure... preventing losses is more important than
large gains". REAL_RULES = ["learn"], checked in enter(): gap, sure, pullback and every other rule are off real money. Paper
legs unchanged pending the owner's word on paper. Real-money combos (separate path) unaffected.
- 01:55 UTC Dec 15: combo quote check was always refused by Kalshi (403, needs a user filter) and the bot logged "no maker quoted" anyway. Fixed: rfq_user_filter=self, failed checks now noted. Found by read-only check; makers fill 15-min crypto combos in the last ~30 s (median 18 s left) at ~60c.
- 02:03 UTC Dec 15 owner chose "Yes, wait until 20 s left": last real-money combo try at 60 s left keeps the request open (checks every 1 s) until 20 s before close (COMBO_LATE_SECS 60, COMBO_LATE_UNTIL_SECS 20); 80% legs + price cap unchanged.

## Dec 15: real BTC bets $10
Owner 05:08 UTC: "Make each bet $10 on the 15 minute Bitcoin window". LIVE_STAKE_DOLLARS 10 (learning model only, capped at
balance). Combo stakes and paper $100 unchanged.
- 05:35 UTC Dec 15: first real combo (05:30 window) bought at 41.4c while legs said 92.8c; XRP flipped, -$5. Owner: "do whatever is best for most profit and accurate wins with no losses". Added last check before accepting: re-read legs; every leg still our side and 80%+, quote under the cap from fresh legs, and not under 80% of fresh legs ask product (COMBO_LIVE_FLOOR 0.80).

## Dec 15 05:42 UTC: real BTC bets $20
Owner: "set bet to $20 for btc 15 min". LIVE_STAKE_DOLLARS 20 (learning model only, capped at balance).

## Dec 15: the learn loop had been crashing since Dec 10

`research/learn/learn.js` (every 15 minutes on the VPS) last wrote REPORT.md on Dec 10 01:37 UTC: `coverage()` in
`backtest.js` spread every quote timestamp into `Math.min`/`Math.max`, which overflows the call stack once the quote
file is large enough (495 crashes logged). It now loops. Hermes's reports used 5-day-old rule scores in the meantime.

Same day, memory: the first run after the fix peaked at 459 MB on the 909 MB box. `build()` read quotes.csv whole and
wrote features.json as one string, `load()` parsed it whole, and `refresh.js` read all of quotes.csv and the whole
journal since the last run. Now quotes.csv and features.json are read a line at a time (features.json is still one
JSON array, one quote a line), `refresh.js` reads only the tail of quotes.csv and greps the journal for `[TICK]`.
On 150,000 synthetic quotes the rebuild peaks at 228 MB instead of 435 MB with identical scores; 400,000 quotes fit
under the 300 MB heap cap where the old code died. Also `learn.js` now reads archived trade logs
(`<stamp>-trades.jsonl`), which it skipped, so the 7-day trade table was only today's trades.
- 06:17 UTC Dec 15: second real combo (06:15 window) bought at 6 min left at 81c vs legs 72c, SOL flipped, -$5. Owner: combo bets $1 (real and paper), and "yes do whatever you recommend" to: real buys only in the last 2 minutes (EARLY_CHECKS empty) and never above the legs asks multiplied (live_cap).
- 06:32 UTC Dec 15 owner: "keep it at $20 and cancel combo bets, keep all combo bets on paper": COMBO_LIVE_RULES default empty (no real combos); BTC real $20 unchanged. COMBO_RESERVE_DOLLARS removed from VPS .env so exchange 1 stops pulling from the BTC exchange.

## Dec 15 06:38 UTC: fitted and chart (under 65c) on real money
Owner: "hone in on paper: fitted and paper: chart", then "make the best performing rules live. we want to maximize profit and
minimize losses". Research records: fitted 105 bets 87% +29%/$ (first buy 81%, repeats 33/33, 68/71 since Dec 12); chart
<65c 73 bets 77% +28%/$, 65c+ 93 bets -$11. REAL_RULES learn, fitted, chart; chart real capped 64c. $20 flat each, one side a
window, capped at balance. Late and Hermes stay paper.

## Dec 15 06:45 UTC: fitted skips 55-64c on real money; 2 real bets a window
Owner: "can we increase that percentage of wins while maintaining optimal profit?", then "do what is best". fitted_mid_skip:
fitted's real leg skips 55-64c (research 87% -> 90%, +29% -> +33%/$, held before and after Dec 12). REAL_MAX_BETS_PER_WINDOW 2
checked in enter() so one window can lose at most $40.

## Dec 15 06:51 UTC: paper bets $1,000
Owner: "on paper bet $1000 every time". SIM_STAKE_DOLLARS 1000, paper daily stop 30000 (scaled x10). Paper bankroll stays $10,000. Real stakes unchanged.

## Dec 15 06:56 UTC: real BTC bets $40
Owner: "bet $40 with real money live". LIVE_STAKE_DOLLARS 40, capped at the balance; max 2 real bets a window.

## Dec 15 07:00 UTC: real BTC bets $30
Owner: "can we do $30 bets?". LIVE_STAKE_DOLLARS 30.

## Dec 15 07:03 UTC: real BTC bets $50
Owner: "bet $50 each time real money". LIVE_STAKE_DOLLARS 50, capped at balance, 2 real bets a window max.

## Dec 15 07:20 UTC: daily stop counts losses from the day high
Owner: "stop after losing $100". .env DAILY_LOSS_LIMIT_DOLLARS 100 (07:15 restart); daily_stopped now also trips when today's bot P&L is $100 below its best point of the UTC day (live_drawdown_today).

- Dec 15 07:29 UTC, owner: "change our bets to $100". LIVE_STAKE_DOLLARS 50 -> 100 (real money, capped at balance). Owner typed "restart" after being told it means real-money $100 bets.
## Dec 15 07:28 UTC: paper learning model skips choppy windows
Owner asked to trade calm days and skip choppy ones, paper first. Tested on Supabase status ticks Dec 5-15 (a cross = BTC
moving from more than $10 above the strike to more than $10 below, or back). Choppy days (trailing 1 h / 4 h crosses) did
not hurt: learn won 82-88% after choppy hours vs 69-72% after calm ones (Dec 13-15), fitted the same; choppiness is not
predictable ahead either. Choppy windows did: learn buys after 2+ crosses in the window won 63% (8, -8c per $1) before
Dec 13 and 71% (42, -4c) after, vs 74% (+7c) and 76% (+10c). Buying at the 15-minute high or low was inconsistent; not used.
Owner chose "Skip choppy windows (paper)": paper learn buys stop once the window has 2 crosses (CHOPPY_MAX_CROSSES); real
learn buys are unchanged and their note records "strike crossed N times" so the two legs can be compared after ~3 days.
- Dec 15 07:47 UTC, owner: "make the next bet $50". LIVE_STAKE_DOLLARS 100 -> 50.
- Dec 15 07:48 UTC, owner yes to one real bet per window: REAL_MAX_BETS_PER_WINDOW 2 -> 1 (stake stays $50).
- Dec 15 07:57 UTC, owner: "change live bets to $20". LIVE_STAKE_DOLLARS 50 -> 20 (one real bet per window kept).

## Dec 15 07:57 UTC: paper learning model needs 60c or more
Ranked review of the real-money rules (learn, fitted, chart <=64c) on Dec 6-15 signals, split before / after Dec 13: learn
buys at 50-59c lost in both (3 of 6, -14c per $1; 8 of 25, -15c); without them learn goes ~75% -> 81% and +7c -> +11c per $1
after Dec 13. Owner chose "Yes, paper trial of 60c floor": LEARN_PAPER_MIN_PRICE 0.60 on the paper leg only; real keeps 50c.
Fitted and chart showed no weak slice that held in both periods.
- Dec 15 08:25 UTC, owner card "Fitted's 2nd buy only, max $40": real money still 1 bet/window, except fitted may add a 2nd $20 real bet when the window's real bet is already fitted (real_slot_open, FITTED_REAL_MAX_BUYS 2). Research fitted repeat buys 32/32 in 22 windows Dec 9-15, both halves. Learn 2nd buys not allowed (real 6/9, -$3.25).
- Dec 15 08:51 UTC, owner: "bet max every time for real money and bet 5000 for paper". Real stake = 97% of the balance (LIVE_FEE_ROOM), paper SIM_STAKE_DOLLARS 5,000 on the $10,000 paper account. Fitted 2nd real bet stays allowed but has little cash left.
- Dec 15 10:42 UTC, owner: "change our bet from 100 to 50". Real stake flat $50 (capped at 94% of the balance, LIVE_FEE_ROOM 0.94). Paper stays $5,000. Fitted 2nd bet allowed: worst window $100.
- Dec 15 11:16 UTC, owner: "Bet max". Real stake = 94% of the balance again (LIVE_STAKE_DOLLARS infinity). Paper $5,000.
- Dec 15 11:17 UTC, owner: "make it so no bets can be made from the hud at all". SITE_ORDERS_ON false: the bot no longer reads kalshirust_orders (no site buys, limit buys or cash-outs).
- Dec 15 11:46 UTC, owner: "switch paper to $1000 bets". SIM_STAKE_DOLLARS 5,000 -> 1,000.
- Dec 15 11:52 UTC, owner: "Yes both on real money". Real learn buys now also need a 60c+ ask (LEARN_PAPER_MIN_PRICE) and skip a window after 2+ strike crosses (CHOPPY_MAX_CROSSES), same as paper.
- 18:35 UTC Dec 15 owner: keep BTC+ETH and BTC+Gold, add BTC+ETH+Gold, $1 each: new paper rule btc_eth_gold.
- 18:46 UTC Dec 15 owner: "run all of the ones that were profitable and bet $1 on each", then card "Real money, $1 each": COMBO_RULES and COMBO_LIVE_RULES default big5,btc_eth,btc_gold,btc_eth_gold,max (others no longer recorded); real $1 each, bought once per rule per window, last 2 minutes, legs 80%+, never above legs, 80% floor recheck. Needs COMBO_LIVE=false removed from VPS .env.

## Dec 15 18:56 UTC: paper learning model skips the trend side in calm hours
Bets joined to kalshirust_window_chop (calm = the 4 windows before averaged 1.5 strike crosses or fewer; trend = BTC's move
over the 3 windows before). Learn buys in calm hours that went with the trend won 71% (38, -7c per $1) before Dec 13 and
61% (62, +15c) after; against it 88% (17, +10c) and 81% (43, +29c). Owner chose "Yes, paper trial": paper learn skips the
trend side in a calm hour (calm_trend_skip, CALM_MAX_CROSSES 1.5, CALM_TREND_WINDOWS 3). The bot fills the cross history as
windows run, so no skip in the first hour after a restart. Real buys unchanged. Review after ~3 days.
- Dec 16 00:36 UTC, owner: "fix the code that tells it to skip 3 windows after 1 loss, remove this rule". Removed the 3-window pause after a real loss from real_entry_problem; other real-order guards unchanged.
- Dec 16 02:12 UTC, owner: "Bet 20% of the maximum each time". REAL_MAX_SHARE 0.5 -> 0.2 (about 19% of the balance).

## Dec 16: learning model skips 7-10 minutes left

Owner: "the 7 to 10 minute slice is the weakest ... we should remove this". No learn buy or rebuy (paper or real) with 420-599 s
left. Learn buys Dec 10-16 at 50-79c: 7-10 min won 73% and lost 16% of stake on paper (45 buys), 9% real (10); 10+ min won
80% (+19%, 110 buys), under 7 min 79% (+18%, 34). Slice differences are within noise; this is the owner's call.
- Dec 16 06:15 UTC: settle rows landed a window late (lag 15.1 min since ~05:00 UTC; 0.2 min before). Main loop settled only once per window at its start; when Kalshi had not posted the result (or the lookup hit a 429) trades waited a full window. Fix: a background retry every 20 s while any trade is unsettled past close, and one market lookup per ticker per pass. Needs a restart.
- Dec 16 06:48 UTC, owner: "restart the bot and do max bets". REAL_MAX_SHARE 0.2 -> 1.0: each real bet is the whole max stake (94% of the balance). Maker orders stay off.
- Dec 16 06:52 UTC, owner: "lets make each bet $20". LIVE_STAKE_DOLLARS 20 (REAL_MAX_SHARE stays 1.0): each real bet is a flat $20, capped at 94% of the balance. Maker off.
- Dec 16 07:54 UTC, owner chose "Let two rules bet in the same window": real slots per rule (learn 1, fitted up to 2, chart 1; worst window $80 at $20), one-side lock and all filters unchanged. Record Dec 9-16: fitted on learn side 19/20 +35c/$, chart 34/39 +31c/$, fitted vs learn on the other side 3/4.
- 16:19 UTC Dec 16 owner: "keep what was profitable and remove what wasn't": real and recorded combos now btc_eth, btc_eth_gold, max only (big5 -7.33 and btc_gold -1.34 dropped).
- 20:34 UTC Dec 16 owner: "up our combo bet to 10": real combo stake $10 each (COMBO_LIVE_STAKE_DOLLARS; VPS .env had 1, set to 10). Exchange 1 holds ~$9, so a $10 combo cannot fill until money is added there; daily combo stop $25 ends real combos after ~2 losses.
- 20:36 UTC Dec 16 owner: "Change combo bets to 5" (replaces the 20:34 $10): real combo stake $5 each.

## Dec 16: paper trial "learn wait" (skip a signal whose price falls after it fires)

Owner: "Paper only trial". Learning-model signals Dec 10-16 (131 windows, 6-11 min left, 50-79c): buying at the signal won 69%
(+2.0c a buy); the 78 where the side's ask fell 2c or more within 3 minutes won 54%; the 53 that did not won 91%, +7.6c a buy
bought 3 minutes later at ~82c (+17.4c Dec 10-13, +2.1c after). Paper rule "learn wait": notes the first learn signal in
360-660 s left, drops the window if the ask falls 2c under the signal price within 180 s, else buys at the ask then (50-95c,
flat paper stake, same paper skips as every sim buy). Paper only; real money needs the owner's OK. Test at 20+ buys.
- 20:36:58 UTC Dec 16 owner: "Change combo bets to 9" (latest; replaces 10 and 5): real combo stake $9 each. Exchange 1 holds ~$9.

## Dec 16 22:40 UTC: paper-account pullback pays 84c at most

Owner: "Analyze sim pull back and improve it". The $1,000 paper account's pullback: 19 buys, 13 won, -$2,492. One window
(Dec 16 20:45 UTC, four $1,000 buys at 89-90c on one side) lost $4,028; the other nine windows made +$1,536. By price:
under 85c 9 of 10 (+$1,400), 85c or more 4 of 9 (-$3,893).
Research and real pullback buys in the last 10 minutes, Dec 7-16 (205 buys, 99 windows): the share won is about the same
at every price, 83% at 50-79c (122), 83% at 80-84c (35), 77% at 85-90c (48), so the return is all in the price: +10% of the
stake under 85c, -14% at 85c or more; to Dec 11 +9% / -4%, Dec 12-16 +22% / -23%. Its walk read runs high at the top: reads
of 90-95% won 9 of 13.
Change: PULLBACK_MAX_PRICE 0.84, checked with pullback_far_enough before the paper-account and real-money legs
(pullback_cheap_enough). Real pullback stays off (REAL_RULES). The research record still buys up to 90c.
Thin: on the buys that already pass the 1-sigma filter (walk 84%+, 83 buys, 44 windows) the price split flips between
halves (85c+ won 12 of 12 to Dec 11, 13 of 19 after) and by window 85c+ won 24 of 27, about break-even at 89c. Since
Dec 12 the 0.30% lead puts most pullback asks at 85-90c, so expect about one paper-account pullback a day. Not changed:
up to 4 buys a window (later entries were no worse per buy; they multiply a lost window). Review after ~30 research buys
at 85-90c or one week.

## Dec 16 23:19 UTC: every fitted and chart signal goes to real money

Owner: "Fitted and chart should be live and real money". Both were real since Dec 15 with two cuts: chart only at 64c or
less, fitted not at 55c-64c. Both cuts are off: CHART_REAL_MAX_PRICE = CHART_MAX_PRICE (89c), FITTED_REAL_MID_SKIP false.
Stake ($20 flat), slots (learn 1, fitted 2, chart 1), the one-side lock, the cushion guard and the stops are unchanged.
Research since Dec 12: fitted 87 buys 93% won, +30% of the stake; chart 74 buys 84%, +23%. The newly allowed slices: chart
at 65c and up Dec 5-9 29 of 48 (-17%), Dec 10-12 21 of 26 (+10%), Dec 13-16 25 of 28 (+17%), all 102 about -1%; fitted at
55c-64c 13 of 19 (+9%). The chart slice rests on the last week only. Review after 30 real chart buys at 65c+.
- Dec 16 23:27 UTC, owner: "Change bets to $10", then "Restart bot now". LIVE_STAKE_DOLLARS 20 -> 10 (learn, fitted, chart; capped at 94% of the balance; worst window $40). Real combos stay $9.
- Dec 17 01:56 UTC, owner: "set bets to $5 and restart bot". LIVE_STAKE_DOLLARS 10 -> 5 (real BTC bets). Combos ($9) and paper unchanged.
- Dec 17 01:56 UTC, owner "yes" to combos at $5 too: COMBO_LIVE_STAKE_DOLLARS default 9 -> 5 (real combos).
- Dec 17 09:30 UTC: bot stalled 08:00-09:27 UTC. Kalshi kept the 03:00 ET market listed open past its close and discover_active_kxbtc15m took the first row, so the main loop re-read a dead window every 3 s. Fix: list 10 open markets and pick the soonest one that has not closed (pick_active_market). Needs a restart.
- Dec 17 15:02 UTC, owner: "Increase my bets on Kalshi combos and crypto to $20" (deployed on the server by another thread, .env COMBO_LIVE_STAKE_DOLLARS=20; synced to main here: LIVE_STAKE_DOLLARS 20, combo default 20). Owner's later "yes" (15:15) answered the 09:30 restart/$5 question, so $20 stays; stall fix kept.
- Dec 17 15:46 UTC, owner: "yes i want it live, restart" (sharp rise, paper 2 of 8 since Dec 10, 1 of 7 before the Dec 17 win). SHARP_REAL true and "sharp" in REAL_RULES: each paper sharp-rise buy (66-72c) mirrors to a real order at the flat stake, same one-side-per-window and guards as the others. Needs a restart.
- Dec 17 15:47 UTC, owner: "sim 1, sim late, sim sure also win a lot... set those live and let's start tracking the success of our paper and live trades from now" + "restart". LATE_LIVE true and "late", "sure" in REAL_RULES (flat stake, own slot, same guards; Hermes and pullback stay paper). Paper account, SIM_START_TS and HUD (PAPER_START, shown_since) count from the 16:00 UTC restart; rows hidden, not deleted. Sure paper was 34 of 39 at 95c (-1.0c per dollar, needs ~96%): flagged to the owner.
- Dec 17 15:57 UTC, owner: "remove sim sure from live and restart": "sure" out of REAL_RULES again (paper only). Late and sharp rise stay real. Paper and HUD still count from the restart; SIM_START_TS moved to 16:15 UTC.
- Dec 17 16:47 UTC, owner (via HUD thread): yellow cash-out button live again, HUD buys stay off. CASHOUT_ORDERS_ON true: manual_orders_loop runs with SITE_ORDERS_ON false but claims only action cashout rows and fails every other row unplaced; waiting limit buys are not restored. Needs a restart.
- Dec 17 16:52 UTC, HUD thread ask: reconcile_loop upserts one kalshirust_app_trades row per outside order (the fills behind outside_net) every pass: result open until the market settles, then won/lost with pnl_cents after fees. Needs a restart with CASHOUT_ORDERS_ON.
- Dec 17 18:24 UTC, owner: app bets must show in real time. app_fills_loop every 4 s reads the last 30 min of fills and orders and inserts new outside orders into kalshirust_app_trades as open (skip dupes); reconcile_loop still finalises counts and results. Needs a restart.
- Dec 18 01:34 UTC, owner: "restart the bot and the hud": restart at 01:45 UTC; SIM_START_TS / PAPER_START / shown_since 01:45 UTC; carries the 4 s app-fill check (db679e1). Rules unchanged.
- Dec 18 02:31 UTC, owner: "change paper bets to $100 and restart the bot": SIM_STAKE_DOLLARS 1,000 -> 100, paper daily stop 30,000 -> 3,000. Paper only; real stakes and rules unchanged; HUD and paper counts kept (no reset).

- Dec 18 17:41 UTC, owner: "set combo bets to 5 dollars and set btc bets to $10". Combo half: COMBO_LIVE_STAKE_DOLLARS default 20 -> 5 (real combos; the paper rows of the live rules use the same size). The VPS .env holds 20, so it must be set to 5 at the restart. No filter or rule changed; the Dec 18 review found none that held in both halves.
- Dec 18 17:43 UTC, owner: "btc eth gold as a combo dropped, keep btc eth". DEFAULT_RULES btc_eth,max (live and paper); btc_eth_gold dropped. Stake $5. Old rows stay on the HUD.
- Dec 18 17:44 UTC, owner: "remove GOLD from the combos as it is too volatile". NEVER_IN_COMBOS = COPPER, GOLD: no combo has a Gold leg (max, btc_eth, and the retired Gold rules are not built). Gold picks are still tracked. Real combos: btc_eth and max, $5.
- Dec 18 17:41 UTC, owner: "set combo bets to 5 dollars and set btc bets to 10": LIVE_STAKE_DOLLARS 20 -> 10 (real BTC bets, all rules; worst window with one slot per rule and fitted x2 about $50). Paper stays $100. Combos $5 via the combo thread.
- Dec 19 18:53 UTC, owner: "set our bets to $20": LIVE_STAKE_DOLLARS 10 -> 20 (real BTC bets). Combos stay $5 and paper $100 until the owner says otherwise. Needs a restart.
- Dec 19 21:05 UTC, owner: "bet 30% of our max, each time for btc 15 min markets" + "bet $10 each time for combos". BTC: LIVE_STAKE_DOLLARS infinity (max = 94% of the balance), REAL_MAX_SHARE 0.3 inside live_flat_stake (all rules), about 28% of the balance per bet, sized fresh each bet; at a $55 balance about $15. Combos: COMBO_LIVE_STAKE_DOLLARS default 5 -> 10 and server .env 5 -> 10. Paper stays $100. Needs a restart.
- Dec 20 01:28 UTC, owner: "change combo bets to $10 and restart bot and hud": restart 01:45 UTC with BTC 30% of max and combos $10 (cc6cde2); SIM_START_TS / PAPER_START / shown_since 01:45 UTC.
- Dec 20 18:32 UTC, owner: "restart the bot and hud": restart 18:45 UTC; SIM_START_TS / PAPER_START / shown_since 18:45 UTC. Rules and stakes unchanged (BTC 30% of max, combos $10, paper $100).

## Dec 20 19:55 UTC: reversal rule, paper only (built, not running)

Owner: "recognize reversals and flips early at the lowest price... a reversal rule that cherry picks these high profit events".
- Rule `reversal`: first time in a window a side's ask is 10-40c with a 2c spread, up 8c or more over the last 45-90 s (BTC moving back toward the strike), 60-600 s left. One buy a window, $100 on the paper account, same near-strike, news, 60-69c and one-side checks as every sim rule. Not in REAL_RULES.
- Replay on status heartbeats Nov 2 to Dec 20 (first trigger per window, fill at the ask, fees included, with the near-strike skip applied): 182 trades, about 54% won at 29c, about +22c a contract. By period: Nov 2-19 63 trades 56% (+26c), Nov 20-Dec 4 26 trades 62% (+32c), Dec 5-12 55 trades 53% (+20c), Dec 13-20 38 trades 42% (+12c). Edge is shrinking in the last period. Price bands 10-40c all positive; rises of 12c+ were rare (5 trades) and did not do better. Picked from one grid on the same data, so expect less. Earlier comeback rules (late, buy-the-cheap-side-no-trigger) lost; the trigger here is the price already rising.
- Caveat: fills assume the ask shown at the heartbeat is takeable. Needs a restart to run; paper first, real money only on the owner's OK.
- Dec 20 20:17 UTC, owner "yes" to adding Chart and Fitted to the $100 paper account: both now also call sim_record (flat $100, same one-side-per-window, near-strike, news, mid-band and Hermes guards as the other sim rules) beside their shadow research rows and real orders. Needs a restart.

## Dec 20: paper trial, no learn buy $100+ from the strike

Owner "yes" to a paper test. Paper learn buys (and "learn wait") skip when BTC is $100 or more from the strike; the real leg is
unchanged so it stays the comparison. Learn buys at 50-79c since Dec 10: $100+ won 70% paper (-43% on stake, 23 buys) and
50% real (-61%, 6); $30-100 won 72-93%, +14% to +29%. Thin sample; judge at 20+ paper-skipped windows.

## Dec 20: paper rule "forecast" (volatility forecast of the 15-minute close)

Owner: predict where BTC ends at the close from price history. Close ~ Normal(spot, 0.8 x mean of the 5-minute and 1-hour
volatility x sqrt(secs left)); P(up) = P(close above the strike). Replay Dec 10-20 (about 900 windows): beat Kalshi's price on
log loss at 7 and 10 min left in both halves (0.4614 vs 0.4654, 0.5318 vs 0.5409; worse at 5, 3 and 1.5 min). The first 50-79c
signal 5c over ask and fee in 405-615 s won 73% at 67c, +3.7c a buy (+5.3c / +2.6c by half, 464 windows). The 0.8 scale was
fitted on the same data. Paper only, one buy a window, same paper skips as every sim buy; real money needs the owner's OK.
- Dec 20 21:36 UTC, owner: "restart bot" + "clear hud and restart": restart 21:45 UTC with the paper-only forecast rule (644e341) and the other merged paper trials; SIM_START_TS / PAPER_START / shown_since 21:45 UTC. Real stakes and rules unchanged.
- Dec 21 01:48 UTC, owner: "remove the final 60 seconds rule and remove early reversal rule" + "restart it and go live and reset the HUD": settle back to logging only (no real or paper trades), early_rev removed; restart 02:00 UTC; SIM_START_TS / PAPER_START / shown_since 02:00 UTC. Other real rules unchanged.
- Dec 21 02:03 UTC, owner: two paper-only rules added: "squeeze" (quiet market at the strike breaking out, assumed edge 8c) and "analog" (k-NN over past windows, needs 25 windows, fills analogs.jsonl). View kalshirust_margin_gaps ranks both sides by price band and flow. Real rules unchanged.

- Dec 21 02:18 UTC, owner: "keep the bot on paper at $100 bets", "reset the hud", "restart the bot". LIVE_TRADING=false by systemd drop-in kalshi-bot.service.d/paper.conf; paper account and HUD count from 02:30 UTC.

## Dec 21: paper rule "final" restored (last 45 seconds)

Owner: "add the timing of the last 45 seconds rule". Re-applied the Dec 12 rule unchanged (558ad8f): 10-45 s left, buys the side
the settlement engine projects when it asks 90c or less, the projection is $2+ past the strike and the engine's chance beats the
ask and fee by 5c, once a window, paper only. Dec 10-12 evidence: in 21 windows settling within $10 of the strike its side won
90% at 30-45 s and 100% at 10 s against the market favourite's 81% (thin; it never traded Dec 12-13). Real money needs the owner's OK.
- Dec 21 18:46 UTC, owner card "Buy only under 20c": paper reversal REVERSAL_MAX_PRICE 0.40 -> 0.19 (10-19c only). Since Dec 20: under 20c 3 of 9 +$1,085; 20-39c 3 of 28 -$1,884. Paper only; needs a restart.
- Dec 21 20:35 UTC, owner card "Pause Reversal only": REVERSAL_ON false (paper reversal off, Squeeze breakout keeps running). Replay Dec 10-21 of the 10-19c rule: 42 of 300 won (14%) at 16.4c, -2.4c a contract before fees (Dec 10-15 10% / -6.7c, Dec 16-21 18% / ~0c). Needs a restart.
- Dec 21 20:36 UTC, owner: "don't select up when it is an obvious down": every paper rule except forecast and final skips a buy when the whole-window close forecast gives its side under 35% (forecast_veto in sim_record; paper only). Replay Dec 10-21 (constant-volatility approximation): 94 bets sat under 35% and 25 won (27%), about their price, so it is a guard rather than a measured gain. Needs a restart.
- Dec 21 20:40 UTC, owner: "remove any rule that isn't profitable and reset the HUD and restart the bot": SIM_DROPPED_RULES now sure, late, gap, pullback, hermes, reversal, sharp, squeeze, comeback8 (return per bet since Dec 10: -5.6%, -9.6%, -8.5%, -22.8%, -18.6%, -19%, -66%, -104%, -105%); SHARP_REAL and LATE_LIVE false, REAL_RULES learn, fitted, chart. Kept: learn, fitted, analog matcher, forecast, final, chart. Paper and HUD count from 21:00 UTC.
- Dec 21 21:37 UTC, owner: "i dont want this rule to bet against the obvious, pause it to paper until it proves 70% or better on 100 bets": analog matcher skips any buy against the side BTC is on versus the strike (against_the_obvious), stays paper only (not in REAL_RULES) until 100 settled paper bets at 70%+ win rate, and keeps the forecast veto with no exemption. Needs a restart.
- Dec 21 22:11 UTC, owner: "restart so we block that": analog matcher only buys with 600 s or less left (ANALOG_MAX_SECS_LEFT), plus the side guard (3f6dbdf). Strike note: Kalshi strike = the previous window last BRTI print (719 windows since Dec 14, mean error $0.10; the 60 s average is $4.70 off, the first print of the window $23 off). Needs a restart.
- Dec 21 22:30 UTC, owner: "fix analog matcher ... restart the bot and reset the hud": side guard and 600 s wait removed (the obvious-side bets lost 8 of 16, -$370; the against side won 13 of 26, +$720); analog buys only at 40c or less (ANALOG_MAX_PRICE). Paper only, forecast veto kept, until 100 bets at 70%. Paper and HUD reset to 22:45 UTC (SIM_START_TS 1797893100).
- Dec 21 23:34 UTC, owner: "add it on paper. if we buy once, and we can buy it at a lower more profitable price. always buy again": paper-only rule Double Down (rule "doubledown", note "double down"): after the first paper buy in a window, rebuy the held side at 4c+ under its lowest buy, max 3 times, 30 s apart, 60 s+ before the close, $100 paper stake, exempt from the forecast veto (it buys what the forecast calls unlikely). Replay before building: 151 windows, 17% won at 20.5c, -7.6c/contract Dec 10-15 and -0.7c Dec 16-21. Judge after about 50 bets; drop if still negative. Needs a restart.

## Dec 21 accuracy and reliability upgrades (shadow by default)
- `spotfeeds.rs` keeps a lock-free bid/ask/last-rx snapshot per exchange (Coinbase, Kraken, Bitstamp, Gemini), fed by `ext.rs`; `fairvalue::brti_proxy` gives an outlier-filtered median and weighted proxy (feeds over 2 s old or $75 off the median are dropped). Proxy price, count and per-exchange mid/age appear in the status `features` (`proxy_px`, `proxy_n`, `*_mid`, `*_rx_age_ms`, `breaker_tripped`). Official `floor_strike` and BRTI are untouched.
- `fairvalue::asian_fair_yes` prices the 60-second settlement average from the locked 1 s prints plus EWMA volatility; `entry_plan` compares taker EV (fee 0.07*P*(1-P) plus slippage) with a post-only bid. Logged only, no order reads them.
- `replay.rs` appends ticks (exchange mids, proxy, BRTI, strike, p_fair, p_market, YES/NO book) and outcomes to `REPLAY_DIR/replay-YYYY-MM-DD.jsonl` through a bounded channel (drops are counted). Report: `cargo run --release --bin calibrate -- replay_log --at 60 --holdout 0.3`.
- `breaker.rs`: trips on any stream (proxy, Kalshi WS, BRTI poll) over BREAKER_MAX_STALE_MS (1500) or under 2 healthy exchanges; clears after BREAKER_RECOVERY_MS (3000) clean. Logged always, blocks real entries only with BREAKER_ENFORCE=true.
- Env: BREAKER_ENFORCE, BREAKER_MAX_STALE_MS, BREAKER_MIN_EXCHANGES, BREAKER_RECOVERY_MS, MAX_WINDOW_LOSS_USD (dollars at risk per window, also caps the stake), MAX_DAILY_LOSS_USD (0 = off), KELLY_MULT (clamped 0.1-0.25, with REAL_SIZING=kelly), REPLAY_ENABLED, REPLAY_DIR, REPLAY_KEEP_DAYS.
- Dec 21 23:50 UTC, owner: "the double down rule should have no cap on paper": DOUBLE_DOWN_MAX_BUYS removed (u32::MAX). The 4c step under the lowest buy, 30 s spacing and 60 s before close stay. Needs a restart.
- Dec 22 00:20 UTC, owner: "restart bot and reset the hud": paper and HUD reset to 00:30 UTC (SIM_START_TS 1797899400, PAPER_START, shown_since).
- Dec 22 02:17 UTC, owner: "improve the bot" after window 26DEC212115 (Analog NO 40c, BTC $45 over strike; 7 Double Down rebuys to 7c; -$840 paper): Double Down rebuys only while the forecast gives the side 25%+ (DOUBLE_DOWN_FORECAST_MIN; the 35% veto no longer applies to it, it is no longer exempt). Replay Dec 10-21, held side at 22c or less: forecast 25%+ 5 of 30 (-3.5c) and 1 of 6 (-2.4c); under 25%: 6 of 50 (-10.1c) and 16 of 71 (+0.7c). It cuts about 90% of rebuys; still a losing trial. Needs a restart.
- Dec 22 02:22 UTC, owner: "yes and restart the bot": paper Learn, Learn wait, Fitted, Forecast, Final and Chart buy only with their side 1+ sigma ahead of the strike (ONE_SIGMA_GATE, side_sigmas_ahead; sigma = mean of 5-min and 1-hour vol, no 0.8). Analog and Double Down are not gated. Paper bets Dec 10-21: 1-1.5 sigmas ahead 88% (56) and 86% (29) won, +26% and +10% a dollar; 0-0.5 ahead lost both halves. About two-thirds of their bets are cut. Needs a restart.
- Dec 22 02:55 UTC: window 26DEC212145 (Analog NO 40c with BTC +$48 over the strike, then Double Down NO at 36c, 29c, 19c up to +$146 over; about -$420 paper) bought inside the first 4 minutes after the 02:30 restart, while volatility was not yet measured, so the forecast floor and the 1-sigma gate failed open. Now Double Down and the gated rules skip when volatility is unknown. Analog against the leader: Dec 21 15 of 29 +$923 (+31.9%), with the leader 8 of 16 -$371; Dec 22 1 of 3 -$63; so Analog stays ungated. Needs a restart.
- Dec 22 03:10 UTC, owner: "dont pause it, just limit to 3 bets total per window": DOUBLE_DOWN_MAX_BUYS 2 (first bet + 2 rebuys). Needs a restart.
- Dec 22 03:36 UTC, owner chose option "2": Double Down off (DOUBLE_DOWN_ON false) and the analog matcher buys only with its side 1+ sigma ahead of the strike (analog added to the gated rules, ANALOG_MAX_PRICE 0.90). Reason: Analog and Double Down bands do not hold in any distance split (49 and 32 bets). Needs a restart.
- Dec 22 03:38 UTC, owner: "reset the hud and restart the bot": paper and HUD reset to 03:45 UTC (SIM_START_TS 1797911100).
- Dec 22 18:37 UTC, owner: "create a rule that buys the dip, call it dip rule... whenever our bot decides to buy up and the price dips before recovering... buy it at the best price again": paper-only rule "dip rule" (rule "diprule", note "dip rule"; not the older 70-75c rule "dip"). After the window's first paper buy, once the held side has fallen 3c+ under that buy and recovered 1c off its low, buy it once more at the recovered price (60 s+ before close, max 3 paper bets a window, 1-sigma gate, forecast veto, near-strike and one-side rules apply). Replay (Dec 14-22 BTC quotes, 557 windows, first buy proxied as first 72-92c side with 4-14 min left): dip buys won 70.4% at 68.3c, +2.0c/contract before fees; the proxy's first buys alone +1.9c (77% at 75c). Dipped sides win less (70% vs 77%) and the cheaper price only pays for it, so no edge shown yet; judge after about 50 paper bets. Needs a restart.
- Dec 23 23:50 UTC, owner: "remove the paper hermes buys under 30c with under 5 mins left and fitted buys close to the strike": paper Hermes was already dropped (SIM_DROPPED_RULES, Dec 21, no Hermes bets since); paper Fitted now needs 1.25 sigmas ahead (FITTED_GATE; was 1.0). Needs a restart.
- Dec 24 00:04 UTC, owner: dip rule thresholds changed to a 10c fall and a 5c recovery (was 3c and 1c). Replay Dec 15-23 (same first-buy proxy): 494 windows, 64.2% won at 61.7c, +2.45c/contract before fees (3c/1c: 648 windows, 70.7% at 68.5c, +2.14c). Still paper only; needs a restart.
- Dec 24 00:09 UTC, owner: "make only the best winning rules live and we are betting live at $10 now": REAL_RULES = Fitted only (record 91 of 105 before the Dec 22 reset, 8 of 9 after), flat $10 (LIVE_STAKE_DOLLARS 10, REAL_MAX_SHARE 1.0, capped at 94% of balance), real Fitted also needs the 1.25-sigma gate (real_gate_ok, fail closed). Learn and Chart real orders off (paper stays). Needs LIVE_TRADING=true (the paper.conf drop-in), a funded Kalshi account (5 dollar minimum) and a restart. Late and Hermes never live.
- Dec 24 00:16 UTC, owner: dip rule buys only when BTC is 0.30+ sigmas ahead on its side (own line, not the 1.0 gate that would block ~99% of dip buys; bot sigma scale checked equal to the test's). Replay Dec 16-24, 10c/5c dips: 220 buys, 69% won at 67c, +2.7c/contract before fees, positive in both halves; 0.40+ got worse. Not guaranteed wins: 68 of 220 lost. Paper only, judge after 100 dip buys.

## Dec 24: unconfirmed Bitcoin transactions logged per second (logging only)

Owner: "add unconfirmed bitcoin transactions straight from the block chain to help us predict bitcoin price movement".
ext.rs reads blockchain.info's unconfirmed-transaction websocket and writes mp_n (transactions), mp_btc (BTC in their
outputs, change included), mp_big_n / mp_big_btc (transactions of 100+ BTC) and mp_max_btc to kalshirust_ticks_1s each second
(migration 20261224012000). No rule reads it. Test after 7 days: residual correlation of 1-5 minute mp_* sums with the outcome
beyond Kalshi's price, earlier vs later half. Transfers into exchanges cannot be told from other large transfers without
address labels, so this is a slow, weak signal by design.
- Dec 24 01:19 UTC, owner: "all of the rules that won recently on paper ... i want those same results live": Forecast added to REAL_RULES (real path built beside its paper bet: same sim_record filters, real_gate_ok 1.0-sigma gate, fail closed, 30% of balance stake, one-side window lock). Paper Forecast since Dec 22 03:45 UTC: 23 of 24, +$524. Analog and Learn stay paper. Needs go-live.
- Dec 24 01:21 UTC, owner: "allow analog and learn buy 1, the bot is funded, turn real money on and restart now": real rules = Fitted, Forecast, Learn (buy 1 only, LEARN_LIVE_MAX_BUYS 1) and Analog (new real path beside its paper bet), every real bet through real_gate_ok (1.0 sigma, Fitted 1.25, fail closed) and sized 30% of the balance less 6% (LIVE_STAKE_DOLLARS infinity, REAL_MAX_SHARE 0.3). Overrides the Dec 21 rule that Analog stays paper until 100 bets at 70%, on the owner's words. Combos off (.env COMBO_LIVE=false). Chart, Late, Hermes not live.
- Dec 24 01:14 UTC, owner: "make a 30% bet of our max amount in exchange 2 each time live": real stake back to 30% of the balance less 6% fee room (LIVE_STAKE_DOLLARS infinity, REAL_MAX_SHARE 0.3), replacing the flat $10 of 00:09 UTC. Fitted only, 1.25-sigma gate unchanged. At $50 that is $14.10 a bet, at $100 $28.20.
- Dec 24 02:05 UTC, owner: "only after we lose one real bet, switch to kelly sizing based on each window performance data": real bets stay flat 30% of the balance until the first settled real bot loss since the Dec 24 01:51 UTC go-live, then quarter Kelly capped at 10% of the balance (real_stake, guard.rs) for good, no restart needed after that (the switch reads the real trades). REAL_SIZING=max|kelly in the environment still forces either. Needs a restart to install.
- Dec 24 02:25 UTC, owner: "remove the hermes rule completely and restart": the Hermes comeback rule no longer runs at all (HERMES_ON=false; paper, research and real). It had won 12 of 106 (11%, about -$364) on $10 research buys since Dec 21. Needs a restart to take effect.
- Dec 24 16:52 UTC, owner "yes" to fixing the blocked DOWN bets: the real-order check on Hyperliquid's lead over Coinbase (microstructure_hostile, 4 bps) now measures the lead against its own average of the last 15 minutes, newest minute left out (ext::lead_base, needs 240 seconds of data). The raw lead sat near +10 bps, so the old check refused real NO bets 99.9% of Dec 23 and almost no YES ones; against the average each side is refused about 0.5% of the time (Dec 23-24 ticks). The 5 paper Forecast NO bets it refused since go-live won 4 of 5, about break-even. Order-flow checks, sigma gates and stakes unchanged. Skip reasons now save: kalshirust_events accepts kind "skip" (migration 20261224170000); the constraint had been rejecting them. Needs a restart.
- Dec 24 17:11 UTC, owner: "Change the sigma for fitted to .99": FITTED_GATE 1.25 -> 0.99, paper and real. Research Fitted signals Dec 15-24 at $100 a bet (sigmas recomputed from the 1 s ticks): 1.0-1.25 ahead won 16 of 18, +$306; 0.75-1.0 won 13 of 17, about +$30. Small sample. Other gates, checks and stakes unchanged. Needs a restart.
- Dec 24 17:20 UTC, owner: "Add the two forecast changes to paper and live, keep real bets at 30%, restart the bot and keep the hud": Forecast buys with 405-840 s left (was 405-615) and skips a window at 3 strike crosses (FORECAST_MAX_CROSSES; was 2; Learn keeps CHOPPY_MAX_CROSSES 2). Replay on 2 s quotes Dec 10-24, 1,306 windows, $100 a bet, fees in: 208-39 +$2,017 against 125-24 +$1,051 (Dec 10-15 +$1,254/+$686, Dec 16-21 +$228/+$54, after the reset +$535/+$311; 1c worse fills +$1,684). Many variants were tried on the same two weeks and the replay matched 23 of the bot's 32 real triggers, so expect less. Real stake stays 30% of the balance (Kelly after the first real loss). No HUD or paper reset. Needs a restart.
- Dec 24 17:24 UTC, owner: "I don't want the first real loss to drop bets to 10%, keep it at 30%": the switch to quarter Kelly after the first real loss (02:05 UTC) is removed; real bets are 30% of the balance (less 6% fee room) before and after losses. REAL_SIZING=kelly still turns Kelly on. Forecast replay Dec 10-24 at this size: worst fall about 77-79% from the peak (37-38% at a 10% stake). Needs a restart.
- Dec 24 17:37 UTC, owner: "log the forecast bets that the choppy filter would have skipped and add it to our Hermes daily reports": research/learn/choppy.py (copied to ~/kalshi-reports on the Hermes box) marks each Forecast bet whose 5-minute volatility is at or above the 1-hour one, from the bet's own note, and the 06:00 HST kalshi-optimization-report prints the record, paper and real. Logging only, the bot is unchanged. Judge after 50 paper bets on the new rule with 10+ would-skip. Replay Dec 10-24: with the filter 193-33 +$2,211, without 208-39 +$2,017.
- Dec 24 17:38 UTC, owner: "make a rule on paper called no loss ... keep losses to near zero while still winning as much as possible": paper rule "no loss" (rule "noloss", $100 paper account). Buys the leading side once a window with BTC 2.5+ sigmas ahead of the strike (same sigma as the 1-sigma gate), 300-840 s left, ask 80-97c. Replay on 2 s quotes Dec 10-24, $100 a bet, fees in: 76-2 (97.4%), +$140, average 95.4c, about +$1.80 a bet against Forecast's +$8.20; Dec 10-19 42-0 +$187, Dec 19-24 34-2 -$48; 1c worse fills +$62. Needs about 95.7% to break even; one loss is about 21 wins. Looser lines win less per dollar or lose more: 2.0 sigmas 231-16 -$373, 1.5 sigmas to 93c 377-30 +$1,077. The first pass on 15 s quotes picked 2.0 sigmas to 97c (+$313); the 2 s data reversed it. It shares the paper account's one-side-per-window lock and is left out of the dip rule's count. Paper only; a HUD setting opposite RISK is not built. Needs a restart.
- Dec 24 17:50 UTC, owner: "change sigma on risk to .9 and put it on paper and live, only if I switch it to risk mode": with the HUD's RISK button on (kalshirust_config.mode RISK), Forecast needs 0.9 sigmas ahead of the strike on paper and real money (RISK_FORECAST_GATE); SAFE keeps 1.0. Learn, Analog, Fitted (0.99) and every other gate, check and stake are the same in both modes. Replay Dec 10-24, $100 a bet, fees in: RISK 381-83 (82%) +$2,828 against SAFE 208-39 (84%) +$2,017; since the Dec 22 reset +$972 against +$535; worst drop $599 against $443. The 217 extra bets won 80% (3.9 wins a loss; about 3.6 breaks even). Neighbours were uneven (0.95 +$1,709, 0.85 +$2,754, 0.8 +$3,492), so the gain is not proven. The button stays on SAFE until the owner presses it. Needs a restart.
- Dec 24 18:00 UTC, owner: "Fix analog and chart and learn, optimize them for more profit and less losses. Send them to paper and review them on Hermes after 100 trades to see if they are profitable": REAL_RULES = Fitted and Forecast only; Learn and Analog leave real money (Chart already had). Paper Learn needs 0.6 sigmas ahead (was 1.0): 73 of 90 at 60-79c, +8% on stake (+5% Dec 10-17, +21% after); the 1.0 line had left 7 bets in two weeks. Paper Chart skips asks of 60-79c and drops its sigma line: 50-59c and 80-89c won 35 of 42, +24% (+25% / +19%), 60-79c won 55 of 76, +3% (+10% / -22%). Analog unchanged (1.0 line): its 49 bets are three days under older rules. All picked and checked on the same days, so unproven. The Hermes 06:00 HST report counts each rule's paper bets from 2026-12-24 18:20 UTC and gives a verdict at 100 (research/learn/rule_review.py). At the replay pace: Learn about 2.5 weeks, Chart about 4 weeks, Analog months. Needs a restart.
- Dec 24 18:07 UTC, owner: "Yes [review Analog at 30 bets] but also update these rules after optimizing them for a higher win rate": paper Learn buys 70-79c only (LEARN_PAPER_MIN_PRICE 0.70; 69 of 83, 83%, against 81% with 60-69c in). Paper Chart also needs 5-minute volatility under the 1-hour one (19 of 21, 90%, against 35 of 42, 83%). Analog unchanged: nothing in its 49 bets supports a filter. Every other Learn filter tried (model read, seconds left, distance, calm, crosses) moved the win rate 0 to 2 points, which is noise on 90 bets. Review counts restart at 18:30 UTC: Learn and Chart at 100 bets, Analog at 30. Needs a restart.
- Dec 24 18:13 UTC, owner: "Move chart live and keep learn on paper": REAL_RULES = Fitted, Forecast, Chart. Real Chart mirrors paper Chart: it orders only when the paper bet was just recorded (50-59c or 80-89c, 5-minute volatility under the 1-hour one, leading side, near-strike and news skips), one a window at 30% of the balance; its 0.5-sigma real cushion is removed (its best paper bets sat under 0.5 sigmas). Feed, order-flow and Hyperliquid checks still apply to the real order. Evidence is the 21 research bets of Dec 10-20 (19-2), picked and checked on the same days; the owner chose live before the 100-bet review, which keeps counting the paper bets. Learn and Analog stay paper. Needs a restart.
- Dec 24 18:27 UTC, owner: "Don't cap real money at one bet per window. Add no loss to real money, push it to main, and restart the bot": REAL_RULES = Fitted, Forecast, Chart, No Loss. Real No Loss orders when its paper bet was just recorded (leader 2.5+ sigmas ahead, 80-97c, 5 to 14 minutes left), one a window in its own slot, 30% of the balance. No per-window cap: Fitted x2, Forecast, Chart and No Loss can all hold the same side in one window. Replay Dec 10-24 at $100: 76-2, +$140, about 95c a bet; Dec 19-24 34-2 -$48; a real order may pay up to its limit over the ask, and 1c worse fills cut the replay to +$62. At 30% a win adds about 1.5% of the balance and a loss takes 30%. Needs a restart.
- Dec 24 18:32 UTC, owner "Yes" to "allow up to 2 bets" as a second Forecast bet, paper and real: FORECAST_MAX_BUYS 2. The second buys the same side when, 120 s or more after the first, Forecast still signals it (50-79c, 5c over ask and fee, 405-840 s left) with BTC 1.0+ sigmas ahead, in SAFE and RISK alike; real money takes it in Forecast's own second slot at 30% of the balance. Replay Dec 10-24, $100 a bet, fees in: 238-41 +$2,612 against 208-39 +$2,017, worst drop $635 against $443; the 32 second bets won 30. The rule's own "90%" read was not used: nearly every Forecast bet carries it and 84% won. Fitted keeps its 2, Chart and No Loss 1. Needs a restart.
- Dec 24 18:40 UTC, owner: "add ranks to calm normal and choppy ... a ranking gauge that analyzes the chart patterns and bitcoin volatility ... track the sigma score for each window. Provide this data on our HUD": src/gauge.rs, display only. Each second the bot reads the leading side's sigmas ahead of the strike (the gate measure), the 5-minute over 1-hour volatility (calm under 0.8, choppy from 1.25), the measured chance that a leader that far ahead wins (1,306 windows Dec 10-24 by sigma band and time left; the two halves agree within 3 points), the multiplier (wins a loss at that chance, 10x at most) and the win-streak zone (2+ Forecast paper wins in a row in a calm market: 70 of 77 in the replay against 27 of 37 with under two wins behind). live_status.gauge carries it to the HUD; kalshirust_window_scores keeps each window's peak reading while Forecast may buy (migration 20261224184500). No rule, stake or order reads any of it. Needs a restart.
- Dec 24 18:55 UTC, owner: "Alert me on Hermes when the signal reads that we are entering into a win streak and tell me how long it's expected to last": scripts/streak-ping.py runs each minute on the Hermes box, reads /api/kalshirust/gauge and sends one Signal message when the win-streak zone turns on (with the measured record: 70 of 77 in the zone, 25 zones, half gave 1 win or none, 4 in 10 gave 3+, longest 13) and one when it has been off for 3 minutes. It changes no stake; betting more in the zone is the owner's call by hand.
- Dec 24 18:56 UTC, owner: "bet 100 each time": every real bet is $100 (LIVE_STAKE_DOLLARS 100, REAL_MAX_SHARE 1.0), or 94% of the balance when that is under $100. Replaces the 30% sizing. Note the .env loss stops (DAILY_LOSS_LIMIT_DOLLARS and TOTAL_LOSS_LIMIT_DOLLARS 100) would trip on one lost $100 bet. Needs a restart.
- Dec 25 03:05 UTC, owner "fix it and send it live" (real Forecast loss 02:21 UTC, NO 76c, BTC $74 under the strike a minute after a $60 drop, then back over; -$98.91): the first Forecast buy of a window waits until the same side has kept signalling for 60 s in a row (FORECAST_HOLD_SECS), paper and real; the window is not dropped. Replay of 73 paper Forecast bets Dec 21-25 decided on data at entry+60 s: kept 32, won 31 (97%) vs 61 of 73 (84%) taken at once; net per contract about 3.6c-sum vs 5.8, so fewer losses for fewer, later, dearer entries (avg 85c vs 74c). Needs a restart.
- Dec 25 03:20 UTC, owner "change that forecast fix to wait only after a sharp move": replaces the 60 s wait. Forecast first buy waits 30 s only when BTC moved $45+ toward its side in the last 60 s, buys only if the side still signals, window not dropped; logs [FORECAST] lines. Replay (73 paper bets): +$772 -> about +$1,011, rests on 3 losses. Needs a restart.
- Dec 25 13:45 UTC, owner: "Change bets to 30% of whatever is in exchange 2": every real BTC bet is 30% of the exchange 2 balance at that moment (LIVE_STAKE_DOLLARS infinity, REAL_MAX_SHARE 0.3, no fee room taken off first), replacing the flat $102. Each fill comes off the balance before the next bet is sized. Combos ($10) and paper unchanged. Needs a restart.
- Dec 25 17:17 UTC, owner: "Restart the bot and set the daily loss to 200 and reset the hud": DAILY_LOSS_LIMIT_DOLLARS 150 -> 200 in the server .env (TOTAL_LOSS_LIMIT_DOLLARS stays 150); paper and HUD reset to 17:30 UTC (SIM_START_TS 1798219800, PAPER_START, shown_since). Needs a restart, which also puts the 30% sizing live.
- Dec 25 20:03 UTC, owner: "fix analogs bug and keep optimizing analog because it studies similar past moments": paper only, Analog stays off real money. (1) Bug: a signal the paper account refused (sigma gate, 60-69c skip, news, other side) ended Analog for the window; it now looks again each second until one bet is recorded. (2) Neighbours 25 -> 100, distance cap 1.15 -> 1.6. Walk-forward replay on the 1 s ticks of Dec 10-22 (1,055 windows, last 805 scored, Hyperliquid lead and Coinbase order-flow inputs missing from the export so set to 0): miss against the outcome (Brier) 0.1547 with 25 neighbours, 0.1504 with 100, 0.1526 with 200, Kalshi mid 0.1469, so 100 is closest and still behind the price; which of the five inputs are used barely moves it (0.1495-0.1518), and correcting the price by how similar moments beat their own price only ties it (0.1469). Bets with the gates as they are, $100, fees in: old give-up 7 of 9; retry with 25 neighbours 223 of 271 at 81c, -$246; retry with 100 neighbours 50 of 63 at 75c, -$43; buying every side 1.0+ sigmas ahead with no matcher 578 of 682 at 83c, +$841. So this makes Analog bet about 1 window in 13 (was 1 in 90) at about break-even; it is not shown to beat the price. Its 30-bet review now takes days. Needs a restart.
- Dec 25 22:25 UTC, owner "clear the hud and reset the hud and restart the bot": paper and HUD count from 22:45 UTC (SIM_START_TS 1798238700, PAPER_START, shown_since); old rows hidden, not deleted; rules, stakes and stops unchanged.
- Dec 25 23:25 UTC, owner "yes": the first bot reads its flat real bet size from kalshirust_config.real_flat_dollars (set by the HUD green buttons); empty keeps the 30% sizing. Needs a restart.
- Dec 26 03:50 UTC, owner "add dip rule and analog to green live and orange live real money and restart the bot": REAL_RULES gains "analog" (its real path already existed) and "diprule" (new real path beside its paper bet, own slot, 0.30-sigma dip gate kept, Analog 1-sigma gate kept), flat real stake, same real guards. Needs a restart on each bot.
- Dec 26 05:12 UTC, owner "halve forecast's real bet size and bet only when bitcoin is $90 or more from the strike, restart the bot": real Forecast only at $90+ from the strike and at half the usual real stake (FORECAST_REAL_MIN_DIST_USD, FORECAST_REAL_SIZE_SHARE); paper Forecast unchanged. Replay in the constant comment. Needs a restart on each bot.
- Dec 26 19:25 UTC, owner "reset the bot and restart the bot, reset the HUD": paper and HUD count from 19:45 UTC (SIM_START_TS 1798314300, PAPER_START, shown_since) on the first bot; old rows hidden, not deleted; rules, stakes and stops unchanged.
- Dec 27 06:54 UTC, owner "yes" to moving Analog and Dip Rule to paper only on green and restarting it: REAL_RULES drops "analog" and "diprule"; both keep betting on paper. Paper since Dec 21: Dip Rule 12-7, -$264; paper Dec 25-26 before the reset: Analog 5-4, -$291, and 1-2 on real money. Small samples. First bot only; the second bot was not touched.
- Dec 27 07:33 UTC, owner "Since we lost 3 bets during choppy, skip making bets during choppy windows", "On live and paper": no paper-account or real BTC 15-minute bet when the 4 windows before averaged 2.75+ strike crosses (CHOPPY_HOUR_MIN, the HUD trade list's Choppy label). Counts come from kalshirust_window_chop, read 35 s into each window, with the bot's own count as the fallback; a missing window skips nothing. The three losses: Fitted, Dip Rule, Forecast, Dec 26 17:00-17:22 HST. Same day's Choppy wins it would also have skipped: Forecast twice and Dip Rule, 14:34-14:36 HST, +$101.77. Paper, current rules, Choppy: Dec 19-24 35-14 +$990, since Dec 24 18:40 UTC 10-5 -$226. Combos, manual orders and research records unchanged. First bot only.
- Dec 27 07:44 UTC, owner "Remove analog and dip rule from paper and add it to risk": Analog and Dip Rule bet only on the HUD's Risk account (RISK_ONLY_RULES), on paper whatever the RISK button says, $100 a bet, same gates and choppy skip. Ids start "risk-" (were "sim-"), so the paper balance, stops and window side leave them out; Dip Rule still starts from the window's first bet, paper or Risk. Never real money. Bets before this stay in the paper record. /api/kalshirust/risk adds them to the Risk card. First bot only.
- Dec 27 07:56 UTC, owner "Remove learn, dip rule, and chart from everything": Learn (with learn wait and rebuy), Dip Rule and Chart place no real, paper, Risk or $5 research bets (REMOVED_RULES). Left: Fitted, Forecast and No Loss on real money and paper, Analog on the Risk account, combos. The learning model still scores windows for the HUD. Past bets stay in the records. First bot only.
- Dec 27 08:22 UTC, owner "change forecast live line to $10" (after "fix forecast back to a full size bet"): real Forecast line $90 -> $10 from the strike and half size -> full real stake (FORECAST_REAL_MIN_DIST_USD, FORECAST_REAL_SIZE_SHARE). Real rules stay fitted, forecast, noloss. Needs a restart on each bot.
- Dec 27 08:25 UTC, owner "55": real Forecast line $55 from the strike (was $10 built, $90 live), full real stake. Needs a restart on each bot.
- Dec 31 23:59 UTC, owner "Add choppy skips back in": the win streak zone no longer lifts the choppy skip (choppy_window_skip). Paper and real bets skip a Choppy window (2.75+ strike crosses a window over the last hour) in the zone too. The zone still sets the real stake: $100, or 45% of the balance when it does not cover $100. After the 9:00 HST Dec 31 Forecast loss, a zone bet in a 3.25 window. Needs a restart on each bot.
