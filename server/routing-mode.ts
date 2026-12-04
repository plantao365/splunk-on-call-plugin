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

const parts = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Janela que começa neste dia: plantão que não passa da meia-noite ou o trecho dela até a meia-noite. */
const inHead = (w: { start: number; end: number }, minutes: number) =>
  w.end > w.start ? minutes >= w.start * 60 && minutes < w.end * 60 : minutes >= w.start * 60;
/** Trecho da janela do dia anterior que atravessa a meia-noite (início igual ao fim é 24 h). */
const inTail = (w: { start: number; end: number }, minutes: number) => w.end <= w.start && minutes < w.end * 60;

/** Janela de plantão que começa na data. */
export type Window = { start: number; end: number };

/** Ajustes do core além do horário por dia da semana: horário de feriado e exceções por data. */
export interface WindowExtras {
  /** Horário de plantão em feriado (padrão do core: 8h às 8h, 24 h). */
  holidayWindow?: Window;
  /** Exceção de horário por data (AAAA-MM-DD), ex.: véspera de Natal com plantão a partir das 12h. */
  exceptions?: ReadonlyMap<string, Window>;
}

const DEFAULT_HOLIDAY_WINDOW: Window = { start: 8, end: 8 };

const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/**
 * Janela de plantão de uma data, na mesma precedência do core: exceção da data, feriado (horário de
 * feriado), senão o horário do dia da semana.
 */
function windowFor(date: string, hours: WeekdayHours, holidays: ReadonlySet<string>, extras: WindowExtras): Window | undefined {
  const exception = extras.exceptions?.get(date);
  if (exception) return exception;
  if (holidays.has(date)) return extras.holidayWindow ?? DEFAULT_HOLIDAY_WINDOW;
  return hours.get(weekdayOf(date));
}

/** Modo vigente em `now` (hora de São Paulo). `holidays` são datas AAAA-MM-DD. */
export function routingModeAt(
  now: Date,
  hours: WeekdayHours,
  holidays: ReadonlySet<string>,
  extras: WindowExtras = {},
): RoutingMode {
  const p = Object.fromEntries(parts.formatToParts(now).map((x) => [x.type, x.value]));
  const minutes = Number(p.hour) * 60 + Number(p.minute);
  const today = windowFor(localDateString(now), hours, holidays, extras);
  const yesterday = windowFor(localDateString(new Date(now.getTime() - 24 * 3600_000)), hours, holidays, extras);
  if (today && inHead(today, minutes)) return 'oncall';
  if (yesterday && inTail(yesterday, minutes)) return 'oncall';
  return 'business';
}

/** Feriados cadastrados no Plantão365 (nacionais, estaduais e municipais: o cadastro é único). */
export async function loadHolidays(tx: PluginTx): Promise<Set<string>> {
  const rows = await tx<{ date: string }[]>`select distinct date::text as date from holidays`;
  return new Set(rows.map((r) => r.date));
}

/** Horário de feriado e exceções por data da equipe (de ontem em diante). */
export async function loadWindowExtras(tx: PluginTx, teamId: string, now: Date): Promise<WindowExtras> {
  const [holiday] = await tx<{ start_hour: number; end_hour: number }[]>`
    select start_hour, end_hour from shift_settings where team_id = ${teamId} and day_type = 'holiday'`;
  const since = localDateString(new Date(now.getTime() - 24 * 3600_000));
  const rows = await tx<{ date: string; start_hour: number; end_hour: number }[]>`
    select date::text as date, start_hour, end_hour from shift_exceptions
    where team_id = ${teamId} and date >= ${since}::date`;
  return {
    ...(holiday ? { holidayWindow: { start: holiday.start_hour, end: holiday.end_hour } } : {}),
    exceptions: new Map(rows.map((r) => [r.date, { start: r.start_hour, end: r.end_hour }])),
  };
}

export async function currentRoutingMode(tx: PluginTx, teamId: string, now: Date): Promise<RoutingMode> {
  return routingModeAt(
    now,
    await loadWeekdayHours(tx, teamId),
    await loadHolidays(tx),
    await loadWindowExtras(tx, teamId, now),
  );
}
