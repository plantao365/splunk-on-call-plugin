import { core } from './core.js';
import type { PluginTx } from '@plantao365/plugin-sdk';
import type { SecretCipher } from './crypto.js';
import {
  DEFAULT_HORIZON_DAYS,
  DEFAULT_SYNC_SCHEDULE,
  MAX_HORIZON_DAYS,
  BATCH_DAYS_LIMITS,
  DEFAULT_BATCH_DAYS,
  MAX_OFFSET_MINUTES,
  SYNC_SCHEDULE_LIMITS,
  type SyncSchedule,
} from './refresh.js';
import { loadCoverage, type CoverageGroup } from './coverage.js';
import { currentRoutingMode, type RoutingMode } from './routing-mode.js';
import { isRotationOutdated, readReminders, type ReminderRule } from './settings.js';

/*
 * Configuração da integração por equipe. As queries usam nomes sem schema: rodam em
 * `ctx.withSchema`, que põe `plugin_splunk_on_call` no search_path. As credenciais só entram e
 * saem cifradas; a API devolve apenas se existem e uma dica com os últimos 4 caracteres.
 */

export const SECRET_FIELDS = ['apiId', 'apiKey', 'routingKey'] as const;
export type SecretField = (typeof SECRET_FIELDS)[number];
/** A routing key é opcional: só o botão "Ligar routing key à política" a usa. */
export const REQUIRED_SECRET_FIELDS = ['apiId', 'apiKey'] as const satisfies readonly SecretField[];

/** Nome usado na AAD da criptografia: amarra o blob ao campo. */
const AAD_FIELD: Record<SecretField, string> = {
  apiId: 'api_id',
  apiKey: 'api_key',
  routingKey: 'routing_key',
};

export const SECRET_LABEL: Record<SecretField, string> = {
  apiId: 'API ID',
  apiKey: 'API key',
  routingKey: 'Routing key',
};

export const DEFAULT_API_URL = 'https://api.victorops.com';
const MAX_SECRET_LENGTH = 512;
const MAX_FALLBACK_USERS = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FallbackOnDutyStrategy = 'next_fallback' | 'manager';
const STRATEGIES: FallbackOnDutyStrategy[] = ['next_fallback', 'manager'];

export interface ConfigInput extends SyncSchedule {
  enabled: boolean;
  /** Minutos entre o início do plantão e a troca da chamada: negativo = antes, positivo = depois. */
  handoffOffsetMinutes: number;
  /** Quantos dias à frente a escala publicada é acompanhada; só até 90 vão para o Splunk, o resto fica pendente. */
  horizonDays: number;
  /** Tamanho, em dias, dos lotes em que a janela do Splunk é agendada. */
  batchDays: number;
  apiUrl: string;
  escalationPolicy: string;
  /** Usuário "base" da policy dedicada: os overrides do plugin recaem sobre ele. */
  baseUsername: string;
  fallbackUserIds: string[];
  fallbackDelayMinutes: number;
  /** Quem recebe a 2ª chamada quando o fallback está de plantão no turno. */
  fallbackOnDutyStrategy: FallbackOnDutyStrategy;
  /** Gestor da equipe (membro) para a 2ª chamada; obrigatório na estratégia `manager`. */
  fallbackManagerId: string | null;
  /** Só os campos enviados; ausente = manter o valor guardado. */
  secrets: Partial<Record<SecretField, string>>;
}

export interface SecretState {
  set: boolean;
  /** Últimos 4 caracteres, para a pessoa reconhecer a credencial; nunca o valor. */
  hint: string | null;
}

