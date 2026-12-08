import { extraProviderFakes } from './provider/testing.js';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { PluginEmail, PluginSql } from '@plantao365/plugin-sdk';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getConfig, parseConfigInput, readSecrets, saveConfig } from './config.js';
import { createSecretCipher, parseKeyring } from './crypto.js';
import { requestSync, teamsAffected } from './events.js';
import { findDueTeams } from './job.js';
import { applyPolicy } from './policy.js';
import type { OnCallProvider } from './provider/types.js';
import { getRun, lastRun, lastSuccessAt, listRuns } from './runs.js';
import type { CoverageGroup } from './coverage.js';
import { isRotationOutdated, rotationSnapshot, saveRotationSlug } from './settings.js';
import { useFakeCore } from './test-core.js';
import type { CorePerson } from './core.js';
import { syncTeam, type SyncDeps } from './sync.js';

/*
 * SQL contra um Postgres real: roda as migrações do host (tabelas shifts, schedules, users,
 * team_members, teams) e as do plugin no schema `plugin_splunk_on_call`, como o kernel faz.
 * Sem TEST_DATABASE_URL o arquivo é pulado. O banco precisa ter as migrações do app aplicadas:
 *   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/plantao_test
 */
const url = process.env.TEST_DATABASE_URL;
const SCHEMA = 'plugin_splunk_on_call';
const cipher = createSecretCipher(parseKeyring(`1:${randomBytes(32).toString('base64')}`));

/** Leitor do core que consulta as tabelas do host que o teste semeia (o plugin só enxerga o core por ctx.core). */
function useCore(db: postgres.Sql) {
  type Row = { id: string; name: string; email: string };
  const person = (r: Row): CorePerson => ({ id: r.id, name: r.name, email: r.email });
  const members = (teamId: string) => db<Row[]>`
    select u.id, u.name, u.email from team_members tm join users u on u.id = tm.user_id
    where tm.team_id = ${teamId} and u.active order by u.name`;
  useFakeCore({
    shifts: async (teamId, from, to) => {
      const rows = await db<(Row & { starts_at: Date; ends_at: Date })[]>`
        select s.starts_at, s.ends_at, u.id, u.name, u.email from shifts s
        join schedules sc on sc.id = s.schedule_id join users u on u.id = s.user_id
        where sc.team_id = ${teamId} and sc.status = 'published' and s.starts_at < ${to} and s.ends_at > ${from}
        order by s.starts_at`;
      return rows.map((r) => ({ startsAt: r.starts_at, endsAt: r.ends_at, userId: r.id, userName: r.name, email: r.email }));
    },
    peopleByIds: async (teamId, ids) => (await members(teamId)).map(person).filter((p) => ids.includes(p.id)),
    teamMembers: async (teamId) =>
      (await members(teamId)).map(({ id, name, email }) => ({ id, name, email })),
    activeMembers: async (teamId) => (await members(teamId)).map(({ id, name, email }) => ({ id, name, email })),
    onRotation: async (teamId) => (await members(teamId)).map(person),
    rotationMemberIds: async (teamId) =>
      (
        await db<{ user_id: string }[]>`select user_id from team_members
          where team_id = ${teamId} and participates_in_rotation`
      ).map((r) => r.user_id),
  });
}

const migrations = (direction: 'up' | 'down') =>
  readdirSync('migrations')
    .filter((f) => f.endsWith(`.${direction}.sql`))
    .sort()
    .map((f) => readFileSync(`migrations/${f}`, 'utf8'));

