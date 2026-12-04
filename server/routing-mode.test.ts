import { describe, expect, it } from 'vitest';
import { routingModeAt, type WeekdayHours } from './routing-mode.js';

/** Plantão padrão do core: dias úteis das 18h às 8h, fim de semana 24 h a partir das 8h. */
const defaultHours = (): WeekdayHours =>
  new Map([
    [0, { start: 8, end: 8 }],
    [1, { start: 18, end: 8 }],
    [2, { start: 18, end: 8 }],
    [3, { start: 18, end: 8 }],
    [4, { start: 18, end: 8 }],
    [5, { start: 18, end: 8 }],
    [6, { start: 8, end: 8 }],
  ]);

/** Hora local de São Paulo (UTC-3) -> instante UTC. 2026-12-02 é quarta-feira. */
const sp = (iso: string) => new Date(`${iso}-03:00`);
const NO_HOLIDAYS = new Set<string>();

describe('routingModeAt', () => {
  it('dia útil no expediente: time todo (business)', () => {
    expect(routingModeAt(sp('2026-12-02T10:00:00'), defaultHours(), NO_HOLIDAYS)).toBe('business');
    expect(routingModeAt(sp('2026-12-02T17:59:00'), defaultHours(), NO_HOLIDAYS)).toBe('business');
    expect(routingModeAt(sp('2026-12-03T08:00:00'), defaultHours(), NO_HOLIDAYS)).toBe('business');
  });

  it('dia útil a partir do início do plantão: só plantonista (oncall)', () => {
    expect(routingModeAt(sp('2026-12-02T18:00:00'), defaultHours(), NO_HOLIDAYS)).toBe('oncall');
    expect(routingModeAt(sp('2026-12-02T23:30:00'), defaultHours(), NO_HOLIDAYS)).toBe('oncall');
  });

  it('madrugada segue o plantão que começou na véspera, até o fim dele', () => {
    expect(routingModeAt(sp('2026-12-03T00:10:00'), defaultHours(), NO_HOLIDAYS)).toBe('oncall');
    expect(routingModeAt(sp('2026-12-03T07:59:00'), defaultHours(), NO_HOLIDAYS)).toBe('oncall');
  });

  it('fim de semana inteiro é plantão, da sexta à noite até segunda às 8h', () => {
    const h = defaultHours();
    expect(routingModeAt(sp('2026-12-04T19:00:00'), h, NO_HOLIDAYS)).toBe('oncall'); // sexta
    expect(routingModeAt(sp('2026-12-05T07:00:00'), h, NO_HOLIDAYS)).toBe('oncall'); // sábado cedo
    expect(routingModeAt(sp('2026-12-05T12:00:00'), h, NO_HOLIDAYS)).toBe('oncall'); // sábado
    expect(routingModeAt(sp('2026-12-06T07:00:00'), h, NO_HOLIDAYS)).toBe('oncall'); // domingo cedo
    expect(routingModeAt(sp('2026-12-06T15:00:00'), h, NO_HOLIDAYS)).toBe('oncall'); // domingo
    expect(routingModeAt(sp('2026-12-07T07:59:00'), h, NO_HOLIDAYS)).toBe('oncall'); // segunda cedo
    expect(routingModeAt(sp('2026-12-07T08:00:00'), h, NO_HOLIDAYS)).toBe('business'); // segunda 8h
  });

  it('feriado em dia útil é plantão o dia todo', () => {
    const holidays = new Set(['2026-12-02']);
    expect(routingModeAt(sp('2026-12-02T10:00:00'), defaultHours(), holidays)).toBe('oncall');
    expect(routingModeAt(sp('2026-12-01T10:00:00'), defaultHours(), holidays)).toBe('business');
    // O dia seguinte volta ao normal depois do fim do plantão da véspera.
    expect(routingModeAt(sp('2026-12-03T08:00:00'), defaultHours(), holidays)).toBe('business');
  });

  it('plantão dentro do mesmo dia (8h às 12h) não vaza para o resto do dia', () => {
    const hours = defaultHours();
    hours.set(3, { start: 8, end: 12 });
    expect(routingModeAt(sp('2026-12-02T09:00:00'), hours, NO_HOLIDAYS)).toBe('oncall');
    expect(routingModeAt(sp('2026-12-02T12:00:00'), hours, NO_HOLIDAYS)).toBe('business');
    expect(routingModeAt(sp('2026-12-03T01:00:00'), hours, NO_HOLIDAYS)).toBe('business');
  });

  it('exceção de data antecipa o início do plantão (24/12 a partir das 12h)', () => {
    const extras = { exceptions: new Map([['2026-12-24', { start: 12, end: 8 }]]) };
    const h = defaultHours();
    expect(routingModeAt(sp('2026-12-24T11:59:00'), h, NO_HOLIDAYS, extras)).toBe('business');
    expect(routingModeAt(sp('2026-12-24T12:00:00'), h, NO_HOLIDAYS, extras)).toBe('oncall');
    expect(routingModeAt(sp('2026-12-24T17:00:00'), h, NO_HOLIDAYS, extras)).toBe('oncall');
    expect(routingModeAt(sp('2026-12-25T07:59:00'), h, NO_HOLIDAYS, extras)).toBe('oncall');
    // Sem a exceção, as 17h seriam expediente.
    expect(routingModeAt(sp('2026-12-24T17:00:00'), h, NO_HOLIDAYS)).toBe('business');
  });

  it('exceção vale mais que o feriado da mesma data', () => {
    const extras = { exceptions: new Map([['2026-12-02', { start: 20, end: 8 }]]) };
    const holidays = new Set(['2026-12-02']);
    expect(routingModeAt(sp('2026-12-02T10:00:00'), defaultHours(), holidays, extras)).toBe('business');
    expect(routingModeAt(sp('2026-12-02T20:00:00'), defaultHours(), holidays, extras)).toBe('oncall');
  });

  it('feriado usa o horário de feriado cadastrado, não o dia todo', () => {
    const holidays = new Set(['2026-12-02']);
    const extras = { holidayWindow: { start: 10, end: 10 } };
    expect(routingModeAt(sp('2026-12-02T09:00:00'), defaultHours(), holidays, extras)).toBe('business');
    expect(routingModeAt(sp('2026-12-02T10:00:00'), defaultHours(), holidays, extras)).toBe('oncall');
    expect(routingModeAt(sp('2026-12-03T09:59:00'), defaultHours(), holidays, extras)).toBe('oncall');
    expect(routingModeAt(sp('2026-12-03T10:00:00'), defaultHours(), holidays, extras)).toBe('business');
  });
});
