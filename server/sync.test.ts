import { extraProviderFakes } from './provider/testing.js';
import { randomBytes } from 'node:crypto';
import type { PluginEmail, PluginSql } from '@plantao365/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import { useFakeCore } from './test-core.js';
import { createSecretCipher, parseKeyring } from './crypto.js';
import { ProviderError, type OnCallProvider } from './provider/types.js';
import { adoptable, reconcile, summarizeBatches, syncTeam, type Desired, type Managed, type Shift, type SyncDeps } from './sync.js';

const cipher = createSecretCipher(parseKeyring(`1:${randomBytes(32).toString('base64')}`));
const NOW = new Date('2026-12-02T15:00:00Z'); // 12:00 em São Paulo

const shift = (startIso: string, endIso: string, over: Partial<Shift> = {}): Shift => ({
  startsAt: new Date(startIso),
  endsAt: new Date(endIso),
  userId: 'u-ana',
  userName: 'Ana',
  email: 'ana@x.com',
  ...over,
});
const desired = (s: Shift, username = 'ana'): Desired => ({ shift: s, username });
const managed = (id: string, startIso: string, endIso: string, username = 'ana'): Managed => ({
  publicId: id,
  startsAt: new Date(startIso),
  endsAt: new Date(endIso),
  assignedUsername: username,
});

const FUTURE = shift('2026-12-03T09:00:00Z', '2026-12-03T21:00:00Z');
const NEXT = shift('2026-12-03T21:00:00Z', '2026-12-04T09:00:00Z', { userId: 'u-bia', userName: 'Bia', email: 'bia@x.com' });

describe('reconcile', () => {
  it('cria o que falta, mantém o que já existe e remove o que deixou de valer', () => {
    const plan = reconcile(
      [desired(FUTURE), desired(NEXT, 'bia')],
      [
        managed('keep', '2026-12-03T09:00:00Z', '2026-12-03T21:00:00Z', 'ana'),
        managed('stale', '2026-12-05T09:00:00Z', '2026-12-05T21:00:00Z', 'zé'),
      ],
      NOW,
    );
    expect(plan.keep.map((k) => k.managed.publicId)).toEqual(['keep']);
    expect(plan.create.map((c) => c.username)).toEqual(['bia']);
    expect(plan.remove.map((m) => m.publicId)).toEqual(['stale']);
    expect(plan.tooSoon).toEqual([]);
  });

  it('troca de plantonista no mesmo turno: remove o antigo e cria o novo', () => {
    const plan = reconcile(
      [desired(FUTURE, 'bia')],
      [managed('old', '2026-12-03T09:00:00Z', '2026-12-03T21:00:00Z', 'ana')],
      NOW,
    );
    expect(plan.create).toHaveLength(1);
    expect(plan.remove.map((m) => m.publicId)).toEqual(['old']);
  });

  it('turno em andamento ou a menos de 30 min sem cobertura vira tooSoon, nunca criação', () => {
    const running = shift('2026-12-02T09:00:00Z', '2026-12-02T21:00:00Z');
    const soon = shift('2026-12-02T15:20:00Z', '2026-12-03T03:00:00Z');
    const plan = reconcile([desired(running), desired(soon)], [], NOW);
    expect(plan.create).toEqual([]);
    expect(plan.tooSoon).toHaveLength(2);
  });

  it('turno em andamento já coberto é mantido; override ativo ou passado nunca é removido', () => {
    const running = shift('2026-12-02T09:00:00Z', '2026-12-02T21:00:00Z');
    const plan = reconcile(
      [desired(running)],
      [
        managed('active', '2026-12-02T09:00:00Z', '2026-12-02T21:00:00Z'),
        managed('active-other', '2026-12-02T10:00:00Z', '2026-12-02T20:00:00Z', 'zé'),
      ],
      NOW,
    );
    expect(plan.keep).toHaveLength(1);
    expect(plan.remove).toEqual([]);
  });

  it('ignora turno que já terminou', () => {
    const past = shift('2026-12-01T09:00:00Z', '2026-12-01T21:00:00Z');
    expect(reconcile([desired(past)], [], NOW)).toEqual({ create: [], keep: [], remove: [], tooSoon: [] });
  });

  it('é idempotente: rodar de novo com o resultado anterior não muda nada', () => {
    const first = reconcile([desired(FUTURE), desired(NEXT, 'bia')], [], NOW);
    const created = first.create.map((c, i) =>
      managed(`id${i}`, c.shift.startsAt.toISOString(), c.shift.endsAt.toISOString(), c.username),
    );
    const second = reconcile([desired(FUTURE), desired(NEXT, 'bia')], created, NOW);
    expect(second.create).toEqual([]);
    expect(second.remove).toEqual([]);
    expect(second.keep).toHaveLength(2);
  });
});

const API_ID = 'id-secreto';
const API_KEY = 'key-secreta';
const configRow = (over: Record<string, unknown> = {}) => ({
  team_id: 't1',
  enabled: true,
  handoff_offset_minutes: 0,
  api_url: 'https://api.victorops.com',
  api_id_enc: cipher.encrypt(API_ID, { teamId: 't1', field: 'api_id' }),
  api_key_enc: cipher.encrypt(API_KEY, { teamId: 't1', field: 'api_key' }),
  routing_key_enc: cipher.encrypt('rk', { teamId: 't1', field: 'routing_key' }),
  api_id_hint: '••••cret',
  api_key_hint: '••••reta',
  routing_key_hint: '••••rk',
  escalation_policy: 'pol-abc',
  base_username: 'plantao365-base',
  fallback_user_ids: ['f1'],
  fallback_delay_minutes: 5,
  updated_at: new Date(),
  ...over,
});

interface World {
  config?: ReturnType<typeof configRow>;
  locked?: boolean;
  shifts?: { starts_at: Date; ends_at: Date; user_id: string; name: string; email: string }[];
  hadShifts?: boolean;
  managed?: { public_id: string; starts_at: Date; ends_at: Date; assigned_username: string; base_username?: string }[];
  /** Membros que recebem no horário comercial (policy única). */
  people?: { id: string; name: string; email: string }[];
  peopleFail?: boolean;
}

