import { core } from './core.js';
import type { PluginLogger, PluginSql } from '@plantao365/plugin-sdk';
import { withProvisionLock } from './locks.js';
import { applyRotation } from './rotation.js';
import { getConfig, markRoutingKeyLinked, readSecrets, saveRoutingKey, type ConfigDto } from './config.js';
import { defaultRoutingKey, ensureRoutingKey } from './routing-key.js';
import type { SecretCipher } from './crypto.js';
import {
  ProviderError,
  type OnCallProvider,
  type PolicyInfo,
  type PolicyStep,
} from './provider/types.js';

/*
 * Gestão da escalation policy dedicada no Splunk. A policy do plugin tem:
 *  - passo 1 (imediato): a rotation do plugin (quando criada) ou o usuário base, sobre o qual os
 *    overrides trocam o plantonista (a rotation tem o usuário base como único membro);
 *  - passo 2 (depois de `fallbackDelayMinutes`): os usuários de fallback, se houver.
 * Criar usa POST /policies (a policy nasce num time do Splunk); aplicar numa policy existente usa
 * PUT, que SUBSTITUI todos os passos: por isso só segue se a policy não tiver passos que o plugin
 * não entende (rotação, webhook, e-mail, outra policy) ou com confirmação explícita.
 */

export interface PolicyDeps {
  withSchema<T>(fn: (tx: PluginSql) => Promise<T>): Promise<T>;
  logger: Pick<PluginLogger, 'info' | 'warn' | 'error'>;
  cipher: SecretCipher;
  createProvider(options: { baseUrl: string; apiId: string; apiKey: string }): OnCallProvider;
}

export interface ApplyPolicyInput {
  /** Nome da policy nova (padrão: "Plantão365 - <equipe>"). */
  name?: string;
  /** Time do Splunk onde criar; obrigatório quando ainda não há policy configurada. */
  teamSlug?: string;
  /** Confirma substituir passos existentes que o plugin não criou. */
  confirmReplace?: boolean;
  /** Quem pediu; necessário para salvar a routing key padrão gerada. */
  actorId?: string;
}

export type ApplyPolicyResult =
  | {
      ok: true;
      slug: string;
      created: boolean;
      steps: PolicyStep[];
      unchanged?: boolean;
      /** Routing key foi ligada à policy na criação? `false` quando não foi possível (ver `routingKeyWarning`). Nunca devolve o valor da key. */
      routingKeyLinked?: boolean;
      routingKeyWarning?: string;
    }
  | { ok: false; status: 409 | 422 | 502; error: string; message: string };

export function buildSteps(
  baseUsername: string,
  fallbackUsernames: string[],
  delayMinutes: number,
  rotationSlug = '',
): PolicyStep[] {
  const first: PolicyStep = { timeoutMinutes: 0, usernames: [baseUsername] };
  if (rotationSlug) first.rotationSlug = rotationSlug;
  const steps: PolicyStep[] = [first];
  const extras = [...new Set(fallbackUsernames)].filter((u) => u !== baseUsername);
  if (extras.length > 0) steps.push({ timeoutMinutes: delayMinutes, usernames: extras });
  return steps;
}

/**
 * A policy tem entradas que não são usuário: substituir os passos apagaria configuração de alguém.
 * A rotation do próprio plugin (`ownRotationSlug`) não conta.
 */
export const hasCustomEntries = (policy: PolicyInfo, ownRotationSlug = ''): boolean =>
  policy.steps.some((s) =>
    s.entries.some(
      (e) => e.type !== 'user' && !(e.type === 'rotation_group' && ownRotationSlug && e.rotationSlug === ownRotationSlug),
    ),
  );

/** Assinatura de um passo, independente da ordem dos usuários. */
const signature = (timeoutMinutes: number, entries: string[]) => `${timeoutMinutes}:${[...entries].sort().join(',')}`;

/** A policy do Splunk já tem exatamente estes passos? Então o PUT seria só ruído (e risco). */
export const sameSteps = (existing: PolicyInfo, steps: PolicyStep[]): boolean => {
  const have = existing.steps.map((s) =>
    signature(s.timeoutMinutes, s.entries.map((e) => (e.type === 'user' ? `u:${e.username}` : `r:${e.rotationSlug ?? e.type}`))),
  );
  const want = steps.map((s) =>
    signature(s.timeoutMinutes, s.rotationSlug ? [`r:${s.rotationSlug}`] : s.usernames.map((u) => `u:${u}`)),
  );
  return have.length === want.length && have.every((h, i) => h === want[i]);
};

