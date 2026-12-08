import type { PluginSql } from '@plantao365/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import { findDueTeams, runDueTeams } from './job.js';
import type { SyncDeps } from './sync.js';

const NOW = new Date('2026-12-02T15:00:00Z'); // 12:00 em São Paulo

const team = (over: Record<string, unknown> = {}) => ({
  team_id: 't1',
  last_success: null,
  last_run: null,
  last_status: null,
  sync_requested_at: null,
  refresh_enabled: true,
  refresh_interval_minutes: 360,
  retry_enabled: true,
  retry_interval_minutes: 60,
  skipped_retry_minutes: 360,
  next_window_at: null,
  ...over,
});

function setup(rows: ReturnType<typeof team>[]) {
  const calls: string[] = [];
  const tx = ((strings: TemplateStringsArray) => {
    const sql = strings.join('?');
    calls.push(sql);
    if (sql.includes('from team_config')) return Promise.resolve(rows);
    return Promise.resolve([]);
  }) as unknown as PluginSql;
  const error = vi.fn();
  const deps = {
    withSchema: (fn: (t: PluginSql) => unknown) => Promise.resolve(fn(tx)),
    logger: { info: vi.fn(), warn: vi.fn(), error },
    now: () => NOW,
  } as unknown as SyncDeps;
  return { deps, calls, error };
}

describe('findDueTeams', () => {
  it('equipe sem nenhum sucesso e sem tentativa recente está vencida', async () => {
    expect(await findDueTeams(setup([team()]).deps)).toEqual([{ teamId: 't1', trigger: 'scheduled' }]);
  });

  it('sucesso há menos de 6 horas: não vence', async () => {
    const last = new Date('2026-12-02T09:30:00Z');
    expect(await findDueTeams(setup([team({ last_success: last, last_run: last, last_status: 'success' })]).deps)).toEqual([]);
  });

  it('sucesso há mais de 6 horas: vence pela releitura periódica', async () => {
    const last = new Date('2026-12-02T08:30:00Z');
    expect(await findDueTeams(setup([team({ last_success: last, last_run: last, last_status: 'success' })]).deps)).toEqual([
      { teamId: 't1', trigger: 'scheduled' },
    ]);
  });

  it('falha recente espera 1 hora antes de tentar de novo', async () => {
    const recent = new Date('2026-12-02T14:30:00Z');
    const old = new Date('2026-12-02T13:30:00Z');
    expect(await findDueTeams(setup([team({ last_run: recent, last_status: 'failed' })]).deps)).toEqual([]);
    expect(await findDueTeams(setup([team({ last_run: old, last_status: 'failed' })]).deps)).toEqual([{ teamId: 't1', trigger: 'scheduled' }]);
  });

  it('sem turnos publicados espera 6 horas', async () => {
    const twoHours = new Date('2026-12-02T13:00:00Z');
    const sevenHours = new Date('2026-12-02T08:00:00Z');
    expect(await findDueTeams(setup([team({ last_run: twoHours, last_status: 'skipped' })]).deps)).toEqual([]);
    expect(await findDueTeams(setup([team({ last_run: sevenHours, last_status: 'skipped' })]).deps)).toEqual([{ teamId: 't1', trigger: 'scheduled' }]);
  });
});

describe('frequência configurável por equipe', () => {
  const due = [{ teamId: 't1', trigger: 'scheduled' }];

  it('releitura desligada: nunca vence pela releitura, mesmo sem sucesso', async () => {
    const old = new Date('2026-12-01T00:00:00Z');
    const off = { refresh_enabled: false };
    expect(await findDueTeams(setup([team(off)]).deps)).toEqual([]);
    expect(await findDueTeams(setup([team({ ...off, last_success: old, last_run: old, last_status: 'success' })]).deps)).toEqual([]);
  });

  it('releitura desligada não impede o pedido por evento', async () => {
    const asked = new Date('2026-12-02T14:50:00Z');
    expect(await findDueTeams(setup([team({ refresh_enabled: false, sync_requested_at: asked })]).deps)).toEqual([
      { teamId: 't1', trigger: 'schedule-impact' },
    ]);
  });

  it('intervalo de releitura da equipe substitui o padrão de 6 horas', async () => {
    const twoHours = new Date('2026-12-02T13:00:00Z');
    const ok = { last_success: twoHours, last_run: twoHours, last_status: 'success' };
    expect(await findDueTeams(setup([team(ok)]).deps)).toEqual([]);
    expect(await findDueTeams(setup([team({ ...ok, refresh_interval_minutes: 60 })]).deps)).toEqual(due);
  });

  it('intervalo de releitura menor que o da nova tentativa não é atrasado por ela', async () => {
    const last = new Date('2026-12-02T14:30:00Z');
    const ok = { last_success: last, last_run: last, last_status: 'success', refresh_interval_minutes: 15, retry_interval_minutes: 120 };
    expect(await findDueTeams(setup([team(ok)]).deps)).toEqual(due);
  });

  it('nova tentativa desligada: após falha ou sem turnos não tenta de novo', async () => {
    const old = new Date('2026-12-02T00:00:00Z');
    const off = { retry_enabled: false, last_run: old };
    expect(await findDueTeams(setup([team({ ...off, last_status: 'failed' })]).deps)).toEqual([]);
    expect(await findDueTeams(setup([team({ ...off, last_status: 'partial' })]).deps)).toEqual([]);
    expect(await findDueTeams(setup([team({ ...off, last_status: 'skipped' })]).deps)).toEqual([]);
  });

  it('nova tentativa desligada não bloqueia a primeira sincronização', async () => {
    expect(await findDueTeams(setup([team({ retry_enabled: false })]).deps)).toEqual(due);
  });

  it('espera da nova tentativa e a de equipe sem turnos usam o valor da equipe', async () => {
    const ninetyMin = new Date('2026-12-02T13:30:00Z');
    expect(await findDueTeams(setup([team({ last_run: ninetyMin, last_status: 'failed', retry_interval_minutes: 120 })]).deps)).toEqual([]);
    expect(await findDueTeams(setup([team({ last_run: ninetyMin, last_status: 'failed', retry_interval_minutes: 30 })]).deps)).toEqual(due);
    expect(await findDueTeams(setup([team({ last_run: ninetyMin, last_status: 'skipped', skipped_retry_minutes: 60 })]).deps)).toEqual(due);
    expect(await findDueTeams(setup([team({ last_run: ninetyMin, last_status: 'skipped', skipped_retry_minutes: 120 })]).deps)).toEqual([]);
  });
});

