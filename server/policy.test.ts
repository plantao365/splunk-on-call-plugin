import { extraProviderFakes } from './provider/testing.js';
import { randomBytes } from 'node:crypto';
import type { PluginSql } from '@plantao365/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import { useFakeCore } from './test-core.js';
import { createSecretCipher, parseKeyring } from './crypto.js';
import {
  applyPolicy,
  buildSteps,
  fallbackSettingsChanged,
  hasCustomEntries,
  reapplyPolicyOnConfigSave,
  type PolicyDeps,
} from './policy.js';
import { ProviderError, type OnCallProvider } from './provider/types.js';

const cipher = createSecretCipher(parseKeyring(`1:${randomBytes(32).toString('base64')}`));

const configRow = (over: Record<string, unknown> = {}) => ({
  team_id: 't1',
  enabled: false,
  handoff_offset_minutes: 0,
  api_url: 'https://api.victorops.com',
  api_id_enc: cipher.encrypt('id', { teamId: 't1', field: 'api_id' }),
  api_key_enc: cipher.encrypt('key', { teamId: 't1', field: 'api_key' }),
  routing_key_enc: cipher.encrypt('rk', { teamId: 't1', field: 'routing_key' }),
  api_id_hint: null,
  api_key_hint: null,
  routing_key_hint: null,
  escalation_policy: '',
  base_username: 'plantao365-base',
  fallback_user_ids: ['f1', 'f2'],
  fallback_delay_minutes: 10,
  updated_at: new Date(),
  ...over,
});

function setup(
  configOver: Record<string, unknown> = {},
  providerOver: Partial<OnCallProvider> = {},
  fallbackRows = [
    { name: 'Fábio', email: 'fabio@x.com' },
    { name: 'Fátima', email: 'fatima@x.com' },
  ],
) {
  const writes: { sql: string; params: unknown[] }[] = [];
  useFakeCore({
    peopleByIds: async (_team, ids) =>
      ids.length === 0 ? [] : fallbackRows.map((r, i) => ({ id: `f${i + 1}`, name: r.name, email: r.email })),
  });
  const tx = ((strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join('?');
    if (sql.includes('integration_locks') && sql.includes('returning')) return Promise.resolve([{ team_id: 't1' }]);
    if (sql.includes('from team_config')) return Promise.resolve([configRow(configOver)]);
    if (sql.includes('from teams')) return Promise.resolve([{ name: 'Infra' }]);
    writes.push({ sql, params });
    return Promise.resolve([]);
  }) as unknown as PluginSql;
  const provider: OnCallProvider = {
    healthCheck: vi.fn(async () => undefined),
    findUsernameByEmail: vi.fn(async (email: string) => email.split('@')[0]!),
    createOverride: vi.fn(async () => 'ovr'),
    assignOverride: vi.fn(async () => undefined),
    deleteOverride: vi.fn(async () => undefined),
    listTeams: vi.fn(async () => []),
    getPolicy: vi.fn(async () => ({
      slug: 'pol-abc',
      steps: [{ timeoutMinutes: 0, entries: [{ type: 'user', username: 'plantao365-base' }] }],
    })),
    createPolicy: vi.fn(async () => 'pol-novo'),
    updatePolicySteps: vi.fn(async () => undefined),
    ...extraProviderFakes(),
    ...providerOver,
  };
  const createProvider = vi.fn(() => provider);
  const deps: PolicyDeps = {
    withSchema: (fn) => Promise.resolve(fn(tx)),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    cipher,
    createProvider,
  };
  return { deps, provider, writes, createProvider };
}

describe('buildSteps', () => {
  it('passo 1 imediato com o usuário base; passo 2 com o fallback depois do atraso', () => {
    expect(buildSteps('base', ['ana', 'bia'], 10)).toEqual([
      { timeoutMinutes: 0, usernames: ['base'] },
      { timeoutMinutes: 10, usernames: ['ana', 'bia'] },
    ]);
  });

  it('sem fallback só o passo 1; remove repetidos e o próprio usuário base', () => {
    expect(buildSteps('base', [], 5)).toEqual([{ timeoutMinutes: 0, usernames: ['base'] }]);
    expect(buildSteps('base', ['base'], 5)).toHaveLength(1);
    expect(buildSteps('base', ['ana', 'ana'], 5)[1]!.usernames).toEqual(['ana']);
  });
});

