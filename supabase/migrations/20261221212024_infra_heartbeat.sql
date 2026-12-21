create table if not exists public.infra_heartbeat (
  component text primary key,
  host text,
  status text not null default 'ok' check (status in ('ok','warn','down')),
  detail jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.infra_heartbeat enable row level security;
revoke all on public.infra_heartbeat from anon, authenticated;
grant select, insert, update on public.infra_heartbeat to service_role;

create or replace view public.infra_status with (security_invoker = true) as
select component, host, status, detail, updated_at,
  extract(epoch from (now() - updated_at))::int as age_s,
  case when now() - updated_at > interval '30 minutes' then 'stale' else status end as effective_status
from public.infra_heartbeat order by component;
revoke all on public.infra_status from anon, authenticated;
grant select on public.infra_status to service_role;
