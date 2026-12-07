# KALSHIRUST: brief for Hermes (Dec 6 2026, evening)
A Rust bot trades Kalshi's 15-minute Bitcoin market (KXBTC15M) with real money from this VPS. Beside it you have a research
workspace that refreshes itself every hour from the bot's own logs, and a scorer that tests any idea against 1,590+ real
windows at the real fee. Nothing you run here trades. The owner deploys.

## What you can do, over SSH
Your key runs one command a connection, as the unprivileged `hermes` user (no sudo, no shell, nothing writable outside
/home/hermes). `<vps>` is the host your key is set up for.

    ssh <vps> report              REPORT.md, rebuilt hourly: the book by rule, the comeback drift check, every rule re-scored
    ssh <vps> score < rules.json  score your own rules in seconds. JSON array of {"name", "expr"}; expr is JavaScript over
                                  q and Phi (the quote's fields are listed at the top of research/comeback_study/backtest.js)
    ssh <vps> data > data.tgz     quotes.csv, closes.csv, candles.csv (about 16 MB) to work offline with the same scripts
    ssh <vps> pull > ws.tgz       this workspace: HERMES.md, STRATEGY.md, src/, research/ (code and docs, no data)
    ssh <vps> export > raw.tgz    the raw bot logs: ticks, trades.jsonl, settle_calib.jsonl, adaptive.json, lag_log.jsonl
    ssh <vps> log                 the learn loop's log

## Goal
Ideas with positive after-fee expectancy per entry on the 15-minute market, proven on both halves of the data and still
positive in the last 7 days, handed to the owner as paper rules. Measure profit per $5 entry, not win rate: a side bought at
10-49c wins 30-40% of the time by construction and pays 1-9x when it does. A higher win rate means buying pricier sides,
which pay less; the fee takes a fixed slice either way. Ideas that fire several times a window are welcome when each entry
carries its own edge: repeats multiply the edge per entry, whichever sign it has (the lead idea's repeats lost $258 in twelve
hours; the comeback idea's repeats took the test half from +$185 to +$851).

## State on Dec 6
- Live rules: favourite (93c+), dip, chart call (paper only, CHART_LIVE=false). STRATEGY.md has every rule's record.
- Paper ideas running: `comeback` (the trailing side at 10-29c that the 15-minute-vol random walk rates 10c+ above its ask,
  2-10 min left, once BTC turned its way over the last minute, not 22-23 UTC, re-entering every 15 s up to 8 a side;
  COMEBACK_LIVE=true means it trades real money once the account holds $5) and the two favourite paper rules.
  Constants and docs sit at the top of src/main.rs.
- `comeback8` (paper only, since Dec 7): the same idea at 8c of edge, the neighbour the first report put ahead of the live
  constants. The book in REPORT.md compares the two on the same windows. Since Dec 7 evening both skip entries with BTC
  in the top fifth of its hour's range against the trade and stake double on a strong turn (STRATEGY.md, Dec 7 evening).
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
1. Start every session with `report`. The book table says what each rule did in the last 24 h and 7 days against its own
   estimate; the comeback scan says whether a neighbour of the live constants is winning on train, test and the last 7 days.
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
