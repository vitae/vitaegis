create or replace function public.kalshirust_risk_extras(p_since timestamptz)
returns table (
  close_time timestamptz,
  ticker text,
  side text,
  secs_left integer,
  sigma_peak double precision,
  price double precision,
  yes_won boolean
)
language sql
stable
as $$
  select s.close_time, s.ticker, s.side, s.secs_left, s.sigma_peak,
    case when s.side = 'yes' then t.yes_ask else 1 - t.yes_bid end as price,
    f.yes_bid >= 0.5 as yes_won
  from public.kalshirust_window_scores s
  join lateral (
    select k.yes_bid, k.yes_ask from public.kalshirust_ticks_1s k
    where k.ticker = s.ticker and k.secs_left between s.secs_left - 1 and s.secs_left + 1
    order by abs(k.secs_left - s.secs_left) limit 1
  ) t on true
  join lateral (
    select k.yes_bid from public.kalshirust_ticks_1s k
    where k.ticker = s.ticker order by k.ts desc limit 1
  ) f on true
  where s.close_time >= p_since
    and s.close_time < now() - interval '1 minute'
    and s.sigma_peak >= 0.9 and s.sigma_peak < 1.0
    and s.secs_left between 405 and 840
  order by s.close_time desc
  limit 300;
$$;
