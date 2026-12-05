-- KALSHIRUST pattern lab: how often a side of the 15-minute BTC market won, by what it asked
-- and how long was left, over every window the bot watched to its close (live table and archive).
-- Read by /api/kalshirust/patterns with the service role; one row per (seconds left, 10c price band).

create or replace function public.kalshirust_calibration()
returns table (
  secs_left integer,
  price_lo integer,
  n integer,
  avg_ask_cents numeric,
  win_pct numeric,
  ev_cents numeric,
  windows integer
)
language sql
stable
set search_path = public
as $$
  with allrows as (
    select ticker, created_at, seconds_to_close, yes_ask_cents, no_ask_cents, spot, strike, message
      from kalshirust_events_archive
     where kind = 'status' and source = 'bot' and ticker like 'KXBTC15M%'
    union all
    select ticker, created_at, seconds_to_close, yes_ask_cents, no_ask_cents, spot, strike, message
      from kalshirust_events
     where kind = 'status' and source = 'bot' and ticker like 'KXBTC15M%'
  ), closes as (
    select distinct on (ticker) ticker, (spot >= strike) as yes_won
      from allrows
     where seconds_to_close = 0 and message like 'settled %' and spot is not null and strike is not null
     order by ticker, created_at desc
  ), marks as (
    select unnest(array[720, 540, 360, 240, 120, 60]) as m
  ), obs as (
    select distinct on (a.ticker, k.m) k.m, a.yes_ask_cents as ya, a.no_ask_cents as na, c.yes_won
      from allrows a
      join closes c using (ticker)
      join marks k on abs(a.seconds_to_close - k.m) <= 25
     where a.yes_ask_cents is not null and a.no_ask_cents is not null
     order by a.ticker, k.m, abs(a.seconds_to_close - k.m)
  ), sides as (
    select m, ya as px, yes_won as win from obs
    union all
    select m, na as px, not yes_won as win from obs
  )
  select m::integer,
         (least(width_bucket(px, 0, 100, 10), 10) * 10 - 10)::integer,
         count(*)::integer,
         round(avg(px)::numeric, 1),
         round(100 * avg(win::int)::numeric, 1),
         round((100 * avg(win::int) - avg(px) - avg(7.0 * px / 100 * (1 - px / 100.0)))::numeric, 2),
         (select count(*) from closes)::integer
    from sides
   where px between 1 and 99
   group by 1, 2
   order by 1 desc, 2;
$$;

revoke all on function public.kalshirust_calibration() from public, anon, authenticated;
grant execute on function public.kalshirust_calibration() to service_role;