/** Banco falso: responde por trecho do SQL e registra escritas. */
function fakeWorld(world: World) {
  const writes: { sql: string; params: unknown[] }[] = [];
  const tx = ((strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join('?');
    if (sql.includes('set sync_lock_until = now()') && !sql.includes('sync_requested_at = null')) {
      writes.push({ sql, params }); // renovação (heartbeat) da trava
      return Promise.resolve([]);
    }
    if (sql.includes('set sync_lock_until = now()')) {
      return Promise.resolve(world.locked === false ? [] : [{ team_id: 't1' }]);
    }
    if (sql.includes('integration_locks') && sql.includes('insert into')) return Promise.resolve([{ team_id: 't1' }]);
    if (sql.includes('from sync_runs')) return Promise.resolve([{ had: world.hadShifts !== false }]);
    if (sql.includes('from team_config')) return Promise.resolve(world.config ? [world.config] : []);
    if (sql.includes('from shifts')) return Promise.resolve(world.shifts ?? []);
    if (sql.includes('from managed_overrides') && !sql.includes('delete from')) return Promise.resolve(world.managed ?? []);
    if (sql.includes('from users')) {
      return Promise.resolve([{ id: 'f1', email: 'fallback@x.com', name: 'Fábio' }]);
    }
    if (sql.includes('from teams')) return Promise.resolve([{ name: 'Infra' }]);
    if (sql.includes('from team_parameters')) return Promise.resolve([{ include_pending: false }]);
    if (sql.includes('from team_members')) {
      return world.peopleFail ? Promise.reject(new Error('db fora')) : Promise.resolve(world.people ?? []);
    }
    writes.push({ sql, params });
    if (sql.includes('insert into sync_runs')) return Promise.resolve([{ id: 'run-1' }]);
    return Promise.resolve([]);
  }) as unknown as PluginSql;
  return { tx, writes };
}

function setup(world: World, providerOver: Partial<OnCallProvider> = {}) {
  const { tx, writes } = fakeWorld(world);
  useFakeCore({
    shifts: async () =>
      (world.shifts ?? []).map((r) => ({ startsAt: r.starts_at, endsAt: r.ends_at, userId: r.user_id, userName: r.name, email: r.email })),
    peopleByIds: async (_teamId, ids) => ids.map((id) => (id === 'f1' ? { id, email: 'fallback@x.com', name: 'Fábio' } : { id, email: `${id}@x.com`, name: id })),
    onRotation: async () => (world.peopleFail ? Promise.reject(new Error('db fora')) : (world.people ?? [])),
  });
  const provider: OnCallProvider = {
    healthCheck: vi.fn(async () => undefined),
    findUsernameByEmail: vi.fn(async (email: string) => email.split('@')[0]!),
    createOverride: vi.fn(async () => `ovr-${Math.random().toString(36).slice(2, 8)}`),
    assignOverride: vi.fn(async () => undefined),
    deleteOverride: vi.fn(async () => undefined),
    listTeams: vi.fn(async () => []),
    getPolicy: vi.fn(async () => ({ slug: 'pol-abc', steps: [] })),
    createPolicy: vi.fn(async () => 'pol-new'),
    updatePolicySteps: vi.fn(async () => undefined),
    ...extraProviderFakes(),
    ...providerOver,
  };
  const emails: PluginEmail[] = [];
  const createProvider = vi.fn(() => provider);
  const deps: SyncDeps = {
    withSchema: (fn) => Promise.resolve(fn(tx)),
    enqueueEmail: async (_tx, email) => void emails.push(email),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    cipher,
    createProvider,
    now: () => NOW,
  };
  const row = (s: Shift) => ({ starts_at: s.startsAt, ends_at: s.endsAt, user_id: s.userId, name: s.userName, email: s.email });
  return { deps, provider, writes, emails, createProvider, row };
}

const ROW_ANA = { starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, user_id: 'u-ana', name: 'Ana', email: 'ana@x.com' };

/** Conclusão do registro do histórico (o `update` com o resultado). */
const runWrite = (writes: { sql: string; params: unknown[] }[]) => writes.find((w) => w.sql.includes('update sync_runs') && w.sql.includes('set status = ?'))!;

describe('horizonte além dos 90 dias do Splunk', () => {
  const at = (days: number, hours = 9) => new Date(NOW.getTime() + days * 86_400_000 + (hours - 15) * 3_600_000);
  const rowAt = (days: number) => ({
    starts_at: at(days),
    ends_at: new Date(at(days).getTime() + 12 * 3_600_000),
    user_id: 'u-ana',
    name: 'Ana',
    email: 'ana@x.com',
  });
  const pendingWrite = (writes: { sql: string; params: unknown[] }[]) =>
    writes.find((w) => w.sql.includes('set pending_shifts'))!;

  it('agenda só o que cabe nos 90 dias e deixa o restante pendente, com o momento em que ele entra', async () => {
    const t = setup({ config: configRow({ horizon_days: 180 }), shifts: [rowAt(10), rowAt(89), rowAt(100), rowAt(150)] });
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('success');
    expect(t.provider.createOverride).toHaveBeenCalledTimes(2);
    expect(result.assignments).toHaveLength(2);
    const w = pendingWrite(t.writes);
    expect(w.params[0]).toBe(2);
    expect(w.params[1]).toEqual(new Date(at(100).getTime() - 90 * 86_400_000 + 60_000));
  });

  it('horizonte até 90 dias não deixa nada pendente', async () => {
    const t = setup({ config: configRow({ horizon_days: 90 }), shifts: [rowAt(10), rowAt(100)] });
    await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.createOverride).toHaveBeenCalledTimes(1);
    expect(pendingWrite(t.writes).params).toEqual([0, null, 't1']);
  });

  it('cria do plantão mais próximo para o mais distante', async () => {
    const t = setup({ config: configRow({ horizon_days: 60 }), shifts: [rowAt(40), rowAt(5), rowAt(20)] });
    await syncTeam(t.deps, 't1', 'scheduled');
    const starts = (t.provider.createOverride as ReturnType<typeof vi.fn>).mock.calls.map((c) => (c[0] as { start: string }).start);
    expect(starts).toEqual([...starts].sort());
  });
});

