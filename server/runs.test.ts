import { describe, expect, it } from 'vitest';
import { purgeOldRuns, RUNS_RETENTION_DAYS } from './runs.js';

/** tx falso (tagged template): guarda os fragmentos e valores, devolve as linhas configuradas. */
function fakeTx(rows: { id: string }[]) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const tx = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ sql: strings.join('?'), values });
    return Promise.resolve(rows);
  }) as never;
  return { tx, calls };
}

describe('purgeOldRuns', () => {
  it('apaga por finished_at e devolve a contagem', async () => {
    const { tx, calls } = fakeTx([{ id: 'a' }, { id: 'b' }]);
    expect(await purgeOldRuns(tx)).toBe(2);
    expect(calls[0]!.sql).toMatch(/delete from sync_runs/);
    expect(calls[0]!.sql).toMatch(/finished_at is not null/);
    expect(calls[0]!.values).toContain(`${RUNS_RETENTION_DAYS} days`);
  });

  it('aceita retenção customizada', async () => {
    const { tx, calls } = fakeTx([]);
    expect(await purgeOldRuns(tx, 30)).toBe(0);
    expect(calls[0]!.values).toContain('30 days');
  });
});
