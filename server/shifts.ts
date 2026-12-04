import type { PluginTx } from '@plantao365/plugin-sdk';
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
  tx: PluginTx,
  teamId: string,
  now: Date,
  to: Date,
  offsetMinutes: number,
): Promise<Shift[]> {
  const margin = MAX_OFFSET_MINUTES * 60_000;
  const from = new Date(now.getTime() - margin);
  const until = new Date(to.getTime() + margin);
  const rows = await tx<
    { starts_at: Date; ends_at: Date; user_id: string; name: string; email: string }[]
  >`
    select s.starts_at, s.ends_at, s.user_id::text as user_id, u.name, u.email
    from shifts s
    join schedules sc on sc.id = s.schedule_id
    join users u on u.id = s.user_id
    where sc.team_id = ${teamId} and sc.status = 'published'
      and s.ends_at > s.starts_at and s.ends_at > ${from} and s.starts_at < ${until}
    order by s.starts_at`;
  const shift = offsetMinutes * 60_000;
  return rows
    .map((r) => ({
      startsAt: new Date(r.starts_at.getTime() + shift),
      endsAt: new Date(r.ends_at.getTime() + shift),
      userId: r.user_id,
      userName: r.name,
      email: r.email,
    }))
    .filter((s) => s.endsAt > now && s.startsAt < to);
}

