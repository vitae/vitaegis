-- Fresh start for /kalshirust on Dec 5 2026, when the early favourite rule went live with real money.
-- Every row moves to kalshirust_events_archive. Nothing is destroyed.
with moved as (
  delete from kalshirust_events
  returning id, created_at, kind, source, mode, live, ticker, title, subtitle, close_time, seconds_to_close, spot, strike, cap_strike, strike_type, vol_window, yes_bid_cents, yes_ask_cents, no_ask_cents, model_prob, edge_cents, side, price_cents, count, cost_cents, fee_cents, client_order_id, order_id, result, pnl_cents, message
)
insert into kalshirust_events_archive (id, created_at, kind, source, mode, live, ticker, title, subtitle, close_time, seconds_to_close, spot, strike, cap_strike, strike_type, vol_window, yes_bid_cents, yes_ask_cents, no_ask_cents, model_prob, edge_cents, side, price_cents, count, cost_cents, fee_cents, client_order_id, order_id, result, pnl_cents, message)
select * from moved;
