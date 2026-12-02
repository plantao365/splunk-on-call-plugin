import { randomBytes } from 'node:crypto';
import type { PluginContext } from '@plantao365/plugin-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import plugin from './index.js';

const KEK = `1:${randomBytes(32).toString('base64')}`;
const ROW = {
  team_id: 't1',
  enabled: true,
  cadence: 'daily',
  run_hour: 6,
  api_url: 'https://api.victorops.com',
  api_id_enc: 'v1.1.SEGREDO-ID.x',
  api_key_enc: 'v1.1.SEGREDO-KEY.x',
  routing_key_enc: 'v1.1.SEGREDO-ROUTE.x',
  api_id_hint: '••••1111',
  api_key_hint: '••••2222',
  routing_key_hint: '••••3333',
  escalation_policy: 'noc',
  fallback_user_ids: [],
  fallback_delay_minutes: 5,
  updated_at: new Date('2026-12-02T10:00:00Z'),
};

type Handler = (c: unknown) => Promise<unknown>;

/** Contexto falso: o SQL sempre devolve `ROW`. */
async function activate() {
  const routes = new Map<string, Handler>();
  const guards = new Map<string, unknown>();
  const requirePermission = vi.fn((...keys: string[]) => ({ guard: keys }));
  const route = (method: string) => (path: string, guard: unknown, handler: Handler) => {
    routes.set(`${method} ${path}`, handler);
    guards.set(`${method} ${path}`, guard);
  };
  const audit = vi.fn();
  const warn = vi.fn();
  const tx = () => Promise.resolve([ROW]);
  await plugin.setup({
    router: { get: route('GET'), put: route('PUT') },
    auth: { requirePermission },
    withSchema: (fn: (t: unknown) => unknown) => Promise.resolve(fn(tx)),
    audit,
    logger: { warn },
  } as unknown as PluginContext);
  return { routes, guards, audit, warn };
}

const call = (handler: Handler, body: unknown = {}, vars: Record<string, unknown> = {}) => {
  const all: Record<string, unknown> = { teamId: 't1', user: { id: 'u1' }, ...vars };
  return handler({
    get: (key: string) => all[key],
    json: (data: unknown, status = 200) => ({ data, status }),
    req: { json: () => Promise.resolve(body) },
  }) as Promise<{ data: Record<string, unknown>; status: number }>;
};

afterEach(() => vi.unstubAllEnvs());

describe('permissões das rotas', () => {
  it('configuração só com config:manage; status com history:view', async () => {
    vi.stubEnv('SPLUNK_PLUGIN_KEK', KEK);
    const { guards } = await activate();
    expect(guards.get('GET /config')).toEqual({ guard: ['splunk-on-call.config:manage'] });
    expect(guards.get('PUT /config')).toEqual({ guard: ['splunk-on-call.config:manage'] });
    expect(guards.get('GET /members')).toEqual({ guard: ['splunk-on-call.config:manage'] });
    expect(guards.get('GET /status')).toEqual({ guard: ['splunk-on-call.history:view'] });
  });
});

describe('GET /config', () => {
  it('nunca devolve credencial nem blob cifrado, só dica e se está definida', async () => {
    vi.stubEnv('SPLUNK_PLUGIN_KEK', KEK);
    const { routes } = await activate();
    const { data } = await call(routes.get('GET /config')!);
    const json = JSON.stringify(data);
    expect(json).not.toContain('SEGREDO');
    expect(data).toMatchObject({
      available: true,
      config: { secrets: { apiKey: { set: true, hint: '••••2222' } } },
    });
  });

  it('exige equipe ativa', async () => {
    vi.stubEnv('SPLUNK_PLUGIN_KEK', KEK);
    const { routes } = await activate();
    const { status } = await call(routes.get('GET /config')!, {}, { teamId: undefined });
    expect(status).toBe(400);
  });
});

describe('PUT /config', () => {
  const body = {
    enabled: false,
    cadence: 'daily',
    runHour: 6,
    apiUrl: 'https://api.victorops.com',
    escalationPolicy: '',
    fallbackUserIds: [],
    fallbackDelayMinutes: 5,
    apiKey: 'key-abcdefgh',
  };

  it('sem SPLUNK_PLUGIN_KEK responde 503 e avisa no log, sem gravar', async () => {
    vi.stubEnv('SPLUNK_PLUGIN_KEK', '');
    const { routes, warn, audit } = await activate();
    const { status, data } = await call(routes.get('PUT /config')!, body);
    expect(status).toBe(503);
    expect(data.error).toBe('encryption_unavailable');
    expect(warn).toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('corpo inválido responde 422', async () => {
    vi.stubEnv('SPLUNK_PLUGIN_KEK', KEK);
    const { routes } = await activate();
    const { status } = await call(routes.get('PUT /config')!, { ...body, apiUrl: 'http://x.com' });
    expect(status).toBe(422);
  });

  it('salva, audita sem credenciais e não devolve o valor enviado', async () => {
    vi.stubEnv('SPLUNK_PLUGIN_KEK', KEK);
    const { routes, audit } = await activate();
    const { status, data } = await call(routes.get('PUT /config')!, body);
    expect(status).toBe(200);
    expect(JSON.stringify(data)).not.toContain('key-abcdefgh');

    expect(audit).toHaveBeenCalledOnce();
    const entry = audit.mock.calls[0]![1];
    expect(entry.action).toBe('config.update');
    expect(entry.after.secretsChanged).toEqual(['apiKey']);
    const logged = JSON.stringify(entry);
    expect(logged).not.toContain('key-abcdefgh');
    expect(logged).not.toContain('SEGREDO');
    expect('secrets' in entry.before).toBe(false);
  });
});
