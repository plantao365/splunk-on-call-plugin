import { withProvisionLock } from './locks.js';
import { connect, failure, fromProviderError, type Failure, type IntegrationDeps } from './members.js';
import { ProviderError, type RotationShiftInput } from './provider/types.js';
import { TIME_ZONE } from './refresh.js';
import { saveRoutingKey } from './config.js';
import { loadCoverage, type CoverageGroup } from './coverage.js';
import { isRotationOutdated, rotationSnapshot, saveRotationSlug } from './settings.js';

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

export function buildShifts(coverage: CoverageGroup[], baseUsername: string, now: Date): RotationShiftInput[] {
  return coverage.map((g) => ({
    label: g.label,
    timezone: TIME_ZONE,
    start: startOfToday(now),
    duration: SHIFT_DAYS,
    days: g.days,
    startTime: parseTime(g.start),
    endTime: parseTime(g.end),
    usernames: [baseUsername],
  }));
}

export type RotationResult = { ok: true; slug: string; created: boolean; outdated: boolean } | Failure;

/**
 * Cria a rotation no time do Splunk (uma vez) e guarda o slug. Idempotente pelo nome. Se ela já existe
 * e os horários mudaram, devolve `outdated`: não há atualização de rotation na API pública que
 * tenhamos confirmado, então quem ajusta é a pessoa, no Splunk.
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
  const teamName = await deps.withSchema(
    async (tx) => (await tx<{ name: string }[]>`select name from teams where id = ${teamId}`)[0]?.name ?? 'equipe',
  );
  const label = `Plantão365 - ${teamName}`.slice(0, 100);
  const coverage = await deps.withSchema((tx) => loadCoverage(tx, teamId));
  const shifts = buildShifts(coverage, config.baseUsername, now);
  if (shifts.length === 0) return failure(422, 'validation_error', 'A equipe não tem horário de plantão cadastrado.');

  try {
    const existing = (await provider.listRotations(config.splunkTeamSlug)).find((r) => r.label === label);
    if (existing) {
      const applied = await deps.withSchema(
        async (tx) => (await tx<{ rotation_applied: unknown }[]>`select rotation_applied from team_config where team_id = ${teamId}`)[0]?.rotation_applied,
      );
      await deps.withSchema((tx) => saveRotationSlug(tx, teamId, existing.slug));
      const outdated = isRotationOutdated(applied, coverage, config.baseUsername);
      return { ok: true, slug: existing.slug, created: false, outdated };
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
    return { ok: true, slug, created: true, outdated: false };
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
  const find = async () =>
    (await provider.listRoutingKeys()).find((k) => k.routingKey.toLowerCase() === routingKey.toLowerCase());
  try {
    // Idempotente: ligada à policy = sucesso; existente em outra(s) = acrescenta a policy sem
    // remover os targets atuais; inexistente = cria (e, se a criação colidir com uma chave criada
    // em paralelo, relista e atualiza).
    const link = async (existing: Awaited<ReturnType<typeof find>>): Promise<void> => {
      if (!existing) return provider.createRoutingKey(routingKey, policy);
      if (existing.policySlugs.includes(policy)) return;
      await provider.updateRoutingKey(existing.routingKey, [...existing.policySlugs, policy], existing.isMultiResponder);
    };
    const existing = await find();
    try {
      await link(existing);
    } catch (err) {
      if (existing || !(err instanceof ProviderError) || err.code !== 'invalid') throw err;
      await link(await find());
    }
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
