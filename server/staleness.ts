import { getConfig } from './config.js';
import { localDateString, type SyncSchedule } from './refresh.js';
import { core } from './core.js';
import { loadManaged, loadShifts, type Managed, type Shift, type SyncDeps } from './sync.js';

/*
 * Alerta de integração parada ou defasada. O e-mail de fallback do sync só sai quando um sync roda e
 * falha; se o job parar, ou se um turno iminente ficar sem override, ninguém seria avisado e a chamada
 * iria para a pessoa errada. Este verificador roda por fora do sync e avisa os usuários de fallback
 * (no máximo um e-mail por pessoa, tipo e dia).
 */

/** Sem sync com sucesso há mais que isso (com a integração ativa) é alerta. */
export const STALE_AFTER_MS = 12 * 60 * 60_000;
/** Turno que já está rodando ou começa dentro desta janela precisa ter override. */
export const UNCOVERED_WINDOW_MS = 2 * 60 * 60_000;

/**
 * Limite de defasagem da equipe: no mínimo STALE_AFTER_MS e nunca menos que duas releituras
 * periódicas, para o alerta não disparar com intervalo configurado longo. Sem releitura
 * periódica o sync depende de evento ou de clique, e o alerta de defasagem fica desligado.
 */
export const staleAfterMs = (schedule?: Pick<SyncSchedule, 'refreshEnabled' | 'refreshIntervalMinutes'>): number | null => {
  if (!schedule) return STALE_AFTER_MS;
  if (!schedule.refreshEnabled) return null;
  return Math.max(STALE_AFTER_MS, 2 * schedule.refreshIntervalMinutes * 60_000);
};

/** Defasado: último sucesso (ou, se nunca houve, o momento em que a integração foi salva) passou do limite. */
export const isStale = (
  now: Date,
  lastSuccess: Date | null,
  since: Date,
  schedule?: Pick<SyncSchedule, 'refreshEnabled' | 'refreshIntervalMinutes'>,
): boolean => {
  const limit = staleAfterMs(schedule);
  return limit !== null && now.getTime() - (lastSuccess ?? since).getTime() > limit;
};

const keyOf = (start: Date, end: Date) => `${start.toISOString()}|${end.toISOString()}`;

/** Turnos sem nenhum override do plugin na mesma janela. */
export const uncoveredShifts = (shifts: Shift[], managed: Managed[]): Shift[] => {
  const covered = new Set(managed.map((m) => keyOf(m.startsAt, m.endsAt)));
  return shifts.filter((s) => !covered.has(keyOf(s.startsAt, s.endsAt)));
};

interface Row {
  team_id: string;
  updated_at: Date;
  last_success: Date | null;
}

/** Envia os alertas vencidos; devolve quantos e-mails foram enfileirados. Nunca lança. */
export async function alertStaleTeams(deps: SyncDeps): Promise<number> {
  const now = deps.now();
  let sent = 0;
  try {
    const teams = await deps.withSchema((tx) =>
      tx<Row[]>`
        select c.team_id::text as team_id, c.updated_at,
          (select max(r.finished_at) from sync_runs r where r.team_id = c.team_id and r.status = 'success') as last_success
        from team_config c where c.enabled`,
    );
    for (const row of teams) {
      try {
        sent += await alertTeam(deps, row, now);
      } catch (err) {
        deps.logger.error({ teamId: row.team_id, err: err instanceof Error ? err.message : 'unknown' }, 'Verificação de sync defasado falhou');
      }
    }
  } catch (err) {
    deps.logger.error({ err: err instanceof Error ? err.message : 'unknown' }, 'Verificação de sync defasado não leu as equipes');
  }
  return sent;
}

async function alertTeam(deps: SyncDeps, row: Row, now: Date): Promise<number> {
  return deps.withSchema(async (tx) => {
    const config = await getConfig(tx, row.team_id);
    if (!config.escalationPolicy || !config.baseUsername || config.fallbackUserIds.length === 0) return 0;

    const problems: { kind: 'stale' | 'uncovered'; message: string; lines: string[] }[] = [];
    if (isStale(now, row.last_success, row.updated_at, config)) {
      const since = row.last_success ? `desde ${row.last_success.toISOString().slice(0, 16).replace('T', ' ')}Z` : 'nunca';
      problems.push({
        kind: 'stale',
        message: `A sincronização com o Splunk não tem sucesso (${since}). Confira a integração.`,
        lines: [],
      });
    }
    const to = new Date(now.getTime() + UNCOVERED_WINDOW_MS);
    const shifts = await loadShifts(row.team_id, now, to, config.handoffOffsetMinutes);
    const missing = uncoveredShifts(shifts, await loadManaged(tx, row.team_id, config.escalationPolicy));
    if (missing.length > 0) {
      problems.push({
        kind: 'uncovered',
        message: `${missing.length} plantão(ões) começam em breve (ou já começaram) sem a troca de chamada agendada no Splunk.`,
        lines: missing.slice(0, 10).map((s) => `${s.startsAt.toISOString().slice(0, 16).replace('T', ' ')}Z ${s.userName}`),
      });
    }
    if (problems.length === 0) return 0;

    const recipients = await core().peopleByIds(row.team_id, config.fallbackUserIds);
    const [team] = await tx<{ name: string }[]>`select name from teams where id = ${row.team_id}`;
    const day = localDateString(now);
    let sent = 0;
    for (const p of problems) {
      for (const person of recipients) {
        await deps.enqueueEmail(tx, {
          to: person.email,
          subject: `Splunk On-Call: ${p.kind === 'stale' ? 'sincronização parada' : 'plantão sem troca agendada'} (${team?.name ?? 'equipe'})`,
          heading: 'Atenção: quem recebe a chamada pode estar errado',
          paragraphs: [`Olá, ${person.name}. Você está como fallback da equipe ${team?.name ?? ''}.`, p.message],
          lines: p.lines,
          dedupeKey: `sync-${p.kind}:${row.team_id}:${day}:${person.id}`,
        });
        sent++;
      }
    }
    deps.logger.warn({ teamId: row.team_id, kinds: problems.map((p) => p.kind), sent }, 'Alerta de sync defasado enviado');
    return sent;
  });
}
