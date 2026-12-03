import { describe, expect, it } from 'vitest';
import { defaultRoutingKey } from './routing-key.js';

describe('defaultRoutingKey', () => {
  it('minúsculas, sem acento e com hífens', () => {
    expect(defaultRoutingKey('SRE Central')).toBe('plantao365-sre-central');
    expect(defaultRoutingKey('Plantão & Suporte!')).toBe('plantao365-plantao-suporte');
  });
  it('nome vazio vira equipe', () => {
    expect(defaultRoutingKey('***')).toBe('plantao365-equipe');
  });
});
