import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HORIZON_DAYS,
  MAX_HORIZON_DAYS,
  batchIndex,
  horizonEnd,
  isRefreshDue,
  localDateString,
  nextRefreshAt,
  reachDays,
  windowEntryAt,
} from './refresh.js';

const d = (iso: string) => new Date(iso);

describe('horizonEnd', () => {
  it('cobre 14 dias à frente', () => {
    expect(DEFAULT_HORIZON_DAYS).toBe(14);
    expect(horizonEnd(d('2026-12-02T15:00:00Z')).toISOString()).toBe('2026-12-16T15:00:00.000Z');
  });

  it('usa o horizonte informado', () => {
    expect(horizonEnd(d('2026-12-02T15:00:00Z'), 30).toISOString()).toBe('2027-01-01T15:00:00.000Z');
    expect(MAX_HORIZON_DAYS).toBe(365);
  });
});

describe('lotes e limite do Splunk', () => {
  const from = d('2026-12-02T15:00:00Z');
  it('o que vai ao Splunk é o horizonte limitado a 90 dias', () => {
    expect(reachDays(14)).toBe(14);
    expect(reachDays(90)).toBe(90);
    expect(reachDays(365)).toBe(90);
  });
  it('batchIndex conta lotes a partir do início', () => {
    expect(batchIndex(from, d('2026-12-02T15:00:00Z'), 30)).toBe(0);
    expect(batchIndex(from, d('2027-01-01T14:59:00Z'), 30)).toBe(0);
    expect(batchIndex(from, d('2027-01-01T15:00:00Z'), 30)).toBe(1);
    expect(batchIndex(from, d('2026-12-01T00:00:00Z'), 30)).toBe(0);
  });
  it('windowEntryAt é 90 dias antes do turno, mais um minuto', () => {
    expect(windowEntryAt(d('2027-03-12T15:00:00Z')).toISOString()).toBe('2026-12-12T15:01:00.000Z');
  });
});

describe('isRefreshDue', () => {
  const now = d('2026-12-02T15:00:00Z');
  it('vence sem nenhum sucesso anterior', () => {
    expect(isRefreshDue(now, null)).toBe(true);
  });
  it('vence depois de 6 horas do último sucesso', () => {
    expect(isRefreshDue(now, d('2026-12-02T09:00:00Z'))).toBe(true);
  });
  it('não vence antes de 6 horas', () => {
    expect(isRefreshDue(now, d('2026-12-02T09:00:01Z'))).toBe(false);
  });
});

describe('nextRefreshAt', () => {
  const now = d('2026-12-02T15:00:00Z');
  it('é agora quando já venceu', () => {
    expect(nextRefreshAt(now, null)).toEqual(now);
  });
  it('é o último sucesso mais 6 horas', () => {
    expect(nextRefreshAt(now, d('2026-12-02T12:00:00Z')).toISOString()).toBe('2026-12-02T18:00:00.000Z');
  });
});

describe('localDateString', () => {
  it('usa o fuso de São Paulo', () => {
    expect(localDateString(d('2026-12-02T02:00:00Z'))).toBe('2026-12-01');
    expect(localDateString(d('2026-12-02T12:00:00Z'))).toBe('2026-12-02');
  });
});
