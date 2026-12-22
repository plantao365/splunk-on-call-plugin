import { useFakeCore } from './test-core.js';
import type { PluginTx } from '@plantao365/plugin-sdk';
import { describe, expect, it } from 'vitest';
import { normalizeApiUrl, parseConfigInput, readSecrets, saveConfig, type ConfigInput } from './config.js';
import { testCipher } from './test-cipher.js';

const cipher = testCipher();
const MEMBER = '11111111-1111-4111-8111-111111111111';
const OUTSIDER = '22222222-2222-4222-8222-222222222222';

const valid = {
  enabled: true,
  handoffOffsetMinutes: -15,
  horizonDays: 14,
  batchDays: 30,
  refreshEnabled: true,
  refreshIntervalMinutes: 360,
  retryEnabled: true,
  retryIntervalMinutes: 60,
  skippedRetryMinutes: 360,
  apiUrl: 'https://api.victorops.com',
  escalationPolicy: 'pol-abc',
  baseUsername: 'plantao365-base',
  fallbackUserIds: [MEMBER],
  fallbackDelayMinutes: 5,
  apiId: 'id-12345678',
  apiKey: 'key-abcdefgh',
  routingKey: 'route-zzzz9999',
};

describe('normalizeApiUrl', () => {
  it('aceita https com domínio público e normaliza para a origem', () => {
    expect(normalizeApiUrl('https://api.victorops.com/').value).toBe('https://api.victorops.com');
  });

  it.each([
    'http://api.victorops.com',
    'https://user:pw@api.victorops.com',
    'https://api.victorops.com/v1/api',
    'https://localhost',
    'https://127.0.0.1',
    'https://[::1]',
    'https://10.0.0.5',
    'https://intranet',
    'https://db.internal',
    'https://printer.local',
    'não é url',
  ])('rejeita %s', (url) => {
    expect(normalizeApiUrl(url).error).toBeTruthy();
  });
});

describe('parseConfigInput', () => {
  it('aceita um corpo válido e separa as credenciais', () => {
    const { value, errors } = parseConfigInput(valid);
    expect(errors).toEqual([]);
    expect(value?.secrets).toEqual({
      apiId: 'id-12345678',
      apiKey: 'key-abcdefgh',
      routingKey: 'route-zzzz9999',
    });
    expect(value?.fallbackUserIds).toEqual([MEMBER]);
  });

  it('aceita os extremos do horizonte (1 e 365 dias) e do lote (7 e 90)', () => {
    expect(parseConfigInput({ ...valid, horizonDays: 1 }).value?.horizonDays).toBe(1);
    expect(parseConfigInput({ ...valid, horizonDays: 365 }).value?.horizonDays).toBe(365);
    expect(parseConfigInput({ ...valid, batchDays: 7 }).value?.batchDays).toBe(7);
    expect(parseConfigInput({ ...valid, batchDays: 90 }).value?.batchDays).toBe(90);
  });

  it('aceita desligar a releitura e os extremos dos intervalos', () => {
    const off = parseConfigInput({ ...valid, refreshEnabled: false, retryEnabled: false }).value;
    expect(off).toMatchObject({ refreshEnabled: false, retryEnabled: false });
    const edges = parseConfigInput({ ...valid, refreshIntervalMinutes: 15, retryIntervalMinutes: 5, skippedRetryMinutes: 1440 }).value;
    expect(edges).toMatchObject({ refreshIntervalMinutes: 15, retryIntervalMinutes: 5, skippedRetryMinutes: 1440 });
  });

  it('credencial ausente ou vazia significa manter a guardada', () => {
    const { value } = parseConfigInput({ ...valid, apiId: '', apiKey: undefined, routingKey: null });
    expect(value?.secrets).toEqual({});
  });

  it.each([
    ['troca depois do limite', { handoffOffsetMinutes: 721 }],
    ['troca antes do limite', { handoffOffsetMinutes: -721 }],
    ['troca fracionada', { handoffOffsetMinutes: 1.5 }],
    ['troca em texto', { handoffOffsetMinutes: '15' }],
    ['horizonte zero', { horizonDays: 0 }],
    ['horizonte zero de novo', { horizonDays: -1 }],
    ['horizonte fracionado', { horizonDays: 7.5 }],
    ['horizonte em texto', { horizonDays: '14' }],
    ['horizonte ausente', { horizonDays: undefined }],
    ['horizonte acima do novo teto', { horizonDays: 366 }],
    ['lote abaixo do mínimo', { batchDays: 6 }],
    ['lote acima do máximo', { batchDays: 91 }],
    ['lote fracionado', { batchDays: 30.5 }],
    ['lote ausente', { batchDays: undefined }],
    ['releitura em texto', { refreshEnabled: 'true' }],
    ['releitura ausente', { refreshEnabled: undefined }],
    ['nova tentativa em texto', { retryEnabled: 'true' }],
    ['intervalo de releitura abaixo do mínimo', { refreshIntervalMinutes: 14 }],
    ['intervalo de releitura acima do máximo', { refreshIntervalMinutes: 1441 }],
    ['intervalo de releitura fracionado', { refreshIntervalMinutes: 60.5 }],
    ['intervalo de nova tentativa abaixo do mínimo', { retryIntervalMinutes: 4 }],
    ['espera sem turnos abaixo do mínimo', { skippedRetryMinutes: 14 }],
    ['espera sem turnos ausente', { skippedRetryMinutes: undefined }],
    ['endereço', { apiUrl: 'http://x.com' }],
    ['fallback não uuid', { fallbackUserIds: ['abc'] }],
    ['fallback demais', { fallbackUserIds: Array(21).fill(MEMBER) }],
    ['atraso', { fallbackDelayMinutes: -1 }],
    ['estratégia do fallback de plantão', { fallbackOnDutyStrategy: 'qualquer' }],
    ['estratégia gestor sem gestor', { fallbackOnDutyStrategy: 'manager' }],
    ['gestor não uuid', { fallbackManagerId: 'abc' }],
    ['credencial longa', { apiKey: 'x'.repeat(513) }],
    ['credencial não texto', { apiKey: 123 }],
  ])('rejeita %s inválido', (_, patch) => {
    expect(parseConfigInput({ ...valid, ...patch }).value).toBeUndefined();
  });

  it('aceita estratégia gestor com gestor e assume o próximo fallback por padrão', () => {
    expect(parseConfigInput(valid).value).toMatchObject({ fallbackOnDutyStrategy: 'next_fallback', fallbackManagerId: null });
    const withManager = parseConfigInput({ ...valid, fallbackOnDutyStrategy: 'manager', fallbackManagerId: MEMBER });
    expect(withManager.value).toMatchObject({ fallbackOnDutyStrategy: 'manager', fallbackManagerId: MEMBER });
  });

  it('rejeita corpo que não é objeto', () => {
    expect(parseConfigInput(null).value).toBeUndefined();
    expect(parseConfigInput([]).value).toBeUndefined();
  });
});

