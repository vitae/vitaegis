create table if not exists public.kalshirust_combos (
  id uuid primary key,
  ts timestamptz not null default now(),
  close_ts timestamptz not null,
  rule text not null,
  secs_left integer,
  legs jsonb not null,
  n_legs integer,
  wanted_legs integer,
  collection text,
  combo_ticker text,
  quotes integer,
  quoted_ask double precision,
  legs_ask double precision,
  legs_mid double precision,
  price double precision not null,
  priced_by text,
  stake double precision,
  contracts double precision not null,
  fee double precision,
  note text,
  won boolean,
  pnl double precision,
  settled_at timestamptz
);
create index if not exists kalshirust_combos_close_ts on public.kalshirust_combos (close_ts desc);
alter table public.kalshirust_combos enable row level security;

create table if not exists public.kalshirust_markets_2s (
  ts timestamptz primary key,
  data jsonb not null
);
alter table public.kalshirust_markets_2s enable row level security;
grant select, insert, update on public.kalshirust_combos to service_role;
grant select, insert, delete on public.kalshirust_markets_2s to service_role;
