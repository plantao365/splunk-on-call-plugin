-- Idempotente: pode rodar de novo sem erro (drop column if exists).
alter table team_config
  drop column if exists routing_attempt_at,
  drop column if exists routing_mode,
  drop column if exists business_policy,
  drop column if exists business_hours_enabled;
