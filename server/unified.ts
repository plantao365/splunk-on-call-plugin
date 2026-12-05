import type { PluginSql } from '@plantao365/plugin-sdk';
import { loadPeople, type IntegrationDeps } from './members.js';
import type { OnCallProvider } from './provider/types.js';
import { addDays, localDate, localMidnight, weekGaps, type PlanShift, type WeekdayHour } from './rotation-plan.js';

/*
 * Policy única (opt-in por equipe, `unifiedPolicy`): no horário comercial cada membro tem o próprio turno na
 * rotation (turnos de um membro só, sobrepostos, tocam todos). O que foge do padrão vira override sobre cada membro:
 *  - plantão fora da janela regular (feriado, exceção de data, troca de horário) que cai no horário comercial:
 *    cada membro é substituído pelo plantonista, que passa a ser o único a receber;
 *  - férias ou ausência do membro: ele é substituído por outro membro disponível (o chamado não toca nele).
 */

/** Overrides menores que isso não valem a chamada ao Splunk. */
const MIN_OVERRIDE_MS = 5 * 60_000;

export interface UnifiedMember {
  userId: string;
  name: string;
  /** Usuário no Splunk (achado pelo e-mail). */
  username: string;
}

export interface Absence {
  userId: string;
  /** AAAA-MM-DD, inclusive nas duas pontas. */
  startDate: string;
  endDate: string;
}

export interface MemberOverride {
  start: Date;
  end: Date;
  member: UnifiedMember;
  /** Usuário do Splunk que passa a receber no lugar do membro. */
  replacement: string;
}

/** Membros que recebem chamada (regras do core: convite aceito, participa do rodízio, já ingressou), com o usuário do Splunk. */
export async function loadUnifiedMembers(
  deps: Pick<IntegrationDeps, 'withSchema'>,
  provider: OnCallProvider,
  teamId: string,
): Promise<UnifiedMember[]> {
  const people = await loadPeople(deps as IntegrationDeps, teamId);
  const out: UnifiedMember[] = [];
  for (const p of people) {
    const username = await provider.findUsernameByEmail(p.email);
    if (username) out.push({ userId: p.id, name: p.name, username });
  }
  return out;
}

/** Ausências individuais (férias, folga, outras) dos membros que tocam a janela. */
export async function loadAbsences(
  tx: PluginSql,
  userIds: string[],
  from: Date,
  to: Date,
): Promise<Absence[]> {
  if (userIds.length === 0) return [];
  const rows = await tx<{ user_id: string; start_date: string; end_date: string }[]>`
    select user_id::text as user_id, start_date::text as start_date, end_date::text as end_date
    from unavailabilities
    where user_id = any(${userIds}::uuid[]) and end_date >= ${localDate(from.getTime())}::date
      and start_date <= ${localDate(to.getTime())}::date`;
  return rows.map((r) => ({ userId: r.user_id, startDate: r.start_date, endDate: r.end_date }));
}

interface Interval {
  start: number;
  end: number;
}

const subtract = (base: Interval, cuts: Interval[]): Interval[] => {
  let parts: Interval[] = [base];
  for (const c of cuts) {
    parts = parts.flatMap((p) => {
      if (c.end <= p.start || c.start >= p.end) return [p];
      const out: Interval[] = [];
      if (c.start > p.start) out.push({ start: p.start, end: c.start });
      if (c.end < p.end) out.push({ start: c.end, end: p.end });
      return out;
    });
  }
  return parts;
};

export interface MemberOverridesInput {
  hours: Map<number, WeekdayHour>;
  members: UnifiedMember[];
  /** Plantões publicados que não batem com a janela regular. */
  deviations: PlanShift[];
  absences: Absence[];
  now: Date;
  horizonDays: number;
  /** Usuário base: quando é também membro, o override do plantão sobre ele já cobre o horário comercial. */
  baseUsername?: string;
}

/** Overrides sobre os membros no horário comercial. Função pura. */
export function buildMemberOverrides(input: MemberOverridesInput): MemberOverride[] {
  const { hours, members, deviations, absences, now } = input;
  if (members.length === 0) return [];
  const gaps = weekGaps(hours);
  const today = localDate(now.getTime());
  const out: MemberOverride[] = [];
  const cuts: Interval[] = deviations.map((d) => ({ start: d.startsAt.getTime(), end: d.endsAt.getTime() }));

  for (let i = -1; i <= input.horizonDays + 1; i++) {
    const date = addDays(today, i);
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    const midnight = localMidnight(date);
    for (const [from, to] of gaps.get(weekday) ?? []) {
      const slot: Interval = { start: midnight + from * 60_000, end: midnight + to * 60_000 };

      // Plantão de exceção dentro do horário comercial: só o plantonista recebe.
      for (const dev of deviations) {
        const start = Math.max(slot.start, dev.startsAt.getTime());
        const end = Math.min(slot.end, dev.endsAt.getTime());
        if (end - start < MIN_OVERRIDE_MS) continue;
        for (const member of members) {
          if (member.username === dev.username || member.username === input.baseUsername) continue;
          out.push({ start: new Date(start), end: new Date(end), member, replacement: dev.username });
        }
      }

      // Ausência do membro: outro membro disponível assume (o que o plantão de exceção já cobre fica de fora).
      const away = new Set(
        absences.filter((a) => a.startDate <= date && a.endDate >= date).map((a) => a.userId),
      );
      const stand = members.find((m) => !away.has(m.userId));
      if (!stand) continue;
      for (const member of members) {
        if (!away.has(member.userId)) continue;
        for (const part of subtract(slot, cuts)) {
          if (part.end - part.start < MIN_OVERRIDE_MS) continue;
          out.push({ start: new Date(part.start), end: new Date(part.end), member, replacement: stand.username });
        }
      }
    }
  }
  return out.filter((o) => o.end > now).sort((a, b) => a.start.getTime() - b.start.getTime());
}
