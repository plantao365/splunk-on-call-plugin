import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Criptografia de credenciais em repouso: AES-256-GCM com envelope.
 *
 * - Cada valor ganha uma chave de dados (DEK) aleatória; a DEK é cifrada pela chave mestra (KEK).
 * - A AAD (`teamId|campo|versão da KEK`) amarra o blob à equipe e ao campo: copiar o blob para
 *   outra linha ou coluna falha na verificação da tag.
 * - A KEK vem do ambiente do host: `SPLUNK_PLUGIN_KEK="1:<base64 de 32 bytes>[,2:<...>]"`.
 *   A maior versão cifra; as demais só decifram (rotação sem perder dados antigos).
 *
 * Formato: `v1.<versão da KEK>.<DEK cifrada (iv|tag|dado)>.<valor cifrado (iv|tag|dado)>`, em base64url.
 */

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const FORMAT = 'v1';

export interface SecretCipher {
  encrypt(plaintext: string, context: SecretContext): string;
  decrypt(blob: string, context: SecretContext): string;
  /** Versão da KEK que cifra novos valores. */
  readonly currentVersion: number;
  /** Versão da KEK usada num blob (para saber o que precisa de re-cifragem). */
  versionOf(blob: string): number | null;
}

export interface SecretContext {
  teamId: string;
  field: string;
}

export class SecretConfigError extends Error {}

/** Lê o chaveiro de `SPLUNK_PLUGIN_KEK`; lança se ausente ou fraco (a integração fica desabilitada). */
export function parseKeyring(raw: string | undefined): Map<number, Buffer> {
  if (!raw?.trim()) throw new SecretConfigError('SPLUNK_PLUGIN_KEK não configurada.');
  const keys = new Map<number, Buffer>();
  for (const entry of raw.split(',')) {
    const [version, material, ...rest] = entry.trim().split(':');
    const n = Number(version);
    if (!Number.isInteger(n) || n < 1 || !material || rest.length > 0) {
      throw new SecretConfigError('SPLUNK_PLUGIN_KEK inválida: use "<versão>:<base64>[,...]".');
    }
    const key = Buffer.from(material, 'base64');
    if (key.length !== KEY_BYTES) {
      throw new SecretConfigError(`SPLUNK_PLUGIN_KEK v${n} deve ter ${KEY_BYTES} bytes (base64).`);
    }
    if (keys.has(n)) throw new SecretConfigError(`SPLUNK_PLUGIN_KEK v${n} repetida.`);
    keys.set(n, key);
  }
  return keys;
}

const aad = (ctx: SecretContext, version: number) =>
  Buffer.from(`${ctx.teamId}|${ctx.field}|${version}`, 'utf8');

const seal = (key: Buffer, data: Buffer, ad: Buffer): Buffer => {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(ad);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
};

const open = (key: Buffer, sealed: Buffer, ad: Buffer): Buffer => {
  if (sealed.length < IV_BYTES + TAG_BYTES) throw new Error('blob_invalid');
  const iv = sealed.subarray(0, IV_BYTES);
  const tag = sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const body = sealed.subarray(IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(ad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
};

export function createSecretCipher(keyring: Map<number, Buffer>): SecretCipher {
  const currentVersion = Math.max(...keyring.keys());
  const parse = (blob: string) => {
    const [format, version, wrapped, value, ...rest] = blob.split('.');
    const n = Number(version);
    if (format !== FORMAT || !Number.isInteger(n) || !wrapped || !value || rest.length > 0) {
      throw new Error('blob_invalid');
    }
    return { version: n, wrapped, value };
  };

  return {
    currentVersion,
    versionOf(blob) {
      try {
        return parse(blob).version;
      } catch {
        return null;
      }
    },
    encrypt(plaintext, context) {
      const kek = keyring.get(currentVersion)!;
      const dek = randomBytes(KEY_BYTES);
      const ad = aad(context, currentVersion);
      const value = seal(dek, Buffer.from(plaintext, 'utf8'), ad);
      const wrapped = seal(kek, dek, ad);
      dek.fill(0);
      return [FORMAT, currentVersion, wrapped.toString('base64url'), value.toString('base64url')].join('.');
    },
    decrypt(blob, context) {
      const { version, wrapped, value } = parse(blob);
      const kek = keyring.get(version);
      if (!kek) throw new Error('kek_version_unknown');
      const ad = aad(context, version);
      const dek = open(kek, Buffer.from(wrapped, 'base64url'), ad);
      try {
        return open(dek, Buffer.from(value, 'base64url'), ad).toString('utf8');
      } finally {
        dek.fill(0);
      }
    },
  };
}

/** Mascara para exibir na tela: nunca devolve o valor, só o fim. */
export const maskSecret = (plaintext: string): string =>
  plaintext.length <= 4 ? '••••' : `••••${plaintext.slice(-4)}`;
