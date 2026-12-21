-- Buy UP / Buy DOWN from the /kalshirust chart: the site queues a request here and the Rust bot,
-- which holds the Kalshi key, places it within a second and writes the outcome back.
create table if not exists kalshirust_orders (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ticker text not null,
  side text not null check (side in ('yes', 'no')),
  dollars numeric not null check (dollars in (5, 10, 20)),
  status text not null default 'pending' check (status in ('pending', 'placing', 'filled', 'failed')),
  message text,
  price_cents integer,
  count integer,
  order_id text
);
create index if not exists kalshirust_orders_pending on kalshirust_orders (created_at) where status = 'pending';
alter table kalshirust_orders enable row level security;

alter table kalshirust_events drop constraint if exists kalshirust_events_source_check;
alter table kalshirust_events add constraint kalshirust_events_source_check
  check (source in ('bot', 'sniper', 'backtest', 'ufc', 'shadow', 'manual'));