describe('hasCustomEntries', () => {
  it('só entradas de usuário não é custom; rotação, webhook, e-mail ou policy é', () => {
    const policy = (type: string) => ({ slug: 'p', steps: [{ timeoutMinutes: 0, entries: [{ type, username: null }] }] });
    expect(hasCustomEntries(policy('user'))).toBe(false);
    for (const type of ['rotation_group', 'webhook', 'email', 'policy_routing']) {
      expect(hasCustomEntries(policy(type))).toBe(true);
    }
  });
});

describe('applyPolicy: criar', () => {
  it('cria a policy no time escolhido, com base e fallback, e salva o slug', async () => {
    const t = setup();
    const result = await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc' });
    expect(result).toMatchObject({ ok: true, slug: 'pol-novo', created: true });
    expect(t.provider.createPolicy).toHaveBeenCalledWith({
      name: 'Plantão365 - Infra',
      teamSlug: 'team-abc',
      steps: [
        { timeoutMinutes: 0, usernames: ['plantao365-base'] },
        { timeoutMinutes: 10, usernames: ['fabio', 'fatima'] },
      ],
    });
    const saved = t.writes.find((w) => w.sql.includes('escalation_policy'))!;
    expect(saved.params).toContain('pol-novo');
    expect(t.provider.updatePolicySteps).not.toHaveBeenCalled();
  });

  it('usa o nome informado', async () => {
    const t = setup();
    await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc', name: 'Minha policy' });
    expect(t.provider.createPolicy).toHaveBeenCalledWith(expect.objectContaining({ name: 'Minha policy' }));
  });

  it('exige o time do Splunk', async () => {
    const t = setup();
    expect(await applyPolicy(t.deps, 't1', {})).toMatchObject({ ok: false, status: 422, error: 'team_required' });
    expect(t.provider.createPolicy).not.toHaveBeenCalled();
  });

  it('se o slug não puder ser salvo, avisa com o slug e não perde a informação', async () => {
    const t = setup();
    let calls = 0;
    const deps: PolicyDeps = {
      ...t.deps,
      // 1ª: trava; 2ª: carga da config; depois o banco "cai" (gravação do slug).
      withSchema: (fn) => (++calls <= 2 ? t.deps.withSchema(fn) : Promise.reject(new Error('banco fora'))),
    };
    const result = await applyPolicy(deps, 't1', { teamSlug: 'team-abc' });
    expect(result).toMatchObject({ ok: false, status: 502, error: 'slug_not_saved' });
    expect(result.ok === false && result.message).toContain('pol-novo');
  });
});

describe('applyPolicy: atualizar', () => {
  it('substitui os passos de uma policy só com usuários', async () => {
    const t = setup({ escalation_policy: 'pol-abc' });
    const result = await applyPolicy(t.deps, 't1', {});
    expect(result).toMatchObject({ ok: true, slug: 'pol-abc', created: false });
    expect(t.provider.updatePolicySteps).toHaveBeenCalledWith('pol-abc', [
      { timeoutMinutes: 0, usernames: ['plantao365-base'] },
      { timeoutMinutes: 10, usernames: ['fabio', 'fatima'] },
    ]);
    expect(t.provider.createPolicy).not.toHaveBeenCalled();
  });

  it('depois de aplicar, zera a assinatura da jornada para ela reavaliar a policy', async () => {
    const t = setup({ escalation_policy: 'pol-abc' });
    await applyPolicy(t.deps, 't1', {});
    expect(t.writes.some((w) => w.sql.includes('set workhours_applied = null'))).toBe(true);
    const failing = setup({ escalation_policy: 'pol-abc', api_id_enc: null });
    await applyPolicy(failing.deps, 't1', {});
    expect(failing.writes.some((w) => w.sql.includes('set workhours_applied = null'))).toBe(false);
  });

  it('recusa substituir passos custom sem confirmação; com confirmação segue', async () => {
    const custom = {
      getPolicy: vi.fn(async () => ({
        slug: 'pol-abc',
        steps: [{ timeoutMinutes: 0, entries: [{ type: 'rotation_group', username: null }] }],
      })),
    };
    const t = setup({ escalation_policy: 'pol-abc' }, custom);
    expect(await applyPolicy(t.deps, 't1', {})).toMatchObject({ ok: false, status: 409, error: 'policy_has_custom_steps' });
    expect(t.provider.updatePolicySteps).not.toHaveBeenCalled();
    expect(await applyPolicy(t.deps, 't1', { confirmReplace: true })).toMatchObject({ ok: true });
    expect(t.provider.updatePolicySteps).toHaveBeenCalledOnce();
  });
});

