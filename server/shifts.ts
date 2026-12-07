import { core } from './core.js';
import { MAX_OFFSET_MINUTES } from './refresh.js';

export interface Shift {
  startsAt: Date;
  endsAt: Date;
  userId: string;
  userName: string;
  email: string;
}

/** Turnos publicados que podem cair na janela [now, to) depois de deslocados por `offsetMinutes`. */
export async function loadShifts(
  teamId: string,
  now: Date,
  to: Date,
  offsetMinutes: number,
): Promise<Shift[]> {
  const margin = MAX_OFFSET_MINUTES * 60_000;
  const rows = await core().shifts(
    teamId,
    new Date(now.getTime() - margin),
    new Date(to.getTime() + margin),
  );
  const shift = offsetMinutes * 60_000;
  return rows
    .map((r) => ({
      startsAt: new Date(r.startsAt.getTime() + shift),
      endsAt: new Date(r.endsAt.getTime() + shift),
      userId: r.userId,
      userName: r.userName,
      email: r.email,
    }))
    .filter((s) => s.endsAt > now && s.startsAt < to);
}
