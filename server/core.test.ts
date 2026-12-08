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

function reader() {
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
  } as unknown as PluginContext['core'];
  return createCoreReader(core);
}

describe('leitor do core: fallback', () => {
  it('teamMembers lista só ativos que participam do rodízio, com e-mail', async () => {
    expect(await reader().teamMembers('t1')).toEqual([
      { id: 'a', name: 'Pessoa a', email: 'a@example.com' },
      { id: 'd', name: 'Pessoa d', email: 'd@example.com' },
    ]);
  });

  it('activeMembers lista todos os ativos, inclusive fora do rodízio (candidatos a gestor)', async () => {
    expect((await reader().activeMembers('t1')).map((m) => m.id)).toEqual(['a', 'b', 'd']);
  });

  it('rotationMemberIds valida o fallback com a mesma regra', async () => {
    expect(await reader().rotationMemberIds('t1')).toEqual(['a', 'd']);
  });
});
