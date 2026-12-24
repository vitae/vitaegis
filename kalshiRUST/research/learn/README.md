# Comeback study (Dec 6 2026): the harness for testing any 15-minute BTC idea

Data (all in this folder):
- `quotes.csv`: 113,933 Kalshi quotes the bot logged every 15 s, Nov 2 to Dec 6: ticker, time, seconds to
  close, yes bid, yes ask, no ask, Coinbase spot, strike. `closes.csv`: the 1,591 settled windows (spot vs
  strike at close). `candles.csv`: Coinbase BTC-USD one-minute candles from Oct 1 (`node fetch-candles.js
  candles.csv 2026-10-01T00:00:00Z` refreshes it; public API, no key).

Scripts (Node 18+, no packages):
- `backtest.js dump`: builds chart features for every quote from the completed candles before it
  (returns over 1 to 60 min, 15 and 60 min realized vol, z-score to the strike, range position, streak,
  VWAP, EMA, hour) and scores every rule in `rules.json` at $5 a trade with the Kalshi fee, trained on
  windows before Nov 24 and tested after. Writes `features.json`. Add ideas to `rules.json` as JS
  expressions over `q` returning 'yes', 'no' or null.
- `vol-grid.js`, `vol-grid2.js`, `compare.js`: the grid that found the comeback idea and its ask band.
- `improve.js`: filters and take-profit exits on the comeback entries. `combo.js`: the tuning grid.
- `freq.js`: how often the tuned idea fires, by day and UTC hour.

Findings so far: every classic chart pattern (momentum, breakouts, streaks, VWAP, trend, range fades)
lost on both halves; the Kalshi quote already prices them. The trailing side at 10c to 49c, 2 to 10 min
left, rated 10c+ above its ask by a random walk at the last 15 minutes' vol, once BTC turns its way,
not in 22-23 UTC: 468 entries 34% +$700 train, 206 entries 35% +$851 test. Take-profit exits lose at
every level. Read ../../STRATEGY.md for the whole record before testing anything.

## The hourly loop (added Dec 6, evening)
- `refresh.js`: appends the bot's newest quotes (from its journal), settled windows (from its calibration log) and Coinbase
  candles to the CSVs. `learn.js` runs it first; it is safe to rerun.
- `learn.js`: refresh, rebuild `features.json`, re-score every rule in `rules.json` on train / test / last 7 days, measure every
  live and paper rule in the bot's trade log against its own win estimate, scan the comeback constants against their neighbours,
  and write `REPORT.md`. Cron runs it every 15 minutes as the `hermes` user; `learn.log` keeps one line per run.
- `tune.js`: Hermes's tune gate (`ssh <vps> tune` and `status`). It replays a proposal for the bot's `hermes` paper rule and
  writes `/var/lib/kalshirust-hermes/tune.json` only when the proposal passes the gates; HERMES.md has the format.
- `backtest.js --rules f.json` scores any rules file against the cached features (seconds, not minutes). This is what
  `ssh <vps> score` runs.
- `skip.js`: Hermes's loss review (`ssh <vps> losses`) and the gate for skips on the $1,000 paper account (`skip`, `unskip`,
  `skips`). Reads https://www.vitaegis.com/api/kalshirust/reviews; writes `/var/lib/kalshirust-hermes/skips.json` only on
  an accepted proposal. HERMES.md has the format.

## Two-model panel (Dec 23)
- `panel.js`: after Hermes's loss review, Claude and Gemini each read the same briefing (30-day rule table, last 2 days of losses,
  BTC chart regime from candles.csv) and answer with findings and at most 2 skips. A skip goes to `skip.js` only when both models
  propose the same rule on the same fields (the tighter threshold is used) and it still has to pass the day-split gate. Paper only.
  Needs ANTHROPIC_API_KEY and GEMINI_API_KEY on the Hermes box; `node panel.js --dry` writes `panel/<stamp>.md` and submits nothing.

## After-every-loss review (Dec 24)
- `postmortem.js`: cron every 10 minutes on the Hermes box. For each new losing bot trade (real or paper) it builds the chart at entry, the 25 closest earlier trades of the same rule and side, and the other trades in that window, asks Claude for the cause and one change, saves it to `postmortem/postmortems.jsonl`, and posts the newest 6 to the HUD's Hermes section. Suggestions only; nothing here changes the bot. `--dry` prints the briefing.
