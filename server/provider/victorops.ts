import {
  ProviderError,
  type OnCallProvider,
  type OverrideWindow,
  type PolicyInfo,
  type PolicyStep,
  type RotationShiftInput,
} from './types.js';

/*
 * Splunk On-Call (VictorOps) REST API, conforme a spec pública
 * https://portal.victorops.com/api-docs/victorops-api-v1.yaml:
 *  - headers X-VO-Api-Id e X-VO-Api-Key; só https;
 *  - limite de 2 chamadas por segundo por endpoint (aqui: uma a cada 550 ms, serializadas);
 *  - GET  /api-public/v1/policies/{policy}                         (existe a policy?)
 *  - GET  /api-public/v2/user?email=                               (usuário pelo e-mail)
 *  - POST /api-public/v1/overrides {username,timezone,start,end}  (cobre o usuário base)
 *  - PUT  /api-public/v1/overrides/{id}/assignments/{policy} {username}
 *  - DELETE /api-public/v1/overrides/{id}
 *  - GET  /api-public/v1/team                                      (times)
 *  - POST /api-public/v1/policies {name,teamSlug,steps}            (cria policy; devolve slug)
 *  - PUT  /api-public/v1/policies/{policy} {steps}                 (substitui todos os passos)
 *  - GET  /api-public/v2/user?email=&requireVerified=false         (usuário, inclusive convite pendente)
 *  - POST /api-public/v1/user {firstName,lastName,username,email}  (convida)
 *  - GET|POST /api-public/v1/team/{team}/members                   (membros; adiciona {username})
 *  - GET|POST /api-public/v1/teams/{team}/rotations                (rotations; cria com turnos)
 *  - POST /api-public/v1/org/routing-keys {routingKey,targets}     (routing key -> policy)
 */

const MIN_INTERVAL_MS = 550;
const RETRY_DELAYS_MS = [1000, 3000];
const TIMEOUT_MS = 15000;

export interface VictorOpsOptions {
  baseUrl: string;
  apiId: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const toApiSteps = (steps: PolicyStep[]) =>
  steps.map((s) => ({
    timeout: s.timeoutMinutes,
    entries: s.rotationSlug
      ? [{ executionType: 'rotation_group', rotationGroup: { slug: s.rotationSlug } }]
      : s.usernames.map((username) => ({ executionType: 'user', user: { username } })),
  }));

const WEEK_DAYS = ['su', 'm', 't', 'w', 'th', 'f', 'sa'] as const;

const toApiMask = (shift: RotationShiftInput) => ({
  day: Object.fromEntries(WEEK_DAYS.map((d) => [d, shift.days.includes(d)])),
  time: [{ start: shift.startTime, end: shift.endTime }],
});

interface ApiUser {
  username?: string;
  email?: string;
  verified?: boolean;
  firstName?: string;
  lastName?: string;
}

export function createVictorOpsProvider(options: VictorOpsOptions): OnCallProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const base = options.baseUrl.replace(/\/+$/, '');
  let chain: Promise<unknown> = Promise.resolve();
  let lastCall = 0;

