import { describe, expect, it } from 'vitest';
import type { PluginContext } from '@plantao365/plugin-sdk';
import { createCoreReader, REQUIRED_SCOPES } from './core.js';

const member = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `Pessoa ${id}`,
  email: `${id}@example.com`,
  active: true,
  participatesInRotation: true,
  status: 'accepted',
  ...over,
});

function reader(team: { id: string; name: string } | null = { id: 't1', name: 'Infra' }) {
  const list = async () => [
    member('a'),
    member('b', { participatesInRotation: false }),
    member('c', { active: false }),
    member('d', { status: 'pending' }),
  ];
  const core = {
    granted: [...REQUIRED_SCOPES],
    schedule: { listShifts: async () => [] },
    members: { list, listOnRotation: async () => [] },
    teams: { get: async () => team },
  } as unknown as PluginContext['core'];
  return createCoreReader(core);
}

describe('leitor do core: nome da equipe', () => {
  it('teamName devolve o nome pelo teams:read', async () => {
    expect(await reader().teamName('t1')).toBe('Infra');
  });
  it('equipe inexistente vira "equipe"', async () => {
    expect(await reader(null).teamName('t1')).toBe('equipe');
  });
  it('sem teams:read o leitor falha cedo', () => {
    const core = { granted: ['schedule:read', 'members:read', 'members:email', 'crypto:encrypt', 'crypto:decrypt'] } as unknown as PluginContext['core'];
    expect(() => createCoreReader(core)).toThrow(/teams:read/);
  });
});

describe('leitor do core: fallback', () => {
  it('teamMembers lista só ativos que participam do rodízio, com e-mail', async () => {
    expect(await reader().teamMembers('t1')).toEqual([
      { id: 'a', name: 'Pessoa a', email: 'a@example.com' },
      { id: 'd', name: 'Pessoa d', email: 'd@example.com' },
    ]);
  });

  it('rotationMemberIds valida o fallback com a mesma regra', async () => {
    expect(await reader().rotationMemberIds('t1')).toEqual(['a', 'd']);
  });
});
