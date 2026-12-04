import type { PluginTx } from '@plantao365/plugin-sdk';
import { horizonEnd } from './refresh.js';
import { loadShifts } from './sync.js';

/** Quem está (ou não) de plantão hoje, para o alerta da Visão geral. Só lê a escala publicada. */
export interface OnCallToday {
  /** Algum plantão publicado toca o dia de hoje (São Paulo). */
  hasShiftToday: boolean;
  /** Há plantão em andamento neste instante. */
  activeNow: boolean;
  /** Início do próximo plantão dentro da janela de leitura; null = nenhum. */
  nextShiftAt: string | null;
}

/** Meia-noite de hoje em São Paulo (UTC-3, sem horário de verão). */
const startOfToday = (now: Date): Date => {
  const local = new Date(now.getTime() - 3 * 3600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + 3 * 3600_000);
};

export async function onCallToday(
  tx: PluginTx,
  teamId: string,
  now: Date,
  horizonDays: number,
  offsetMinutes: number,
): Promise<OnCallToday> {
  const dayStart = startOfToday(now);
  const dayEnd = new Date(dayStart.getTime() + 24 * 3600_000);
  const shifts = await loadShifts(tx, teamId, dayStart, new Date(Math.max(dayEnd.getTime(), horizonEnd(now, horizonDays).getTime())), offsetMinutes);
  const today = shifts.filter((s) => s.endsAt > dayStart && s.startsAt < dayEnd);
  const next = shifts.find((s) => s.startsAt > now);
  return {
    hasShiftToday: today.length > 0,
    activeNow: shifts.some((s) => s.startsAt <= now && s.endsAt > now),
    nextShiftAt: next ? next.startsAt.toISOString() : null,
  };
}
