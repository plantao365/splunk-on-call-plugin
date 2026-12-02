-- Idempotente: pode rodar de novo sem erro (drop ... if exists).
drop table if exists reminder_log;
alter table team_config
  drop column if exists splunk_team_slug,
  drop column if exists rotation_slug,
  drop column if exists rotation_settings,
  drop column if exists reminders;
