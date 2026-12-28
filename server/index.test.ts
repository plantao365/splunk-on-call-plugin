import { readFileSync } from 'node:fs';
import type { PluginContext } from '@plantao365/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import plugin from './index.js';
import { fakeCoreCrypto } from './test-cipher.js';

const ROW = {
  team_id: 't1',
  enabled: true,
  handoff_offset_minutes: 0,
  api_url: 'https://api.victorops.com',
  api_id_enc: 'v1.1.SEGREDO-ID.x',
  api_key_enc: 'v1.1.SEGREDO-KEY.x',
  routing_key_enc: 'v1.1.SEGREDO-ROUTE.x',
  api_id_hint: '••••1111',
  api_key_hint: '••••2222',
  routing_key_hint: '••••3333',
  escalation_policy: 'pol-abc',
  base_username: 'plantao365-base',
  fallback_user_ids: [],
  fallback_delay_minutes: 5,
  updated_at: new Date('2026-12-02T10:00:00Z'),
};

type Handler = (c: unknown) => Promise<unknown>;

/** Contexto falso: o SQL sempre devolve `ROW`. */
const CORE_ALL = ['schedule:read', 'members:read', 'members:email', 'teams:read', 'crypto:encrypt', 'crypto:decrypt'];

async function activate(granted: string[] = CORE_ALL, withKey = true) {
  const routes = new Map<string, Handler>();
  const guards = new Map<string, unknown>();
  const requirePermission = vi.fn((...keys: string[]) => ({ guard: keys }));
  const route = (method: string) => (path: string, guard: unknown, handler: Handler) => {
    routes.set(`${method} ${path}`, handler);
    guards.set(`${method} ${path}`, guard);
  };
  const audit = vi.fn();
  const register = vi.fn();
  const subscribe = vi.fn();
  const warn = vi.fn();
  const tx = () => Promise.resolve([ROW]);
  await plugin.setup({
    router: { get: route('GET'), put: route('PUT'), post: route('POST') },
    jobs: { register },
    events: { subscribe },
    auth: { requirePermission },
    withSchema: (fn: (t: unknown) => unknown) => Promise.resolve(fn(tx)),
    audit,
    logger: { warn },
    crypto: fakeCoreCrypto(withKey),
    core: {
      granted,
      schedule: { listShifts: () => Promise.resolve([]) },
      members: { list: () => Promise.resolve([]), listOnRotation: () => Promise.resolve([]) },
      teams: { get: () => Promise.resolve({ id: 't1', name: 'Infra' }) },
    },
  } as unknown as PluginContext);
  return { routes, guards, audit, warn, register, subscribe };
}

const call = (handler: Handler, body: unknown = {}, vars: Record<string, unknown> = {}) => {
  const all: Record<string, unknown> = { teamId: 't1', user: { id: 'u1' }, ...vars };
  return handler({
    get: (key: string) => all[key],
    json: (data: unknown, status = 200) => ({ data, status }),
    req: { json: () => Promise.resolve(body) },
  }) as Promise<{ data: Record<string, unknown>; status: number }>;
};

describe('permissões das rotas', () => {
  it('configuração só com config:manage; status com history:view', async () => {
    const { guards } = await activate();
    expect(guards.get('GET /config')).toEqual({ guard: ['splunk-on-call.config:manage'] });
    expect(guards.get('PUT /config')).toEqual({ guard: ['splunk-on-call.config:manage'] });
    expect(guards.get('GET /members')).toEqual({ guard: ['splunk-on-call.config:manage'] });
    expect(guards.get('GET /status')).toEqual({ guard: ['splunk-on-call.history:view'] });
    expect(guards.get('GET /runs')).toEqual({ guard: ['splunk-on-call.history:view'] });
    expect(guards.get('GET /runs/:id')).toEqual({ guard: ['splunk-on-call.history:view'] });
    expect(guards.get('GET /policy/teams')).toEqual({ guard: ['splunk-on-call.config:manage'] });
    expect(guards.get('POST /policy')).toEqual({ guard: ['splunk-on-call.config:manage'] });
    expect(guards.get('POST /sync')).toEqual({ guard: ['splunk-on-call.sync:run'] });
    expect(guards.get('POST /test')).toEqual({ guard: ['splunk-on-call.sync:run'] });
  });
});

describe('job de sincronização', () => {
  it('é registrado com a chave de criptografia e fica de fora sem ela', async () => {
    const withKey = await activate();
    expect(withKey.register).toHaveBeenCalledWith(expect.objectContaining({ name: 'sync', intervalMs: 60000 }));
    expect(withKey.register).toHaveBeenCalledWith(expect.objectContaining({ name: 'reminders', intervalMs: 60000 }));

    expect(withKey.subscribe.mock.calls.map(([type]) => type)).toEqual([
      'schedule.published',
      'schedule.changed',
      'schedule.deleted',
    ]);

    const without = await activate(CORE_ALL, false);
    // Os avisos por e-mail não dependem das credenciais: o job deles sobe mesmo sem a chave.
    expect(without.register).toHaveBeenCalledTimes(1);
    expect(without.register).toHaveBeenCalledWith(expect.objectContaining({ name: 'reminders' }));
    expect(without.subscribe).not.toHaveBeenCalled();
  });
});

