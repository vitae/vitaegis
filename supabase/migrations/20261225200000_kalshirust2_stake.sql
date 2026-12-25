alter table kalshirust2_config add column if not exists real_flat_dollars numeric
  check (real_flat_dollars is null or (real_flat_dollars >= 1 and real_flat_dollars <= 1000));
