import { withProvisionLock } from './locks.js';
import { connect, failure, fromProviderError, type Failure, type IntegrationDeps } from './members.js';
import { ProviderError, type OnCallProvider, type RotationInfo, type RotationShiftInput, type WeekDay } from './provider/types.js';
import { TIME_ZONE } from './refresh.js';
import { markRoutingKeyLinked, saveRoutingKey } from './config.js';
import { ensureRoutingKey } from './routing-key.js';
import { loadCoverage, type CoverageGroup } from './coverage.js';
import { isRotationOutdated, rotationSnapshot, saveRotationSlug } from './settings.js';
import { applyPeopleRotation, repointPolicy, stampOf } from './rotation-people.js';
import type { ConfigDto } from './config.js';

/*
 * Rotation do plugin no Splunk. Ela só define a JANELA de cobertura (os horários do plantão por dia
 * da semana, vindos do cadastro de escala), tendo o usuário base como único membro: quem recebe a chamada em cada plantão é
 * decidido pelos overrides da sincronização, que trocam o usuário base. Feriados não cabem na
 * máscara da rotation (ela só conhece dia da semana e horário); eles são cobertos pelos overrides,
 * que seguem os plantões publicados.
 */

/** Duração de cada turno em dias; com um só membro a rotação se repete sem troca. */
const SHIFT_DAYS = 7;

const parseTime = (hhmm: string) => ({ hour: Number(hhmm.slice(0, 2)), minute: Number(hhmm.slice(3, 5)) });

/** Meia-noite de hoje em São Paulo (UTC-3, sem horário de verão). */
const startOfToday = (now: Date): number => {
  const local = new Date(now.getTime() - 3 * 3600_000);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + 3 * 3600_000;
};

const WEEK_ORDER: WeekDay[] = ['su', 'm', 't', 'w', 'th', 'f', 'sa'];
const nextDay = (d: WeekDay): WeekDay => WEEK_ORDER[(WEEK_ORDER.indexOf(d) + 1) % 7]!;

/**
 * O Splunk descarta em silêncio turno cuja janela cruza a meia-noite (início maior que o fim; o
 * fim 00:00 vale). Por isso o plantão que atravessa a virada vira dois turnos: da hora de início até
 * 00:00 nos dias do grupo, e de 00:00 até o fim no dia seguinte a cada um deles.
 */
export function buildShifts(coverage: CoverageGroup[], baseUsername: string, now: Date): RotationShiftInput[] {
  const start = startOfToday(now);
  const shift = (label: string, days: WeekDay[], from: string, to: string): RotationShiftInput => ({
    label,
    timezone: TIME_ZONE,
    start,
    duration: SHIFT_DAYS,
    days,
    startTime: parseTime(from),
    endTime: parseTime(to),
    usernames: [baseUsername],
  });
  return coverage.flatMap((g) => {
    if (g.end === '00:00' || g.start < g.end) return [shift(g.label, g.days, g.start, g.end)];
    return [
      shift(g.label, g.days, g.start, '00:00'),
      shift(`${g.label} (madrugada)`, g.days.map(nextDay), '00:00', g.end),
    ];
  });
}

/**
 * Horários mudaram: a API pública não atualiza rotation, então cria a nova, religa a policy a ela, guarda o
 * retrato e só então apaga a antiga. Sem a policy apontando para a antiga (passo que o plugin não entende),
 * desfaz a nova e falha: apagar a antiga deixaria a policy sem rotation.
 */
export async function replaceRotation(
  deps: Pick<IntegrationDeps, 'withSchema' | 'logger'>,
  provider: OnCallProvider,
  teamId: string,
  config: ConfigDto,
  coverage: CoverageGroup[],
  old: Pick<RotationInfo, 'slug' | 'id'>,
  now: Date,
): Promise<string> {
  const shifts = buildShifts(coverage, config.baseUsername, now);
  if (shifts.length === 0) throw new ProviderError('invalid', 'A equipe não tem horário de plantão cadastrado.');
  const teamName = await deps.withSchema(
    async (tx) => (await tx<{ name: string }[]>`select name from teams where id = ${teamId}`)[0]?.name ?? 'equipe',
  );
  const label = `Plantão365 - ${teamName} (${stampOf(now)})`.slice(0, 100);
  const slug = await provider.createRotation({ teamSlug: config.splunkTeamSlug, label, shifts });
  const moved = config.escalationPolicy
    ? await repointPolicy(provider, config.escalationPolicy, old.slug, slug)
    : false;
  if (!moved) {
    const created = (await provider.listRotations(config.splunkTeamSlug).catch(() => [])).find((r) => r.slug === slug);
    if (created) await provider.deleteRotation(config.splunkTeamSlug, created).catch(() => undefined);
    throw new ProviderError('invalid', 'A policy não aponta para a rotação anterior: ajuste os turnos no Splunk.');
  }
  await deps.withSchema((tx) => saveRotationSlug(tx, teamId, slug, rotationSnapshot(coverage, config.baseUsername)));
  await provider.deleteRotation(config.splunkTeamSlug, old).catch((err) => {
    deps.logger.warn(
      { teamId, slug: old.slug, err: err instanceof Error ? err.message : 'unknown' },
      'Rotação anterior não apagada: fica órfã',
    );
  });
  deps.logger.info({ teamId, slug }, 'Rotação do Splunk recriada com os horários novos');
  return slug;
}

export type RotationResult =
  | { ok: true; slug: string; created: boolean; outdated: boolean; recreated?: boolean }
  | Failure;

