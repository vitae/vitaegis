-- Members-only chat for the $9.99/month subscription. Browsers get no grants here: every read and
-- write goes through the server routes, which check membership first.
create table if not exists public.live_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  status text not null default 'incomplete',
  stripe_customer_id text,
  stripe_subscription_id text unique,
  current_period_end timestamptz,
  livemode boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.live_member_messages (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null,
  badge text,
  body text not null check (char_length(body) between 1 and 300),
  created_at timestamptz not null default now()
);
create index if not exists live_member_messages_created_idx on public.live_member_messages (created_at desc);

alter table public.live_members enable row level security;
alter table public.live_member_messages enable row level security;
revoke all on public.live_members, public.live_member_messages from public, anon, authenticated;
grant all on public.live_members, public.live_member_messages to service_role;
grant usage, select on sequence public.live_member_messages_id_seq to service_role;

create or replace function public.live_purge_old() returns int language sql security definer set search_path = public as $$
  with d as (delete from live_messages where created_at < now() - interval '3 days' returning 1),
       m as (delete from live_member_messages where created_at < now() - interval '14 days' returning 1)
  select (select count(*) from d)::int + (select count(*) from m)::int;
$$;
revoke all on function public.live_purge_old() from public, anon, authenticated;
grant execute on function public.live_purge_old() to service_role;
