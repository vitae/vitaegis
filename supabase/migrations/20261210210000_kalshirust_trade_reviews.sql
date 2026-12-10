-- Hermes's loss review (Dec 10): one row per settled bot trade (live, the $1,000 paper account, and the paper rules'
-- research records), with what the chart looked like at entry and what BTC did afterwards. Losing rows get a cause.
-- Filled incrementally by kalshirust_review_refresh() (called by /api/kalshirust/reviews), so only new settles are read.
-- Every side-signed number is from the bought side's point of view: positive = in the trade's favour.

create table if not exists public.kalshirust_trade_reviews (
  id uuid primary key,                   -- the settle row's id in kalshirust_events
  client_order_id text,
  account text not null,                 -- live | sim (the $1,000 paper account) | paper (a rule's research record)
  rule text not null,
  ticker text not null,
  side text not null,
  entry_at timestamptz not null,
  secs_left integer,
  price_c integer,
  stake_cents integer,
  won boolean not null,
  pnl_cents integer,
  lead_pct double precision,             -- BTC distance past the strike, % (negative = behind)
  z double precision,                    -- the same in the engine's sigmas to the close
  move60 double precision,               -- BTC % move over the last 60 / 180 / 300 s
  move180 double precision,
  move300 double precision,
  range15 double precision,              -- 0..1 position in the last 15 min range, 1 = at the extreme in the trade's favour
  flow60 double precision,               -- Coinbase taker buys minus sells over 60 s as a share of volume
  book_imb double precision,             -- Coinbase top-of-book imbalance
  imb25 double precision,                -- Coinbase book within 25 bps of the mid
  ofi60 double precision,                -- Coinbase order flow imbalance, BTC, 60 s
  k_depth double precision,              -- Kalshi bids within 5c: (this side - other side) / both
  first_against_secs integer,            -- seconds left when BTC first went to the wrong side after entry (null = never)
  crosses integer,                       -- strike crossings after entry
  worst_pct double precision,            -- worst side-signed distance after entry, %
  cause text,
  reviewed_at timestamptz not null default now()
);

create index if not exists kalshirust_trade_reviews_entry_idx on public.kalshirust_trade_reviews (entry_at desc);
alter table public.kalshirust_trade_reviews enable row level security;

create or replace function public.kalshirust_review_cause(
  p_won boolean, p_price_c integer, p_z double precision, p_move60 double precision, p_move180 double precision,
  p_first_against integer, p_secs_left integer
) returns text language sql immutable as $$
  select case
    when p_won and p_first_against is null then 'clean win'
    when p_won then 'won after BTC went against it'
    when p_price_c < 50 then 'long shot: the trailing side never came back'
    when p_z is not null and p_z < 0.6 then 'bought too close to the strike (under 0.6 sigma)'
    when coalesce(p_move60, 0) < 0 and coalesce(p_move180, 0) < 0 then 'BTC was already moving against it at entry'
    when p_first_against is null then 'lost on the settlement average'
    when p_first_against <= 60 then 'reversed in the last minute'
    when p_first_against <= 300 then 'reversed 1 to 5 minutes before the close'
    else 'reversed with 5+ minutes left'
  end
$$;

create or replace function public.kalshirust_review_refresh(p_days integer default 14)
returns integer language plpgsql security definer set search_path = public set statement_timeout = '50s' as $$
declare n integer;
begin
  with t as (
    select e.id, e.client_order_id, e.ticker, e.side, e.price_cents, e.cost_cents, e.pnl_cents, e.strike,
      e.seconds_to_close, e.close_time - make_interval(secs => e.seconds_to_close) as entry_at,
      case when e.source = 'bot' then 'live' when e.client_order_id like 'sim-%' then 'sim' else 'paper' end as account,
      regexp_replace(split_part(e.message, ' |', 1), '^(paper|sim) ', '') as rule,
      case when e.side = 'yes' then 1 else -1 end as sg
    from kalshirust_events e
    where e.kind = 'settle' and e.source in ('bot', 'shadow') and e.pnl_cents is not null
      and e.close_time is not null and e.seconds_to_close > 0 and e.strike > 0
      and e.created_at > now() - make_interval(days => p_days)
      and not exists (select 1 from kalshirust_trade_reviews r where r.id = e.id)
    limit 2000
  ), ent as (
    select t.*, s.spot, s.vol_window, s.features as f,
      (select p.spot from kalshirust_events p where p.kind = 'status' and p.source = 'bot' and p.spot > 30000
         and p.created_at <= t.entry_at - interval '60 seconds' and p.created_at > t.entry_at - interval '90 seconds'
         order by p.created_at desc limit 1) as s60,
      (select p.spot from kalshirust_events p where p.kind = 'status' and p.source = 'bot' and p.spot > 30000
         and p.created_at <= t.entry_at - interval '180 seconds' and p.created_at > t.entry_at - interval '210 seconds'
         order by p.created_at desc limit 1) as s180,
      (select p.spot from kalshirust_events p where p.kind = 'status' and p.source = 'bot' and p.spot > 30000
         and p.created_at <= t.entry_at - interval '300 seconds' and p.created_at > t.entry_at - interval '330 seconds'
         order by p.created_at desc limit 1) as s300,
      (select array[min(p.spot), max(p.spot)] from kalshirust_events p where p.kind = 'status' and p.source = 'bot'
         and p.spot > 30000 and p.created_at > t.entry_at - interval '900 seconds' and p.created_at <= t.entry_at) as rng
    from t
    left join lateral (
      select x.spot, x.vol_window, x.features from kalshirust_events x
      where x.kind = 'status' and x.source = 'bot' and x.ticker = t.ticker and x.spot > 30000 and x.seconds_to_close > 0
        and x.created_at <= t.entry_at + interval '2 seconds' and x.created_at > t.entry_at - interval '60 seconds'
      order by x.created_at desc limit 1
    ) s on true
  ), path as (
    select ent.id,
      max(x.seconds_to_close) filter (where ent.sg * (x.spot - x.strike) < 0) as first_against,
      min(ent.sg * (x.spot - x.strike) / x.strike * 100) as worst,
      count(*) filter (where x.prev is not null and sign(x.spot - x.strike) <> sign(x.prev - x.strike)) as crosses
    from ent
    join lateral (
      select y.spot, y.strike, y.seconds_to_close, lag(y.spot) over (order by y.created_at) as prev
      from kalshirust_events y
      where y.kind = 'status' and y.source = 'bot' and y.ticker = ent.ticker and y.spot > 30000
        and y.seconds_to_close > 0 and y.created_at > ent.entry_at
    ) x on true
    group by ent.id
  ), rows as (
    select ent.*, path.first_against, path.worst, path.crosses,
      ent.sg * (coalesce(ent.spot, 0) - ent.strike) / ent.strike * 100 as lead,
      case when ent.spot > 0 and ent.vol_window > 0 then ent.sg * ln(ent.spot / ent.strike) / ent.vol_window end as zz,
      case when ent.spot > 0 and ent.s60 > 0 then ent.sg * (ent.spot / ent.s60 - 1) * 100 end as m60,
      case when ent.spot > 0 and ent.s180 > 0 then ent.sg * (ent.spot / ent.s180 - 1) * 100 end as m180,
      case when ent.spot > 0 and ent.s300 > 0 then ent.sg * (ent.spot / ent.s300 - 1) * 100 end as m300,
      case when ent.spot > 0 and ent.rng[2] > ent.rng[1] then
        case when ent.sg > 0 then (ent.spot - ent.rng[1]) / (ent.rng[2] - ent.rng[1])
             else (ent.rng[2] - ent.spot) / (ent.rng[2] - ent.rng[1]) end end as r15,
      case when (ent.f ->> 'cbm_vol60')::float8 > 0 then ent.sg * (ent.f ->> 'cbm_net60')::float8 / (ent.f ->> 'cbm_vol60')::float8
           when (ent.f ->> 'cb_vol60')::float8 > 0 then -ent.sg * (ent.f ->> 'cb_net60')::float8 / (ent.f ->> 'cb_vol60')::float8 end as fl60,
      ent.sg * (ent.f ->> 'cb_top_imb')::float8 as bimb,
      ent.sg * (ent.f ->> 'cb_imb25')::float8 as i25,
      ent.sg * (ent.f ->> 'cb_ofi60')::float8 as o60,
      case when coalesce((ent.f ->> 'k_yes_depth5')::float8, 0) + coalesce((ent.f ->> 'k_no_depth5')::float8, 0) > 0 then
        ent.sg * ((ent.f ->> 'k_yes_depth5')::float8 - (ent.f ->> 'k_no_depth5')::float8)
          / ((ent.f ->> 'k_yes_depth5')::float8 + (ent.f ->> 'k_no_depth5')::float8) end as kd
    from ent left join path using (id)
  )
  insert into kalshirust_trade_reviews (id, client_order_id, account, rule, ticker, side, entry_at, secs_left, price_c,
    stake_cents, won, pnl_cents, lead_pct, z, move60, move180, move300, range15, flow60, book_imb, imb25, ofi60, k_depth,
    first_against_secs, crosses, worst_pct, cause)
  select id, client_order_id, account, rule, ticker, side, entry_at, seconds_to_close, price_cents, cost_cents,
    pnl_cents > 0, pnl_cents, case when spot > 0 then lead end, zz, m60, m180, m300, r15, fl60, bimb, i25, o60, kd,
    first_against, coalesce(crosses, 0), worst,
    kalshirust_review_cause(pnl_cents > 0, price_cents, zz, m60, m180, first_against, seconds_to_close)
  from rows
  on conflict (id) do nothing;
  get diagnostics n = row_count;
  return n;
end
$$;

revoke all on function public.kalshirust_review_refresh(integer) from public, anon, authenticated;
