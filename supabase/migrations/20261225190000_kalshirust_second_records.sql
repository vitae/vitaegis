-- Records for a second bot host (KALSHIRUST_RECORDS=2, the Kalshi VPS), kept apart from the main bot's.
-- Market data (ticks, markets, picks, window scores) stays shared and is written by the main bot only.
create table if not exists kalshirust2_config (like kalshirust_config including all);
insert into kalshirust2_config (id, mode, desired_state) values (1, 'NORMAL', 'stopped') on conflict (id) do nothing;
create table if not exists kalshirust2_events (like kalshirust_events including all);
create table if not exists kalshirust2_orders (like kalshirust_orders including all);
create table if not exists kalshirust2_app_trades (like kalshirust_app_trades including all);
create table if not exists kalshirust2_combos (like kalshirust_combos including all);
alter table kalshirust2_config enable row level security;
alter table kalshirust2_events enable row level security;
alter table kalshirust2_orders enable row level security;
alter table kalshirust2_app_trades enable row level security;
alter table kalshirust2_combos enable row level security;
