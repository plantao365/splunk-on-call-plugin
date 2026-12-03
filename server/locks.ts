import type { PluginSql } from '@plantao365/plugin-sdk';
import type { Failure } from './members.js';

/** Tempo máximo que uma operação de provisionamento segura a trava (cobre retries do Splunk). */
const LOCK_MINUTES = 5;

/**
 * Serializa operações de provisionamento da equipe (cada `scope` tem a sua trava). Quem chega com a
 * trava ocupada recebe 409 em vez de criar o mesmo recurso em paralelo; a trava expira sozinha se o
 * processo cair no meio.
 */
export async function withProvisionLock<T>(
  deps: { withSchema<R>(fn: (tx: PluginSql) => Promise<R>): Promise<R> },
  teamId: string,
  scope: string,
  fn: () => Promise<T>,
): Promise<T | Failure> {
  const got = await deps.withSchema(
    (tx) => tx<{ team_id: string }[]>`
      insert into integration_locks (team_id, scope, locked_until)
      values (${teamId}, ${scope}, now() + ${`${LOCK_MINUTES} minutes`}::interval)
      on conflict (team_id, scope) do update set locked_until = excluded.locked_until
        where integration_locks.locked_until < now()
      returning team_id`,
  );
  if (got.length === 0) {
    return {
      ok: false,
      status: 409,
      error: 'operation_in_progress',
      message: 'Já existe uma operação igual em andamento para esta equipe. Aguarde e tente de novo.',
    };
  }
  try {
    return await fn();
  } finally {
    await deps
      .withSchema((tx) => tx`delete from integration_locks where team_id = ${teamId} and scope = ${scope}`)
      .catch(() => undefined);
  }
}
