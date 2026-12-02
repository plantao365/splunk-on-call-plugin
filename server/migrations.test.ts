import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(import.meta.dirname, '..', 'migrations');
/** 0001 a 0005 já foram publicadas e não são editadas; da 0006 em diante o SQL precisa ser idempotente. */
const FIRST_IDEMPOTENT = 6;

const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && Number(f.slice(0, 4)) >= FIRST_IDEMPOTENT)
  .sort();

/** Remove comentários `--` para não confundir o teste. */
const code = (file: string) =>
  readFileSync(join(DIR, file), 'utf8')
    .split('\n')
    .map((l) => l.replace(/--.*$/, ''))
    .join('\n')
    .toLowerCase();

describe('migrações idempotentes (0006 em diante)', () => {
  it('há migrações para checar', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)('%s: create/add/drop com if [not] exists', (file) => {
    const sql = code(file);
    expect(sql).not.toMatch(/create\s+(unique\s+)?(table|index)\s+(?!if not exists)/);
    expect(sql).not.toMatch(/drop\s+(table|index)\s+(?!if exists)/);
    expect(sql).not.toMatch(/add\s+column\s+(?!if not exists)/);
    expect(sql).not.toMatch(/drop\s+column\s+(?!if exists)/);
  });
});
