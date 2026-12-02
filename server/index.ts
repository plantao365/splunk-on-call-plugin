import { definePlugin, type PluginEnv } from '@plantao365/plugin-sdk';
import type { Context } from 'hono';
import { getConfig, listTeamMembers, parseConfigInput, saveConfig } from './config.js';
import { createSecretCipher, parseKeyring, SecretConfigError, type SecretCipher } from './crypto.js';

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

    router.get('/status', auth.requirePermission(PERMISSION.viewHistory), async (c) => {
      const teamId = teamOf(c);
      if (!teamId) return noTeam(c);
      const config = await ctx.withSchema((tx) => getConfig(tx, teamId));
      const configured = Object.values(config.secrets).every((s) => s.set) && config.apiUrl !== '';
      return c.json({ available: cipher !== null, configured, enabled: config.enabled, lastRun: null });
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
  },
});
