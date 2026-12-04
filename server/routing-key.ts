import type { PluginLogger, PluginSql } from '@plantao365/plugin-sdk';
import { markRoutingKeyLinked, saveRoutingKey } from './config.js';
import type { SecretCipher } from './crypto.js';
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

interface LinkDeps {
  withSchema<T>(fn: (tx: PluginSql) => Promise<T>): Promise<T>;
  cipher: SecretCipher;
  logger: Pick<PluginLogger, 'info' | 'warn'>;
}

/**
 * Chamada pela sincronização: se a routing key ainda não está marcada como ligada, garante-a no
 * Splunk (a salva na configuração, ou `plantao365-<equipe>`) e grava a marca que apaga o alerta da
 * Visão geral. Best effort: nunca lança nem falha o sync; conflito ou erro deixam o alerta aceso.
 */
export async function ensureRoutingKeyOnSync(
  deps: LinkDeps,
  provider: OnCallProvider,
  teamId: string,
  policy: string,
  savedKey: string | null,
): Promise<EnsureRoutingKeyResult | 'failed'> {
  try {
    const teamName = await deps.withSchema(
      async (tx) => (await tx<{ name: string }[]>`select name from teams where id = ${teamId}`)[0]?.name ?? 'equipe',
    );
    const key = savedKey ?? defaultRoutingKey(teamName);
    const result = await ensureRoutingKey(provider, key, policy, { appendToExisting: savedKey !== null });
    if (result === 'conflict') {
      deps.logger.warn({ teamId, policy }, 'Routing key padrão já aponta para outra policy: não alterada');
      return result;
    }
    await deps.withSchema(async (tx) => {
      if (savedKey === null) await saveRoutingKey(tx, deps.cipher, teamId, key, null);
      await markRoutingKeyLinked(tx, teamId);
    });
    deps.logger.info({ teamId, policy, result }, 'Routing key da policy garantida pela sincronização');
    return result;
  } catch (err) {
    deps.logger.warn({ teamId, err: err instanceof Error ? err.message : 'unknown' }, 'Sync não conseguiu garantir a routing key');
    return 'failed';
  }
}
