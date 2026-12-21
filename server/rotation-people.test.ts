import { describe, expect, it, vi } from 'vitest';
import type { PluginSql } from '@plantao365/plugin-sdk';
import type { ConfigDto } from './config.js';
import type { IntegrationDeps } from './members.js';
import type { OnCallProvider, PolicyInfo } from './provider/types.js';
import { buildPeoplePlan, peopleSnapshot, type PlanShift, type WeekdayHour } from './rotation-plan.js';
import { ensurePeopleRotation, repointPolicy } from './rotation-people.js';
import { useFakeCore } from './test-core.js';

const NOW = new Date('2026-12-04T16:15:00-03:00');
const sp = (iso: string) => new Date(`${iso}:00-03:00`);

const SHIFTS: PlanShift[] = [
  { startsAt: sp('2026-12-04T18:00'), endsAt: sp('2026-12-05T08:00'), username: 'edjair' },
  { startsAt: sp('2026-12-05T08:00'), endsAt: sp('2026-12-06T08:00'), username: 'fredy' },
];

const DEFAULT_HOURS = (): Map<number, WeekdayHour> =>
  new Map([0, 1, 2, 3, 4, 5, 6].map((d) => [d, d === 0 || d === 6 ? { start: 8, end: 8 } : { start: 18, end: 8 }]));

const config = (over: Partial<ConfigDto> = {}): ConfigDto =>
  ({
    baseUsername: 'base',
    splunkTeamSlug: 'team-a',
    escalationPolicy: 'pol-1',
    rotationSlug: 'rtg-old',
    horizonDays: 30,
    peopleRotation: true,
    ...over,
  }) as ConfigDto;

