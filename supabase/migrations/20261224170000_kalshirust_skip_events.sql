-- The bot writes kind = 'skip' when a real order is refused by a check; the constraint had been rejecting those rows.
alter table kalshirust_events drop constraint if exists kalshirust_events_kind_check;
alter table kalshirust_events add constraint kalshirust_events_kind_check
  check (kind in ('status', 'signal', 'settle', 'error', 'watch', 'reconcile', 'learn', 'skip'));
alter table kalshirust_events_archive drop constraint if exists kalshirust_events_kind_check;
alter table kalshirust_events_archive add constraint kalshirust_events_kind_check
  check (kind in ('status', 'signal', 'settle', 'error', 'watch', 'reconcile', 'learn', 'skip'));