describe('summarizeBatches', () => {
  const from = new Date('2026-12-02T15:00:00Z');
  const r = (days: number, action: 'created' | 'failed' | 'deferred' | 'kept') => ({
    start: new Date(from.getTime() + days * 86_400_000).toISOString(),
    end: new Date(from.getTime() + (days + 1) * 86_400_000).toISOString(),
    userId: 'u',
    userName: 'Ana',
    splunkUsername: 'ana',
    action,
  });

  it('agrupa criações, falhas e adiados por lote e ignora o que foi mantido', () => {
    const out = summarizeBatches([r(1, 'created'), r(20, 'failed'), r(31, 'created'), r(70, 'deferred'), r(5, 'kept')], from, 30);
    expect(out.map((b) => [b.batch, b.created, b.failed, b.deferred])).toEqual([
      [1, 1, 1, 0],
      [2, 1, 0, 0],
      [3, 0, 0, 1],
    ]);
    expect(out[0]).toMatchObject({ from: '2026-12-02', to: '2027-01-01' });
  });

  it('sem nada a criar não há lotes', () => {
    expect(summarizeBatches([r(1, 'kept')], from, 30)).toEqual([]);
  });
});

describe('syncTeam', () => {
  it('cria overrides do usuário base atribuídos ao plantonista e grava o histórico', async () => {
    const t = setup({ config: configRow(), shifts: [FUTURE, NEXT].map((s) => ({ ...t0(s) })) });
    function t0(s: Shift) {
      return { starts_at: s.startsAt, ends_at: s.endsAt, user_id: s.userId, name: s.userName, email: s.email };
    }
    const result = await syncTeam(t.deps, 't1', 'scheduled');

    expect(result.status).toBe('success');
    expect(result.changed).toBe(true);
    expect(t.provider.createOverride).toHaveBeenCalledTimes(2);
    expect(t.provider.createOverride).toHaveBeenCalledWith({
      username: 'plantao365-base',
      start: '2026-12-03T09:00:00.000Z',
      end: '2026-12-03T21:00:00.000Z',
    });
    expect(t.provider.assignOverride).toHaveBeenCalledWith(expect.any(String), 'pol-abc', 'ana');
    expect(t.provider.assignOverride).toHaveBeenCalledWith(expect.any(String), 'pol-abc', 'bia');
    expect(t.writes.filter((w) => w.sql.includes('insert into managed_overrides'))).toHaveLength(2);
    expect(result.assignments.map((a) => a.action)).toEqual(['created', 'created']);
    // credenciais decifradas só para o provider, nunca no histórico
    expect(t.createProvider).toHaveBeenCalledWith({ baseUrl: 'https://api.victorops.com', apiId: API_ID, apiKey: API_KEY });
    expect(JSON.stringify(runWrite(t.writes).params)).not.toContain(API_KEY);
    // libera a trava ao final
    expect(t.writes.some((w) => w.sql.includes('set sync_lock_until = null'))).toBe(true);
  });

  it('registra o início como "em andamento" antes de falar com o Splunk e conclui o mesmo registro no fim', async () => {
    const order: string[] = [];
    const t = setup(
      { config: configRow(), shifts: [ROW_ANA] },
      {
        healthCheck: vi.fn(async () => {
          order.push('splunk');
        }),
      },
    );
    const result = await syncTeam(t.deps, 't1', 'manual');
    const start = t.writes.find((w) => w.sql.includes('insert into sync_runs'))!;
    expect(start.sql).toContain("'running'");
    expect(start.params).toContain('manual');
    expect(start.sql).toContain('requested_at');
    expect(t.writes.indexOf(start)).toBeLessThan(t.writes.indexOf(runWrite(t.writes)));
    expect(runWrite(t.writes).params).toContain('run-1');
    expect(result.id).toBe('run-1');
    expect(result.status).toBe('success');
    // execuções que caíram sem terminar são encerradas como falha
    expect(t.writes.some((w) => w.sql.includes("status = 'running'") && w.sql.includes("set status = 'failed'"))).toBe(true);
  });

  it('rotação desatualizada que não pôde ser recriada não derruba a sincronização dos plantões', async () => {
    const applied = { windows: [{ days: ['m'], start: '19:00', end: '08:00' }], baseUsername: 'plantao365-base' };
    const t = setup({
      config: configRow({ rotation_slug: 'rtg-1', splunk_team_slug: 'team-1', rotation_applied: applied }),
      shifts: [ROW_ANA],
    });
    const result = await syncTeam(t.deps, 't1', 'schedule-impact');
    expect(result.status).toBe('success');
    expect(t.provider.createOverride).toHaveBeenCalledTimes(1);
    expect(t.deps.logger.warn).toHaveBeenCalledWith(expect.anything(), 'Rotação desatualizada não recriada');
  });

  it('trava ocupada: não cria registro de histórico', async () => {
    const t = setup({ config: configRow(), locked: false });
    expect((await syncTeam(t.deps, 't1', 'scheduled')).status).toBe('skipped');
    expect(t.writes.some((w) => w.sql.includes('insert into sync_runs'))).toBe(false);
  });

  it('sem mudança quando já está tudo criado (idempotente)', async () => {
    const t = setup({
      config: configRow(),
      shifts: [{ starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, user_id: 'u-ana', name: 'Ana', email: 'ana@x.com' }],
      managed: [{ public_id: 'ovr-1', starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, assigned_username: 'ana' }],
    });
    const result = await syncTeam(t.deps, 't1', 'manual');
    expect(result.status).toBe('success');
    expect(result.changed).toBe(false);
    expect(t.provider.createOverride).not.toHaveBeenCalled();
    expect(result.assignments.map((a) => a.action)).toEqual(['kept']);
  });

  it('remove override que deixou de valer', async () => {
    const t = setup({
      config: configRow(),
      shifts: [{ starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, user_id: 'u-ana', name: 'Ana', email: 'ana@x.com' }],
      managed: [
        { public_id: 'ovr-1', starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, assigned_username: 'ana' },
        { public_id: 'ovr-old', starts_at: new Date('2026-12-03T22:00:00Z'), ends_at: new Date('2026-12-04T08:00:00Z'), assigned_username: 'zé' },
      ],
    });
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.deleteOverride).toHaveBeenCalledWith('ovr-old');
    expect(t.writes.some((w) => w.sql.includes('delete from managed_overrides'))).toBe(true);
    expect(result.assignments.map((a) => a.action).sort()).toEqual(['kept', 'removed']);
  });

  const FALLBACK_SHIFT = { starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, user_id: 'f1', name: 'Fábio', email: 'fallback@x.com' };

  it('fallback de plantão: cria override do fallback trocando-o pelo gestor', async () => {
    const t = setup({
      config: configRow({ fallback_on_duty_strategy: 'manager', fallback_manager_id: 'g1' }),
      shifts: [FALLBACK_SHIFT],
    });
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('success');
    expect(t.provider.createOverride).toHaveBeenCalledTimes(2);
    expect(t.provider.createOverride).toHaveBeenCalledWith(expect.objectContaining({ username: 'fallback' }));
    expect(t.provider.assignOverride).toHaveBeenCalledWith(expect.any(String), 'pol-abc', 'g1');
  });

  it('fallback único de plantão e sem gestor: turno marcado como sem substituto (parcial)', async () => {
    const t = setup({ config: configRow(), shifts: [FALLBACK_SHIFT, { ...ROW_ANA, starts_at: NEXT.startsAt, ends_at: NEXT.endsAt }] });
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('partial');
    expect(result.assignments.find((a) => a.action === 'skipped')?.error).toContain('sem substituto');
    expect(t.provider.createOverride).toHaveBeenCalledTimes(2);
  });

  it('usuário sem conta no Splunk: parcial, avisa o fallback e não cria nada para ele', async () => {
    const t = setup(
      {
        config: configRow(),
        shifts: [
          { starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, user_id: 'u-ana', name: 'Ana', email: 'ana@x.com' },
          { starts_at: NEXT.startsAt, ends_at: NEXT.endsAt, user_id: 'u-bia', name: 'Bia', email: 'bia@x.com' },
        ],
      },
      { findUsernameByEmail: vi.fn(async (e: string) => (e === 'bia@x.com' ? null : 'ana')) },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('partial');
    expect(result.fallbackApplied).toBe(true);
    expect(t.provider.createOverride).toHaveBeenCalledTimes(1);
    expect(result.assignments.find((a) => a.userName === 'Bia')).toMatchObject({ action: 'failed' });
    expect(t.emails).toHaveLength(1);
    expect(t.emails[0]).toMatchObject({ to: 'fallback@x.com' });
    expect(t.emails[0]!.dedupeKey).toContain('sync-problem:t1:');
  });

  it('falha ao atribuir desfaz o override criado (sem órfão no Splunk)', async () => {
    const t = setup(
      { config: configRow(), shifts: [{ starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, user_id: 'u-ana', name: 'Ana', email: 'ana@x.com' }] },
      {
        createOverride: vi.fn(async () => 'ovr-9'),
        assignOverride: vi.fn(async () => {
          throw new ProviderError('invalid', 'Splunk recusou o pedido.', 422);
        }),
      },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.deleteOverride).toHaveBeenCalledWith('ovr-9');
    expect(t.writes.some((w) => w.sql.includes('insert into managed_overrides'))).toBe(false);
    expect(result.status).toBe('failed');
  });

  it('5xx só na atribuição falha o item com o usuário e segue para o próximo turno', async () => {
    const t = setup(
      {
        config: configRow(),
        shifts: [
          { starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, user_id: 'u-ana', name: 'Ana', email: 'ana@x.com' },
          { starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, user_id: 'u-bia', name: 'Bia', email: 'bia@x.com' },
        ],
      },
      {
        createOverride: vi.fn(async () => 'ovr-9'),
        assignOverride: vi.fn(async (_id: string, _policy: string, username: string) => {
          if (username === 'ana') throw new ProviderError('unavailable', 'Splunk indisponível (HTTP 500 em PUT /x).', 500);
        }),
      },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.deleteOverride).toHaveBeenCalledWith('ovr-9');
    expect(t.provider.createOverride).toHaveBeenCalledTimes(2);
    expect(result.assignments.find((a) => a.userName === 'Ana')).toMatchObject({
      action: 'failed',
      error: expect.stringContaining('ana'),
    });
    expect(result.assignments.find((a) => a.userName === 'Bia')).toMatchObject({ action: 'created' });
    expect(result.status).toBe('partial');
  });

  it('erro de credencial: falha, nada é criado, a trava é solta e o fallback é avisado', async () => {
    const t = setup(
      { config: configRow(), shifts: [{ starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, user_id: 'u-ana', name: 'Ana', email: 'ana@x.com' }] },
      {
        healthCheck: vi.fn(async () => {
          throw new ProviderError('auth', 'Splunk recusou o API ID ou a API key.', 401);
        }),
      },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('failed');
    expect(result.message).toContain('API ID');
    expect(runWrite(t.writes).params).toContain('auth');
    expect(t.provider.createOverride).not.toHaveBeenCalled();
    expect(t.writes.some((w) => w.sql.includes('set sync_lock_until = null'))).toBe(true);
    expect(result.fallbackApplied).toBe(true);
  });

  it('erro de sistema no meio (429) interrompe e registra falha', async () => {
    const t = setup(
      {
        config: configRow(),
        shifts: [FUTURE, NEXT].map((s) => ({ starts_at: s.startsAt, ends_at: s.endsAt, user_id: s.userId, name: s.userName, email: s.email })),
      },
      {
        createOverride: vi.fn(async () => {
          throw new ProviderError('rate_limited', 'limite', 429);
        }),
      },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('failed');
    expect(t.provider.createOverride).toHaveBeenCalledTimes(1);
  });

  it('troca antes do início: início e fim do override andam juntos pelo deslocamento', async () => {
    const rows = [FUTURE, NEXT].map((s) => ({ starts_at: s.startsAt, ends_at: s.endsAt, user_id: s.userId, name: s.userName, email: s.email }));
    const t = setup({ config: configRow({ handoff_offset_minutes: -15 }), shifts: rows });
    const result = await syncTeam(t.deps, 't1', 'scheduled');

    expect(result.status).toBe('success');
    expect(t.provider.createOverride).toHaveBeenNthCalledWith(1, {
      username: 'plantao365-base',
      start: '2026-12-03T08:45:00.000Z',
      end: '2026-12-03T20:45:00.000Z',
    });
    // o turno seguinte começa onde o anterior termina: sem lacuna nem sobreposição
    expect(t.provider.createOverride).toHaveBeenNthCalledWith(2, {
      username: 'plantao365-base',
      start: '2026-12-03T20:45:00.000Z',
      end: '2026-12-04T08:45:00.000Z',
    });
  });

  it('troca depois do início desloca o override para frente', async () => {
    const rows = [{ starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, user_id: 'u-ana', name: 'Ana', email: 'ana@x.com' }];
    const t = setup({ config: configRow({ handoff_offset_minutes: 30 }), shifts: rows });
    await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.createOverride).toHaveBeenCalledWith({
      username: 'plantao365-base',
      start: '2026-12-03T09:30:00.000Z',
      end: '2026-12-03T21:30:00.000Z',
    });
  });

  it('turno que só entra na janela depois do deslocamento é ignorado quando já acabou', async () => {
    // turno terminou 10 min antes de agora; com +60 min de deslocamento ainda estaria valendo
    const ended = { starts_at: new Date('2026-12-03T00:00:00Z'), ends_at: new Date('2026-12-02T14:50:00Z'), user_id: 'u-ana', name: 'Ana', email: 'ana@x.com' };
    const early = { ...ended, starts_at: new Date('2026-12-02T02:50:00Z') };
    const t = setup({ config: configRow({ handoff_offset_minutes: -30 }), shifts: [early] });
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.createOverride).not.toHaveBeenCalled();
    expect(result.status).toBe('skipped');
  });

  it('falha numa execução por evento pede nova tentativa em ~1 hora; por releitura periódica não', async () => {
    const failing = {
      healthCheck: vi.fn(async () => {
        throw new ProviderError('unavailable', 'fora', 503);
      }),
    };
    const shifts = [ROW_ANA];

    const ev = setup({ config: configRow(), shifts }, failing);
    await syncTeam(ev.deps, 't1', 'schedule-impact');
    expect(ev.writes.some((w) => w.sql.includes("sync_requested_at = now() + interval '58 minutes'"))).toBe(true);

    const cad = setup({ config: configRow(), shifts }, failing);
    await syncTeam(cad.deps, 't1', 'scheduled');
    expect(cad.writes.some((w) => w.sql.includes('58 minutes'))).toBe(false);
  });

  it('sucesso numa execução por evento não pede nova tentativa', async () => {
    const t = setup({ config: configRow(), shifts: [ROW_ANA] });
    await syncTeam(t.deps, 't1', 'schedule-impact');
    expect(t.writes.some((w) => w.sql.includes('58 minutes'))).toBe(false);
  });

  it('sem fallback configurado não envia e-mail', async () => {
    const t = setup(
      { config: configRow({ fallback_user_ids: [] }), shifts: [{ starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, user_id: 'u-ana', name: 'Ana', email: 'ana@x.com' }] },
      { healthCheck: vi.fn(async () => { throw new ProviderError('unavailable', 'fora', 503); }) },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.fallbackApplied).toBe(false);
    expect(t.emails).toEqual([]);
  });

  it('sem turnos publicados no período: skipped e cobertura esvaziada (passo 1 só com o fallback)', async () => {
    const t = setup({ config: configRow(), shifts: [] });
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('skipped');
    expect(result.message).toContain('Nenhum turno publicado no período.');
    expect(result.message).toContain('Cobertura do Splunk esvaziada');
    expect(t.provider.updatePolicySteps).toHaveBeenCalledWith('pol-abc', [{ timeoutMinutes: 0, usernames: ['fallback'] }]);
    expect(t.writes.some((w) => w.sql.includes('coverage_released = true'))).toBe(true);
  });

  it('equipe que nunca teve turno processado: não esvazia a policy', async () => {
    const t = setup({ config: configRow(), shifts: [], hadShifts: false });
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.message).toBe('Nenhum turno publicado no período.');
    expect(t.provider.updatePolicySteps).not.toHaveBeenCalled();
    expect(t.writes.some((w) => w.sql.includes('coverage_released = true'))).toBe(false);
  });

  it('sem turnos e já esvaziada antes: não mexe na policy de novo', async () => {
    const t = setup({ config: configRow({ coverage_released: true }), shifts: [] });
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.message).toBe('Nenhum turno publicado no período.');
    expect(t.provider.updatePolicySteps).not.toHaveBeenCalled();
  });

  it('sem turnos e sem fallback: mantém a cobertura para a policy não ficar sem ninguém', async () => {
    const t = setup({ config: configRow({ fallback_user_ids: [] }), shifts: [] });
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.message).toContain('Cobertura mantida');
    expect(t.provider.updatePolicySteps).not.toHaveBeenCalled();
  });

  it('esvaziar apaga a rotation do plugin depois de trocar os passos', async () => {
    const order: string[] = [];
    const t = setup(
      { config: configRow({ rotation_slug: 'rtg-1', splunk_team_slug: 'team-1' }), shifts: [] },
      {
        updatePolicySteps: vi.fn(async () => void order.push('steps')),
        listRotations: vi.fn(async () => [{ slug: 'rtg-1', label: 'Plantão365 - Infra', id: 7 }]),
        deleteRotation: vi.fn(async () => void order.push('rotation')),
      },
    );
    await syncTeam(t.deps, 't1', 'scheduled');
    expect(order).toEqual(['steps', 'rotation']);
    expect(t.provider.deleteRotation).toHaveBeenCalledWith('team-1', { slug: 'rtg-1', label: 'Plantão365 - Infra', id: 7 });
    expect(t.writes.some((w) => w.sql.includes("rotation_slug = ''"))).toBe(true);
  });

  it('Splunk recusa apagar a rotation: esvaziar segue valendo, rotation fica órfã e o slug é mantido', async () => {
    const t = setup(
      { config: configRow({ rotation_slug: 'rtg-1', splunk_team_slug: 'team-1' }), shifts: [] },
      {
        listRotations: vi.fn(async () => [{ slug: 'rtg-1', label: 'Plantão365 - Infra' }]),
        deleteRotation: vi.fn(async () => {
          throw new ProviderError('invalid', 'Cannot parse parameter id as Int', 400);
        }),
      },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('skipped');
    expect(result.message).toContain('Cobertura do Splunk esvaziada');
    expect(t.writes.some((w) => w.sql.includes('coverage_released = true'))).toBe(true);
    expect(t.writes.some((w) => w.sql.includes("rotation_slug = ''"))).toBe(false);
  });

  it('já esvaziada com rotation órfã: tenta apagar a rotation de novo sem mexer na policy', async () => {
    const t = setup(
      { config: configRow({ coverage_released: true, rotation_slug: 'rtg-1', splunk_team_slug: 'team-1' }), shifts: [] },
      { listRotations: vi.fn(async () => [{ slug: 'rtg-1', label: 'Plantão365 - Infra', id: 167883 }]) },
    );
    await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.deleteRotation).toHaveBeenCalledWith('team-1', { slug: 'rtg-1', label: 'Plantão365 - Infra', id: 167883 });
    expect(t.provider.updatePolicySteps).not.toHaveBeenCalled();
    expect(t.writes.some((w) => w.sql.includes("rotation_slug = ''"))).toBe(true);
  });

  it('política com passos que o plugin não criou: não esvazia', async () => {
    const t = setup(
      { config: configRow(), shifts: [] },
      { getPolicy: vi.fn(async () => ({ slug: 'pol-abc', steps: [{ timeoutMinutes: 0, entries: [{ type: 'webhook', username: null }] }] })) },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.message).toContain('passos que o plugin não criou');
    expect(t.provider.updatePolicySteps).not.toHaveBeenCalled();
  });

  it('voltou a haver escala depois de esvaziar: reaplica a policy (recria rotation e usuário base)', async () => {
    const t = setup({ config: configRow({ coverage_released: true, splunk_team_slug: 'team-1' }), shifts: [ROW_ANA] });
    await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.updatePolicySteps).toHaveBeenCalledWith(
      'pol-abc',
      expect.arrayContaining([expect.objectContaining({ usernames: ['plantao365-base'] })]),
    );
    expect(t.writes.some((w) => w.sql.includes('coverage_released = false'))).toBe(true);
  });

  it('equipe com sincronização em andamento ou desativada não chama o Splunk', async () => {
    const busy = setup({ config: configRow(), locked: false });
    expect((await syncTeam(busy.deps, 't1', 'scheduled')).status).toBe('skipped');
    expect(busy.createProvider).not.toHaveBeenCalled();

    const off = setup({ config: configRow({ enabled: false }) });
    expect((await syncTeam(off.deps, 't1', 'manual')).status).toBe('skipped');
    expect(off.createProvider).not.toHaveBeenCalled();
    expect(off.writes.some((w) => w.sql.includes('set sync_lock_until = null'))).toBe(true);
  });
});

