import { withProvisionLock } from './locks.js';
import { failure, fromProviderError, type Failure, type IntegrationDeps } from './members.js';
import { ProviderError, type OnCallProvider, type PolicyStep } from './provider/types.js';
import { horizonEnd } from './refresh.js';
import type { ConfigDto } from './config.js';
import { loadWeekdayHours } from './coverage.js';
import { saveRotationSlug } from './settings.js';
import { loadShifts } from './shifts.js';
import { buildPeoplePlan, peopleRotationStale, peopleSnapshot, type PeoplePlan, type PlanShift } from './rotation-plan.js';

/*
 * Rotation com as pessoas reais do plantão (opt-in por equipe, `peopleRotation`). O desenho está em
 * `rotation-plan.ts`. Como a API pública não atualiza rotation, mudar a escala cria uma rotation nova,
 * aponta a policy para ela e só então apaga a antiga; o slug e o retrato do que foi criado ficam em
 * `team_config.rotation_slug` e `rotation_applied`.
 */

export type PeopleRefresh = { plan: PeoplePlan; slug: string; replaced: boolean };

export type PeopleRotationResult =
  | { ok: true; slug: string; created: boolean; outdated: boolean; recreated?: boolean }
  | Failure;

/** Troca a rotation `oldSlug` por `newSlug` nos passos da policy; não mexe se houver passo que o plugin não entende. */
export async function repointPolicy(
  provider: OnCallProvider,
  policySlug: string,
  oldSlug: string,
  newSlug: string,
): Promise<boolean> {
  const policy = await provider.getPolicy(policySlug);
  let touched = false;
  const steps: PolicyStep[] = [];
  for (const step of policy.steps) {
    const own = step.entries.some((e) => e.type === 'rotation_group' && e.rotationSlug === oldSlug);
    if (own) {
      touched = true;
      steps.push({ timeoutMinutes: step.timeoutMinutes, usernames: [], rotationSlug: newSlug });
      continue;
    }
    if (step.entries.some((e) => e.type !== 'user' || !e.username)) return false;
    steps.push({ timeoutMinutes: step.timeoutMinutes, usernames: step.entries.map((e) => e.username!) });
  }
  if (!touched) return false;
  await provider.updatePolicySteps(policySlug, steps);
  return true;
}

