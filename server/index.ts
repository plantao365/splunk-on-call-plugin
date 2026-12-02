import { definePlugin, type PluginEnv } from '@plantao365/plugin-sdk';
import type { Context } from 'hono';
import { nextCycleAt } from './cadence.js';
import { getConfig, listTeamMembers, parseConfigInput, readSecrets, saveConfig } from './config.js';
import { createSecretCipher, parseKeyring, SecretConfigError, type SecretCipher } from './crypto.js';
import { registerSyncEvents } from './events.js';
import { JOB_INTERVAL_MS, runDueTeams } from './job.js';
import { createVictorOpsProvider } from './provider/victorops.js';
import { applyPolicy } from './policy.js';
import { ProviderError } from './provider/types.js';
import { getRun, isRunId, lastRun, lastSuccessAt, listRuns } from './runs.js';
import { syncTeam, type SyncDeps } from './sync.js';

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
    let cipher: SecretCipher | null = null;
    try {
      cipher = createSecretCipher(parseKeyring(process.env.SPLUNK_PLUGIN_KEK));
    } catch (err) {
      if (!(err instanceof SecretConfigError)) throw err;
      // Sem chave não há como guardar credenciais: a integração fica desabilitada, o plugin sobe.
      ctx.logger.warn({ reason: err.message }, 'Integração Splunk desabilitada: chave ausente ou inválida');
    }
    const { router, auth } = ctx;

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
          message: 'A chave de criptografia (SPLUNK_PLUGIN_KEK) não está configurada no servidor.',
        },
        503,
      );

    router.get('/status', auth.requirePermission(PERMISSION.viewHistory), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      const { config, last, success } = await ctx.withSchema(async (tx) => ({
        config: await getConfig(tx, teamId),
        last: await lastRun(tx, teamId),
        success: await lastSuccessAt(tx, teamId),
      }));
      const configured =
        Object.values(config.secrets).every((s) => s.set) &&
        config.apiUrl !== '' &&
        config.escalationPolicy !== '' &&
        config.baseUsername !== '';
      const nextCycle =
        config.enabled && configured
          ? nextCycleAt(config.cadence, config.runHour, new Date(), success).toISOString()
          : null;
      return c.json({
        available: cipher !== null,
        configured,
        enabled: config.enabled,
        cadence: config.cadence,
        lastRun: last,
        nextCycleAt: nextCycle,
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
        message: result.created ? 'Política criada no Splunk.' : 'Política do Splunk atualizada.',
      });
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

    router.get('/members', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      const members = await ctx.withSchema((tx) => listTeamMembers(tx, teamId));
      return c.json({ members });
    });

    router.put('/config', auth.requirePermission(PERMISSION.manageConfig), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      if (!cipher) {
        return c.json(
          {
            error: 'encryption_unavailable',
            message: 'A chave de criptografia (SPLUNK_PLUGIN_KEK) não está configurada no servidor.',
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
        return saved;
      });
      if (!result.ok) {
        return c.json(
          { error: 'validation_error', message: result.errors.join(' '), details: result.errors },
          422,
        );
      }
      return c.json({ config: result.config, message: 'Configuração salva.' });
    });

    // Sem a chave de criptografia não há credenciais para usar: job e eventos nem são registrados.
    if (cipher) {
      registerSyncEvents(ctx);
      const deps = syncDeps(cipher);
      ctx.jobs.register({ name: 'sync', intervalMs: JOB_INTERVAL_MS, run: async () => void (await runDueTeams(deps)) });
    }
  },
});
