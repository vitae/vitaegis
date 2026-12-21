-- The bot's learning log: what its tuner decided and why, the rule scorecard, Hermes's tune and the rules in force.
-- title is the kind of note (tuner, proven, scorecard, hermes, rules), subtitle the headline, message the evidence.
alter table kalshirust_events drop constraint if exists kalshirust_events_kind_check;
alter table kalshirust_events add constraint kalshirust_events_kind_check
  check (kind in ('status', 'signal', 'settle', 'error', 'watch', 'reconcile', 'learn'));
alter table kalshirust_events_archive drop constraint if exists kalshirust_events_kind_check;
alter table kalshirust_events_archive add constraint kalshirust_events_kind_check
  check (kind in ('status', 'signal', 'settle', 'error', 'watch', 'reconcile', 'learn'));
