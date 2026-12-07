import { describe, expect, it } from 'vitest';
import type { CoverageGroup } from './coverage.js';
import { isRotationOutdated, parseRemindersInput, readReminders, rotationSnapshot } from './settings.js';

describe('avisos', () => {
  const rule = { kind: 'before', minutes: 60, assignee: true, fallback: false };

  it('aceita regras válidas e zera minutos fora do "antes"', () => {
    const { value } = parseRemindersInput({ rules: [rule, { kind: 'start', minutes: 5, assignee: true, fallback: true }] });
    expect(value).toEqual([
      { kind: 'before', minutes: 60, assignee: true, fallback: false },
      { kind: 'start', minutes: 0, assignee: true, fallback: true },
    ]);
  });

  it('recusa antecedência inválida, sem destinatário, duplicada e lista grande demais', () => {
    expect(parseRemindersInput({ rules: [{ ...rule, minutes: 0 }] }).errors[0]).toMatch(/antecedência/);
    expect(parseRemindersInput({ rules: [{ ...rule, minutes: 20000 }] }).errors[0]).toMatch(/antecedência/);
    expect(parseRemindersInput({ rules: [{ ...rule, assignee: false }] }).errors[0]).toMatch(/destinatário/);
    expect(parseRemindersInput({ rules: [rule, rule] }).errors[0]).toMatch(/já existe/);
    expect(parseRemindersInput({ rules: Array(11).fill(rule) }).errors[0]).toMatch(/até 10/);
    expect(parseRemindersInput({}).value).toBeUndefined();
  });

  it('lê o jsonb ignorando itens inválidos', () => {
    expect(readReminders([{ kind: 'x' }, { kind: 'end', assignee: true }, 5])).toEqual([
      { kind: 'end', minutes: 0, assignee: true, fallback: false },
    ]);
    expect(readReminders(null)).toEqual([]);
  });
});

describe('rotação desatualizada', () => {
  const coverage = [
    { days: ['m', 't', 'w', 'th', 'f'], label: 'Seg, Ter, Qua, Qui, Sex', start: '18:00', end: '08:00' },
    { days: ['sa', 'su'], label: 'Sáb, Dom', start: '08:00', end: '07:59' },
  ] as CoverageGroup[];
  const applied = rotationSnapshot(coverage, 'base');

  it('igual: não avisa; horário ou usuário base diferente: avisa', () => {
    expect(isRotationOutdated(applied, coverage, 'base')).toBe(false);
    expect(isRotationOutdated(applied, [{ ...coverage[0]!, start: '19:00' }, coverage[1]!], 'base')).toBe(true);
    expect(isRotationOutdated(applied, coverage.slice(0, 1), 'base')).toBe(true);
    expect(isRotationOutdated(applied, coverage, 'outro')).toBe(true);
  });

  it('ignora a ordem das chaves (jsonb do Postgres reordena ao gravar)', () => {
    const reordered = {
      baseUsername: 'base',
      windows: [
        { end: '08:00', days: ['m', 't', 'w', 'th', 'f'], start: '18:00' },
        { end: '07:59', start: '08:00', days: ['sa', 'su'] },
      ],
    };
    expect(isRotationOutdated(reordered, coverage, 'base')).toBe(false);
    // a ordem dos dias e das janelas continua importando
    expect(isRotationOutdated({ ...reordered, windows: [...reordered.windows].reverse() }, coverage, 'base')).toBe(true);
    const otherDays = [{ ...reordered.windows[0]!, days: ['t', 'm'] }, reordered.windows[1]];
    expect(isRotationOutdated({ ...reordered, windows: otherDays }, coverage, 'base')).toBe(true);
  });

  it('sem registro ou no formato antigo (criada antes) não avisa', () => {
    expect(isRotationOutdated({}, coverage, 'base')).toBe(false);
    expect(isRotationOutdated(null, coverage, 'base')).toBe(false);
    expect(isRotationOutdated({ weekday: {}, weekend: {}, baseUsername: 'base' }, coverage, 'base')).toBe(false);
  });
});
