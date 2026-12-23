import { pluginApi } from '@plantao365/web-sdk';

export const PLUGIN_ID = 'splunk-on-call';
export const apiPath = pluginApi(PLUGIN_ID);

export * from './paths';

/** Permissões declaradas em plantao365.plugin.json (o kernel prefixa com o id do plugin). */
export const PERMISSION = {
  manageConfig: `${PLUGIN_ID}.config:manage`,
  viewHistory: `${PLUGIN_ID}.history:view`,
  runSync: `${PLUGIN_ID}.sync:run`,
} as const;

export type RunStatus = 'running' | 'success' | 'partial' | 'failed' | 'skipped';
export type RunTrigger = 'scheduled' | 'manual' | 'schedule-impact';
export type AssignmentAction = 'created' | 'kept' | 'removed' | 'failed' | 'skipped' | 'deferred';

export const STATUS_LABEL: Record<RunStatus, string> = {
  running: 'Em andamento',
  success: 'Sucesso',
  partial: 'Parcial',
  failed: 'Falhou',
  skipped: 'Ignorada',
};
export const TRIGGER_LABEL: Record<RunTrigger, string> = {
  scheduled: 'Agendada',
  manual: 'Manual',
  'schedule-impact': 'Mudança na escala',
};
export const ACTION_LABEL: Record<AssignmentAction, string> = {
  created: 'Criado',
  kept: 'Mantido',
  removed: 'Removido',
  failed: 'Falhou',
  skipped: 'Ignorado',
  deferred: 'Adiado',
};

export interface RunCounts {
  created: number;
  kept: number;
  removed: number;
  failed: number;
  skipped: number;
  deferred?: number;
}

export interface Run {
  id: string;
  trigger: RunTrigger;
  status: RunStatus;
  changed: boolean;
  fallbackApplied: boolean;
  periodStart: string;
  periodEnd: string;
  /** Quando o pedido nasceu (evento da escala); igual ao início nas execuções sem fila. */
  requestedAt: string;
  startedAt: string;
  finishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  counts: RunCounts;
}

export interface RunAssignment {
  start: string;
  end: string;
  userName: string | null;
  splunkUsername: string | null;
  action: AssignmentAction;
  error?: string;
}

export interface RunDetail extends Run {
  assignments: RunAssignment[];
}

export interface SplunkStatus {
  available: boolean;
  configured: boolean;
  enabled: boolean;
  handoffOffsetMinutes?: number;
  /** Quantos dias à frente a escala é lida e agendada no Splunk. */
  horizonDays?: number;
  /** Último dia (AAAA-MM-DD) enviado ao Splunk: o horizonte, limitado à antecedência que ele aceita. */
  horizonEndsOn?: string;
  batchDays?: number;
  splunkMaxAheadDays?: number;
  /** Turnos além da antecedência aceita pelo Splunk, aguardando entrar na janela. */
  pendingBeyondLimit?: { shifts: number; nextWindowAt: string | null };
  lastRun: Run | null;
  /** Fila de sincronização: o que ainda não terminou (pedido aguardando e execução em andamento). */
  queue?: {
    pending: { requestedAt: string; runsAt: string } | null;
    running: Run | null;
  };
  nextSyncAt: string | null;
  /** Último sync com sucesso (null = nunca). */
  lastSuccessAt?: string | null;
  /** Sem sucesso há mais de 12 h com a integração ativa. */
  stale?: boolean;
  /** Plantão de hoje na escala publicada (para o alerta da Visão geral). */
  onCall?: {
    hasShiftToday: boolean;
    activeNow: boolean;
    /** Início do próximo plantão na janela de leitura; null = nenhum. */
    nextShiftAt: string | null;
    /** Cobertura do Splunk esvaziada por falta de escala (só o fallback é acionado). */
    coverageReleased: boolean;
  };
}

const SP_PARTS = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

const spParts = (iso: string): Record<string, string> | null => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return Object.fromEntries(SP_PARTS.formatToParts(date).map((p) => [p.type, p.value]));
};

