import { randomUUID } from 'node:crypto';
import type { PluginEmail, PluginLogger, PluginSql, PluginTx } from '@plantao365/plugin-sdk';
import { batchIndex, horizonEnd, localDateString, reachDays, windowEntryAt } from './refresh.js';
import { core } from './core.js';
import { buildFallbackCover, type FallbackCover, type FallbackUser } from './fallback-cover.js';
import { loadShifts, type Shift } from './shifts.js';

export { loadShifts, type Shift };
import { getConfig, readSecrets, type ConfigDto } from './config.js';
import type { SecretCipher } from './crypto.js';
import { withProvisionLock } from './locks.js';
import { applyPolicy } from './policy.js';
import { removeBusinessPolicy } from './business-hours.js';
import { loadCoverage, loadWeekdayHours } from './coverage.js';
import { replaceRotation } from './rotation.js';
import { ensurePeopleRotation, policyUsesRotation } from './rotation-people.js';
import type { PlanShift } from './rotation-plan.js';
import { buildMemberOverrides, loadAbsences, loadUnifiedMembers, type UnifiedMember } from './unified.js';
import { releaseCoverage, type ReleaseOutcome } from './release.js';
import { ensureRoutingKeyOnSync } from './routing-key.js';
import { fillSplunkTeamName } from './team-name.js';
import {
  ProviderError,
  type OnCallProvider,
  type OverrideInfo,
  type ProviderErrorCode,
} from './provider/types.js';

/*
 * Sincronização da escala com a policy dedicada do Splunk.
 *
 * O Splunk não tem "definir quem está de plantão"; ele tem overrides agendados. Cada turno
 * publicado vira um override do usuário base da policy, atribuído ao plantonista do turno.
 * A troca acontece no início do turno deslocado pelo `handoffOffsetMinutes` da equipe (antes ou
 * depois); início e fim andam juntos, então turnos seguidos continuam sem lacuna nem sobreposição.
 * O plugin guarda o que criou (`managed_overrides`) para reconciliar: mantém o que já está
 * certo, cria o que falta e remove o que deixou de valer. Só mexe nos seus próprios overrides.
 */

/** O Splunk não aceita override com menos de 30 minutos de antecedência (folga de 5). */
export const MIN_LEAD_MS = 35 * 60_000;
const LOCK_MINUTES = 15;
/** Tempo máximo de uma execução; o que sobrar fica `deferred` e uma nova execução é pedida. */
export const RUN_BUDGET_MS = 10 * 60_000;
/** Renova a trava a cada tanto de trabalho, para a execução longa não perdê-la. */
const HEARTBEAT_MS = 5 * 60_000;
/** Idade mínima do registro local para ser podado quando não aparece mais no Splunk. */
const PRUNE_MIN_AGE_MS = 10 * 60_000;

export type SyncTrigger = 'scheduled' | 'manual' | 'schedule-impact';
/** `running`: registrada ao iniciar; vira o resultado quando a execução termina. */
export type RunStatus = 'running' | 'success' | 'partial' | 'failed' | 'skipped';
/** `deferred`: ficou para a próxima execução porque o tempo desta acabou (não é falha). */
export type AssignmentAction = 'created' | 'kept' | 'removed' | 'failed' | 'skipped' | 'deferred';

export interface Managed {
  publicId: string;
  startsAt: Date;
  endsAt: Date;
  assignedUsername: string;
  /** Usuário original do override quando difere do usuário base da equipe (policy única: o membro substituído). */
  baseUsername?: string;
  /** Quando o plugin registrou o override (ausente = idade desconhecida). */
  createdAt?: Date;
}

export interface Desired {
  shift: Shift;
  username: string;
  /** Usuário original do override; ausente = usuário base da equipe. */
  baseUsername?: string;
}

export interface AssignmentResult {
  start: string;
  end: string;
  userId: string | null;
  userName: string | null;
  splunkUsername: string | null;
  action: AssignmentAction;
  error?: string;
}

const keyOf = (start: Date, end: Date, username: string, base?: string) =>
  `${start.toISOString()}|${end.toISOString()}|${username}${base ? `|${base}` : ''}`;

export interface Plan {
  create: Desired[];
  keep: { desired: Desired; managed: Managed }[];
  remove: Managed[];
  /** Turnos sem cobertura que já começaram ou começam em menos de 30 minutos. */
  tooSoon: Desired[];
}

