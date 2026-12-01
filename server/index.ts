import { definePlugin } from '@plantao365/plugin-sdk';
import { createSecretCipher, parseKeyring, SecretConfigError, type SecretCipher } from './crypto.js';

/** Permissões declaradas em plantao365.plugin.json (o kernel prefixa com o id do plugin). */
export const PERMISSION = {
  manageConfig: 'splunk-on-call.config:manage',
  viewHistory: 'splunk-on-call.history:view',
  runSync: 'splunk-on-call.sync:run',
} as const;

/**
 * Integração com o Splunk On-Call. Esqueleto: por enquanto só expõe o status e valida a chave
 * de criptografia. Configuração, sincronização, histórico e fallback entram nas próximas etapas.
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

    ctx.router.get('/status', ctx.auth.requirePermission(PERMISSION.viewHistory), (c) =>
      c.json({ available: cipher !== null, configured: false, lastRun: null }),
    );
  },
});