/** dd/MM/yyyy; aceita data local (AAAA-MM-DD) ou instante ISO (fuso America/Sao_Paulo). */
export const formatDate = (value: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const z = spParts(value);
  return z ? `${z.day}/${z.month}/${z.year}` : value;
};

/** dd/MM/yyyy HH:mm:ss no fuso America/Sao_Paulo. */
export const formatDateTime = (iso: string): string => {
  const z = spParts(iso);
  return z ? `${z.day}/${z.month}/${z.year} ${z.hour}:${z.minute}:${z.second}` : iso;
};

/** Frase curta com o resultado, para o cartão de status. */
export const runSummary = (run: Run): string => {
  const { created, removed, failed, skipped, deferred = 0 } = run.counts;
  if (run.status === 'running') return 'Sincronização iniciada: lendo a escala e atualizando o Splunk. Pode levar alguns minutos.';
  if (run.status === 'failed') return run.errorMessage ?? 'Não foi possível trocar quem recebe a chamada.';
  if (run.status === 'skipped') return run.errorMessage ?? 'Nada a fazer.';
  const parts = [`${created} criado(s)`, `${removed} removido(s)`];
  if (failed + skipped > 0) parts.push(`${failed + skipped} com problema`);
  if (deferred > 0) parts.push(`${deferred} adiado(s) para a próxima execução`);
  return run.changed || deferred > 0 ? parts.join(', ') : 'Nada mudou: o Splunk já estava correto.';
};

/** Maior deslocamento da troca da chamada (12 h), igual ao da API. */
export const MAX_OFFSET_MINUTES = 720;

/** Horizonte de sincronização: padrão e teto, iguais aos da API. */
export const DEFAULT_HORIZON_DAYS = 14;
export const MAX_HORIZON_DAYS = 365;
/** Antecedência máxima que o Splunk aceita; turnos além disso ficam pendentes até entrarem na janela. */
export const SPLUNK_MAX_AHEAD_DAYS = 90;
/** Lote de agendamento (dias): padrão e limites, iguais aos da API. */
export const DEFAULT_BATCH_DAYS = 30;
export const BATCH_DAYS_LIMITS = { min: 7, max: 90 } as const;

/** Frequência do sync por equipe (minutos): padrões e limites, iguais aos da API. */
export const SYNC_SCHEDULE_DEFAULTS = {
  refreshIntervalMinutes: 360,
  retryIntervalMinutes: 60,
  skippedRetryMinutes: 360,
} as const;
export const SYNC_SCHEDULE_LIMITS = {
  refreshIntervalMinutes: { min: 15, max: 1440 },
  retryIntervalMinutes: { min: 5, max: 1440 },
  skippedRetryMinutes: { min: 15, max: 1440 },
} as const;
export type SyncIntervalField = keyof typeof SYNC_SCHEDULE_LIMITS;

/** Minutos em linguagem corrente: 90 vira "1 h 30 min"; valor inválido vira vazio. */
export const formatMinutes = (minutes: number): string => {
  if (!Number.isInteger(minutes) || minutes <= 0) return '';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
};

/** Resumo, em uma frase, do que a frequência configurada faz (espelha server/job.ts). */
export const syncScheduleSummary = (
  v: Pick<
    ConfigValues,
    'refreshEnabled' | 'refreshIntervalMinutes' | 'retryEnabled' | 'retryIntervalMinutes' | 'skippedRetryMinutes'
  >,
): string => {
  if (!v.refreshEnabled) {
    return 'Sem releitura periódica: só mudança na escala e o botão Sincronizar atualizam o Splunk.';
  }
  const every = formatMinutes(Number(v.refreshIntervalMinutes));
  const head = every ? `Relê a escala a cada ${every}` : 'Relê a escala periodicamente';
  if (!v.retryEnabled) return `${head}; depois de uma falha não tenta de novo sozinho.`;
  const retry = formatMinutes(Number(v.retryIntervalMinutes));
  const skipped = formatMinutes(Number(v.skippedRetryMinutes));
  const after = retry ? `tenta de novo após ${retry}` : 'tenta de novo';
  return `${head}; depois de uma falha ${after}${skipped ? ` (${skipped} se a equipe estiver sem turnos publicados)` : ''}.`;
};

