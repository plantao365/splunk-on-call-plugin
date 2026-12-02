-- Usuário "base" da policy dedicada no Splunk: os overrides do plugin recaem sobre ele.
alter table team_config
  add column base_username text not null default '',
  add column sync_lock_until timestamptz;

-- Overrides criados pelo plugin: permitem reconciliar (manter, criar, remover) sem duplicar.
create table managed_overrides (
  public_id text primary key,
  team_id uuid not null,
  policy_slug text not null,
  base_username text not null,
  assigned_username text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index managed_overrides_team_idx on managed_overrides (team_id, starts_at);
