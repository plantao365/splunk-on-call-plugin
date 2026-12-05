import { withProvisionLock } from './locks.js';
import { connect, failure, fromProviderError, listMemberLinks, type Failure, type IntegrationDeps } from './members.js';
import { currentRoutingMode, type RoutingMode } from './routing-mode.js';
import { defaultRoutingKey } from './routing-key.js';
import { ProviderError, type OnCallProvider, type PolicyStep } from './provider/types.js';
import { sameSteps } from './policy.js';

/*
 * Horário comercial. Duas policies, uma routing key:
 *  - policy do plantão (a de sempre): usuário base + overrides + fallback; vale fora do expediente,
 *    nos fins de semana e feriados (`oncall`);
 *  - policy do horário comercial (criada aqui): passo 1 com todos os membros vinculados da equipe,
 *    acionados ao mesmo tempo (`business`).
 * O job (1 min) compara o modo vigente (cadastros do Plantão365) com o último aplicado e, na virada,
 * aponta a routing key para a policy certa. Só mexe nos targets que são as duas policies do plugin.
 */

export interface BusinessDeps extends IntegrationDeps {
  now(): Date;
}

/** Depois de uma virada que falhou, espera antes de tentar de novo (não martela o Splunk). */
export const RETRY_AFTER_MS = 5 * 60_000;

export function buildBusinessSteps(
  memberUsernames: string[],
  fallbackUsernames: string[],
  delayMinutes: number,
): PolicyStep[] {
  const everyone = [...new Set(memberUsernames)];
  const steps: PolicyStep[] = [{ timeoutMinutes: 0, usernames: everyone }];
  const extras = [...new Set(fallbackUsernames)].filter((u) => !everyone.includes(u));
  if (extras.length > 0) steps.push({ timeoutMinutes: delayMinutes, usernames: extras });
  return steps;
}

/** Aponta a routing key para `wanted`, trocando só as policies do plugin e preservando os demais targets. */
export async function pointRoutingKey(
  provider: OnCallProvider,
  routingKey: string,
  wanted: string,
  pluginPolicies: string[],
): Promise<'created' | 'updated' | 'unchanged'> {
  const existing = (await provider.listRoutingKeys()).find((k) => k.routingKey.toLowerCase() === routingKey.toLowerCase());
  if (!existing) {
    await provider.createRoutingKey(routingKey, wanted);
    return 'created';
  }
  const targets = [...existing.policySlugs.filter((s) => !pluginPolicies.includes(s)), wanted];
  const same = targets.length === existing.policySlugs.length && targets.every((t) => existing.policySlugs.includes(t));
  if (same) return 'unchanged';
  await provider.updateRoutingKey(existing.routingKey, targets, existing.isMultiResponder);
  return 'updated';
}

export type RemovePolicyResult = { ok: true; deleted: boolean; message?: string } | Failure;

/**
 * Apaga a policy do horário comercial que o plugin criou (policy única). Só apaga com o horário comercial já
 * desligado e sem routing key apontando para ela; senão deixa como está e diz o motivo. Idempotente: sem policy
 * registrada, não faz nada; 404 no Splunk conta como já apagada.
 */
export const removeBusinessPolicy = (deps: BusinessDeps, teamId: string): Promise<RemovePolicyResult> =>
  withProvisionLock(deps, teamId, 'business-hours', async (): Promise<RemovePolicyResult> => {
    const connected = await connect(deps, teamId, { needTeam: false });
    if (!connected.ok) return connected;
    const { provider, config } = connected.conn;
    const slug = config.businessHours.policySlug;
    if (!slug) return { ok: true, deleted: false };
    if (config.businessHours.enabled || slug === config.escalationPolicy) {
      return { ok: true, deleted: false, message: 'Horário comercial ainda ligado: a policy não foi apagada.' };
    }
    try {
      const inUse = (await provider.listRoutingKeys()).some((k) => k.policySlugs.includes(slug));
      if (inUse) {
        return { ok: true, deleted: false, message: 'Uma routing key ainda aponta para a policy do horário comercial: não foi apagada.' };
      }
      await provider.deletePolicy(slug);
      await deps.withSchema(
        (tx) => tx`update team_config set business_policy = '', routing_mode = null, routing_attempt_at = null,
          updated_at = now() where team_id = ${teamId}`,
      );
      deps.logger.info({ teamId, slug }, 'Policy do horário comercial apagada (policy única)');
      return { ok: true, deleted: true };
    } catch (err) {
      if (err instanceof ProviderError) return fromProviderError(err);
      throw err;
    }
  });

