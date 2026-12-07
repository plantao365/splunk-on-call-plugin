import { describe, expect, it } from 'vitest';
import {
  addDays,
  buildPeoplePlan,
  localDate,
  localMidnight,
  peopleRotationStale,
  peopleSnapshot,
  regularWindow,
  type PlanShift,
  type WeekdayHour,
} from './rotation-plan.js';

/** Hora local de São Paulo (UTC-3) -> instante UTC. 2026-12-04 é sexta-feira. */
const sp = (iso: string) => new Date(`${iso}:00-03:00`);
const NOW = sp('2026-12-04T16:15');

/** Padrão do core: dias úteis 18h às 8h; fim de semana 24 h a partir das 8h. */
const hours = (): Map<number, WeekdayHour> =>
  new Map([
    [0, { start: 8, end: 8 }],
    [1, { start: 18, end: 8 }],
    [2, { start: 18, end: 8 }],
    [3, { start: 18, end: 8 }],
    [4, { start: 18, end: 8 }],
    [5, { start: 18, end: 8 }],
    [6, { start: 8, end: 8 }],
  ]);

const shift = (from: string, to: string, username: string): PlanShift => ({
  startsAt: sp(from),
  endsAt: sp(to),
  username,
});

const SHIFTS: PlanShift[] = [
  shift('2026-12-04T18:00', '2026-12-05T08:00', 'edjair'),
  shift('2026-12-05T08:00', '2026-12-06T08:00', 'fredy'),
  shift('2026-12-06T08:00', '2026-12-07T08:00', 'diogo'),
  shift('2026-12-07T18:00', '2026-12-08T08:00', 'alessandro'),
  // Véspera de Natal (exceção: começa às 12h) e Natal (feriado, 24 h): fogem da janela regular.
  shift('2026-12-24T12:00', '2026-12-25T08:00', 'edjair'),
  shift('2026-12-25T08:00', '2026-12-26T08:00', 'marcos'),
];

const plan = (shifts = SHIFTS) => buildPeoplePlan({ hours: hours(), shifts, baseUsername: 'base', now: NOW, horizonDays: 30 });
const find = (p: ReturnType<typeof plan>, label: string) => p.shifts.find((s) => s.label === label)!;

describe('datas locais', () => {
  it('meia-noite local, data e soma de dias', () => {
    expect(new Date(localMidnight('2026-12-04')).toISOString()).toBe('2026-12-04T03:00:00.000Z');
    expect(localDate(sp('2026-12-04T23:30').getTime())).toBe('2026-12-04');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });

  it('janela regular: 18h às 8h do dia seguinte e fim de semana 24 h', () => {
    const w = regularWindow('2026-12-04', hours())!;
    expect(new Date(w.startsAt).toISOString()).toBe('2026-12-04T21:00:00.000Z');
    expect(new Date(w.endsAt).toISOString()).toBe('2026-12-05T11:00:00.000Z');
    const sat = regularWindow('2026-12-05', hours())!;
    expect(sat.endsAt - sat.startsAt).toBe(24 * 3_600_000);
  });
});

