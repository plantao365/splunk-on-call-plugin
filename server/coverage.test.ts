import { describe, expect, it } from 'vitest';
import { groupCoverage, windowOf } from './coverage.js';

describe('windowOf', () => {
  it('fim menor que o início atravessa a meia-noite', () => {
    expect(windowOf(18, 8)).toEqual({ start: '18:00', end: '08:00' });
  });

  it('início igual ao fim (24 h) termina um minuto antes', () => {
    expect(windowOf(8, 8)).toEqual({ start: '08:00', end: '07:59' });
    expect(windowOf(0, 0)).toEqual({ start: '00:00', end: '23:59' });
  });
});

describe('groupCoverage', () => {
  it('agrupa dias com o mesmo horário, de segunda a domingo', () => {
    const h = { start: 18, end: 8 };
    const groups = groupCoverage(
      new Map([
        [1, h], [2, h], [3, h], [4, h], [5, { start: 17, end: 8 }],
        [6, { start: 8, end: 8 }], [0, { start: 8, end: 8 }],
      ]),
    );
    expect(groups.map((g) => [g.label, g.days, g.start, g.end])).toEqual([
      ['Seg, Ter, Qua, Qui', ['m', 't', 'w', 'th'], '18:00', '08:00'],
      ['Sex', ['f'], '17:00', '08:00'],
      ['Sáb, Dom', ['sa', 'su'], '08:00', '07:59'],
    ]);
  });
});
