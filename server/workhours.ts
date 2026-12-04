import type { PluginTx } from '@plantao365/plugin-sdk';
import { withProvisionLock } from './locks.js';
import { connect, type IntegrationDeps } from './members.js';
import { buildSteps, hasCustomEntries, sameSteps } from './policy.js';
import { buildReleasedSteps } from './release.js';
import { ProviderError, type PolicyStep } from './provider/types.js';
import { localDateString } from './refresh.js';

/*
 * Jornada de trabalho: dentro dela TODOS os membros da equipe são chamados pelo Splunk (passo 1 da
 * policy), exceto quem tem férias, folga ou outro afastamento no dia. Fora dela, vale o plantão
 * de sempre (rotation + overrides do plantonista). O Splunk não tem "horário comercial" na
 * policy, então o plugin troca os passos da policy na entrada e na saída da jornada.
 *
 * Jornada do dia: a exceção por data da equipe (`shift_exceptions.work_periods`), se tiver
 * períodos; senão, a jornada padrão (`work_periods`) em dia útil que não seja feriado.
 */

const SP_OFFSET_MINUTES = -180; // America/Sao_Paulo, sem horário de verão

export interface WorkPeriod {
  startMinute: number;
  endMinute: number;
}

/** Períodos da jornada num dia. `exception` nulo = a equipe não definiu exceção com períodos. */
export function periodsFor(
  date: string,
  defaults: WorkPeriod[],
  exception: WorkPeriod[] | null,
  isHoliday: boolean,
): WorkPeriod[] {
  if (exception && exception.length > 0) return exception;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6 || isHoliday) return [];
  return defaults;
}

