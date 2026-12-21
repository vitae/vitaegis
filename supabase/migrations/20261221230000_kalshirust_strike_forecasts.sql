-- One row per 15-minute market: the HUD's projected strike just before the boundary against the official strike Kalshi posted.

create table if not exists public.kalshirust_strike_forecasts (
  ticker text primary key,
  boundary_at timestamptz not null,
  projected double precision not null,
  sigma double precision,
  band_lo double precision,
  band_hi double precision,
  official double precision not null,
  error double precision not null,
  secs_to_post double precision,
  created_at timestamptz not null default now()
);

create index if not exists kalshirust_strike_forecasts_boundary on public.kalshirust_strike_forecasts (boundary_at desc);

alter table public.kalshirust_strike_forecasts enable row level security;
revoke all on public.kalshirust_strike_forecasts from anon, authenticated;
grant select, insert on public.kalshirust_strike_forecasts to service_role;
