import { pluginApi } from '@plantao365/web-sdk';

export const PLUGIN_ID = 'splunk-on-call';
export const apiPath = pluginApi(PLUGIN_ID);

/** Telas do plugin em /ext/splunk-on-call (rotas declaradas em index.tsx). */
export const SPLUNK_PATH = `/ext/${PLUGIN_ID}`;

/** Permissões declaradas em plantao365.plugin.json (o kernel prefixa com o id do plugin). */
export const PERMISSION = {
  manageConfig: `${PLUGIN_ID}.config:manage`,
  viewHistory: `${PLUGIN_ID}.history:view`,
  runSync: `${PLUGIN_ID}.sync:run`,
} as const;

export interface SplunkStatus {
  available: boolean;
  configured: boolean;
  lastRun: null;
}
