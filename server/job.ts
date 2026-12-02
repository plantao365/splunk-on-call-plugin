import { isCycleDue } from './cadence.js';
import type { Cadence } from './config.js';
import { syncTeam, type SyncDeps, type SyncTrigger } from './sync.js';

/** Intervalo do job: só decide quem precisa sincronizar; o trabalho pesado roda por ciclo ou por pedido. */
export const JOB_INTERVAL_MS = 60_000;
/** Espera depois do último evento da escala, para juntar várias edições numa só sincronização. */
export const EVENT_DEBOUNCE_MS = 2 * 60_000;
/** Depois de uma tentativa sem sucesso, espera antes de tentar de novo (não martela o Splunk). */
const RETRY_AFTER_MS = 60 * 60_000;
/** Sem turnos publicados, a espera é maior: o gestor ainda pode estar montando a escala. */
const RETRY_AFTER_SKIPPED_MS = 6 * 60 * 60_000;

interface TeamState {
  team_id: string;
  cadence: Cadence;
  run_hour: number;
  last_success: Date | null;
  last_run: Date | null;
  last_status: string | null;
  sync_requested_at: Date | null;
}

export interface DueTeam {
  teamId: string;
  trigger: SyncTrigger;
}

/** Equipes ativas com pedido de ressincronização vencido (evento) ou ciclo vencido (cadência). */
export async function findDueTeams(deps: SyncDeps): Promise<DueTeam[]> {
  const now = deps.now();
  const rows = await deps.withSchema((tx) =>
    tx<TeamState[]>`
      select c.team_id::text as team_id, c.cadence, c.run_hour,
        (select max(r.finished_at) from sync_runs r
          where r.team_id = c.team_id and r.status = 'success') as last_success,
        (select max(r.finished_at) from sync_runs r where r.team_id = c.team_id) as last_run,
        (select r.status from sync_runs r where r.team_id = c.team_id
          order by r.started_at desc limit 1) as last_status,
        c.sync_requested_at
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
    if (!isCycleDue(r.cadence, r.run_hour, now, r.last_success)) continue;
    const wait = r.last_status === 'skipped' ? RETRY_AFTER_SKIPPED_MS : RETRY_AFTER_MS;
    if (!r.last_run || now.getTime() - r.last_run.getTime() >= wait) {
      due.push({ teamId: r.team_id, trigger: 'scheduled' });
    }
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
