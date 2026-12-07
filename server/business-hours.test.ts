import { randomBytes } from 'node:crypto';
import type { PluginSql } from '@plantao365/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import {
  buildBusinessSteps,
  pointRoutingKey,
  removeBusinessPolicy,
  runBusinessRouting,
  setBusinessHours,
  type BusinessDeps,
} from './business-hours.js';
import { createSecretCipher, parseKeyring } from './crypto.js';
import { ProviderError, type OnCallProvider, type RoutingKeyInfo } from './provider/types.js';
import { extraProviderFakes } from './provider/testing.js';
import { useFakeCore } from './test-core.js';

const cipher = createSecretCipher(parseKeyring(`1:${randomBytes(32).toString('base64')}`));

/** Quarta-feira 10h em São Paulo (expediente) e sábado 12h (plantão). */
const BUSINESS_NOW = new Date('2026-12-02T10:00:00-03:00');
const ONCALL_NOW = new Date('2026-12-05T12:00:00-03:00');

const configRow = (over: Record<string, unknown> = {}) => ({
  team_id: 't1',
  enabled: true,
  handoff_offset_minutes: 0,
  api_url: 'https://api.victorops.com',
  api_id_enc: cipher.encrypt('id', { teamId: 't1', field: 'api_id' }),
  api_key_enc: cipher.encrypt('key', { teamId: 't1', field: 'api_key' }),
  routing_key_enc: cipher.encrypt('rk', { teamId: 't1', field: 'routing_key' }),
  api_id_hint: null,
  api_key_hint: null,
  routing_key_hint: null,
  escalation_policy: 'pol-plantao',
  base_username: 'base',
  fallback_user_ids: [],
  fallback_delay_minutes: 10,
  splunk_team_slug: 'infra',
  business_hours_enabled: false,
  business_policy: '',
  routing_mode: null,
  routing_attempt_at: null,
  updated_at: new Date(),
  ...over,
});

const people = [
  { id: 'u1', name: 'Ana', email: 'ana@x.com' },
  { id: 'u2', name: 'Beto', email: 'beto@x.com' },
];

function setup(
  configOver: Record<string, unknown> = {},
  providerOver: Partial<OnCallProvider> = {},
  now = BUSINESS_NOW,
  holidays: string[] = [],
) {
  useFakeCore({ onRotation: async () => people });
  const writes: { sql: string; params: unknown[] }[] = [];
  const tx = ((strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join('?');
    if (sql.includes('integration_locks') && sql.includes('returning')) return Promise.resolve([{ team_id: 't1' }]);
    if (sql.includes('business_policy <>')) return Promise.resolve([configRow(configOver)]);
    if (sql.includes('from team_config')) return Promise.resolve([configRow(configOver)]);
    if (sql.includes('shift_settings') || sql.includes('shift_weekday_times')) return Promise.resolve([]);
    if (sql.includes('from holidays')) return Promise.resolve(holidays.map((date) => ({ date })));
    if (sql.includes('from teams')) return Promise.resolve([{ name: 'Infra' }]);
    writes.push({ sql, params });
    return Promise.resolve([]);
  }) as unknown as PluginSql;
  const keys: RoutingKeyInfo[] = [{ routingKey: 'rk', policySlugs: ['pol-plantao'] }];
  const provider: OnCallProvider = {
    healthCheck: vi.fn(async () => undefined),
    findUsernameByEmail: vi.fn(async (email: string) => email.split('@')[0]!),
    createOverride: vi.fn(async () => 'ovr'),
    assignOverride: vi.fn(async () => undefined),
    deleteOverride: vi.fn(async () => undefined),
    listTeams: vi.fn(async () => []),
    getPolicy: vi.fn(async () => ({ slug: 'pol-comercial', steps: [] })),
    createPolicy: vi.fn(async () => 'pol-comercial'),
    updatePolicySteps: vi.fn(async () => undefined),
    ...extraProviderFakes(),
    listTeamMembers: vi.fn(async () => [
      { username: 'ana', verified: true },
      { username: 'beto', verified: true },
    ]),
    listRoutingKeys: vi.fn(async () => keys),
    ...providerOver,
  };
  const deps: BusinessDeps = {
    withSchema: (fn) => Promise.resolve(fn(tx)),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    cipher,
    createProvider: vi.fn(() => provider),
    now: () => now,
  };
  return { deps, provider, writes };
}