/** Compara o que a escala pede com o que o plugin já criou. Função pura. */
export function reconcile(desired: Desired[], managed: Managed[], now: Date): Plan {
  const byKey = new Map<string, Managed>();
  for (const m of managed) {
    const key = keyOf(m.startsAt, m.endsAt, m.assignedUsername, m.baseUsername);
    if (!byKey.has(key)) byKey.set(key, m); // duplicata idêntica não é mantida: cai em `remove`
  }
  const used = new Set<string>();
  const plan: Plan = { create: [], keep: [], remove: [], tooSoon: [] };
  const earliest = now.getTime() + MIN_LEAD_MS;

  for (const d of desired) {
    const key = keyOf(d.shift.startsAt, d.shift.endsAt, d.username, d.baseUsername);
    const existing = byKey.get(key);
    if (existing && !used.has(key)) {
      used.add(key);
      plan.keep.push({ desired: d, managed: existing });
    } else if (d.shift.endsAt <= now) {
      continue; // turno que já acabou
    } else if (d.shift.startsAt.getTime() < earliest) {
      plan.tooSoon.push(d);
    } else {
      plan.create.push(d);
    }
  }
  // Remove só o que ainda não começou (e dá para apagar com segurança).
  const kept = new Set(plan.keep.map((k) => k.managed.publicId));
  for (const m of managed) {
    if (!kept.has(m.publicId) && m.startsAt.getTime() >= earliest) {
      plan.remove.push(m);
    }
  }
  return plan;
}

const SYSTEMIC: ProviderErrorCode[] = ['auth', 'forbidden', 'rate_limited', 'unavailable', 'circuit_open'];

export interface SyncDeps {
  withSchema<T>(fn: (tx: PluginSql) => Promise<T>): Promise<T>;
  enqueueEmail(tx: PluginTx, email: PluginEmail): Promise<void>;
  logger: Pick<PluginLogger, 'info' | 'warn' | 'error'>;
  cipher: SecretCipher;
  createProvider(options: { baseUrl: string; apiId: string; apiKey: string }): OnCallProvider;
  now(): Date;
}

export interface RunSummary {
  id: string | null;
  status: RunStatus;
  trigger: SyncTrigger;
  changed: boolean;
  fallbackApplied: boolean;
  message: string | null;
  assignments: AssignmentResult[];
}

interface Loaded {
  runId: string;
  config: ConfigDto;
  secrets: { apiId: string; apiKey: string; routingKey: string | null };
  shifts: Shift[];
  /** Turnos além da antecedência que o Splunk aceita: ficam para quando entrarem na janela. */
  pending: { count: number; firstStartsAt: Date | null };
  managed: Managed[];
}

export interface BatchSummary {
  batch: number;
  from: string;
  to: string;
  created: number;
  failed: number;
  deferred: number;
}

/** Resultado do agendamento agrupado em lotes de `batchDays` a partir de `from` (só criações, falhas e adiados). */
export function summarizeBatches(results: AssignmentResult[], from: Date, batchDays: number): BatchSummary[] {
  const byBatch = new Map<number, BatchSummary>();
  for (const r of results) {
    if (r.action !== 'created' && r.action !== 'failed' && r.action !== 'deferred') continue;
    const batch = batchIndex(from, new Date(r.start), batchDays);
    let s = byBatch.get(batch);
    if (!s) {
      const start = new Date(from.getTime() + batch * batchDays * 24 * 3600_000);
      s = {
        batch: batch + 1,
        from: localDateString(start),
        to: localDateString(new Date(start.getTime() + batchDays * 24 * 3600_000)),
        created: 0,
        failed: 0,
        deferred: 0,
      };
      byBatch.set(batch, s);
    }
    if (r.action === 'created') s.created++;
    else if (r.action === 'failed') s.failed++;
    else s.deferred++;
  }
  return [...byBatch.values()].sort((a, b) => a.batch - b.batch);
}

export const loadManaged = async (
  tx: PluginTx,
  teamId: string,
  policy: string,
  defaultBase?: string,
): Promise<Managed[]> =>
  (
    await tx<
      { public_id: string; starts_at: Date; ends_at: Date; assigned_username: string; base_username: string; created_at: Date }[]
    >`
      select public_id, starts_at, ends_at, assigned_username, base_username, created_at from managed_overrides
      where team_id = ${teamId} and policy_slug = ${policy} and ends_at > now()
      order by starts_at`
  ).map((r) => ({
    publicId: r.public_id,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    assignedUsername: r.assigned_username,
    baseUsername: defaultBase !== undefined && r.base_username !== defaultBase ? r.base_username : undefined,
    createdAt: r.created_at,
  }));

