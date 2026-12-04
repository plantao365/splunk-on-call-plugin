-- Cobertura do Splunk esvaziada porque a equipe ficou sem turnos publicados (rotation removida,
-- passo 1 da policy só com o fallback). Volta a false quando a policy é reaplicada com escala.
alter table team_config
  add column if not exists coverage_released boolean not null default false;
