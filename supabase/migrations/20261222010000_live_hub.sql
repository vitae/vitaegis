-- /live hub: chat, moderation, polls, tips. All writes go through server routes on the service role;
-- the browser (anon / authenticated) may only SELECT the public rows below, which is what Realtime needs.

create table if not exists public.live_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 3 and 20 and display_name ~ '^[A-Za-z0-9_]+$'),
  role text not null default 'user' check (role in ('user','vip','mod')),
  supporter_cents bigint not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists live_profiles_name_key on public.live_profiles (lower(display_name));

create table if not exists public.live_messages (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete set null,
  display_name text not null,
  badge text check (badge in ('MOD','SUPPORTER','BOT','VIP','OWNER')),
  body text not null check (char_length(body) between 1 and 300),
  reply_to bigint references public.live_messages(id) on delete set null,
  deleted boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists live_messages_created_idx on public.live_messages (created_at desc);
create index if not exists live_messages_user_idx on public.live_messages (user_id, created_at desc);

create table if not exists public.live_bans (
  user_id uuid primary key references auth.users(id) on delete cascade,
  until timestamptz,
  reason text,
  created_at timestamptz not null default now()
);

create table if not exists public.live_settings (
  id smallint primary key default 1 check (id = 1),
  slow_mode_s int not null default 0 check (slow_mode_s between 0 and 300),
  bot_paused boolean not null default false,
  bot_clear_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.live_settings (id) values (1) on conflict do nothing;

create table if not exists public.live_polls (
  id uuid primary key default gen_random_uuid(),
  question text not null check (char_length(question) between 3 and 140),
  status text not null default 'open' check (status in ('open','closed')),
  free_votes_per_user int not null default 1 check (free_votes_per_user between 0 and 20),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create table if not exists public.live_poll_options (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references public.live_polls(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 40),
  emoji text not null default '⚡' check (char_length(emoji) <= 16),
  position smallint not null default 0,
  votes bigint not null default 0
);
create index if not exists live_poll_options_poll_idx on public.live_poll_options (poll_id, position);

create table if not exists public.live_votes (
  id bigint generated always as identity primary key,
  poll_id uuid not null references public.live_polls(id) on delete cascade,
  option_id uuid not null references public.live_poll_options(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  power int not null check (power >= 1),
  source text not null check (source in ('free','tip')),
  created_at timestamptz not null default now()
);
create index if not exists live_votes_poll_user_idx on public.live_votes (poll_id, user_id, source);

create table if not exists public.live_wallets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  vote_credits int not null default 0 check (vote_credits >= 0)
);

-- Public face of a tip (no user id, no Stripe ids); the private ledger below makes crediting idempotent.
create table if not exists public.live_tips (
  id bigint generated always as identity primary key,
  display_name text not null,
  amount_cents int not null check (amount_cents > 0),
  currency text not null default 'usd',
  message text check (message is null or char_length(message) <= 140),
  credits int not null default 0,
  livemode boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists public.live_tip_ledger (
  stripe_session_id text primary key,
  user_id uuid references auth.users(id) on delete set null,
  tip_id bigint references public.live_tips(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.live_profiles enable row level security;
alter table public.live_messages enable row level security;
alter table public.live_bans enable row level security;
alter table public.live_settings enable row level security;
alter table public.live_polls enable row level security;
alter table public.live_poll_options enable row level security;
alter table public.live_votes enable row level security;
alter table public.live_wallets enable row level security;
alter table public.live_tips enable row level security;
alter table public.live_tip_ledger enable row level security;

revoke all on public.live_profiles, public.live_messages, public.live_bans, public.live_settings,
  public.live_polls, public.live_poll_options, public.live_votes, public.live_wallets,
  public.live_tips, public.live_tip_ledger from anon, authenticated;

-- Browser reads: chat, polls, tips, settings. A signed-in user also reads their own wallet and profile.
grant select (id, display_name, badge, body, reply_to, deleted, created_at) on public.live_messages to anon, authenticated;
grant select on public.live_polls, public.live_poll_options to anon, authenticated;
grant select (id, display_name, amount_cents, currency, message, credits, created_at) on public.live_tips to anon, authenticated;
grant select (slow_mode_s, bot_paused, bot_clear_at) on public.live_settings to anon, authenticated;
grant select on public.live_wallets, public.live_profiles to authenticated;

create policy live_messages_read on public.live_messages for select to anon, authenticated using (true);  -- deleted rows stay readable so Realtime can tell clients; their body is overwritten
create policy live_polls_read on public.live_polls for select to anon, authenticated using (true);
create policy live_poll_options_read on public.live_poll_options for select to anon, authenticated using (true);
create policy live_tips_read on public.live_tips for select to anon, authenticated using (true);
create policy live_settings_read on public.live_settings for select to anon, authenticated using (true);
create policy live_wallets_own on public.live_wallets for select to authenticated using (user_id = auth.uid());
create policy live_profiles_own on public.live_profiles for select to authenticated using (user_id = auth.uid());

grant all on public.live_profiles, public.live_messages, public.live_bans, public.live_settings,
  public.live_polls, public.live_poll_options, public.live_votes, public.live_wallets,
  public.live_tips, public.live_tip_ledger to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Realtime: new/deleted messages, poll tallies, tip alerts, bot settings.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.live_messages, public.live_poll_options,
      public.live_polls, public.live_tips, public.live_settings;
  end if;
exception when duplicate_object then null;
end $$;

-- A tip arrives from the verified Stripe webhook: record it once, credit vote power and supporter total.
create or replace function public.live_credit_tip(
  p_session text, p_user uuid, p_name text, p_cents int, p_currency text,
  p_message text, p_credits int, p_livemode boolean
) returns boolean language plpgsql security definer set search_path = public as $$
declare v_tip bigint;
begin
  insert into live_tip_ledger (stripe_session_id, user_id) values (p_session, p_user)
    on conflict do nothing;
  if not found then return false; end if;
  insert into live_tips (display_name, amount_cents, currency, message, credits, livemode)
    values (p_name, p_cents, p_currency, nullif(p_message, ''), p_credits, p_livemode)
    returning id into v_tip;
  update live_tip_ledger set tip_id = v_tip where stripe_session_id = p_session;
  if p_user is not null then
    insert into live_wallets (user_id, vote_credits) values (p_user, p_credits)
      on conflict (user_id) do update set vote_credits = live_wallets.vote_credits + excluded.vote_credits;
    update live_profiles set supporter_cents = supporter_cents + p_cents where user_id = p_user;
  end if;
  return true;
end $$;

-- One vote, atomically. p_power = 0 is a free vote (limited per poll); p_power >= 1 spends tip credits.
create or replace function public.live_cast_vote(
  p_user uuid, p_poll uuid, p_option uuid, p_power int
) returns text language plpgsql security definer set search_path = public as $$
declare v_poll live_polls; v_used int; v_ok boolean;
begin
  select * into v_poll from live_polls where id = p_poll for share;
  if not found or v_poll.status <> 'open' then return 'closed'; end if;
  perform 1 from live_poll_options where id = p_option and poll_id = p_poll;
  if not found then return 'bad_option'; end if;
  if p_power < 0 or p_power > 1000 then return 'bad_power'; end if;
  if p_power = 0 then
    perform pg_advisory_xact_lock(hashtextextended(p_user::text || p_poll::text, 0));
    select count(*) into v_used from live_votes where poll_id = p_poll and user_id = p_user and source = 'free';
    if v_used >= v_poll.free_votes_per_user then return 'no_free_votes'; end if;
    insert into live_votes (poll_id, option_id, user_id, power, source) values (p_poll, p_option, p_user, 1, 'free');
    update live_poll_options set votes = votes + 1 where id = p_option;
    return 'ok';
  end if;
  update live_wallets set vote_credits = vote_credits - p_power
    where user_id = p_user and vote_credits >= p_power returning true into v_ok;
  if v_ok is not true then return 'no_credits'; end if;
  insert into live_votes (poll_id, option_id, user_id, power, source) values (p_poll, p_option, p_user, p_power, 'tip');
  update live_poll_options set votes = votes + p_power where id = p_option;
  return 'ok';
end $$;

revoke all on function public.live_credit_tip(text, uuid, text, int, text, text, int, boolean) from public, anon, authenticated;
revoke all on function public.live_cast_vote(uuid, uuid, uuid, int) from public, anon, authenticated;
grant execute on function public.live_credit_tip(text, uuid, text, int, text, text, int, boolean) to service_role;
grant execute on function public.live_cast_vote(uuid, uuid, uuid, int) to service_role;

-- Retention: chat older than 3 days goes (the cron route calls this daily). Tips and votes stay; they are tiny.
create or replace function public.live_purge_old() returns int language sql security definer set search_path = public as $$
  with d as (delete from live_messages where created_at < now() - interval '3 days' returning 1)
  select count(*)::int from d;
$$;
revoke all on function public.live_purge_old() from public, anon, authenticated;
grant execute on function public.live_purge_old() to service_role;
