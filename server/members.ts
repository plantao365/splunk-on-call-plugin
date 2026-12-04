import type { PluginLogger, PluginSql } from '@plantao365/plugin-sdk';
import { getConfig, readSecrets, type ConfigDto } from './config.js';
import type { SecretCipher } from './crypto.js';
import { withProvisionLock } from './locks.js';
import { ProviderError, type OnCallProvider, type SplunkUser } from './provider/types.js';

/*
 * Vínculo dos membros do Plantão365 com os usuários do Splunk (sempre pelo e-mail) e convite de
 * quem ainda não tem conta. Convidar cria o usuário na organização do Splunk (o Splunk manda o
 * e-mail de convite) e já o adiciona ao time configurado.
 */

export interface IntegrationDeps {
  withSchema<T>(fn: (tx: PluginSql) => Promise<T>): Promise<T>;
  logger: Pick<PluginLogger, 'info' | 'warn' | 'error'>;
  cipher: SecretCipher;
  createProvider(options: { baseUrl: string; apiId: string; apiKey: string }): OnCallProvider;
  /** Usuários verificados já achados por e-mail (evita refazer ~1 consulta por membro a cada abertura). */
  userCache?: Map<string, { at: number; user: SplunkUser }>;
}

const USER_CACHE_TTL_MS = 5 * 60_000;

export type Failure = { ok: false; status: 409 | 422 | 502; error: string; message: string };
export const failure = (status: Failure['status'], error: string, message: string): Failure => ({
  ok: false,
  status,
  error,
  message,
});

export const fromProviderError = (err: ProviderError): Failure =>
  failure(
    err.code === 'not_found' || err.code === 'invalid' ? 422 : 502,
    `splunk_${err.code}`,
    err.message,
  );

export interface Connection {
  config: ConfigDto;
  provider: OnCallProvider;
  routingKey: string | null;
}

/** Config + provider da equipe, ou o motivo de não dar para falar com o Splunk. */
export async function connect(
  deps: IntegrationDeps,
  teamId: string,
  options: { needTeam: boolean },
): Promise<{ ok: true; conn: Connection } | Failure> {
  const loaded = await deps.withSchema(async (tx) => ({
    config: await getConfig(tx, teamId),
    secrets: await readSecrets(tx, deps.cipher, teamId).catch(() => null),
  }));
  if (!loaded.secrets || !loaded.config.apiUrl) {
    return failure(422, 'config_incomplete', 'Salve o endereço e as credenciais do Splunk antes.');
  }
  if (options.needTeam && !loaded.config.splunkTeamSlug) {
    return failure(422, 'team_required', 'Escolha o time do Splunk antes.');
  }
  return {
    ok: true,
    conn: {
      config: loaded.config,
      routingKey: loaded.secrets.routingKey,
      provider: deps.createProvider({
        baseUrl: loaded.config.apiUrl,
        apiId: loaded.secrets.apiId,
        apiKey: loaded.secrets.apiKey,
      }),
    },
  };
}

export type LinkStatus = 'linked' | 'not_in_team' | 'pending' | 'missing';

export interface MemberLink {
  userId: string;
  name: string;
  email: string;
  status: LinkStatus;
  username: string | null;
}

export interface Person {
  id: string;
  name: string;
  email: string;
}

/**
 * Quem recebe chamada do Splunk segue o core: convite aceito (pendente só com includePendingMembers; recusado
 * nunca), participa do rodízio e já ingressou na equipe (joined_at).
 */
export const loadPeople = (deps: IntegrationDeps, teamId: string) =>
  deps.withSchema(async (tx) => {
    const [parameters] = await tx<{ include_pending: boolean }[]>`
      select include_pending_members as include_pending from team_parameters where team_id = ${teamId}`;
    const statuses = parameters?.include_pending ? ['accepted', 'pending'] : ['accepted'];
    return tx<Person[]>`
      select u.id::text as id, u.name, u.email from team_members tm
      join users u on u.id = tm.user_id
      where tm.team_id = ${teamId} and u.active and tm.status = any(${statuses})
        and tm.participates_in_rotation and (tm.joined_at is null or tm.joined_at <= (now() at time zone 'America/Sao_Paulo')::date)
      order by lower(u.name)`;
  });

/** Username válido no Splunk a partir do e-mail (minúsculas, sem símbolos). */
export function usernameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? '';
  const clean = local.toLowerCase().replace(/[^a-z0-9._-]/g, '');
  return clean.length >= 3 ? clean.slice(0, 40) : `${clean}p365`.slice(0, 40);
}

export function splitName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const firstName = parts[0] ?? 'Usuário';
  return { firstName, lastName: parts.slice(1).join(' ') || firstName };
}

