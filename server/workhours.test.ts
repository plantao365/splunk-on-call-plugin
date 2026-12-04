import { randomBytes } from 'node:crypto';
import type { PluginSql } from '@plantao365/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import { createSecretCipher, parseKeyring } from './crypto.js';
import type { IntegrationDeps } from './members.js';
import { ProviderError, type OnCallProvider } from './provider/types.js';
import {
  applyWorkHours,
  buildWorkdaySteps,
  desiredMode,
  insidePeriods,
  localMinute,
  periodsFor,
  runWorkHours,
  signatureOf,
} from './workhours.js';

const cipher = createSecretCipher(parseKeyring(`1:${randomBytes(32).toString('base64')}`));
const DEFAULTS = [
  { startMinute: 480, endMinute: 720 },
  { startMinute: 810, endMinute: 1080 },
];
// 2026-12-02 é quarta-feira; 14:00Z = 11:00 em São Paulo (dentro da jornada).
const INSIDE = new Date('2026-12-02T14:00:00Z');
const LUNCH = new Date('2026-12-02T15:30:00Z'); // 12:30
const NIGHT = new Date('2026-12-03T01:00:00Z'); // 22:00 do dia 2

describe('jornada do dia', () => {
  it('dia útil usa a jornada padrão; fim de semana e feriado, nenhuma', () => {
    expect(periodsFor('2026-12-02', DEFAULTS, null, false)).toEqual(DEFAULTS);
    expect(periodsFor('2026-12-05', DEFAULTS, null, false)).toEqual([]); // sábado
    expect(periodsFor('2026-12-06', DEFAULTS, null, false)).toEqual([]); // domingo
    expect(periodsFor('2026-12-25', DEFAULTS, null, true)).toEqual([]);
  });

  it('exceção por data com períodos vale em qualquer dia; sem períodos, cai no padrão', () => {
    const exception = [{ startMinute: 540, endMinute: 780 }];
    expect(periodsFor('2026-12-05', DEFAULTS, exception, false)).toEqual(exception);
    expect(periodsFor('2026-12-25', DEFAULTS, exception, true)).toEqual(exception);
    expect(periodsFor('2026-12-02', DEFAULTS, [], false)).toEqual(DEFAULTS);
  });

  it('minuto local em São Paulo; início inclusivo e fim exclusivo', () => {
    expect(localMinute(INSIDE)).toBe(660);
    expect(localMinute(NIGHT)).toBe(1320);
    expect(insidePeriods(480, DEFAULTS)).toBe(true);
    expect(insidePeriods(720, DEFAULTS)).toBe(false);
    expect(insidePeriods(localMinute(LUNCH), DEFAULTS)).toBe(false); // almoço
    expect(insidePeriods(1080, DEFAULTS)).toBe(false);
  });
});

describe('buildWorkdaySteps', () => {
  it('passo 1 com todos; fallback só de quem ainda não está no passo 1', () => {
    expect(buildWorkdaySteps(['ana', 'bia', 'ana'], ['bia', 'caio'], 10)).toEqual([
      { timeoutMinutes: 0, usernames: ['ana', 'bia'] },
      { timeoutMinutes: 10, usernames: ['caio'] },
    ]);
    expect(buildWorkdaySteps(['ana'], ['ana'], 10)).toEqual([{ timeoutMinutes: 0, usernames: ['ana'] }]);
  });
});

interface World {
  exception?: unknown;
  periods?: { start_minute: number; end_minute: number }[];
  holiday?: boolean;
  collective?: boolean;
  members?: { id: string; name: string; email: string }[];
  applied?: string | null;
  policy?: string;
  fallbackIds?: string[];
  teams?: string[];
  released?: boolean;
  includePending?: boolean;
  fallbackPeople?: { id: string; name: string; email: string }[];
}

const PEOPLE = [
  { id: 'u1', name: 'Ana', email: 'ana@x.com' },
  { id: 'u2', name: 'Bia', email: 'bia@x.com' },
];

