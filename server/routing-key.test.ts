import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createSecretCipher, parseKeyring } from './crypto.js';
import { extraProviderFakes } from './provider/testing.js';
import type { OnCallProvider } from './provider/types.js';
import { defaultRoutingKey, ensureRoutingKeyOnSync } from './routing-key.js';

describe('defaultRoutingKey', () => {
  it('minúsculas, sem acento e com hífens', () => {
    expect(defaultRoutingKey('SRE Central')).toBe('plantao365-sre-central');
    expect(defaultRoutingKey('Plantão & Suporte!')).toBe('plantao365-plantao-suporte');
  });
  it('nome vazio vira equipe', () => {
    expect(defaultRoutingKey('***')).toBe('plantao365-equipe');
  });
});

describe('ensureRoutingKeyOnSync', () => {
  const cipher = createSecretCipher(parseKeyring(`1:${randomBytes(32).toString('base64')}`));
  const setup = (fakes: Partial<OnCallProvider> = {}) => {
    const sqls: string[] = [];
    const tx = ((strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      sqls.push(sql);
      return Promise.resolve(sql.includes('from teams') ? [{ name: 'SRE Central' }] : []);
    }) as never;
    const logger = { info: vi.fn(), warn: vi.fn() };
    const provider = { ...extraProviderFakes(), ...fakes } as unknown as OnCallProvider;
    const deps = { withSchema: async (fn: (t: never) => Promise<unknown>) => fn(tx), cipher, logger } as never;
    return { sqls, provider, deps };
  };

  it('cria a key padrão, salva e marca como ligada', async () => {
    const t = setup();
    expect(await ensureRoutingKeyOnSync(t.deps, t.provider, 't1', 'pol-1', null)).toBe('created');
    expect(t.provider.createRoutingKey).toHaveBeenCalledWith('plantao365-sre-central', 'pol-1');
    expect(t.sqls.some((q) => q.includes('routing_key_enc'))).toBe(true);
    expect(t.sqls.some((q) => q.includes('routing_key_linked_at = now()'))).toBe(true);
  });

  it('key salva já ligada: só marca, sem regravar a chave', async () => {
    const t = setup({ listRoutingKeys: vi.fn(async () => [{ routingKey: 'rk', policySlugs: ['pol-1'] }]) });
    expect(await ensureRoutingKeyOnSync(t.deps, t.provider, 't1', 'pol-1', 'rk')).toBe('unchanged');
    expect(t.sqls.some((q) => q.includes('routing_key_enc'))).toBe(false);
    expect(t.sqls.some((q) => q.includes('routing_key_linked_at = now()'))).toBe(true);
  });

  it('conflito não marca; erro do Splunk não lança', async () => {
    const conflict = setup({ listRoutingKeys: vi.fn(async () => [{ routingKey: 'plantao365-sre-central', policySlugs: ['outra'] }]) });
    expect(await ensureRoutingKeyOnSync(conflict.deps, conflict.provider, 't1', 'pol-1', null)).toBe('conflict');
    expect(conflict.sqls.some((q) => q.includes('linked_at'))).toBe(false);
    const broken = setup({ listRoutingKeys: vi.fn(async () => Promise.reject(new Error('boom'))) });
    expect(await ensureRoutingKeyOnSync(broken.deps, broken.provider, 't1', 'pol-1', null)).toBe('failed');
  });
});
