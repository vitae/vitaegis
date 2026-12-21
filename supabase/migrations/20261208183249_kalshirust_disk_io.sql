-- Disk IO: the calibration RPC spilled ~21 MB of temp files a call at the default 2 MB work_mem.
alter function public.kalshirust_calibration() set work_mem = '64MB';

-- /api/kalshirust/window (one market's heartbeats) and /api/kalshirust's settled-window ledger.
create index if not exists kalshirust_events_status_ticker_idx
  on public.kalshirust_events (ticker, created_at)
  where kind = 'status' and source = 'bot';
create index if not exists kalshirust_events_settled_idx
  on public.kalshirust_events (created_at desc)
  where kind = 'status' and source = 'bot' and seconds_to_close = 0;