function setup(opts: { applied?: unknown; policy?: PolicyInfo; shiftCount?: number } = {}) {
  useFakeCore({ teamName: async () => 'SRE Central' });
  const writes: { sql: string; params: unknown[] }[] = [];
  const tx = ((strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join('?');
    if (sql.includes('integration_locks') && sql.includes('returning')) return Promise.resolve([{ team_id: 't1' }]);
    if (sql.includes('select rotation_applied')) return Promise.resolve([{ rotation_applied: opts.applied ?? {} }]);
    if (sql.includes('from shift_settings') || sql.includes('from shift_weekday_times')) return Promise.resolve([]);
    writes.push({ sql, params });
    return Promise.resolve([]);
  }) as unknown as PluginSql;
  const provider = {
    listRotations: vi.fn(async () => [{ slug: 'rtg-old', label: 'antiga', id: 7, shiftCount: opts.shiftCount ?? 4 }]),
    createRotation: vi.fn(async () => 'rtg-new'),
    deleteRotation: vi.fn(async () => undefined),
    getPolicy: vi.fn(
      async (): Promise<PolicyInfo> =>
        opts.policy ?? {
          slug: 'pol-1',
          steps: [
            { timeoutMinutes: 0, entries: [{ type: 'rotation_group', username: null, rotationSlug: 'rtg-old' }] },
            { timeoutMinutes: 10, entries: [{ type: 'user', username: 'fallback' }] },
          ],
        },
    ),
    updatePolicySteps: vi.fn(async () => undefined),
  } as unknown as OnCallProvider;
  const deps = {
    withSchema: (fn: (t: PluginSql) => Promise<unknown>) => Promise.resolve(fn(tx)),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as IntegrationDeps;
  return { deps, provider, writes };
}

describe('repointPolicy', () => {
  it('troca a rotação do passo e preserva o fallback', async () => {
    const { provider } = setup();
    expect(await repointPolicy(provider, 'pol-1', 'rtg-old', 'rtg-new')).toBe(true);
    expect(provider.updatePolicySteps).toHaveBeenCalledWith('pol-1', [
      { timeoutMinutes: 0, usernames: [], rotationSlug: 'rtg-new' },
      { timeoutMinutes: 10, usernames: ['fallback'] },
    ]);
  });

  it('policy sem a rotação anterior (ex.: passo da jornada): não mexe', async () => {
    const { provider } = setup({
      policy: { slug: 'pol-1', steps: [{ timeoutMinutes: 0, entries: [{ type: 'user', username: 'ana' }] }] },
    });
    expect(await repointPolicy(provider, 'pol-1', 'rtg-old', 'rtg-new')).toBe(false);
    expect(provider.updatePolicySteps).not.toHaveBeenCalled();
  });

  it('passo que o plugin não entende (webhook): não mexe', async () => {
    const { provider } = setup({
      policy: {
        slug: 'pol-1',
        steps: [
          { timeoutMinutes: 0, entries: [{ type: 'rotation_group', username: null, rotationSlug: 'rtg-old' }] },
          { timeoutMinutes: 5, entries: [{ type: 'webhook', username: null }] },
        ],
      },
    });
    expect(await repointPolicy(provider, 'pol-1', 'rtg-old', 'rtg-new')).toBe(false);
    expect(provider.updatePolicySteps).not.toHaveBeenCalled();
  });
});

describe('ensurePeopleRotation', () => {
  it('sem retrato de pessoas: cria a nova, religa a policy, guarda o slug e apaga a antiga (nessa ordem)', async () => {
    const { deps, provider, writes } = setup();
    const result = await ensurePeopleRotation(deps, provider, 't1', config(), SHIFTS, NOW);
    expect('plan' in result && result.replaced).toBe(true);
    expect('plan' in result && result.slug).toBe('rtg-new');

    const created = vi.mocked(provider.createRotation).mock.calls[0]![0];
    expect(created.teamSlug).toBe('team-a');
    expect(created.label).toContain('SRE Central');
    expect(created.shifts.some((s) => s.usernames.includes('edjair'))).toBe(true);

    expect(provider.updatePolicySteps).toHaveBeenCalledTimes(1);
    expect(writes.some((w) => w.sql.includes('update team_config set rotation_slug') && w.params[0] === 'rtg-new')).toBe(true);
    expect(provider.deleteRotation).toHaveBeenCalledWith('team-a', expect.objectContaining({ slug: 'rtg-old', id: 7 }));

    const order = [
      vi.mocked(provider.createRotation).mock.invocationCallOrder[0]!,
      vi.mocked(provider.updatePolicySteps).mock.invocationCallOrder[0]!,
      vi.mocked(provider.deleteRotation).mock.invocationCallOrder[0]!,
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('plano igual ao retrato e rotação existente: não faz nada', async () => {
    const plan = buildPeoplePlan({ hours: DEFAULT_HOURS(), shifts: SHIFTS, baseUsername: 'base', now: NOW, horizonDays: 30 });
    const applied = JSON.parse(JSON.stringify(peopleSnapshot(plan, 'base')));
    const { deps, provider } = setup({ applied });
    const result = await ensurePeopleRotation(deps, provider, 't1', config(), SHIFTS, NOW);
    expect('plan' in result && result.replaced).toBe(false);
    expect(provider.createRotation).not.toHaveBeenCalled();
    expect(provider.deleteRotation).not.toHaveBeenCalled();
  });

  it('plantonista mudou: recria', async () => {
    const plan = buildPeoplePlan({ hours: DEFAULT_HOURS(), shifts: SHIFTS, baseUsername: 'base', now: NOW, horizonDays: 30 });
    const applied = JSON.parse(JSON.stringify(peopleSnapshot(plan, 'base')));
    const { deps, provider } = setup({ applied });
    const changed = [{ ...SHIFTS[0]!, username: 'outro' }, SHIFTS[1]!];
    const result = await ensurePeopleRotation(deps, provider, 't1', config(), changed, NOW);
    expect('plan' in result && result.replaced).toBe(true);
    expect(provider.createRotation).toHaveBeenCalledTimes(1);
  });

  it('rotação existente sem turnos: recria mesmo com retrato igual', async () => {
    const plan = buildPeoplePlan({ hours: DEFAULT_HOURS(), shifts: SHIFTS, baseUsername: 'base', now: NOW, horizonDays: 30 });
    const applied = JSON.parse(JSON.stringify(peopleSnapshot(plan, 'base')));
    const { deps, provider } = setup({ applied, shiftCount: 0 });
    await ensurePeopleRotation(deps, provider, 't1', config(), SHIFTS, NOW);
    expect(provider.createRotation).toHaveBeenCalledTimes(1);
  });

  it('primeira rotação (sem slug): cria e não mexe na policy nem apaga nada', async () => {
    const { deps, provider } = setup();
    const result = await ensurePeopleRotation(deps, provider, 't1', config({ rotationSlug: '' }), SHIFTS, NOW);
    expect('plan' in result && result.replaced).toBe(true);
    expect(provider.updatePolicySteps).not.toHaveBeenCalled();
    expect(provider.deleteRotation).not.toHaveBeenCalled();
  });

  it('falha ao apagar a antiga não derruba: fica órfã e o slug novo é mantido', async () => {
    const { deps, provider } = setup();
    vi.mocked(provider.deleteRotation).mockRejectedValueOnce(new Error('recusado'));
    const result = await ensurePeopleRotation(deps, provider, 't1', config(), SHIFTS, NOW);
    expect('plan' in result && result.slug).toBe('rtg-new');
    expect(deps.logger.warn).toHaveBeenCalled();
  });
});