export interface ConfigDto extends SyncSchedule {
  enabled: boolean;
  handoffOffsetMinutes: number;
  horizonDays: number;
  batchDays: number;
  /** Turnos além da antecedência aceita pelo Splunk, aguardando entrar na janela (da última sincronização). */
  pendingShifts: number;
  /** Quando o primeiro turno pendente passa a caber na janela; null = nada pendente. */
  nextWindowAt: string | null;
  apiUrl: string;
  escalationPolicy: string;
  baseUsername: string;
  fallbackUserIds: string[];
  fallbackDelayMinutes: number;
  fallbackOnDutyStrategy: FallbackOnDutyStrategy;
  fallbackManagerId: string | null;
  /** Time do Splunk onde moram a policy, a rotation e os membros. */
  splunkTeamSlug: string;
  /** Nome do time no Splunk; vazio até ser resolvido (a sincronização completa). */
  splunkTeamName: string;
  /** Rotation criada pelo plugin (slug `rtg-...`); vazia = ainda não criada. */
  rotationSlug: string;
  /** Horários ou usuário base mudaram depois de a rotation ser criada no Splunk. */
  rotationOutdated: boolean;
  /** Rotation com as pessoas reais do plantão (em vez de só o usuário base com overrides). */
  peopleRotation: boolean;
  /** Policy única: horário comercial na rotation e feriado, exceção e férias por override. */
  unifiedPolicy: boolean;
  /** Sem turnos publicados: rotation removida e passo 1 da policy só com o fallback. */
  coverageReleased: boolean;
  /** Horários da rotation, derivados do cadastro de escala (somente leitura). */
  rotation: CoverageGroup[];
  reminders: ReminderRule[];
  secrets: Record<SecretField, SecretState>;
  /** A routing key já foi confirmada apontando para a policy no Splunk (gravado na integração). */
  routingKeyLinked: boolean;
  businessHours: BusinessHoursDto;
  updatedAt: string | null;
}

/** Horário comercial: policy do time todo e virada da routing key conforme os cadastros do Plantão365. */
export interface BusinessHoursDto {
  enabled: boolean;
  /** Policy do horário comercial (slug `pol-...`); vazia = ainda não criada. */
  policySlug: string;
  /** Último modo aplicado à routing key; null = ainda não aplicado. */
  appliedMode: RoutingMode | null;
  /** Modo vigente agora, pelos horários e feriados do Plantão365; null sem integração. */
  currentMode: RoutingMode | null;
}

interface Row {
  team_id: string;
  enabled: boolean;
  handoff_offset_minutes: number;
  horizon_days?: number;
  batch_days?: number;
  pending_shifts?: number;
  next_window_at?: Date | null;
  refresh_enabled?: boolean;
  refresh_interval_minutes?: number;
  retry_enabled?: boolean;
  retry_interval_minutes?: number;
  skipped_retry_minutes?: number;
  api_url: string;
  api_id_enc: string | null;
  api_key_enc: string | null;
  routing_key_enc: string | null;
  api_id_hint: string | null;
  api_key_hint: string | null;
  routing_key_hint: string | null;
  routing_key_linked_at?: Date | null;
  escalation_policy: string;
  base_username: string;
  fallback_user_ids: string[];
  fallback_delay_minutes: number;
  fallback_on_duty_strategy?: FallbackOnDutyStrategy;
  fallback_manager_id?: string | null;
  splunk_team_slug?: string;
  splunk_team_name?: string;
  rotation_slug?: string;
  rotation_applied?: unknown;
  coverage_released?: boolean;
  people_rotation?: boolean;
  unified_policy?: boolean;
  reminders?: unknown;
  business_hours_enabled?: boolean;
  business_policy?: string;
  routing_mode?: RoutingMode | null;
  updated_at: Date;
}

export const DEFAULT_CONFIG: ConfigDto = {
  enabled: false,
  handoffOffsetMinutes: 0,
  horizonDays: DEFAULT_HORIZON_DAYS,
  batchDays: DEFAULT_BATCH_DAYS,
  pendingShifts: 0,
  nextWindowAt: null,
  ...DEFAULT_SYNC_SCHEDULE,
  apiUrl: DEFAULT_API_URL,
  escalationPolicy: '',
  baseUsername: '',
  fallbackUserIds: [],
  fallbackDelayMinutes: 5,
  fallbackOnDutyStrategy: 'next_fallback',
  fallbackManagerId: null,
  splunkTeamSlug: '',
  splunkTeamName: '',
  rotationSlug: '',
  rotationOutdated: false,
  peopleRotation: false,
  unifiedPolicy: false,
  coverageReleased: false,
  rotation: [],
  reminders: [],
  secrets: {
    apiId: { set: false, hint: null },
    apiKey: { set: false, hint: null },
    routingKey: { set: false, hint: null },
  },
  routingKeyLinked: false,
  businessHours: { enabled: false, policySlug: '', appliedMode: null, currentMode: null },
  updatedAt: null,
};

const isIp = (host: string) => /^[\d.]+$/.test(host) || host.includes(':');

/**
 * Valida o endereço do Splunk: só https, sem credenciais embutidas e sem destino interno
 * (localhost, IP literal, .local/.internal), para a tela não virar proxy para a rede do servidor.
 */
