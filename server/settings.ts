import type { PluginTx } from '@plantao365/plugin-sdk';

/*
 * Ajustes por equipe que não são credenciais: time do Splunk, janelas da rotation e regras de aviso
 * por e-mail. Ficam em `team_config` (jsonb) e têm rota própria de gravação, para não misturar com
 * o formulário de conexão.
 */

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const SLUG = /^[A-Za-z0-9_-]{1,100}$/;
const USERNAME = /^[A-Za-z0-9._@+-]{1,100}$/;

export interface CoverageWindow {
  enabled: boolean;
  /** Hora local de São Paulo, HH:MM. Fim menor que o início atravessa a meia-noite. */
  start: string;
  end: string;
}

export interface RotationSettings {
  weekday: CoverageWindow;
  weekend: CoverageWindow;
}

export const DEFAULT_ROTATION: RotationSettings = {
  weekday: { enabled: true, start: '18:00', end: '08:00' },
  weekend: { enabled: true, start: '00:00', end: '23:59' },
};

export type ReminderKind = 'before' | 'start' | 'end';

export interface ReminderRule {
  kind: ReminderKind;
  /** Só `before`: minutos de antecedência. Nos outros é 0. */
  minutes: number;
  /** Avisa quem assume (before/start) ou quem está de plantão (end). */
  assignee: boolean;
  fallback: boolean;
}

export const MAX_REMINDERS = 10;
export const MAX_BEFORE_MINUTES = 7 * 24 * 60;

/** Sugestão da tela: 24 h e 1 h antes e no início, para plantonista e fallback. */
export const SUGGESTED_REMINDERS: ReminderRule[] = [
  { kind: 'before', minutes: 1440, assignee: true, fallback: true },
  { kind: 'before', minutes: 60, assignee: true, fallback: true },
  { kind: 'start', minutes: 0, assignee: true, fallback: true },
];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const readWindow = (raw: unknown, fallback: CoverageWindow): CoverageWindow => {
  if (!isObject(raw)) return fallback;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : fallback.enabled,
    start: typeof raw.start === 'string' && TIME.test(raw.start) ? raw.start : fallback.start,
    end: typeof raw.end === 'string' && TIME.test(raw.end) ? raw.end : fallback.end,
  };
};

/** Lê o jsonb guardado, completando o que faltar com o padrão. */
export function readRotationSettings(raw: unknown): RotationSettings {
  const o = isObject(raw) ? raw : {};
  return {
    weekday: readWindow(o.weekday, DEFAULT_ROTATION.weekday),
    weekend: readWindow(o.weekend, DEFAULT_ROTATION.weekend),
  };
}

export function readReminders(raw: unknown): ReminderRule[] {
  if (!Array.isArray(raw)) return [];
  const rules: ReminderRule[] = [];
  for (const r of raw) {
    if (!isObject(r)) continue;
    if (r.kind !== 'before' && r.kind !== 'start' && r.kind !== 'end') continue;
    rules.push({
      kind: r.kind,
      minutes: (r.kind === 'before' || r.kind === 'end') && typeof r.minutes === 'number' ? r.minutes : 0,
      assignee: r.assignee === true,
      fallback: r.fallback === true,
    });
  }
  return rules;
}

export function parseRotationInput(body: unknown): { value?: RotationSettings; errors: string[] } {
  const errors: string[] = [];
  if (!isObject(body)) return { errors: ['Corpo inválido.'] };
  const read = (key: 'weekday' | 'weekend', label: string): CoverageWindow => {
    const w = body[key];
    if (
      !isObject(w) ||
      typeof w.enabled !== 'boolean' ||
      typeof w.start !== 'string' ||
      typeof w.end !== 'string' ||
      !TIME.test(w.start) ||
      !TIME.test(w.end)
    ) {
      errors.push(`${label}: informe o horário no formato HH:MM.`);
      return DEFAULT_ROTATION[key];
    }
    if (w.start === w.end) errors.push(`${label}: início e fim não podem ser iguais.`);
    return { enabled: w.enabled, start: w.start, end: w.end };
  };
  const value = { weekday: read('weekday', 'Dias de semana'), weekend: read('weekend', 'Fins de semana') };
  if (errors.length === 0 && !value.weekday.enabled && !value.weekend.enabled) {
    errors.push('Ative ao menos um período de cobertura.');
  }
  return errors.length > 0 ? { errors } : { value, errors };
}