function makeTx(w: World = {}) {
  const writes: { sql: string; params: unknown[] }[] = [];
  const tx = ((strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join('?');
    if (sql.includes('integration_locks') && sql.includes('returning')) return Promise.resolve([{ team_id: 't1' }]);
    if (sql.includes('where enabled')) return Promise.resolve((w.teams ?? ['t1']).map((team_id) => ({ team_id })));
    if (sql.includes('workhours_applied as applied')) {
      return Promise.resolve([{ policy: w.policy ?? 'pol-abc', applied: w.applied ?? null }]);
    }
    if (sql.includes('from team_config')) {
      return Promise.resolve([
        {
          team_id: 't1',
          enabled: true,
          handoff_offset_minutes: 0,
          api_url: 'https://api.victorops.com',
          api_id_enc: cipher.encrypt('id', { teamId: 't1', field: 'api_id' }),
          api_key_enc: cipher.encrypt('key', { teamId: 't1', field: 'api_key' }),
          routing_key_enc: null,
          api_id_hint: null,
          api_key_hint: null,
          routing_key_hint: null,
          escalation_policy: w.policy ?? 'pol-abc',
          base_username: 'base',
          fallback_user_ids: w.fallbackIds ?? [],
          fallback_delay_minutes: 10,
          coverage_released: w.released === true,
          updated_at: new Date(),
        },
      ]);
    }
    if (sql.includes('from shift_exceptions')) return Promise.resolve(w.exception === undefined ? [] : [{ work_periods: w.exception }]);
    if (sql.includes('from work_periods')) {
      return Promise.resolve(w.periods ?? [{ start_minute: 480, end_minute: 720 }, { start_minute: 810, end_minute: 1080 }]);
    }
    if (sql.includes('from holidays')) return Promise.resolve(w.holiday ? [{ one: 1 }] : []);
    if (sql.includes('user_id is null')) return Promise.resolve(w.collective ? [{ one: 1 }] : []);
    if (sql.includes('from team_parameters')) return Promise.resolve([{ include_pending: w.includePending === true }]);
    if (sql.includes('from team_members')) return Promise.resolve(w.members ?? PEOPLE);
    if (sql.includes('from users')) return Promise.resolve(w.fallbackPeople ?? []);
    writes.push({ sql, params });
    return Promise.resolve([]);
  }) as unknown as PluginSql;
  return { tx, writes };
}

describe('desiredMode', () => {
  it('dentro da jornada: todos os membros disponíveis', async () => {
    const mode = await desiredMode(makeTx().tx, 't1', INSIDE);
    expect(mode).toEqual({ mode: 'workday', members: PEOPLE });
    expect(signatureOf(mode)).toBe('workday:u1,u2');
  });

  it.each([
    ['fora da jornada (noite)', NIGHT, {}],
    ['intervalo do almoço', LUNCH, {}],
    ['feriado', INSIDE, { holiday: true }],
    ['férias coletiva', INSIDE, { collective: true }],
    ['todos de folga', INSIDE, { members: [] }],
  ])('%s: normal', async (_name, now, world) => {
    expect(await desiredMode(makeTx(world as World).tx, 't1', now)).toEqual({ mode: 'normal' });
  });

  it('exceção por data amplia a jornada para o dia', async () => {
    const world = { exception: [{ startMinute: 1200, endMinute: 1380 }] };
    expect((await desiredMode(makeTx(world).tx, 't1', NIGHT)).mode).toBe('workday');
  });

  it('lê o parâmetro includePendingMembers da equipe para filtrar o status do convite', async () => {
    const seen: unknown[][] = [];
    const { tx } = makeTx({ includePending: true });
    const spy = ((s: TemplateStringsArray, ...p: unknown[]) => {
      if (s.join('?').includes('from team_members')) seen.push(p);
      return (tx as unknown as (...a: unknown[]) => unknown)(s, ...p);
    }) as unknown as PluginSql;
    await desiredMode(spy, 't1', INSIDE);
    expect(seen[0]).toContainEqual(['accepted', 'pending']);
  });

  it('a consulta de membros exclui quem tem afastamento no dia', async () => {
    const calls: string[] = [];
    const { tx } = makeTx();
    const spy = ((s: TemplateStringsArray, ...p: unknown[]) => {
      calls.push(s.join('?'));
      return (tx as unknown as (...a: unknown[]) => unknown)(s, ...p);
    }) as unknown as PluginSql;
    await desiredMode(spy, 't1', INSIDE);
    const members = calls.find((c) => c.includes('from team_members'))!;
    expect(members).toContain('tm.status = any(?)');
    expect(members).toContain('tm.participates_in_rotation');
    expect(members).toContain('tm.joined_at <=');
    expect(members).toContain('not exists');
    expect(members).toContain('a.user_id = u.id');
  });
});

