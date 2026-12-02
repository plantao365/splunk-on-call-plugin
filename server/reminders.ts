import type { PluginEmail, PluginLogger, PluginSql, PluginTx } from '@plantao365/plugin-sdk';
import { TIME_ZONE } from './refresh.js';
import { MAX_BEFORE_MINUTES, readReminders, type ReminderRule } from './settings.js';

/*
 * Avisos por e-mail do plantão: "X antes de começar", "no início" e "no fim", para quem assume o
 * turno e para o fallback. Rodam no job de 1 minuto e dependem só da escala publicada (não do
 * Splunk). Cada aviso é registrado em `reminder_log` com chave única (turno, regra, pessoa): rodar
 * o job de novo, ou o turno ser editado, não repete e-mail já enviado.
 */

/** Só avisa o que venceu há pouco: ativar a regra não dispara e-mail de plantão antigo. */
export const LOOKBACK_MS = 2 * 60 * 60_000;
const MAX_LOG_ROWS = 100;

export interface ReminderShift {
  startsAt: Date;
  endsAt: Date;
  userId: string;
  userName: string;
  email: string;
}

export interface Person {
  id: string;
  name: string;
  email: string;
}

export interface DueReminder {
  rule: ReminderRule;
  shift: ReminderShift;
  recipient: Person;
  role: 'assignee' | 'fallback';
}

/** Momento em que a regra dispara para o turno. */
export const reminderAt = (rule: ReminderRule, shift: ReminderShift): Date =>
  rule.kind === 'before'
    ? new Date(shift.startsAt.getTime() - rule.minutes * 60_000)
    : rule.kind === 'start'
      ? shift.startsAt
      : new Date(shift.endsAt.getTime() + rule.minutes * 60_000);

/** Avisos vencidos agora. Função pura: o plantonista recebe como assignee; o fallback uma vez só. */
export function dueReminders(
  shifts: ReminderShift[],
  rules: ReminderRule[],
  fallback: Person[],
  now: Date,
): DueReminder[] {
  const due: DueReminder[] = [];
  for (const shift of shifts) {
    for (const rule of rules) {
      const at = reminderAt(rule, shift).getTime();
      if (at > now.getTime() || at <= now.getTime() - LOOKBACK_MS) continue;
      // Antes do início só vale enquanto o turno não começou; início só enquanto não acabou.
      if (rule.kind === 'before' && now >= shift.startsAt) continue;
      if (rule.kind !== 'end' && now >= shift.endsAt) continue;
      const seen = new Set<string>();
      if (rule.assignee) {
        seen.add(shift.userId);
        due.push({
          rule,
          shift,
          role: 'assignee',
          recipient: { id: shift.userId, name: shift.userName, email: shift.email },
        });
      }
      if (rule.fallback) {
        for (const person of fallback) {
          if (seen.has(person.id)) continue;
          seen.add(person.id);
          due.push({ rule, shift, role: 'fallback', recipient: person });
        }
      }
    }
  }
  return due;
}

const dateTime = (d: Date) =>
  d.toLocaleString('pt-BR', { timeZone: TIME_ZONE, dateStyle: 'short', timeStyle: 'short' });

export function humanMinutes(minutes: number): string {
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? '1 dia' : `${days} dias`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours > 0 ? `${hours} h` : '', rest > 0 ? `${rest} min` : ''].filter(Boolean).join(' ');
}

export function buildEmail(item: DueReminder, teamName: string, fallbackNames: string[]): Omit<PluginEmail, 'dedupeKey'> {
  const { rule, shift, recipient, role } = item;
  const who = role === 'assignee' ? 'Você' : shift.userName;
  const lines = [
    `Equipe: ${teamName}`,
    `Plantonista: ${shift.userName}`,
    `Início: ${dateTime(shift.startsAt)}`,
    `Fim: ${dateTime(shift.endsAt)}`,
  ];
  if (fallbackNames.length > 0) lines.push(`Fallback: ${fallbackNames.join(', ')}`);
  const hello = `Olá, ${recipient.name}.`;
  const roleNote =
    role === 'assignee' ? 'Você é o plantonista deste turno.' : 'Você é o fallback deste turno.';

  if (rule.kind === 'before') {
    return {
      to: recipient.email,
      subject: `Plantão365: o plantão de ${teamName} começa em ${humanMinutes(rule.minutes)}`,
      heading: 'Plantão começando',
      badge: { label: `Em ${humanMinutes(rule.minutes)}`, tone: 'info' },
      paragraphs: [
        hello,
        `${who === 'Você' ? 'Você assume' : `${who} assume`} o plantão de ${teamName} em ${humanMinutes(rule.minutes)}. ${roleNote}`,
      ],
      lines,
    };
  }
  if (rule.kind === 'start') {
    return {
      to: recipient.email,
      subject: `Plantão365: o plantão de ${teamName} começou`,
      heading: 'Plantão iniciado',
      badge: { label: 'Em andamento', tone: 'success' },
      paragraphs: [hello, `O plantão de ${teamName} começou agora. ${roleNote}`],
      lines,
    };
  }
  return {
    to: recipient.email,
    subject: `Plantão365: o plantão de ${teamName} terminou`,
    heading: 'Plantão encerrado',
    badge: { label: 'Encerrado', tone: 'info' },
    paragraphs: [
      hello,
      `O plantão de ${teamName} terminou${rule.minutes > 0 ? ` há ${humanMinutes(rule.minutes)}` : ''}. ${roleNote}`,
    ],
    lines,
  };
}

