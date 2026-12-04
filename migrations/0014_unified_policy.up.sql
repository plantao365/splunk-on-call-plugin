-- Policy única (opt-in por equipe): o horário comercial vira turnos por membro na própria rotation e feriado, exceção
-- de data e férias entram como override; a routing key fica sempre na policy do plantão.
alter table team_config
  add column if not exists unified_policy boolean not null default false;
