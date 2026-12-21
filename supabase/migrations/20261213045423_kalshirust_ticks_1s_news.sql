alter table public.kalshirust_ticks_1s
  add column if not exists dvol real,
  add column if not exists news_next_secs integer;
