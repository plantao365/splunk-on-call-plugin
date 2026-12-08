alter table team_config
  drop column if exists refresh_enabled,
  drop column if exists refresh_interval_minutes,
  drop column if exists retry_enabled,
  drop column if exists retry_interval_minutes,
  drop column if exists skipped_retry_minutes;
