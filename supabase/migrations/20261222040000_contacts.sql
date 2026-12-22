-- People who sign up at /form. Written only by the server with the service role; RLS on with
-- no policies, so the Data API exposes nothing. Consent is stored per channel with a timestamp
-- and the exact wording shown, which texting (TCPA) and email (CAN-SPAM) opt-ins rely on.

create table if not exists public.contacts (
  id uuid primary key default gen_random_uuid(),
  first_name text not null check (char_length(first_name) between 1 and 80),
  last_name text not null check (char_length(last_name) between 1 and 80),
  email text not null check (char_length(email) <= 254),
  phone text check (char_length(phone) <= 20),
  address_line1 text check (char_length(address_line1) <= 200),
  address_line2 text check (char_length(address_line2) <= 200),
  city text check (char_length(city) <= 100),
  region text check (char_length(region) <= 100),
  postal_code text check (char_length(postal_code) <= 20),
  country text check (char_length(country) <= 100),
  hometown text check (char_length(hometown) <= 120),
  birthday date,
  interests text check (char_length(interests) <= 500),
  email_opt_in boolean not null default false,
  email_opt_in_at timestamptz,
  sms_opt_in boolean not null default false,
  sms_opt_in_at timestamptz,
  consent_text text,
  unsubscribed_at timestamptz,
  source text not null default 'form',
  ip text,
  user_agent text check (char_length(user_agent) <= 300),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists contacts_email_key on public.contacts (lower(email));
create index if not exists contacts_phone_idx on public.contacts (phone) where phone is not null;
create index if not exists contacts_created_idx on public.contacts (created_at desc);

alter table public.contacts enable row level security;