/**
 * Cria a rotation no time do Splunk (uma vez) e guarda o slug. Idempotente pelo nome. Se ela já existe
 * e os horários mudaram, devolve `outdated`: não há atualização de rotation na API pública que
 * tenhamos confirmado, então quem ajusta é a pessoa, no Splunk. Rotation existente sem nenhum turno
 * (resíduo de criação que o Splunk esvaziou) não escala ninguém: é apagada e recriada, para que
 * reaplicar converja sem intervenção manual.
 */
export const applyRotation = (
  deps: IntegrationDeps,
  teamId: string,
  now: Date = new Date(),
): Promise<RotationResult> => withProvisionLock(deps, teamId, 'rotation', () => doApplyRotation(deps, teamId, now));

async function doApplyRotation(deps: IntegrationDeps, teamId: string, now: Date): Promise<RotationResult> {
  const connected = await connect(deps, teamId, { needTeam: true });
  if (!connected.ok) return connected;
  const { provider, config } = connected.conn;
  if (!config.baseUsername) {
    return failure(422, 'config_incomplete', 'Salve o usuário base antes de criar a rotação.');
  }
  if (config.peopleRotation) return applyPeopleRotation(deps, provider, teamId, config, now);
  const teamName = await deps.withSchema(
    async (tx) => (await tx<{ name: string }[]>`select name from teams where id = ${teamId}`)[0]?.name ?? 'equipe',
  );
  const label = `Plantão365 - ${teamName}`.slice(0, 100);
  const coverage = await deps.withSchema((tx) => loadCoverage(tx, teamId));
  const shifts = buildShifts(coverage, config.baseUsername, now);
  if (shifts.length === 0) return failure(422, 'validation_error', 'A equipe não tem horário de plantão cadastrado.');

  try {
    const listed = await provider.listRotations(config.splunkTeamSlug);
    let existing =
      (config.rotationSlug ? listed.find((r) => r.slug === config.rotationSlug) : undefined) ??
      listed.find((r) => r.label === label);
    let recreated = false;
    if (existing?.shiftCount === 0) {
      deps.logger.warn({ teamId, slug: existing.slug }, 'Rotação do Splunk sem turnos: recriando');
      await provider.deleteRotation(config.splunkTeamSlug, existing);
      existing = undefined;
      recreated = true;
    }
    if (existing) {
      const applied = await deps.withSchema(
        async (tx) => (await tx<{ rotation_applied: unknown }[]>`select rotation_applied from team_config where team_id = ${teamId}`)[0]?.rotation_applied,
      );
      await deps.withSchema((tx) => saveRotationSlug(tx, teamId, existing.slug));
      if (isRotationOutdated(applied, coverage, config.baseUsername)) {
        const slug = await replaceRotation(deps, provider, teamId, config, coverage, existing, now);
        return { ok: true, slug, created: true, outdated: false, recreated: true };
      }
      return { ok: true, slug: existing.slug, created: false, outdated: false };
    }
    let slug: string;
    try {
      slug = await provider.createRotation({ teamSlug: config.splunkTeamSlug, label, shifts });
    } catch (err) {
      // Resultado ambíguo (timeout após o Splunk criar): se a rotation apareceu, adota em vez de falhar.
      if (!(err instanceof ProviderError) || err.code !== 'unavailable') throw err;
      const created = (await provider.listRotations(config.splunkTeamSlug).catch(() => [])).find((r) => r.label === label);
      if (!created) throw err;
      slug = created.slug;
    }
    try {
      await deps.withSchema((tx) =>
        saveRotationSlug(tx, teamId, slug, rotationSnapshot(coverage, config.baseUsername)),
      );
    } catch {
      deps.logger.error({ teamId, slug }, 'Rotação criada no Splunk, mas o slug não foi salvo');
      return failure(502, 'slug_not_saved', `Rotação criada no Splunk (${slug}), mas não foi possível salvar o slug.`);
    }
    deps.logger.info({ teamId, slug }, 'Rotação do Splunk criada');
    return { ok: true, slug, created: true, outdated: false, ...(recreated ? { recreated } : {}) };
  } catch (err) {
    if (err instanceof ProviderError) return fromProviderError(err);
    throw err;
  }
}

/** Liga a routing key à policy do plugin; `routingKey` novo é salvo (cifrado) antes de ligar. */
export const linkRoutingKey = (
  deps: IntegrationDeps,
  teamId: string,
  options: { routingKey?: string; actorId?: string } = {},
): Promise<{ ok: true } | Failure> => withProvisionLock(deps, teamId, 'routing-key', () => doLinkRoutingKey(deps, teamId, options));

async function doLinkRoutingKey(
  deps: IntegrationDeps,
  teamId: string,
  options: { routingKey?: string; actorId?: string },
): Promise<{ ok: true } | Failure> {
  if (options.routingKey && options.actorId) {
    const { routingKey, actorId } = options;
    await deps.withSchema((tx) => saveRoutingKey(tx, deps.cipher, teamId, routingKey, actorId));
  }
  const connected = await connect(deps, teamId, { needTeam: false });
  if (!connected.ok) return connected;
  const { provider, config, routingKey } = connected.conn;
  if (!config.escalationPolicy) return failure(422, 'config_incomplete', 'Crie a política antes de ligar a routing key.');
  if (!routingKey) return failure(422, 'routing_key_missing', 'Salve a routing key na configuração antes de ligá-la à política.');
  const policy = config.escalationPolicy;
  try {
    await ensureRoutingKey(provider, routingKey, policy, { appendToExisting: true });
    await deps.withSchema((tx) => markRoutingKeyLinked(tx, teamId));
    return { ok: true };
  } catch (err) {
    if (err instanceof ProviderError) {
      return err.code === 'invalid'
        ? failure(422, 'routing_key_rejected', 'O Splunk recusou a routing key (a chave padrão não pode ser alterada). Aponte-a para a política no Splunk.')
        : fromProviderError(err);
    }
    throw err;
  }
}