export type BusinessResult = { ok: true; policySlug: string; enabled: boolean; mode: RoutingMode | null } | Failure;

/** Liga (cria/atualiza a policy do time todo e vira a key pelo horário) ou desliga o horário comercial. */
export const setBusinessHours = (deps: BusinessDeps, teamId: string, enabled: boolean): Promise<BusinessResult> =>
  withProvisionLock(deps, teamId, 'business-hours', () => doSetBusinessHours(deps, teamId, enabled));

const teamNameOf = (deps: BusinessDeps, teamId: string) =>
  deps.withSchema(async (tx) => (await tx<{ name: string }[]>`select name from teams where id = ${teamId}`)[0]?.name ?? 'equipe');

async function resolveKey(deps: BusinessDeps, teamId: string, saved: string | null): Promise<string> {
  return saved || defaultRoutingKey(await teamNameOf(deps, teamId));
}

async function doSetBusinessHours(deps: BusinessDeps, teamId: string, enabled: boolean): Promise<BusinessResult> {
  const connected = await connect(deps, teamId, { needTeam: true });
  if (!connected.ok) return connected;
  const { provider, config, routingKey: savedKey } = connected.conn;
  if (!config.escalationPolicy) return failure(422, 'config_incomplete', 'Crie a política do plantão antes.');
  if (enabled && config.unifiedPolicy) {
    return failure(409, 'unified_policy_on', 'A policy única está ligada: desligue-a antes de usar o horário comercial por virada de key.');
  }
  const key = await resolveKey(deps, teamId, savedKey);

  try {
    if (!enabled) {
      // Devolve a routing key à policy do plantão antes de desligar: se falhar, continua ligado e dá para repetir.
      if (config.businessHours.enabled) {
        await pointRoutingKey(provider, key, config.escalationPolicy, [
          config.escalationPolicy,
          config.businessHours.policySlug,
        ]);
      }
      await deps.withSchema(
        (tx) => tx`update team_config set business_hours_enabled = false, routing_mode = null, updated_at = now()
          where team_id = ${teamId}`,
      );
      deps.logger.info({ teamId }, 'Horário comercial desligado: routing key de volta à policy do plantão');
      return { ok: true, policySlug: config.businessHours.policySlug, enabled: false, mode: null };
    }

    const links = await listMemberLinks(deps, teamId);
    if (!links.ok) return links;
    const usernames = links.members.filter((m) => m.status === 'linked' && m.username).map((m) => m.username!);
    if (usernames.length === 0) {
      return failure(422, 'no_linked_members', 'Nenhum membro da equipe está vinculado ao time do Splunk. Convide-os em Membros.');
    }
    const fallback = config.fallbackUserIds.length
      ? await deps.withSchema(
          (tx) => tx<{ email: string }[]>`select email from users where id = any(${config.fallbackUserIds}::uuid[]) and active`,
        )
      : [];
    const fallbackUsernames: string[] = [];
    for (const person of fallback) {
      const username = await provider.findUsernameByEmail(person.email);
      if (username) fallbackUsernames.push(username);
    }
    const steps = buildBusinessSteps(usernames, fallbackUsernames, config.fallbackDelayMinutes);

    const name = `Plantão365 - ${await teamNameOf(deps, teamId)} (horário comercial)`.slice(0, 100);
    let slug = config.businessHours.policySlug;
    if (!slug) {
      slug = (await provider.listPolicies()).find((p) => p.name === name && p.teamSlug === config.splunkTeamSlug)?.slug ?? '';
    }
    if (!slug) {
      slug = await provider.createPolicy({ name, teamSlug: config.splunkTeamSlug, steps });
    } else {
      const existing = await provider.getPolicy(slug);
      if (!sameSteps(existing, steps)) await provider.updatePolicySteps(slug, steps);
    }
    await deps.withSchema(
      (tx) => tx`update team_config set business_hours_enabled = true, business_policy = ${slug}, routing_mode = null,
        routing_attempt_at = null, updated_at = now() where team_id = ${teamId}`,
    );
    deps.logger.info({ teamId, slug }, 'Horário comercial ligado');
    const mode = await applyMode(deps, teamId, provider, key, config.escalationPolicy, slug);
    return { ok: true, policySlug: slug, enabled: true, mode };
  } catch (err) {
    if (err instanceof ProviderError) return fromProviderError(err);
    throw err;
  }
}

