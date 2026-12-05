-- Execução em andamento: o registro nasce no início da sincronização e é concluído no fim.
alter table sync_runs drop constraint if exists sync_runs_status_check;
alter table sync_runs
  add constraint sync_runs_status_check check (status in ('running', 'success', 'partial', 'failed', 'skipped'));