export interface ReminderDeps {
  withSchema<T>(fn: (tx: PluginSql) => Promise<T>): Promise<T>;
  enqueueEmail(tx: PluginTx, email: PluginEmail): Promise<void>;
  logger: Pick<PluginLogger, 'info' | 'warn' | 'error'>;
  now(): Date;
}

/** Avisa uma equipe; devolve quantos e-mails enfileirou. */
export async function sendTeamReminders(
  deps: ReminderDeps,
  tx: PluginTx,
  teamId: string,
  rules: ReminderRule[],
  fallbackIds: string[],
): Promise<number> {
  const now = deps.now();
  // Aviso "depois do fim" olha turnos que acabaram há até N minutos.
  const afterEnd = Math.max(0, ...rules.filter((r) => r.kind === 'end').map((r) => r.minutes));
  const from = new Date(now.getTime() - LOOKBACK_MS - afterEnd * 60_000);
  const until = new Date(now.getTime() + MAX_BEFORE_MINUTES * 60_000);
  const rows = await tx<
    { starts_at: Date; ends_at: Date; user_id: string; name: string; email: string }[]
  >`
    select s.starts_at, s.ends_at, s.user_id::text as user_id, u.name, u.email
    from shifts s
    join schedules sc on sc.id = s.schedule_id
    join users u on u.id = s.user_id
    where sc.team_id = ${teamId} and sc.status = 'published'
      and s.ends_at > s.starts_at and s.ends_at > ${from} and s.starts_at < ${until}
    order by s.starts_at`;
  const shifts: ReminderShift[] = rows.map((r) => ({
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    userId: r.user_id,
    userName: r.name,
    email: r.email,
  }));
  const fallback = fallbackIds.length
    ? await tx<Person[]>`
        select id::text as id, name, email from users where id = any(${fallbackIds}::uuid[]) and active`
    : [];
  const due = dueReminders(shifts, rules, fallback, now);
  if (due.length === 0) return 0;
  const [team] = await tx<{ name: string }[]>`select name from teams where id = ${teamId}`;
  const teamName = team?.name ?? 'equipe';
  const fallbackNames = fallback.map((f) => f.name);

  let sent = 0;
  for (const item of due) {
    const shiftKey = `${item.shift.startsAt.toISOString()}|${item.shift.endsAt.toISOString()}|${item.shift.userId}`;
    const inserted = await tx<{ id: string }[]>`
      insert into reminder_log
        (team_id, shift_key, kind, minutes, recipient_id, recipient_name, role, shift_starts_at, shift_ends_at)
      values (${teamId}, ${shiftKey}, ${item.rule.kind}, ${item.rule.minutes}, ${item.recipient.id},
              ${item.recipient.name}, ${item.role}, ${item.shift.startsAt}, ${item.shift.endsAt})
      on conflict (team_id, shift_key, kind, minutes, recipient_id) do nothing
      returning id::text as id`;
    if (inserted.length === 0) continue;
    await deps.enqueueEmail(tx, {
      ...buildEmail(item, teamName, fallbackNames),
      dedupeKey: `reminder:${teamId}:${shiftKey}:${item.rule.kind}:${item.rule.minutes}:${item.recipient.id}`,
    });
    sent++;
  }
  return sent;
}

/** Uma passada do job: avisos de todas as equipes que têm regra. Nunca lança. */
export async function runReminders(deps: ReminderDeps): Promise<number> {
  let total = 0;
  try {
    const teams = await deps.withSchema((tx) =>
      tx<{ team_id: string; reminders: unknown; fallback_user_ids: string[] }[]>`
        select team_id::text as team_id, reminders, fallback_user_ids from team_config
        where jsonb_array_length(reminders) > 0`,
    );
    for (const t of teams) {
      const rules = readReminders(t.reminders);
      if (rules.length === 0) continue;
      try {
        total += await deps.withSchema((tx) =>
          sendTeamReminders(deps, tx, t.team_id, rules, t.fallback_user_ids ?? []),
        );
      } catch (err) {
        deps.logger.error({ teamId: t.team_id, err: err instanceof Error ? err.message : 'unknown' }, 'Avisos do plantão falharam');
      }
    }
  } catch (err) {
    deps.logger.error({ err: err instanceof Error ? err.message : 'unknown' }, 'Job de avisos não leu as equipes');
  }
  return total;
}

export interface ReminderLogDto {
  id: string;
  kind: string;
  minutes: number;
  role: 'assignee' | 'fallback';
  recipientName: string;
  shiftStartsAt: string;
  shiftEndsAt: string;
  sentAt: string;
}

export async function listReminderLog(tx: PluginTx, teamId: string): Promise<ReminderLogDto[]> {
  const rows = await tx<
    {
      id: string;
      kind: string;
      minutes: number;
      role: 'assignee' | 'fallback';
      recipient_name: string;
      shift_starts_at: Date;
      shift_ends_at: Date;
      sent_at: Date;
    }[]
  >`
    select id::text as id, kind, minutes, role, recipient_name, shift_starts_at, shift_ends_at, sent_at
    from reminder_log where team_id = ${teamId} order by sent_at desc limit ${MAX_LOG_ROWS}`;
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    minutes: r.minutes,
    role: r.role,
    recipientName: r.recipient_name,
    shiftStartsAt: r.shift_starts_at.toISOString(),
    shiftEndsAt: r.shift_ends_at.toISOString(),
    sentAt: r.sent_at.toISOString(),
  }));
}
