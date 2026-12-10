import type { PluginContext } from '@plantao365/plugin-sdk';

/**
 * Credenciais em repouso passam pela criptografia do core (`ctx.crypto`): a chave é a env
 * `ENCRYPTION_KEY` do servidor do Plantão365; o plugin não tem chave própria. Este módulo só
 * adapta o contexto `{ teamId, field }` ao contexto autenticado (AAD) do core.
 */

export interface SecretContext {
  teamId: string;
  field: string;
}

export interface SecretCipher {
  encrypt(plaintext: string, context: SecretContext): string;
  decrypt(blob: string, context: SecretContext): string;
  /** Máscara para exibir na tela: nunca devolve o valor, só o fim. */
  mask(plaintext: string): string;
}

/** `null` quando o core não tem `ENCRYPTION_KEY` (a integração fica indisponível). */
export function createSecretCipher(crypto: PluginContext['crypto']): SecretCipher | null {
  if (!crypto.available) return null;
  return {
    encrypt: (plaintext, { teamId, field }) => crypto.encrypt(plaintext, [teamId, field]),
    decrypt: (blob, { teamId, field }) => crypto.decrypt(blob, [teamId, field]),
    mask: (plaintext) => crypto.mask(plaintext),
  };
}
