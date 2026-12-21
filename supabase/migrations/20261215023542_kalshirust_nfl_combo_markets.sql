create table if not exists public.kalshirust_nfl_combo_markets (
  ticker text primary key,
  title text,
  legs jsonb not null,
  n_legs integer not null,
  volume double precision not null default 0,
  last_price double precision,
  yes_ask double precision,
  close_time timestamptz,
  first_seen timestamptz not null default now(),
  last_trade timestamptz,
  result text,
  settled_at timestamptz
);
create index if not exists kalshirust_nfl_combo_markets_volume on public.kalshirust_nfl_combo_markets (volume desc);
alter table public.kalshirust_nfl_combo_markets enable row level security;
grant select, insert, update, delete on public.kalshirust_nfl_combo_markets to service_role;
