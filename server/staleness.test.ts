import { randomBytes } from 'node:crypto';
import type { PluginEmail, PluginSql } from '@plantao365/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import { createSecretCipher, parseKeyring } from './crypto.js';
import { useFakeCore } from './test-core.js';
import { alertStaleTeams, isStale, STALE_AFTER_MS, uncoveredShifts } from './staleness.js';
import type { Managed, Shift, SyncDeps } from './sync.js';

const cipher = createSecretCipher(parseKeyring(`1:${randomBytes(32).toString('base64')}`));
const NOW = new Date('2026-12-02T15:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000);

describe('isStale com frequência da equipe', () => {
  it('intervalo longo de releitura sobe o limite para o dobro do intervalo', () => {
    const long = { refreshEnabled: true, refreshIntervalMinutes: 1440 };
    expect(isStale(NOW, hoursAgo(40), hoursAgo(100), long)).toBe(false);
    expect(isStale(NOW, hoursAgo(49), hoursAgo(100), long)).toBe(true);
  });
  it('intervalo curto mantém o mínimo de 12 horas', () => {
    const short = { refreshEnabled: true, refreshIntervalMinutes: 15 };
    expect(isStale(NOW, hoursAgo(11), hoursAgo(100), short)).toBe(false);
    expect(isStale(NOW, hoursAgo(13), hoursAgo(100), short)).toBe(true);
  });
  it('releitura desligada: não há alerta de defasagem', () => {
    expect(isStale(NOW, hoursAgo(500), hoursAgo(600), { refreshEnabled: false, refreshIntervalMinutes: 360 })).toBe(false);
  });
});

describe('isStale', () => {
  it('passou de 12 h desde o último sucesso', () => {
    expect(isStale(NOW, hoursAgo(11), hoursAgo(100))).toBe(false);
    expect(isStale(NOW, new Date(NOW.getTime() - STALE_AFTER_MS - 1), hoursAgo(100))).toBe(true);
  });
  it('sem nenhum sucesso conta desde que a integração foi salva', () => {
    expect(isStale(NOW, null, hoursAgo(2))).toBe(false);
    expect(isStale(NOW, null, hoursAgo(13))).toBe(true);
  });
});

describe('uncoveredShifts', () => {
  const shift = (s: string, e: string): Shift => ({ startsAt: new Date(s), endsAt: new Date(e), userId: 'u', userName: 'Ana', email: 'a@x.com' });
  const managed = (s: string, e: string): Managed => ({ publicId: 'o', startsAt: new Date(s), endsAt: new Date(e), assignedUsername: 'ana' });
  it('só devolve o turno sem override na mesma janela', () => {
    const a = shift('2026-12-02T16:00:00Z', '2026-12-03T04:00:00Z');
    const b = shift('2026-12-03T04:00:00Z', '2026-12-03T16:00:00Z');
    expect(uncoveredShifts([a, b], [managed('2026-12-02T16:00:00Z', '2026-12-03T04:00:00Z')])).toEqual([b]);
  });
});

function setup(world: { lastSuccess: Date | null; updatedAt?: Date; shifts?: Shift[]; managed?: Managed[]; fallback?: string[] }) {
  const emails: PluginEmail[] = [];
  useFakeCore({
    shifts: async () => world.shifts ?? [],
    peopleByIds: async () => [{ id: 'f1', email: 'fb@x.com', name: 'Fábio' }],
  });
  const config = {
    team_id: 't1', enabled: true, handoff_offset_minutes: 0, api_url: 'https://api.victorops.com',
    api_id_enc: cipher.encrypt('id', { teamId: 't1', field: 'api_id' }),
    api_key_enc: cipher.encrypt('key', { teamId: 't1', field: 'api_key' }),
    routing_key_enc: null, escalation_policy: 'pol-abc', base_username: 'base',
    fallback_user_ids: world.fallback ?? ['f1'], fallback_delay_minutes: 5, updated_at: hoursAgo(1),
  };
  const tx = ((strings: TemplateStringsArray) => {
    const sql = strings.join('?');
    if (sql.includes('from team_config c')) return Promise.resolve([{ team_id: 't1', updated_at: world.updatedAt ?? hoursAgo(1), last_success: world.lastSuccess }]);
    if (sql.includes('from team_config')) return Promise.resolve([config]);
    if (sql.includes('from managed_overrides')) {
      return Promise.resolve((world.managed ?? []).map((m) => ({ public_id: m.publicId, starts_at: m.startsAt, ends_at: m.endsAt, assigned_username: m.assignedUsername, created_at: hoursAgo(1) })));
    }
    if (sql.includes('from teams')) return Promise.resolve([{ name: 'Infra' }]);
    return Promise.resolve([]);
  }) as unknown as PluginSql;
  const deps = {
    withSchema: (fn: (t: PluginSql) => unknown) => Promise.resolve(fn(tx)),
    enqueueEmail: async (_tx: unknown, email: PluginEmail) => void emails.push(email),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    cipher,
    now: () => NOW,
  } as unknown as SyncDeps;
  return { deps, emails };
}

const SOON: Shift = { startsAt: new Date('2026-12-02T16:00:00Z'), endsAt: new Date('2026-12-03T04:00:00Z'), userId: 'u1', userName: 'Ana', email: 'ana@x.com' };

describe('alertStaleTeams', () => {
  it('saudável: nenhum e-mail', async () => {
    const t = setup({ lastSuccess: hoursAgo(1), shifts: [SOON], managed: [{ publicId: 'o', startsAt: SOON.startsAt, endsAt: SOON.endsAt, assignedUsername: 'ana' }] });
    expect(await alertStaleTeams(t.deps)).toBe(0);
    expect(t.emails).toEqual([]);
  });

  it('sem sucesso há mais de 12 h: avisa o fallback, uma vez por dia', async () => {
    const t = setup({ lastSuccess: hoursAgo(13) });
    expect(await alertStaleTeams(t.deps)).toBe(1);
    expect(t.emails[0]).toMatchObject({ to: 'fb@x.com', dedupeKey: expect.stringMatching(/^sync-stale:t1:.+:f1$/) });
    expect(t.emails[0]!.subject).toContain('sincronização parada');
  });

  it('turno iminente sem override: avisa com o turno listado', async () => {
    const t = setup({ lastSuccess: hoursAgo(1), shifts: [SOON] });
    expect(await alertStaleTeams(t.deps)).toBe(1);
    expect(t.emails[0]!.subject).toContain('plantão sem troca agendada');
    expect(t.emails[0]!.lines?.[0]).toContain('Ana');
  });

  it('defasado e descoberto: dois avisos distintos', async () => {
    const t = setup({ lastSuccess: hoursAgo(20), shifts: [SOON] });
    expect(await alertStaleTeams(t.deps)).toBe(2);
    expect(new Set(t.emails.map((e) => e.dedupeKey)).size).toBe(2);
  });

  it('sem fallback configurado ninguém é avisado', async () => {
    const t = setup({ lastSuccess: hoursAgo(20), fallback: [] });
    expect(await alertStaleTeams(t.deps)).toBe(0);
  });
});
