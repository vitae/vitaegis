-- Calm vs choppy gauge (Dec 15): how many times BTC crossed the strike in each settled 15-minute window.
-- A cross is BTC moving from more than $10 above the strike to more than $10 below, or back (the same band as the
-- bot's paper choppy-window skip). Filled incrementally by kalshirust_chop_refresh(), called by /api/kalshirust/chop.

create table if not exists public.kalshirust_window_chop (
  close_time timestamptz primary key,
  crosses integer not null,
  ticks integer not null,
  open_spot double precision,
  close_spot double precision
);

alter table public.kalshirust_window_chop enable row level security;

create or replace function public.kalshirust_chop_refresh(p_days integer default 8)
returns integer language plpgsql security definer set search_path = public set statement_timeout = '50s' as $$
declare
  n integer;
  since timestamptz;
begin
  select greatest(coalesce(max(close_time), now() - make_interval(days => p_days)), now() - make_interval(days => p_days))
    into since from kalshirust_window_chop;
  with t as (
    select close_time ct, created_at at, spot, strike,
      case when spot > strike + 10 then 1 when spot < strike - 10 then -1 end sg
    from kalshirust_events
    where kind = 'status' and spot > 30000 and strike > 30000 and seconds_to_close between 0 and 900
      and close_time > since and close_time < now() - interval '30 seconds'
      and created_at > since - interval '16 minutes'
  ),
  g as (select *, count(sg) over (partition by ct order by at) gid from t),
  l as (select *, max(sg) over (partition by ct, gid) lastsg from g),
  p as (select *, lag(lastsg) over (partition by ct order by at) prev from l),
  w as (
    select ct,
      sum(case when sg is not null and prev is not null and prev <> sg then 1 else 0 end) crosses,
      count(*) ticks,
      (array_agg(spot order by at))[1] open_spot,
      (array_agg(spot order by at desc))[1] close_spot
    from p group by ct
  )
  insert into kalshirust_window_chop (close_time, crosses, ticks, open_spot, close_spot)
  select ct, crosses, ticks, open_spot, close_spot from w where ticks >= 60
  on conflict (close_time) do nothing;
  get diagnostics n = row_count;
  return n;
end
$$;

revoke all on function public.kalshirust_chop_refresh(integer) from public, anon, authenticated;
