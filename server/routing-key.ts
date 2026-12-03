import { ProviderError, type OnCallProvider } from './provider/types.js';

/** Nome padrão da routing key de uma equipe: `plantao365-<equipe>` em minúsculas, sem acento. */
export function defaultRoutingKey(teamName: string): string {
  const slug = teamName
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `plantao365-${slug || 'equipe'}`;
}

export type EnsureRoutingKeyResult = 'created' | 'linked' | 'unchanged' | 'conflict';

/**
 * Garante que a routing key aponta para a policy. Idempotente: já ligada = nada a fazer; criação que
 * colide com chave criada em paralelo relista e atualiza. Chave existente em outra(s) policy(s):
 * com `appendToExisting` acrescenta a policy sem remover os targets atuais; sem ele devolve
 * `conflict` e não toca (evita desviar alertas de quem já usa a chave).
 */
export async function ensureRoutingKey(
  provider: OnCallProvider,
  routingKey: string,
  policy: string,
  options: { appendToExisting: boolean },
): Promise<EnsureRoutingKeyResult> {
  const find = async () =>
    (await provider.listRoutingKeys()).find((k) => k.routingKey.toLowerCase() === routingKey.toLowerCase());
  const link = async (existing: Awaited<ReturnType<typeof find>>): Promise<EnsureRoutingKeyResult> => {
    if (!existing) {
      await provider.createRoutingKey(routingKey, policy);
      return 'created';
    }
    if (existing.policySlugs.includes(policy)) return 'unchanged';
    if (!options.appendToExisting) return 'conflict';
    await provider.updateRoutingKey(existing.routingKey, [...existing.policySlugs, policy], existing.isMultiResponder);
    return 'linked';
  };
  const existing = await find();
  try {
    return await link(existing);
  } catch (err) {
    if (existing || !(err instanceof ProviderError) || err.code !== 'invalid') throw err;
    return link(await find());
  }
}
