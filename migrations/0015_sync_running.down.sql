update sync_runs set status = 'failed', finished_at = coalesce(finished_at, now()) where status = 'running';
alter table sync_runs drop constraint if exists sync_runs_status_check;
alter table sync_runs
  add constraint sync_runs_status_check check (status in ('success', 'partial', 'failed', 'skipped'));
