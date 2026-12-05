import type { CallMode, CoverageGroup } from './types';

const DAY = 1440;
const WEEKEND = new Set(['sa', 'su']);

type Who = 'oncall' | 'all' | 'base';
interface Segment {
  from: number;
  to: number;
  who: Who;
}

const WHO_LABEL: Record<Who, string> = { oncall: 'Plantonista', all: 'Time todo', base: 'Usuário base' };

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Janelas do plantão no dia (fim menor que o início atravessa a meia-noite; 24 h termina um minuto antes do início). */
function onCallWindows(start: string, end: string): [number, number][] {
  const s = minutes(start);
  let e = minutes(end);
  if (e === (s - 1 + DAY) % DAY) e = s;
  if (e === s) return [[0, DAY]];
  return e > s
    ? [[s, e]]
    : [
        [0, e],
        [s, DAY],
      ];
}

/** Segmentos de 24 h de um grupo: plantão onde a escala cobre; no resto, time todo (dia útil com horário comercial) ou usuário base. */
export function segmentsOf(group: CoverageGroup, mode: CallMode): Segment[] {
  const weekend = group.days.length > 0 && group.days.every((d) => WEEKEND.has(d));
  const rest: Who = mode !== 'oncall' && !weekend ? 'all' : 'base';
  const windows = onCallWindows(group.start, group.end).sort((a, b) => a[0] - b[0]);
  const out: Segment[] = [];
  let cursor = 0;
  for (const [from, to] of windows) {
    if (from > cursor) out.push({ from: cursor, to: from, who: rest });
    out.push({ from, to, who: 'oncall' });
    cursor = to;
  }
  if (cursor < DAY) out.push({ from: cursor, to: DAY, who: rest });
  return out;
}

function hhmm(m: number): string {
  if (m === DAY) return '24:00';
  const v = m % DAY;
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
}

function describe(segments: Segment[]): string {
  return segments.map((s) => `${WHO_LABEL[s.who]} ${hhmm(s.from)} a ${hhmm(s.to)}`).join(', ');
}

/** Barras de 24 h por grupo de dias, coloridas por quem recebe a chamada. */
export function RotationPreview({ groups, mode }: { groups: CoverageGroup[]; mode: CallMode }) {
  return (
    <div className="splunk-preview">
      {groups.map((g) => {
        const segments = segmentsOf(g, mode);
        return (
          <div key={g.label}>
            <div className="splunk-preview-label">{g.label}</div>
            <div className="splunk-bar" role="img" aria-label={`${g.label}: ${describe(segments)}`}>
              {segments.map((s) => (
                <span
                  key={s.from}
                  className={`splunk-bar-seg splunk-bar-seg--${s.who}`}
                  style={{ width: `${((s.to - s.from) / DAY) * 100}%` }}
                  aria-hidden="true"
                >
                  {(s.to - s.from) / DAY >= 0.14 && WHO_LABEL[s.who]}
                </span>
              ))}
            </div>
          </div>
        );
      })}
      <ul className="splunk-legend">
        {(Object.keys(WHO_LABEL) as Who[]).map((w) => (
          <li key={w}>
            <span className={`splunk-bar-seg--${w} splunk-legend-dot`} />
            {WHO_LABEL[w]}
          </li>
        ))}
      </ul>
    </div>
  );
}
