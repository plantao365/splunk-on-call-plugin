/*
 * Janela e frequência de leitura da escala (America/Sao_Paulo é o fuso das escalas do Plantão365).
 *  - A troca da chamada acontece no início de cada plantão (mais o deslocamento configurado),
 *    então o plugin não tem horário fixo: ele lê a escala publicada e agenda no Splunk todos os
 *    turnos dos próximos dias. O Splunk só aceita overrides com mais de 30 minutos de antecedência.
 *  - Mudanças na escala disparam nova leitura por evento; a releitura periódica é só uma rede
 *    de segurança (ex.: escala publicada sem evento, override apagado à mão no Splunk).
 */

export const TIME_ZONE = 'America/Sao_Paulo';

/** Quanto da escala à frente o plugin agenda no Splunk, por padrão (configurável por equipe). */
export const DEFAULT_HORIZON_DAYS = 14;
/** Maior horizonte aceito. O Splunk não documenta limite de antecedência para override; este teto é nosso. */
export const MAX_HORIZON_DAYS = 90;
/** Maior deslocamento aceito (12 h) para mais ou para menos. */
export const MAX_OFFSET_MINUTES = 720;
/** Intervalo máximo sem sincronização bem-sucedida (padrão; configurável por equipe). */
export const REFRESH_INTERVAL_MS = 6 * 60 * 60_000;

/** Frequência do sync por equipe, em minutos. Os padrões reproduzem o comportamento anterior. */
export interface SyncSchedule {
  /** Releitura periódica (rede de segurança); desligada, só evento e sincronização manual rodam. */
  refreshEnabled: boolean;
  refreshIntervalMinutes: number;
  /** Nova tentativa depois de falha ou sync parcial. */
  retryEnabled: boolean;
  retryIntervalMinutes: number;
  /** Espera de equipe sem turnos publicados. */
  skippedRetryMinutes: number;
}

export const DEFAULT_SYNC_SCHEDULE: SyncSchedule = {
  refreshEnabled: true,
  refreshIntervalMinutes: 360,
  retryEnabled: true,
  retryIntervalMinutes: 60,
  skippedRetryMinutes: 360,
};

/** Limites aceitos (minutos). */
export const SYNC_SCHEDULE_LIMITS = {
  refreshIntervalMinutes: { min: 15, max: 1440 },
  retryIntervalMinutes: { min: 5, max: 1440 },
  skippedRetryMinutes: { min: 15, max: 1440 },
} as const;

const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Fim da janela agendada: `days` (padrão DEFAULT_HORIZON_DAYS) à frente de `now`. */
export function horizonEnd(now: Date, days: number = DEFAULT_HORIZON_DAYS): Date {
  return new Date(now.getTime() + days * 24 * 3600_000);
}

/** Vence quando nunca houve sucesso ou o último passou do intervalo de releitura. */
export function isRefreshDue(now: Date, lastSuccessAt: Date | null, intervalMs: number = REFRESH_INTERVAL_MS): boolean {
  return lastSuccessAt === null || now.getTime() - lastSuccessAt.getTime() >= intervalMs;
}

/** Próxima leitura periódica: agora se já venceu, senão o último sucesso mais o intervalo. */
export function nextRefreshAt(now: Date, lastSuccessAt: Date | null, intervalMs: number = REFRESH_INTERVAL_MS): Date {
  return isRefreshDue(now, lastSuccessAt, intervalMs) ? now : new Date(lastSuccessAt!.getTime() + intervalMs);
}

/** Data local (AAAA-MM-DD) de um instante, para as colunas `date` do histórico. */
export function localDateString(date: Date): string {
  return formatter.format(date);
}