describe('buildBusinessSteps', () => {
  it('passo 1 com todos ao mesmo tempo; fallback só entra se não for do time', () => {
    expect(buildBusinessSteps(['ana', 'beto', 'ana'], ['beto', 'carol'], 10)).toEqual([
      { timeoutMinutes: 0, usernames: ['ana', 'beto'] },
      { timeoutMinutes: 10, usernames: ['carol'] },
    ]);
    expect(buildBusinessSteps(['ana'], ['ana'], 10)).toHaveLength(1);
  });
});

describe('pointRoutingKey', () => {
  const provider = (keys: RoutingKeyInfo[]) =>
    ({ ...extraProviderFakes(), listRoutingKeys: vi.fn(async () => keys) }) as unknown as OnCallProvider;

  it('troca só as policies do plugin e preserva os outros targets', async () => {
    const p = provider([{ routingKey: 'rk', policySlugs: ['pol-plantao', 'pol-outra'], isMultiResponder: true }]);
    expect(await pointRoutingKey(p, 'rk', 'pol-comercial', ['pol-plantao', 'pol-comercial'])).toBe('updated');
    expect(p.updateRoutingKey).toHaveBeenCalledWith('rk', ['pol-outra', 'pol-comercial'], true);
  });

  it('já apontando para o alvo: não chama o Splunk', async () => {
    const p = provider([{ routingKey: 'RK', policySlugs: ['pol-comercial'] }]);
    expect(await pointRoutingKey(p, 'rk', 'pol-comercial', ['pol-plantao', 'pol-comercial'])).toBe('unchanged');
    expect(p.updateRoutingKey).not.toHaveBeenCalled();
  });

  it('chave inexistente é criada apontando para o alvo', async () => {
    const p = provider([]);
    expect(await pointRoutingKey(p, 'rk', 'pol-plantao', ['pol-plantao'])).toBe('created');
    expect(p.createRoutingKey).toHaveBeenCalledWith('rk', 'pol-plantao');
  });
});

