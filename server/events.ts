import type { PluginContext, PluginTx } from '@plantao365/plugin-sdk';

/*
 * Eventos do core que mudam quem está de plantão numa escala publicada. O handler só marca
 * `sync_requested_at` da(s) equipe(s) (barato e atômico com o evento); quem sincroniza é o job,
 * depois de um intervalo, juntando várias edições numa só chamada ao Splunk.
 *
 * Payloads (contrato do kernel 2.0.0, `apps/api/src/events/types.ts` do app):
 *  - schedule.published / shift.changed: `{ schedule: { id } }` (a equipe vem da escala);
 *  - swap.approved: `{ swap: { requesterShift: { id } } }` (a equipe vem do plantão);
 *  - shifts.recalculated: `{ notices: [{ shiftId }] }`;
 *  - schedule.impact: `{ teams: [{ teamId }] }`.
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

const teamsOfSchedule = async (tx: PluginTx, scheduleId: unknown): Promise<string[]> => {
  const [id] = ids([scheduleId]);
  if (!id) return [];
  const rows = await tx<{ team_id: string }[]>`select team_id::text as team_id from schedules where id = ${id}`;
  return rows.map((r) => r.team_id);
};

const teamsOfShifts = async (tx: PluginTx, shiftIds: unknown[]): Promise<string[]> => {
  const shifts = ids(shiftIds);
  if (shifts.length === 0) return [];
  const rows = await tx<{ team_id: string }[]>`
    select distinct sc.team_id::text as team_id
    from shifts s join schedules sc on sc.id = s.schedule_id
    where s.id = any(${shifts}::uuid[])`;
  return rows.map((r) => r.team_id);
};

export const SYNC_EVENTS = [
  'schedule.published',
  'shift.changed',
  'swap.approved',
  'shifts.recalculated',
  'schedule.impact',
] as const;

/** Descobre as equipes afetadas por um evento; vazio quando o payload não tem o esperado. */
export async function teamsAffected(tx: PluginTx, type: string, payload: unknown): Promise<string[]> {
  if (!isObject(payload)) return [];
  switch (type) {
    case 'schedule.published':
    case 'shift.changed':
      return teamsOfSchedule(tx, isObject(payload.schedule) ? payload.schedule.id : undefined);
    case 'swap.approved': {
      const swap = payload.swap;
      const shift = isObject(swap) && isObject(swap.requesterShift) ? swap.requesterShift.id : undefined;
      return teamsOfShifts(tx, [shift]);
    }
    case 'shifts.recalculated':
      return teamsOfShifts(
        tx,
        Array.isArray(payload.notices) ? payload.notices.map((n) => (isObject(n) ? n.shiftId : undefined)) : [],
      );
    case 'schedule.impact':
      return ids(Array.isArray(payload.teams) ? payload.teams.map((t) => (isObject(t) ? t.teamId : undefined)) : []);
    default:
      return [];
  }
}

export function registerSyncEvents(ctx: Pick<PluginContext, 'events' | 'logger'>): void {
  for (const type of SYNC_EVENTS) {
    ctx.events.subscribe(type, async (tx, event) => {
      const teams = await teamsAffected(tx, type, event.payload);
      const marked = await requestSync(tx, teams);
      if (marked > 0) ctx.logger.info({ type, teams: marked }, 'Ressincronização do Splunk solicitada');
    });
  }
}
