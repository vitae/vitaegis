-- Cash out from the /kalshirust chart: a row with action 'cashout' asks the bot to sell, now, every live contract it
-- holds on that side of the window. The bot writes back the contracts sold and the price. A cash-out has no stake.
alter table kalshirust_orders add column if not exists action text not null default 'buy' check (action in ('buy', 'cashout'));
alter table kalshirust_orders alter column dollars drop not null;
alter table kalshirust_orders drop constraint if exists kalshirust_orders_dollars_check;
alter table kalshirust_orders add constraint kalshirust_orders_dollars_check
  check ((action = 'buy' and dollars in (5, 10, 20)) or (action = 'cashout' and dollars is null));