  /** Uma chamada por vez, respeitando o intervalo mínimo entre elas. */
  const throttled = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(async () => {
      const wait = lastCall + MIN_INTERVAL_MS - now();
      if (wait > 0) await sleep(wait);
      try {
        return await fn();
      } finally {
        lastCall = now();
      }
    });
    chain = run.catch(() => undefined);
    return run;
  };

  const once = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      return await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          'X-VO-Api-Id': options.apiId,
          'X-VO-Api-Key': options.apiKey,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  /** Faz a chamada com retry em 429/5xx/rede; a mensagem de erro nunca leva credencial. */
  const request = async (method: string, path: string, body?: unknown): Promise<Response> => {
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      try {
        res = await throttled(() => once(method, path, body));
      } catch {
        res = null;
      }
      const retryable = res === null || res.status === 429 || res.status >= 500;
      if (!retryable) return res!;
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        if (res?.status === 429) throw new ProviderError('rate_limited', 'Splunk: limite de chamadas excedido.', 429);
        throw new ProviderError(
          'unavailable',
          res ? `Splunk indisponível (HTTP ${res.status}).` : 'Splunk inacessível (rede ou tempo esgotado).',
          res?.status,
        );
      }
      await sleep(delay);
    }
  };

  const fail = async (res: Response, what: string): Promise<never> => {
    const status = res.status;
    if (status === 401) throw new ProviderError('auth', 'Splunk recusou o API ID ou a API key.', status);
    if (status === 403) {
      throw new ProviderError('forbidden', 'A API key do Splunk não tem permissão (precisa de escrita).', status);
    }
    if (status === 404) throw new ProviderError('not_found', `Splunk: ${what} não encontrado.`, status);
    throw new ProviderError('invalid', `Splunk recusou o pedido (${what}, HTTP ${status}).`, status);
  };

  const json = async <T>(res: Response): Promise<T> => {
    try {
      return (await res.json()) as T;
    } catch {
      throw new ProviderError('unavailable', 'Resposta inválida do Splunk.', res.status);
    }
  };

  return {
    async healthCheck(policySlug) {
      const res = await request('GET', `/api-public/v1/policies/${encodeURIComponent(policySlug)}`);
      if (!res.ok) await fail(res, 'a política de escalonamento');
    },

    async findUsernameByEmail(email) {
      const res = await request('GET', `/api-public/v2/user?email=${encodeURIComponent(email)}`);
      if (res.status === 404) return null;
      if (!res.ok) await fail(res, 'o usuário');
      const { users } = await json<{ users?: { username?: string; email?: string }[] }>(res);
      const match = (users ?? []).find((u) => u.email?.toLowerCase() === email.toLowerCase());
      return match?.username ?? null;
    },

    async createOverride(window: OverrideWindow) {
      const res = await request('POST', '/api-public/v1/overrides', {
        username: window.username,
        timezone: 'UTC',
        start: window.start,
        end: window.end,
      });
      if (!res.ok) await fail(res, 'o override');
      // A spec nomeia a chave de resposta como `schedule`; aceita `override` por segurança.
      const data = await json<{
        schedule?: { publicId?: string };
        override?: { publicId?: string };
      }>(res);
      const id = data.schedule?.publicId ?? data.override?.publicId;
      if (!id) throw new ProviderError('unavailable', 'Splunk não devolveu o id do override.', res.status);
      return id;
    },

    async assignOverride(publicId, policySlug, username) {
      const res = await request(
        'PUT',
        `/api-public/v1/overrides/${encodeURIComponent(publicId)}/assignments/${encodeURIComponent(policySlug)}`,
        { username },
      );
      if (!res.ok) await fail(res, 'a atribuição');
    },

    async deleteOverride(publicId) {
      const res = await request('DELETE', `/api-public/v1/overrides/${encodeURIComponent(publicId)}`);
      if (res.status === 404) return;
      if (!res.ok) await fail(res, 'o override');
    },

    async findUserByEmail(email) {
      const res = await request(
        'GET',
        `/api-public/v2/user?email=${encodeURIComponent(email)}&requireVerified=false`,
      );
      if (res.status === 404) return null;
      if (!res.ok) await fail(res, 'o usuário');
      const data = await json<{ users?: (ApiUser | ApiUser[])[] }>(res);
      const match = (data.users ?? []).flat().find((u) => u.email?.toLowerCase() === email.toLowerCase());
      return match?.username ? { username: match.username, verified: match.verified !== false } : null;
    },

    async inviteUser(input) {
      const res = await request('POST', '/api-public/v1/user', {
        firstName: input.firstName,
        lastName: input.lastName,
        username: input.username,
        email: input.email,
      });
      if (res.status === 409) {
        throw new ProviderError('invalid', 'Splunk: já existe um usuário com esse username.', 409);
      }
      if (res.status === 422) {
        throw new ProviderError('invalid', 'Splunk: limite de usuários da organização atingido.', 422);
      }
      if (!res.ok) await fail(res, 'o convite');
    },

    async listTeamMembers(teamSlug) {
      const res = await request('GET', `/api-public/v1/team/${encodeURIComponent(teamSlug)}/members`);
      if (!res.ok) await fail(res, 'o time');
      const data = await json<{ members?: ApiUser[] }>(res);
      return (data.members ?? [])
        .filter((m): m is ApiUser & { username: string } => Boolean(m.username))
        .map((m) => ({
          username: m.username,
          verified: m.verified !== false,
          name: [m.firstName, m.lastName].filter(Boolean).join(' '),
        }));
    },

    async addTeamMember(teamSlug, username) {
      const res = await request('POST', `/api-public/v1/team/${encodeURIComponent(teamSlug)}/members`, {
        username,
      });
      if (!res.ok) await fail(res, 'o time');
    },

    async listRotations(teamSlug) {
      const res = await request('GET', `/api-public/v1/teams/${encodeURIComponent(teamSlug)}/rotations`);
      if (!res.ok) await fail(res, 'as rotações');
      const data = await json<{ rotationGroups?: { slug?: string; label?: string }[] }>(res);
      return (data.rotationGroups ?? [])
        .filter((g): g is { slug: string; label?: string } => Boolean(g.slug))
        .map((g) => ({ slug: g.slug, label: g.label ?? '' }));
    },

    async createRotation(input) {
      const res = await request('POST', `/api-public/v1/teams/${encodeURIComponent(input.teamSlug)}/rotations`, {
        label: input.label,
        shifts: input.shifts.map((s) => ({
          label: s.label,
          timezone: s.timezone,
          start: s.start,
          duration: s.duration,
          shifttype: 'std',
          mask: toApiMask(s),
          usernames: s.usernames,
        })),
      });
      if (!res.ok) await fail(res, 'a rotação');
      // A resposta traz só o id numérico do grupo; o slug (rtg-...) vem da listagem do time.
      const groups = await this.listRotations(input.teamSlug);
      const slug = groups.find((g) => g.label === input.label)?.slug;
      if (!slug) throw new ProviderError('unavailable', 'Splunk não devolveu o slug da rotação.', res.status);
      return slug;
    },

    async createRoutingKey(routingKey, policySlug) {
      const res = await request('POST', '/api-public/v1/org/routing-keys', { routingKey, targets: [policySlug] });
      if (!res.ok) await fail(res, 'a routing key');
    },

    async listTeams() {
      const res = await request('GET', '/api-public/v1/team');
      if (!res.ok) await fail(res, 'os times');
      const teams = await json<{ slug?: string; name?: string }[]>(res);
      return (Array.isArray(teams) ? teams : [])
        .filter((t): t is { slug: string; name: string } => Boolean(t.slug && t.name))
        .map((t) => ({ slug: t.slug, name: t.name }));
    },

    async getPolicy(policySlug): Promise<PolicyInfo> {
      const res = await request('GET', `/api-public/v1/policies/${encodeURIComponent(policySlug)}`);
      if (!res.ok) await fail(res, 'a política de escalonamento');
      const data = await json<{
        slug?: string;
        steps?: {
          timeout?: number;
          entries?: {
            executionType?: string;
            user?: { username?: string };
            rotationGroup?: { slug?: string };
          }[];
        }[];
      }>(res);
      return {
        slug: data.slug ?? policySlug,
        steps: (data.steps ?? []).map((s) => ({
          timeoutMinutes: s.timeout ?? 0,
          entries: (s.entries ?? []).map((e) => ({
            type: e.executionType ?? 'unknown',
            username: e.user?.username ?? null,
            rotationSlug: e.rotationGroup?.slug ?? null,
          })),
        })),
      };
    },

    async createPolicy(input) {
      const res = await request('POST', '/api-public/v1/policies', {
        name: input.name,
        teamSlug: input.teamSlug,
        ignoreCustomPagingPolicies: false,
        steps: toApiSteps(input.steps),
      });
      if (!res.ok) await fail(res, 'a política');
      const { slug } = await json<{ slug?: string }>(res);
      if (!slug) throw new ProviderError('unavailable', 'Splunk não devolveu o slug da política.', res.status);
      return slug;
    },

    async updatePolicySteps(policySlug, steps) {
      const res = await request('PUT', `/api-public/v1/policies/${encodeURIComponent(policySlug)}`, {
        ignoreCustomPagingPolicies: false,
        steps: toApiSteps(steps),
      });
      if (!res.ok) await fail(res, 'a política de escalonamento');
    },
  };
}
