-- Paid chat: non-members buy message credits ($5 each) and spend one per message.
create table if not exists public.live_msg_credits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  credits int not null default 0 check (credits >= 0)
);
create table if not exists public.live_msg_ledger (
  stripe_session_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  credits int not null,
  livemode boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.live_msg_credits enable row level security;
alter table public.live_msg_ledger enable row level security;
revoke all on public.live_msg_credits, public.live_msg_ledger from public, anon, authenticated;
grant all on public.live_msg_credits, public.live_msg_ledger to service_role;

create or replace function public.live_credit_messages(p_session text, p_user uuid, p_n int, p_livemode boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  insert into live_msg_ledger (stripe_session_id, user_id, credits, livemode) values (p_session, p_user, p_n, p_livemode)
    on conflict do nothing;
  if not found then return false; end if;
  insert into live_msg_credits (user_id, credits) values (p_user, p_n)
    on conflict (user_id) do update set credits = live_msg_credits.credits + excluded.credits;
  return true;
end $$;

create or replace function public.live_spend_message(p_user uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update live_msg_credits set credits = credits - 1 where user_id = p_user and credits >= 1;
  return found;
end $$;

create or replace function public.live_refund_message(p_user uuid)
returns void language sql security definer set search_path = public as $$
  update live_msg_credits set credits = credits + 1 where user_id = p_user;
$$;

revoke all on function public.live_credit_messages(text, uuid, int, boolean) from public, anon, authenticated;
revoke all on function public.live_spend_message(uuid) from public, anon, authenticated;
revoke all on function public.live_refund_message(uuid) from public, anon, authenticated;
grant execute on function public.live_credit_messages(text, uuid, int, boolean) to service_role;
grant execute on function public.live_spend_message(uuid) to service_role;
grant execute on function public.live_refund_message(uuid) to service_role;