/** Minuto do dia (0 a 1439) em São Paulo. */
export const localMinute = (now: Date): number => {
  const shifted = new Date(now.getTime() + SP_OFFSET_MINUTES * 60_000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
};

export const insidePeriods = (minute: number, periods: WorkPeriod[]): boolean =>
  periods.some((p) => minute >= p.startMinute && minute < p.endMinute);

export interface Person {
  id: string;
  name: string;
  email: string;
}

export type DesiredMode = { mode: 'normal' } | { mode: 'workday'; members: Person[] };

export const signatureOf = (mode: DesiredMode): string =>
  mode.mode === 'normal' ? 'normal' : `workday:${mode.members.map((m) => m.id).join(',')}`;

const toPeriods = (value: unknown): WorkPeriod[] | null => {
  if (!Array.isArray(value)) return null;
  return value.flatMap((v): WorkPeriod[] => {
    const p = v as { startMinute?: unknown; endMinute?: unknown } | null;
    return typeof p?.startMinute === 'number' && typeof p.endMinute === 'number'
      ? [{ startMinute: p.startMinute, endMinute: p.endMinute }]
      : [];
  });
};

/**
 * Estado desejado agora: `workday` com os membros disponíveis quando `now` está dentro da jornada e
 * há alguém disponível; `normal` em qualquer outro caso (inclusive todos de folga).
 */
export async function desiredMode(tx: PluginTx, teamId: string, now: Date): Promise<DesiredMode> {
  const date = localDateString(now);
  const [exception] = await tx<{ work_periods: unknown }[]>`
    select work_periods from shift_exceptions where team_id = ${teamId} and date = ${date}::date`;
  const defaults = (
    await tx<{ start_minute: number; end_minute: number }[]>`
      select start_minute, end_minute from work_periods where team_id = ${teamId} order by position`
  ).map((r) => ({ startMinute: r.start_minute, endMinute: r.end_minute }));
  const holiday = await tx<{ one: number }[]>`select 1 as one from holidays where date = ${date}::date limit 1`;
  const periods = periodsFor(date, defaults, toPeriods(exception?.work_periods), holiday.length > 0);
  if (!insidePeriods(localMinute(now), periods)) return { mode: 'normal' };

  const collective = await tx<{ one: number }[]>`
    select 1 as one from unavailabilities
    where user_id is null and (team_id is null or team_id = ${teamId})
      and start_date <= ${date}::date and end_date >= ${date}::date limit 1`;
  if (collective.length > 0) return { mode: 'normal' };

  // Parâmetro da equipe no core: com includePendingMembers, convite pendente também conta (recusado nunca).
  const [parameters] = await tx<{ include_pending: boolean }[]>`
    select include_pending_members as include_pending from team_parameters where team_id = ${teamId}`;
  const statuses = parameters?.include_pending ? ['accepted', 'pending'] : ['accepted'];
  const members = await tx<Person[]>`
    select u.id::text as id, u.name, u.email from team_members tm
    join users u on u.id = tm.user_id
    where tm.team_id = ${teamId} and tm.status = any(${statuses}) and u.active
      and tm.participates_in_rotation and (tm.joined_at is null or tm.joined_at <= ${date}::date)
      and not exists (
        select 1 from unavailabilities a
        where a.user_id = u.id and a.start_date <= ${date}::date and a.end_date >= ${date}::date)
    order by u.id`;
  return members.length > 0 ? { mode: 'workday', members } : { mode: 'normal' };
}

/** Passo 1 com todos os disponíveis; o fallback (quem ainda não está no passo 1) vem depois. */
export function buildWorkdaySteps(
  memberUsernames: string[],
  fallbackUsernames: string[],
  delayMinutes: number,
): PolicyStep[] {
  const first = [...new Set(memberUsernames)];
  const steps: PolicyStep[] = [{ timeoutMinutes: 0, usernames: first }];
  const extras = [...new Set(fallbackUsernames)].filter((u) => !first.includes(u));
  if (extras.length > 0) steps.push({ timeoutMinutes: delayMinutes, usernames: extras });
  return steps;
}

/** `unchanged`: nada a fazer; `already`: o Splunk já estava assim; `busy`: outra operação em curso. */
export type ApplyOutcome = 'unchanged' | 'applied' | 'already' | 'blocked' | 'skipped' | 'failed' | 'busy';

const saveSignature = (deps: IntegrationDeps, teamId: string, signature: string) =>
  deps.withSchema((tx) => tx`update team_config set workhours_applied = ${signature} where team_id = ${teamId}`);

/**
 * Leva a policy da equipe ao estado desejado agora. Barato quando nada mudou (consultas locais);
 * só fala com o Splunk na entrada/saída da jornada ou quando a lista de disponíveis muda.
 */
export async function applyWorkHours(deps: IntegrationDeps, teamId: string, now: Date): Promise<ApplyOutcome> {
  const state = await deps.withSchema(async (tx) => {
    const [c] = await tx<{ policy: string; applied: string | null }[]>`
      select escalation_policy as policy, workhours_applied as applied from team_config
      where team_id = ${teamId} and enabled and not unified_policy`;
    if (!c || !c.policy) return null;
    return { applied: c.applied, mode: await desiredMode(tx, teamId, now) };
  });
  if (!state) return 'skipped';
  const signature = signatureOf(state.mode);
  if (state.applied === signature) return 'unchanged';
  // Primeira avaliação e fora da jornada: a policy já está no estado normal, nada a ajustar.
  if (state.applied === null && state.mode.mode === 'normal') {
    await saveSignature(deps, teamId, signature);
    return 'unchanged';
  }
  const outcome = await withProvisionLock(deps, teamId, 'policy', () =>
    doApply(deps, teamId, state.mode, signature),
  );
  return typeof outcome === 'string' ? outcome : 'busy';
}

async function doApply(
  deps: IntegrationDeps,
  teamId: string,
  mode: DesiredMode,
  signature: string,
): Promise<ApplyOutcome> {
  const connected = await connect(deps, teamId, { needTeam: false });
  if (!connected.ok) return 'skipped';
  const { provider, config } = connected.conn;
  try {
    const usernamesOf = async (people: Person[]): Promise<string[]> => {
      const found: string[] = [];
      for (const p of people) {
        const username = await provider.findUsernameByEmail(p.email);
        if (username) found.push(username);
        else deps.logger.warn({ teamId, userId: p.id }, 'Membro sem conta no Splunk: fora da chamada da jornada');
      }
      return found;
    };
    const fallbackPeople = config.fallbackUserIds.length
      ? await deps.withSchema(
          (tx) => tx<Person[]>`select id::text as id, name, email from users
            where id = any(${config.fallbackUserIds}::uuid[]) and active`,
        )
      : [];
    const fallback = await usernamesOf(fallbackPeople);
    const normal = () =>
      config.coverageReleased && fallback.length > 0
        ? buildReleasedSteps(fallback)
        : buildSteps(config.baseUsername, fallback, config.fallbackDelayMinutes, config.rotationSlug);

    let steps = normal();
    if (mode.mode === 'workday') {
      const members = await usernamesOf(mode.members);
      if (members.length > 0) steps = buildWorkdaySteps(members, fallback, config.fallbackDelayMinutes);
    }

    const existing = await provider.getPolicy(config.escalationPolicy);
    if (hasCustomEntries(existing, config.rotationSlug)) {
      deps.logger.warn({ teamId }, 'Política com passos que o plugin não criou: jornada não aplicada');
      await saveSignature(deps, teamId, signature);
      return 'blocked';
    }
    if (sameSteps(existing, steps)) {
      await saveSignature(deps, teamId, signature);
      return 'already';
    }
    await provider.updatePolicySteps(config.escalationPolicy, steps);
    await saveSignature(deps, teamId, signature);
    deps.logger.info({ teamId, mode: mode.mode }, 'Política do Splunk ajustada pela jornada de trabalho');
    return 'applied';
  } catch (err) {
    if (err instanceof ProviderError) {
      deps.logger.error({ teamId, code: err.code }, 'Jornada de trabalho não aplicada no Splunk');
      return 'failed';
    }
    throw err;
  }
}

/** Uma passada do job: avalia cada equipe ativa. Nunca lança; devolve quantas policies mudaram. */
export async function runWorkHours(deps: IntegrationDeps & { now(): Date }): Promise<number> {
  let changed = 0;
  try {
    const teams = await deps.withSchema(
      (tx) => tx<{ team_id: string }[]>`select team_id::text as team_id from team_config where enabled`,
    );
    for (const { team_id } of teams) {
      try {
        if ((await applyWorkHours(deps, team_id, deps.now())) === 'applied') changed++;
      } catch (err) {
        deps.logger.error(
          { teamId: team_id, err: err instanceof Error ? err.message : 'unknown' },
          'Jornada de trabalho falhou',
        );
      }
    }
  } catch (err) {
    deps.logger.error({ err: err instanceof Error ? err.message : 'unknown' }, 'Job da jornada não leu as equipes');
  }
  return changed;
}