/**
 * Overrides que já existem no Splunk com a mesma janela, usuário base e atribuição que a escala pede,
 * mas que o plugin não registrou (queda entre criar no Splunk e gravar `managed_overrides`, retry
 * ambíguo). São adotados em vez de recriados; duplicatas idênticas caem em `plan.remove`.
 */
export function adoptable(
  remote: OverrideInfo[],
  known: Managed[],
  desired: Desired[],
  baseUsername: string,
  policySlug: string,
): Managed[] {
  const wanted = new Set(desired.map((d) => keyOf(d.shift.startsAt, d.shift.endsAt, d.username, d.baseUsername)));
  const ids = new Set(known.map((m) => m.publicId));
  const adopted: Managed[] = [];
  for (const o of remote) {
    if (ids.has(o.publicId)) continue;
    const base = o.username === baseUsername ? undefined : o.username;
    const start = new Date(o.start);
    const end = new Date(o.end);
    for (const a of o.assignments) {
      if (a.policySlug === policySlug && wanted.has(keyOf(start, end, a.username, base))) {
        adopted.push({ publicId: o.publicId, startsAt: start, endsAt: end, assignedUsername: a.username, baseUsername: base });
        break;
      }
    }
  }
  return adopted;
}

/** Sincroniza uma equipe. Nunca lança: o resultado (inclusive falha) vai para o histórico. */
export async function syncTeam(
  deps: SyncDeps,
  teamId: string,
  trigger: SyncTrigger,
): Promise<RunSummary> {
  const startedAt = deps.now();
  const correlationId = randomUUID();

  // Fase A: trava a equipe e carrega o que a sincronização precisa (transação curta).
  const loaded = await deps.withSchema(async (tx): Promise<Loaded | RunSummary> => {
    const locked = await tx<{ team_id: string; requested_at?: Date | null }[]>`
      update team_config
      set sync_lock_until = now() + ${`${LOCK_MINUTES} minutes`}::interval, sync_requested_at = null
      where team_id = ${teamId} and (sync_lock_until is null or sync_lock_until < now())
      returning team_id,
        (select c.sync_requested_at from team_config c where c.team_id = ${teamId}) as requested_at`;
    const skipped = (message: string): RunSummary => ({
      id: null,
      status: 'skipped',
      trigger,
      changed: false,
      fallbackApplied: false,
      message,
      assignments: [],
    });
    if (locked.length === 0) return skipped('Sincronização já em andamento ou integração não configurada.');

    const config = await getConfig(tx, teamId);
    const secrets = await readSecrets(tx, deps.cipher, teamId).catch(() => null);
    if (!config.enabled || !secrets || !config.apiUrl || !config.escalationPolicy || !config.baseUsername) {
      await tx`update team_config set sync_lock_until = null where team_id = ${teamId}`;
      return skipped('Integração desativada ou incompleta.');
    }
    // Só vai para o Splunk o que ele aceita (até 90 dias); o resto do horizonte fica pendente.
    const to = horizonEnd(startedAt, reachDays(config.horizonDays));
    // Travada a equipe, qualquer registro "em andamento" é de uma execução que caiu antes de terminar.
    await tx`
      update sync_runs
      set status = 'failed', error_code = 'interrupted',
          error_message = 'Execução interrompida antes de terminar.', finished_at = now()
      where team_id = ${teamId} and status = 'running'`;
    // A execução pode levar minutos: o histórico mostra que ela começou sem esperar o fim.
    const [started] = await tx<{ id: string }[]>`
      insert into sync_runs (team_id, trigger, period_start, period_end, status, started_at, requested_at)
      values (${teamId}, ${trigger}, ${localDateString(startedAt)}, ${localDateString(to)}, 'running', ${startedAt},
        ${trigger === 'schedule-impact' ? (locked[0]?.requested_at ?? null) : null})
      returning id::text as id`;
    return {
      runId: started!.id,
      config,
      secrets,
      shifts: await loadShifts(teamId, startedAt, to, config.handoffOffsetMinutes),
      pending: await loadPending(teamId, to, horizonEnd(startedAt, config.horizonDays), config.handoffOffsetMinutes),
      managed: await loadManaged(tx, teamId, config.escalationPolicy, config.baseUsername),
    };
  });
  if ('status' in loaded) return loaded;

  // Fase B: fala com o Splunk, sem transação aberta.
  const { config } = loaded;
  const results: AssignmentResult[] = [];
  let errorCode: string | null = null;
  let errorMessage: string | null = null;
  let changed = false;
  let deferred = 0;
  let provider: OnCallProvider | undefined;
  let lastBeat = startedAt.getTime();
  let status: RunStatus = 'success';

  /** Antes de cada chamada: renova a trava; false = orçamento estourado, o item fica para depois. */
  const hasTime = async (): Promise<boolean> => {
    const elapsed = deps.now().getTime() - startedAt.getTime();
    if (elapsed > RUN_BUDGET_MS) return false;
    if (deps.now().getTime() - lastBeat >= HEARTBEAT_MS) {
      lastBeat = deps.now().getTime();
      await deps.withSchema(
        (tx) => tx`update team_config set sync_lock_until = now() + ${`${LOCK_MINUTES} minutes`}::interval where team_id = ${teamId}`,
      );
    }
    return true;
  };

  try {
    provider = deps.createProvider({
      baseUrl: config.apiUrl,
      apiId: loaded.secrets.apiId,
      apiKey: loaded.secrets.apiKey,
    });
    await provider.healthCheck(config.escalationPolicy);
    if (config.splunkTeamSlug && !config.splunkTeamName) {
      await fillSplunkTeamName(deps, provider, teamId, config.splunkTeamSlug);
    }
    if (!config.routingKeyLinked) {
      await ensureRoutingKeyOnSync(deps, provider, teamId, config.escalationPolicy, loaded.secrets.routingKey);
    }

    // Voltou a haver escala depois de a cobertura ser esvaziada: recria a rotation e o passo do usuário base.
    if (loaded.shifts.length > 0 && config.coverageReleased) {
      const restored = await applyPolicy(deps, teamId, {});
      if (!restored.ok) throw new ProviderError('unavailable', `Cobertura do Splunk não restaurada: ${restored.message}`);
      deps.logger.info({ teamId }, 'Escala publicada de novo: cobertura do Splunk restaurada');
      changed = true;
    }

    // Rotation só com o usuário base: a API não a atualiza, então horários novos recriam a rotation (senão a
    // etapa Rotação ficaria em "Atenção" para sempre). Falha aqui não derruba a sincronização dos plantões.
    if (!config.peopleRotation && config.rotationSlug && config.rotationOutdated && config.splunkTeamSlug) {
      try {
        const replaced = await withProvisionLock(deps, teamId, 'rotation', async () => {
          const coverage = await deps.withSchema((tx) => loadCoverage(tx, teamId));
          await replaceRotation(deps, provider!, teamId, config, coverage, { slug: config.rotationSlug }, startedAt);
          return true;
        });
        if (replaced === true) changed = true;
      } catch (err) {
        if (err instanceof ProviderError && SYSTEMIC.includes(err.code)) throw err;
        deps.logger.warn({ teamId, err: err instanceof Error ? err.message : 'unknown' }, 'Rotação desatualizada não recriada');
      }
    }

    const usernames = new Map<string, string | null>();
    const desired: Desired[] = [];
    for (const shift of loaded.shifts) {
      if (!usernames.has(shift.email)) usernames.set(shift.email, await provider.findUsernameByEmail(shift.email));
      const username = usernames.get(shift.email);
      if (username) desired.push({ shift, username });
      else {
        results.push({
          ...describe(shift, null),
          action: 'failed',
          error: 'Usuário não encontrado no Splunk (pelo e-mail).',
        });
      }
    }

    // Rotation com as pessoas: o plantão regular vai na rotation; só o que foge da janela (feriado, exceção
    // de data, troca de horário) continua como override sobre o usuário base.
    let overrides = desired;
    if (config.peopleRotation && config.splunkTeamSlug && desired.length > 0) {
      // Policy única: os membros que recebem no horário comercial entram na rotation, um turno cada.
      let unifiedMembers: UnifiedMember[] = [];
      if (config.unifiedPolicy) {
        // Sem a lista de membros a rotation seria recriada sem eles e os overrides de membro seriam apagados:
        // falha a execução inteira (nada muda) e a próxima repete do mesmo ponto.
        unifiedMembers = await loadUnifiedMembers(provider, teamId);
      }
      const people = await ensurePeopleRotation(
        deps,
        provider,
        teamId,
        config,
        desired.map((d) => ({ startsAt: d.shift.startsAt, endsAt: d.shift.endsAt, username: d.username })),
        startedAt,
        config.unifiedPolicy ? unifiedMembers.map((m) => m.username) : undefined,
      );
      if ('plan' in people) {
        const exceptions = new Set(people.plan.deviations.map((s) => keyOf(s.startsAt, s.endsAt, s.username)));
        overrides = desired.filter((d) => exceptions.has(keyOf(d.shift.startsAt, d.shift.endsAt, d.username)));
        for (const d of desired) {
          if (!overrides.includes(d)) results.push({ ...describe(d.shift, d.username), action: 'kept' });
        }
        if (people.replaced) {
          changed = true;
          // Primeira rotation de pessoas: liga o passo 1 da policy a ela.
          if (!config.rotationSlug) await applyPolicy(deps, teamId, {});
        }
        if (config.unifiedPolicy) {
          // O passo 1 da policy precisa apontar para a rotation (a jornada de trabalho antiga o trocava por usuários).
          const linked = await policyUsesRotation(provider, config.escalationPolicy, people.slug);
          if (!linked) {
            const relinked = await applyPolicy(deps, teamId, {});
            if (!relinked.ok) {
              throw new ProviderError('invalid', `Policy não religada à rotação: ${relinked.message}`);
            }
            if (!relinked.unchanged) changed = true;
          }
          // Policy do horário comercial que sobrou da virada por key: apaga (idempotente; falha só é registrada).
          if (config.businessHours.policySlug) {
            const removed = await removeBusinessPolicy({ ...deps, now: () => startedAt }, teamId).catch(() => null);
            if (removed && !removed.ok) {
              deps.logger.warn({ teamId, error: removed.message }, 'Policy do horário comercial não apagada');
            }
          }
          const memberOverrides = await unifiedOverrides(deps, teamId, config, people.plan.deviations, unifiedMembers, startedAt);
          overrides = [...overrides, ...memberOverrides];
        }
      } else if (config.unifiedPolicy) {
        // Na policy única os overrides de membro dependem da rotation: não há como cobrir sem ela, e seguir
        // apagaria os overrides já criados (e os recriaria na execução seguinte).
        throw new ProviderError('unavailable', `Rotação da policy única não atualizada: ${people.message}`);
      } else {
        // Sem a rotation de pessoas, os overrides cobrem tudo, como sem a opção.
        deps.logger.warn({ teamId, error: people.error }, 'Rotação com as pessoas não atualizada: overrides cobrem todos os plantões');
      }
    }

    // Fallback de plantão no turno: a 2ª chamada não pode cair em quem já foi chamado no passo 1.
    const cover = await fallbackCover(provider, teamId, config, desired);
    overrides = [...overrides, ...cover.overrides];
    for (const d of cover.uncovered) {
      results.push({
        ...describe(d.shift, d.username),
        action: 'skipped',
        error: 'Fallback de plantão neste turno e sem substituto: configure o gestor ou outro fallback.',
      });
    }

    // Reconcilia com o Splunk antes de criar: o que lá já está certo é adotado, não duplicado.
    const remote = await provider.listOverrides();
    const adopted = adoptable(
      remote,
      loaded.managed,
      overrides,
      config.baseUsername,
      config.escalationPolicy,
    );
    for (const a of adopted) {
      await deps.withSchema(
        (tx) => tx`
          insert into managed_overrides
            (public_id, team_id, policy_slug, base_username, assigned_username, starts_at, ends_at)
          values (${a.publicId}, ${teamId}, ${config.escalationPolicy}, ${a.baseUsername ?? config.baseUsername},
                  ${a.assignedUsername}, ${a.startsAt}, ${a.endsAt})
          on conflict (public_id) do nothing`,
      );
    }

    // Override que o plugin criou e sumiu do Splunk (apagado à mão): esquece o registro para recriar.
    // Só vale para registro com mais de 10 min, para a listagem ainda defasada não gerar duplicata.
    const remoteIds = new Set(remote.map((o) => o.publicId));
    const vanished = loaded.managed.filter(
      (m) =>
        !remoteIds.has(m.publicId) &&
        m.startsAt > startedAt &&
        m.createdAt !== undefined &&
        startedAt.getTime() - m.createdAt.getTime() > PRUNE_MIN_AGE_MS,
    );
    for (const m of vanished) {
      await deps.withSchema((tx) => tx`delete from managed_overrides where public_id = ${m.publicId}`);
    }
    const vanishedIds = new Set(vanished.map((m) => m.publicId));

    const plan = reconcile(
      overrides,
      [...loaded.managed.filter((m) => !vanishedIds.has(m.publicId)), ...adopted],
      startedAt,
    );
    for (const { desired: d } of plan.keep) results.push({ ...describe(d.shift, d.username), action: 'kept' });
    for (const d of plan.tooSoon) {
      results.push({
        ...describe(d.shift, d.username),
        action: 'skipped',
        error: 'Turno começa em menos de 30 minutos: o Splunk não aceita override.',
      });
    }

    // Do mais próximo para o mais distante: com o tempo esgotado, ficam adiados os plantões mais longe.
    const creates = [...plan.create].sort((a, b) => a.shift.startsAt.getTime() - b.shift.startsAt.getTime());
    for (const d of creates) {
      if (!(await hasTime())) {
        deferred++;
        results.push({ ...describe(d.shift, d.username), action: 'deferred' });
        continue;
      }
      let publicId: string | null = null;
      let assigning = false;
      try {
        publicId = await provider.createOverride({
          username: d.baseUsername ?? config.baseUsername,
          start: d.shift.startsAt.toISOString(),
          end: d.shift.endsAt.toISOString(),
        });
        assigning = true;
        await provider.assignOverride(publicId, config.escalationPolicy, d.username);
        await deps.withSchema(
          (tx) => tx`
            insert into managed_overrides
              (public_id, team_id, policy_slug, base_username, assigned_username, starts_at, ends_at)
            values (${publicId!}, ${teamId}, ${config.escalationPolicy}, ${d.baseUsername ?? config.baseUsername},
                    ${d.username}, ${d.shift.startsAt}, ${d.shift.endsAt})
            on conflict (public_id) do nothing`,
        );
        changed = true;
        results.push({ ...describe(d.shift, d.username), action: 'created' });
      } catch (err) {
        // Override criado sem atribuição fica órfão no Splunk: desfaz.
        if (publicId) await provider.deleteOverride(publicId).catch(() => undefined);
        // 5xx só na atribuição é do par turno/usuário (o POST funcionou): falha o item e segue, em vez de
        // abortar a execução; o breaker do provider ainda pausa se o Splunk estiver fora de verdade.
        const itemFailure = assigning && err instanceof ProviderError && err.code === 'unavailable' && (err.status ?? 0) >= 500;
        if (!itemFailure && err instanceof ProviderError && SYSTEMIC.includes(err.code)) throw err;
        results.push({
          ...describe(d.shift, d.username),
          action: 'failed',
          error: itemFailure ? `Atribuição para ${d.username} recusada pelo Splunk. ${messageOf(err)}` : messageOf(err),
        });
      }
    }

    const batches = summarizeBatches(results, startedAt, config.batchDays);
    if (batches.length > 0) deps.logger.info({ teamId, correlationId, batchDays: config.batchDays, batches }, 'Lotes agendados no Splunk');

    for (const m of plan.remove) {
      if (!(await hasTime())) {
        deferred++;
        results.push({ ...removedRow(m), action: 'deferred' });
        continue;
      }
      try {
        await provider.deleteOverride(m.publicId);
        await deps.withSchema((tx) => tx`delete from managed_overrides where public_id = ${m.publicId}`);
        changed = true;
        results.push({
          start: m.startsAt.toISOString(),
          end: m.endsAt.toISOString(),
          userId: null,
          userName: null,
          splunkUsername: m.assignedUsername,
          action: 'removed',
        });
      } catch (err) {
        if (err instanceof ProviderError && SYSTEMIC.includes(err.code)) throw err;
        results.push({
          start: m.startsAt.toISOString(),
          end: m.endsAt.toISOString(),
          userId: null,
          userName: null,
          splunkUsername: m.assignedUsername,
          action: 'failed',
          error: messageOf(err),
        });
      }
    }

    let released: ReleaseOutcome | 'busy' | null = null;
    if (loaded.shifts.length === 0 && deferred === 0) {
      const outcome = await withProvisionLock(deps, teamId, 'policy', () => releaseCoverage(deps, provider!, teamId, config));
      released = typeof outcome === 'string' ? outcome : 'busy';
      if (released === 'released') changed = true;
    }

    if (deferred > 0) {
      errorMessage = `${deferred} item(ns) adiado(s) para a próxima execução (tempo desta execução esgotado).`;
    }
    const failures = results.filter((r) => r.action === 'failed' || r.action === 'skipped').length;
    if (results.length === 0) {
      status = 'skipped';
      errorMessage = `Nenhum turno publicado no período.${RELEASE_NOTE[released ?? 'already']}`;
    } else if (failures > 0) {
      status = failures === results.length ? 'failed' : 'partial';
      errorCode = 'items_failed';
      errorMessage = `${failures} de ${results.length} itens não puderam ser aplicados.`;
    }
  } catch (err) {
    status = 'failed';
    if (err instanceof ProviderError) {
      errorCode = err.code;
      errorMessage = err.message;
      deps.logger.warn(
        // `detail` (corpo cru do Splunk) só aqui no log; não entra em error_message nem na resposta.
        { teamId, correlationId, trigger, code: err.code, status: err.status, err: err.message, detail: err.detail },
        'Sync do Splunk falhou',
      );
    } else {
      errorCode = 'internal';
      errorMessage = 'Erro inesperado na sincronização.';
      deps.logger.error({ teamId, err: err instanceof Error ? err.message : 'unknown' }, 'Falha inesperada no sync do Splunk');
    }
  }

  // Fase C: conclui o registro do histórico, solta a trava e, se deu problema, avisa o fallback.
  const finishedAt = deps.now();
  return deps.withSchema(async (tx): Promise<RunSummary> => {
    let fallbackApplied = false;
    if ((status === 'failed' || status === 'partial') && config.fallbackUserIds.length > 0) {
      fallbackApplied = (await notifyFallback(deps, tx, teamId, config, status, errorMessage, results, startedAt)) > 0;
    }
    await tx`
      update sync_runs
      set status = ${status}, changed = ${changed}, fallback_applied = ${fallbackApplied},
          assignments = ${JSON.stringify(results)}::text::jsonb, error_code = ${errorCode},
          error_message = ${errorMessage}, finished_at = ${finishedAt}
      where id = ${loaded.runId}`;
    // Turnos além dos 90 dias: guarda quando o primeiro passa a caber, para o job sincronizar nesse momento.
    await tx`
      update team_config
      set pending_shifts = ${loaded.pending.count},
          next_window_at = ${loaded.pending.firstStartsAt ? windowEntryAt(loaded.pending.firstStartsAt) : null}
      where team_id = ${teamId}`;
    // Falha numa execução disparada por mudança na escala: pede nova tentativa daqui a ~1 hora.
    if (deferred > 0 && status !== 'failed') {
      // Continua o que sobrou logo (depois do debounce), sem esperar a releitura periódica.
      await tx`update team_config set sync_lock_until = null, sync_requested_at = now() where team_id = ${teamId}`;
    } else if (trigger === 'schedule-impact' && (status === 'failed' || status === 'partial')) {
      await tx`
        update team_config
        set sync_lock_until = null, sync_requested_at = now() + interval '58 minutes'
        where team_id = ${teamId}`;
    } else {
      await tx`update team_config set sync_lock_until = null where team_id = ${teamId}`;
    }
    const count = (a: AssignmentAction) => results.filter((r) => r.action === a).length;
    deps.logger.info(
      {
        teamId,
        correlationId,
        status,
        changed,
        trigger,
        durationMs: finishedAt.getTime() - startedAt.getTime(),
        created: count('created'),
        kept: count('kept'),
        removed: count('removed'),
        failed: count('failed'),
        deferred,
        splunk: provider?.stats?.(),
      },
      'Sincronização com o Splunk concluída',
    );
    return {
      id: loaded.runId,
      status,
      trigger,
      changed,
      fallbackApplied,
      message: errorMessage,
      assignments: results,
    };
  });
}

