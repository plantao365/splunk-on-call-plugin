import type { PluginTx } from '@plantao365/plugin-sdk';
import type { WeekDay } from './provider/types.js';

/*
 * Janelas de cobertura da rotation. Não são configuradas no plugin: vêm do cadastro de horário do
 * plantão do Plantão365 (Gestão > Escala), por dia da semana. Exceções por data e feriados não
 * entram: a rotation só conhece dia da semana e horário, e eles são cobertos pelos overrides.
 */

/** Dia da semana como o core numera (0 = domingo) -> código da API do Splunk. */
const WEEKDAY_CODE: WeekDay[] = ['su', 'm', 't', 'w', 'th', 'f', 'sa'];
const WEEKDAY_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
/** Ordem de exibição e de criação: segunda a domingo. */
const DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** Padrão do core quando a equipe não cadastrou horário (DEFAULT_SHIFT_TIMES). */
const DEFAULT_WEEKDAY = { start: 18, end: 8 };
const DEFAULT_WEEKEND = { start: 8, end: 8 };

/** Dias da semana com o mesmo início e fim, que viram um turno da rotation. */
export interface CoverageGroup {
  days: WeekDay[];
  /** Ex.: "Seg, Ter, Qua". */
  label: string;
  /** HH:MM, hora local de São Paulo. */
  start: string;
  end: string;
}

const hhmm = (minutes: number) => {
  const m = (minutes + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/**
 * Fim do plantão em HH:MM. Início igual ao fim é plantão de 24h; o Splunk não aceita turno com
 * início igual ao fim, então termina um minuto antes (08:00 a 07:59).
 */
export function windowOf(startHour: number, endHour: number): { start: string; end: string } {
  const start = startHour * 60;
  const end = endHour * 60;
  return { start: hhmm(start), end: hhmm(end === start ? end - 1 : end) };
}

export function groupCoverage(
  hours: Map<number, { start: number; end: number }>,
): CoverageGroup[] {
  const groups = new Map<string, { weekdays: number[]; start: string; end: string }>();
  for (const weekday of DISPLAY_ORDER) {
    const h = hours.get(weekday);
    if (!h) continue;
    const w = windowOf(h.start, h.end);
    const key = `${w.start}-${w.end}`;
    const group = groups.get(key) ?? { weekdays: [], ...w };
    group.weekdays.push(weekday);
    groups.set(key, group);
  }
  return [...groups.values()].map((g) => ({
    days: g.weekdays.map((d) => WEEKDAY_CODE[d]!),
    label: g.weekdays.map((d) => WEEKDAY_SHORT[d]).join(', '),
    start: g.start,
    end: g.end,
  }));
}

/** Horário de cada dia da semana: o do dia, senão o do tipo de dia (útil ou fim de semana), senão o padrão. */
export async function loadWeekdayHours(tx: PluginTx, teamId: string): Promise<Map<number, { start: number; end: number }>> {
  const types = await tx<{ day_type: string; start_hour: number; end_hour: number }[]>`
    select day_type, start_hour, end_hour from shift_settings
    where team_id = ${teamId} and day_type in ('weekday', 'weekend')`;
  const perDay = await tx<{ weekday: number; start_hour: number; end_hour: number }[]>`
    select weekday, start_hour, end_hour from shift_weekday_times where team_id = ${teamId}`;
  const ofType = (type: 'weekday' | 'weekend') => {
    const row = types.find((t) => t.day_type === type);
    if (row) return { start: row.start_hour, end: row.end_hour };
    return type === 'weekday' ? DEFAULT_WEEKDAY : DEFAULT_WEEKEND;
  };
  const hours = new Map<number, { start: number; end: number }>();
  for (const weekday of DISPLAY_ORDER) {
    const own = perDay.find((r) => r.weekday === weekday);
    hours.set(
      weekday,
      own ? { start: own.start_hour, end: own.end_hour } : ofType(weekday === 0 || weekday === 6 ? 'weekend' : 'weekday'),
    );
  }
  return hours;
}

export async function loadCoverage(tx: PluginTx, teamId: string): Promise<CoverageGroup[]> {
  return groupCoverage(await loadWeekdayHours(tx, teamId));
}
