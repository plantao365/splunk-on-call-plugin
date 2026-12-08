update team_config set horizon_days = 90 where horizon_days > 90;
alter table team_config
  drop column if exists batch_days,
  drop column if exists pending_shifts,
  drop column if exists next_window_at;
alter table team_config drop constraint if exists team_config_horizon_days_check;
alter table team_config
  add constraint team_config_horizon_days_check check (horizon_days between 1 and 90);