const RELEASE_NOTE: Record<ReleaseOutcome | 'busy', string> = {
  released: ' Cobertura do Splunk esvaziada: rotation removida e passo 1 só com o fallback.',
  already: '',
  never_scheduled: '',
  no_fallback: ' Cobertura mantida: sem fallback com conta no Splunk, a política ficaria sem ninguém.',
  blocked: ' Cobertura mantida: a política tem passos que o plugin não criou.',
  busy: ' Cobertura não esvaziada: outra operação na política estava em andamento.',
};

/** Overrides sobre os membros no horário comercial (exceção de data e ausência), prontos para o reconcile. */
async function unifiedOverrides(
  deps: SyncDeps,
  teamId: string,
  config: ConfigDto,
  deviations: PlanShift[],
  members: UnifiedMember[],
  now: Date,
): Promise<Desired[]> {
  if (members.length === 0) return [];
  const to = horizonEnd(now, reachDays(config.horizonDays));
  const { hours, absences } = await deps.withSchema(async (tx) => ({
    hours: await loadWeekdayHours(tx, teamId),
    absences: await loadAbsences(
      tx,
      members.map((m) => m.userId),
      now,
      to,
    ),
  }));
  return buildMemberOverrides({ hours, members, deviations, absences, now, horizonDays: reachDays(config.horizonDays), baseUsername: config.baseUsername }).map((o) => ({
    shift: { startsAt: o.start, endsAt: o.end, userId: o.member.userId, userName: o.member.name, email: '' },
    username: o.replacement,
    baseUsername: o.member.username,
  }));
}