describe('setBusinessHours: ligar', () => {
  it('cria a policy com todos os membros vinculados e aponta a key para ela no expediente', async () => {
    const { deps, provider, writes } = setup();
    const result = await setBusinessHours(deps, 't1', true);
    expect(result).toEqual({ ok: true, policySlug: 'pol-comercial', enabled: true, mode: 'business' });
    expect(provider.createPolicy).toHaveBeenCalledWith({
      name: 'Plantão365 - Infra (horário comercial)',
      teamSlug: 'infra',
      steps: [{ timeoutMinutes: 0, usernames: ['ana', 'beto'] }],
    });
    expect(provider.updateRoutingKey).toHaveBeenCalledWith('rk', ['pol-comercial'], undefined);
    expect(writes.some((w) => w.sql.includes('business_hours_enabled = true') && w.params.includes('pol-comercial'))).toBe(true);
    expect(writes.some((w) => w.sql.includes('routing_mode =') && w.params[0] === 'business')).toBe(true);
  });

  it('fora do expediente (fim de semana) a key fica na policy do plantão', async () => {
    const { deps, provider } = setup({}, {}, ONCALL_NOW);
    const result = await setBusinessHours(deps, 't1', true);
    expect(result).toMatchObject({ ok: true, mode: 'oncall' });
    expect(provider.updateRoutingKey).not.toHaveBeenCalled();
  });

  it('feriado em dia útil conta como plantão', async () => {
    const { deps } = setup({}, {}, BUSINESS_NOW, ['2026-12-02']);
    expect(await setBusinessHours(deps, 't1', true)).toMatchObject({ ok: true, mode: 'oncall' });
  });

  it('policy já existente com membros diferentes é atualizada; com os mesmos, não', async () => {
    const same = {
      slug: 'pol-comercial',
      steps: [{ timeoutMinutes: 0, entries: [{ type: 'user', username: 'ana' }, { type: 'user', username: 'beto' }] }],
    };
    const first = setup({ business_policy: 'pol-comercial', business_hours_enabled: true });
    await setBusinessHours(first.deps, 't1', true);
    expect(first.provider.updatePolicySteps).toHaveBeenCalled();
    expect(first.provider.createPolicy).not.toHaveBeenCalled();

    const second = setup({ business_policy: 'pol-comercial' }, { getPolicy: vi.fn(async () => same) });
    await setBusinessHours(second.deps, 't1', true);
    expect(second.provider.updatePolicySteps).not.toHaveBeenCalled();
  });

  it('adota a policy do horário comercial que já existe com o mesmo nome', async () => {
    const { deps, provider } = setup(
      {},
      {
        listPolicies: vi.fn(async () => [
          { slug: 'pol-achada', name: 'Plantão365 - Infra (horário comercial)', teamSlug: 'infra' },
        ]),
        getPolicy: vi.fn(async () => ({ slug: 'pol-achada', steps: [] })),
      },
    );
    expect(await setBusinessHours(deps, 't1', true)).toMatchObject({ ok: true, policySlug: 'pol-achada' });
    expect(provider.createPolicy).not.toHaveBeenCalled();
  });

  it('recusa sem a policy do plantão e sem membros vinculados', async () => {
    expect(await setBusinessHours(setup({ escalation_policy: '' }).deps, 't1', true)).toMatchObject({
      ok: false,
      error: 'config_incomplete',
    });
    const none = setup({}, { listTeamMembers: vi.fn(async () => []) });
    expect(await setBusinessHours(none.deps, 't1', true)).toMatchObject({ ok: false, error: 'no_linked_members' });
    expect(none.provider.createPolicy).not.toHaveBeenCalled();
  });

  it('erro do Splunk vira falha tratada e não liga', async () => {
    const { deps, writes } = setup({}, { createPolicy: vi.fn(async () => Promise.reject(new ProviderError('unavailable', 'fora'))) });
    expect(await setBusinessHours(deps, 't1', true)).toMatchObject({ ok: false, status: 502 });
    expect(writes.some((w) => w.sql.includes('business_hours_enabled = true'))).toBe(false);
  });
});

describe('setBusinessHours: desligar', () => {
  it('devolve a routing key à policy do plantão e desliga', async () => {
    const { deps, provider, writes } = setup(
      { business_hours_enabled: true, business_policy: 'pol-comercial', routing_mode: 'business' },
      { listRoutingKeys: vi.fn(async () => [{ routingKey: 'rk', policySlugs: ['pol-comercial'] }]) },
    );
    const result = await setBusinessHours(deps, 't1', false);
    expect(result).toMatchObject({ ok: true, enabled: false });
    expect(provider.updateRoutingKey).toHaveBeenCalledWith('rk', ['pol-plantao'], undefined);
    expect(writes.some((w) => w.sql.includes('business_hours_enabled = false'))).toBe(true);
  });

  it('se não conseguir devolver a key, continua ligado', async () => {
    const { deps, writes } = setup(
      { business_hours_enabled: true, business_policy: 'pol-comercial', routing_mode: 'business' },
      {
        listRoutingKeys: vi.fn(async () => [{ routingKey: 'rk', policySlugs: ['pol-comercial'] }]),
        updateRoutingKey: vi.fn(async () => Promise.reject(new ProviderError('unavailable', 'fora'))),
      },
    );
    expect(await setBusinessHours(deps, 't1', false)).toMatchObject({ ok: false });
    expect(writes.some((w) => w.sql.includes('business_hours_enabled = false'))).toBe(false);
  });
});

describe('setBusinessHours com policy única', () => {
  it('ligar o horário comercial com a policy única ligada é recusado', async () => {
    const { deps, provider } = setup({ unified_policy: true });
    expect(await setBusinessHours(deps, 't1', true)).toMatchObject({ ok: false, status: 409, error: 'unified_policy_on' });
    expect(provider.createPolicy).not.toHaveBeenCalled();
  });
});