function setup(world: World = {}, providerOver: Partial<OnCallProvider> = {}) {
  const { tx, writes } = makeTx(world);
  const provider = {
    findUsernameByEmail: vi.fn(async (email: string) => email.split('@')[0]!),
    getPolicy: vi.fn(async () => ({
      slug: 'pol-abc',
      steps: [{ timeoutMinutes: 0, entries: [{ type: 'user', username: 'base' }] }],
    })),
    updatePolicySteps: vi.fn(async () => undefined),
    ...providerOver,
  } as unknown as OnCallProvider;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const deps = {
    withSchema: (fn: (t: PluginSql) => unknown) => Promise.resolve(fn(tx)),
    logger,
    cipher,
    createProvider: () => provider,
    now: () => INSIDE,
  } as unknown as IntegrationDeps & { now(): Date };
  return { deps, provider, writes, logger };
}

const saved = (writes: { sql: string; params: unknown[] }[]) =>
  writes.filter((w) => w.sql.includes('set workhours_applied')).map((w) => w.params[0]);

describe('applyWorkHours', () => {
  it('entrando na jornada: passo 1 com todos os disponíveis e assinatura salva', async () => {
    const { deps, provider, writes } = setup({ applied: 'normal' });
    expect(await applyWorkHours(deps, 't1', INSIDE)).toBe('applied');
    expect(provider.updatePolicySteps).toHaveBeenCalledWith('pol-abc', [
      { timeoutMinutes: 0, usernames: ['ana', 'bia'] },
    ]);
    expect(saved(writes)).toEqual(['workday:u1,u2']);
  });

  it('já no estado certo: não consulta o Splunk', async () => {
    const { deps, provider } = setup({ applied: 'workday:u1,u2' });
    expect(await applyWorkHours(deps, 't1', INSIDE)).toBe('unchanged');
    expect(provider.getPolicy).not.toHaveBeenCalled();
  });

  it('muda a lista de disponíveis (alguém entrou de folga): regrava o passo 1', async () => {
    const { deps, provider } = setup({ applied: 'workday:u1,u2', members: [PEOPLE[0]!] });
    expect(await applyWorkHours(deps, 't1', INSIDE)).toBe('applied');
    expect(provider.updatePolicySteps).toHaveBeenCalledWith('pol-abc', [
      { timeoutMinutes: 0, usernames: ['ana'] },
    ]);
  });

  it('saindo da jornada: volta ao passo normal com o usuário base', async () => {
    const { deps, provider, writes } = setup({ applied: 'workday:u1,u2' });
    provider.getPolicy = vi.fn(async () => ({
      slug: 'pol-abc',
      steps: [{ timeoutMinutes: 0, entries: [{ type: 'user', username: 'ana' }, { type: 'user', username: 'bia' }] }],
    }));
    expect(await applyWorkHours(deps, 't1', NIGHT)).toBe('applied');
    expect(provider.updatePolicySteps).toHaveBeenCalledWith('pol-abc', [{ timeoutMinutes: 0, usernames: ['base'] }]);
    expect(saved(writes)).toEqual(['normal']);
  });

  it('saindo da jornada com a cobertura esvaziada: passo 1 só com o fallback, sem usuário base', async () => {
    const { deps, provider } = setup({
      applied: 'workday:u1,u2',
      released: true,
      fallbackIds: ['f1'],
      fallbackPeople: [{ id: 'f1', name: 'Fábio', email: 'fabio@x.com' }],
    });
    expect(await applyWorkHours(deps, 't1', NIGHT)).toBe('applied');
    expect(provider.updatePolicySteps).toHaveBeenCalledWith('pol-abc', [{ timeoutMinutes: 0, usernames: ['fabio'] }]);
  });

  it('primeira avaliação fora da jornada: só grava a assinatura, sem chamar o Splunk', async () => {
    const { deps, provider, writes } = setup({ applied: null });
    expect(await applyWorkHours(deps, 't1', NIGHT)).toBe('unchanged');
    expect(provider.getPolicy).not.toHaveBeenCalled();
    expect(saved(writes)).toEqual(['normal']);
  });

  it('Splunk já estava assim: grava a assinatura sem PUT', async () => {
    const { deps, provider, writes } = setup(
      { applied: 'normal' },
      {
        getPolicy: vi.fn(async () => ({
          slug: 'pol-abc',
          steps: [{ timeoutMinutes: 0, entries: [{ type: 'user', username: 'ana' }, { type: 'user', username: 'bia' }] }],
        })),
      },
    );
    expect(await applyWorkHours(deps, 't1', INSIDE)).toBe('already');
    expect(provider.updatePolicySteps).not.toHaveBeenCalled();
    expect(saved(writes)).toEqual(['workday:u1,u2']);
  });

  it('membro sem conta no Splunk fica de fora; ninguém resolvido mantém o passo normal', async () => {
    const some = setup({ applied: 'normal' }, { findUsernameByEmail: vi.fn(async (e: string) => (e.startsWith('ana') ? 'ana' : null)) });
    expect(await applyWorkHours(some.deps, 't1', INSIDE)).toBe('applied');
    expect(some.provider.updatePolicySteps).toHaveBeenCalledWith('pol-abc', [{ timeoutMinutes: 0, usernames: ['ana'] }]);
    expect(some.logger.warn).toHaveBeenCalled();

    const none = setup({ applied: 'normal' }, { findUsernameByEmail: vi.fn(async () => null) });
    expect(await applyWorkHours(none.deps, 't1', INSIDE)).toBe('already');
    expect(none.provider.updatePolicySteps).not.toHaveBeenCalled();
  });

  it('policy com passo que o plugin não criou: não substitui', async () => {
    const { deps, provider, logger } = setup(
      { applied: 'normal' },
      {
        getPolicy: vi.fn(async () => ({
          slug: 'pol-abc',
          steps: [{ timeoutMinutes: 0, entries: [{ type: 'webhook', username: null }] }],
        })),
      },
    );
    expect(await applyWorkHours(deps, 't1', INSIDE)).toBe('blocked');
    expect(provider.updatePolicySteps).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('erro do Splunk: não grava a assinatura (tenta de novo no próximo ciclo)', async () => {
    const { deps, writes, logger } = setup(
      { applied: 'normal' },
      { updatePolicySteps: vi.fn(async () => Promise.reject(new ProviderError('unavailable', 'fora'))) },
    );
    expect(await applyWorkHours(deps, 't1', INSIDE)).toBe('failed');
    expect(saved(writes)).toEqual([]);
    expect(logger.error).toHaveBeenCalled();
  });

  it('equipe sem policy ou desativada é ignorada', async () => {
    const { deps, provider } = setup({ policy: '' });
    expect(await applyWorkHours(deps, 't1', INSIDE)).toBe('skipped');
    expect(provider.getPolicy).not.toHaveBeenCalled();
  });
});

describe('runWorkHours', () => {
  it('conta as policies alteradas e nunca lança', async () => {
    const { deps } = setup({ applied: 'normal' });
    expect(await runWorkHours(deps)).toBe(1);
    const broken = { ...deps, withSchema: () => Promise.reject(new Error('db')) } as typeof deps;
    await expect(runWorkHours(broken)).resolves.toBe(0);
  });
});
