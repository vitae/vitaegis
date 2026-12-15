-- NFL picks tracker for /kalshirust: our leg ratings as they stood at kickoff, the combo ladder per week, and large
-- NFL trades from Kalshi's public trade feed, each scored once Kalshi settles the market. Written by
-- /api/kalshirust/nfl/tick (Vercel cron). Picks only: nothing here is an order.
create table if not exists public.kalshirust_nfl_picks (
  ticker text primary key,
  game_id text not null,
  game text not null,
  kickoff timestamptz not null,
  kind text not null,
  label text not null,
  team text,
  ask double precision not null,
  p double precision not null,
  edge double precision not null,
  rated_at timestamptz not null default now(),
  result text,
  settled_at timestamptz
);
create index if not exists kalshirust_nfl_picks_open on public.kalshirust_nfl_picks (kickoff) where result is null;

create table if not exists public.kalshirust_nfl_combos (
  id text primary key,
  week integer not null,
  n_legs integer not null,
  legs text[] not null,
  labels text[] not null,
  first_kickoff timestamptz not null,
  chance double precision not null,
  price double precision not null,
  made_at timestamptz not null default now(),
  won boolean,
  settled_at timestamptz
);

create table if not exists public.kalshirust_nfl_trades (
  trade_id text primary key,
  ticker text not null,
  title text,
  ts timestamptz not null,
  side text not null,
  price double precision not null,
  contracts double precision not null,
  notional double precision not null,
  result text,
  settled_at timestamptz
);
create index if not exists kalshirust_nfl_trades_ts on public.kalshirust_nfl_trades (ts desc);
create index if not exists kalshirust_nfl_trades_open on public.kalshirust_nfl_trades (ts) where result is null;

create table if not exists public.kalshirust_nfl_state (
  id integer primary key default 1,
  trades_since timestamptz,
  picks_at timestamptz,
  gaps integer not null default 0
);

alter table public.kalshirust_nfl_picks enable row level security;
alter table public.kalshirust_nfl_combos enable row level security;
alter table public.kalshirust_nfl_trades enable row level security;
alter table public.kalshirust_nfl_state enable row level security;
grant select, insert, update, delete on public.kalshirust_nfl_picks to service_role;
grant select, insert, update, delete on public.kalshirust_nfl_combos to service_role;
grant select, insert, update, delete on public.kalshirust_nfl_trades to service_role;
grant select, insert, update, delete on public.kalshirust_nfl_state to service_role;

-- Kalshi combo markets with at least one NFL leg, seen trading on the public feed; ranked by Kalshi's volume.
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
