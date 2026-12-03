// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import module from './index';

interface Manifest {
  kernelApi: string;
  navGroups?: { id: string; label: string }[];
  permissions: { resource: string; action: string }[];
}

// O vitest roda na raiz do projeto.
const manifest = JSON.parse(readFileSync('plantao365.plugin.json', 'utf8')) as Manifest;

describe('menu declarado no manifesto', () => {
  it('declara a seção Integrações e exige o kernel que a entende', () => {
    expect(manifest.navGroups).toEqual([{ id: 'integrations', label: 'Integrações' }]);
    expect(manifest.kernelApi).toBe('^2.4.0');
  });

  it('todo item de menu aponta para uma seção do app ou declarada no manifesto', () => {
    const declared = new Set(['schedule', 'admin', 'settings', ...(manifest.navGroups ?? []).map((g) => g.id)]);
    for (const item of module.nav ?? []) expect(declared.has(item.group)).toBe(true);
    expect((module.nav ?? []).map((i) => i.group)).toEqual(['integrations']);
  });

  it('as permissões das rotas e do menu existem no manifesto', () => {
    const keys = new Set(manifest.permissions.map((p) => `splunk-on-call.${p.resource}:${p.action}`));
    const used = [...(module.routes ?? []), ...(module.nav ?? [])].map((r) => r.permission);
    for (const permission of used) expect(keys.has(permission as string)).toBe(true);
  });
});
