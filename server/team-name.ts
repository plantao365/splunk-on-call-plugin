import type { PluginSql } from '@plantao365/plugin-sdk';
import type { OnCallProvider } from './provider/types.js';

/**
 * Descobre o nome do time do Splunk pelo slug e o grava para a Visão geral exibir. Best effort:
 * falha ou time não encontrado deixam o nome vazio (a tela mostra um texto genérico) e nunca lançam.
 */
export async function fillSplunkTeamName(
  deps: { withSchema<T>(fn: (tx: PluginSql) => Promise<T>): Promise<T> },
  provider: OnCallProvider,
  teamId: string,
  slug: string,
): Promise<string> {
  try {
    const name = (await provider.listTeams()).find((t) => t.slug === slug)?.name ?? '';
    if (name) {
      await deps.withSchema(
        (tx) => tx`update team_config set splunk_team_name = ${name}
          where team_id = ${teamId} and splunk_team_slug = ${slug}`,
      );
    }
    return name;
  } catch {
    return '';
  }
}
