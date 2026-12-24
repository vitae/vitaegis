alter table public.kalshirust_ticks_1s
  add column if not exists mp_n integer,
  add column if not exists mp_btc double precision,
  add column if not exists mp_big_n integer,
  add column if not exists mp_big_btc double precision,
  add column if not exists mp_max_btc double precision;
comment on column public.kalshirust_ticks_1s.mp_btc is 'BTC in the outputs of unconfirmed Bitcoin transactions seen this second (change included); mp_big_* count transactions of 100+ BTC.';
