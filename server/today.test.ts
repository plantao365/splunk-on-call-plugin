import { describe, expect, it } from 'vitest';
import { onCallToday } from './today.js';
import { shiftOf, useFakeCore } from './test-core.js';

// 12:00 em São Paulo; o dia local vai de 2026-12-04T03:00Z a 2026-12-05T03:00Z.
const NOW = new Date('2026-12-04T15:00:00Z');

const withShifts = (rows: { s: string; e: string }[]) =>
  useFakeCore({ shifts: async () => rows.map((r) => shiftOf(r.s, r.e)) });

describe('onCallToday', () => {
  it('sem nenhum plantão publicado: sem plantão hoje e sem próximo', async () => {
    withShifts([]);
    expect(await onCallToday('t1', NOW, 14, 0)).toEqual({
      hasShiftToday: false,
      activeNow: false,
      nextShiftAt: null,
    });
  });

  it('plantão em andamento: ativo agora e com plantão hoje', async () => {
    withShifts([{ s: '2026-12-04T09:00:00Z', e: '2026-12-04T21:00:00Z' }]);
    const r = await onCallToday('t1', NOW, 14, 0);
    expect(r).toMatchObject({ hasShiftToday: true, activeNow: true });
  });

  it('plantão só amanhã: sem plantão hoje, com o próximo informado', async () => {
    withShifts([{ s: '2026-12-06T09:00:00Z', e: '2026-12-06T21:00:00Z' }]);
    const r = await onCallToday('t1', NOW, 14, 0);
    expect(r).toEqual({ hasShiftToday: false, activeNow: false, nextShiftAt: '2026-12-06T09:00:00.000Z' });
  });

  it('plantão de hoje que ainda não começou: com plantão hoje, mas não ativo agora', async () => {
    withShifts([{ s: '2026-12-04T21:00:00Z', e: '2026-12-05T09:00:00Z' }]);
    const r = await onCallToday('t1', NOW, 14, 0);
    expect(r).toMatchObject({ hasShiftToday: true, activeNow: false, nextShiftAt: '2026-12-04T21:00:00.000Z' });
  });
});