describe('idempotência do sync', () => {
  const remote = (id: string, over: Record<string, unknown> = {}) => ({
    publicId: id,
    username: 'plantao365-base',
    start: FUTURE.startsAt.toISOString(),
    end: FUTURE.endsAt.toISOString(),
    assignments: [{ policySlug: 'pol-abc', username: 'ana' }],
    ...over,
  });

  it('adoptable: só adota o que bate com base, policy, janela e plantonista pedidos', () => {
    const d = [desired(FUTURE)];
    expect(adoptable([remote('o1')], [], d, 'plantao365-base', 'pol-abc').map((m) => m.publicId)).toEqual(['o1']);
    expect(adoptable([remote('o1')], [managed('o1', FUTURE.startsAt.toISOString(), FUTURE.endsAt.toISOString())], d, 'plantao365-base', 'pol-abc')).toEqual([]);
    expect(adoptable([remote('o2', { username: 'outro' })], [], d, 'plantao365-base', 'pol-abc')).toEqual([]);
    expect(adoptable([remote('o3', { assignments: [{ policySlug: 'outra', username: 'ana' }] })], [], d, 'plantao365-base', 'pol-abc')).toEqual([]);
    expect(adoptable([remote('o4', { assignments: [{ policySlug: 'pol-abc', username: 'bia' }] })], [], d, 'plantao365-base', 'pol-abc')).toEqual([]);
  });

  it('override órfão no Splunk (queda antes de gravar): adota, não recria', async () => {
    const t = setup(
      { config: configRow(), shifts: [ROW_ANA] },
      { listOverrides: vi.fn(async () => [remote('ovr-orfao')]) },
    );
    const result = await syncTeam(t.deps, 't1', 'manual');
    expect(t.provider.createOverride).not.toHaveBeenCalled();
    expect(t.writes.some((w) => w.sql.includes('insert into managed_overrides') && w.params.includes('ovr-orfao'))).toBe(true);
    expect(result.assignments.map((a) => a.action)).toEqual(['kept']);
  });

  it('duplicata idêntica no Splunk: mantém uma e remove a outra', async () => {
    const t = setup(
      { config: configRow(), shifts: [ROW_ANA] },
      { listOverrides: vi.fn(async () => [remote('ovr-a'), remote('ovr-b')]) },
    );
    await syncTeam(t.deps, 't1', 'manual');
    expect(t.provider.createOverride).not.toHaveBeenCalled();
    expect(t.provider.deleteOverride).toHaveBeenCalledTimes(1);
    expect(t.provider.deleteOverride).toHaveBeenCalledWith('ovr-b');
  });
});

