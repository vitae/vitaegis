# KALSHIRUST: brief for Hermes (Dec 7 2026, night)
A Rust bot trades Kalshi's 15-minute Bitcoin market (KXBTC15M) with real money from this VPS. Beside it you have a research
workspace that refreshes itself every 15 minutes from the bot's own logs, a scorer that tests any idea against 1,680+ real
windows at the real fee, and one paper rule in the bot that runs on constants you choose (`tune`). Nothing you run here
trades real money. The owner deploys everything else.

## What you can do, over SSH
Your key runs one command a connection, as the unprivileged `hermes` user (no sudo, no shell, nothing writable outside
/home/hermes). `<vps>` is the host your key is set up for.

    ssh <vps> report              REPORT.md, rebuilt every 15 min: the book by rule, your rule's record, the comeback scan
    ssh <vps> trades              trades.jsonl as it stands this second: every live and paper trade the bot wrote
    ssh <vps> status              your tune in force, its paper record by tune version beside the live rule's, last proposals
    ssh <vps> tune < tune.json    propose constants for your paper rule (below); prints the replay and ACCEPTED or REJECTED
    ssh <vps> score < rules.json  score your own rules in seconds. JSON array of {"name", "expr"}; expr is JavaScript over
                                  q and Phi (the quote's fields are listed at the top of research/comeback_study/backtest.js)
    ssh <vps> data > data.tgz     quotes.csv, closes.csv, candles.csv (about 16 MB) to work offline with the same scripts
    ssh <vps> pull > ws.tgz       this workspace: HERMES.md, STRATEGY.md, src/, research/ (code and docs, no data)
    ssh <vps> export > raw.tgz    the raw bot logs: ticks, trades.jsonl, settle_calib.jsonl, adaptive.json, lag_log.jsonl
    ssh <vps> log                 the learn loop's log

## Your paper rule: the tune channel
The bot runs a paper rule named `hermes`: the comeback idea on constants you set. This is how what you learn reaches the bot
without waiting for the owner. Send a proposal:

    {"params": {"min_edge_c": 10, "min_ask_c": 10, "max_ask_c": 29, "min_secs": 120, "max_secs": 600, "cap_per_side": 8,
                "skip_range_pos": 0.8, "strong_mult": 2, "need_turn": true, "quiet_hours": [22, 23]},
     "why": "one line: what you saw in the trades or the chart data that this answers"}

- `min_edge_c`: cents the 15-minute-vol random walk must rate the side above its ask (5 to 25). `min_ask_c` / `max_ask_c`:
  the ask band in cents (5 to 30, 15 to 60). `min_secs` / `max_secs`: seconds left (60 to 400, 200 to 840).
  `cap_per_side`: entries a side a window, 15 s apart (1 to 12). `skip_range_pos`: skip when BTC sits at or above this share
  of its 60-minute range against the trade (0.5 to 1.01; 1.01 never skips). `strong_mult`: the $5 stake is multiplied by
  this on a strong turn: 3+ minute closes toward the side, bottom fifth of the hour's range the trade's way, or 15-minute
  vol under 0.8 of the hour's (1 to 3). `need_turn`: BTC's last minute must point toward the side. `quiet_hours`: UTC hours off.
- `tune.js` replays the proposal over every window in the harness at the ask and at +1c. It is accepted only with 100+
  entries in each half, $0.50 or more per $5 staked at +1c in each half, and the last 7 days positive. Accepted, the bot
  uses it from the next 15-minute window; its trades carry `paper hermes | tune <version>` in the note and
  `BTC 15 min (paper: hermes)` as the title. An accepted tune holds 3 hours before another can replace it.
- The replay is in-sample by the time you have looked at it twice. The paper record in `status` is the test: compare each
  tune's settled entries with `comeback (the live rule), same period`. Change the tune when the paper trades or the chart
  data give a reason (a band, an hour, a volatility state that keeps losing or winning across 30+ entries and agrees with
  the replay's halves), not to chase the best replay number. One proposal a run is plenty; `status` counts them.
- A tune that beats the live rule over 200+ settled entries at +1c is a finding for the owner: write the comparison in
  NOTES.md and put it first in your report. Only the owner changes the live rule.

## Goal
Ideas with positive after-fee expectancy per entry on the 15-minute market, proven on both halves of the data and still
positive in the last 7 days, handed to the owner as paper rules. Measure profit per $5 entry, not win rate: a side bought at
10-49c wins 30-40% of the time by construction and pays 1-9x when it does. A higher win rate means buying pricier sides,
which pay less; the fee takes a fixed slice either way. Ideas that fire several times a window are welcome when each entry
carries its own edge: repeats multiply the edge per entry, whichever sign it has (the lead idea's repeats lost $258 in twelve
hours; the comeback idea's repeats took the test half from +$185 to +$851).

## State on Dec 7
- Live rules: favourite (93c+), dip, chart call (paper only, CHART_LIVE=false). STRATEGY.md has every rule's record.
- Paper ideas running: `comeback` (the trailing side at 10-29c that the 15-minute-vol random walk rates 10c+ above its ask,
  2-10 min left, once BTC turned its way over the last minute, not 22-23 UTC, re-entering every 15 s up to 8 a side;
  COMEBACK_LIVE=true means it trades real money once the account holds $5) and the two favourite paper rules.
  Constants and docs sit at the top of src/main.rs.
- `comeback8` (paper only, since Dec 7): the same idea at 8c of edge, the neighbour the first report put ahead of the live
  constants. The book in REPORT.md compares the two on the same windows. Since Dec 7 evening both skip entries with BTC
  in the top fifth of its hour's range against the trade and stake double on a strong turn (STRATEGY.md, Dec 7 evening).
- `hermes` (paper only, since Dec 7): your rule, above. It starts on the live comeback's constants.
- `pullback`, `onecross`, `late` (paper only, since Dec 6 night): leader ideas from another study; STRATEGY.md has them.
- Retired Dec 6, numbers in STRATEGY.md: settlement at 45 s, jump, early leader with momentum, early leader after a pullback,
  and the lead idea (65% wins at 70c, -$258.63).
- Every classic chart pattern tested on 1,591 windows lost on both halves: momentum, breakouts, streaks, VWAP deviation,
  hourly trend, range fades. Do not re-test them as entries on their own; the quote already prices them.

## Layout
- `research/comeback_study/` the harness and its data: README.md explains the files, REPORT.md is the hourly output.
- `STRATEGY.md` every rule tried, with its numbers. Read it before testing anything; do not re-test what it rules out.
- `src/` the bot as deployed. `cargo test --release` must pass on anything you propose.
- `research/tuner.py` hourly replay of the live rules. `research/chart_call_study/` the Dec 5 study. `data/` older exports.

## How to learn
1. Start every session with `report` and `status`. The book table says what each rule did in the last 24 h and 7 days
   against its own estimate; the comeback scan says whether a neighbour of the live constants is winning on train, test and
   the last 7 days; `status` says how your tune is doing against the live rule on the same windows.
   Then read the new rows of `trades`: which entries lost, which won, and what the chart was doing (the note carries the
   seconds left, the chart's probability, the ask, BTC's distance from the strike, the last minute's turn and sigma).
2. Read strategies online, write each as a rule over q, score it with `score`. For a rule that needs a feature q lacks,
   add it in backtest.js (work on a `pull` copy, test on `data`, send the patch). Report train, test, last 7 days, both
   sides, windows, and how many variants you tried: with 30 cuts, two beat the fee by chance.
3. Worth a paper rule only when both halves are positive, 100+ windows each, the average profit per $5 entry beats $0.50
   after the fee, and the last 7 days agree in sign. Write it up in STRATEGY.md style with the constants it needs and a
   `shadow` rule for src/main.rs, and send it to the owner.
4. Prefer what the quote misprices: variance (the comeback) and latency (the lag log) are the two edges found so far.

## Rules for changes
- Do not edit `/opt/kalshirust`, `/var/lib/kalshirust` or any `.env` or key file. Do not restart `kalshi-bot`. (Your user cannot.)
- New ideas go in as paper rules (source `shadow` in src/main.rs) and need 200 paper trades ahead at +1c before anything else.
- Split every replay in halves or thirds and report all of them. State how many cuts were tried.
- Never raise stakes or loss stops, never change COMEBACK_LIVE or CHART_LIVE. The owner deploys.
- The one thing you change yourself is your paper rule's tune, through `tune`. It cannot place a real order.

## Owner's answers (Dec 7)
- (a) Yes: the cron run may use `ssh kalshi-bot report | trades | status | tune | score | data | log`. Nothing else over SSH.
- (b) The live comeback is no longer held to the mode's bets per window: it repeats to its own cap of 8 a side inside the
  $50 daily stop. The account is unfunded, so it is still paper. Your +1c and lag-row numbers on it are the ones the owner
  wants before funding: keep them first in the report.
- (c) to (f): still open with the owner.
