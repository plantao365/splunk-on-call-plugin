import { isCycleDue } from './cadence.js';
import type { Cadence } from './config.js';
import { syncTeam, type SyncDeps } from './sync.js';

/** Intervalo do job: só decide quem está no ciclo; o trabalho pesado roda uma vez por ciclo. */
export const JOB_INTERVAL_MS = 5 * 60_000;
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
}

/** Equipes ativas cujo ciclo venceu e que podem tentar agora. */
export async function findDueTeams(deps: SyncDeps): Promise<string[]> {
  const now = deps.now();
  const rows = await deps.withSchema((tx) =>
    tx<TeamState[]>`
      select c.team_id::text as team_id, c.cadence, c.run_hour,
        (select max(r.finished_at) from sync_runs r
          where r.team_id = c.team_id and r.status = 'success') as last_success,
        (select max(r.finished_at) from sync_runs r where r.team_id = c.team_id) as last_run,
        (select r.status from sync_runs r where r.team_id = c.team_id
          order by r.started_at desc limit 1) as last_status
      from team_config c
      where c.enabled`,
  );
  return rows
    .filter((r) => {
      if (!isCycleDue(r.cadence, r.run_hour, now, r.last_success)) return false;
      if (!r.last_run) return true;
      const wait = r.last_status === 'skipped' ? RETRY_AFTER_SKIPPED_MS : RETRY_AFTER_MS;
      return now.getTime() - r.last_run.getTime() >= wait;
    })
    .map((r) => r.team_id);
}

/** Uma passada do job: sincroniza, em sequência, cada equipe com ciclo vencido. Nunca lança. */
export async function runDueTeams(deps: SyncDeps): Promise<number> {
  let synced = 0;
  try {
    for (const teamId of await findDueTeams(deps)) {
      try {
        await syncTeam(deps, teamId, 'scheduled');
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
