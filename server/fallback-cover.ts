import type { Desired } from './sync.js';

/*
 * Fallback de plantão no turno. O passo 2 da policy chama os usuários de fallback depois do atraso;
 * se um deles é o plantonista do turno, a 2ª chamada cairia em quem já foi chamado no passo 1.
 * Nesses turnos o plugin troca o usuário de fallback, só naquela janela e naquela policy, por um
 * substituto (override sobre o usuário de fallback), escolhido por equipe:
 *  - `next_fallback`: o próximo da lista de fallback que não está de plantão. Os outros fallbacks já
 *    são chamados no passo 2, então só há override quando não sobra nenhum: o gestor, se houver;
 *  - `manager`: o gestor escolhido (se ele mesmo é o plantonista, vale a regra do próximo fallback).
 */

export type FallbackStrategy = 'next_fallback' | 'manager';

export interface FallbackUser {
  userId: string;
  /** Usuário no Splunk (achado pelo e-mail). */
  username: string;
}

export interface FallbackCoverInput {
  /** Turnos da escala já com o usuário do Splunk do plantonista. */
  shifts: Desired[];
  /** Fallbacks configurados, na ordem da lista, que têm conta no Splunk. */
  fallbacks: FallbackUser[];
  strategy: FallbackStrategy;
  manager: FallbackUser | null;
}

export interface FallbackCover {
  overrides: Desired[];
  /** Turnos com fallback de plantão e sem ninguém para a 2ª chamada. */
  uncovered: Desired[];
}

const overlaps = (a: Desired, b: Desired) => a.shift.startsAt < b.shift.endsAt && b.shift.startsAt < a.shift.endsAt;

/** Overrides do fallback de plantão por turno. Função pura. */
export function buildFallbackCover(input: FallbackCoverInput): FallbackCover {
  const { shifts, fallbacks, strategy, manager } = input;
  const overrides: Desired[] = [];
  const uncovered: Desired[] = [];
  const fallbackIds = new Set(fallbacks.map((f) => f.userId));

  for (const d of shifts) {
    if (!fallbackIds.has(d.shift.userId)) continue;
    const onDutyIds = new Set(shifts.filter((o) => overlaps(o, d)).map((o) => o.shift.userId));
    const self = fallbacks.find((f) => f.userId === d.shift.userId)!;
    const nextFallback = fallbacks.some((f) => !onDutyIds.has(f.userId));
    const managerFree = manager !== null && manager.userId !== d.shift.userId;

    if (strategy === 'manager' && managerFree) {
      overrides.push({ shift: d.shift, username: manager!.username, baseUsername: self.username });
    } else if (nextFallback) {
      continue; // o próximo da lista já é chamado no passo 2
    } else if (managerFree) {
      overrides.push({ shift: d.shift, username: manager!.username, baseUsername: self.username });
    } else {
      uncovered.push(d);
    }
  }
  return { overrides, uncovered };
}
