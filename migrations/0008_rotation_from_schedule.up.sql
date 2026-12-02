-- Idempotente: pode rodar de novo sem erro (drop column if exists).
-- Os horários da rotation passam a vir do cadastro de escala do Plantão365.
alter table team_config drop column if exists rotation_settings;
