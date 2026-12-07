import type { RotationShiftInput, WeekDay } from './provider/types.js';

/*
 * Rotation com as pessoas reais do plantão. O Splunk só tem turnos recorrentes (sem data de fim), então
 * cada janela regular de cada dia da semana vira um turno de máscara de um dia só e `duration = 7`, cuja
 * lista de membros traz o plantonista de cada semana, na ordem. Assim o período `k` do turno é a semana
 * `k` e a lista avança por semana de calendário, sem depender de dias ativos da máscara.
 *
 * O que foge do padrão (feriado, exceção de data, férias coletivas, troca de horário) não cabe na máscara:
 * a posição da semana leva o usuário base (placeholder) e o plantão real entra como override sobre ele.
 * Para o override ter quem substituir, turnos de "cobertura base" mantêm o usuário base nos intervalos
 * fora das janelas regulares (nesses horários o horário comercial roteia para outra policy).
 */

const TIME_ZONE = 'America/Sao_Paulo';
const DAY_MS = 86_400_000;
/** Offset fixo de São Paulo (sem horário de verão). */
const SP_OFFSET_MS = 3 * 3_600_000;

const WEEK_CODE: WeekDay[] = ['su', 'm', 't', 'w', 'th', 'f', 'sa'];
const WEEK_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

/** Gaps menores que isso (ex.: o minuto entre 07:59 e 08:00 de um plantão de 24 h) não ganham cobertura base. */
const MIN_GAP_MINUTES = 5;

/**
 * Versão do desenho da rotation criada. Sobe quando o formato muda de um jeito que exige recriar a rotation
 * existente (retrato sem a versão conta como desatualizado).
 * 2: todos os turnos usam hoje 00:00 como `start`.
 */
const LAYOUT = 2;

export interface PlanShift {
  startsAt: Date;
  endsAt: Date;
  username: string;
}

export interface WeekdayHour {
  start: number;
  end: number;
}

export interface PeoplePlan {
  shifts: RotationShiftInput[];
  /** Plantões publicados que não batem com uma janela regular: precisam de override sobre o usuário base. */
  deviations: PlanShift[];
  /** Plantonista por data (início do plantão regular) quando a data bate com a janela; datas fora disso levam o usuário base. */
  assignments: Record<string, string>;
  /** Última data de início de plantão coberta pelas listas. */
  until: string;
}

/** Retrato do que foi criado no Splunk, para decidir se precisa recriar. */
export interface PeopleSnapshot {
  kind: 'people';
  layout?: number;
  baseUsername: string;
  windows: string;
  assignments: Record<string, string>;
  until: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const hhmm = (minutes: number) => `${pad(Math.floor(((minutes % 1440) + 1440) % 1440 / 60))}:${pad(((minutes % 60) + 60) % 60)}`;

/** Meia-noite local (São Paulo) da data AAAA-MM-DD, em epoch ms. */
export const localMidnight = (date: string): number => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d) + SP_OFFSET_MS;
};

export const localDate = (epochMs: number): string => {
  const l = new Date(epochMs - SP_OFFSET_MS);
  return `${l.getUTCFullYear()}-${pad(l.getUTCMonth() + 1)}-${pad(l.getUTCDate())}`;
};

export const addDays = (date: string, days: number): string => localDate(localMidnight(date) + days * DAY_MS + 12 * 3_600_000);
const weekdayOf = (date: string): number => new Date(`${date}T12:00:00Z`).getUTCDay();

const atHour = (date: string, hour: number): number => localMidnight(date) + hour * 3_600_000;

/** Início e fim do plantão regular que começa na data. Início igual ao fim é plantão de 24 h. */
export function regularWindow(date: string, hours: Map<number, WeekdayHour>): { startsAt: number; endsAt: number } | null {
  const h = hours.get(weekdayOf(date));
  if (!h) return null;
  return { startsAt: atHour(date, h.start), endsAt: atHour(h.end > h.start ? date : addDays(date, 1), h.end) };
}

/** Minutos (0 a 1440) a partir da meia-noite; fim de plantão 24 h termina um minuto antes do início. */
const windowMinutes = (h: WeekdayHour): { start: number; end: number } => {
  const start = h.start * 60;
  const end = h.end * 60;
  return { start, end: end === start ? end - 1 : end };
};

