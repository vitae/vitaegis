-- Order-flow features on each bot heartbeat (Coinbase taker flow and top-of-book imbalance, Kalshi depth), logged to test later.
alter table public.kalshirust_events add column if not exists features jsonb;
