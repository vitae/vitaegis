-- IBKR options engine: append-only telemetry and the research layer's intents.
-- The engine (VPS, service role) inserts events; the research layer inserts intents; the HUD
-- reads on the server. Nothing is ever updated or deleted: a trigger refuses it.

create table if not exists public.ibkr_events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null check (kind in ('start', 'stop', 'heartbeat', 'intent', 'approved', 'rejected', 'execution')),
  mode text not null check (mode in ('SHADOW', 'PAPER')),
  idempotency_key text,
  underlying text,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists ibkr_events_at on public.ibkr_events (at desc);
create index if not exists ibkr_events_kind_at on public.ibkr_events (kind, at desc);
create index if not exists ibkr_events_key on public.ibkr_events (idempotency_key) where idempotency_key is not null;

create table if not exists public.ibkr_intents (
  id bigint generated always as identity primary key,
  proposed_at timestamptz not null default now(),
  idempotency_key text not null unique,
  proposed_by text not null default 'research',
  payload jsonb not null
);

create table if not exists public.ibkr_research (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null check (kind in ('journal', 'market', 'crypto', 'rule')),
  title text not null,
  body text not null,
  status text check (status in ('testing', 'passed', 'failed')),
  data jsonb not null default '{}'::jsonb
);
create index if not exists ibkr_research_at on public.ibkr_research (at desc);

create or replace function public.ibkr_append_only() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only', tg_table_name;
end $$;

drop trigger if exists ibkr_events_append_only on public.ibkr_events;
create trigger ibkr_events_append_only before update or delete on public.ibkr_events
  for each row execute function public.ibkr_append_only();
drop trigger if exists ibkr_intents_append_only on public.ibkr_intents;
create trigger ibkr_intents_append_only before update or delete on public.ibkr_intents
  for each row execute function public.ibkr_append_only();
drop trigger if exists ibkr_research_append_only on public.ibkr_research;
create trigger ibkr_research_append_only before update or delete on public.ibkr_research
  for each row execute function public.ibkr_append_only();

-- Intents with no decision yet. The engine reads this view.
create or replace view public.ibkr_pending_intents as
  select i.idempotency_key, i.proposed_at, i.payload
  from public.ibkr_intents i
  where not exists (
    select 1 from public.ibkr_events e
    where e.idempotency_key = i.idempotency_key and e.kind in ('approved', 'rejected')
  );

alter table public.ibkr_events enable row level security;
alter table public.ibkr_intents enable row level security;
alter table public.ibkr_research enable row level security;
revoke all on public.ibkr_pending_intents from anon, authenticated;
