import { definePlugin, type PluginEnv } from '@plantao365/plugin-sdk';
import type { Context } from 'hono';
import { horizonEnd, localDateString, nextRefreshAt, reachDays, SPLUNK_MAX_AHEAD_DAYS } from './refresh.js';
import { getConfig, listTeamMembers, normalizeApiUrl, parseConfigInput, readSecrets, saveConfig } from './config.js';
import { createSecretCipher, type SecretCipher } from './crypto.js';
import { createCoreReader, setCoreReader } from './core.js';
import { registerSyncEvents } from './events.js';
import { JOB_INTERVAL_MS, runDueTeams } from './job.js';
import { onCallToday } from './today.js';
import { runWorkHours } from './workhours.js';
import { alertStaleTeams, isStale } from './staleness.js';
import { createVictorOpsProvider } from './provider/victorops.js';
import { applyPolicy, reapplyPolicyOnConfigSave } from './policy.js';
import { connect, inviteMember, listMemberLinks, listTeamUsers } from './members.js';
import { listReminderLog, runReminders, type ReminderDeps } from './reminders.js';
import { applyRotation, linkRoutingKey } from './rotation.js';
import { fillSplunkTeamName } from './team-name.js';
import { removeBusinessPolicy, runBusinessRouting, setBusinessHours, type BusinessDeps } from './business-hours.js';
import {
  isSlug,
  isUsername,
  saveBaseUsername,
  parseRemindersInput,
  saveReminders,
  saveSplunkTeam,
} from './settings.js';
import { ProviderError, type SplunkUser } from './provider/types.js';
import { getRun, isRunId, lastRun, lastSuccessAt, listRuns, pendingSyncAt, purgeOldRuns, runningRun } from './runs.js';
import { EVENT_DEBOUNCE_MS } from './job.js';
import { syncTeam, type SyncDeps } from './sync.js';

/** Usuários verificados do Splunk achados por e-mail (compartilhado entre requisições). */
const userCache = new Map<string, { at: number; user: SplunkUser }>();

/** Permissões declaradas em plantao365.plugin.json (o kernel prefixa com o id do plugin). */
export const PERMISSION = {
  manageConfig: 'splunk-on-call.config:manage',
  viewHistory: 'splunk-on-call.history:view',
  runSync: 'splunk-on-call.sync:run',
} as const;

/**
 * Integração com o Splunk On-Call. Por enquanto: configuração por equipe com credenciais
 * cifradas e status. Sincronização, histórico e fallback entram nas próximas etapas.
 */
