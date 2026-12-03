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
 *  - schedule.impact: `{ teams: [{ teamId }] }`;
 *  - unavailability.changed (kernel 2.2.0): `{ userId, teamId, ... }`; exceção de membro tem `teamId` nulo
 *    (vale para as equipes dele), férias coletiva tem `userId` nulo e `teamId` (nulo = legada, todas);
 *  - work_hours.changed e shift_exception.changed (kernel 2.2.0): `{ teamId }`;
 *  - schedule.deleted (kernel 2.3.0): `{ schedule, shifts, wasPublished }`; a escala já foi apagada e o
 *    payload não traz a equipe, então ela vem dos membros escalados (`shifts[].userId`); rascunho é no-op.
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

const teamsOfUser = async (tx: PluginTx, userId: string): Promise<string[]> =>
  (
    await tx<{ team_id: string }[]>`
      select team_id::text as team_id from team_members where user_id = ${userId} and status = 'accepted'`
  ).map((r) => r.team_id);

const teamsOfUsers = async (tx: PluginTx, userIds: unknown[]): Promise<string[]> => {
  const users = ids(userIds);
  if (users.length === 0) return [];
  const rows = await tx<{ team_id: string }[]>`
    select distinct team_id::text as team_id from team_members
    where user_id = any(${users}::uuid[]) and status = 'accepted'`;
  return rows.map((r) => r.team_id);
};

const allEnabledTeams = async (tx: PluginTx): Promise<string[]> =>
  (await tx<{ team_id: string }[]>`select team_id::text as team_id from team_config where enabled`).map(
    (r) => r.team_id,
  );

export const SYNC_EVENTS = [
  'schedule.published',
  'shift.changed',
  'swap.approved',
  'shifts.recalculated',
  'schedule.impact',
  'unavailability.changed',
  'work_hours.changed',
  'shift_exception.changed',
  'schedule.deleted',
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
    case 'unavailability.changed': {
      const { userId, teamId } = payload;
      if (typeof teamId === 'string') return ids([teamId]);
      if (typeof userId === 'string') return ids([userId]).length ? teamsOfUser(tx, userId) : [];
      return userId === null && teamId === null ? allEnabledTeams(tx) : [];
    }
    case 'work_hours.changed':
    case 'shift_exception.changed':
      return ids([payload.teamId]);
    case 'schedule.deleted':
      if (payload.wasPublished !== true || !Array.isArray(payload.shifts)) return [];
      return teamsOfUsers(tx, payload.shifts.map((sh) => (isObject(sh) ? sh.userId : undefined)));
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
