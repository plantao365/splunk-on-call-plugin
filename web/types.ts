import { pluginApi } from '@plantao365/web-sdk';

export const PLUGIN_ID = 'splunk-on-call';
export const apiPath = pluginApi(PLUGIN_ID);

/** Telas do plugin em /ext/splunk-on-call (rotas declaradas em index.tsx). */
export const SPLUNK_PATH = `/ext/${PLUGIN_ID}`;
export const CONFIG_PATH = `${SPLUNK_PATH}/config`;

/** Permissões declaradas em plantao365.plugin.json (o kernel prefixa com o id do plugin). */
export const PERMISSION = {
  manageConfig: `${PLUGIN_ID}.config:manage`,
  viewHistory: `${PLUGIN_ID}.history:view`,
  runSync: `${PLUGIN_ID}.sync:run`,
} as const;

export interface SplunkStatus {
  available: boolean;
  configured: boolean;
  enabled: boolean;
  lastRun: null;
}

export type Cadence = 'daily' | 'weekly' | 'monthly';
export const CADENCE_LABEL: Record<Cadence, string> = {
  daily: 'Diária',
  weekly: 'Semanal',
  monthly: 'Mensal',
};

export const SECRET_FIELDS = ['apiId', 'apiKey', 'routingKey'] as const;
export type SecretField = (typeof SECRET_FIELDS)[number];
export const SECRET_LABEL: Record<SecretField, string> = {
  apiId: 'API ID',
  apiKey: 'API key',
  routingKey: 'Routing key',
};

export interface SecretState {
  set: boolean;
  /** Últimos 4 caracteres; a API nunca devolve o valor. */
  hint: string | null;
}

export interface SplunkConfig {
  enabled: boolean;
  cadence: Cadence;
  runHour: number;
  apiUrl: string;
  escalationPolicy: string;
  fallbackUserIds: string[];
  fallbackDelayMinutes: number;
  secrets: Record<SecretField, SecretState>;
  updatedAt: string | null;
}

export interface TeamMember {
  id: string;
  name: string;
}

/** Valores do formulário: credenciais só têm texto quando a pessoa digita um valor novo. */
export interface ConfigValues {
  enabled: boolean;
  cadence: Cadence;
  runHour: string;
  apiUrl: string;
  escalationPolicy: string;
  fallbackUserIds: string[];
  fallbackDelayMinutes: string;
  apiId: string;
  apiKey: string;
  routingKey: string;
}

export type ConfigErrors = Partial<Record<keyof ConfigValues, string>>;

const HOST_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

export const valuesFrom = (config: SplunkConfig): ConfigValues => ({
  enabled: config.enabled,
  cadence: config.cadence,
  runHour: String(config.runHour),
  apiUrl: config.apiUrl,
  escalationPolicy: config.escalationPolicy,
  fallbackUserIds: config.fallbackUserIds,
  fallbackDelayMinutes: String(config.fallbackDelayMinutes),
  apiId: '',
  apiKey: '',
  routingKey: '',
});

/** Validação do cliente (a API valida de novo): ativar exige endereço e as três credenciais. */
export function validateConfig(values: ConfigValues, config: SplunkConfig): ConfigErrors {
  const errors: ConfigErrors = {};
  const hour = Number(values.runHour);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) errors.runHour = 'Informe uma hora entre 0 e 23.';
  const delay = Number(values.fallbackDelayMinutes);
  if (!Number.isInteger(delay) || delay < 0 || delay > 1440) {
    errors.fallbackDelayMinutes = 'Informe entre 0 e 1440 minutos.';
  }
  const url = values.apiUrl.trim();
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || !HOST_PATTERN.test(parsed.hostname)) throw new Error();
    } catch {
      errors.apiUrl = 'Informe um endereço https de domínio público.';
    }
  } else if (values.enabled) errors.apiUrl = 'Informe o endereço da API para ativar.';
  if (values.enabled) {
    for (const field of SECRET_FIELDS) {
      if (!values[field].trim() && !config.secrets[field].set) {
        errors[field] = `Informe a ${SECRET_LABEL[field]} para ativar.`;
      }
    }
  }
  return errors;
}
