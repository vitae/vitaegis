-- Paper bets on Kalshi's other Bitcoin markets (hourly, daily, yearly), shown on /kalshirust under "Other Bitcoin markets".
-- Paper only: no order is ever placed. The thread that places the bets inserts a row per bet (service role) and updates
-- result and pnl_cents when it settles; the HUD reads through /api/kalshirust/other-paper.

create table if not exists public.kalshirust_other_paper (
  id bigint generated always as identity primary key,
  placed_at timestamptz not null default now(),
  market text not null,
  ticker text not null,
  pick text not null,
  price_cents numeric not null,
  contracts integer not null,
  if_win_cents integer not null,
  if_lose_cents integer not null,
  settles_at timestamptz,
  result text not null default 'open' check (result in ('open', 'won', 'lost')),
  pnl_cents integer,
  settled_at timestamptz,
  note text
);

create unique index if not exists kalshirust_other_paper_bet on public.kalshirust_other_paper (ticker, pick, placed_at);
create index if not exists kalshirust_other_paper_placed on public.kalshirust_other_paper (placed_at desc);

alter table public.kalshirust_other_paper enable row level security;

insert into public.kalshirust_other_paper
  (placed_at, market, ticker, pick, price_cents, contracts, if_win_cents, if_lose_cents, settles_at, result, pnl_cents, settled_at)
values
  ('2026-12-16T05:26:00Z', 'BTC price at 1 AM EST Dec 16', 'KXBTCD-26DEC1601-T44899.99', 'YES, $44,900 or above', 77, 129, 2807, -10093, '2026-12-16T06:00:00Z', 'lost', -10093, '2026-12-16T06:00:00Z'),
  ('2026-12-16T05:26:00Z', 'BTC price range at 1 AM EST Dec 16', 'KXBTC-26DEC1601-B45050', 'YES, $45,000 to $45,099.99', 25, 400, 29475, -10525, '2026-12-16T06:00:00Z', 'lost', -10525, '2026-12-16T06:00:00Z'),
  ('2026-12-16T05:26:00Z', 'How low BTC gets before 1 AM EST', 'KXBTCMINH-BTC-26DEC1601-4480000', 'YES, dips below $44,800', 20, 500, 39440, -10560, '2026-12-16T06:00:00Z', 'won', 39440, '2026-12-16T06:00:00Z'),
  ('2026-12-16T05:26:00Z', 'How high BTC gets before 1 AM EST', 'KXBTCMAXH-BTC-26DEC1601-4530000', 'NO, does not go above $45,300', 93, 107, 700, -10000, '2026-12-16T06:00:00Z', 'won', 700, '2026-12-16T06:00:00Z'),
  ('2026-12-16T05:26:00Z', 'BTC price at 5 PM EST Dec 16', 'KXBTCD-26DEC1617-T43999.99', 'YES, $44,000 or above', 77, 129, 2807, -10093, '2026-12-16T22:00:00Z', 'open', null, null),
  ('2026-12-16T05:26:00Z', 'BTC price at end of 2026 (midnight EST Jan 1 2027)', 'KXBTCY-27JAN0100-B47500', 'YES, $45,000 to $49,999.99', 32.4, 308, 20349, -10451, '2027-01-01T05:00:00Z', 'open', null, null)
on conflict do nothing;
