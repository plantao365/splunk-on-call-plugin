import type { PluginTx } from '@plantao365/plugin-sdk';
import { loadWeekdayHours } from './coverage.js';
import { localDateString, TIME_ZONE } from './refresh.js';

/*
 * Modo de roteamento por horário. Vem só dos cadastros do Plantão365:
 *  - `oncall`: dentro da janela do plantão da equipe (ex.: dias úteis 18h às 8h, fim de semana 24 h)
 *    ou em feriado (o dia todo): só o plantonista e o fallback são acionados;
 *  - `business`: fora da janela do plantão num dia útil: o time todo é acionado ao mesmo tempo.
 */

export type RoutingMode = 'business' | 'oncall';
export type WeekdayHours = Map<number, { start: number; end: number }>;

const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const parts = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Janela que começa neste dia: plantão que não passa da meia-noite ou o trecho dela até a meia-noite. */
const inHead = (w: { start: number; end: number }, minutes: number) =>
  w.end > w.start ? minutes >= w.start * 60 && minutes < w.end * 60 : minutes >= w.start * 60;
/** Trecho da janela do dia anterior que atravessa a meia-noite (início igual ao fim é 24 h). */
const inTail = (w: { start: number; end: number }, minutes: number) => w.end <= w.start && minutes < w.end * 60;

/** Modo vigente em `now` (hora de São Paulo). `holidays` são datas AAAA-MM-DD. */
export function routingModeAt(now: Date, hours: WeekdayHours, holidays: ReadonlySet<string>): RoutingMode {
  const p = Object.fromEntries(parts.formatToParts(now).map((x) => [x.type, x.value]));
  const weekday = WEEKDAY_INDEX[p.weekday!] ?? 0;
  const minutes = Number(p.hour) * 60 + Number(p.minute);
  if (holidays.has(localDateString(now))) return 'oncall';
  const today = hours.get(weekday);
  const yesterday = hours.get((weekday + 6) % 7);
  if (today && inHead(today, minutes)) return 'oncall';
  if (yesterday && inTail(yesterday, minutes)) return 'oncall';
  return 'business';
}

/** Feriados cadastrados no Plantão365 (nacionais, estaduais e municipais: o cadastro é único). */
export async function loadHolidays(tx: PluginTx): Promise<Set<string>> {
  const rows = await tx<{ date: string }[]>`select distinct date::text as date from holidays`;
  return new Set(rows.map((r) => r.date));
}

export async function currentRoutingMode(tx: PluginTx, teamId: string, now: Date): Promise<RoutingMode> {
  return routingModeAt(now, await loadWeekdayHours(tx, teamId), await loadHolidays(tx));
}