describe('applyPolicy: validações e erros', () => {
  it('sem credenciais ou usuário base salvos: 422 sem chamar o Splunk', async () => {
    const noCreds = setup({ api_id_enc: null });
    expect(await applyPolicy(noCreds.deps, 't1', { teamSlug: 'x' })).toMatchObject({ ok: false, status: 422, error: 'config_incomplete' });
    expect(noCreds.createProvider).not.toHaveBeenCalled();
    const noBase = setup({ base_username: '' });
    expect(await applyPolicy(noBase.deps, 't1', { teamSlug: 'x' })).toMatchObject({ ok: false, error: 'config_incomplete' });
  });

  it('usuário de fallback sem conta no Splunk bloqueia e lista os nomes', async () => {
    const t = setup({}, { findUsernameByEmail: vi.fn(async (e: string) => (e.startsWith('fabio') ? 'fabio' : null)) });
    const result = await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc' });
    expect(result).toMatchObject({ ok: false, status: 422, error: 'fallback_user_missing' });
    expect(result.ok === false && result.message).toContain('Fátima');
    expect(t.provider.createPolicy).not.toHaveBeenCalled();
  });

  it('erros do Splunk viram respostas sem credencial: auth 502, recusa 422', async () => {
    const auth = setup({ escalation_policy: 'pol-abc' }, {
      getPolicy: vi.fn(async () => { throw new ProviderError('auth', 'Splunk recusou o API ID ou a API key.', 401); }),
    });
    expect(await applyPolicy(auth.deps, 't1', {})).toMatchObject({ ok: false, status: 502, error: 'splunk_auth' });
    const invalid = setup({}, {
      createPolicy: vi.fn(async () => { throw new ProviderError('invalid', 'Splunk recusou o pedido.', 400); }),
    });
    expect(await applyPolicy(invalid.deps, 't1', { teamSlug: 'team-abc' })).toMatchObject({ ok: false, status: 422, error: 'splunk_invalid' });
    const missing = setup({ escalation_policy: 'pol-x' }, {
      getPolicy: vi.fn(async () => { throw new ProviderError('not_found', 'Splunk: a política não encontrado.', 404); }),
    });
    expect(await applyPolicy(missing.deps, 't1', {})).toMatchObject({ ok: false, status: 422, error: 'splunk_not_found' });
  });

  it('sem fallback configurado cria só o passo do usuário base', async () => {
    const t = setup({ fallback_user_ids: [] });
    await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc' });
    expect(t.provider.createPolicy).toHaveBeenCalledWith(
      expect.objectContaining({ steps: [{ timeoutMinutes: 0, usernames: ['plantao365-base'] }] }),
    );
  });
});

describe('policy com a rotation do plugin', () => {
  it('o passo 1 aciona a rotation e o fallback entra no passo 2 após o atraso', () => {
    expect(buildSteps('base', ['ana'], 7, 'rtg-1')).toEqual([
      { timeoutMinutes: 0, usernames: ['base'], rotationSlug: 'rtg-1' },
      { timeoutMinutes: 7, usernames: ['ana'] },
    ]);
  });

  it('a rotation própria não conta como passo customizado; outra rotation conta', () => {
    const policy = {
      slug: 'p',
      steps: [{ timeoutMinutes: 0, entries: [{ type: 'rotation_group', username: null, rotationSlug: 'rtg-1' }] }],
    };
    expect(hasCustomEntries(policy, 'rtg-1')).toBe(false);
    expect(hasCustomEntries(policy, 'rtg-2')).toBe(true);
    expect(hasCustomEntries(policy)).toBe(true);
  });
});

describe('applyPolicy: rotation automática', () => {
  it('cria a rotation do plugin antes dos passos e o passo 1 a aciona', async () => {
    const t = setup({ splunk_team_slug: 'team-abc' });
    const result = await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc' });
    expect(result).toMatchObject({ ok: true, created: true });
    expect(t.provider.createRotation).toHaveBeenCalledTimes(1);
    expect(t.provider.createPolicy).toHaveBeenCalledWith(
      expect.objectContaining({ steps: [expect.objectContaining({ timeoutMinutes: 0, rotationSlug: 'rtg-novo' }), expect.anything()] }),
    );
  });

  it('grava o time escolhido antes de criar a rotation (ela lê o time da configuração)', async () => {
    const t = setup();
    await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc' });
    const first = t.writes.find((w) => w.sql.includes('update team_config'))!;
    expect(first.sql).toContain('splunk_team_slug');
    expect(first.params).toContain('team-abc');
  });

  it('já com rotation salva: não cria outra', async () => {
    const t = setup(
      { splunk_team_slug: 'team-abc', rotation_slug: 'rtg-1' },
      { listRotations: vi.fn(async () => [{ slug: 'rtg-1', label: 'Plantão365 - Infra', shiftCount: 2 }]) },
    );
    await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc' });
    expect(t.provider.createRotation).not.toHaveBeenCalled();
  });

  it('falha ao criar a rotation não bloqueia a política: segue com o usuário base', async () => {
    const t = setup(
      { splunk_team_slug: 'team-abc' },
      { createRotation: vi.fn(async () => { throw new ProviderError('invalid', 'Splunk recusou o pedido.', 400); }) },
    );
    const result = await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc' });
    expect(result).toMatchObject({ ok: true, created: true });
    expect(t.provider.createPolicy).toHaveBeenCalledWith(
      expect.objectContaining({ steps: [expect.not.objectContaining({ rotationSlug: expect.anything() }), expect.anything()] }),
    );
    expect(t.deps.logger.warn).toHaveBeenCalled();
  });
});

