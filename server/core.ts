import type { PluginContext } from '@plantao365/plugin-sdk';
import { localDateString } from './refresh.js';

/*
 * Leitura de dados do Plantão365 pelo `ctx.core` (acessos declarados em `requires` no manifesto e
 * autorizados pelo administrador na instalação). O plugin não lê tabelas do core.
 */

/** Acessos que o plugin exige do core; sem eles o `setup` falha com mensagem clara. */
export const REQUIRED_SCOPES = ['schedule:read', 'members:read', 'members:email'] as const;

export interface CorePerson {
  id: string;
  name: string;
  email: string;
}

export interface CoreShift {
  startsAt: Date;
  endsAt: Date;
  userId: string;
  userName: string;
  email: string;
}

export interface CoreReader {
  /** Plantões publicados que intersectam [from, to), com o e-mail de quem cumpre. */
  shifts(teamId: string, from: Date, to: Date): Promise<CoreShift[]>;
  /** Membros ativos da equipe (qualquer convite) escolhidos por id; ids fora da equipe somem. */
  peopleByIds(teamId: string, ids: string[]): Promise<CorePerson[]>;
  /** Membros ativos da equipe que participam do rodízio, para o seletor de fallback. */
  teamMembers(teamId: string): Promise<{ id: string; name: string; email: string }[]>;
  /** Todos os membros ativos da equipe (rodízio ou não), para escolher o gestor. */
  activeMembers(teamId: string): Promise<{ id: string; name: string; email: string }[]>;
  /** Quem está no rodízio em `date` (AAAA-MM-DD) pela regra do core. */
  onRotation(teamId: string, date: string): Promise<CorePerson[]>;
  /** Ids dos membros ativos que participam do rodízio, para validar o fallback. */
  rotationMemberIds(teamId: string): Promise<string[]>;
}

type Core = PluginContext['core'];

const DAY_MS = 24 * 3600_000;

/** Falha cedo se algum acesso exigido não foi autorizado. */
export function assertCoreAccess(core: Core): void {
  const missing = REQUIRED_SCOPES.filter((scope) => !core.granted.includes(scope));
  if (missing.length > 0) {
    throw new Error(
      `Plugin sem acesso ao core: autorize ${missing.join(', ')} na instalação (tela Plugins).`,
    );
  }
}

const withEmail = (m: { id: string; name: string; email?: string }): CorePerson => ({
  id: m.id,
  name: m.name,
  email: m.email ?? '',
});

export function createCoreReader(core: Core): CoreReader {
  assertCoreAccess(core);
  const { schedule, members } = core;
  if (!schedule || !members) throw new Error('ctx.core sem schedule/members.');
  return {
    async shifts(teamId, from, to) {
      // `date` do core é o dia local do início; um turno que vem da véspera também interessa.
      const rows = await schedule.listShifts({
        teamId,
        from: localDateString(new Date(from.getTime() - DAY_MS)),
        to: localDateString(new Date(to.getTime() + DAY_MS)),
      });
      const byId = new Map((await members.list(teamId)).map((m) => [m.id, m.email ?? '']));
      const out: CoreShift[] = [];
      for (const r of rows) {
        if (!r.userId || !r.startsAt || !r.endsAt) continue;
        const startsAt = new Date(r.startsAt);
        const endsAt = new Date(r.endsAt);
        const email = byId.get(r.userId);
        if (!email || endsAt <= startsAt || endsAt <= from || startsAt >= to) continue;
        out.push({ startsAt, endsAt, userId: r.userId, userName: r.userName ?? '', email });
      }
      return out.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    },
    async peopleByIds(teamId, ids) {
      if (ids.length === 0) return [];
      const wanted = new Set(ids);
      return (await members.list(teamId)).filter((m) => m.active && wanted.has(m.id)).map(withEmail);
    },
    async teamMembers(teamId) {
      return (await members.list(teamId))
        .filter((m) => m.active && m.participatesInRotation)
        .map((m) => ({ id: m.id, name: m.name, email: m.email ?? '' }));
    },
    async activeMembers(teamId) {
      return (await members.list(teamId))
        .filter((m) => m.active)
        .map((m) => ({ id: m.id, name: m.name, email: m.email ?? '' }));
    },
    async onRotation(teamId, date) {
      return (await members.listOnRotation(teamId, date)).map(withEmail);
    },
    async rotationMemberIds(teamId) {
      return (await members.list(teamId))
        .filter((m) => m.active && m.participatesInRotation)
        .map((m) => m.id);
    },
  };
}

let current: CoreReader | null = null;

/** Chamado no `setup` do plugin (e nos testes, com um leitor falso). */
export function setCoreReader(reader: CoreReader | null): void {
  current = reader;
}

export function core(): CoreReader {
  if (!current) throw new Error('Leitor do core não inicializado.');
  return current;
}
