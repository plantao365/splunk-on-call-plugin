-- Idempotente: pode rodar de novo sem erro (add column if not exists).
-- Assinatura do último estado da policy aplicado pela jornada de trabalho ('normal' ou 'workday:<ids>');
-- nulo = reavaliar. Evita consultar e regravar a policy no Splunk a cada minuto.
alter table team_config add column if not exists workhours_applied text;
