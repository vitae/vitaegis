create table if not exists public.ibkr_config (
  id int primary key default 1 check (id = 1),
  mode text not null default 'SHADOW' check (mode in ('OFF', 'SHADOW', 'PAPER', 'LIVE')),
  kill boolean not null default false,
  account numeric not null default 10000,
  max_loss_pct numeric not null default 0.02,
  daily_stop numeric not null default 200,
  open_risk_cap_pct numeric not null default 0.10,
  min_edge_pts numeric not null default 5,
  watchlist text[] not null default array['SPY', 'QQQ', 'IWM', 'NVDA'],
  shown_since timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.ibkr_config (id) values (1) on conflict (id) do nothing;

create table if not exists public.ibkr_account (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  mode text, gateway text, executor text, market_open boolean,
  net_liq numeric, buying_power numeric, day_pnl numeric, open_risk numeric,
  open_positions int, working_orders int, kill boolean, note text
);
create index if not exists ibkr_account_at on public.ibkr_account (at desc);

create table if not exists public.ibkr_signals (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  run_id text not null, mode text, symbol text not null, trend text, kind text, structure text,
  expiry date, price numeric, is_credit boolean, max_loss numeric, max_gain numeric, breakeven numeric,
  market_odds numeric, model_odds numeric, edge numeric, verdict text not null, reasons jsonb, spot numeric
);
create index if not exists ibkr_signals_at on public.ibkr_signals (at desc);
create index if not exists ibkr_signals_symbol on public.ibkr_signals (symbol, at desc);

create table if not exists public.ibkr_orders (
  order_key text primary key,
  at timestamptz not null default now(),
  mode text not null, position_key text not null, symbol text not null, kind text, structure text,
  expiry date, action text not null check (action in ('open', 'close')), contracts int not null,
  limit_price numeric, broker_order_id text, status text not null, fill_price numeric,
  commission numeric, reason text
);
create index if not exists ibkr_orders_at on public.ibkr_orders (at desc);

create table if not exists public.ibkr_positions (
  position_key text primary key,
  mode text not null, symbol text not null, kind text, structure text, expiry date,
  contracts int not null, is_credit boolean, entry_price numeric, mark numeric, underlying numeric,
  pnl numeric, max_loss numeric, market_odds numeric, model_odds numeric,
  status text not null default 'open' check (status in ('open', 'closed')),
  opened_at timestamptz, closed_at timestamptz, exit_price numeric, exit_reason text,
  realized_pnl numeric, updated_at timestamptz not null default now()
);
create index if not exists ibkr_positions_status on public.ibkr_positions (status, opened_at desc);

create table if not exists public.ibkr_chain_snaps (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  symbol text not null, expiry date not null, strike numeric not null, opt_right text not null,
  bid numeric, ask numeric, iv numeric, delta numeric, open_interest int, volume int, spot numeric
);
create index if not exists ibkr_chain_snaps_lookup on public.ibkr_chain_snaps (symbol, expiry, at desc);

create table if not exists public.ibkr_bars_1m (
  symbol text not null, at timestamptz not null,
  open numeric, high numeric, low numeric, close numeric, volume numeric,
  primary key (symbol, at)
);

create table if not exists public.ibkr_agent_runs (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  who text not null, signal_id bigint references public.ibkr_signals (id) on delete set null,
  symbol text, verdict text, detail text
);
create index if not exists ibkr_agent_runs_at on public.ibkr_agent_runs (at desc);

alter table public.ibkr_config enable row level security;
alter table public.ibkr_account enable row level security;
alter table public.ibkr_signals enable row level security;
alter table public.ibkr_orders enable row level security;
alter table public.ibkr_positions enable row level security;
alter table public.ibkr_chain_snaps enable row level security;
alter table public.ibkr_bars_1m enable row level security;
alter table public.ibkr_agent_runs enable row level security;