/** AAAA-MM-DD para dd/mm/aaaa. */
export const formatDay = formatDate;

export type HandoffDirection = 'before' | 'after';
export const HANDOFF_DIRECTION_LABEL: Record<HandoffDirection, string> = {
  before: 'Antes do início do plantão',
  after: 'Depois do início do plantão',
};

/** Quando a chamada troca em relação ao início do plantão, em linguagem corrente. */
export const handoffText = (offsetMinutes: number): string => {
  if (offsetMinutes === 0) return 'no início do plantão';
  const minutes = Math.abs(offsetMinutes);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const amount = [hours > 0 ? `${hours} h` : '', rest > 0 ? `${rest} min` : ''].filter(Boolean).join(' ');
  return `${amount} ${offsetMinutes < 0 ? 'antes' : 'depois'} do início do plantão`;
};

export const SECRET_FIELDS = ['apiId', 'apiKey', 'routingKey'] as const;
export type SecretField = (typeof SECRET_FIELDS)[number];
/** Campos de credencial do formulário de configuração; a routing key fica na etapa Time e política. */
export const FORM_SECRET_FIELDS = ['apiId', 'apiKey'] as const;
/** A routing key é opcional (criada com a política; a etapa Time e política permite trocá-la). */
export const REQUIRED_SECRET_FIELDS = ['apiId', 'apiKey'] as const;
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
  handoffOffsetMinutes: number;
  horizonDays: number;
  batchDays: number;
  /** Releitura periódica (rede de segurança) e novas tentativas após falha, em minutos. */
  refreshEnabled: boolean;
  refreshIntervalMinutes: number;
  retryEnabled: boolean;
  retryIntervalMinutes: number;
  skippedRetryMinutes: number;
  apiUrl: string;
  escalationPolicy: string;
  baseUsername: string;
  fallbackUserIds: string[];
  fallbackDelayMinutes: number;
  /** Quem recebe a 2ª chamada quando o fallback está de plantão no turno. */
  fallbackOnDutyStrategy: FallbackOnDutyStrategy;
  fallbackManagerId: string | null;
  splunkTeamSlug: string;
  /** Nome do time no Splunk (vazio até ser resolvido). */
  splunkTeamName: string;
  rotationSlug: string;
  /** Horários mudaram depois de a rotation ser criada no Splunk. */
  rotationOutdated: boolean;
  /** Cobertura esvaziada no Splunk por falta de plantão publicado. */
  coverageReleased: boolean;
  peopleRotation: boolean;
  unifiedPolicy: boolean;
  /** Horários da rotation, derivados do cadastro de escala. */
  rotation: CoverageGroup[];
  reminders: ReminderRule[];
  secrets: Record<SecretField, SecretState>;
  /** A integração já ligou a routing key à política no Splunk. */
  routingKeyLinked: boolean;
  businessHours: BusinessHoursConfig;
  updatedAt: string | null;
}

export type RoutingMode = 'business' | 'oncall';

/** Modo de chamada escolhido na etapa Rotação. */
export type CallMode = 'oncall' | 'business' | 'unified';

/** Horário comercial: policy do time todo e virada da routing key pelos horários do Plantão365. */
export interface BusinessHoursConfig {
  enabled: boolean;
  policySlug: string;
  appliedMode: RoutingMode | null;
  currentMode: RoutingMode | null;
}

/** Dias da semana com o mesmo horário de plantão (um turno da rotation). */
export interface CoverageGroup {
  days: string[];
  label: string;
  start: string;
  end: string;
}

export type ReminderKind = 'before' | 'start' | 'end';

export interface ReminderRule {
  kind: ReminderKind;
  minutes: number;
  assignee: boolean;
  fallback: boolean;
}

export const REMINDER_KIND_LABEL: Record<ReminderKind, string> = {
  before: 'Antes de o plantão começar',
  start: 'Quando o plantão começa',
  end: 'Depois que o plantão termina',
};

/** Sugestão: 24 h e 1 h antes e no início, para plantonista e fallback. */
export const SUGGESTED_REMINDERS: ReminderRule[] = [
  { kind: 'before', minutes: 1440, assignee: true, fallback: true },
  { kind: 'before', minutes: 60, assignee: true, fallback: true },
  { kind: 'start', minutes: 0, assignee: true, fallback: true },
];

