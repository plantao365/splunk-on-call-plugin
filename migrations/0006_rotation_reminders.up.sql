-- Idempotente: pode rodar de novo sem erro (add column/create ... if not exists).
-- Time do Splunk, rotation criada pelo plugin e regras de aviso por e-mail.
alter table team_config
  add column if not exists splunk_team_slug text not null default '',
  add column if not exists rotation_slug text not null default '',
  -- {weekday:{enabled,start:"HH:MM",end:"HH:MM"}, weekend:{...}}; vazio = padrão do plugin.
  add column if not exists rotation_settings jsonb not null default '{}',
  -- [{kind:"before"|"start"|"end", minutes, assignee, fallback}]; vazio = nenhum aviso.
  add column if not exists reminders jsonb not null default '[]';

-- Avisos já enviados: garante um e-mail por turno, regra e pessoa, e alimenta a tela.
create table if not exists reminder_log (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  shift_key text not null,
  kind text not null check (kind in ('before', 'start', 'end')),
  minutes integer not null default 0,
  recipient_id uuid not null,
  recipient_name text not null,
  role text not null check (role in ('assignee', 'fallback')),
  shift_starts_at timestamptz not null,
  shift_ends_at timestamptz not null,
  sent_at timestamptz not null default now(),
  unique (team_id, shift_key, kind, minutes, recipient_id)
);

create index if not exists reminder_log_team_idx on reminder_log (team_id, sent_at desc);
