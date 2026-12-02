import type { Cadence } from './config.js';

/*
 * Cadência de sincronização em America/Sao_Paulo (o fuso das escalas do Plantão365).
 *  - Ciclo: a janela de tempo em que o plugin deve sincronizar uma vez (dia, semana de segunda
 *    a domingo ou mês), a partir da hora configurada.
 *  - Horizonte: até o fim da próxima unidade (amanhã, semana seguinte, mês seguinte). Cada
 *    sincronização já cobre o turno que começa logo depois dela, e o Splunk só aceita overrides
 *    com mais de 30 minutos de antecedência.
 */

export const TIME_ZONE = 'America/Sao_Paulo';

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
  weekday: 'short',
});

const WEEKDAY: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  weekday: number;
  asUtc: number;
}

function localParts(ms: number): LocalParts {
  const map: Record<string, string> = {};
  for (const p of formatter.formatToParts(new Date(ms))) map[p.type] = p.value;
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour);
  return {
    year,
    month,
    day,
    hour,
    weekday: WEEKDAY[map.weekday!]!,
    asUtc: Date.UTC(year, month - 1, day, hour, Number(map.minute), Number(map.second)),
  };
}

/** Instante em que o relógio de São Paulo marca `year-month-day hour:00` (dia/mês podem estourar). */
function localToInstant(year: number, month: number, day: number, hour = 0): number {
  const guess = Date.UTC(year, month - 1, day, hour);
  let result = guess - (localParts(guess).asUtc - Math.floor(guess / 1000) * 1000);
  // Segunda passada: o deslocamento pode mudar entre o palpite e o resultado (horário de verão).
  result = guess - (localParts(result).asUtc - Math.floor(result / 1000) * 1000);
  return result;
}

/** Início (meia-noite local) da unidade da cadência que contém `now`. */
function unitStart(cadence: Cadence, now: Date): LocalParts & { instant: number } {
  const p = localParts(now.getTime());
  if (cadence === 'daily') return { ...p, instant: localToInstant(p.year, p.month, p.day) };
  if (cadence === 'weekly') {
    const day = p.day - (p.weekday - 1);
    return { ...p, instant: localToInstant(p.year, p.month, day) };
  }
  return { ...p, instant: localToInstant(p.year, p.month, 1) };
}

/** `n` unidades depois do início da unidade atual (meia-noite local). */
function unitOffset(cadence: Cadence, now: Date, n: number): number {
  const p = localParts(now.getTime());
  if (cadence === 'daily') return localToInstant(p.year, p.month, p.day + n);
  if (cadence === 'weekly') return localToInstant(p.year, p.month, p.day - (p.weekday - 1) + 7 * n);
  return localToInstant(p.year, p.month + n, 1);
}

/** Quando o ciclo atual passa a valer: início da unidade mais a hora configurada. */
export function cycleStart(cadence: Cadence, runHour: number, now: Date): Date {
  const p = localParts(unitStart(cadence, now).instant + 12 * 3600_000);
  if (cadence === 'daily') return new Date(localToInstant(p.year, p.month, p.day, runHour));
  if (cadence === 'weekly') {
    return new Date(localToInstant(p.year, p.month, p.day - (p.weekday - 1), runHour));
  }
  return new Date(localToInstant(p.year, p.month, 1, runHour));
}

/** Vence quando já passou da hora do ciclo e não houve sucesso desde então (inclui recuperar atraso). */
export function isCycleDue(
  cadence: Cadence,
  runHour: number,
  now: Date,
  lastSuccessAt: Date | null,
): boolean {
  const start = cycleStart(cadence, runHour, now);
  return now >= start && (lastSuccessAt === null || lastSuccessAt < start);
}

/** Próximo ciclo: agora se já venceu, senão a hora do ciclo da unidade seguinte. */
export function nextCycleAt(
  cadence: Cadence,
  runHour: number,
  now: Date,
  lastSuccessAt: Date | null,
): Date {
  if (isCycleDue(cadence, runHour, now, lastSuccessAt)) return now;
  const current = cycleStart(cadence, runHour, now);
  if (now < current) return current;
  const nextUnit = new Date(unitOffset(cadence, now, 1) + 12 * 3600_000);
  return cycleStart(cadence, runHour, nextUnit);
}

/** Fim do horizonte: meia-noite local do fim da próxima unidade. */
export function horizonEnd(cadence: Cadence, now: Date): Date {
  return new Date(unitOffset(cadence, now, 2));
}

/** Data local (AAAA-MM-DD) de um instante, para as colunas `date` do histórico. */
export function localDateString(date: Date): string {
  const p = localParts(date.getTime());
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}
