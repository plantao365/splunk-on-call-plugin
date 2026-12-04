import type { PluginTx } from '@plantao365/plugin-sdk';
import { describe, expect, it } from 'vitest';
import { onCallToday } from './today.js';

// 12:00 em São Paulo; o dia local vai de 2026-12-04T03:00Z a 2026-12-05T03:00Z.
const NOW = new Date('2026-12-04T15:00:00Z');

const txWith = (rows: { s: string; e: string }[]) =>
  (async () =>
    rows.map((r) => ({
      starts_at: new Date(r.s),
      ends_at: new Date(r.e),
      user_id: 'u1',
      name: 'Ana',
      email: 'ana@x.com',
    }))) as unknown as PluginTx;

describe('onCallToday', () => {
  it('sem nenhum plantão publicado: sem plantão hoje e sem próximo', async () => {
    expect(await onCallToday(txWith([]), 't1', NOW, 14, 0)).toEqual({
      hasShiftToday: false,
      activeNow: false,
      nextShiftAt: null,
    });
  });

  it('plantão em andamento: ativo agora e com plantão hoje', async () => {
    const r = await onCallToday(txWith([{ s: '2026-12-04T09:00:00Z', e: '2026-12-04T21:00:00Z' }]), 't1', NOW, 14, 0);
    expect(r).toMatchObject({ hasShiftToday: true, activeNow: true });
  });

  it('plantão só amanhã: sem plantão hoje, com o próximo informado', async () => {
    const r = await onCallToday(txWith([{ s: '2026-12-06T09:00:00Z', e: '2026-12-06T21:00:00Z' }]), 't1', NOW, 14, 0);
    expect(r).toEqual({ hasShiftToday: false, activeNow: false, nextShiftAt: '2026-12-06T09:00:00.000Z' });
  });

  it('plantão de hoje que ainda não começou: com plantão hoje, mas não ativo agora', async () => {
    const r = await onCallToday(txWith([{ s: '2026-12-04T21:00:00Z', e: '2026-12-05T09:00:00Z' }]), 't1', NOW, 14, 0);
    expect(r).toMatchObject({ hasShiftToday: true, activeNow: false, nextShiftAt: '2026-12-04T21:00:00.000Z' });
  });
});
