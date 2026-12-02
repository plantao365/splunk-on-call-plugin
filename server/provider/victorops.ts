import { ProviderError, type OnCallProvider, type OverrideWindow } from './types.js';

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
  };
}