describe('buildPeoplePlan', () => {
  it('um turno por janela regular e por trecho após a meia-noite, com semana de 7 dias', () => {
    const p = plan();
    const regular = p.shifts.filter((s) => !s.label.startsWith('Cobertura'));
    expect(regular).toHaveLength(14);
    expect(regular.every((s) => s.duration === 7 && s.days.length === 1)).toBe(true);
    // Nenhum turno atravessa a meia-noite (o Splunk os descarta): início maior que o fim só com fim 00:00.
    for (const s of p.shifts) {
      const start = s.startTime.hour * 60 + s.startTime.minute;
      const end = s.endTime.hour * 60 + s.endTime.minute;
      expect(end === 0 || start < end).toBe(true);
    }
  });

  it('lista de membros avança por semana: sexta 18h-00h começa hoje', () => {
    const fri = find(plan(), 'Sex 18:00-00:00');
    expect(new Date(fri.start).toISOString()).toBe('2026-12-04T03:00:00.000Z');
    expect(fri.usernames.slice(0, 2)).toEqual(['edjair', 'base']);
    expect(fri.usernames.length).toBeGreaterThanOrEqual(6);
  });

  it('todos os turnos partem de hoje 00:00 (start passado: o Splunk mostra a posição k da lista)', () => {
    const starts = new Set(plan().shifts.map((s) => new Date(s.start).toISOString()));
    expect([...starts]).toEqual(['2026-12-04T03:00:00.000Z']);
  });

  it('madrugada leva o plantonista do plantão que começou na véspera', () => {
    const p = plan();
    // Sábado 00:00-08:00 é o fim do plantão de sexta; começa no sábado 05/12.
    const satTail = find(p, 'Sáb 00:00-08:00 (madrugada)');
    expect(satTail.usernames[0]).toBe('edjair');
    expect(new Date(satTail.start).toISOString()).toBe('2026-12-04T03:00:00.000Z');
    expect(satTail.days).toEqual(['sa']);
    // Segunda 00:00-07:59 é o fim do plantão de domingo (diogo).
    const monTail = find(p, 'Seg 00:00-07:59 (madrugada)');
    expect(monTail.usernames[0]).toBe('diogo');
  });

  it('fim de semana de 24 h vira cabeça até 00:00 e madrugada até 07:59', () => {
    const p = plan();
    expect(find(p, 'Sáb 08:00-00:00').usernames[0]).toBe('fredy');
    expect(find(p, 'Dom 08:00-00:00').usernames[0]).toBe('diogo');
    expect(find(p, 'Dom 00:00-07:59 (madrugada)').usernames[0]).toBe('fredy');
  });

  it('o que foge da janela regular vira desvio e a posição leva o usuário base', () => {
    const p = plan();
    const keys = p.deviations.map((d) => d.startsAt.toISOString());
    expect(keys).toEqual([sp('2026-12-24T12:00').toISOString(), sp('2026-12-25T08:00').toISOString()]);
    expect(p.assignments['2026-12-24']).toBe('base');
  });

  it('cobertura base nos intervalos fora das janelas regulares', () => {
    const p = plan();
    const cover = p.shifts.filter((s) => s.label.startsWith('Cobertura base'));
    const mid = cover.find((s) => s.label === 'Cobertura base 08:00-18:00')!;
    expect(mid.days.sort()).toEqual(['f', 'm', 't', 'th', 'w']);
    expect(mid.usernames).toEqual(['base']);
    expect(mid.endTime).toEqual({ hour: 18, minute: 0 });
    // Segunda: o plantão de domingo (24 h) termina 07:59 no Splunk, mas o intervalo comercial começa às 08:00 como nos outros dias.
    expect(cover.some((s) => s.label === 'Cobertura base 07:59-18:00')).toBe(false);
    // O minuto entre 07:59 e 08:00 do fim de semana não ganha turno.
    expect(cover.every((s) => !s.days.includes('sa') && !s.days.includes('su'))).toBe(true);
  });

  it('sem plantão publicado, todas as listas levam o usuário base', () => {
    const p = plan([]);
    expect(p.deviations).toEqual([]);
    expect(p.shifts.every((s) => s.usernames.every((u) => u === 'base'))).toBe(true);
  });

  it('cobre o horizonte e mais uma semana', () => {
    const p = plan();
    expect(p.until >= addDays('2026-12-04', 30)).toBe(true);
  });
});

describe('peopleRotationStale', () => {
  const base = 'base';
  const applied = () => JSON.parse(JSON.stringify(peopleSnapshot(plan(), base)));

  it('mesmo plano: não recria', () => {
    expect(peopleRotationStale(applied(), plan(), base, NOW, 30)).toBe(false);
  });

  it('retrato de desenho antigo (sem layout): recria', () => {
    const old = applied();
    delete old.layout;
    expect(peopleRotationStale(old, plan(), base, NOW, 30)).toBe(true);
  });

  it('retrato ausente ou de outro formato: recria', () => {
    expect(peopleRotationStale({}, plan(), base, NOW, 30)).toBe(true);
    expect(peopleRotationStale({ windows: [] }, plan(), base, NOW, 30)).toBe(true);
  });

  it('plantonista de uma data futura mudou: recria', () => {
    const changed = plan([...SHIFTS.slice(1), shift('2026-12-04T18:00', '2026-12-05T08:00', 'outro')]);
    expect(peopleRotationStale(applied(), changed, base, NOW, 30)).toBe(true);
  });

  it('mudança numa data que já passou não recria', () => {
    const later = sp('2026-12-05T10:00');
    const changed = plan([...SHIFTS.slice(1), shift('2026-12-04T18:00', '2026-12-05T08:00', 'outro')]);
    expect(peopleRotationStale(applied(), changed, base, later, 30)).toBe(false);
  });

  it('janela de horário ou usuário base diferentes: recria', () => {
    const h = hours();
    h.set(3, { start: 20, end: 8 });
    const other = buildPeoplePlan({ hours: h, shifts: SHIFTS, baseUsername: base, now: NOW, horizonDays: 30 });
    expect(peopleRotationStale(applied(), other, base, NOW, 30)).toBe(true);
    expect(peopleRotationStale(applied(), plan(), 'novo', NOW, 30)).toBe(true);
  });

  it('listas que já não cobrem o horizonte: recria', () => {
    expect(peopleRotationStale(applied(), plan(), base, sp('2027-01-20T10:00'), 30)).toBe(true);
  });
});
