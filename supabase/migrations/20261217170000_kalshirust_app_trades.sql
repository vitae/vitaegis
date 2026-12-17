-- The owner's own Kalshi app bets (orders placed outside the bot), listed one by one on /kalshirust above the chart.
-- The bot's exchange check (service role) upserts one row per Kalshi order from Kalshi's fills and settlements;
-- the HUD reads through /api/kalshirust/app-trades. No totals are shown.

create table if not exists public.kalshirust_app_trades (
  order_id text primary key,
  placed_at timestamptz not null,
  ticker text not null,
  side text not null check (side in ('yes', 'no')),
  count numeric not null,
  price_cents numeric not null,
  fee_cents numeric not null default 0,
  settles_at timestamptz,
  result text not null default 'open' check (result in ('open', 'won', 'lost')),
  pnl_cents integer,
  settled_at timestamptz
);

create index if not exists kalshirust_app_trades_placed on public.kalshirust_app_trades (placed_at desc);

alter table public.kalshirust_app_trades enable row level security;