export const MAX_REMINDERS = 10;
export const MAX_BEFORE_MINUTES = 7 * 24 * 60;

export type LinkStatus = 'linked' | 'not_in_team' | 'pending' | 'missing';

export const LINK_LABEL: Record<LinkStatus, string> = {
  linked: 'Vinculado',
  not_in_team: 'Fora do time',
  pending: 'Convite pendente',
  missing: 'Não encontrado',
};

export interface MemberLink {
  userId: string;
  name: string;
  email: string;
  status: LinkStatus;
  username: string | null;
}

export interface ReminderLogEntry {
  id: string;
  kind: ReminderKind;
  minutes: number;
  role: 'assignee' | 'fallback';
  recipientName: string;
  shiftStartsAt: string;
  shiftEndsAt: string;
  sentAt: string;
}

/** "1 dia", "2 h", "1 h 30 min": antecedência em linguagem corrente. */
export const humanMinutes = (minutes: number): string => {
  if (minutes > 0 && minutes % 1440 === 0) return minutes === 1440 ? '1 dia' : `${minutes / 1440} dias`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours > 0 ? `${hours} h` : '', rest > 0 ? `${rest} min` : ''].filter(Boolean).join(' ') || '0 min';
};

export interface SplunkTeam {
  slug: string;
  name: string;
}

export interface TeamUser {
  username: string;
  name: string;
  verified: boolean;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
}

/** Valores do formulário: credenciais só têm texto quando a pessoa digita um valor novo. */
export interface ConfigValues {
  enabled: boolean;
  handoffDirection: HandoffDirection;
  handoffMinutes: string;
  horizonDays: string;
  batchDays: string;
  refreshEnabled: boolean;
  refreshIntervalMinutes: string;
  retryEnabled: boolean;
  retryIntervalMinutes: string;
  skippedRetryMinutes: string;
  apiUrl: string;
  escalationPolicy: string;
  baseUsername: string;
  fallbackUserIds: string[];
  fallbackDelayMinutes: string;
  fallbackOnDutyStrategy: FallbackOnDutyStrategy;
  /** Vazio = nenhum. */
  fallbackManagerId: string;
  apiId: string;
  apiKey: string;
}

export type FallbackOnDutyStrategy = 'next_fallback' | 'manager';

export type ConfigErrors = Partial<Record<keyof ConfigValues, string>>;

const HOST_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** Deslocamento assinado (negativo = antes) a partir dos campos do formulário. */
export const handoffOffsetOf = (values: Pick<ConfigValues, 'handoffDirection' | 'handoffMinutes'>): number => {
  const minutes = Number(values.handoffMinutes) || 0;
  return values.handoffDirection === 'before' && minutes !== 0 ? -minutes : minutes;
};

export const valuesFrom = (config: SplunkConfig): ConfigValues => ({
  enabled: config.enabled,
  handoffDirection: config.handoffOffsetMinutes > 0 ? 'after' : 'before',
  handoffMinutes: String(Math.abs(config.handoffOffsetMinutes)),
  horizonDays: String(config.horizonDays ?? DEFAULT_HORIZON_DAYS),
  batchDays: String(config.batchDays ?? DEFAULT_BATCH_DAYS),
  refreshEnabled: config.refreshEnabled ?? true,
  refreshIntervalMinutes: String(config.refreshIntervalMinutes ?? SYNC_SCHEDULE_DEFAULTS.refreshIntervalMinutes),
  retryEnabled: config.retryEnabled ?? true,
  retryIntervalMinutes: String(config.retryIntervalMinutes ?? SYNC_SCHEDULE_DEFAULTS.retryIntervalMinutes),
  skippedRetryMinutes: String(config.skippedRetryMinutes ?? SYNC_SCHEDULE_DEFAULTS.skippedRetryMinutes),
  apiUrl: config.apiUrl,
  escalationPolicy: config.escalationPolicy,
  baseUsername: config.baseUsername,
  fallbackUserIds: config.fallbackUserIds,
  fallbackDelayMinutes: String(config.fallbackDelayMinutes),
  fallbackOnDutyStrategy: config.fallbackOnDutyStrategy ?? 'next_fallback',
  fallbackManagerId: config.fallbackManagerId ?? '',
  apiId: '',
  apiKey: '',
});