export function normalizeApiUrl(raw: string): { value?: string; error?: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { error: 'Endereço da API inválido.' };
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:') return { error: 'O endereço da API deve usar https.' };
  if (url.username || url.password) return { error: 'O endereço da API não pode ter usuário ou senha.' };
  if (url.pathname !== '/' || url.search || url.hash) {
    return { error: 'Informe só o endereço base da API, sem caminho.' };
  }
  if (
    host === 'localhost' ||
    isIp(host) ||
    !host.includes('.') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return { error: 'O endereço da API deve ser um domínio público.' };
  }
  return { value: url.origin };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Valida o corpo do PUT. Regras que dependem do estado guardado ficam em `saveConfig`. */
export function parseConfigInput(body: unknown): { value?: ConfigInput; errors: string[] } {
  const errors: string[] = [];
  if (!isObject(body)) return { errors: ['Corpo inválido.'] };

  const enabled = body.enabled === true;
  if (typeof body.enabled !== 'boolean') errors.push('Informe se a integração está ativa.');

  const offset = body.handoffOffsetMinutes;
  if (
    typeof offset !== 'number' ||
    !Number.isInteger(offset) ||
    Math.abs(offset) > MAX_OFFSET_MINUTES
  ) {
    errors.push(`A troca da chamada deve ficar entre ${MAX_OFFSET_MINUTES} minutos antes e ${MAX_OFFSET_MINUTES} depois do início do plantão.`);
  }

  const horizon = body.horizonDays;
  if (typeof horizon !== 'number' || !Number.isInteger(horizon) || horizon < 1 || horizon > MAX_HORIZON_DAYS) {
    errors.push(`O horizonte de sincronização deve ficar entre 1 e ${MAX_HORIZON_DAYS} dias.`);
  }

  const batch = body.batchDays;
  if (
    typeof batch !== 'number' ||
    !Number.isInteger(batch) ||
    batch < BATCH_DAYS_LIMITS.min ||
    batch > BATCH_DAYS_LIMITS.max
  ) {
    errors.push(`O lote de agendamento deve ficar entre ${BATCH_DAYS_LIMITS.min} e ${BATCH_DAYS_LIMITS.max} dias.`);
  }

  if (typeof body.refreshEnabled !== 'boolean') errors.push('Informe se a releitura periódica está ligada.');
  if (typeof body.retryEnabled !== 'boolean') errors.push('Informe se a nova tentativa após falha está ligada.');
  const intervalLabel = {
    refreshIntervalMinutes: 'O intervalo da releitura periódica',
    retryIntervalMinutes: 'O intervalo da nova tentativa após falha',
    skippedRetryMinutes: 'A espera de equipe sem turnos publicados',
  } as const;
  for (const key of Object.keys(intervalLabel) as (keyof typeof intervalLabel)[]) {
    const { min, max } = SYNC_SCHEDULE_LIMITS[key];
    const v = body[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      errors.push(`${intervalLabel[key]} deve ficar entre ${min} e ${max} minutos.`);
    }
  }

  let apiUrl = '';
  if (typeof body.apiUrl !== 'string') errors.push('Informe o endereço da API.');
  else if (body.apiUrl.trim()) {
    const parsed = normalizeApiUrl(body.apiUrl);
    if (parsed.error) errors.push(parsed.error);
    else apiUrl = parsed.value!;
  }

  const policy = typeof body.escalationPolicy === 'string' ? body.escalationPolicy.trim() : null;
  if (policy === null || policy.length > 100) errors.push('Política de escalonamento inválida (até 100 caracteres).');

  const base = typeof body.baseUsername === 'string' ? body.baseUsername.trim() : null;
  if (base === null || base.length > 100) errors.push('Usuário base inválido (até 100 caracteres).');

  const ids = body.fallbackUserIds;
  if (
    !Array.isArray(ids) ||
    ids.length > MAX_FALLBACK_USERS ||
    !ids.every((id) => typeof id === 'string' && UUID.test(id))
  ) {
    errors.push(`Fallback inválido: até ${MAX_FALLBACK_USERS} membros da equipe.`);
  }

  const delay = body.fallbackDelayMinutes;
  if (typeof delay !== 'number' || !Number.isInteger(delay) || delay < 0 || delay > 1440) {
    errors.push('O atraso do fallback deve ficar entre 0 e 1440 minutos.');
  }

  const strategy = body.fallbackOnDutyStrategy ?? 'next_fallback';
  if (typeof strategy !== 'string' || !STRATEGIES.includes(strategy as FallbackOnDutyStrategy)) {
    errors.push('Estratégia do fallback de plantão inválida.');
  }
  const managerRaw = body.fallbackManagerId ?? null;
  if (managerRaw !== null && (typeof managerRaw !== 'string' || !UUID.test(managerRaw))) {
    errors.push('Gestor inválido: escolha um membro da equipe.');
  } else if (strategy === 'manager' && managerRaw === null) {
    errors.push('Escolha o gestor que recebe a chamada quando o fallback está de plantão.');
  }

  const secrets: ConfigInput['secrets'] = {};
  for (const field of SECRET_FIELDS) {
    const raw = body[field];
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_SECRET_LENGTH) {
      errors.push(`${SECRET_LABEL[field]} inválida.`);
    } else secrets[field] = raw.trim();
  }

  if (errors.length > 0) return { errors };
  return {
    errors,
    value: {
      enabled,
      handoffOffsetMinutes: offset as number,
      horizonDays: horizon as number,
      batchDays: batch as number,
      refreshEnabled: body.refreshEnabled as boolean,
      refreshIntervalMinutes: body.refreshIntervalMinutes as number,
      retryEnabled: body.retryEnabled as boolean,
      retryIntervalMinutes: body.retryIntervalMinutes as number,
      skippedRetryMinutes: body.skippedRetryMinutes as number,
      apiUrl,
      escalationPolicy: policy!,
      baseUsername: base!,
      fallbackUserIds: [...new Set(ids as string[])],
      fallbackDelayMinutes: delay as number,
      fallbackOnDutyStrategy: strategy as FallbackOnDutyStrategy,
      fallbackManagerId: managerRaw as string | null,
      secrets,
    },
  };
}

