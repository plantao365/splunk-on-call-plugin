import type { PluginTx } from '@plantao365/plugin-sdk';
import type { AssignmentResult, RunStatus, SyncTrigger } from './sync.js';

/** Histórico de sincronizações da equipe. As colunas `assignments` ficam só no detalhe. */

export interface RunCounts {
  created: number;
  kept: number;
  removed: number;
  failed: number;
  skipped: number;
  deferred: number;
}

export interface RunDto {
  id: string;
  trigger: SyncTrigger;
  status: RunStatus;
  changed: boolean;
  fallbackApplied: boolean;
  periodStart: string;
  periodEnd: string;
  /** Quando o pedido nasceu (evento da escala); igual ao início nas execuções sem fila. */
  requestedAt: string;
  startedAt: string;
  finishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  counts: RunCounts;
}

export interface RunDetailDto extends RunDto {
  assignments: AssignmentResult[];
}

interface Row {
  id: string;
  trigger: SyncTrigger;
  status: RunStatus;
  changed: boolean;
  fallback_applied: boolean;
  period_start: string;
  period_end: string;
  started_at: Date;
  requested_at: Date | null;
  finished_at: Date | null;
  error_code: string | null;
  error_message: string | null;
  assignments: AssignmentResult[];
}

export const RUNS_LIMIT = 200;
/** Retenção do histórico. shortcut: 180 dias fixos; se o core publicar política própria de retenção, ler dela. */
export const RUNS_RETENTION_DAYS = 180;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRunId = (id: string) => UUID.test(id);

/**
 * Expurga execuções finalizadas além da retenção (limpa a PII em `assignments`); devolve quantas.
 * Não toca em execução `running`. Roda no schema do plugin, cobrindo todas as equipes.
 */
export async function purgeOldRuns(tx: PluginTx, retentionDays = RUNS_RETENTION_DAYS): Promise<number> {
  const rows = await tx<{ id: string }[]>`
    delete from sync_runs
    where finished_at is not null and finished_at < now() - ${`${retentionDays} days`}::interval
    returning id`;
  return rows.length;
}

const countOf = (assignments: AssignmentResult[]): RunCounts => {
  const counts: RunCounts = { created: 0, kept: 0, removed: 0, failed: 0, skipped: 0, deferred: 0 };
  for (const a of assignments) counts[a.action]++;
  return counts;
};

const toDto = (r: Row): RunDto => ({
  id: r.id,
  trigger: r.trigger,
  status: r.status,
  changed: r.changed,
  fallbackApplied: r.fallback_applied,
  periodStart: r.period_start,
  periodEnd: r.period_end,
  requestedAt: (r.requested_at ?? r.started_at).toISOString(),
  startedAt: r.started_at.toISOString(),
  finishedAt: r.finished_at?.toISOString() ?? null,
  errorCode: r.error_code,
  errorMessage: r.error_message,
  counts: countOf(r.assignments ?? []),
});

/** Últimas execuções da equipe (mais recentes primeiro); filtros e paginação rodam no cliente. */
export async function listRuns(tx: PluginTx, teamId: string, limit = RUNS_LIMIT): Promise<RunDto[]> {
  const rows = await tx<Row[]>`
    select id::text as id, trigger, status, changed, fallback_applied,
      period_start::text as period_start, period_end::text as period_end,
      started_at, requested_at, finished_at, error_code, error_message, assignments
    from sync_runs
    where team_id = ${teamId} order by started_at desc limit ${limit}`;
  return rows.map(toDto);
}

/** Execução em andamento da equipe (a fila da Visão geral mostra só o que ainda não terminou). */
export async function runningRun(tx: PluginTx, teamId: string): Promise<RunDto | null> {
  const [row] = await tx<Row[]>`
    select id::text as id, trigger, status, changed, fallback_applied,
      period_start::text as period_start, period_end::text as period_end,
      started_at, requested_at, finished_at, error_code, error_message, assignments
    from sync_runs
    where team_id = ${teamId} and status = 'running' order by started_at desc limit 1`;
  return row ? toDto(row) : null;
}

export async function getRun(tx: PluginTx, teamId: string, id: string): Promise<RunDetailDto | null> {
  const [row] = await tx<Row[]>`
    select id::text as id, trigger, status, changed, fallback_applied,
      period_start::text as period_start, period_end::text as period_end,
      started_at, requested_at, finished_at, error_code, error_message, assignments
    from sync_runs where team_id = ${teamId} and id = ${id}`;
  return row ? { ...toDto(row), assignments: row.assignments ?? [] } : null;
}

export async function lastRun(tx: PluginTx, teamId: string): Promise<RunDto | null> {
  return (await listRuns(tx, teamId, 1))[0] ?? null;
}

/** Último sucesso (para calcular o próximo ciclo). */
export async function lastSuccessAt(tx: PluginTx, teamId: string): Promise<Date | null> {
  const [row] = await tx<{ at: Date | null }[]>`
    select max(finished_at) as at from sync_runs where team_id = ${teamId} and status = 'success'`;
  return row?.at ?? null;
}

/** Pedido de sincronização aguardando o intervalo (debounce) para virar execução. */
export async function pendingSyncAt(tx: PluginTx, teamId: string): Promise<Date | null> {
  const [row] = await tx<{ at: Date | null }[]>`
    select sync_requested_at as at from team_config where team_id = ${teamId}`;
  return row?.at ?? null;
}
