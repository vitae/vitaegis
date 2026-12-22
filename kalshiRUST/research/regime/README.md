# Regime learning (shadow only)

1. Export the replay (run where `psql` can reach Supabase; ~1M rows for 12 days):

   psql "$SUPABASE_DB_URL" -c "\copy (select ts,ticker,secs_left,strike,yes_bid,yes_ask,brti,cb_px,kraken_px,bitstamp_px,gemini_px,cb_net,cb_vol,kraken_net,kraken_vol,bitstamp_net,bitstamp_vol,cb_bid25,cb_ask25,k_yes_depth5,k_no_depth5 from kalshirust_ticks_1s order by ts) to 'ticks.csv' csv header"

2. Fit, report, export: `cargo run --release --bin regime -- ticks.csv --out out/ [--slip 0.01 --buffer 0.01 --step 30]`
   Writes `out/REPORT.md` and `out/regime_config.json` (versioned, shadow_only, enable_live false).
3. Shadow: copy `regime_config.json` next to the bot (or set REGIME_CONFIG) and restart. The bot prints `[REGIME-SHADOW]` JSON lines
   (first TRADE per window, and one settled line per window with hypothetical PnL). No orders are placed; `live_allowed()` needs
   `enable_live`, `shadow_only:false` in the file AND REGIME_LIVE=1, and nothing calls it yet.