describe('POST /sync e /test', () => {
  it('sem a chave de criptografia respondem 503 e não chamam o Splunk', async () => {
    const { routes, audit } = await activate(CORE_ALL, false);
    expect((await call(routes.get('POST /sync')!)).status).toBe(503);
    expect((await call(routes.get('POST /test')!)).status).toBe(503);
    expect((await call(routes.get('POST /policy')!)).status).toBe(503);
    expect((await call(routes.get('GET /policy/teams')!)).status).toBe(503);
    expect((await call(routes.get('GET /splunk/members')!)).status).toBe(503);
    expect((await call(routes.get('POST /rotation')!)).status).toBe(503);
    expect((await call(routes.get('POST /routing-key')!)).status).toBe(503);
    expect(audit).not.toHaveBeenCalled();
  });

  it('GET /runs/:id com id inválido responde 404', async () => {
    const { routes } = await activate();
    const handler = routes.get('GET /runs/:id')!;
    const res = (await handler({
      get: (k: string) => (k === 'teamId' ? 't1' : undefined),
      req: { param: () => 'nao-e-uuid' },
      json: (data: unknown, status = 200) => ({ data, status }),
    })) as { status: number };
    expect(res.status).toBe(404);
  });
});

describe('GET /config', () => {
  it('nunca devolve credencial nem blob cifrado, só dica e se está definida', async () => {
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
    const { routes } = await activate();
    const { status } = await call(routes.get('GET /config')!, {}, { teamId: undefined });
    expect(status).toBe(400);
  });
});

describe('PUT /config', () => {
  const body = {
    enabled: false,
    handoffOffsetMinutes: 0,
    horizonDays: 14,
    batchDays: 30,
    refreshEnabled: true,
    refreshIntervalMinutes: 360,
    retryEnabled: true,
    retryIntervalMinutes: 60,
    skippedRetryMinutes: 360,
    apiUrl: 'https://api.victorops.com',
    escalationPolicy: '',
    baseUsername: '',
    fallbackUserIds: [],
    fallbackDelayMinutes: 5,
    apiKey: 'key-abcdefgh',
  };

  it('sem ENCRYPTION_KEY no core responde 503 e avisa no log, sem gravar', async () => {
    const { routes, warn, audit } = await activate(CORE_ALL, false);
    const { status, data } = await call(routes.get('PUT /config')!, body);
    expect(status).toBe(503);
    expect(data.error).toBe('encryption_unavailable');
    expect(warn).toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('corpo inválido responde 422', async () => {
    const { routes } = await activate();
    const { status } = await call(routes.get('PUT /config')!, { ...body, apiUrl: 'http://x.com' });
    expect(status).toBe(422);
  });

  it('salva, audita sem credenciais e não devolve o valor enviado', async () => {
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

describe('acesso ao core', () => {
  it('setup falha com mensagem clara quando um acesso não foi autorizado', async () => {
    await expect(activate(['schedule:read', 'members:read'])).rejects.toThrow(/sem acesso ao core/i);
  });
});

describe('ferramentas MCP', () => {
  interface Tool {
    path: string;
    permission: { resource: string; action: string };
    method?: string;
    input?: { name: string }[];
  }
  const manifest = JSON.parse(readFileSync(new URL('../plantao365.plugin.json', import.meta.url), 'utf8')) as {
    id: string;
    mcpTools: Tool[];
    mcpWriteTools: Tool[];
  };

  it('cada uma aponta para uma rota do mesmo método protegida pela mesma permissão', async () => {
    const { guards } = await activate();
    for (const { method = 'GET', path, permission } of [...manifest.mcpTools, ...manifest.mcpWriteTools]) {
      expect(guards.get(`${method} ${path}`), `${method} ${path}`).toEqual({
        guard: [`${manifest.id}.${permission.resource}:${permission.action}`],
      });
    }
  });

  it('nenhuma lê ou recebe credencial, endereço da API nem confirmação de substituir a política', async () => {
    const inputs = manifest.mcpWriteTools.flatMap((tool) => tool.input ?? []).map((input) => input.name);
    expect([...new Set(inputs)].sort()).toEqual(['enabled', 'teamSlug', 'username']);
    const paths = [...manifest.mcpTools, ...manifest.mcpWriteTools].map((tool) => tool.path);
    expect(paths).not.toContain('/config');
    expect(paths).not.toContain('/connection/test');

    const { routes } = await activate();
    const { data } = await call(routes.get('GET /settings')!);
    expect(data).toMatchObject({ available: true, config: { baseUsername: 'plantao365-base' } });
    expect(data.config).not.toHaveProperty('secrets');
    expect(JSON.stringify(data)).not.toMatch(/SEGREDO|••••/);
  });
});