const toDto = (r: Row, coverage: CoverageGroup[] = [], currentMode: RoutingMode | null = null): ConfigDto => ({
  enabled: r.enabled,
  handoffOffsetMinutes: r.handoff_offset_minutes,
  horizonDays: r.horizon_days ?? DEFAULT_HORIZON_DAYS,
  batchDays: r.batch_days ?? DEFAULT_BATCH_DAYS,
  pendingShifts: r.pending_shifts ?? 0,
  nextWindowAt: r.next_window_at ? r.next_window_at.toISOString() : null,
  refreshEnabled: r.refresh_enabled ?? DEFAULT_SYNC_SCHEDULE.refreshEnabled,
  refreshIntervalMinutes: r.refresh_interval_minutes ?? DEFAULT_SYNC_SCHEDULE.refreshIntervalMinutes,
  retryEnabled: r.retry_enabled ?? DEFAULT_SYNC_SCHEDULE.retryEnabled,
  retryIntervalMinutes: r.retry_interval_minutes ?? DEFAULT_SYNC_SCHEDULE.retryIntervalMinutes,
  skippedRetryMinutes: r.skipped_retry_minutes ?? DEFAULT_SYNC_SCHEDULE.skippedRetryMinutes,
  apiUrl: r.api_url,
  escalationPolicy: r.escalation_policy,
  baseUsername: r.base_username,
  fallbackUserIds: r.fallback_user_ids,
  fallbackDelayMinutes: r.fallback_delay_minutes,
  fallbackOnDutyStrategy: r.fallback_on_duty_strategy ?? 'next_fallback',
  fallbackManagerId: r.fallback_manager_id ?? null,
  splunkTeamSlug: r.splunk_team_slug ?? '',
  splunkTeamName: r.splunk_team_name ?? '',
  rotationSlug: r.rotation_slug ?? '',
  rotationOutdated:
    (r.rotation_slug ?? '') !== '' &&
    isRotationOutdated(r.rotation_applied, coverage, r.base_username),
  peopleRotation: r.people_rotation === true,
  unifiedPolicy: r.unified_policy === true,
  coverageReleased: r.coverage_released === true,
  rotation: coverage,
  reminders: readReminders(r.reminders),
  secrets: {
    apiId: { set: r.api_id_enc !== null, hint: r.api_id_hint },
    apiKey: { set: r.api_key_enc !== null, hint: r.api_key_hint },
    routingKey: { set: r.routing_key_enc !== null, hint: r.routing_key_hint },
  },
  routingKeyLinked: r.routing_key_linked_at != null && r.routing_key_enc !== null,
  businessHours: {
    enabled: r.business_hours_enabled === true,
    policySlug: r.business_policy ?? '',
    appliedMode: r.routing_mode ?? null,
    currentMode,
  },
  updatedAt: r.updated_at.toISOString(),
});