describe('removeBusinessPolicy', () => {
  const off = { business_hours_enabled: false, business_policy: 'pol-comercial' };

  it('apaga a policy do horário comercial e limpa o registro', async () => {
    const { deps, provider, writes } = setup(off);
    expect(await removeBusinessPolicy(deps, 't1')).toEqual({ ok: true, deleted: true });
    expect(provider.deletePolicy).toHaveBeenCalledWith('pol-comercial');
    expect(writes.some((w) => w.sql.includes("business_policy = ''"))).toBe(true);
  });

  it('idempotente: sem policy registrada não chama o Splunk', async () => {
    const { deps, provider } = setup({ business_policy: '' });
    expect(await removeBusinessPolicy(deps, 't1')).toEqual({ ok: true, deleted: false });
    expect(provider.deletePolicy).not.toHaveBeenCalled();
  });

  it('routing key ainda aponta para ela: não apaga', async () => {
    const { deps, provider } = setup(off, { listRoutingKeys: vi.fn(async () => [{ routingKey: 'rk', policySlugs: ['pol-comercial'] }]) });
    expect(await removeBusinessPolicy(deps, 't1')).toMatchObject({ ok: true, deleted: false });
    expect(provider.deletePolicy).not.toHaveBeenCalled();
  });

  it('horário comercial ainda ligado: não apaga', async () => {
    const { deps, provider } = setup({ business_hours_enabled: true, business_policy: 'pol-comercial' });
    expect(await removeBusinessPolicy(deps, 't1')).toMatchObject({ ok: true, deleted: false });
    expect(provider.deletePolicy).not.toHaveBeenCalled();
  });

  it('falha no Splunk: devolve o erro e mantém o registro para tentar de novo', async () => {
    const { deps, writes } = setup(off, { deletePolicy: vi.fn(async () => Promise.reject(new ProviderError('unavailable', 'fora'))) });
    expect(await removeBusinessPolicy(deps, 't1')).toMatchObject({ ok: false });
    expect(writes.some((w) => w.sql.includes("business_policy = ''"))).toBe(false);
  });
});

describe('runBusinessRouting', () => {
  const ligado = { business_hours_enabled: true, business_policy: 'pol-comercial' };

  it('vira a key para o horário comercial quando o modo muda', async () => {
    const { deps, provider, writes } = setup({ ...ligado, routing_mode: 'oncall' });
    expect(await runBusinessRouting(deps)).toBe(1);
    expect(provider.updateRoutingKey).toHaveBeenCalledWith('rk', ['pol-comercial'], undefined);
    expect(writes.some((w) => w.sql.includes('routing_mode =') && w.params[0] === 'business')).toBe(true);
  });

  it('vira de volta para o plantão no fim do expediente', async () => {
    const { deps, provider } = setup(
      { ...ligado, routing_mode: 'business' },
      { listRoutingKeys: vi.fn(async () => [{ routingKey: 'rk', policySlugs: ['pol-comercial'] }]) },
      ONCALL_NOW,
    );
    expect(await runBusinessRouting(deps)).toBe(1);
    expect(provider.updateRoutingKey).toHaveBeenCalledWith('rk', ['pol-plantao'], undefined);
  });

  it('modo já aplicado: não chama o Splunk', async () => {
    const { deps, provider } = setup({ ...ligado, routing_mode: 'business' });
    expect(await runBusinessRouting(deps)).toBe(0);
    expect(provider.listRoutingKeys).not.toHaveBeenCalled();
  });

  it('depois de falhar, espera antes de tentar de novo', async () => {
    const recent = new Date(BUSINESS_NOW.getTime() - 60_000);
    const { deps, provider } = setup({ ...ligado, routing_mode: 'oncall', routing_attempt_at: recent });
    expect(await runBusinessRouting(deps)).toBe(0);
    expect(provider.listRoutingKeys).not.toHaveBeenCalled();
  });

  it('falha do Splunk não lança e não marca o modo como aplicado', async () => {
    const { deps, writes } = setup(
      { ...ligado, routing_mode: 'oncall' },
      { updateRoutingKey: vi.fn(async () => Promise.reject(new ProviderError('unavailable', 'fora'))) },
    );
    expect(await runBusinessRouting(deps)).toBe(0);
    expect(deps.logger.error).toHaveBeenCalled();
    expect(writes.some((w) => w.sql.includes('routing_mode ='))).toBe(false);
  });
});
