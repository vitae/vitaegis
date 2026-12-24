-- Win gauge (Dec 24): one row per 15-minute BTC window, written by the bot. sigma_peak is the leading side's furthest reading
-- (sigmas ahead of the strike) while Forecast may buy (405-840 s left), with the volatility state, the measured win chance of a
-- leader that far ahead, and the win-streak zone flag at that moment. Display only: no rule reads it. Read by /api/kalshirust/gauge.
create table if not exists public.kalshirust_window_scores (
  close_time timestamptz primary key,
  ticker text not null,
  strike double precision,
  side text,
  sigma_peak double precision,
  secs_left integer,
  gate double precision,
  zone text,
  win_chance double precision,
  mult double precision,
  vol_ratio double precision,
  vol_state text,
  vol_1h_usd double precision,
  crosses integer,
  streak integer,
  streak_zone boolean,
  updated_at timestamptz not null default now()
);
alter table public.kalshirust_window_scores enable row level security;
