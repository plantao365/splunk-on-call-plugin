-- Idempotente: pode rodar de novo sem erro (drop column if exists).
alter table team_config drop column if exists routing_key_linked_at;
