-- The bot's newest status, overwritten every second so /kalshirust need not wait for the 5 s history row.
alter table kalshirust_config add column if not exists live_status jsonb;
