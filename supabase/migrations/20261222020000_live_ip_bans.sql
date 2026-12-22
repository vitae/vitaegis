-- IP bans for /live chat. Only a salted hash of the address is stored, never the address itself.
alter table public.live_messages add column if not exists ip_hash text;
alter table public.live_profiles add column if not exists last_ip_hash text;
create index if not exists live_messages_ip_idx on public.live_messages (ip_hash) where ip_hash is not null;

create table if not exists public.live_ip_bans (
  ip_hash text primary key,
  until timestamptz,
  reason text,
  created_at timestamptz not null default now()
);
create table if not exists public.live_ip_strikes (
  ip_hash text primary key,
  strikes int not null default 0,
  last_at timestamptz not null default now()
);

alter table public.live_ip_bans enable row level security;
alter table public.live_ip_strikes enable row level security;
revoke all on public.live_ip_bans, public.live_ip_strikes from anon, authenticated;
grant all on public.live_ip_bans, public.live_ip_strikes to service_role;
-- live_messages and live_profiles keep their column-level SELECT grants, which do not include the new columns.
