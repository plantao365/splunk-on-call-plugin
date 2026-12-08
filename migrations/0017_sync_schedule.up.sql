-- Frequência do sync por equipe: releitura periódica e novas tentativas (liga/desliga e intervalo, em minutos).
alter table team_config
  add column if not exists refresh_enabled boolean not null default true,
  add column if not exists refresh_interval_minutes integer not null default 360
    check (refresh_interval_minutes between 15 and 1440),
  add column if not exists retry_enabled boolean not null default true,
  add column if not exists retry_interval_minutes integer not null default 60
    check (retry_interval_minutes between 5 and 1440),
  add column if not exists skipped_retry_minutes integer not null default 360
    check (skipped_retry_minutes between 15 and 1440);
