import { describe, expect, it } from 'vitest';
import { buildFallbackCover, type FallbackUser } from './fallback-cover.js';
import type { Desired } from './sync.js';

const at = (h: number) => new Date(Date.UTC(2026, 11, 8, h));
const turn = (userId: string, username: string, from: number, to: number): Desired => ({
  shift: { startsAt: at(from), endsAt: at(to), userId, userName: username, email: `${username}@x.com` },
  username,
});
const u = (userId: string): FallbackUser => ({ userId, username: userId });

const diovani = turn('diovani', 'diovani', 21, 35);
const fredyOnDuty = turn('fredy', 'fredy', 21, 35);

describe('buildFallbackCover', () => {
  it('plantonista que não é fallback: nada muda', () => {
    const r = buildFallbackCover({ shifts: [diovani], fallbacks: [u('fredy')], strategy: 'next_fallback', manager: u('gil') });
    expect(r).toEqual({ overrides: [], uncovered: [] });
  });

  it('próximo fallback livre: já é chamado no passo 2, sem override', () => {
    const r = buildFallbackCover({
      shifts: [fredyOnDuty],
      fallbacks: [u('fredy'), u('gina')],
      strategy: 'next_fallback',
      manager: u('gil'),
    });
    expect(r).toEqual({ overrides: [], uncovered: [] });
  });

  it('próximo fallback também de plantão: troca o fallback pelo gestor', () => {
    const r = buildFallbackCover({
      shifts: [fredyOnDuty, turn('gina', 'gina', 22, 30)],
      fallbacks: [u('fredy'), u('gina')],
      strategy: 'next_fallback',
      manager: u('gil'),
    });
    expect(r.overrides.map((o) => [o.shift.userId, o.baseUsername, o.username])).toEqual([
      ['fredy', 'fredy', 'gil'],
      ['gina', 'gina', 'gil'],
    ]);
  });

  it('fallback único de plantão e sem gestor: turno sem substituto', () => {
    const r = buildFallbackCover({ shifts: [fredyOnDuty], fallbacks: [u('fredy')], strategy: 'next_fallback', manager: null });
    expect(r.overrides).toEqual([]);
    expect(r.uncovered).toEqual([fredyOnDuty]);
  });

  it('estratégia gestor: troca o fallback de plantão pelo gestor mesmo com outro fallback livre', () => {
    const r = buildFallbackCover({
      shifts: [fredyOnDuty],
      fallbacks: [u('fredy'), u('gina')],
      strategy: 'manager',
      manager: u('gil'),
    });
    expect(r.overrides).toHaveLength(1);
    expect(r.overrides[0]).toMatchObject({ username: 'gil', baseUsername: 'fredy', shift: fredyOnDuty.shift });
  });

  it('gestor é o próprio plantonista: cai na regra do próximo fallback', () => {
    const r = buildFallbackCover({
      shifts: [turn('gil', 'gil', 21, 35)],
      fallbacks: [u('gil'), u('gina')],
      strategy: 'manager',
      manager: u('gil'),
    });
    expect(r).toEqual({ overrides: [], uncovered: [] });
    const only = buildFallbackCover({ shifts: [turn('gil', 'gil', 21, 35)], fallbacks: [u('gil')], strategy: 'manager', manager: u('gil') });
    expect(only.uncovered).toHaveLength(1);
  });

  it('fallback de plantão só em outro horário: não troca o turno do plantonista dos outros', () => {
    const r = buildFallbackCover({
      shifts: [diovani, turn('fredy', 'fredy', 35, 45)],
      fallbacks: [u('fredy')],
      strategy: 'manager',
      manager: u('gil'),
    });
    expect(r.overrides).toHaveLength(1);
    expect(r.overrides[0]!.shift.userId).toBe('fredy');
  });
});
