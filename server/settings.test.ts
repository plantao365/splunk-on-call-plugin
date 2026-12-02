import { describe, expect, it } from 'vitest';
import {
  isRotationOutdated,
  DEFAULT_ROTATION,
  parseRemindersInput,
  parseRotationInput,
  readReminders,
  readRotationSettings,
} from './settings.js';

describe('rotação', () => {
  it('completa com o padrão o que faltar no jsonb', () => {
    expect(readRotationSettings({})).toEqual(DEFAULT_ROTATION);
    expect(readRotationSettings({ weekday: { enabled: false, start: '09:00', end: 'x' } }).weekday).toEqual({
      enabled: false,
      start: '09:00',
      end: '08:00',
    });
  });

  it('valida horários, início diferente do fim e ao menos um período ativo', () => {
    const ok = { weekday: { enabled: true, start: '18:00', end: '08:00' }, weekend: { enabled: false, start: '00:00', end: '23:59' } };
    expect(parseRotationInput(ok).value).toBeDefined();
    expect(parseRotationInput({ ...ok, weekday: { enabled: true, start: '18:00', end: '18:00' } }).errors[0]).toMatch(/iguais/);
    expect(parseRotationInput({ ...ok, weekday: { enabled: true, start: '25:00', end: '08:00' } }).errors[0]).toMatch(/HH:MM/);
    expect(
      parseRotationInput({ weekday: { ...ok.weekday, enabled: false }, weekend: ok.weekend }).errors[0],
    ).toMatch(/ao menos um/);
  });
});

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
  const applied = {
    weekday: { enabled: true, start: '18:00', end: '08:00' },
    weekend: { enabled: true, start: '00:00', end: '23:59' },
    baseUsername: 'base',
  };
  const current = {
    weekday: { enabled: true, start: '18:00', end: '08:00' },
    weekend: { enabled: true, start: '00:00', end: '23:59' },
  };

  it('igual: não avisa; horário ou usuário base diferente: avisa', () => {
    expect(isRotationOutdated(applied, current, 'base')).toBe(false);
    expect(isRotationOutdated(applied, { ...current, weekday: { ...current.weekday, start: '19:00' } }, 'base')).toBe(true);
    expect(isRotationOutdated(applied, current, 'outro')).toBe(true);
  });

  it('sem registro (criada antes) não avisa', () => {
    expect(isRotationOutdated({}, current, 'base')).toBe(false);
    expect(isRotationOutdated(null, current, 'base')).toBe(false);
  });
});
