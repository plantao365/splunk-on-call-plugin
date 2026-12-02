-- Idempotente: pode rodar de novo sem erro (add column if not exists).
-- Horários e usuário base com que a rotation foi criada no Splunk; serve para avisar quando mudaram depois.
alter table team_config
  add column if not exists rotation_applied jsonb not null default '{}';
