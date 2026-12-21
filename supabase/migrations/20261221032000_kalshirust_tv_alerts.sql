-- TradingView alerts received at /api/kalshirust/tradingview. Recorded as paper signals only: nothing reads this table to place an order.

create table if not exists public.kalshirust_tv_alerts (
  id bigint generated always as identity primary key,
  received_at timestamptz not null default now(),
  signal text not null,
  side text check (side in ('up', 'down')),
  symbol text,
  price numeric,
  note text,
  raw jsonb not null
);

create index if not exists kalshirust_tv_alerts_received on public.kalshirust_tv_alerts (received_at desc);

alter table public.kalshirust_tv_alerts enable row level security;
