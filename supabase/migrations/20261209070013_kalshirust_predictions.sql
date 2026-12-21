-- The bot's up/down call each minute from 14 to 5 minutes left in every BTC 15-minute window, read from its
-- 5-second heartbeats whether or not it trades, with the settled result. /api/kalshirust/predictions scores them.
create or replace function public.kalshirust_predictions(p_hours int default 168)
returns table (ticker text, close_time timestamptz, result text, calls jsonb)
language sql
stable
set work_mem = '16MB'
as $$
  with beats as materialized (
    select e.ticker, e.close_time, e.created_at, e.seconds_to_close, e.model_prob,
           e.yes_bid_cents, e.yes_ask_cents, e.spot, e.strike,
           round(e.seconds_to_close / 60.0)::int as mins
    from public.kalshirust_events e
    where e.kind = 'status' and e.source = 'bot' and e.ticker like 'KXBTC15M%'
      and e.created_at >= now() - make_interval(hours => p_hours)
      and e.seconds_to_close between 290 and 850
  ), picked as materialized (
    select distinct on (b.ticker, b.mins) b.*
    from beats b
    where abs(b.seconds_to_close - b.mins * 60) <= 10
    order by b.ticker, b.mins, abs(b.seconds_to_close - b.mins * 60), b.created_at
  ), settled as materialized (
    select distinct on (e.ticker) e.ticker,
           case when e.message like 'settled % (YES)%' then 'yes'
                when e.message like 'settled % (NO)%' then 'no' end as result
    from public.kalshirust_events e
    where e.kind = 'status' and e.source = 'bot' and e.seconds_to_close = 0
      and e.message like 'settled %'
      and e.created_at >= now() - make_interval(hours => p_hours)
    order by e.ticker, e.created_at desc
  )
  select p.ticker, max(p.close_time), s.result,
         jsonb_object_agg(p.mins, jsonb_build_object(
           'p', p.model_prob, 'bid', p.yes_bid_cents, 'ask', p.yes_ask_cents,
           'spot', p.spot, 'strike', p.strike))
  from picked p
  left join settled s on s.ticker = p.ticker
  group by p.ticker, s.result
  order by max(p.close_time) desc nulls last
$$;

revoke all on function public.kalshirust_predictions(int) from public, anon, authenticated;
grant execute on function public.kalshirust_predictions(int) to service_role;
