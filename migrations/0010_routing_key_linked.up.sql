-- Idempotente: pode rodar de novo sem erro (add column if not exists).
-- Quando a routing key foi confirmada apontando para a policy no Splunk; null = ainda não ligada.
alter table team_config
  add column if not exists routing_key_linked_at timestamptz;
