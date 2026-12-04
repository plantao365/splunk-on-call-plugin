import type { PluginSql } from '@plantao365/plugin-sdk';
import type { ConfigDto } from './config.js';
import { hasCustomEntries, sameSteps } from './policy.js';
import type { OnCallProvider, PolicyStep } from './provider/types.js';

/*
 * Sem turnos publicados no horizonte, o Splunk não pode continuar mostrando alguém de plantão. A
 * cobertura é esvaziada: o passo 1 da policy passa a ser só o fallback (sem usuário base e sem a
 * rotation) e a rotation do plugin é apagada. Quando voltar a haver escala, a sincronização reaplica
 * a policy (`applyPolicy`), que recria a rotation e o passo do usuário base.
 *
 * Sem fallback configurado a policy ficaria sem ninguém: nesse caso nada é esvaziado.
 */

export const buildReleasedSteps = (fallbackUsernames: string[]): PolicyStep[] => [
  { timeoutMinutes: 0, usernames: [...new Set(fallbackUsernames)] },
];

export type ReleaseOutcome = 'released' | 'already' | 'never_scheduled' | 'no_fallback' | 'blocked';

interface ReleaseDeps {
  withSchema<T>(fn: (tx: PluginSql) => Promise<T>): Promise<T>;
  logger: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };
}

/** Esvazia a cobertura do Splunk da equipe; erros do provider sobem para quem chamou. */
export async function releaseCoverage(
  deps: ReleaseDeps,
  provider: OnCallProvider,
  teamId: string,
  config: ConfigDto,
): Promise<ReleaseOutcome> {
  if (config.coverageReleased) {
    // Esvaziada antes, mas a rotation ficou órfã (delete recusado): tenta apagar de novo.
    if (config.rotationSlug) await dropRotation(deps, provider, teamId, config);
    return 'already';
  }

  // Equipe que nunca teve turno processado (escala ainda sendo montada): a policy fica como está.
  const [history] = await deps.withSchema(
    (tx) => tx<{ had: boolean }[]>`
      select exists (select 1 from sync_runs where team_id = ${teamId} and jsonb_array_length(assignments) > 0) as had`,
  );
  if (!history?.had) return 'never_scheduled';

  const people = config.fallbackUserIds.length
    ? await deps.withSchema(
        (tx) => tx<{ email: string }[]>`select email from users where id = any(${config.fallbackUserIds}::uuid[]) and active`,
      )
    : [];
  const fallback: string[] = [];
  for (const person of people) {
    const username = await provider.findUsernameByEmail(person.email);
    if (username) fallback.push(username);
  }
  if (fallback.length === 0) {
    deps.logger.warn({ teamId }, 'Sem turnos e sem fallback com conta no Splunk: cobertura mantida');
    return 'no_fallback';
  }

  const existing = await provider.getPolicy(config.escalationPolicy);
  if (hasCustomEntries(existing, config.rotationSlug)) {
    deps.logger.warn({ teamId }, 'Política com passos que o plugin não criou: cobertura não esvaziada');
    return 'blocked';
  }
  const steps = buildReleasedSteps(fallback);
  if (!sameSteps(existing, steps)) await provider.updatePolicySteps(config.escalationPolicy, steps);
  await deps.withSchema(
    (tx) => tx`update team_config set coverage_released = true, workhours_applied = null where team_id = ${teamId}`,
  );

  // A policy já não aponta para a rotation: agora ela pode ser apagada sem deixar passo quebrado.
  if (config.rotationSlug) await dropRotation(deps, provider, teamId, config);
  deps.logger.info({ teamId }, 'Sem turnos publicados: cobertura do Splunk esvaziada');
  return 'released';
}

/**
 * Apaga a rotation do plugin. Melhor esforço: se o Splunk recusar (o DELETE exige o id numérico do
 * grupo), ela fica órfã, fora da policy e sem efeito, e o slug é mantido para a próxima tentativa
 * ou para a restauração reaproveitá-la.
 */
async function dropRotation(deps: ReleaseDeps, provider: OnCallProvider, teamId: string, config: ConfigDto): Promise<void> {
  try {
    const rotation = (await provider.listRotations(config.splunkTeamSlug)).find((r) => r.slug === config.rotationSlug);
    if (rotation) await provider.deleteRotation(config.splunkTeamSlug, rotation);
    await deps.withSchema(
      (tx) => tx`update team_config set rotation_slug = '', rotation_applied = '{}'::jsonb where team_id = ${teamId}`,
    );
  } catch (err) {
    deps.logger.warn(
      { teamId, slug: config.rotationSlug, err: err instanceof Error ? err.message : 'unknown' },
      'Rotation não apagada no Splunk: segue órfã, fora da policy',
    );
  }
}
