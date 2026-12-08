import { isRefreshDue } from './refresh.js';
import { syncTeam, type SyncDeps, type SyncTrigger } from './sync.js';

/** Intervalo do job: só decide quem precisa sincronizar; o trabalho pesado roda por ciclo ou por pedido. */
export const JOB_INTERVAL_MS = 60_000;
/** Espera depois do último evento da escala, para juntar várias edições numa só sincronização. */
export const EVENT_DEBOUNCE_MS = 2 * 60_000;
const MINUTE_MS = 60_000;

interface TeamState {
  team_id: string;
  last_success: Date | null;
  last_run: Date | null;
  last_status: string | null;
  sync_requested_at: Date | null;
  refresh_enabled: boolean;
  refresh_interval_minutes: number;
  retry_enabled: boolean;
  retry_interval_minutes: number;
  skipped_retry_minutes: number;
  next_window_at: Date | null;
}

export interface DueTeam {
  teamId: string;
  trigger: SyncTrigger;
}

/** Equipes ativas com pedido de ressincronização vencido (evento) ou releitura periódica vencida. */
export async function findDueTeams(deps: SyncDeps): Promise<DueTeam[]> {
  const now = deps.now();
  const rows = await deps.withSchema((tx) =>
    tx<TeamState[]>`
      select c.team_id::text as team_id,
        (select max(r.finished_at) from sync_runs r
          where r.team_id = c.team_id and r.status = 'success') as last_success,
        (select max(r.finished_at) from sync_runs r where r.team_id = c.team_id) as last_run,
        (select r.status from sync_runs r where r.team_id = c.team_id
          order by r.started_at desc limit 1) as last_status,
        c.sync_requested_at, c.refresh_enabled, c.refresh_interval_minutes,
        c.retry_enabled, c.retry_interval_minutes, c.skipped_retry_minutes, c.next_window_at
      from team_config c
      where c.enabled`,
  );
  const due: DueTeam[] = [];
  for (const r of rows) {
    // Evento da escala tem prioridade: reflete a mudança sem esperar o próximo ciclo.
    if (r.sync_requested_at && now.getTime() - r.sync_requested_at.getTime() >= EVENT_DEBOUNCE_MS) {
      due.push({ teamId: r.team_id, trigger: 'schedule-impact' });
      continue;
    }
    // Turno além dos 90 dias do Splunk que chegou à janela: agenda no momento certo, mesmo sem releitura periódica.
    if (r.next_window_at && now.getTime() >= r.next_window_at.getTime()) {
      due.push({ teamId: r.team_id, trigger: 'scheduled' });
      continue;
    }
    if (!r.refresh_enabled) continue;
    if (!isRefreshDue(now, r.last_success, r.refresh_interval_minutes * MINUTE_MS)) continue;
    // Última tentativa sem sucesso: nova tentativa só se habilitada e depois da espera (não martela o Splunk).
    if (r.last_run && r.last_status !== 'success') {
      if (!r.retry_enabled) continue;
      // Sem turnos publicados a espera é maior: o gestor ainda pode estar montando a escala.
      const wait = (r.last_status === 'skipped' ? r.skipped_retry_minutes : r.retry_interval_minutes) * MINUTE_MS;
      if (now.getTime() - r.last_run.getTime() < wait) continue;
    }
    due.push({ teamId: r.team_id, trigger: 'scheduled' });
  }
  return due;
}

/** Uma passada do job: sincroniza, em sequência, cada equipe com ciclo vencido. Nunca lança. */
export async function runDueTeams(deps: SyncDeps): Promise<number> {
  let synced = 0;
  try {
    for (const { teamId, trigger } of await findDueTeams(deps)) {
      try {
        await syncTeam(deps, teamId, trigger);
        synced++;
      } catch (err) {
        deps.logger.error({ teamId, err: err instanceof Error ? err.message : 'unknown' }, 'Job do Splunk falhou');
      }
    }
  } catch (err) {
    deps.logger.error({ err: err instanceof Error ? err.message : 'unknown' }, 'Job do Splunk não leu as equipes');
  }
  return synced;
}
