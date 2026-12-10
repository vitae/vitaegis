create table if not exists public.kalshirust_ticks_1s (
  ts timestamptz primary key,
  ticker text,
  secs_left integer,
  strike double precision,
  yes_bid double precision,
  yes_ask double precision,
  brti double precision,
  cb_px double precision,
  cb_net real,
  cb_vol real,
  cb_top_imb real,
  kraken_px double precision,
  kraken_net real,
  kraken_vol real,
  bitstamp_px double precision,
  bitstamp_net real,
  bitstamp_vol real,
  gemini_px double precision,
  gemini_net real,
  gemini_vol real,
  hl_px double precision,
  hl_net real,
  hl_vol real,
  hl_mark double precision,
  hl_oracle double precision,
  hl_funding real,
  hl_oi real,
  kalshi_px real,
  kalshi_net real,
  kalshi_vol real
);

create index if not exists kalshirust_ticks_1s_ticker_idx on public.kalshirust_ticks_1s (ticker) where ticker is not null;

alter table public.kalshirust_ticks_1s enable row level security;
revoke all on public.kalshirust_ticks_1s from anon, authenticated;
grant select, insert, delete on public.kalshirust_ticks_1s to service_role;
