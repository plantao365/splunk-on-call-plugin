import type { PluginContext, PluginSql } from '@plantao365/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import { registerSyncEvents, requestSync, SYNC_EVENTS, teamsAffected } from './events.js';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const SCHEDULE = '33333333-3333-4333-8333-333333333333';
const SHIFT = '44444444-4444-4444-8444-444444444444';

/** tx falso: responde por trecho do SQL e guarda as chamadas. */
function fakeTx(answers: {
  schedules?: string[];
  shifts?: string[];
  enabled?: string[];
  members?: string[];
  allEnabled?: string[];
}) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const tx = ((strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join('?');
    calls.push({ sql, params });
    if (sql.includes('from schedules where id')) {
      return Promise.resolve((answers.schedules ?? []).map((team_id) => ({ team_id })));
    }
    if (sql.includes('join schedules')) {
      return Promise.resolve((answers.shifts ?? []).map((team_id) => ({ team_id })));
    }
    if (sql.includes('from team_members')) {
      return Promise.resolve((answers.members ?? []).map((team_id) => ({ team_id })));
    }
    if (sql.includes('from team_config where enabled')) {
      return Promise.resolve((answers.allEnabled ?? []).map((team_id) => ({ team_id })));
    }
    if (sql.includes('update team_config')) {
      return Promise.resolve((answers.enabled ?? []).map((team_id) => ({ team_id })));
    }
    return Promise.resolve([]);
  }) as unknown as PluginSql;
  return { tx, calls };
}

describe('teamsAffected', () => {
  it('schedule.published e shift.changed: a equipe vem da escala', async () => {
    for (const type of ['schedule.published', 'shift.changed']) {
      const { tx, calls } = fakeTx({ schedules: [T1] });
      expect(await teamsAffected(tx, type, { schedule: { id: SCHEDULE } })).toEqual([T1]);
      expect(calls[0]!.params).toEqual([SCHEDULE]);
    }
  });

  it('swap.approved: a equipe vem do plantão do solicitante', async () => {
    const { tx, calls } = fakeTx({ shifts: [T1] });
    const payload = { swap: { requesterShift: { id: SHIFT } } };
    expect(await teamsAffected(tx, 'swap.approved', payload)).toEqual([T1]);
    expect(calls[0]!.params).toEqual([[SHIFT]]);
  });

  it('shifts.recalculated: equipes dos plantões recalculados', async () => {
    const { tx } = fakeTx({ shifts: [T1, T2] });
    const payload = { notices: [{ shiftId: SHIFT }, { shiftId: 'x' }] };
    expect(await teamsAffected(tx, 'shifts.recalculated', payload)).toEqual([T1, T2]);
  });

  it('schedule.impact: equipes do próprio payload, sem consultar o banco', async () => {
    const { tx, calls } = fakeTx({});
    const payload = { teams: [{ teamId: T1 }, { teamId: T1 }, { teamId: 'ruim' }] };
    expect(await teamsAffected(tx, 'schedule.impact', payload)).toEqual([T1]);
    expect(calls).toEqual([]);
  });

  it('unavailability.changed de membro: equipes aceitas dele', async () => {
    const { tx, calls } = fakeTx({ members: [T1, T2] });
    const payload = { userId: SHIFT, teamId: null, change: 'created' };
    expect(await teamsAffected(tx, 'unavailability.changed', payload)).toEqual([T1, T2]);
    expect(calls[0]!.params).toEqual([SHIFT]);
  });

  it('unavailability.changed coletiva: equipe do payload, sem consultar o banco', async () => {
    const { tx, calls } = fakeTx({});
    const payload = { userId: null, teamId: T1, change: 'deleted' };
    expect(await teamsAffected(tx, 'unavailability.changed', payload)).toEqual([T1]);
    expect(calls).toEqual([]);
  });

  it('unavailability.changed coletiva legada (sem equipe): todas as equipes ativas', async () => {
    const { tx } = fakeTx({ allEnabled: [T1, T2] });
    const payload = { userId: null, teamId: null, change: 'updated' };
    expect(await teamsAffected(tx, 'unavailability.changed', payload)).toEqual([T1, T2]);
  });

  it('schedule.deleted publicada: equipes aceitas dos escalados, numa consulta só', async () => {
    const { tx, calls } = fakeTx({ members: [T1, T2] });
    const payload = {
      wasPublished: true,
      schedule: { id: SCHEDULE },
      shifts: [{ userId: SHIFT }, { userId: SHIFT }, { userId: null }, { userId: 'x' }],
    };
    expect(await teamsAffected(tx, 'schedule.deleted', payload)).toEqual([T1, T2]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.params).toEqual([[SHIFT]]);
  });

  it('schedule.deleted de rascunho ou sem plantões: no-op, sem consultar o banco', async () => {
    const { tx, calls } = fakeTx({ members: [T1] });
    expect(await teamsAffected(tx, 'schedule.deleted', { wasPublished: false, shifts: [{ userId: SHIFT }] })).toEqual([]);
    expect(await teamsAffected(tx, 'schedule.deleted', { wasPublished: true, shifts: [] })).toEqual([]);
    expect(await teamsAffected(tx, 'schedule.deleted', { wasPublished: true })).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('work_hours.changed e shift_exception.changed: equipe do payload', async () => {
    for (const type of ['work_hours.changed', 'shift_exception.changed']) {
      const { tx, calls } = fakeTx({});
      expect(await teamsAffected(tx, type, { teamId: T2 })).toEqual([T2]);
      expect(calls).toEqual([]);
    }
  });

  it.each([
    null,
    'texto',
    [],
    {},
    { schedule: null },
    { schedule: { id: 'nao-uuid' } },
    { swap: {} },
    { notices: 'x' },
    { teams: 5 },
    { userId: 'nao-uuid', teamId: null },
    { teamId: 'nao-uuid' },
  ])('payload fora do formato (%j) vira no-op, sem lançar', async (payload) => {
    for (const type of SYNC_EVENTS) {
      const { tx, calls } = fakeTx({});
      await expect(teamsAffected(tx, type, payload)).resolves.toEqual([]);
      expect(calls).toEqual([]);
    }
  });

  it('evento desconhecido não afeta ninguém', async () => {
    const { tx } = fakeTx({});
    expect(await teamsAffected(tx, 'balance.adjusted', { teams: [{ teamId: T1 }] })).toEqual([]);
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
  it('assina os cinco eventos e o handler marca as equipes', async () => {
    const handlers = new Map<string, (tx: PluginSql, e: { payload: unknown }) => Promise<void>>();
    const info = vi.fn();
    registerSyncEvents({
      events: { subscribe: (type: string, h: never) => void handlers.set(type, h), publish: vi.fn() },
      logger: { info },
    } as unknown as Pick<PluginContext, 'events' | 'logger'>);
    expect([...handlers.keys()]).toEqual([...SYNC_EVENTS]);

    const { tx, calls } = fakeTx({ enabled: [T1] });
    await handlers.get('schedule.impact')!(tx, { payload: { teams: [{ teamId: T1 }] } });
    expect(calls.some((c) => c.sql.includes('update team_config'))).toBe(true);
    expect(info).toHaveBeenCalledWith(
      { type: 'schedule.impact', teams: 1 },
      'Ressincronização do Splunk solicitada',
    );
  });
});
