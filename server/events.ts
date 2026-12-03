import type { PluginContext, PluginTx } from '@plantao365/plugin-sdk';

/*
 * O plugin só ouve eventos da própria escala. Férias, exceções, feriados e horários são tratados
 * pelo Plantão365 (críticas na escala); só chegam aqui quando de fato mudam a escala, como
 * `schedule.changed`. O handler só marca `sync_requested_at` da equipe (barato e atômico com o
 * evento); quem sincroniza é o job, depois de um intervalo, juntando várias edições numa só
 * chamada ao Splunk.
 *
 * Payloads (contrato do kernel 2.4.0, `apps/api/src/events/types.ts` do app); todos trazem
 * `teamId`, inclusive `schedule.deleted`, quando a escala já não existe no banco:
 *  - schedule.published / schedule.changed / schedule.deleted: `{ teamId }`.
 * Payload fora do formato vira no-op: lançar aqui só faria o kernel repetir a entrega.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (values: unknown[]): string[] =>
  [...new Set(values.filter((v): v is string => typeof v === 'string' && UUID.test(v)))];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Marca as equipes (só as que têm a integração ativa) para ressincronizar. */
export async function requestSync(tx: PluginTx, teamIds: string[]): Promise<number> {
  const teams = ids(teamIds);
  if (teams.length === 0) return 0;
  const rows = await tx<{ team_id: string }[]>`
    update team_config set sync_requested_at = now()
    where team_id = any(${teams}::uuid[]) and enabled
    returning team_id`;
  return rows.length;
}

export const SYNC_EVENTS = ['schedule.published', 'schedule.changed', 'schedule.deleted'] as const;

/** Equipe afetada por um evento da escala; vazio quando o payload não tem o esperado. */
export function teamsAffected(type: string, payload: unknown): string[] {
  if (!(SYNC_EVENTS as readonly string[]).includes(type) || !isObject(payload)) return [];
  return ids([payload.teamId]);
}

export function registerSyncEvents(ctx: Pick<PluginContext, 'events' | 'logger'>): void {
  for (const type of SYNC_EVENTS) {
    ctx.events.subscribe(type, async (tx, event) => {
      const marked = await requestSync(tx, teamsAffected(type, event.payload));
      if (marked > 0) ctx.logger.info({ type, teams: marked }, 'Ressincronização do Splunk solicitada');
    });
  }
}
