drop table managed_overrides;
alter table team_config
  drop column sync_lock_until,
  drop column base_username;