/** Overrides que trocam o fallback de plantão por um substituto (próximo da lista ou gestor), por turno. */
async function fallbackCover(
  provider: OnCallProvider,
  teamId: string,
  config: ConfigDto,
  desired: Desired[],
): Promise<FallbackCover> {
  if (config.fallbackUserIds.length === 0) return { overrides: [], uncovered: [] };
  const ids = config.fallbackManagerId ? [...config.fallbackUserIds, config.fallbackManagerId] : config.fallbackUserIds;
  const people = await core().peopleByIds(teamId, ids);
  const resolve = async (id: string): Promise<FallbackUser | null> => {
    const person = people.find((p) => p.id === id);
    if (!person) return null;
    const username = await provider.findUsernameByEmail(person.email);
    return username ? { userId: id, username } : null;
  };
  const fallbacks: FallbackUser[] = [];
  for (const id of config.fallbackUserIds) {
    const user = await resolve(id);
    if (user) fallbacks.push(user);
  }
  const manager = config.fallbackManagerId ? await resolve(config.fallbackManagerId) : null;
  return buildFallbackCover({ shifts: desired, fallbacks, strategy: config.fallbackOnDutyStrategy, manager });
}

/** Turnos que começam depois da janela do Splunk, até o fim do horizonte: ainda não podem ser agendados. */
async function loadPending(
  teamId: string,
  from: Date,
  to: Date,
  offsetMinutes: number,
): Promise<Loaded['pending']> {
  if (to <= from) return { count: 0, firstStartsAt: null };
  const shifts = (await loadShifts(teamId, from, to, offsetMinutes)).filter((s) => s.startsAt >= from);
  const first = shifts.reduce<Date | null>((min, s) => (min === null || s.startsAt < min ? s.startsAt : min), null);
  return { count: shifts.length, firstStartsAt: first };
}

