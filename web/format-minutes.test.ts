import { describe, expect, it } from 'vitest';
import { formatMinutes } from './types';

describe('formatMinutes', () => {
  it.each([
    [5, '5 min'],
    [60, '1 h'],
    [90, '1 h 30 min'],
    [360, '6 h'],
    [1440, '24 h'],
    [0, ''],
    [-1, ''],
    [1.5, ''],
    [Number.NaN, ''],
  ])('%s vira "%s"', (minutes, text) => {
    expect(formatMinutes(minutes)).toBe(text);
  });
});