describe('turnos além dos 90 dias do Splunk', () => {
  const recent = new Date('2026-12-02T14:00:00Z');
  const ok = { last_success: recent, last_run: recent, last_status: 'success' };

  it('vence quando o primeiro turno pendente passa a caber na janela', async () => {
    const reached = new Date('2026-12-02T14:59:00Z');
    expect(await findDueTeams(setup([team({ ...ok, next_window_at: reached })]).deps)).toEqual([{ teamId: 't1', trigger: 'scheduled' }]);
  });

  it('antes desse momento não vence', async () => {
    const later = new Date('2026-12-02T15:01:00Z');
    expect(await findDueTeams(setup([team({ ...ok, next_window_at: later })]).deps)).toEqual([]);
  });

  it('vence mesmo com a releitura periódica e a nova tentativa desligadas', async () => {
    const reached = new Date('2026-12-02T10:00:00Z');
    const off = { refresh_enabled: false, retry_enabled: false, last_run: recent, last_status: 'failed', next_window_at: reached };
    expect(await findDueTeams(setup([team(off)]).deps)).toEqual([{ teamId: 't1', trigger: 'scheduled' }]);
  });
});

describe('pedido por evento da escala', () => {
  const done = {
    last_success: new Date('2026-12-02T09:30:00Z'),
    last_run: new Date('2026-12-02T09:30:00Z'),
    last_status: 'success',
  };
  const impact = [{ teamId: 't1', trigger: 'schedule-impact' }];

  it('espera o debounce de 2 minutos desde o último evento', async () => {
    const fresh = new Date('2026-12-02T14:59:00Z');
    const old = new Date('2026-12-02T14:57:00Z');
    expect(await findDueTeams(setup([team({ ...done, sync_requested_at: fresh })]).deps)).toEqual([]);
    expect(await findDueTeams(setup([team({ ...done, sync_requested_at: old })]).deps)).toEqual(impact);
  });

  it('vence mesmo com a releitura periódica em dia', async () => {
    const old = new Date('2026-12-02T14:00:00Z');
    const rows = [team({ ...done, sync_requested_at: old })];
    expect(await findDueTeams(setup(rows).deps)).toEqual(impact);
  });

  it('nova tentativa agendada para o futuro (após falha) ainda não vence', async () => {
    const future = new Date('2026-12-02T15:58:00Z');
    const rows = [team({ ...done, sync_requested_at: future })];
    expect(await findDueTeams(setup(rows).deps)).toEqual([]);
  });

  it('evento tem prioridade sobre a releitura periódica e não duplica a equipe', async () => {
    const old = new Date('2026-12-02T14:00:00Z');
    expect(await findDueTeams(setup([team({ sync_requested_at: old })]).deps)).toEqual(impact);
  });
});

describe('runDueTeams', () => {
  it('nunca lança: erro na leitura das equipes só vai para o log', async () => {
    const { deps, error } = setup([]);
    const broken = { ...deps, withSchema: () => Promise.reject(new Error('banco fora')) } as unknown as SyncDeps;
    await expect(runDueTeams(broken)).resolves.toBe(0);
    expect(error).toHaveBeenCalledOnce();
  });

  it('sem equipes vencidas não sincroniza nada', async () => {
    const last = new Date('2026-12-02T14:00:00Z');
    expect(await runDueTeams(setup([team({ last_success: last, last_run: last, last_status: 'success' })]).deps)).toBe(0);
  });
});