async function applyMode(
  deps: BusinessDeps,
  teamId: string,
  provider: OnCallProvider,
  key: string,
  oncallPolicy: string,
  businessPolicy: string,
): Promise<RoutingMode> {
  const mode = await deps.withSchema((tx) => currentRoutingMode(tx, teamId, deps.now()));
  await pointRoutingKey(provider, key, mode === 'business' ? businessPolicy : oncallPolicy, [oncallPolicy, businessPolicy]);
  await deps.withSchema(
    (tx) => tx`update team_config set routing_mode = ${mode}, routing_attempt_at = null where team_id = ${teamId}`,
  );
  deps.logger.info({ teamId, mode }, 'Routing key apontada pelo horário');
  return mode;
}

interface DueRow {
  team_id: string;
  escalation_policy: string;
  business_policy: string;
  routing_mode: RoutingMode | null;
  routing_attempt_at: Date | null;
}

/** Uma passada do job: vira a routing key das equipes cujo modo mudou. Nunca lança. */
export async function runBusinessRouting(deps: BusinessDeps): Promise<number> {
  let switched = 0;
  try {
    const rows = await deps.withSchema(
      (tx) => tx<DueRow[]>`
        select team_id::text as team_id, escalation_policy, business_policy, routing_mode, routing_attempt_at
        from team_config
        where enabled and not unified_policy and business_hours_enabled and business_policy <> '' and escalation_policy <> ''`,
    );
    const now = deps.now();
    for (const r of rows) {
      try {
        const mode = await deps.withSchema((tx) => currentRoutingMode(tx, r.team_id, now));
        if (mode === r.routing_mode) continue;
        if (r.routing_attempt_at && now.getTime() - r.routing_attempt_at.getTime() < RETRY_AFTER_MS) continue;
        await deps.withSchema((tx) => tx`update team_config set routing_attempt_at = now() where team_id = ${r.team_id}`);
        const connected = await connect(deps, r.team_id, { needTeam: false });
        if (!connected.ok) {
          deps.logger.warn({ teamId: r.team_id, error: connected.error }, 'Virada do horário comercial não conectou ao Splunk');
          continue;
        }
        const key = await resolveKey(deps, r.team_id, connected.conn.routingKey);
        await applyMode(deps, r.team_id, connected.conn.provider, key, r.escalation_policy, r.business_policy);
        switched++;
      } catch (err) {
        deps.logger.error(
          { teamId: r.team_id, err: err instanceof Error ? err.message : 'unknown' },
          'Virada do horário comercial falhou',
        );
      }
    }
  } catch (err) {
    deps.logger.error({ err: err instanceof Error ? err.message : 'unknown' }, 'Job do horário comercial não leu as equipes');
  }
  return switched;
}