type Call = { sql: string; params: unknown[] };

/** tx falso: responde por trecho do SQL e guarda o que foi enviado ao banco. */
function fakeTx(opts: { existing?: Record<string, unknown>; members?: string[] }) {
  const calls: Call[] = [];
  useFakeCore({ rotationMemberIds: async () => opts.members ?? [] });
  const tx = ((strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join('?');
    calls.push({ sql, params });
    if (sql.includes('for update')) return Promise.resolve(opts.existing ? [opts.existing] : []);
    return Promise.resolve([
      {
        team_id: 't1',
        enabled: params[1],
        handoff_offset_minutes: params[2],
        horizon_days: params[3],
        batch_days: params[4],
        api_url: params[5],
        refresh_enabled: params[6],
        refresh_interval_minutes: params[7],
        retry_enabled: params[8],
        retry_interval_minutes: params[9],
        skipped_retry_minutes: params[10],
        api_id_enc: params[11],
        api_key_enc: params[12],
        routing_key_enc: params[13],
        api_id_hint: params[14],
        api_key_hint: params[15],
        routing_key_hint: params[16],
        escalation_policy: params[17],
        base_username: params[18],
        fallback_user_ids: params[19],
        fallback_delay_minutes: params[20],
        updated_at: new Date('2026-12-02T10:00:00Z'),
      },
    ]);
  }) as unknown as PluginTx;
  return { tx, calls, insert: () => calls.find((c) => c.sql.includes('insert into'))! };
}

const input = (patch: Partial<ConfigInput> = {}): ConfigInput => ({
  ...parseConfigInput(valid).value!,
  ...patch,
});

