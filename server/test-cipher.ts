import type { PluginContext } from '@plantao365/plugin-sdk';
import { createSecretCipher, type SecretCipher } from './crypto.js';

/**
 * `ctx.crypto` falso para testes: reversível e amarrado ao contexto (como o do core), sem chave.
 * A cifra real (AES-256-GCM) é testada no core.
 */
export function fakeCoreCrypto(available = true): PluginContext['crypto'] {
  const fail = () => {
    throw new Error('encryption_unavailable');
  };
  return {
    available,
    currentVersion: available ? 1 : 0,
    versionOf: (blob) => (blob.startsWith('v1.1.') ? 1 : null),
    mask: (p) => (p.length <= 4 ? '••••' : `••••${p.slice(-4)}`),
    encrypt: available
      ? (plaintext, context) =>
          `v1.1.${Buffer.from(JSON.stringify({ plaintext, context })).toString('base64url')}.x`
      : fail,
    decrypt: available
      ? (blob, context) => {
          const body = blob.split('.')[2];
          if (!blob.startsWith('v1.1.') || !body) throw new Error('blob_invalid');
          const parsed = JSON.parse(Buffer.from(body, 'base64url').toString()) as {
            plaintext: string;
            context: string[];
          };
          if (parsed.context.join('|') !== context.join('|')) throw new Error('context_mismatch');
          return parsed.plaintext;
        }
      : fail,
  };
}

export const testCipher = (): SecretCipher => createSecretCipher(fakeCoreCrypto())!;