export default definePlugin({
  async setup(ctx) {
    // A chave é do core (ENCRYPTION_KEY). Sem ela não há como guardar credenciais: a integração
    // fica desabilitada, o plugin sobe.
    const cipher: SecretCipher | null = createSecretCipher(ctx.crypto);
    if (!cipher) {
      ctx.logger.warn({ reason: 'ENCRYPTION_KEY não configurada' }, 'Integração Splunk desabilitada: chave ausente');
    }
    const { router, auth } = ctx;
    // Turnos e membros vêm do ctx.core (acessos em `requires`); sem autorização o plugin não sobe.
    setCoreReader(createCoreReader(ctx.core));

    const teamOf = (c: Context<PluginEnv>) => c.get('teamId');
    const noTeam = (c: Context<PluginEnv>) =>
      c.json({ error: 'team_required', message: 'Selecione uma equipe.' }, 400);

    const syncDeps = (activeCipher: SecretCipher): SyncDeps => ({
      withSchema: ctx.withSchema,
      enqueueEmail: ctx.enqueueEmail,
      logger: ctx.logger,
      cipher: activeCipher,
      createProvider: createVictorOpsProvider,
      now: () => new Date(),
    });
    const unavailable = (c: Context<PluginEnv>) =>
      c.json(
        {
          error: 'encryption_unavailable',
          message: 'A chave de criptografia (ENCRYPTION_KEY) não está configurada no servidor do Plantão365.',
        },
        503,
      );

    router.get('/status', auth.requirePermission(PERMISSION.viewHistory), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      const { config, last, success, onCall, running, pending } = await ctx.withSchema(async (tx) => {
        const config = await getConfig(tx, teamId);
        return {
          config,
          last: await lastRun(tx, teamId),
          running: await runningRun(tx, teamId),
          pending: await pendingSyncAt(tx, teamId),
          success: await lastSuccessAt(tx, teamId),
          onCall: await onCallToday(teamId, new Date(), reachDays(config.horizonDays), config.handoffOffsetMinutes),
        };
      });
      const configured =
        config.secrets.apiId.set &&
        config.secrets.apiKey.set &&
        config.apiUrl !== '' &&
        config.escalationPolicy !== '' &&
        config.baseUsername !== '';
      const nextSync =
        config.enabled && configured && config.refreshEnabled
          ? nextRefreshAt(new Date(), success, config.refreshIntervalMinutes * 60_000).toISOString()
          : null;
      return c.json({
        available: cipher !== null,
        configured,
        enabled: config.enabled,
        handoffOffsetMinutes: config.handoffOffsetMinutes,
        horizonDays: config.horizonDays,
        batchDays: config.batchDays,
        splunkMaxAheadDays: SPLUNK_MAX_AHEAD_DAYS,
        horizonEndsOn: localDateString(horizonEnd(new Date(), reachDays(config.horizonDays))),
        pendingBeyondLimit: { shifts: config.pendingShifts, nextWindowAt: config.nextWindowAt },
        lastRun: last,
        queue: {
          pending: config.enabled && pending
            ? { requestedAt: pending.toISOString(), runsAt: new Date(pending.getTime() + EVENT_DEBOUNCE_MS).toISOString() }
            : null,
          running,
        },
        nextSyncAt: nextSync,
        onCall: { ...onCall, coverageReleased: config.coverageReleased },
        lastSuccessAt: success ? success.toISOString() : null,
        stale:
          config.enabled &&
          configured &&
          isStale(new Date(), success, config.updatedAt ? new Date(config.updatedAt) : new Date(), config),
      });
    });

    router.get('/runs', auth.requirePermission(PERMISSION.viewHistory), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      return c.json({ runs: await ctx.withSchema((tx) => listRuns(tx, teamId)) });
    });

    router.get('/runs/:id', auth.requirePermission(PERMISSION.viewHistory), async (c) => {
      const teamId = teamOf(c);
      const id = c.req.param('id');
      if (!teamId) return noTeam(c);
      const run = isRunId(id) ? await ctx.withSchema((tx) => getRun(tx, teamId, id)) : null;
      return run
        ? c.json({ run })
        : c.json({ error: 'not_found', message: 'Execução não encontrada.' }, 404);
    });

    router.post('/test', auth.requirePermission(PERMISSION.runSync), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      const activeCipher = cipher;
      const loaded = await ctx.withSchema(async (tx) => ({
        config: await getConfig(tx, teamId),
        secrets: await readSecrets(tx, activeCipher, teamId).catch(() => null),
      }));
      if (!loaded.secrets || !loaded.config.apiUrl || !loaded.config.escalationPolicy) {
        return c.json(
          {
            error: 'validation_error',
            message: 'Salve o endereço, as credenciais e a política antes de testar a conexão.',
          },
          422,
        );
      }
      let result: { ok: boolean; code: string | null; message: string };
      try {
        await createVictorOpsProvider({
          baseUrl: loaded.config.apiUrl,
          apiId: loaded.secrets.apiId,
          apiKey: loaded.secrets.apiKey,
        }).healthCheck(loaded.config.escalationPolicy);
        result = { ok: true, code: null, message: 'Conexão com o Splunk On-Call ok.' };
      } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        result = { ok: false, code: err.code, message: err.message };
      }
      await ctx.withSchema((tx) =>
        ctx.audit(tx, {
          actorId: c.get('user')!.id,
          action: 'connection.test',
          entityType: 'splunk_team_config',
          entityId: teamId,
          after: { ok: result.ok, code: result.code },
        }),
      );
      return c.json(result);
    });

    // Testa endereço e credenciais (digitados agora; o que faltar vem do salvo) listando os times.
    router.post('/connection/test', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      const activeCipher = cipher;
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const typed = (key: string) => (typeof body?.[key] === 'string' ? (body[key] as string).trim() : '');
      const loaded = await ctx.withSchema(async (tx) => ({
        config: await getConfig(tx, teamId),
        secrets: await readSecrets(tx, activeCipher, teamId).catch(() => null),
      }));
      const rawUrl = typed('apiUrl') || loaded.config.apiUrl;
      const apiId = typed('apiId') || loaded.secrets?.apiId || '';
      const apiKey = typed('apiKey') || loaded.secrets?.apiKey || '';
      if (!rawUrl || !apiId || !apiKey) {
        return c.json({ error: 'config_incomplete', message: 'Informe o endereço, o API ID e a API key para testar.' }, 422);
      }
      const url = normalizeApiUrl(rawUrl);
      if (url.error) return c.json({ error: 'validation_error', message: url.error }, 422);
      try {
        const teams = await createVictorOpsProvider({ baseUrl: url.value!, apiId, apiKey }).listTeams();
        return c.json({ teams: teams.length });
      } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        return c.json({ error: `splunk_${err.code}`, message: err.message }, 502);
      }
    });

    router.get('/policy/teams', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      const activeCipher = cipher;
      const loaded = await ctx.withSchema(async (tx) => ({
        config: await getConfig(tx, teamId),
        secrets: await readSecrets(tx, activeCipher, teamId).catch(() => null),
      }));
      if (!loaded.secrets || !loaded.config.apiUrl) {
        return c.json(
          { error: 'config_incomplete', message: 'Salve o endereço e as credenciais antes de listar os times.' },
          422,
        );
      }
      try {
        const teams = await createVictorOpsProvider({
          baseUrl: loaded.config.apiUrl,
          apiId: loaded.secrets.apiId,
          apiKey: loaded.secrets.apiKey,
        }).listTeams();
        return c.json({ teams });
      } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        return c.json({ error: `splunk_${err.code}`, message: err.message }, 502);
      }
    });

    router.post('/policy', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const result = await applyPolicy(
        { ...syncDeps(cipher) },
        teamId,
        {
          name: typeof body?.name === 'string' ? body.name : undefined,
          teamSlug: typeof body?.teamSlug === 'string' ? body.teamSlug : undefined,
          confirmReplace: body?.confirmReplace === true,
          actorId: c.get('user')!.id,
        },
      );
      if (!result.ok) {
        return c.json({ error: result.error, message: result.message }, result.status);
      }
      await ctx.withSchema((tx) =>
        ctx.audit(tx, {
          actorId: c.get('user')!.id,
          action: result.created ? 'policy.create' : 'policy.update',
          entityType: 'splunk_team_config',
          entityId: teamId,
          after: { slug: result.slug, steps: result.steps.length },
        }),
      );
      return c.json({
        slug: result.slug,
        created: result.created,
        routingKeyLinked: result.routingKeyLinked ?? false,
        ...(result.routingKeyWarning ? { routingKeyWarning: result.routingKeyWarning } : {}),
        message: result.created ? 'Política criada no Splunk.' : 'Política do Splunk atualizada.',
      });
    });

    const audit = (c: Context<PluginEnv>, teamId: string, action: string, after: Record<string, unknown>) =>
      ctx.withSchema((tx) =>
        ctx.audit(tx, {
          actorId: c.get('user')!.id,
          action,
          entityType: 'splunk_team_config',
          entityId: teamId,
          after,
        }),
      );

    router.put('/splunk-team', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!isSlug(body?.teamSlug)) {
        return c.json({ error: 'validation_error', message: 'Escolha um time do Splunk.' }, 422);
      }
      const slug = body!.teamSlug as string;
      await ctx.withSchema((tx) => saveSplunkTeam(tx, teamId, slug, c.get('user')!.id));
      await audit(c, teamId, 'splunk-team.update', { slug });
      let teamName = '';
      if (cipher) {
        const sync = syncDeps(cipher);
        const connected = await connect(sync, teamId, { needTeam: true });
        if (connected.ok) teamName = await fillSplunkTeamName(sync, connected.conn.provider, teamId, slug);
      }
      return c.json({ teamSlug: slug, teamName, message: 'Time do Splunk salvo.' });
    });

    router.get('/splunk/team-users', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      const result = await listTeamUsers(syncDeps(cipher), teamId);
      return result.ok
        ? c.json({ users: result.users })
        : c.json({ error: result.error, message: result.message }, result.status);
    });

    router.put('/base-user', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!isUsername(body?.username)) {
        return c.json({ error: 'validation_error', message: 'Escolha um usuário do Splunk.' }, 422);
      }
      const username = body!.username as string;
      await ctx.withSchema((tx) => saveBaseUsername(tx, teamId, username, c.get('user')!.id));
      await audit(c, teamId, 'base-user.update', { username });
      return c.json({ username, message: 'Usuário base salvo.' });
    });

    router.get('/splunk/members', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      const result = await listMemberLinks({ ...syncDeps(cipher), userCache }, teamId);
      return result.ok
        ? c.json({ members: result.members })
        : c.json({ error: result.error, message: result.message }, result.status);
    });

    router.post('/splunk/members/:userId/invite', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      const userId = c.req.param('userId');
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      if (!isRunId(userId)) return c.json({ error: 'not_found', message: 'Membro não encontrado.' }, 404);
      const result = await inviteMember({ ...syncDeps(cipher), userCache }, teamId, userId);
      if (!result.ok) return c.json({ error: result.error, message: result.message }, result.status);
      await audit(c, teamId, 'member.invite', {
        userId,
        username: result.username,
        invited: result.invited,
        addedToTeam: result.addedToTeam,
      });
      return c.json({
        username: result.username,
        message: result.invited ? 'Convite enviado e membro adicionado ao time.' : 'Membro adicionado ao time do Splunk.',
      });
    });

    router.post('/rotation', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      const result = await applyRotation(syncDeps(cipher), teamId);
      if (!result.ok) return c.json({ error: result.error, message: result.message }, result.status);
      await audit(c, teamId, 'rotation.create', { slug: result.slug, created: result.created });
      return c.json({
        slug: result.slug,
        created: result.created,
        outdated: result.outdated,
        message: result.recreated
          ? 'A rotação estava sem turnos e foi recriada no Splunk. Aplique a política de novo para ligá-la ao passo 1.'
          : result.created
            ? 'Rotação criada no Splunk.'
            : 'A rotação já existe no Splunk.',
      });
    });

    router.put('/business-hours', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      if (typeof body?.enabled !== 'boolean') {
        return c.json({ error: 'validation_error', message: 'Informe se o horário comercial está ligado.' }, 422);
      }
      const result = await setBusinessHours({ ...syncDeps(cipher), now: () => new Date() }, teamId, body.enabled);
      if (!result.ok) return c.json({ error: result.error, message: result.message }, result.status);
      await audit(c, teamId, 'business-hours.update', {
        enabled: result.enabled,
        policySlug: result.policySlug,
        mode: result.mode,
      });
      return c.json({
        enabled: result.enabled,
        policySlug: result.policySlug,
        mode: result.mode,
        message: result.enabled ? 'Horário comercial ligado.' : 'Horário comercial desligado.',
      });
    });

    router.put('/people-rotation', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      if (typeof body?.enabled !== 'boolean') {
        return c.json({ error: 'validation_error', message: 'Informe se a rotação com as pessoas está ligada.' }, 422);
      }
      const enabled = body.enabled;
      // Pede nova sincronização: ela cria (ou deixa de usar) a rotação de pessoas.
      await ctx.withSchema(
        (tx) => tx`
          update team_config set people_rotation = ${enabled}, sync_requested_at = now(), updated_at = now()
          where team_id = ${teamId}`,
      );
      await audit(c, teamId, 'rotation.people', { enabled });
      return c.json({
        enabled,
        message: enabled ? 'Rotação com as pessoas ligada.' : 'Rotação com as pessoas desligada.',
      });
    });

    router.put('/unified-policy', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      if (typeof body?.enabled !== 'boolean') {
        return c.json({ error: 'validation_error', message: 'Informe se a policy única está ligada.' }, 422);
      }
      const enabled = body.enabled;
      let businessPolicy: Awaited<ReturnType<typeof removeBusinessPolicy>> | null = null;
      if (enabled) {
        // A routing key volta para a policy do plantão e a virada por horário sai de cena.
        const off = await setBusinessHours({ ...syncDeps(cipher), now: () => new Date() }, teamId, false);
        if (!off.ok) return c.json({ error: off.error, message: off.message }, off.status);
        // A policy do horário comercial deixa de ter uso: apaga (a sincronização tenta de novo se falhar aqui).
        businessPolicy = await removeBusinessPolicy({ ...syncDeps(cipher), now: () => new Date() }, teamId);
      }
      await ctx.withSchema(
        (tx) =>
          enabled
            ? tx`update team_config set unified_policy = true, people_rotation = true, workhours_applied = null,
                   sync_requested_at = now(), updated_at = now() where team_id = ${teamId}`
            : tx`update team_config set unified_policy = false, sync_requested_at = now(), updated_at = now()
                 where team_id = ${teamId}`,
      );
      await audit(c, teamId, 'policy.unified', { enabled });
      return c.json({
        enabled,
        businessPolicyRemoved: businessPolicy?.ok ? businessPolicy.deleted : false,
        message: enabled ? 'Policy única ligada.' : 'Policy única desligada.',
      });
    });

    router.post('/routing-key', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const typed = typeof body?.routingKey === 'string' ? body.routingKey.trim() : '';
      if (typed.length > 512) {
        return c.json({ error: 'validation_error', message: 'Routing key inválida.' }, 422);
      }
      const result = await linkRoutingKey(syncDeps(cipher), teamId, {
        routingKey: typed || undefined,
        actorId: c.get('user')!.id,
      });
      if (!result.ok) return c.json({ error: result.error, message: result.message }, result.status);
      await audit(c, teamId, 'routing-key.link', {});
      return c.json({ message: 'Routing key ligada à política.' });
    });

    router.put('/reminders', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      const { value, errors } = parseRemindersInput(await c.req.json().catch(() => null));
      if (!value) return c.json({ error: 'validation_error', message: errors.join(' '), details: errors }, 422);
      await ctx.withSchema((tx) => saveReminders(tx, teamId, value, c.get('user')!.id));
      await audit(c, teamId, 'reminders.update', { rules: value.length });
      return c.json({ rules: value, message: 'Avisos salvos.' });
    });

    router.get('/reminders/log', auth.requirePermission(PERMISSION.viewHistory), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      return c.json({ entries: await ctx.withSchema((tx) => listReminderLog(tx, teamId)) });
    });

    router.post('/sync', auth.requirePermission(PERMISSION.runSync), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) return unavailable(c);
      const run = await syncTeam(syncDeps(cipher), teamId, 'manual');
      await ctx.withSchema((tx) =>
        ctx.audit(tx, {
          actorId: c.get('user')!.id,
          action: 'sync.run',
          entityType: 'splunk_team_config',
          entityId: teamId,
          after: { status: run.status, changed: run.changed, runId: run.id },
        }),
      );
      return c.json({ run });
    });

    router.get('/config', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      const config = await ctx.withSchema((tx) => getConfig(tx, teamId));
      return c.json({ available: cipher !== null, config });
    });

    // Para assistentes de IA (MCP): a configuração sem nada das credenciais, nem a dica.
    router.get('/settings', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      const { secrets: _secrets, ...config } = await ctx.withSchema((tx) => getConfig(tx, teamId));
      return c.json({ available: cipher !== null, config });
    });

    router.get('/members', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      const members = await listTeamMembers(teamId);
      return c.json({ members });
    });

    router.put('/config', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) {
        return c.json(
          {
            error: 'encryption_unavailable',
            message: 'A chave de criptografia (ENCRYPTION_KEY) não está configurada no servidor do Plantão365.',
          },
          503,
        );
      }
      const { value, errors } = parseConfigInput(await c.req.json().catch(() => null));
      if (!value) {
        return c.json({ error: 'validation_error', message: errors.join(' '), details: errors }, 422);
      }
      const activeCipher = cipher;
      const result = await ctx.withSchema(async (tx) => {
        const before = await getConfig(tx, teamId);
        const saved = await saveConfig(tx, activeCipher, teamId, value, c.get('user')!.id);
        if (!saved.ok) return saved;
        // Auditoria sem valores de credencial: só quais campos mudaram.
        const { secrets: _b, ...beforeFields } = before;
        const { secrets: _a, ...afterFields } = saved.config;
        await ctx.audit(tx, {
          actorId: c.get('user')!.id,
          action: 'config.update',
          entityType: 'splunk_team_config',
          entityId: teamId,
          before: beforeFields,
          after: { ...afterFields, secretsChanged: saved.secretsChanged },
        });
        return { ...saved, before };
      });
      if (!result.ok) {
        return c.json(
          { error: 'validation_error', message: result.errors.join(' '), details: result.errors },
          422,
        );
      }
      const policy = await reapplyPolicyOnConfigSave(
        syncDeps(activeCipher),
        teamId,
        result.before,
        result.config,
        c.get('user')!.id,
      );
      return c.json({
        config: result.config,
        ...(policy ? { policy } : {}),
        message: policy?.warning ?? 'Configuração salva.',
      });
    });

    // Avisos por e-mail só dependem da escala publicada, não das credenciais do Splunk.
    const reminderDeps: ReminderDeps = {
      withSchema: ctx.withSchema,
      enqueueEmail: ctx.enqueueEmail,
      logger: ctx.logger,
      now: () => new Date(),
    };
    ctx.jobs.register({
      name: 'reminders',
      intervalMs: JOB_INTERVAL_MS,
      run: async () => void (await runReminders(reminderDeps)),
    });

    // Sem a chave de criptografia não há credenciais para usar: job e eventos nem são registrados.
    if (cipher) {
      registerSyncEvents(ctx);
      const deps = syncDeps(cipher);
      ctx.jobs.register({
        name: 'business-routing',
        intervalMs: JOB_INTERVAL_MS,
        run: async () => void (await runBusinessRouting({ ...deps, now: () => new Date() } satisfies BusinessDeps)),
      });
      let lastStaleCheck = 0;
      let lastPurge = 0;
      ctx.jobs.register({
        name: 'sync',
        intervalMs: JOB_INTERVAL_MS,
        run: async () => {
          await runDueTeams(deps);
          await runWorkHours(deps);
          // Verificação de integração parada/defasada: a cada 15 min basta (e-mail é deduplicado por dia).
          if (Date.now() - lastStaleCheck >= 15 * 60_000) {
            lastStaleCheck = Date.now();
            await alertStaleTeams(deps);
          }
          // Expurgo do histórico antigo (PII em sync_runs): uma vez por dia basta.
          if (Date.now() - lastPurge >= 24 * 60 * 60_000) {
            lastPurge = Date.now();
            const purged = await ctx.withSchema((tx) => purgeOldRuns(tx)).catch(() => 0);
            if (purged > 0) ctx.logger.info({ purged }, 'Histórico de sincronizações antigo expurgado');
          }
        },
      });
    }
  },
});