const firstOnOrAfter = (from: string, weekday: number): string => {
  let d = from;
  while (weekdayOf(d) !== weekday) d = addDays(d, 1);
  return d;
};

const timeOf = (minutes: number) => ({ hour: Math.floor(minutes / 60) % 24, minute: minutes % 60 });

interface Interval {
  /** Dia da semana (0 = domingo) em que o trecho começa. */
  weekday: number;
  from: number;
  /** 1440 = até a meia-noite. */
  to: number;
}

/** Trechos regulares do plantão, já divididos na meia-noite (o Splunk descarta turno que a atravessa). */
function regularIntervals(hours: Map<number, WeekdayHour>): (Interval & { head: boolean; windowWeekday: number })[] {
  const out: (Interval & { head: boolean; windowWeekday: number })[] = [];
  for (const [weekday, h] of hours) {
    const w = windowMinutes(h);
    if (w.end > w.start) {
      out.push({ weekday, from: w.start, to: w.end, head: true, windowWeekday: weekday });
    } else {
      out.push({ weekday, from: w.start, to: 1440, head: true, windowWeekday: weekday });
      if (w.end > 0) out.push({ weekday: (weekday + 1) % 7, from: 0, to: w.end, head: false, windowWeekday: weekday });
    }
  }
  return out;
}

/** Intervalos (em minutos) de cada dia da semana fora das janelas regulares do plantão: o horário comercial. */
export function weekGaps(hours: Map<number, WeekdayHour>): Map<number, [number, number][]> {
  const covered = Array.from({ length: 7 }, () => new Array<boolean>(1440).fill(false));
  for (const iv of regularIntervals(hours)) for (let m = iv.from; m < iv.to; m++) covered[iv.weekday]![m] = true;
  // Plantão de 24 h termina um minuto antes no Splunk, mas esse minuto não é horário comercial.
  for (const [weekday, h] of hours) {
    if (h.start !== h.end) continue;
    if (h.start === 0) covered[weekday]![1439] = true;
    else covered[(weekday + 1) % 7]![h.start * 60 - 1] = true;
  }
  const out = new Map<number, [number, number][]>();
  for (let weekday = 0; weekday < 7; weekday++) {
    const list: [number, number][] = [];
    let m = 0;
    while (m < 1440) {
      if (covered[weekday]![m]) {
        m++;
        continue;
      }
      let end = m;
      while (end < 1440 && !covered[weekday]![end]) end++;
      if (end - m >= MIN_GAP_MINUTES) list.push([m, end]);
      m = end;
    }
    if (list.length > 0) out.set(weekday, list);
  }
  return out;
}

export interface PlanInput {
  hours: Map<number, WeekdayHour>;
  shifts: PlanShift[];
  baseUsername: string;
  now: Date;
  /** Dias de horizonte da sincronização; as listas cobrem pelo menos isso, mais uma semana. */
  horizonDays: number;
  /** Policy única: usuários do Splunk que recebem chamada no horário comercial (um turno por membro nos intervalos fora do plantão). */
  members?: string[];
}

