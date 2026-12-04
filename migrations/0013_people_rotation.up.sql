-- Rotation com as pessoas reais do plantão (opt-in por equipe). Desligado, vale a rotation de um só membro (usuário base) com overrides.
alter table team_config
  add column if not exists people_rotation boolean not null default false;
