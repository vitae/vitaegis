-- Instant HUD refresh (Dec 17): when the bot writes a trade, a settlement or a Kalshi-app bet row, push a tiny
-- "refresh" broadcast on the public `kalshirust` topic (the one the HUD already listens to for quotes) so open pages
-- reload at once instead of waiting for their next poll. A failed push never blocks the insert.

create or replace function public.kalshirust_push_refresh() returns trigger
language plpgsql security definer set search_path = public, realtime as $$
begin
  perform realtime.send(
    jsonb_build_object('table', tg_table_name, 'kind', to_jsonb(new)->>'kind'),
    'refresh',
    'kalshirust',
    false
  );
  return null;
exception when others then
  return null;
end $$;

drop trigger if exists kalshirust_events_push on public.kalshirust_events;
create trigger kalshirust_events_push
  after insert on public.kalshirust_events
  for each row when (new.kind in ('signal', 'settle') and new.source <> 'backtest')
  execute function public.kalshirust_push_refresh();

drop trigger if exists kalshirust_app_trades_push on public.kalshirust_app_trades;
create trigger kalshirust_app_trades_push
  after insert or update on public.kalshirust_app_trades
  for each row execute function public.kalshirust_push_refresh();

drop trigger if exists kalshirust_other_paper_push on public.kalshirust_other_paper;
create trigger kalshirust_other_paper_push
  after insert or update on public.kalshirust_other_paper
  for each row execute function public.kalshirust_push_refresh();