/** Validação do cliente (a API valida de novo): ativar exige endereço, API ID e API key. */
export function validateConfig(values: ConfigValues, config: SplunkConfig): ConfigErrors {
  const errors: ConfigErrors = {};
  const offset = Number(values.handoffMinutes);
  if (values.handoffMinutes.trim() === '' || !Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET_MINUTES) {
    errors.handoffMinutes = `Informe entre 0 e ${MAX_OFFSET_MINUTES} minutos.`;
  }
  const horizon = Number(values.horizonDays);
  if (values.horizonDays.trim() === '' || !Number.isInteger(horizon) || horizon < 1 || horizon > MAX_HORIZON_DAYS) {
    errors.horizonDays = `Informe entre 1 e ${MAX_HORIZON_DAYS} dias.`;
  }
  const batch = Number(values.batchDays);
  if (values.batchDays.trim() === '' || !Number.isInteger(batch) || batch < BATCH_DAYS_LIMITS.min || batch > BATCH_DAYS_LIMITS.max) {
    errors.batchDays = `Informe entre ${BATCH_DAYS_LIMITS.min} e ${BATCH_DAYS_LIMITS.max} dias.`;
  }
  for (const field of Object.keys(SYNC_SCHEDULE_LIMITS) as SyncIntervalField[]) {
    const { min, max } = SYNC_SCHEDULE_LIMITS[field];
    const minutes = Number(values[field]);
    if (values[field].trim() === '' || !Number.isInteger(minutes) || minutes < min || minutes > max) {
      errors[field] = `Informe entre ${min} e ${max} minutos.`;
    }
  }
  const delay = Number(values.fallbackDelayMinutes);
  if (!Number.isInteger(delay) || delay < 0 || delay > 1440) {
    errors.fallbackDelayMinutes = 'Informe entre 0 e 1440 minutos.';
  }
  if (values.fallbackOnDutyStrategy === 'manager' && !values.fallbackManagerId) {
    errors.fallbackManagerId = 'Escolha o gestor.';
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
    if (config.escalationPolicy && !values.escalationPolicy.trim()) errors.escalationPolicy = 'Clique em "Criar política no Splunk" (ou informe uma existente em Avançado) para ativar.';
    if (config.baseUsername && !values.baseUsername.trim()) errors.baseUsername = 'Escolha o usuário base para ativar; a política é criada em seguida pelo plugin.';
    for (const field of REQUIRED_SECRET_FIELDS) {
      if (!values[field].trim() && !config.secrets[field].set) {
        errors[field] = `Informe a ${SECRET_LABEL[field]} para ativar.`;
      }
    }
  }
  return errors;
}

/** Corpo do PUT /config. Só segue credencial digitada agora; em branco mantém a guardada no servidor. */
export const payloadOf = (values: ConfigValues) => ({
  enabled: values.enabled,
  handoffOffsetMinutes: handoffOffsetOf(values),
  horizonDays: Number(values.horizonDays),
  batchDays: Number(values.batchDays),
  refreshEnabled: values.refreshEnabled,
  refreshIntervalMinutes: Number(values.refreshIntervalMinutes),
  retryEnabled: values.retryEnabled,
  retryIntervalMinutes: Number(values.retryIntervalMinutes),
  skippedRetryMinutes: Number(values.skippedRetryMinutes),
  apiUrl: values.apiUrl.trim(),
  escalationPolicy: values.escalationPolicy.trim(),
  baseUsername: values.baseUsername.trim(),
  fallbackUserIds: values.fallbackUserIds,
  fallbackDelayMinutes: Number(values.fallbackDelayMinutes),
  fallbackOnDutyStrategy: values.fallbackOnDutyStrategy,
  fallbackManagerId: values.fallbackManagerId || null,
  ...Object.fromEntries(FORM_SECRET_FIELDS.filter((f) => values[f].trim()).map((f) => [f, values[f].trim()])),
});
