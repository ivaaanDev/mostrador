import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const folder = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'drizzle');
const journal = JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as {
  entries: { idx: number; when: number; tag: string }[];
};

// drizzle compara `when` con la última migración aplicada: si una fecha no crece, esa migración se salta sin aviso.
describe('journal de migraciones', () => {
  it('los idx son consecutivos desde 0', () => {
    expect(journal.entries.map((e) => e.idx)).toEqual(journal.entries.map((_, i) => i));
  });

  it('las fechas crecen de forma estricta', () => {
    for (let i = 1; i < journal.entries.length; i++) {
      expect(journal.entries[i]!.when, journal.entries[i]!.tag).toBeGreaterThan(journal.entries[i - 1]!.when);
    }
  });

  it('cada entrada tiene su archivo .sql', () => {
    for (const e of journal.entries) expect(existsSync(join(folder, `${e.tag}.sql`)), e.tag).toBe(true);
  });
});
