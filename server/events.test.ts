import type { PluginContext, PluginSql } from '@plantao365/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import { registerSyncEvents, requestSync, SYNC_EVENTS, teamsAffected } from './events.js';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const SCHEDULE = '33333333-3333-4333-8333-333333333333';
const SHIFT = '44444444-4444-4444-8444-444444444444';

/** tx falso: guarda as chamadas e responde às equipes marcadas. */
function fakeTx(answers: { enabled?: string[] }) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const tx = ((strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join('?');
    calls.push({ sql, params });
    if (sql.includes('update team_config')) {
      return Promise.resolve((answers.enabled ?? []).map((team_id) => ({ team_id })));
    }
    return Promise.resolve([]);
  }) as unknown as PluginSql;
  return { tx, calls };
}

describe('teamsAffected', () => {
  it.each(SYNC_EVENTS)('%s: a equipe vem do próprio payload', (type) => {
    expect(teamsAffected(type, { teamId: T1 })).toEqual([T1]);
  });

  it.each([null, 'texto', [], {}, { teamId: 5 }, { teamId: 'nao-uuid' }, { schedule: { id: SCHEDULE } }])(
    'payload fora do formato (%j) vira no-op, sem lançar',
    (payload) => {
      for (const type of SYNC_EVENTS) expect(teamsAffected(type, payload)).toEqual([]);
    },
  );

  it.each([
    'shift.changed',
    'swap.approved',
    'shifts.recalculated',
    'schedule.impact',
    'unavailability.changed',
    'work_hours.changed',
    'shift_exception.changed',
    'balance.adjusted',
  ])('%s não afeta ninguém: não é evento da escala', (type) => {
    expect(teamsAffected(type, { teamId: T1, teams: [{ teamId: T1 }] })).toEqual([]);
  });
});

describe('requestSync', () => {
  it('marca só equipes com a integração ativa e ignora ids inválidos', async () => {
    const { tx, calls } = fakeTx({ enabled: [T1] });
    expect(await requestSync(tx, [T1, T2, 'ruim'])).toBe(1);
    expect(calls[0]!.sql).toContain('and enabled');
    expect(calls[0]!.params).toEqual([[T1, T2]]);
  });

  it('sem equipes não consulta o banco', async () => {
    const { tx, calls } = fakeTx({});
    expect(await requestSync(tx, [])).toBe(0);
    expect(calls).toEqual([]);
  });
});

describe('registerSyncEvents', () => {
  it('assina só os três eventos da escala e o handler marca a equipe', async () => {
    const handlers = new Map<string, (tx: PluginSql, e: { payload: unknown }) => Promise<void>>();
    const info = vi.fn();
    registerSyncEvents({
      events: { subscribe: (type: string, h: never) => void handlers.set(type, h), publish: vi.fn() },
      logger: { info },
    } as unknown as Pick<PluginContext, 'events' | 'logger'>);
    expect([...handlers.keys()]).toEqual([...SYNC_EVENTS]);

    const { tx, calls } = fakeTx({ enabled: [T1] });
    await handlers.get('schedule.deleted')!(tx, { payload: { teamId: T1 } });
    expect(calls.some((c) => c.sql.includes('update team_config'))).toBe(true);
    expect(info).toHaveBeenCalledWith(
      { type: 'schedule.deleted', teams: 1 },
      'Ressincronização do Splunk solicitada',
    );
  });
});
