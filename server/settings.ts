import type { PluginTx } from '@plantao365/plugin-sdk';
import type { CoverageGroup } from './coverage.js';

/*
 * Ajustes por equipe que não são credenciais: time do Splunk, rotation criada e regras de aviso
 * por e-mail. Ficam em `team_config` (jsonb) e têm rota própria de gravação, para não misturar com
 * o formulário de conexão.
 */

const SLUG = /^[A-Za-z0-9_-]{1,100}$/;
const USERNAME = /^[A-Za-z0-9._@+-]{1,100}$/;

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

export async function saveSplunkTeam(tx: PluginTx, teamId: string, slug: string, actorId: string, name = '') {
  await tx`
    insert into team_config (team_id, splunk_team_slug, splunk_team_name, updated_by, updated_at)
    values (${teamId}, ${slug}, ${name}, ${actorId}, now())
    on conflict (team_id) do update set
      splunk_team_slug = excluded.splunk_team_slug,
      splunk_team_name = excluded.splunk_team_name,
      -- Outro time no Splunk: a rotation guardada deixa de valer.
      rotation_slug = case when team_config.splunk_team_slug = excluded.splunk_team_slug
        then team_config.rotation_slug else '' end,
      rotation_applied = case when team_config.splunk_team_slug = excluded.splunk_team_slug
        then team_config.rotation_applied else '{}'::jsonb end,
      updated_by = excluded.updated_by, updated_at = now()`;
}

/** Retrato do que foi criado no Splunk: serve para detectar mudança de horário depois. */
export interface RotationSnapshot {
  windows: { days: string[]; start: string; end: string }[];
  baseUsername: string;
}

export const rotationSnapshot = (coverage: CoverageGroup[], baseUsername: string): RotationSnapshot => ({
  windows: coverage.map(({ days, start, end }) => ({ days, start, end })),
  baseUsername,
});

/** Ordena as chaves dos objetos (recursivo); arrays mantêm a ordem. O jsonb do Postgres reordena chaves ao gravar. */
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : isObject(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical(v[k])]),
        )
      : v;

/** True quando a rotation foi criada com horários ou usuário base diferentes dos atuais. */
export function isRotationOutdated(applied: unknown, coverage: CoverageGroup[], baseUsername: string): boolean {
  // Vazio ou no formato antigo (janelas própria do plugin): sem como comparar.
  if (!isObject(applied) || !Array.isArray(applied.windows)) return false;
  const now = rotationSnapshot(coverage, baseUsername);
  return JSON.stringify(canonical(applied.windows)) !== JSON.stringify(canonical(now.windows)) || applied.baseUsername !== baseUsername;
}

export async function saveRotationSlug(tx: PluginTx, teamId: string, slug: string, snapshot?: object) {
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
