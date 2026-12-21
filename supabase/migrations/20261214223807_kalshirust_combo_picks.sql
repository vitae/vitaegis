-- Every 15-minute market's favourite at the combo decision time and whether it landed, so markets can be ranked
-- by how often they are called right and combos built from the easiest. Written by the bot (combo.rs).
create table if not exists public.kalshirust_combo_picks (
  close_ts timestamptz not null,
  name text not null,
  ticker text not null,
  side text not null,
  p double precision,
  ask double precision,
  strike double precision,
  secs_left integer,
  commodity boolean not null default false,
  source text not null default 'live',
  result text,
  settle double precision,
  hit boolean,
  settled_at timestamptz,
  primary key (close_ts, name)
);
create index if not exists kalshirust_combo_picks_name_close on public.kalshirust_combo_picks (name, close_ts desc);
alter table public.kalshirust_combo_picks enable row level security;
grant select, insert, update, delete on public.kalshirust_combo_picks to service_role;

create or replace view public.kalshirust_combo_pick_stats with (security_invoker = true) as
select name,
       bool_or(commodity) as commodity,
       count(*)::int as n,
       count(*) filter (where hit)::int as right_n,
       avg(p) as avg_p
from public.kalshirust_combo_picks
where hit is not null and close_ts > now() - interval '7 days'
group by name;
grant select on public.kalshirust_combo_pick_stats to service_role;
