-- A troca da chamada passa a seguir o início de cada plantão (com um deslocamento), em vez de
-- uma cadência fixa. Negativo = antes do início, positivo = depois.
alter table team_config
  add column handoff_offset_minutes integer not null default 0
    check (handoff_offset_minutes between -720 and 720),
  drop column cadence,
  drop column run_hour;