describe('orçamento de tempo e heartbeat', () => {
  const rows = [FUTURE, NEXT].map((s) => ({ starts_at: s.startsAt, ends_at: s.endsAt, user_id: s.userId, name: s.userName, email: s.email }));

  /** Cada override criado "demora" `minutes`: o relógio do sync anda junto. */
  function slow(minutes: number) {
    let clock = NOW.getTime();
    const t = setup(
      { config: configRow(), shifts: rows },
      { createOverride: vi.fn(async () => { clock += minutes * 60_000; return `ovr-${clock}`; }) },
    );
    t.deps.now = () => new Date(clock);
    return t;
  }

  it('estourou o tempo: o resto fica adiado, não é falha, e pede nova execução', async () => {
    const t = slow(11);
    const result = await syncTeam(t.deps, 't1', 'manual');
    expect(result.assignments.map((a) => a.action)).toEqual(['created', 'deferred']);
    expect(result.status).toBe('success');
    expect(result.message).toContain('adiado');
    expect(result.fallbackApplied).toBe(false);
    expect(t.emails).toHaveLength(0);
    expect(t.provider.createOverride).toHaveBeenCalledTimes(1);
    expect(t.writes.some((w) => w.sql.includes('sync_requested_at = now()'))).toBe(true);
  });

  it('dentro do orçamento mas além de 5 min: renova a trava e conclui tudo', async () => {
    const t = slow(6);
    const result = await syncTeam(t.deps, 't1', 'manual');
    expect(result.assignments.map((a) => a.action)).toEqual(['created', 'created']);
    expect(t.writes.some((w) => w.sql.includes('set sync_lock_until = now()'))).toBe(true);
    expect(t.writes.some((w) => w.sql.includes('sync_requested_at = now()'))).toBe(false);
  });

  it('circuito aberto é falha sistêmica: aborta e registra, como uma indisponibilidade', async () => {
    const t = setup(
      { config: configRow(), shifts: rows },
      { healthCheck: vi.fn(async () => { throw new ProviderError('circuit_open', 'pausado', undefined); }) },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('failed');
    expect(result.message).toBe('pausado');
  });
});

describe('poda de deriva e métricas', () => {
  const old = new Date(NOW.getTime() - 60 * 60_000);
  const young = new Date(NOW.getTime() - 60_000);
  const mrow = (createdAt: Date) => ({
    public_id: 'ovr-sumiu', starts_at: FUTURE.startsAt, ends_at: FUTURE.endsAt, assigned_username: 'ana', created_at: createdAt,
  });

  it('override que sumiu do Splunk (apagado à mão): esquece o registro e recria', async () => {
    const t = setup({ config: configRow(), shifts: [ROW_ANA], managed: [mrow(old)] });
    const result = await syncTeam(t.deps, 't1', 'manual');
    expect(t.writes.some((w) => w.sql.includes('delete from managed_overrides') && w.params.includes('ovr-sumiu'))).toBe(true);
    expect(t.provider.createOverride).toHaveBeenCalledTimes(1);
    expect(result.assignments.map((a) => a.action)).toEqual(['created']);
  });

  it('registro recém-criado ausente da listagem (defasada) não é podado', async () => {
    const t = setup({ config: configRow(), shifts: [ROW_ANA], managed: [mrow(young)] });
    await syncTeam(t.deps, 't1', 'manual');
    expect(t.provider.createOverride).not.toHaveBeenCalled();
    expect(t.writes.some((w) => w.sql.includes('delete from managed_overrides'))).toBe(false);
  });

  it('log final leva correlationId, duração, contagens e contadores do provider', async () => {
    const stats = { calls: 4, retries: 1, rateLimited: 0, serverErrors: 1, networkErrors: 0, totalMs: 900 };
    const t = setup({ config: configRow(), shifts: [ROW_ANA] }, { stats: () => stats });
    await syncTeam(t.deps, 't1', 'manual');
    expect(t.deps.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: 't1', correlationId: expect.any(String), created: 1, durationMs: 0, splunk: stats }),
      'Sincronização com o Splunk concluída',
    );
  });
});
describe('syncTeam com rotação das pessoas', () => {
  const REGULAR = shift('2026-12-03T21:00:00Z', '2026-12-04T11:00:00Z'); // quinta 18h às 8h, janela padrão
  const EXCEPTION = shift('2026-12-04T15:00:00Z', '2026-12-05T11:00:00Z'); // sexta 12h: exceção de data
  const rowOf = (s: Shift) => ({ starts_at: s.startsAt, ends_at: s.endsAt, user_id: s.userId, name: s.userName, email: s.email });
  const peopleConfig = () => configRow({ people_rotation: true, splunk_team_slug: 'team-a', rotation_slug: 'rtg-old' });

  it('plantão regular vai na rotação; só o que foge da janela vira override', async () => {
    const t = setup({ config: peopleConfig(), shifts: [REGULAR, EXCEPTION].map(rowOf) });
    const result = await syncTeam(t.deps, 't1', 'scheduled');

    expect(t.provider.createRotation).toHaveBeenCalledTimes(1);
    expect(t.provider.createOverride).toHaveBeenCalledTimes(1);
    expect(t.provider.createOverride).toHaveBeenCalledWith({
      username: 'plantao365-base',
      start: '2026-12-04T15:00:00.000Z',
      end: '2026-12-05T11:00:00.000Z',
    });
    expect(result.assignments.map((a) => a.action).sort()).toEqual(['created', 'kept']);
    expect(result.changed).toBe(true);
  });

  it('sem a opção ligada, todo plantão vira override e a rotação de pessoas não é criada', async () => {
    const t = setup({ config: configRow(), shifts: [REGULAR, EXCEPTION].map(rowOf) });
    await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.createRotation).not.toHaveBeenCalled();
    expect(t.provider.createOverride).toHaveBeenCalledTimes(2);
  });

  it('falha ao criar a rotação de pessoas: overrides cobrem todos os plantões', async () => {
    const t = setup(
      { config: peopleConfig(), shifts: [REGULAR, EXCEPTION].map(rowOf) },
      { createRotation: vi.fn(async () => { throw new ProviderError('invalid', 'recusado', 400); }) },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.createOverride).toHaveBeenCalledTimes(2);
    expect(result.status).toBe('success');
  });
});

