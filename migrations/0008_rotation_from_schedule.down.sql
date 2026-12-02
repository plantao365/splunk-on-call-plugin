-- Idempotente: pode rodar de novo sem erro (add column if not exists).
alter table team_config
  add column if not exists rotation_settings jsonb not null default '{}';
