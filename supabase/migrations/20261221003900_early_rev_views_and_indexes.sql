-- 48-hour early_rev diagnostics. Already present in the live database; kept here so the repo matches it.
create index if not exists idx_kalshirust_ticks_1s_ts on public.kalshirust_ticks_1s (ts desc);
create index if not exists idx_kalshirust_events_kind_created_at on public.kalshirust_events (kind, created_at desc);

alter table public.kalshirust_ticks_1s set (autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.01);
alter table public.kalshirust_events set (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);

create or replace view public.kalshirust_early_rev_base with (security_invoker = true) as
with trades as (
  select id, created_at,
    case when live then 'LIVE' when client_order_id like 'sim-%' then 'SIM' else 'PAPER' end as account,
    ticker, side,
    case when side = 'yes' then 1.0 else -1.0 end as dir,
    case when pnl_cents > 0 then 'WIN' else 'LOSS' end as outcome,
    case when price_cents between 15 and 19 then '15-19c' when price_cents between 20 and 24 then '20-24c'
         when price_cents between 25 and 28 then '25-28c' else 'other' end as price_band,
    case when seconds_to_close < 240 then '2-4m (120-239s)' when seconds_to_close < 360 then '4-6m (240-359s)'
         when seconds_to_close < 480 then '6-8m (360-479s)' else '8-9m (480-540s)' end as time_bucket,
    price_cents, cost_cents, fee_cents, pnl_cents,
    close_time - make_interval(secs => seconds_to_close::double precision) as entry_ts
  from public.kalshirust_events
  where kind = 'settle' and created_at >= now() - interval '48 hours' and pnl_cents is not null
    and (case when client_order_id like 'sim-%' or client_order_id like 'shadow-%' then split_part(client_order_id, '-', 2)
              else split_part(client_order_id, '-', 1) end) = 'early_rev'
)
select t.id, t.created_at, t.account, t.ticker, t.side, t.dir, t.outcome, t.price_band, t.time_bucket,
  t.price_cents, t.cost_cents, t.fee_cents, t.pnl_cents, t.entry_ts,
  t.dir::double precision * ((px.hl_px - coalesce(px.cbm_px, px.cb_px)) / nullif(coalesce(px.cbm_px, px.cb_px), 0) * 10000.0) as signed_hl_lead_bps,
  t.dir::double precision * ofi.cb_ofi10 as signed_cb_ofi10,
  t.dir::double precision * ((px.cb_bid10 - px.cb_ask10) / nullif(px.cb_bid10 + px.cb_ask10, 0)) as signed_cb_imb10
from trades t
left join lateral (
  select k.hl_px, k.cbm_px, k.cb_px, k.cb_bid10, k.cb_ask10 from public.kalshirust_ticks_1s k
  where k.ts >= t.entry_ts - interval '2 seconds' and k.ts <= t.entry_ts order by k.ts desc limit 1
) px on true
left join lateral (
  select sum(k.cb_ofi) as cb_ofi10 from public.kalshirust_ticks_1s k
  where k.ts >= t.entry_ts - interval '9 seconds' and k.ts <= t.entry_ts
) ofi on true;

create or replace view public.kalshirust_early_rev_microstructure with (security_invoker = true) as
select account, outcome, count(*) as trades, round(avg(price_cents), 1) as avg_entry_cents,
  round(avg(signed_hl_lead_bps)::numeric, 2) as avg_hl_lead_bps,
  round(percentile_cont(0.5) within group (order by signed_hl_lead_bps)::numeric, 2) as median_hl_lead_bps,
  round(avg(signed_cb_ofi10)::numeric, 2) as avg_cb_ofi10_btc,
  round(percentile_cont(0.5) within group (order by signed_cb_ofi10)::numeric, 2) as median_cb_ofi10_btc,
  round(avg(signed_cb_imb10)::numeric, 3) as avg_cb_imb10,
  round(percentile_cont(0.5) within group (order by signed_cb_imb10)::numeric, 3) as median_cb_imb10,
  round(sum(pnl_cents)::numeric / 100.0, 2) as net_pnl_dollars
from public.kalshirust_early_rev_base
group by account, outcome
order by account, outcome desc;

create or replace view public.kalshirust_early_rev_grid with (security_invoker = true) as
select account, price_band, time_bucket, count(*) as trades,
  count(*) filter (where pnl_cents > 0) as wins,
  count(*) filter (where pnl_cents <= 0) as losses,
  round(100.0 * count(*) filter (where pnl_cents > 0)::numeric / count(*)::numeric, 1) as win_rate_pct,
  round(avg(price_cents), 1) as avg_entry_cents,
  round(sum(pnl_cents)::numeric / 100.0, 2) as net_pnl_dollars,
  round(100.0 * sum(pnl_cents)::numeric / nullif(sum(cost_cents + fee_cents), 0)::numeric, 1) as roi_pct
from public.kalshirust_early_rev_base
group by account, price_band, time_bucket
order by account, price_band, time_bucket;

revoke all on public.kalshirust_early_rev_base, public.kalshirust_early_rev_microstructure, public.kalshirust_early_rev_grid from anon, authenticated;
grant select on public.kalshirust_early_rev_base, public.kalshirust_early_rev_microstructure, public.kalshirust_early_rev_grid to service_role;

analyze public.kalshirust_ticks_1s;
analyze public.kalshirust_events;