describe('applyPolicy: reprocessamento idempotente', () => {
  it('policy com o mesmo nome no time (slug nunca salvo): adota em vez de criar outra', async () => {
    const t = setup({}, { listPolicies: vi.fn(async () => [{ slug: 'pol-ja', name: 'Plantão365 - Infra', teamSlug: 'team-abc' }]) });
    const result = await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc' });
    expect(result).toMatchObject({ ok: true, slug: 'pol-ja', created: false });
    expect(t.provider.createPolicy).not.toHaveBeenCalled();
    expect(t.writes.some((w) => w.sql.includes('set escalation_policy') && w.params.includes('pol-ja'))).toBe(true);
  });

  it('policy de outro time com o mesmo nome não é adotada', async () => {
    const t = setup({}, { listPolicies: vi.fn(async () => [{ slug: 'pol-x', name: 'Plantão365 - Infra', teamSlug: 'outro' }]) });
    expect(await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc' })).toMatchObject({ ok: true, slug: 'pol-novo', created: true });
  });

  it('passos já iguais no Splunk: não chama PUT (aplicar duas vezes dá no mesmo)', async () => {
    const t = setup(
      { escalation_policy: 'pol-abc', fallback_user_ids: [] },
      { getPolicy: vi.fn(async () => ({ slug: 'pol-abc', steps: [{ timeoutMinutes: 0, entries: [{ type: 'user', username: 'plantao365-base' }] }] })) },
      [],
    );
    expect(await applyPolicy(t.deps, 't1', {})).toMatchObject({ ok: true, slug: 'pol-abc', unchanged: true });
    expect(t.provider.updatePolicySteps).not.toHaveBeenCalled();
  });

  it('operação igual em andamento: 409 sem chamar o Splunk', async () => {
    const t = setup();
    const busy: PolicyDeps = {
      ...t.deps,
      withSchema: (fn) => t.deps.withSchema((tx) => fn(((s: TemplateStringsArray, ...p: unknown[]) =>
        s.join('?').includes('integration_locks') && s.join('?').includes('returning') ? Promise.resolve([]) : tx(s, ...(p as never[]))) as unknown as PluginSql)),
    };
    expect(await applyPolicy(busy, 't1', { teamSlug: 'team-abc' })).toMatchObject({ ok: false, status: 409, error: 'operation_in_progress' });
    expect(t.provider.createPolicy).not.toHaveBeenCalled();
  });
});

describe('applyPolicy: routing key na criação', () => {
  it('liga a routing key padrão plantao365-<equipe> à policy criada e a salva', async () => {
    const t = setup({ routing_key_enc: null });
    const result = await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc', actorId: 'u1' });
    expect(t.provider.createRoutingKey).toHaveBeenCalledWith('plantao365-infra', 'pol-novo');
    expect(result).toMatchObject({ ok: true, created: true, routingKey: 'plantao365-infra' });
    expect(t.writes.some((w) => w.sql.includes('routing_key_enc'))).toBe(true);
  });

  it('usa a routing key salva na configuração e acrescenta a policy se ela já existir', async () => {
    const t = setup({}, { listRoutingKeys: vi.fn(async () => [{ routingKey: 'rk', policySlugs: ['outra'] }]) });
    await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc' });
    expect(t.provider.updateRoutingKey).toHaveBeenCalledWith('rk', ['outra', 'pol-novo'], undefined);
    expect(t.provider.createRoutingKey).not.toHaveBeenCalled();
  });

  it('não desvia a chave padrão que já aponta para outra policy: avisa', async () => {
    const t = setup(
      { routing_key_enc: null },
      { listRoutingKeys: vi.fn(async () => [{ routingKey: 'plantao365-infra', policySlugs: ['outra'] }]) },
    );
    const result = await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc', actorId: 'u1' });
    expect(t.provider.updateRoutingKey).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, routingKey: null });
    expect((result as { routingKeyWarning?: string }).routingKeyWarning).toMatch(/outra política/);
  });

  it('falha ao ligar a key não desfaz a policy: devolve aviso', async () => {
    const t = setup(
      { routing_key_enc: null },
      { createRoutingKey: vi.fn(async () => { throw new ProviderError('unavailable', 'fora', 503); }) },
    );
    const result = await applyPolicy(t.deps, 't1', { teamSlug: 'team-abc' });
    expect(result).toMatchObject({ ok: true, slug: 'pol-novo', created: true, routingKey: null });
    expect((result as { routingKeyWarning?: string }).routingKeyWarning).toMatch(/Ligar routing key/);
  });

  it('atualizar policy existente não mexe na routing key', async () => {
    const t = setup({ escalation_policy: 'pol-abc' });
    await applyPolicy(t.deps, 't1', {});
    expect(t.provider.listRoutingKeys).not.toHaveBeenCalled();
  });
});