const removedRow = (m: Managed) => ({
  start: m.startsAt.toISOString(),
  end: m.endsAt.toISOString(),
  userId: null,
  userName: null,
  splunkUsername: m.assignedUsername,
});

const describe = (shift: Shift, splunkUsername: string | null) => ({
  start: shift.startsAt.toISOString(),
  end: shift.endsAt.toISOString(),
  userId: shift.userId,
  userName: shift.userName,
  splunkUsername,
});

const messageOf = (err: unknown) =>
  err instanceof ProviderError ? err.message : 'Falha ao aplicar no Splunk.';

/** Avisa por e-mail os usuários extras do fallback; devolve quantos foram enfileirados. */
async function notifyFallback(
  deps: SyncDeps,
  tx: PluginTx,
  teamId: string,
  config: ConfigDto,
  status: RunStatus,
  message: string | null,
  results: AssignmentResult[],
  at: Date,
): Promise<number> {
  const recipients = await core().peopleByIds(teamId, config.fallbackUserIds);
  const teamName = await core().teamName(teamId);
  const problems = results
    .filter((r) => r.action === 'failed' || r.action === 'skipped')
    .slice(0, 10)
    .map((r) => `${r.start.slice(0, 16).replace('T', ' ')}Z ${r.userName ?? r.splunkUsername ?? ''}: ${r.error ?? ''}`);
  const day = localDateString(at);
  for (const person of recipients) {
    await deps.enqueueEmail(tx, {
      to: person.email,
      subject: `Splunk On-Call: troca de plantonista ${status === 'failed' ? 'falhou' : 'parcial'} (${teamName})`,
      heading: 'Atenção: quem recebe a chamada pode estar errado',
      paragraphs: [
        `Olá, ${person.name}. Você está como fallback da equipe ${teamName} na integração com o Splunk On-Call.`,
        message ?? 'A sincronização da escala com o Splunk teve problemas.',
        'Confira quem está de plantão e, se necessário, ajuste no Splunk.',
      ],
      lines: problems,
      dedupeKey: `sync-problem:${teamId}:${day}:${person.id}`,
    });
  }
  return recipients.length;
}
