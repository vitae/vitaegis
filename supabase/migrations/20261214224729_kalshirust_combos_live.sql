-- Real-money combos (Dec 14, owner: real money only on the 7-leg ETH SOL XRP DOGE BNB HYPE ZEC combo).
alter table public.kalshirust_combos
  add column if not exists live boolean not null default false,
  add column if not exists live_status text,
  add column if not exists live_quote_id text,
  add column if not exists live_side_ok boolean;
