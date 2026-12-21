-- Win rate against price for both sides, by price band and order-flow bucket, over the last 7 days of 1-second ticks
-- with 120 to 540 s left. Ticks within a window are not independent: read `windows`, not `ticks`, as the sample size.
create or replace view public.kalshirust_margin_gaps with (security_invoker = true) as
with outcomes as (
  select distinct on (ticker) ticker, result from public.kalshirust_events
  where kind = 'settle' and result is not null and ticker like 'KXBTC15M-%' and created_at > now() - interval '8 days'
  order by ticker, created_at desc
), ticks as (
  select t.ticker, o.result, t.cb_ofi, t.yes_bid, t.yes_ask,
    (t.hl_px - coalesce(t.cbm_px, t.cb_px)) / nullif(coalesce(t.cbm_px, t.cb_px), 0) * 10000.0 as hl_lead_bps
  from public.kalshirust_ticks_1s t
  join outcomes o on o.ticker = t.ticker
  where t.ts > now() - interval '7 days' and t.secs_left between 120 and 540
), contracts as (
  select k.ticker, c.side, c.price, (k.result = c.side)::int as won,
    case when k.hl_lead_bps >= 3.0 and k.cb_ofi > 0 then 'strong bullish flow'
         when k.hl_lead_bps <= -3.0 and k.cb_ofi < 0 then 'strong bearish flow'
         else 'neutral flow' end as flow
  from ticks k
  cross join lateral (values ('yes', k.yes_ask), ('no', 1.0 - k.yes_bid)) as c(side, price)
  where c.price >= 0.15 and c.price < 0.855
)
select side,
  case when price < 0.295 then '15-29c' when price < 0.495 then '30-49c' when price < 0.695 then '50-69c' else '70-85c' end as price_band,
  flow,
  count(*) as ticks,
  count(distinct ticker) as windows,
  round((100.0 * avg(won))::numeric, 1) as win_rate_pct,
  round((100.0 * avg(price))::numeric, 1) as avg_price_cents,
  round((100.0 * avg(won - price - 0.07 * price * (1 - price)))::numeric, 2) as net_edge_cents_per_contract
from contracts
group by 1, 2, 3
order by net_edge_cents_per_contract desc;

revoke all on public.kalshirust_margin_gaps from anon, authenticated;
grant select on public.kalshirust_margin_gaps to service_role;
