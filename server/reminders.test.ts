import type { PluginEmail, PluginSql } from '@plantao365/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import {
  buildEmail,
  dueReminders,
  humanMinutes,
  LOOKBACK_MS,
  sendTeamReminders,
  type Person,
  type ReminderShift,
} from './reminders.js';
import type { ReminderRule } from './settings.js';

const at = (iso: string) => new Date(iso);
const shift: ReminderShift = {
  startsAt: at('2026-12-05T21:00:00Z'),
  endsAt: at('2026-12-06T11:00:00Z'),
  userId: 'u1',
  userName: 'Ana',
  email: 'ana@x.com',
};
const bruno: Person = { id: 'u2', name: 'Bruno', email: 'bruno@x.com' };
const rule = (over: Partial<ReminderRule> = {}): ReminderRule => ({
  kind: 'before',
  minutes: 60,
  assignee: true,
  fallback: true,
  ...over,
});

describe('dueReminders', () => {
  it('antes do início: vence no horário e some depois que o turno começa', () => {
    expect(dueReminders([shift], [rule()], [bruno], at('2026-12-05T19:59:00Z'))).toHaveLength(0);
    const due = dueReminders([shift], [rule()], [bruno], at('2026-12-05T20:00:30Z'));
    expect(due.map((d) => [d.role, d.recipient.id])).toEqual([
      ['assignee', 'u1'],
      ['fallback', 'u2'],
    ]);
    expect(dueReminders([shift], [rule({ minutes: 1440 })], [bruno], at('2026-12-05T21:05:00Z'))).toHaveLength(0);
  });

  it('início e fim disparam no horário do turno', () => {
    const start = dueReminders([shift], [rule({ kind: 'start', minutes: 0 })], [], at('2026-12-05T21:00:10Z'));
    expect(start).toHaveLength(1);
    const end = dueReminders([shift], [rule({ kind: 'end', minutes: 0 })], [], at('2026-12-06T11:01:00Z'));
    expect(end).toHaveLength(1);
    expect(dueReminders([shift], [rule({ kind: 'start', minutes: 0 })], [], at('2026-12-06T11:30:00Z'))).toHaveLength(0);
  });

  it('não avisa o que venceu há mais que a janela de retroatividade', () => {
    const late = new Date(shift.startsAt.getTime() + LOOKBACK_MS + 60_000);
    expect(dueReminders([shift], [rule({ kind: 'start', minutes: 0 })], [], late)).toHaveLength(0);
  });

  it('respeita os destinatários e não repete quem é plantonista e fallback', () => {
    const only = dueReminders([shift], [rule({ fallback: false })], [bruno], at('2026-12-05T20:00:30Z'));
    expect(only.map((d) => d.recipient.id)).toEqual(['u1']);
    const self: Person = { id: 'u1', name: 'Ana', email: 'ana@x.com' };
    const both = dueReminders([shift], [rule()], [self, bruno], at('2026-12-05T20:00:30Z'));
    expect(both.map((d) => d.recipient.id)).toEqual(['u1', 'u2']);
  });
});

describe('humanMinutes e buildEmail', () => {
  it('formata dias, horas e minutos', () => {
    expect(humanMinutes(1440)).toBe('1 dia');
    expect(humanMinutes(2880)).toBe('2 dias');
    expect(humanMinutes(60)).toBe('1 h');
    expect(humanMinutes(90)).toBe('1 h 30 min');
  });

  it('o e-mail diz quem assume e o papel do destinatário', () => {
    const [assignee] = dueReminders([shift], [rule()], [], at('2026-12-05T20:00:30Z'));
    const mail = buildEmail(assignee!, 'Infra', ['Bruno']);
    expect(mail.subject).toBe('Plantão365: o plantão de Infra começa em 1 h');
    expect(mail.paragraphs.join(' ')).toContain('Você assume');
    expect(mail.lines).toContain('Fallback: Bruno');
  });
});

describe('aviso depois do fim', () => {
  it('dispara N minutos depois do fim do plantão', () => {
    const r = rule({ kind: 'end', minutes: 30 });
    expect(dueReminders([shift], [r], [], at('2026-12-06T11:29:00Z'))).toHaveLength(0);
    expect(dueReminders([shift], [r], [], at('2026-12-06T11:31:00Z'))).toHaveLength(1);
  });
});

describe('sendTeamReminders', () => {
  function world(logged: Set<string> = new Set()) {
    const sql: string[] = [];
    const tx = ((strings: TemplateStringsArray, ...params: unknown[]) => {
      const text = strings.join('?');
      sql.push(text);
      if (text.includes('from shifts')) {
        return Promise.resolve([
          { starts_at: shift.startsAt, ends_at: shift.endsAt, user_id: 'u1', name: 'Ana', email: 'ana@x.com' },
        ]);
      }
      if (text.includes('from users')) return Promise.resolve([{ id: 'u2', name: 'Bruno', email: 'bruno@x.com' }]);
      if (text.includes('from teams')) return Promise.resolve([{ name: 'Infra' }]);
      if (text.includes('insert into reminder_log')) {
        const key = `${params[1]}|${params[2]}|${params[3]}|${params[4]}`;
        if (logged.has(key)) return Promise.resolve([]);
        logged.add(key);
        return Promise.resolve([{ id: 'log' }]);
      }
      return Promise.resolve([]);
    }) as unknown as PluginSql;
    const emails: PluginEmail[] = [];
    const deps = {
      withSchema: <T,>(fn: (t: PluginSql) => Promise<T>) => fn(tx),
      enqueueEmail: async (_t: unknown, e: PluginEmail) => void emails.push(e),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      now: () => at('2026-12-05T20:00:30Z'),
    };
    return { tx, deps, emails };
  }

  it('enfileira um e-mail por pessoa e não repete na segunda passada', async () => {
    const w = world();
    expect(await sendTeamReminders(w.deps, w.tx, 't1', [rule()], ['u2'])).toBe(2);
    expect(w.emails.map((e) => e.to)).toEqual(['ana@x.com', 'bruno@x.com']);
    expect(w.emails[0]!.dedupeKey).toContain('reminder:t1:');
    expect(await sendTeamReminders(w.deps, w.tx, 't1', [rule()], ['u2'])).toBe(0);
    expect(w.emails).toHaveLength(2);
  });

  it('sem aviso vencido não consulta equipe nem envia', async () => {
    const w = world();
    w.deps.now = () => at('2026-12-01T00:00:00Z');
    expect(await sendTeamReminders(w.deps, w.tx, 't1', [rule()], [])).toBe(0);
    expect(w.emails).toHaveLength(0);
  });
});