type RoutingKeyOutcome = { routingKeyLinked: boolean; routingKeyWarning?: string };

/**
 * Policy sem routing key só recebe incidente escalado por outra policy (aviso do Splunk). Por isso
 * a key nasce junto com a policy: a salva na configuração ou `plantao365-<equipe>`. Falha aqui não
 * desfaz a policy: vira aviso, e o botão "Ligar routing key à política" repete a operação.
 */
async function linkRoutingKeyOnCreate(
  deps: PolicyDeps,
  provider: OnCallProvider,
  teamId: string,
  loaded: Loaded,
  policySlug: string,
  actorId: string | undefined,
): Promise<RoutingKeyOutcome> {
  const saved = loaded.secrets.routingKey;
  const key = saved ?? defaultRoutingKey(loaded.teamName);
  try {
    const result = await ensureRoutingKey(provider, key, policySlug, { appendToExisting: saved !== null });
    if (result === 'conflict') {
      deps.logger.warn({ teamId, policySlug }, 'Routing key padrão já aponta para outra policy: não alterada');
      return {
        routingKeyLinked: false,
        routingKeyWarning: 'A routing key já existe no Splunk apontando para outra política. Informe outra na tela Rotação.',
      };
    }
    await deps
      .withSchema(async (tx) => {
        if (saved === null && actorId) await saveRoutingKey(tx, deps.cipher, teamId, key, actorId);
        if (saved !== null || actorId) await markRoutingKeyLinked(tx, teamId);
      })
      .catch(() => {
        deps.logger.warn({ teamId }, 'Routing key ligada, mas não foi possível salvá-la na configuração');
      });
    deps.logger.info({ teamId, policySlug, result }, 'Routing key da policy garantida');
    return { routingKeyLinked: true };
  } catch (err) {
    deps.logger.warn({ teamId, policySlug, err }, 'Falha ao ligar a routing key à policy criada');
    return {
      routingKeyLinked: false,
      routingKeyWarning: 'Política criada, mas não foi possível ligar a routing key. Use "Ligar routing key à política" na tela Rotação.',
    };
  }
}

const fail = (status: 409 | 422 | 502, error: string, message: string): ApplyPolicyResult => ({
  ok: false,
  status,
  error,
  message,
});

const fromProvider = (err: ProviderError): ApplyPolicyResult =>
  fail(
    err.code === 'not_found' || err.code === 'invalid' ? 422 : 502,
    `splunk_${err.code}`,
    err.message,
  );

interface Loaded {
  secrets: { apiId: string; apiKey: string; routingKey: string | null };
  apiUrl: string;
  baseUsername: string;
  policySlug: string;
  delay: number;
  fallback: { name: string; email: string }[];
  teamName: string;
  splunkTeamSlug: string;
  rotationSlug: string;
}

export const applyPolicy = (deps: PolicyDeps, teamId: string, input: ApplyPolicyInput): Promise<ApplyPolicyResult> =>
  withProvisionLock(deps, teamId, 'policy', async () => {
    const result = await doApplyPolicy(deps, teamId, input);
    // Os passos acabaram de ser regravados no estado normal: a jornada de trabalho reavalia no próximo ciclo.
    if (result.ok) {
      await deps.withSchema((tx) => tx`update team_config set workhours_applied = null, coverage_released = false where team_id = ${teamId}`);
    }
    return result;
  });

export interface PolicyReapplyResult {
  applied: boolean;
  /** Preenchido quando não foi possível reaplicar; a política segue como estava no Splunk. */
  warning?: string;
}

type FallbackSettings = Pick<ConfigDto, 'escalationPolicy' | 'fallbackUserIds' | 'fallbackDelayMinutes'>;

/** Fallback ou atraso mudaram e já há política configurada? Só então o passo 2 do Splunk fica defasado. */
export const fallbackSettingsChanged = (before: FallbackSettings, after: FallbackSettings): boolean => {
  if (!after.escalationPolicy || before.escalationPolicy !== after.escalationPolicy) return false;
  if (before.fallbackDelayMinutes !== after.fallbackDelayMinutes) return true;
  const was = new Set(before.fallbackUserIds);
  return was.size !== new Set(after.fallbackUserIds).size || after.fallbackUserIds.some((id) => !was.has(id));
};

