import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime } from './types';

describe('datas dd/MM/yyyy', () => {
  it('data local sem conversão de fuso', () => {
    expect(formatDate('2026-12-08')).toBe('08/12/2026');
  });

  it('instante ISO no fuso de São Paulo', () => {
    expect(formatDate('2026-12-09T01:30:00Z')).toBe('08/12/2026');
    expect(formatDateTime('2026-12-08T20:45:20Z')).toBe('08/12/2026 17:45:20');
  });

  it('valor inválido volta como veio', () => {
    expect(formatDate('lixo')).toBe('lixo');
  });
});