describe.skipIf(!url)('SQL no Postgres real', () => {
  const sql = postgres(url ?? 'postgres://invalid', { onnotice: () => undefined, max: 6 });
  const withSchema = <T>(fn: (tx: PluginSql) => Promise<T>): Promise<T> =>
    sql.begin(async (tx) => {
      await tx.unsafe(`set local search_path = ${SCHEMA}, public`);
      return fn(tx as unknown as PluginSql);
    }) as Promise<T>;

  const ids = {
    team: crypto.randomUUID(),
    otherTeam: crypto.randomUUID(),
    ana: crypto.randomUUID(),
    bia: crypto.randomUUID(),
    fabio: crypto.randomUUID(),
    outsider: crypto.randomUUID(),
    schedule: crypto.randomUUID(),
    shiftA: crypto.randomUUID(),
    shiftB: crypto.randomUUID(),
  };
  const hours = (n: number) => new Date(Date.now() + n * 3600_000);

  const installPluginSchema = async () => {
    await sql.unsafe(`drop schema if exists ${SCHEMA} cascade`);
    await sql.unsafe(`create schema ${SCHEMA}`);
    for (const migration of migrations('up')) {
      await sql.begin(async (tx) => {
        await tx.unsafe(`set local search_path = ${SCHEMA}, public`);
        await tx.unsafe(migration);
      });
    }
  };

  beforeAll(async () => {
    await sql`select 1`;
    await installPluginSchema();
    const user = (id: string, name: string, email: string) =>
      sql`insert into users (id, name, email, active) values (${id}, ${name}, ${email}, true)`;
    await user(ids.ana, 'Ana', `ana-${ids.ana}@x.com`);
    await user(ids.bia, 'Bia', `bia-${ids.bia}@x.com`);
    await user(ids.fabio, 'Fábio', `fabio-${ids.fabio}@x.com`);
    await user(ids.outsider, 'Fora', `fora-${ids.outsider}@x.com`);
    await sql`insert into teams (id, name) values (${ids.team}, 'Infra'), (${ids.otherTeam}, 'Dados')`;
    const [role] = await sql<{ id: string }[]>`select id from roles limit 1`;
    await sql`insert into team_members (team_id, user_id, status, role_id) values
      (${ids.team}, ${ids.ana}, 'accepted', ${role!.id}), (${ids.team}, ${ids.bia}, 'accepted', ${role!.id}),
      (${ids.team}, ${ids.fabio}, 'accepted', ${role!.id})`;
    await sql`insert into schedules (id, start_date, end_date, status, created_by, published_at, team_id)
      values (${ids.schedule}, current_date, current_date + 3, 'published', ${ids.ana}, now(), ${ids.team})`;
    await sql`insert into shifts (id, schedule_id, date, day_type, hours, starts_at, ends_at, user_id) values
      (${ids.shiftA}, ${ids.schedule}, current_date, 'weekday', 14, ${hours(3)}, ${hours(15)}, ${ids.ana}),
      (${ids.shiftB}, ${ids.schedule}, current_date + 1, 'weekday', 14, ${hours(15)}, ${hours(27)}, ${ids.bia})`;
  });

  afterAll(async () => {
    await sql.unsafe(`drop schema if exists ${SCHEMA} cascade`);
    await sql`delete from shifts where schedule_id = ${ids.schedule}`;
    await sql`delete from schedules where id = ${ids.schedule}`;
    await sql`delete from team_members where team_id in ${sql([ids.team, ids.otherTeam])}`;
    await sql`delete from teams where id in ${sql([ids.team, ids.otherTeam])}`;
    await sql`delete from users where id in ${sql([ids.ana, ids.bia, ids.fabio, ids.outsider])}`;
    await sql.end();
  });

  beforeEach(async () => {
    useCore(sql);
    await withSchema((tx) => tx`delete from sync_runs`);
    await withSchema((tx) => tx`delete from managed_overrides`);
    await withSchema((tx) => tx`delete from team_config`);
  });

  const input = (patch: Record<string, unknown> = {}) =>
    parseConfigInput({
      enabled: true,
      handoffOffsetMinutes: 0,
      horizonDays: 14,
      batchDays: 30,
      refreshEnabled: true,
      refreshIntervalMinutes: 360,
      retryEnabled: true,
      retryIntervalMinutes: 60,
      skippedRetryMinutes: 360,
      apiUrl: 'https://api.victorops.com',
      escalationPolicy: 'pol-abc',
      baseUsername: 'plantao365-base',
      fallbackUserIds: [ids.fabio],
      fallbackDelayMinutes: 5,
      apiId: 'id-1',
      apiKey: 'key-2',
      routingKey: 'route-3',
      ...patch,
    }).value!;

  const saveDefault = (patch: Record<string, unknown> = {}) =>
    withSchema((tx) => saveConfig(tx, cipher, ids.team, input(patch), ids.ana));

  function fakeProvider(over: Partial<OnCallProvider> = {}) {
    let n = 0;
    const provider: OnCallProvider = {
      healthCheck: vi.fn(async () => undefined),
      findUsernameByEmail: vi.fn(async (email: string) => email.split('@')[0]!.split('-')[0]!),
      createOverride: vi.fn(async () => `ovr-${++n}`),
      assignOverride: vi.fn(async () => undefined),
      deleteOverride: vi.fn(async () => undefined),
      listTeams: vi.fn(async () => []),
      getPolicy: vi.fn(async () => ({ slug: 'pol-abc', steps: [] })),
      createPolicy: vi.fn(async () => 'pol-novo'),
      updatePolicySteps: vi.fn(async () => undefined),
      ...extraProviderFakes(),
      ...over,
    };
    return provider;
  }

  function deps(provider: OnCallProvider) {
    const emails: PluginEmail[] = [];
    const value: SyncDeps = {
      withSchema,
      enqueueEmail: async (_tx, email) => void emails.push(email),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      cipher,
      createProvider: () => provider,
      now: () => new Date(),
    };
    return { deps: value, emails };
  }

  describe('migrações', () => {
    it('sobem, descem na ordem inversa e sobem de novo', async () => {
      const down = migrations('down').reverse();
      for (const migration of down) {
        await sql.begin(async (tx) => {
          await tx.unsafe(`set local search_path = ${SCHEMA}, public`);
          await tx.unsafe(migration);
        });
      }
      const [left] = await sql<{ n: number }[]>`
        select count(*)::int as n from information_schema.tables where table_schema = ${SCHEMA}`;
      expect(left!.n).toBe(0);
      await installPluginSchema();
      const [back] = await sql<{ n: number }[]>`
        select count(*)::int as n from information_schema.tables where table_schema = ${SCHEMA}`;
      expect(back!.n).toBe(5);
    });
  });

  describe('configuração', () => {
    it('grava (insert e update), cifra no banco e devolve só dicas', async () => {
      const first = await saveDefault(); 
      expect(first.ok).toBe(true);

      const [raw] = await sql<{ api_key_enc: string; api_key_hint: string }[]>`
        select api_key_enc, api_key_hint from ${sql(SCHEMA)}.team_config where team_id = ${ids.team}`;
      expect(raw!.api_key_enc).not.toContain('key-2');
      expect(raw!.api_key_hint).toBe('••••ey-2');

      const secrets = await withSchema((tx) => readSecrets(tx, cipher, ids.team));
      expect(secrets).toEqual({ apiId: 'id-1', apiKey: 'key-2', routingKey: 'route-3' });

      // update: mantém as credenciais não enviadas e troca o resto
      const second = await saveDefault({ handoffOffsetMinutes: -15, apiId: '', apiKey: '', routingKey: '' });
      expect(second.ok).toBe(true);
      const config = await withSchema((tx) => getConfig(tx, ids.team));
      expect(config).toMatchObject({ handoffOffsetMinutes: -15, fallbackUserIds: [ids.fabio], baseUsername: 'plantao365-base' });
      expect(config.secrets.apiKey.set).toBe(true);
      expect(await withSchema((tx) => readSecrets(tx, cipher, ids.team))).toMatchObject({ apiKey: 'key-2' });
    });

    it('fallback só com membros da equipe (consulta team_members de verdade)', async () => {
      const result = await saveDefault({ fallbackUserIds: [ids.fabio, ids.outsider] });
      expect(result).toEqual({ ok: false, errors: ['O fallback só aceita membros da equipe.'] });
      expect(await withSchema((tx) => getConfig(tx, ids.team))).toMatchObject({ enabled: false });
    });

    it('rotação gravada no jsonb não aparece como desatualizada após a ida e volta', async () => {
      await withSchema((tx) => tx`insert into team_config (team_id) values (${ids.team})`);
      const coverage = [
        { days: ['m', 't', 'w', 'th', 'f'], label: 'Seg a Sex', start: '18:00', end: '08:00' },
        { days: ['sa', 'su'], label: 'Sáb, Dom', start: '08:00', end: '07:59' },
      ] as CoverageGroup[];
      const snapshot = rotationSnapshot(coverage, 'plantao365-base');
      await withSchema((tx) => saveRotationSlug(tx, ids.team, 'rot-1', snapshot));
      const [row] = await withSchema((tx) => tx<{ applied: { windows: unknown[] } }[]>`
        select rotation_applied as applied from team_config where team_id = ${ids.team}`);
      // o jsonb reordena as chaves (mais curtas primeiro), então a string muda
      expect(JSON.stringify(row!.applied.windows)).not.toBe(JSON.stringify(snapshot.windows));
      expect(isRotationOutdated(row!.applied, coverage, 'plantao365-base')).toBe(false);
      expect(isRotationOutdated(row!.applied, coverage, 'outro')).toBe(true);
    });

    it('credencial cifrada para uma equipe não abre em outra (AAD)', async () => {
      await saveDefault();
      await withSchema((tx) => tx`
        insert into team_config (team_id, api_id_enc, api_key_enc, routing_key_enc)
        select ${ids.otherTeam}, api_id_enc, api_key_enc, routing_key_enc from team_config where team_id = ${ids.team}`);
      await expect(withSchema((tx) => readSecrets(tx, cipher, ids.otherTeam))).rejects.toThrow();
    });
  });

  describe('sync', () => {
    it('cria overrides, guarda o que criou e registra o histórico com jsonb', async () => {
      await saveDefault();
      const provider = fakeProvider();
      const { deps: d } = deps(provider);
      const run = await syncTeam(d, ids.team, 'manual');

      expect(run).toMatchObject({ status: 'success', changed: true });
      expect(provider.createOverride).toHaveBeenCalledTimes(2);
      const managed = await withSchema((tx) => tx<{ assigned_username: string }[]>`
        select assigned_username from managed_overrides where team_id = ${ids.team} order by starts_at`);
      expect(managed.map((m) => m.assigned_username)).toEqual([`ana`, `bia`]);

      const stored = await withSchema((tx) => getRun(tx, ids.team, run.id!));
      expect(stored?.assignments.map((a) => a.action)).toEqual(['created', 'created']);
      expect(stored?.trigger).toBe('manual');
      expect(stored?.periodStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect((await withSchema((tx) => lastRun(tx, ids.team)))?.id).toBe(run.id);
      expect(await withSchema((tx) => lastSuccessAt(tx, ids.team))).toBeInstanceOf(Date);
      const [lock] = await withSchema((tx) => tx<{ sync_lock_until: Date | null }[]>`
        select sync_lock_until from team_config where team_id = ${ids.team}`);
      expect(lock!.sync_lock_until).toBeNull();
    });

    it('é idempotente: a segunda execução só mantém', async () => {
      await saveDefault();
      const provider = fakeProvider();
      const { deps: d } = deps(provider);
      await syncTeam(d, ids.team, 'manual');
      const second = await syncTeam(d, ids.team, 'manual');
      expect(second.changed).toBe(false);
      expect(second.assignments.map((a) => a.action)).toEqual(['kept', 'kept']);
      expect(provider.createOverride).toHaveBeenCalledTimes(2);
    });

    it('troca de plantonista no turno remove o override antigo e cria o novo', async () => {
      await saveDefault();
      const provider = fakeProvider();
      const { deps: d } = deps(provider);
      await syncTeam(d, ids.team, 'manual');
      await sql`update shifts set user_id = ${ids.fabio} where id = ${ids.shiftB}`;
      try {
        const run = await syncTeam(d, ids.team, 'schedule-impact');
        expect(run.assignments.map((a) => a.action).sort()).toEqual(['created', 'kept', 'removed']);
        expect(provider.deleteOverride).toHaveBeenCalledTimes(1);
        const names = await withSchema((tx) => tx<{ assigned_username: string }[]>`
          select assigned_username from managed_overrides order by starts_at`);
        expect(names.map((m) => m.assigned_username)).toEqual(['ana', 'fabio']);
      } finally {
        await sql`update shifts set user_id = ${ids.bia} where id = ${ids.shiftB}`;
      }
    });

    it('execuções concorrentes: só uma sincroniza, a outra vira skipped', async () => {
      await saveDefault();
      const slow = fakeProvider({
        healthCheck: vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 300))),
      });
      const { deps: d } = deps(slow);
      const [a, b] = await Promise.all([syncTeam(d, ids.team, 'manual'), syncTeam(d, ids.team, 'scheduled')]);
      const statuses = [a.status, b.status].sort();
      expect(statuses).toEqual(['skipped', 'success']);
      expect(slow.createOverride).toHaveBeenCalledTimes(2);
    });

    it('falha de credencial grava o histórico, solta a trava e avisa o fallback por e-mail', async () => {
      await saveDefault();
      const { ProviderError } = await import('./provider/types.js');
      const provider = fakeProvider({
        healthCheck: vi.fn(async () => {
          throw new ProviderError('auth', 'Splunk recusou o API ID ou a API key.', 401);
        }),
      });
      const { deps: d, emails } = deps(provider);
      const run = await syncTeam(d, ids.team, 'schedule-impact');
      expect(run).toMatchObject({ status: 'failed', fallbackApplied: true });
      expect(emails).toHaveLength(1);
      expect(emails[0]!.to).toContain('fabio-');
      expect(emails[0]!.subject).toContain('Infra');
      const [row] = await withSchema((tx) => tx<{ sync_lock_until: Date | null; sync_requested_at: Date | null }[]>`
        select sync_lock_until, sync_requested_at from team_config where team_id = ${ids.team}`);
      expect(row!.sync_lock_until).toBeNull();
      // execução por evento que falha agenda nova tentativa no futuro (~58 min)
      expect(row!.sync_requested_at!.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
      const [stored] = await withSchema((tx) => listRuns(tx, ids.team));
      expect(stored).toMatchObject({ status: 'failed', errorCode: 'auth', fallbackApplied: true });
    });

    it('equipe desativada: skipped e a trava é solta', async () => {
      await saveDefault({ enabled: false });
      const { deps: d } = deps(fakeProvider());
      expect((await syncTeam(d, ids.team, 'manual')).status).toBe('skipped');
      const [row] = await withSchema((tx) => tx<{ sync_lock_until: Date | null }[]>`
        select sync_lock_until from team_config where team_id = ${ids.team}`);
      expect(row!.sync_lock_until).toBeNull();
    });
  });

  describe('eventos', () => {
    it('resolve a equipe pelo payload do evento da escala', () => {
      for (const type of ['schedule.published', 'schedule.changed', 'schedule.deleted']) {
        expect(teamsAffected(type, { teamId: ids.team })).toEqual([ids.team]);
      }
    });

    it('requestSync marca só equipe com a integração ativa', async () => {
      await saveDefault();
      await saveDefault({ enabled: false }).then(() => undefined);
      await withSchema((tx) => tx`
        insert into team_config (team_id, enabled) values (${ids.otherTeam}, true)
        on conflict (team_id) do update set enabled = true`);
      await withSchema((tx) => tx`update team_config set enabled = true where team_id = ${ids.team}`);
      const marked = await withSchema((tx) => requestSync(tx, [ids.team, ids.otherTeam, ids.outsider]));
      expect(marked).toBe(2);
      const rows = await withSchema((tx) => tx<{ team_id: string; sync_requested_at: Date | null }[]>`
        select team_id, sync_requested_at from team_config`);
      expect(rows.every((r) => r.sync_requested_at !== null)).toBe(true);
      await withSchema((tx) => tx`update team_config set enabled = false where team_id = ${ids.team}`);
      expect(await withSchema((tx) => requestSync(tx, [ids.team]))).toBe(0);
    });
  });

  describe('job', () => {
    it('findDueTeams lê o banco: releitura vencida e pedido por evento com debounce', async () => {
      await saveDefault({});
      const { deps: d } = deps(fakeProvider());
      expect(await findDueTeams(d)).toEqual([{ teamId: ids.team, trigger: 'scheduled' }]);

      await syncTeam(d, ids.team, 'scheduled');
      expect(await findDueTeams(d)).toEqual([]);

      await withSchema((tx) => tx`update team_config set sync_requested_at = now() where team_id = ${ids.team}`);
      expect(await findDueTeams(d)).toEqual([]); // debounce de 2 min
      await withSchema((tx) => tx`
        update team_config set sync_requested_at = now() - interval '3 minutes' where team_id = ${ids.team}`);
      expect(await findDueTeams(d)).toEqual([{ teamId: ids.team, trigger: 'schedule-impact' }]);
      await syncTeam(d, ids.team, 'schedule-impact');
      const [row] = await withSchema((tx) => tx<{ sync_requested_at: Date | null }[]>`
        select sync_requested_at from team_config where team_id = ${ids.team}`);
      expect(row!.sync_requested_at).toBeNull();
    });
  });

  describe('policy', () => {
    it('cria a policy, salva o slug e depois atualiza os passos', async () => {
      await saveDefault({ escalationPolicy: '', enabled: false });
      const provider = fakeProvider();
      const d = deps(provider).deps;
      const created = await applyPolicy(d, ids.team, { teamSlug: 'team-abc' });
      expect(created).toMatchObject({ ok: true, slug: 'pol-novo', created: true });
      expect(provider.createPolicy).toHaveBeenCalledWith({
        name: 'Plantão365 - Infra',
        teamSlug: 'team-abc',
        steps: [
          { rotationSlug: 'rtg-novo', timeoutMinutes: 0, usernames: ['plantao365-base'] },
          { timeoutMinutes: 5, usernames: ['fabio'] },
        ],
      });
      expect((await withSchema((tx) => getConfig(tx, ids.team))).escalationPolicy).toBe('pol-novo');

      const updated = await applyPolicy(d, ids.team, {});
      expect(updated).toMatchObject({ ok: true, created: false, slug: 'pol-novo' });
      expect(provider.updatePolicySteps).toHaveBeenCalledOnce();
    });
  });
});