/**
 * Ao salvar a configuração, reaplica os passos na política já existente quando o fallback ou o atraso
 * mudaram; sem isso o passo 2 só chegaria ao Splunk no próximo "Aplicar política". Melhor esforço: a
 * configuração já está salva, então falha vira aviso. Política com passos que o plugin não criou
 * (409) não é substituída sem confirmação, fica para o botão da tela Rotação.
 */
export async function reapplyPolicyOnConfigSave(
  deps: PolicyDeps,
  teamId: string,
  before: FallbackSettings,
  after: FallbackSettings,
  actorId: string,
): Promise<PolicyReapplyResult | null> {
  if (!fallbackSettingsChanged(before, after)) return null;
  try {
    const result = await applyPolicy(deps, teamId, { actorId });
    if (result.ok) return { applied: true };
    deps.logger.warn({ teamId, error: result.error }, 'Política não reaplicada ao salvar a configuração');
    return {
      applied: false,
      warning:
        result.status === 409
          ? 'Configuração salva, mas a política do Splunk tem passos que o plugin não criou. Para substituí-los, use "Aplicar no Splunk" na etapa Revisar e ativar.'
          : `Configuração salva, mas a política do Splunk não foi atualizada: ${result.message}`,
    };
  } catch (err) {
    deps.logger.warn({ teamId, err }, 'Falha ao reaplicar a política ao salvar a configuração');
    return { applied: false, warning: 'Configuração salva, mas não foi possível atualizar a política no Splunk. Use "Aplicar no Splunk" na etapa Revisar e ativar.' };
  }
}

/**
 * Garante a rotation do plugin antes de montar os passos: o passo 1 aciona a rotation. Melhor esforço:
 * sem rotation (time ainda não escolhido, sem horário de plantão, falha no Splunk) a política segue com
 * o usuário base e a próxima aplicação tenta de novo. O time escolhido é gravado antes porque a
 * criação da rotation lê o time da configuração.
 */
async function ensureOwnRotation(deps: PolicyDeps, teamId: string, loaded: Loaded, teamSlug: string): Promise<string> {
  if (!teamSlug) return loaded.rotationSlug;
  try {
    if (teamSlug !== loaded.splunkTeamSlug) {
      await deps.withSchema(
        (tx) => tx`update team_config set splunk_team_name = '', splunk_team_slug = ${teamSlug},
          updated_at = now() where team_id = ${teamId}`,
      );
    }
    const result = await applyRotation(deps, teamId);
    if (result.ok) return result.slug;
    deps.logger.warn({ teamId, error: result.error }, 'Rotação do plugin não criada ao aplicar a política');
  } catch (err) {
    deps.logger.warn({ teamId, err }, 'Falha ao garantir a rotação do plugin ao aplicar a política');
  }
  return loaded.rotationSlug;
}