describe('syncTeam com policy única', () => {
  const EXCEPTION = shift('2026-12-04T15:00:00Z', '2026-12-05T11:00:00Z'); // sexta 12h às 8h de sábado, plantonista ana
  const rowOf = (s: Shift) => ({ starts_at: s.startsAt, ends_at: s.endsAt, user_id: s.userId, name: s.userName, email: s.email });
  const unifiedConfig = () =>
    configRow({ people_rotation: true, unified_policy: true, splunk_team_slug: 'team-a', rotation_slug: 'rtg-old' });
  const PEOPLE = [
    { id: 'u-bia', name: 'Bia', email: 'bia@x.com' },
    { id: 'u-cris', name: 'Cris', email: 'cris@x.com' },
  ];
  const linkedPolicy = {
    getPolicy: vi.fn(async () => ({
      slug: 'pol-abc',
      steps: [{ timeoutMinutes: 0, entries: [{ type: 'rotation_group' as const, username: null, rotationSlug: 'rtg-novo' }] }],
    })),
  };
  const MEMBER_WINDOW = { start: '2026-12-04T15:00:00.000Z', end: '2026-12-04T21:00:00.000Z' };

  it('membros entram na rotação e a exceção no horário comercial vira override sobre cada membro', async () => {
    const t = setup({ config: unifiedConfig(), shifts: [rowOf(EXCEPTION)], people: PEOPLE }, linkedPolicy);
    const result = await syncTeam(t.deps, 't1', 'scheduled');

    const rotation = vi.mocked(t.provider.createRotation).mock.calls[0]![0];
    expect(rotation.shifts.filter((s) => s.label.startsWith('Comercial')).map((s) => s.usernames)).toEqual([['bia'], ['cris']]);
    expect(t.provider.createOverride).toHaveBeenCalledWith({ username: 'bia', ...MEMBER_WINDOW });
    expect(t.provider.createOverride).toHaveBeenCalledWith({ username: 'cris', ...MEMBER_WINDOW });
    expect(t.provider.createOverride).toHaveBeenCalledWith(expect.objectContaining({ username: 'plantao365-base' }));
    expect(result.status).toBe('success');
  });

  it('idempotente: overrides de membro já criados são mantidos, nada é recriado nem apagado', async () => {
    const t = setup(
      {
        config: unifiedConfig(),
        shifts: [rowOf(EXCEPTION)],
        people: PEOPLE,
        managed: [
          { public_id: 'o-bia', starts_at: new Date(MEMBER_WINDOW.start), ends_at: new Date(MEMBER_WINDOW.end), assigned_username: 'ana', base_username: 'bia' },
          { public_id: 'o-cris', starts_at: new Date(MEMBER_WINDOW.start), ends_at: new Date(MEMBER_WINDOW.end), assigned_username: 'ana', base_username: 'cris' },
          { public_id: 'o-base', starts_at: EXCEPTION.startsAt, ends_at: EXCEPTION.endsAt, assigned_username: 'ana', base_username: 'plantao365-base' },
        ],
      },
      linkedPolicy,
    );
    await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.createOverride).not.toHaveBeenCalled();
    expect(t.provider.deleteOverride).not.toHaveBeenCalled();
  });

  it('apaga a policy do horário comercial que sobrou (e não mexe nela de novo depois de apagada)', async () => {
    const withBusiness = () => ({ ...unifiedConfig(), business_policy: 'pol-comercial', business_hours_enabled: false });
    const t = setup({ config: withBusiness(), shifts: [rowOf(EXCEPTION)], people: PEOPLE }, linkedPolicy);
    await syncTeam(t.deps, 't1', 'scheduled');
    expect(t.provider.deletePolicy).toHaveBeenCalledWith('pol-comercial');

    const again = setup({ config: unifiedConfig(), shifts: [rowOf(EXCEPTION)], people: PEOPLE }, linkedPolicy);
    await syncTeam(again.deps, 't1', 'scheduled');
    expect(again.provider.deletePolicy).not.toHaveBeenCalled();
  });

  it('falha ao carregar os membros: a execução falha e nada muda no Splunk', async () => {
    const t = setup({ config: unifiedConfig(), shifts: [rowOf(EXCEPTION)], peopleFail: true }, linkedPolicy);
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('failed');
    expect(t.provider.createRotation).not.toHaveBeenCalled();
    expect(t.provider.createOverride).not.toHaveBeenCalled();
    expect(t.provider.deleteOverride).not.toHaveBeenCalled();
  });

  it('falha ao criar a rotação: não apaga overrides de membro já criados', async () => {
    const t = setup(
      {
        config: unifiedConfig(),
        shifts: [rowOf(EXCEPTION)],
        people: PEOPLE,
        managed: [
          { public_id: 'o-bia', starts_at: new Date(MEMBER_WINDOW.start), ends_at: new Date(MEMBER_WINDOW.end), assigned_username: 'ana', base_username: 'bia' },
        ],
      },
      { ...linkedPolicy, createRotation: vi.fn(async () => { throw new ProviderError('invalid', 'recusado', 400); }) },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('failed');
    expect(t.provider.deleteOverride).not.toHaveBeenCalled();
  });

  it('policy que o plugin não consegue religar: falha com mensagem clara, sem alterar a policy', async () => {
    const t = setup(
      { config: unifiedConfig(), shifts: [rowOf(EXCEPTION)], people: PEOPLE },
      {
        getPolicy: vi.fn(async () => ({
          slug: 'pol-abc',
          steps: [{ timeoutMinutes: 0, entries: [{ type: 'webhook' as const, username: null }] }],
        })),
      },
    );
    const result = await syncTeam(t.deps, 't1', 'scheduled');
    expect(result.status).toBe('failed');
    expect(result.message).toContain('Policy não religada');
    expect(t.provider.updatePolicySteps).not.toHaveBeenCalled();
    expect(t.provider.createOverride).not.toHaveBeenCalled();
  });
});