/** Situação de cada membro ativo da equipe no Splunk. */
export async function listMemberLinks(
  deps: IntegrationDeps,
  teamId: string,
): Promise<{ ok: true; members: MemberLink[] } | Failure> {
  const connected = await connect(deps, teamId, { needTeam: true });
  if (!connected.ok) return connected;
  const { provider, config } = connected.conn;
  try {
    const [people, inTeam] = await Promise.all([
      loadPeople(deps, teamId),
      provider.listTeamMembers(config.splunkTeamSlug),
    ]);
    const teamUsers = new Set(inTeam.map((m) => m.username));
    const members: MemberLink[] = [];
    for (const person of people) {
      const cacheKey = `${teamId}|${person.email.toLowerCase()}`;
      const cached = deps.userCache?.get(cacheKey);
      let user: SplunkUser | null =
        cached && Date.now() - cached.at < USER_CACHE_TTL_MS ? cached.user : null;
      if (!user) {
        user = await provider.findUserByEmail(person.email);
        if (user?.verified) deps.userCache?.set(cacheKey, { at: Date.now(), user });
      }
      let status: LinkStatus = 'missing';
      if (user) status = !user.verified ? 'pending' : teamUsers.has(user.username) ? 'linked' : 'not_in_team';
      members.push({ userId: person.id, name: person.name, email: person.email, status, username: user?.username ?? null });
    }
    return { ok: true, members };
  } catch (err) {
    if (err instanceof ProviderError) return fromProviderError(err);
    throw err;
  }
}

export type InviteResult =
  | { ok: true; username: string; invited: boolean; addedToTeam: boolean }
  | Failure;

/** Convida o membro (se não tiver conta) e o coloca no time do Splunk. */
export const inviteMember = (deps: IntegrationDeps, teamId: string, userId: string): Promise<InviteResult> =>
  withProvisionLock(deps, teamId, `invite:${userId}`, () => doInviteMember(deps, teamId, userId));

async function doInviteMember(deps: IntegrationDeps, teamId: string, userId: string): Promise<InviteResult> {
  const connected = await connect(deps, teamId, { needTeam: true });
  if (!connected.ok) return connected;
  const { provider, config } = connected.conn;
  const person = (await loadPeople(deps, teamId)).find((p) => p.id === userId);
  if (!person) return failure(422, 'member_not_found', 'Membro não encontrado na equipe.');
  try {
    const existing = await provider.findUserByEmail(person.email);
    let username = existing?.username ?? '';
    let invited = false;
    if (!existing) {
      const base = usernameFromEmail(person.email);
      // Outro usuário com o mesmo username (e e-mail diferente): tenta com sufixo numérico.
      for (const candidate of [base, ...[2, 3, 4].map((n) => `${base.slice(0, 38)}${n}`)]) {
        try {
          await provider.inviteUser({ ...splitName(person.name), username: candidate, email: person.email });
          username = candidate;
          invited = true;
          break;
        } catch (err) {
          if (err instanceof ProviderError && err.status === 409) {
            // 409 também vem de um convite anterior que o Splunk já aceitou (retry, outra aba): adota o usuário.
            const already = await provider.findUserByEmail(person.email);
            if (already) {
              username = already.username;
              break;
            }
            continue;
          }
          throw err;
        }
      }
      if (!username) {
        return failure(
          422,
          'username_taken',
          `Já existe no Splunk um usuário "${base}" com outro e-mail. Convide ${person.email} direto no Splunk.`,
        );
      }
    }
    const inTeam = await provider.listTeamMembers(config.splunkTeamSlug);
    const addedToTeam = !inTeam.some((m) => m.username === username);
    if (addedToTeam) await provider.addTeamMember(config.splunkTeamSlug, username);
    deps.logger.info({ teamId, invited, addedToTeam }, 'Membro vinculado ao time do Splunk');
    return { ok: true, username, invited, addedToTeam };
  } catch (err) {
    if (err instanceof ProviderError) return fromProviderError(err);
    throw err;
  }
}

export interface TeamUser {
  username: string;
  name: string;
  verified: boolean;
}

/** Usuários do time do Splunk, para escolher o usuário base. */
export async function listTeamUsers(
  deps: IntegrationDeps,
  teamId: string,
): Promise<{ ok: true; users: TeamUser[] } | Failure> {
  const connected = await connect(deps, teamId, { needTeam: true });
  if (!connected.ok) return connected;
  try {
    const members = await connected.conn.provider.listTeamMembers(connected.conn.config.splunkTeamSlug);
    return {
      ok: true,
      users: members
        .map((m) => ({ username: m.username, name: m.name ?? '', verified: m.verified }))
        .sort((a, b) => a.username.localeCompare(b.username)),
    };
  } catch (err) {
    if (err instanceof ProviderError) return fromProviderError(err);
    throw err;
  }
}