async function doApplyPolicy(deps: PolicyDeps, teamId: string, input: ApplyPolicyInput): Promise<ApplyPolicyResult> {
  const loaded = await deps.withSchema(async (tx): Promise<Loaded | null> => {
    const config = await getConfig(tx, teamId);
    const secrets = await readSecrets(tx, deps.cipher, teamId).catch(() => null);
    if (!secrets || !config.apiUrl) return null;
    const fallback = await core().peopleByIds(teamId, config.fallbackUserIds);
    const teamName = await core().teamName(teamId);
    return {
      secrets,
      apiUrl: config.apiUrl,
      baseUsername: config.baseUsername,
      policySlug: config.escalationPolicy,
      delay: config.fallbackDelayMinutes,
      fallback,
      teamName,
      splunkTeamSlug: config.splunkTeamSlug,
      rotationSlug: config.rotationSlug,
    };
  });

  if (!loaded) {
    return fail(422, 'config_incomplete', 'Salve o endereço e as credenciais antes de gerenciar a política.');
  }
  if (!loaded.baseUsername) {
    return fail(422, 'config_incomplete', 'Salve o usuário base antes de gerenciar a política.');
  }

  let policySlug = loaded.policySlug;
  let creating = !policySlug;
  let adopted = false;
  const teamSlug = input.teamSlug?.trim() || loaded.splunkTeamSlug;
  const name = (input.name?.trim() || `Plantão365 - ${loaded.teamName}`).slice(0, 100);
  if (creating) {
    if (!teamSlug) return fail(422, 'team_required', 'Escolha o time do Splunk onde criar a política.');
    if (name.length < 3) return fail(422, 'validation_error', 'O nome da política precisa de ao menos 3 caracteres.');
  }

  try {
    const provider = deps.createProvider({
      baseUrl: loaded.apiUrl,
      apiId: loaded.secrets.apiId,
      apiKey: loaded.secrets.apiKey,
    });

    // Todo usuário de fallback precisa existir no Splunk (pelo e-mail); senão o passo ficaria incompleto.
    const fallbackUsernames: string[] = [];
    const missing: string[] = [];
    for (const person of loaded.fallback) {
      const username = await provider.findUsernameByEmail(person.email);
      if (username) fallbackUsernames.push(username);
      else missing.push(person.name);
    }
    if (missing.length > 0) {
      return fail(422, 'fallback_user_missing', `Sem conta no Splunk (pelo e-mail): ${missing.join(', ')}.`);
    }
    loaded.rotationSlug = await ensureOwnRotation(deps, teamId, loaded, teamSlug);
    const steps = buildSteps(loaded.baseUsername, fallbackUsernames, loaded.delay, loaded.rotationSlug);

    // Já existe uma policy com esse nome no time (criada numa execução que caiu antes de salvar o slug)?
    // Adota em vez de criar outra.
    if (creating) {
      const found = (await provider.listPolicies()).find((p) => p.name === name && p.teamSlug === teamSlug);
      if (found) {
        await deps.withSchema(
          (tx) => tx`update team_config set escalation_policy = ${found.slug}, splunk_team_name = case when splunk_team_slug = ${teamSlug} then splunk_team_name else '' end,
            splunk_team_slug = ${teamSlug},
            updated_at = now() where team_id = ${teamId}`,
        );
        policySlug = found.slug;
        creating = false;
        adopted = true;
        deps.logger.info({ teamId, slug: found.slug }, 'Política do Splunk já existia: adotada');
      }
    }

    if (creating) {
      const slug = await provider.createPolicy({ name, teamSlug, steps });
      try {
        await deps.withSchema(
          (tx) => tx`update team_config set escalation_policy = ${slug}, splunk_team_name = case when splunk_team_slug = ${teamSlug} then splunk_team_name else '' end,
            splunk_team_slug = ${teamSlug},
            updated_at = now() where team_id = ${teamId}`,
        );
      } catch {
        deps.logger.error({ teamId, slug }, 'Política criada no Splunk, mas o slug não foi salvo');
        return fail(
          502,
          'slug_not_saved',
          `Política criada no Splunk (${slug}), mas não foi possível salvar o slug. Informe-o na configuração.`,
        );
      }
      deps.logger.info({ teamId, slug }, 'Política do Splunk criada');
      const rk = await linkRoutingKeyOnCreate(deps, provider, teamId, loaded, slug, input.actorId);
      return { ok: true, slug, created: true, steps, ...rk };
    }

    const existing = await provider.getPolicy(policySlug);
    if (hasCustomEntries(existing, loaded.rotationSlug) && !input.confirmReplace) {
      return fail(
        409,
        'policy_has_custom_steps',
        'A política tem passos que não foram criados pelo plugin (rotação, webhook, e-mail ou outra política). Confirme para substituí-los.',
      );
    }
    const rk = adopted ? await linkRoutingKeyOnCreate(deps, provider, teamId, loaded, policySlug, input.actorId) : {};
    if (sameSteps(existing, steps)) return { ok: true, slug: policySlug, created: false, steps, unchanged: true, ...rk };
    await provider.updatePolicySteps(policySlug, steps);
    deps.logger.info({ teamId, slug: policySlug }, 'Passos da política do Splunk atualizados');
    return { ok: true, slug: policySlug, created: false, steps, ...rk };
  } catch (err) {
    if (err instanceof ProviderError) return fromProvider(err);
    throw err;
  }
}
