-- Idempotente: pode rodar de novo sem erro.
-- Trava por equipe e operação de provisionamento (policy, rotation, routing key, convite):
-- duas execuções simultâneas não criam o mesmo recurso duas vezes no Splunk.
create table if not exists integration_locks (
  team_id uuid not null,
  scope text not null,
  locked_until timestamptz not null,
  primary key (team_id, scope)
);
