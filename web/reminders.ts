import {
  humanMinutes,
  MAX_BEFORE_MINUTES,
  type ReminderKind,
  type ReminderLogEntry,
  type ReminderRule,
} from './types';

export type Unit = 'min' | 'h' | 'd';
export const UNIT_MINUTES: Record<Unit, number> = { min: 1, h: 60, d: 1440 };
export const UNIT_LABEL: Record<Unit, string> = { min: 'minutos', h: 'horas', d: 'dias' };

/** Rascunho do formulário: tempo em quantidade + unidade. */
export interface RuleDraft {
  kind: ReminderKind;
  amount: string;
  unit: Unit;
  assignee: boolean;
  fallback: boolean;
}

export const NEW_DRAFT: RuleDraft = { kind: 'before', amount: '1', unit: 'h', assignee: true, fallback: true };

/** Chave estável na rota: o par tipo/minutos é único por equipe. */
export const ruleKey = (r: Pick<ReminderRule, 'kind' | 'minutes'>) => `${r.kind}-${r.minutes}`;

export const hasMinutes = (kind: ReminderKind) => kind === 'before' || kind === 'end';

export const draftOf = (r: ReminderRule): RuleDraft => {
  const unit: Unit = r.minutes % 1440 === 0 && r.minutes > 0 ? 'd' : r.minutes % 60 === 0 && r.minutes > 0 ? 'h' : 'min';
  return {
    kind: r.kind,
    amount: hasMinutes(r.kind) ? String(r.minutes / UNIT_MINUTES[unit]) : '',
    unit,
    assignee: r.assignee,
    fallback: r.fallback,
  };
};

export const minutesOf = (d: RuleDraft) => (hasMinutes(d.kind) ? Number(d.amount) * UNIT_MINUTES[d.unit] : 0);

export const ruleOf = (d: RuleDraft): ReminderRule => ({
  kind: d.kind,
  minutes: minutesOf(d),
  assignee: d.assignee,
  fallback: d.fallback,
});

/** Quando o aviso sai, em linguagem corrente. */
export const whenText = (kind: ReminderKind, minutes: number): string =>
  kind === 'before'
    ? `${humanMinutes(minutes)} antes do início`
    : kind === 'start'
      ? 'No início do plantão'
      : minutes > 0
        ? `${humanMinutes(minutes)} depois do fim`
        : 'No fim do plantão';

export const recipientsText = (r: Pick<ReminderRule, 'assignee' | 'fallback'>): string =>
  r.assignee && r.fallback ? 'Plantonista e fallback' : r.assignee ? 'Plantonista' : 'Fallback';

/** Problema bloqueante do rascunho, ou null. `others` são os demais avisos já cadastrados. */
export function draftProblem(d: RuleDraft, others: ReminderRule[]): string | null {
  const minutes = minutesOf(d);
  if (d.kind === 'before' && (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_BEFORE_MINUTES)) {
    return 'A antecedência deve ficar entre 1 minuto e 7 dias.';
  }
  if (d.kind === 'end' && (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_BEFORE_MINUTES)) {
    return 'O tempo depois do fim deve ficar entre 0 e 7 dias.';
  }
  if (!d.assignee && !d.fallback) return 'Escolha ao menos um destinatário.';
  if (others.some((o) => o.kind === d.kind && o.minutes === minutes)) return 'Já existe um aviso igual.';
  return null;
}

export const logLabel = (e: ReminderLogEntry) => whenText(e.kind, e.minutes);
