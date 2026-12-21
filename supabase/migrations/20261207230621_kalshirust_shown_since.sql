-- Dec 7 2026 fresh start for /kalshirust: hide everything recorded before this moment without destroying it.
alter table kalshirust_config add column if not exists shown_since timestamptz;
update kalshirust_config set shown_since = now() where id = 1;