export async function getConfig(tx: PluginTx, teamId: string): Promise<ConfigDto> {
  const [row] = await tx<Row[]>`select * from team_config where team_id = ${teamId}`;
  if (!row) return DEFAULT_CONFIG;
  const currentMode = await currentRoutingMode(tx, teamId, new Date());
  return toDto(row, await loadCoverage(tx, teamId), currentMode);
}

export type SaveResult =
  | { ok: true; config: ConfigDto; secretsChanged: SecretField[] }
  | { ok: false; errors: string[] };

/**
 * Grava a configuração da equipe. Credenciais enviadas são cifradas; as ausentes mantêm o valor
 * guardado. Ativar exige endereço, API ID e API key. O fallback só aceita membros da equipe que participam do rodízio.
 */
export async function saveConfig(
  tx: PluginTx,
  cipher: SecretCipher,
  teamId: string,
  input: ConfigInput,
  actorId: string,
): Promise<SaveResult> {
  const [existing] = await tx<Row[]>`select * from team_config where team_id = ${teamId} for update`;

  const finalSet = (field: SecretField) =>
    input.secrets[field] !== undefined || (existing ? toDto(existing).secrets[field].set : false);
  const errors: string[] = [];
  if (input.enabled) {
    if (!input.apiUrl) errors.push('Informe o endereço da API para ativar.');
    // Política e usuário base só existem depois de salvar a conexão: não bloqueiam o primeiro
    // salvamento (a sincronização ignora equipe incompleta). Já definidos, não podem ser apagados.
    if (existing?.escalation_policy && !input.escalationPolicy) errors.push('Informe a política de escalonamento para ativar.');
    if (existing?.base_username && !input.baseUsername) errors.push('Informe o usuário base para ativar.');
    for (const field of REQUIRED_SECRET_FIELDS) {
      if (!finalSet(field)) errors.push(`Informe a ${SECRET_LABEL[field]} para ativar.`);
    }
  }

  if (input.fallbackUserIds.length > 0) {
    const rotationIds = new Set(await core().rotationMemberIds(teamId));
    if (!input.fallbackUserIds.every((id) => rotationIds.has(id))) {
      errors.push('O fallback só aceita membros da equipe que participam do rodízio.');
    }
  }
  if (input.fallbackManagerId && !(await core().teamMembers(teamId)).some((m) => m.id === input.fallbackManagerId)) {
    errors.push('O gestor só pode ser membro da equipe.');
  }
  if (errors.length > 0) return { ok: false, errors };

  const enc: Record<SecretField, string | null> = {
    apiId: existing?.api_id_enc ?? null,
    apiKey: existing?.api_key_enc ?? null,
    routingKey: existing?.routing_key_enc ?? null,
  };
  const hint: Record<SecretField, string | null> = {
    apiId: existing?.api_id_hint ?? null,
    apiKey: existing?.api_key_hint ?? null,
    routingKey: existing?.routing_key_hint ?? null,
  };
  const secretsChanged: SecretField[] = [];
  for (const field of SECRET_FIELDS) {
    const plain = input.secrets[field];
    if (plain === undefined) continue;
    enc[field] = cipher.encrypt(plain, { teamId, field: AAD_FIELD[field] });
    hint[field] = cipher.mask(plain);
    secretsChanged.push(field);
  }

  const [row] = await tx<Row[]>`
    insert into team_config (
      team_id, enabled, handoff_offset_minutes, horizon_days, batch_days, api_url,
      refresh_enabled, refresh_interval_minutes, retry_enabled, retry_interval_minutes, skipped_retry_minutes,
      api_id_enc, api_key_enc, routing_key_enc, api_id_hint, api_key_hint, routing_key_hint,
      escalation_policy, base_username, fallback_user_ids, fallback_delay_minutes,
      fallback_on_duty_strategy, fallback_manager_id, updated_by, updated_at
    ) values (
      ${teamId}, ${input.enabled}, ${input.handoffOffsetMinutes}, ${input.horizonDays}, ${input.batchDays}, ${input.apiUrl},
      ${input.refreshEnabled}, ${input.refreshIntervalMinutes}, ${input.retryEnabled}, ${input.retryIntervalMinutes}, ${input.skippedRetryMinutes},
      ${enc.apiId}, ${enc.apiKey}, ${enc.routingKey}, ${hint.apiId}, ${hint.apiKey}, ${hint.routingKey},
      ${input.escalationPolicy}, ${input.baseUsername}, ${input.fallbackUserIds}::uuid[], ${input.fallbackDelayMinutes},
      ${input.fallbackOnDutyStrategy}, ${input.fallbackManagerId}::uuid, ${actorId}, now()
    )
    on conflict (team_id) do update set
      enabled = excluded.enabled, handoff_offset_minutes = excluded.handoff_offset_minutes,
      horizon_days = excluded.horizon_days,
      batch_days = excluded.batch_days,
      refresh_enabled = excluded.refresh_enabled,
      refresh_interval_minutes = excluded.refresh_interval_minutes,
      retry_enabled = excluded.retry_enabled,
      retry_interval_minutes = excluded.retry_interval_minutes,
      skipped_retry_minutes = excluded.skipped_retry_minutes,
      api_url = excluded.api_url,
      api_id_enc = excluded.api_id_enc, api_key_enc = excluded.api_key_enc,
      routing_key_enc = excluded.routing_key_enc,
      api_id_hint = excluded.api_id_hint, api_key_hint = excluded.api_key_hint,
      routing_key_hint = excluded.routing_key_hint,
      escalation_policy = excluded.escalation_policy,
      base_username = excluded.base_username,
      fallback_user_ids = excluded.fallback_user_ids,
      fallback_delay_minutes = excluded.fallback_delay_minutes,
      fallback_on_duty_strategy = excluded.fallback_on_duty_strategy,
      fallback_manager_id = excluded.fallback_manager_id,
      updated_by = excluded.updated_by, updated_at = now()
    returning *`;
  if (secretsChanged.includes('routingKey')) {
    await tx`update team_config set routing_key_linked_at = null where team_id = ${teamId}`;
    row!.routing_key_linked_at = null;
  }
  return { ok: true, config: toDto(row!), secretsChanged };
}