export function buildPeoplePlan(input: PlanInput): PeoplePlan {
  const { hours, baseUsername } = input;
  const today = localDate(input.now.getTime());
  const weeks = Math.ceil(input.horizonDays / 7) + 2;

  const byStart = new Map<number, PlanShift>();
  for (const s of input.shifts) byStart.set(s.startsAt.getTime(), s);
  const matching = (date: string): PlanShift | undefined => {
    const w = regularWindow(date, hours);
    const s = w && byStart.get(w.startsAt);
    return w && s && s.endsAt.getTime() === w.endsAt ? s : undefined;
  };

  const assignments: Record<string, string> = {};
  const shifts: RotationShiftInput[] = [];
  const base = (label: string, days: WeekDay[], from: number, to: number): RotationShiftInput => ({
    label,
    timezone: TIME_ZONE,
    start: localMidnight(today),
    duration: 7,
    days,
    startTime: timeOf(from),
    endTime: timeOf(to % 1440),
    usernames: [baseUsername],
  });

  // Turnos regulares com as pessoas da semana, ordenados por dia da semana (segunda a domingo).
  const order = [1, 2, 3, 4, 5, 6, 0];
  const intervals = regularIntervals(hours).sort(
    (a, b) => order.indexOf(a.weekday) - order.indexOf(b.weekday) || a.from - b.from,
  );
  let until = today;
  for (const iv of intervals) {
    const firstDate = firstOnOrAfter(today, iv.weekday);
    const usernames: string[] = [];
    for (let k = 0; k < weeks; k++) {
      const date = addDays(firstDate, 7 * k);
      const headDate = iv.head ? date : addDays(date, -1);
      const s = matching(headDate);
      usernames.push(s?.username ?? baseUsername);
      if (iv.head) assignments[headDate] = s?.username ?? baseUsername;
      if (headDate > until) until = headDate;
    }
    shifts.push({
      label: `${WEEK_SHORT[iv.weekday]} ${hhmm(iv.from)}-${hhmm(iv.to)}${iv.head ? '' : ' (madrugada)'}`,
      timezone: TIME_ZONE,
      // Mesmo `start` (hoje 00:00) em todos: no Splunk real, turno com `start` futuro mostra a posição k+1 da
      // lista (o plantonista do dia anterior); com `start` já passado mostra a posição k.
      start: localMidnight(today),
      duration: 7,
      days: [WEEK_CODE[iv.weekday]!],
      startTime: timeOf(iv.from),
      endTime: timeOf(iv.to % 1440),
      usernames,
    });
  }

  // Cobertura base: o que sobra da semana fora das janelas regulares, com o usuário base.
  const gapsByKey = new Map<string, { days: number[]; from: number; to: number }>();
  for (const [weekday, list] of weekGaps(hours)) {
    for (const [from, to] of list) {
      const key = `${from}-${to}`;
      const g = gapsByKey.get(key) ?? { days: [], from, to };
      g.days.push(weekday);
      gapsByKey.set(key, g);
    }
  }
  const memberList = [...new Set(input.members ?? [])];
  for (const g of gapsByKey.values()) {
    const days = g.days.sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((d) => WEEK_CODE[d]!);
    // O usuário base já tem turno de membro quando é também um membro: um segundo turno o listaria duas vezes.
    if (!memberList.includes(baseUsername)) shifts.push(base(`Cobertura base ${hhmm(g.from)}-${hhmm(g.to)}`, days, g.from, g.to));
    // Policy única: no horário comercial cada membro tem o próprio turno (turnos sobrepostos tocam todos).
    for (const username of memberList) {
      shifts.push({ ...base(`Comercial ${hhmm(g.from)}-${hhmm(g.to)} (${username})`, days, g.from, g.to), usernames: [username] });
    }
  }

  const deviations = input.shifts.filter((s) => {
    const date = localDate(s.startsAt.getTime());
    const regular = matching(date);
    return !(regular && regular.startsAt.getTime() === s.startsAt.getTime());
  });

  return { shifts, deviations, assignments, until };
}

export const peopleSnapshot = (plan: PeoplePlan, baseUsername: string): PeopleSnapshot => ({
  kind: 'people',
  layout: LAYOUT,
  baseUsername,
  windows: JSON.stringify(plan.shifts.map((s) => [s.label, s.days, s.startTime, s.endTime])),
  assignments: plan.assignments,
  until: plan.until,
});

/**
 * Precisa recriar a rotation? Sim quando não há retrato de pessoas, as janelas ou o usuário base mudaram,
 * alguma data de hoje em diante tem outro plantonista, ou as listas já não cobrem o horizonte.
 */
export function peopleRotationStale(
  applied: unknown,
  plan: PeoplePlan,
  baseUsername: string,
  now: Date,
  horizonDays: number,
): boolean {
  const a = applied as Partial<PeopleSnapshot> | null;
  if (!a || a.kind !== 'people' || typeof a.assignments !== 'object' || a.assignments === null) return true;
  const want = peopleSnapshot(plan, baseUsername);
  if (a.layout !== LAYOUT) return true;
  if (a.baseUsername !== baseUsername || a.windows !== want.windows) return true;
  const today = localDate(now.getTime());
  if (!a.until || a.until < addDays(today, horizonDays)) return true;
  const dates = new Set([...Object.keys(a.assignments), ...Object.keys(want.assignments)]);
  for (const date of dates) {
    if (date < today) continue;
    if (date > want.until) continue;
    if ((a.assignments[date] ?? baseUsername) !== (want.assignments[date] ?? baseUsername)) return true;
  }
  return false;
}
