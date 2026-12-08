alter table team_config
  drop column if exists fallback_on_duty_strategy,
  drop column if exists fallback_manager_id;
