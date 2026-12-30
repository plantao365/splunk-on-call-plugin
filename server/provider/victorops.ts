import { breakerFor, type Breaker } from './breaker.js';
import { assertPublicHost, type LookupAll } from './private-ip.js';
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
 *  - GET  /api-public/v1/overrides | /policies | /org/routing-keys (reconciliação antes de criar)
 *  - DELETE /api-public/v1/policies/{policy}                       (apaga a policy do horário comercial)
 */

const MIN_INTERVAL_MS = 550;
const RETRY_DELAYS_MS = [1000, 3000];
/** Maior `Retry-After` que vale esperar dentro da chamada; acima disso desiste em vez de martelar. */
const MAX_RETRY_WAIT_MS = 15000;
const TIMEOUT_MS = 15000;
/** Teto do corpo lido do Splunk: além disso aborta, para resposta gigante não estourar a memória. */
const MAX_RESPONSE_BYTES = 1_000_000;

/**
 * Lê o corpo como texto com limite de bytes. Rejeita cedo pelo `content-length` e, se ele mentir ou
 * faltar, corta ao ultrapassar o teto enquanto consome o stream. Fallback para `res.text()` quando
 * o corpo não é um stream (ambientes de teste).
 */
async function readCappedText(res: Response): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new ProviderError('unavailable', 'Resposta do Splunk excede o tamanho máximo.', res.status);
  }
  const reader = res.body?.getReader?.();
  if (!reader) {
    const text = await res.text();
    if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) {
      throw new ProviderError('unavailable', 'Resposta do Splunk excede o tamanho máximo.', res.status);
    }
    return text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new ProviderError('unavailable', 'Resposta do Splunk excede o tamanho máximo.', res.status);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export interface VictorOpsOptions {
  baseUrl: string;
  apiId: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Sorteio em [0, 1) para o jitter do backoff (injetável nos testes). */
  random?: () => number;
  breaker?: Breaker;
  /** Resolução de DNS da defesa de SSRF (injetável nos testes). */
  lookup?: LookupAll;
}

