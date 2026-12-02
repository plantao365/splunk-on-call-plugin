alter table team_config
  add column cadence text not null default 'daily' check (cadence in ('daily', 'weekly', 'monthly')),
  add column run_hour smallint not null default 6 check (run_hour between 0 and 23),
  drop column handoff_offset_minutes;