/** Troca só a routing key (cifrada), sem mexer no resto da configuração. */
export async function saveRoutingKey(
  tx: PluginTx,
  cipher: SecretCipher,
  teamId: string,
  plain: string,
  actorId: string | null,
): Promise<void> {
  const enc = cipher.encrypt(plain, { teamId, field: AAD_FIELD.routingKey });
  // Chave nova ainda não foi ligada à policy: zera a marca até a integração confirmar.
  await tx`
    insert into team_config (team_id, routing_key_enc, routing_key_hint, updated_by, updated_at)
    values (${teamId}, ${enc}, ${cipher.mask(plain)}, ${actorId}, now())
    on conflict (team_id) do update set
      routing_key_enc = excluded.routing_key_enc, routing_key_hint = excluded.routing_key_hint,
      routing_key_linked_at = null,
      updated_by = coalesce(excluded.updated_by, team_config.updated_by), updated_at = now()`;
}

/** Registra que a routing key está ligada à policy no Splunk (some o alerta da Visão geral). */
export async function markRoutingKeyLinked(tx: PluginTx, teamId: string): Promise<void> {
  await tx`update team_config set routing_key_linked_at = now() where team_id = ${teamId}`;
}

/** Membros da equipe que participam do rodízio, para o seletor de fallback. */
export function listTeamMembers(teamId: string) {
  return core().teamMembers(teamId);
}

export interface Secrets {
  apiId: string;
  apiKey: string;
  /** Opcional: null quando não foi salva. */
  routingKey: string | null;
}

/** Decifra as credenciais da equipe para uso interno (provider); nunca sai por rota. */
export async function readSecrets(
  tx: PluginTx,
  cipher: SecretCipher,
  teamId: string,
): Promise<Secrets | null> {
  const [row] = await tx<Row[]>`select * from team_config where team_id = ${teamId}`;
  if (!row?.api_id_enc || !row.api_key_enc) return null;
  const open = (blob: string, field: SecretField) =>
    cipher.decrypt(blob, { teamId, field: AAD_FIELD[field] });
  return {
    apiId: open(row.api_id_enc, 'apiId'),
    apiKey: open(row.api_key_enc, 'apiKey'),
    routingKey: row.routing_key_enc ? open(row.routing_key_enc, 'routingKey') : null,
  };
}
