// Ayudas para las pruebas de los servicios: una base real en una carpeta temporal, con las migraciones de verdad.

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, type OpenedDatabase } from '../db';
import { operators } from '../db/schema';
import { createAudit, type Audit } from './audit';
import { hashPassword } from './password';

export const MIGRATIONS = fileURLToPath(new URL('../../../drizzle', import.meta.url));

export interface TestDb extends OpenedDatabase {
  readonly root: string;
  readonly audit: Audit;
  cleanup(): void;
}

export function openTestDb(migrations = MIGRATIONS): TestDb {
  const root = mkdtempSync(join(tmpdir(), 'mostrador-svc-'));
  const opened = openDatabase(join(root, 'tienda.db'), migrations, join(root, 'respaldos'));
  return {
    ...opened,
    root,
    audit: createAudit(opened.db),
    cleanup() {
      try { opened.sqlite.close(); } catch { /* ya cerrada */ }
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Carpeta de migraciones con solo las primeras `count` (para probar el paso de una versión a otra). */
export function migrationsUpTo(count: number): string {
  const folder = mkdtempSync(join(tmpdir(), 'mostrador-mig-'));
  mkdirSync(join(folder, 'meta'));
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as { entries: Array<{ tag: string }> };
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify(journal));
  for (const entry of journal.entries) cpSync(join(MIGRATIONS, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  return folder;
}

let counter = 0;

export async function seedOperator(
  db: OpenedDatabase['db'],
  input: { name?: string; role?: 'admin' | 'cajero'; password?: string; permissions?: string[]; active?: boolean } = {},
) {
  const at = '2026-11-11T12:00:00.000Z';
  return db.insert(operators).values({
    id: crypto.randomUUID(),
    name: input.name ?? `Usuario ${++counter}`,
    role: input.role ?? 'cajero',
    passwordHash: await hashPassword(input.password ?? 'clave-segura-1'),
    permissions: input.permissions ?? [],
    active: input.active ?? true,
    createdAt: at,
    updatedAt: at,
  }).returning().get();
}
