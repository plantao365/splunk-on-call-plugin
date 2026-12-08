-- Horizonte acima de 90 dias, lotes de agendamento e próximo momento em que um turno além do limite do Splunk entra na janela.
alter table team_config drop constraint if exists team_config_horizon_days_check;
alter table team_config
  add constraint team_config_horizon_days_check check (horizon_days between 1 and 365),
  add column if not exists batch_days integer not null default 30
    check (batch_days between 7 and 90),
  add column if not exists pending_shifts integer not null default 0,
  add column if not exists next_window_at timestamptz;
