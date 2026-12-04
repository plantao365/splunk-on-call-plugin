-- Idempotente: pode rodar de novo sem erro (add column if not exists).
-- Horário comercial: policy do time todo e virada da routing key entre ela e a policy do plantão.
alter table team_config
  add column if not exists business_hours_enabled boolean not null default false,
  add column if not exists business_policy text not null default '',
  add column if not exists routing_mode text check (routing_mode in ('business', 'oncall')),
  add column if not exists routing_attempt_at timestamptz;
