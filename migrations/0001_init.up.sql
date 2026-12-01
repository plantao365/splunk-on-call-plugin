-- Roda no schema plugin_splunk_on_call (search_path do kernel).
create table team_config (
  team_id uuid primary key,
  enabled boolean not null default false,
  cadence text not null default 'daily' check (cadence in ('daily', 'weekly', 'monthly')),
  run_hour smallint not null default 6 check (run_hour between 0 and 23),
  api_url text not null default '',
  -- Credenciais cifradas (AES-256-GCM, envelope); nunca em claro. Ver server/crypto.ts.
  api_id_enc text,
  api_key_enc text,
  routing_key_enc text,
  escalation_policy text not null default '',
  fallback_user_ids uuid[] not null default '{}',
  fallback_delay_minutes integer not null default 5 check (fallback_delay_minutes between 0 and 1440),
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create table sync_runs (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  trigger text not null check (trigger in ('scheduled', 'manual', 'schedule-impact')),
  period_start date not null,
  period_end date not null,
  status text not null check (status in ('success', 'partial', 'failed', 'skipped')),
  changed boolean not null default false,
  fallback_applied boolean not null default false,
  assignments jsonb not null default '[]',
  error_code text,
  error_message text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index sync_runs_team_idx on sync_runs (team_id, started_at desc);
