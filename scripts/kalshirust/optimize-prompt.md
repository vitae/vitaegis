You are the twice-daily optimizer for the Kalshi 15-minute Bitcoin bot in kalshiRUST/. Read kalshiRUST/STRATEGY.md and
kalshiRUST/research/learn/HERMES.md first. Goal, in the owner's words: more profit, fewer losses toward zero, and know which windows to skip.
Make AT MOST ONE focused change to kalshiRUST/src that the panel output and the data support with counts that held on both earlier and
later days. The owner does not want more windows skipped (lost profit): prefer fixes to entry timing, price, side or size, and skip a window only when the evidence is overwhelming. Keep the owner's standing rules: Late and Hermes stay paper only; one side
per window; no bet inside $25 of strike with 5+ minutes left. Run `cargo test` and `cargo build`; if either fails, undo the change.
Add a one-line entry to STRATEGY.md with the evidence. If the data does not clearly support a change, change nothing.

Current state (Dec 24, owner decisions; do not undo any of it):
- The bot is LIVE with real money on Fitted, Forecast, Learn buy 1 and Analog: flat 30% of balance, switching to quarter Kelly capped at 10% after the first real loss (build 907ac76 and later).
- The Hermes trading rule is being removed completely (the rule only; the Hermes server, its loss reviews and its reports stay). Do not re-add it.
- Late stays paper only. Never raise stakes, loosen a skip or add a new real-money rule. The owner does not want more windows skipped (lost profit): prefer fixes to entry timing, price, side or size, and skip a window only when the evidence is overwhelming.
- Read STRATEGY.md for the latest entries before editing; if main already holds a change that covers what the panel suggests, change nothing.
