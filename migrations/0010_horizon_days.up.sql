-- Quantos dias à frente o plugin agenda no Splunk (por equipe). Padrão: 14.
alter table team_config
  add column if not exists horizon_days integer not null default 14
    check (horizon_days between 1 and 90);