describe('reaplicar a política ao salvar a configuração', () => {
  const before = { escalationPolicy: 'pol-abc', fallbackUserIds: ['f1'], fallbackDelayMinutes: 5 };

  it('detecta mudança de fallback ou de atraso, só com política configurada', () => {
    expect(fallbackSettingsChanged(before, { ...before })).toBe(false);
    expect(fallbackSettingsChanged(before, { ...before, fallbackUserIds: ['f1', 'f2'] })).toBe(true);
    expect(fallbackSettingsChanged(before, { ...before, fallbackUserIds: ['f2'] })).toBe(true);
    expect(fallbackSettingsChanged(before, { ...before, fallbackDelayMinutes: 10 })).toBe(true);
    expect(fallbackSettingsChanged({ ...before, fallbackUserIds: ['a', 'b'] }, { ...before, fallbackUserIds: ['b', 'a'] })).toBe(false);
    expect(fallbackSettingsChanged({ ...before, escalationPolicy: '' }, { ...before, escalationPolicy: '', fallbackDelayMinutes: 9 })).toBe(false);
    expect(fallbackSettingsChanged(before, { ...before, escalationPolicy: 'outra', fallbackDelayMinutes: 9 })).toBe(false);
  });

  it('com fallback novo regrava os passos na política existente', async () => {
    const t = setup({ escalation_policy: 'pol-abc' });
    const result = await reapplyPolicyOnConfigSave(t.deps, 't1', before, { ...before, fallbackUserIds: ['f1', 'f2'] }, 'u1');
    expect(result).toEqual({ applied: true });
    expect(t.provider.updatePolicySteps).toHaveBeenCalledWith(
      'pol-abc',
      expect.arrayContaining([{ timeoutMinutes: 10, usernames: ['fabio', 'fatima'] }]),
    );
  });

  it('sem mudança de fallback não chama o Splunk', async () => {
    const t = setup({ escalation_policy: 'pol-abc' });
    expect(await reapplyPolicyOnConfigSave(t.deps, 't1', before, { ...before }, 'u1')).toBeNull();
    expect(t.createProvider).not.toHaveBeenCalled();
  });

  it('política com passos de terceiros não é substituída: devolve aviso', async () => {
    const t = setup(
      { escalation_policy: 'pol-abc' },
      { getPolicy: vi.fn(async () => ({ slug: 'pol-abc', steps: [{ timeoutMinutes: 0, entries: [{ type: 'webhook', username: null }] }] })) },
    );
    const result = await reapplyPolicyOnConfigSave(t.deps, 't1', before, { ...before, fallbackDelayMinutes: 10 }, 'u1');
    expect(result).toMatchObject({ applied: false });
    expect(result?.warning).toMatch(/Aplicar política/);
    expect(t.provider.updatePolicySteps).not.toHaveBeenCalled();
  });

  it('falha do Splunk vira aviso, sem lançar', async () => {
    const t = setup(
      { escalation_policy: 'pol-abc' },
      { updatePolicySteps: vi.fn(async () => { throw new ProviderError('unavailable', 'fora', 503); }) },
    );
    const result = await reapplyPolicyOnConfigSave(t.deps, 't1', before, { ...before, fallbackDelayMinutes: 10 }, 'u1');
    expect(result).toMatchObject({ applied: false });
    expect(result?.warning).toMatch(/não foi atualizada/);
  });
});
