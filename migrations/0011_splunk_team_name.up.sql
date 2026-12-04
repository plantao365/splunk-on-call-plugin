-- Idempotente: pode rodar de novo sem erro (add column if not exists).
-- Nome de exibição do time do Splunk; a Visão geral mostra o nome em vez do slug.
alter table team_config
  add column if not exists splunk_team_name text not null default '';
