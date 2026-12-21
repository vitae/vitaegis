-- Profit tasks per node on /kalshirust/system, written by Hermes's daily report (text only, never rules).
create table if not exists kalshirust_system_tasks (
  id int primary key default 1 check (id = 1),
  tasks jsonb not null default '{}'::jsonb,
  source text,
  updated_at timestamptz not null default now()
);
alter table kalshirust_system_tasks enable row level security;