export function parseRemindersInput(body: unknown): { value?: ReminderRule[]; errors: string[] } {
  const errors: string[] = [];
  const list = isObject(body) ? body.rules : null;
  if (!Array.isArray(list) || list.length > MAX_REMINDERS) {
    return { errors: [`Informe até ${MAX_REMINDERS} avisos.`] };
  }
  const rules: ReminderRule[] = [];
  const seen = new Set<string>();
  for (const [i, r] of list.entries()) {
    const n = i + 1;
    if (!isObject(r) || (r.kind !== 'before' && r.kind !== 'start' && r.kind !== 'end')) {
      errors.push(`Aviso ${n}: tipo inválido.`);
      continue;
    }
    const minutes = r.kind === 'before' || r.kind === 'end' ? r.minutes : 0;
    if (
      typeof minutes !== 'number' ||
      !Number.isInteger(minutes) ||
      (r.kind === 'before' && (minutes < 1 || minutes > MAX_BEFORE_MINUTES)) ||
      (r.kind === 'end' && (minutes < 0 || minutes > MAX_BEFORE_MINUTES))
    ) {
      errors.push(
        r.kind === 'end'
          ? `Aviso ${n}: o tempo depois do fim deve ficar entre 0 e 7 dias.`
          : `Aviso ${n}: a antecedência deve ficar entre 1 minuto e 7 dias.`,
      );
      continue;
    }
    if (typeof r.assignee !== 'boolean' || typeof r.fallback !== 'boolean') {
      errors.push(`Aviso ${n}: informe os destinatários.`);
      continue;
    }
    if (!r.assignee && !r.fallback) {
      errors.push(`Aviso ${n}: escolha ao menos um destinatário.`);
      continue;
    }
    const key = `${r.kind}:${minutes}`;
    if (seen.has(key)) {
      errors.push(`Aviso ${n}: já existe um aviso igual.`);
      continue;
    }
    seen.add(key);
    rules.push({ kind: r.kind, minutes, assignee: r.assignee, fallback: r.fallback });
  }
  return errors.length > 0 ? { errors } : { value: rules, errors };
}

export const isUsername = (v: unknown): v is string => typeof v === 'string' && USERNAME.test(v);
export const isSlug = (v: unknown): v is string => typeof v === 'string' && SLUG.test(v);

export async function saveSplunkTeam(tx: PluginTx, teamId: string, slug: string, actorId: string) {
  await tx`
    insert into team_config (team_id, splunk_team_slug, updated_by, updated_at)
    values (${teamId}, ${slug}, ${actorId}, now())
    on conflict (team_id) do update set
      splunk_team_slug = excluded.splunk_team_slug,
      -- Outro time no Splunk: a rotation guardada deixa de valer.
      rotation_slug = case when team_config.splunk_team_slug = excluded.splunk_team_slug
        then team_config.rotation_slug else '' end,
      rotation_applied = case when team_config.splunk_team_slug = excluded.splunk_team_slug
        then team_config.rotation_applied else '{}'::jsonb end,
      updated_by = excluded.updated_by, updated_at = now()`;
}

export async function saveRotationSettings(
  tx: PluginTx,
  teamId: string,
  settings: RotationSettings,
  actorId: string,
) {
  await tx`
    insert into team_config (team_id, rotation_settings, updated_by, updated_at)
    values (${teamId}, ${JSON.stringify(settings)}::text::jsonb, ${actorId}, now())
    on conflict (team_id) do update set
      rotation_settings = excluded.rotation_settings, updated_by = excluded.updated_by, updated_at = now()`;
}

/** Retrato do que foi criado no Splunk: serve para detectar mudança de horário depois. */
export interface RotationSnapshot {
  weekday: CoverageWindow;
  weekend: CoverageWindow;
  baseUsername: string;
}

export const rotationSnapshot = (rotation: RotationSettings, baseUsername: string): RotationSnapshot => ({
  weekday: rotation.weekday,
  weekend: rotation.weekend,
  baseUsername,
});

const sameWindow = (a: CoverageWindow, b: CoverageWindow) =>
  a.enabled === b.enabled && a.start === b.start && a.end === b.end;

/** True quando a rotation foi criada com horários ou usuário base diferentes dos atuais. */
export function isRotationOutdated(applied: unknown, rotation: RotationSettings, baseUsername: string): boolean {
  if (!isObject(applied) || Object.keys(applied).length === 0) return false; // criada antes do registro
  const old = readRotationSettings(applied);
  return (
    !sameWindow(old.weekday, rotation.weekday) ||
    !sameWindow(old.weekend, rotation.weekend) ||
    applied.baseUsername !== baseUsername
  );
}

export async function saveRotationSlug(tx: PluginTx, teamId: string, slug: string, snapshot?: RotationSnapshot) {
  await tx`
    update team_config set rotation_slug = ${slug},
      rotation_applied = coalesce(${snapshot ? JSON.stringify(snapshot) : null}::text::jsonb, rotation_applied),
      updated_at = now()
    where team_id = ${teamId}`;
}

export async function saveReminders(tx: PluginTx, teamId: string, rules: ReminderRule[], actorId: string) {
  await tx`
    insert into team_config (team_id, reminders, updated_by, updated_at)
    values (${teamId}, ${JSON.stringify(rules)}::text::jsonb, ${actorId}, now())
    on conflict (team_id) do update set
      reminders = excluded.reminders, updated_by = excluded.updated_by, updated_at = now()`;
}

/** Usuário base da policy (o que recebe a chamada quando nenhum override cobre). */
export async function saveBaseUsername(tx: PluginTx, teamId: string, username: string, actorId: string) {
  await tx`
    insert into team_config (team_id, base_username, updated_by, updated_at)
    values (${teamId}, ${username}, ${actorId}, now())
    on conflict (team_id) do update set
      base_username = excluded.base_username, updated_by = excluded.updated_by, updated_at = now()`;
}
