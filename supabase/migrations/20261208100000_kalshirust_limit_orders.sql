-- Limit buys from the /kalshirust chart: a row with limit_cents waits (status 'waiting') until the bot sees
-- the side's ask at that price or under, then buys at it. The site can cancel one that is still waiting.
alter table kalshirust_orders add column if not exists limit_cents integer check (limit_cents between 1 and 99);
alter table kalshirust_orders drop constraint if exists kalshirust_orders_status_check;
alter table kalshirust_orders add constraint kalshirust_orders_status_check
  check (status in ('pending', 'placing', 'waiting', 'filled', 'failed', 'cancelled'));
create index if not exists kalshirust_orders_waiting on kalshirust_orders (created_at) where status = 'waiting';
