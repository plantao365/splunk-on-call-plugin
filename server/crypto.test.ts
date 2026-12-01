import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSecretCipher, maskSecret, parseKeyring, SecretConfigError } from './crypto.js';

const key = () => randomBytes(32).toString('base64');
const ctx = { teamId: 'team-1', field: 'api_key' };

describe('parseKeyring', () => {
  it('rejeita ausente, tamanho errado, formato inválido e versão repetida', () => {
    expect(() => parseKeyring(undefined)).toThrow(SecretConfigError);
    expect(() => parseKeyring('1:' + randomBytes(16).toString('base64'))).toThrow(SecretConfigError);
    expect(() => parseKeyring('abc')).toThrow(SecretConfigError);
    expect(() => parseKeyring(`1:${key()},1:${key()}`)).toThrow(SecretConfigError);
  });

  it('aceita várias versões', () => {
    expect([...parseKeyring(`1:${key()},2:${key()}`).keys()]).toEqual([1, 2]);
  });
});

describe('SecretCipher', () => {
  const cipher = createSecretCipher(parseKeyring(`1:${key()}`));

  it('faz roundtrip e não deixa o texto em claro no blob', () => {
    const blob = cipher.encrypt('sk-super-secreta', ctx);
    expect(blob).not.toContain('sk-super-secreta');
    expect(cipher.decrypt(blob, ctx)).toBe('sk-super-secreta');
  });

  it('gera blobs diferentes para o mesmo valor (IV e DEK aleatórios)', () => {
    expect(cipher.encrypt('x', ctx)).not.toBe(cipher.encrypt('x', ctx));
  });

  it('falha com AAD diferente: outra equipe ou outro campo', () => {
    const blob = cipher.encrypt('segredo', ctx);
    expect(() => cipher.decrypt(blob, { ...ctx, teamId: 'team-2' })).toThrow();
    expect(() => cipher.decrypt(blob, { ...ctx, field: 'routing_key' })).toThrow();
  });

  it('detecta adulteração', () => {
    const [f, v, wrapped, value] = cipher.encrypt('segredo', ctx).split('.');
    const bytes = Buffer.from(value!, 'base64url');
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    const tampered = [f, v, wrapped, bytes.toString('base64url')].join('.');
    expect(() => cipher.decrypt(tampered, ctx)).toThrow();
    expect(() => cipher.decrypt('lixo', ctx)).toThrow('blob_invalid');
  });

  it('rotação: cifra com a maior versão e ainda decifra a antiga', () => {
    const k1 = key();
    const old = createSecretCipher(parseKeyring(`1:${k1}`)).encrypt('antigo', ctx);
    const rotated = createSecretCipher(parseKeyring(`1:${k1},2:${key()}`));
    expect(rotated.currentVersion).toBe(2);
    expect(rotated.versionOf(old)).toBe(1);
    expect(rotated.decrypt(old, ctx)).toBe('antigo');
    expect(rotated.versionOf(rotated.encrypt('novo', ctx))).toBe(2);
  });

  it('falha se a versão da KEK foi removida', () => {
    const old = createSecretCipher(parseKeyring(`1:${key()}`)).encrypt('x', ctx);
    expect(() => createSecretCipher(parseKeyring(`2:${key()}`)).decrypt(old, ctx)).toThrow(
      'kek_version_unknown',
    );
  });
});

describe('maskSecret', () => {
  it('mostra só o fim', () => {
    expect(maskSecret('abcdef123456')).toBe('••••3456');
    expect(maskSecret('abc')).toBe('••••');
  });
});