/** Data e hora de São Paulo, para o rótulo da rotation (o Splunk identifica pelo slug, o rótulo só informa). */
export const stampOf = (now: Date) => new Date(now.getTime() - 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');

/**
 * Garante que a rotation do Splunk reflita o plano atual: se nada mudou (e ela existe), não faz nada; senão
 * cria a nova, religa a policy e apaga a antiga.
 */
export const ensurePeopleRotation = (
  deps: IntegrationDeps,
  provider: OnCallProvider,
  teamId: string,
  config: ConfigDto,
  planShifts: PlanShift[],
  now: Date,
  members?: string[],
): Promise<PeopleRefresh | Failure> =>
  withProvisionLock(deps, teamId, 'rotation', async (): Promise<PeopleRefresh | Failure> => {
    const hours = await deps.withSchema((tx) => loadWeekdayHours(tx, teamId));
    const plan = buildPeoplePlan({
      hours,
      shifts: planShifts,
      baseUsername: config.baseUsername,
      now,
      horizonDays: config.horizonDays,
      members,
    });
    if (plan.shifts.length === 0) return failure(422, 'validation_error', 'A equipe não tem horário de plantão cadastrado.');
    const applied = await deps.withSchema(
      async (tx) =>
        (await tx<{ rotation_applied: unknown }[]>`select rotation_applied from team_config where team_id = ${teamId}`)[0]
          ?.rotation_applied,
    );
    try {
      const existing = config.rotationSlug
        ? (await provider.listRotations(config.splunkTeamSlug)).find((r) => r.slug === config.rotationSlug)
        : undefined;
      if (
        existing &&
        existing.shiftCount !== 0 &&
        !peopleRotationStale(applied, plan, config.baseUsername, now, config.horizonDays)
      ) {
        return { plan, slug: existing.slug, replaced: false };
      }
      const teamName = await deps.withSchema(
        async (tx) => (await tx<{ name: string }[]>`select name from teams where id = ${teamId}`)[0]?.name ?? 'equipe',
      );
      const label = `Plantão365 - ${teamName} (${stampOf(now)})`.slice(0, 100);
      const slug = await provider.createRotation({ teamSlug: config.splunkTeamSlug, label, shifts: plan.shifts });
      if (config.rotationSlug && config.escalationPolicy) {
        const moved = await repointPolicy(provider, config.escalationPolicy, config.rotationSlug, slug).catch((err) => {
          deps.logger.warn(
            { teamId, err: err instanceof Error ? err.message : 'unknown' },
            'Policy não religada à rotação nova',
          );
          return false;
        });
        if (!moved) deps.logger.warn({ teamId }, 'Passo da policy não apontava para a rotação anterior: mantido como está');
      }
      try {
        await deps.withSchema((tx) => saveRotationSlug(tx, teamId, slug, peopleSnapshot(plan, config.baseUsername)));
      } catch {
        deps.logger.error({ teamId, slug }, 'Rotação criada no Splunk, mas o slug não foi salvo');
        return failure(502, 'slug_not_saved', `Rotação criada no Splunk (${slug}), mas não foi possível salvar o slug.`);
      }
      if (existing) {
        await provider.deleteRotation(config.splunkTeamSlug, existing).catch((err) => {
          deps.logger.warn(
            { teamId, slug: existing.slug, err: err instanceof Error ? err.message : 'unknown' },
            'Rotação anterior não apagada: fica órfã',
          );
        });
      }
      deps.logger.info({ teamId, slug, shifts: plan.shifts.length }, 'Rotação com as pessoas do plantão criada');
      return { plan, slug, replaced: true };
    } catch (err) {
      if (err instanceof ProviderError) return fromProviderError(err);
      throw err;
    }
  });

/** A policy tem algum passo apontando para a rotation `slug`? */
export async function policyUsesRotation(provider: OnCallProvider, policySlug: string, slug: string): Promise<boolean> {
  const policy = await provider.getPolicy(policySlug);
  return policy.steps.some((st) => st.entries.some((e) => e.type === 'rotation_group' && e.rotationSlug === slug));
}

/** Plantões publicados na janela, já com o usuário do Splunk de cada pessoa (quem não é achado fica de fora). */
export async function loadPlanShifts(
  deps: Pick<IntegrationDeps, 'withSchema'>,
  provider: OnCallProvider,
  teamId: string,
  config: ConfigDto,
  now: Date,
): Promise<PlanShift[]> {
  const shifts = await deps.withSchema((tx) =>
    loadShifts(tx, teamId, now, horizonEnd(now, config.horizonDays), config.handoffOffsetMinutes),
  );
  const usernames = new Map<string, string | null>();
  const out: PlanShift[] = [];
  for (const s of shifts) {
    if (!usernames.has(s.email)) usernames.set(s.email, await provider.findUsernameByEmail(s.email));
    const username = usernames.get(s.email);
    if (username) out.push({ startsAt: s.startsAt, endsAt: s.endsAt, username });
  }
  return out;
}

/** Entrada de `applyRotation` com a opção ligada (criar ou conferir a rotation ao aplicar a política). */
export async function applyPeopleRotation(
  deps: IntegrationDeps,
  provider: OnCallProvider,
  teamId: string,
  config: ConfigDto,
  now: Date,
): Promise<PeopleRotationResult> {
  try {
    // Ao aplicar a política, se a rotation de pessoas já existe não se refaz: quem a atualiza é a sincronização.
    if (config.rotationSlug) {
      const applied = await deps.withSchema(
        async (tx) =>
          (
            await tx<{ rotation_applied: { kind?: string } | null }[]>`
              select rotation_applied from team_config where team_id = ${teamId}`
          )[0]?.rotation_applied,
      );
      const existing = (await provider.listRotations(config.splunkTeamSlug)).find((r) => r.slug === config.rotationSlug);
      if (existing && existing.shiftCount !== 0 && applied?.kind === 'people') {
        return { ok: true, slug: existing.slug, created: false, outdated: false };
      }
    }
    const planShifts = await loadPlanShifts(deps, provider, teamId, config, now);
    const result = await ensurePeopleRotation(deps, provider, teamId, config, planShifts, now);
    if (!('plan' in result)) return result;
    return { ok: true, slug: result.slug, created: result.replaced, outdated: false };
  } catch (err) {
    if (err instanceof ProviderError) return fromProviderError(err);
    throw err;
  }
}
