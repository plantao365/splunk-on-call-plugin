-- Dica de exibição das credenciais (últimos 4 caracteres): evita decifrar só para mostrar na tela.
alter table team_config
  add column api_id_hint text,
  add column api_key_hint text,
  add column routing_key_hint text;
