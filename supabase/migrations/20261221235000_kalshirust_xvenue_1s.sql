create table if not exists public.kalshirust_xvenue_1s (
  ts timestamptz primary key,
  bn_px double precision, bn_buy double precision, bn_sell double precision, bn_n integer,
  bn_bid10 double precision, bn_ask10 double precision, bn_liq_long double precision, bn_liq_short double precision,
  bn_funding double precision, bn_mark double precision,
  by_px double precision, by_buy double precision, by_sell double precision, by_n integer,
  by_bid10 double precision, by_ask10 double precision, by_liq_long double precision, by_liq_short double precision,
  by_funding double precision,
  okx_px double precision, okx_buy double precision, okx_sell double precision, okx_n integer,
  okx_bid5 double precision, okx_ask5 double precision,
  pm_up double precision, pm_slug text
);
alter table public.kalshirust_xvenue_1s enable row level security;
comment on table public.kalshirust_xvenue_1s is 'One row per second of Binance, Bybit, OKX perp flow/book/liquidations and the Polymarket 15-minute BTC up price. Written by collector/xvenue from a non-US server; logging only, no rule reads it. Buy/sell are taker volume in BTC; liq_long is long-position liquidations in USD.';
