import { lookup as dnsLookup } from 'node:dns/promises';
import { ProviderError } from './types.js';

/*
 * Defesa de SSRF: `normalizeApiUrl` (config.ts) já barra host interno literal, mas não resolve o
 * nome. Aqui resolvemos o host e recusamos quando ele aponta para faixa privada/link-local/metadata,
 * fechando o caso de domínio público que resolve para dentro da rede (inclui rebind, por ser
 * checado no momento da chamada).
 */

/** Assinatura mínima de `dns.lookup` com `{ all: true }`, injetável nos testes. */
export type LookupAll = (hostname: string) => Promise<{ address: string; family: number }[]>;

const defaultLookup: LookupAll = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

/** IPv4 em faixa não roteável/privada/link-local (inclui 169.254.169.254, metadata de cloud). */
function isPrivateV4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 10 || a === 127 || a === 0) return true; // 10/8, loopback, "este host"
  if (a === 169 && b === 254) return true; // link-local + metadata
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
  return false;
}

/** IP (v4 ou v6, inclusive v6-mapeado) que não deve ser alvo de chamada externa. */
export function isPrivateIp(raw: string): boolean {
  const ip = raw.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]!; // tira colchetes e zona
  if (ip.includes('.') && !ip.includes(':')) return isPrivateV4(ip);
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // v4 mapeado em v6
  if (mapped) return isPrivateV4(mapped[1]!);
  if (ip === '::1' || ip === '::') return true; // loopback / unspecified
  if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true; // fe80::/10
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // fc00::/7 ULA
  return false;
}

/** Resolve o host e lança `ProviderError('invalid')` se qualquer endereço for interno. */
export async function assertPublicHost(hostname: string, lookup: LookupAll = defaultLookup): Promise<void> {
  let addresses: { address: string; family: number }[];
  try {
    addresses = await lookup(hostname);
  } catch {
    throw new ProviderError('invalid', `Não foi possível resolver o endereço da API (${hostname}).`);
  }
  if (addresses.length === 0 || addresses.some((a) => isPrivateIp(a.address))) {
    throw new ProviderError('invalid', 'O endereço da API resolve para um destino interno; bloqueado.');
  }
}