describe('saveConfig', () => {
  it('cifra as credenciais, não leva texto claro ao banco e devolve só dicas', async () => {
    const { tx, insert } = fakeTx({ members: [MEMBER] });
    const result = await saveConfig(tx, cipher, 't1', input(), 'u1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const sent = JSON.stringify(insert().params);
    for (const plain of ['id-12345678', 'key-abcdefgh', 'route-zzzz9999']) {
      expect(sent).not.toContain(plain);
    }
    const [apiIdEnc, apiKeyEnc, routingEnc] = insert().params.slice(11, 14) as string[];
    expect(cipher.decrypt(apiKeyEnc!, { teamId: 't1', field: 'api_key' })).toBe('key-abcdefgh');
    expect(cipher.decrypt(apiIdEnc!, { teamId: 't1', field: 'api_id' })).toBe('id-12345678');
    expect(cipher.decrypt(routingEnc!, { teamId: 't1', field: 'routing_key' })).toBe('route-zzzz9999');

    expect(result.secretsChanged).toEqual(['apiId', 'apiKey', 'routingKey']);
    expect(result.config.secrets.apiKey).toEqual({ set: true, hint: '••••efgh' });
    // O DTO devolvido nunca carrega o valor nem o blob cifrado.
    const dto = JSON.stringify(result.config);
    expect(dto).not.toContain('key-abcdefgh');
    expect(dto).not.toContain(apiKeyEnc!);
  });

  it('mantém as credenciais guardadas quando não são enviadas', async () => {
    const stored = cipher.encrypt('guardada', { teamId: 't1', field: 'api_key' });
    const existing = {
      api_id_enc: 'enc-id',
      api_key_enc: stored,
      routing_key_enc: 'enc-route',
      api_id_hint: '••••1111',
      api_key_hint: '••••rada',
      routing_key_hint: '••••2222',
      updated_at: new Date(),
    };
    const { tx, insert } = fakeTx({ existing, members: [MEMBER] });
    const result = await saveConfig(tx, cipher, 't1', input({ secrets: {} }), 'u1');
    expect(result.ok && result.secretsChanged).toEqual([]);
    expect(insert().params.slice(11, 17)).toEqual([
      'enc-id',
      stored,
      'enc-route',
      '••••1111',
      '••••rada',
      '••••2222',
    ]);
  });

  it('só permite ativar com endereço, API ID e API key (routing key é opcional)', async () => {
    const { tx, calls } = fakeTx({ members: [MEMBER] });
    const result = await saveConfig(tx, cipher, 't1', input({ secrets: { apiKey: 'k' } }), 'u1');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toEqual([
      'Informe a API ID para ativar.',
    ]);
    expect(calls.some((c) => c.sql.includes('insert into'))).toBe(false);
  });

  it('com política e usuário base já definidos, ativar não deixa apagá-los', async () => {
    const existing = {
      escalation_policy: 'pol-abc',
      base_username: 'base',
      api_id_enc: 'x',
      api_key_enc: 'y',
      updated_at: new Date('2026-12-01T10:00:00Z'),
      fallback_user_ids: [],
      reminders: [],
    };
    const { tx } = fakeTx({ existing, members: [MEMBER] });
    const result = await saveConfig(
      tx,
      cipher,
      't1',
      input({ escalationPolicy: '', baseUsername: '' }),
      'u1',
    );
    expect(result).toEqual({
      ok: false,
      errors: ['Informe a política de escalonamento para ativar.', 'Informe o usuário base para ativar.'],
    });
  });

  it('permite salvar desativado e sem credenciais', async () => {
    const { tx } = fakeTx({});
    const result = await saveConfig(
      tx,
      cipher,
      't1',
      input({ enabled: false, secrets: {}, fallbackUserIds: [] }),
      'u1',
    );
    expect(result.ok).toBe(true);
  });

  it('recusa fallback fora da equipe', async () => {
    const { tx, calls } = fakeTx({ members: [MEMBER] });
    const result = await saveConfig(
      tx,
      cipher,
      't1',
      input({ fallbackUserIds: [MEMBER, OUTSIDER] }),
      'u1',
    );
    expect(result).toEqual({ ok: false, errors: ['O fallback só aceita membros da equipe que participam do rodízio.'] });
    expect(calls.some((c) => c.sql.includes('insert into'))).toBe(false);
  });
});

describe('routing key opcional', () => {
  it('ativa sem routing key e readSecrets devolve só API ID e API key', async () => {
    const { tx } = fakeTx({ members: [MEMBER] });
    const result = await saveConfig(
      tx,
      cipher,
      't1',
      input({ secrets: { apiId: 'i', apiKey: 'k' } }),
      'u1',
    );
    expect(result.ok).toBe(true);
    const row = {
      team_id: 't1',
      api_id_enc: cipher.encrypt('i', { teamId: 't1', field: 'api_id' }),
      api_key_enc: cipher.encrypt('k', { teamId: 't1', field: 'api_key' }),
      routing_key_enc: null,
    };
    const readTx = (() => Promise.resolve([row])) as unknown as PluginTx;
    expect(await readSecrets(readTx, cipher, 't1')).toEqual({ apiId: 'i', apiKey: 'k', routingKey: null });
  });
});