/** `Retry-After` em segundos (a forma em data HTTP é ignorada). */
const retryAfterMs = (res: Response | null): number | undefined => {
  const n = Number(res?.headers.get('retry-after'));
  return Number.isFinite(n) && n > 0 ? n * 1000 : undefined;
};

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
  const stats = { calls: 0, retries: 0, rateLimited: 0, serverErrors: 0, networkErrors: 0, totalMs: 0 };
  const random = options.random ?? Math.random;
  const breaker = options.breaker ?? breakerFor(options.baseUrl, options.apiId, options.apiKey);
  const base = options.baseUrl.replace(/\/+$/, '');
  let chain: Promise<unknown> = Promise.resolve();
  let lastCall = 0;

  // Defesa de SSRF: resolve o host e recusa destino interno. Checado no início de cada `request`
  // (não dentro de `once`, cujo try/catch mascararia o erro como falha de rede); memoiza o sucesso.
  let hostOk = false;
  const ensureHostPublic = async () => {
    if (hostOk) return;
    await assertPublicHost(new URL(base).hostname, options.lookup);
    hostOk = true;
  };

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

  /**
   * Faz a chamada com retry em 429/5xx/rede; a mensagem de erro nunca leva credencial.
   * POST cria recurso: depois de 5xx/rede/timeout o Splunk pode já ter criado, então repetir duplicaria.
   * Nesse caso só o 429 (recusado antes de processar) repete; o resto falha e a próxima execução
   * reconcilia com o que existe no Splunk.
   */
  const request = async (method: string, path: string, body?: unknown): Promise<Response> => {
    await ensureHostPublic();
    const paused = breaker.pausedFor(now());
    if (paused > 0) {
      throw new ProviderError(
        'circuit_open',
        `Splunk pausado após falhas repetidas; nova tentativa em ${Math.ceil(paused / 60_000)} min.`,
      );
    }
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      const t0 = now();
      stats.calls++;
      if (attempt > 0) stats.retries++;
      try {
        res = await throttled(() => once(method, path, body));
      } catch {
        res = null;
      }
      stats.totalMs += now() - t0;
      if (res === null) stats.networkErrors++;
      else if (res.status === 429) stats.rateLimited++;
      else if (res.status >= 500) stats.serverErrors++;
      const ambiguous = res === null || res.status >= 500;
      const retryable = res === null || res.status === 429 || res.status >= 500;
      if (!retryable) {
        if (res!.status === 401) breaker.failure(now(), 'auth');
        else breaker.success();
        return res!;
      }
      const retryAfter = retryAfterMs(res);
      const delay = RETRY_DELAYS_MS[attempt];
      const giveUp =
        (method === 'POST' && ambiguous) || delay === undefined || (retryAfter !== undefined && retryAfter > MAX_RETRY_WAIT_MS);
      if (giveUp) {
        breaker.failure(now(), 'systemic');
        // Endpoint sem query string (ela pode levar e-mail): path identifica a rota sem vazar e-mail.
        // O corpo do Splunk (detail) vai só para o campo `detail` (log), nunca para a mensagem persistida.
        const where = `${method} ${path.split('?')[0]}`;
        const detail = res ? await errorDetail(res) : '';
        if (method === 'POST' && ambiguous) {
          throw new ProviderError(
            'unavailable',
            res
              ? `Splunk indisponível (HTTP ${res.status} em ${where}); o recurso pode ter sido criado.`
              : `Splunk inacessível (rede ou tempo esgotado em ${where}); o recurso pode ter sido criado.`,
            res?.status,
            detail || undefined,
          );
        }
        if (res?.status === 429) throw new ProviderError('rate_limited', 'Splunk: limite de chamadas excedido.', 429);
        throw new ProviderError(
          'unavailable',
          res
            ? `Splunk indisponível (HTTP ${res.status} em ${where}).`
            : `Splunk inacessível (rede ou tempo esgotado em ${where}).`,
          res?.status,
          detail || undefined,
        );
      }
      // Jitter de ±25% evita equipes retentando juntas; nunca espera menos que o Retry-After.
      await sleep(Math.max(retryAfter ?? 0, Math.round(delay * (0.75 + random() * 0.5))));
    }
  };

  /** Motivo devolvido pelo Splunk (campo message/error/detail ou texto), curto e em uma linha. */
  const errorDetail = async (res: Response): Promise<string> => {
    try {
      const text = (await readCappedText(res)).trim();
      if (!text) return '';
      let msg = text;
      try {
        const data = JSON.parse(text) as Record<string, unknown>;
        const field = [data.message, data.error, data.detail, data.description].find(
          (v): v is string => typeof v === 'string' && v.trim() !== '',
        );
        if (field) msg = field;
      } catch {
        // corpo não é JSON: usa o texto
      }
      const flat = msg.replace(/\s+/g, ' ').trim();
      return flat.length > 200 ? `${flat.slice(0, 200)}...` : flat;
    } catch {
      return '';
    }
  };

  const fail = async (res: Response, what: string): Promise<never> => {
    const status = res.status;
    if (status === 401) throw new ProviderError('auth', 'Splunk recusou o API ID ou a API key.', status);
    if (status === 403) {
      throw new ProviderError('forbidden', 'A API key do Splunk não tem permissão (precisa de escrita).', status);
    }
    if (status === 404) throw new ProviderError('not_found', `Splunk: ${what} não encontrado.`, status);
    const detail = await errorDetail(res);
    throw new ProviderError(
      'invalid',
      `Splunk recusou o pedido (${what}, HTTP ${status}).`,
      status,
      detail || undefined,
    );
  };

  const json = async <T>(res: Response): Promise<T> => {
    try {
      return JSON.parse(await readCappedText(res)) as T;
    } catch (err) {
      // Corpo acima do teto é indisponibilidade, não resposta inválida: repassa o motivo.
      if (err instanceof ProviderError) throw err;
      throw new ProviderError('unavailable', 'Resposta inválida do Splunk.', res.status);
    }
  };

  return {
    stats: () => ({ ...stats }),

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

    async listOverrides() {
      const res = await request('GET', '/api-public/v1/overrides');
      if (!res.ok) await fail(res, 'os overrides');
      const data = await json<{
        overrides?: {
          publicId?: string;
          user?: { username?: string };
          start?: string;
          end?: string;
          assignments?: { policy?: string; user?: string; assigned?: boolean }[];
        }[];
      }>(res);
      return (data.overrides ?? [])
        .filter((o) => o.publicId && o.user?.username && o.start && o.end)
        .map((o) => ({
          publicId: o.publicId!,
          username: o.user!.username!,
          start: o.start!,
          end: o.end!,
          assignments: (o.assignments ?? [])
            .filter((a) => a.assigned !== false && a.policy && a.user)
            .map((a) => ({ policySlug: a.policy!, username: a.user! })),
        }));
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
      // Já ser membro (corrida entre duas execuções) é o resultado desejado.
      if (res.status === 409) return;
      if (!res.ok) await fail(res, 'o time');
    },

    async listRotations(teamSlug) {
      const res = await request('GET', `/api-public/v1/teams/${encodeURIComponent(teamSlug)}/rotations`);
      if (!res.ok) await fail(res, 'as rotações');
      const data = await json<{ rotationGroups?: { groupId?: number; id?: number; slug?: string; label?: string; shifts?: unknown }[] }>(res);
      return (data.rotationGroups ?? [])
        .filter((g): g is { groupId?: number; id?: number; slug: string; label?: string; shifts?: unknown } => Boolean(g.slug))
        .map((g) => ({
          slug: g.slug,
          label: g.label ?? '',
          // O Splunk devolve o id numérico do grupo em `groupId` (o DELETE só aceita ele, não o slug).
          ...(typeof (g.groupId ?? g.id) === 'number' ? { id: (g.groupId ?? g.id) as number } : {}),
          ...(Array.isArray(g.shifts) ? { shiftCount: g.shifts.length } : {}),
        }));
    },

    async deleteRotation(teamSlug, rotation) {
      const ref = rotation.id ?? rotation.slug;
      const res = await request('DELETE', `/api-public/v1/teams/${encodeURIComponent(teamSlug)}/rotations/${encodeURIComponent(String(ref))}`);
      if (res.status === 404) return;
      if (!res.ok) await fail(res, 'a rotação');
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
      // O Splunk responde 200 e descarta em silêncio o turno que ele não aceita (ex.: janela que cruza
      // a meia-noite). Rotation sem turnos não escala ninguém: desfaz e falha para a próxima tentativa.
      const created = await json<{ groupId?: number; id?: number; shifts?: unknown[] }>(res);
      const createdId = created.groupId ?? created.id;
      if (Array.isArray(created.shifts) && created.shifts.length < input.shifts.length) {
        if (createdId !== undefined) {
          await request('DELETE', `/api-public/v1/teams/${encodeURIComponent(input.teamSlug)}/rotations/${createdId}`).catch(() => undefined);
        }
        throw new ProviderError(
          'invalid',
          `Splunk descartou turnos da rotação (${created.shifts.length} de ${input.shifts.length} criados).`,
          res.status,
        );
      }
      // A resposta traz o id numérico do grupo; o slug (rtg-...) vem da listagem do time.
      const groups = await this.listRotations(input.teamSlug);
      const group = groups.find((g) => g.label === input.label);
      if (!group) throw new ProviderError('unavailable', 'Splunk não devolveu o slug da rotação.', res.status);
      // A resposta do POST nem sempre traz os turnos: confere pela listagem e desfaz se faltarem.
      if (group.shiftCount !== undefined && group.shiftCount < input.shifts.length) {
        const id = group.id ?? createdId;
        if (id !== undefined) {
          await request('DELETE', `/api-public/v1/teams/${encodeURIComponent(input.teamSlug)}/rotations/${id}`).catch(() => undefined);
        }
        throw new ProviderError(
          'invalid',
          `Splunk descartou turnos da rotação (${group.shiftCount} de ${input.shifts.length} criados).`,
          res.status,
        );
      }
      return group.slug;
    },

    async listRoutingKeys() {
      const res = await request('GET', '/api-public/v1/org/routing-keys');
      if (!res.ok) await fail(res, 'as routing keys');
      const data = await json<{ routingKeys?: { routingKey?: string; isMultiResponder?: boolean; targets?: { policySlug?: string }[] }[] }>(res);
      return (data.routingKeys ?? [])
        .filter((k): k is { routingKey: string; isMultiResponder?: boolean; targets?: { policySlug?: string }[] } => Boolean(k.routingKey))
        .map((k) => ({
          routingKey: k.routingKey,
          policySlugs: (k.targets ?? []).map((t) => t.policySlug).filter((s): s is string => Boolean(s)),
          ...(typeof k.isMultiResponder === 'boolean' ? { isMultiResponder: k.isMultiResponder } : {}),
        }));
    },

    async createRoutingKey(routingKey, policySlug) {
      const res = await request('POST', '/api-public/v1/org/routing-keys', { routingKey, targets: [policySlug] });
      if (!res.ok) await fail(res, 'a routing key');
    },

    async updateRoutingKey(routingKey, policySlugs, isMultiResponder) {
      const res = await request('PUT', `/api-public/v1/org/routing-keys/${encodeURIComponent(routingKey)}`, {
        routingKey,
        targets: policySlugs,
        ...(isMultiResponder === undefined ? {} : { isMultiResponder }),
      });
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

    async listPolicies() {
      const res = await request('GET', '/api-public/v1/policies');
      if (!res.ok) await fail(res, 'as políticas');
      const data = await json<{
        policies?: { policy?: { name?: string; slug?: string }; team?: { slug?: string } }[];
      }>(res);
      return (data.policies ?? [])
        .filter((p) => p.policy?.slug && p.policy.name)
        .map((p) => ({ slug: p.policy!.slug!, name: p.policy!.name!, teamSlug: p.team?.slug ?? '' }));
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

    async deletePolicy(policySlug) {
      const res = await request('DELETE', `/api-public/v1/policies/${encodeURIComponent(policySlug)}`);
      if (res.status === 404) return;
      if (!res.ok) await fail(res, 'a política de escalonamento');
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
