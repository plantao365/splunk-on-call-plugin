import { describe, expect, it } from 'vitest';
import { assertPublicHost, isPrivateIp } from './private-ip.js';
import { ProviderError } from './types.js';

describe('isPrivateIp', () => {
  it('reconhece faixas privadas/internas v4', () => {
    for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '192.168.1.1', '172.16.0.1', '172.31.255.255', '100.64.0.1', '0.0.0.0']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it('aceita IPs públicos v4', () => {
    for (const ip of ['203.0.113.10', '8.8.8.8', '172.15.0.1', '172.32.0.1']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('reconhece internos v6 (inclusive v4-mapeado e com colchetes/zona)', () => {
    for (const ip of ['::1', '::', 'fe80::1', 'fc00::1', 'fd12::ab', '[::1]', 'fe80::1%eth0', '::ffff:10.0.0.1']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false);
  });
});

describe('assertPublicHost', () => {
  it('passa para host público', async () => {
    await expect(assertPublicHost('x', async () => [{ address: '203.0.113.5', family: 4 }])).resolves.toBeUndefined();
  });

  it('bloqueia se algum endereço for interno', async () => {
    await expect(
      assertPublicHost('x', async () => [{ address: '203.0.113.5', family: 4 }, { address: '169.254.169.254', family: 4 }]),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it('bloqueia quando a resolução falha', async () => {
    await expect(assertPublicHost('x', async () => { throw new Error('nxdomain'); })).rejects.toBeInstanceOf(ProviderError);
  });
});
