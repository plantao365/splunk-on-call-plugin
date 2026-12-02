drop table reminder_log;
alter table team_config
  drop column splunk_team_slug,
  drop column rotation_slug,
  drop column rotation_settings,
  drop column reminders;
