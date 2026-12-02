import { describe, expect, it } from 'vitest';
import { cycleStart, horizonEnd, isCycleDue, nextCycleAt } from './cadence.js';

// São Paulo é UTC-3 o ano todo (sem horário de verão desde 2019).
const d = (iso: string) => new Date(iso);

describe('cycleStart', () => {
  it('diária: a hora configurada do dia local', () => {
    expect(cycleStart('daily', 6, d('2026-12-02T15:00:00Z')).toISOString()).toBe('2026-12-02T09:00:00.000Z');
  });

  it('diária: antes das 03:00Z ainda é o dia local anterior', () => {
    // 01:00Z = 22:00 do dia 1 em São Paulo
    expect(cycleStart('daily', 6, d('2026-12-02T01:00:00Z')).toISOString()).toBe('2026-12-01T09:00:00.000Z');
  });

  it('semanal: segunda-feira (02/12/2026 é quarta)', () => {
    expect(cycleStart('weekly', 6, d('2026-12-02T15:00:00Z')).toISOString()).toBe('2026-11-30T09:00:00.000Z');
    // domingo à noite local ainda pertence à semana que começou na segunda anterior
    expect(cycleStart('weekly', 6, d('2026-12-07T02:00:00Z')).toISOString()).toBe('2026-11-30T09:00:00.000Z');
    // segunda 00:30 local já é a semana nova
    expect(cycleStart('weekly', 6, d('2026-12-07T03:30:00Z')).toISOString()).toBe('2026-12-07T09:00:00.000Z');
  });

  it('mensal: dia 1 do mês local, mesmo na virada', () => {
    expect(cycleStart('monthly', 6, d('2026-12-15T12:00:00Z')).toISOString()).toBe('2026-12-01T09:00:00.000Z');
    // 01/01 02:00Z ainda é 31/12 em São Paulo
    expect(cycleStart('monthly', 6, d('2027-01-01T02:00:00Z')).toISOString()).toBe('2026-12-01T09:00:00.000Z');
  });
});

describe('isCycleDue', () => {
  const now = d('2026-12-02T15:00:00Z'); // 12:00 locais

  it('vence depois da hora, sem sucesso no ciclo', () => {
    expect(isCycleDue('daily', 6, now, null)).toBe(true);
    expect(isCycleDue('daily', 6, now, d('2026-12-01T10:00:00Z'))).toBe(true);
  });

  it('não vence antes da hora nem depois de um sucesso no ciclo', () => {
    expect(isCycleDue('daily', 14, now, null)).toBe(false);
    expect(isCycleDue('daily', 6, now, d('2026-12-02T09:30:00Z'))).toBe(false);
  });

  it('semanal e mensal recuperam atraso (sucesso só no ciclo anterior)', () => {
    expect(isCycleDue('weekly', 6, now, d('2026-11-24T10:00:00Z'))).toBe(true);
    expect(isCycleDue('weekly', 6, now, d('2026-11-30T10:00:00Z'))).toBe(false);
    expect(isCycleDue('monthly', 6, now, d('2026-11-01T10:00:00Z'))).toBe(true);
    expect(isCycleDue('monthly', 6, now, d('2026-12-01T10:00:00Z'))).toBe(false);
  });
});

describe('nextCycleAt', () => {
  it('agora se venceu; senão o próximo ciclo', () => {
    const now = d('2026-12-02T15:00:00Z');
    expect(nextCycleAt('daily', 6, now, null)).toEqual(now);
    expect(nextCycleAt('daily', 6, now, d('2026-12-02T10:00:00Z')).toISOString()).toBe('2026-12-03T09:00:00.000Z');
    expect(nextCycleAt('weekly', 6, now, d('2026-11-30T10:00:00Z')).toISOString()).toBe('2026-12-07T09:00:00.000Z');
    expect(nextCycleAt('monthly', 6, now, d('2026-12-01T10:00:00Z')).toISOString()).toBe('2027-01-01T09:00:00.000Z');
    expect(nextCycleAt('daily', 14, now, null).toISOString()).toBe('2026-12-02T17:00:00.000Z');
  });
});

describe('horizonEnd', () => {
  const now = d('2026-12-02T15:00:00Z');
  it('fim da próxima unidade, à meia-noite local', () => {
    expect(horizonEnd('daily', now).toISOString()).toBe('2026-12-04T03:00:00.000Z'); // 04/12 00:00 local
    expect(horizonEnd('weekly', now).toISOString()).toBe('2026-12-14T03:00:00.000Z'); // segunda 14/12
    expect(horizonEnd('monthly', now).toISOString()).toBe('2027-02-01T03:00:00.000Z');
  });
});
