// Ayudas para las pruebas de los servicios: una base real en una carpeta temporal, con las migraciones de verdad.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, type OpenedDatabase } from '../db';
import { operators, productBarcodes, products } from '../db/schema';
import { normalizeText } from '@pos/core';
import { NO_DEPARTMENT_ID } from './catalog';
import { createAudit, type Audit } from './audit';
import { hashPassword } from './password';

export const MIGRATIONS = fileURLToPath(new URL('../../../drizzle', import.meta.url));

export interface TestDb extends OpenedDatabase {
  readonly root: string;
  readonly audit: Audit;
  cleanup(): void;
}

export const makeTestRoot = (): string => mkdtempSync(join(tmpdir(), 'mostrador-svc-'));

/**
 * Borra una carpeta temporal. Antes hay que cerrar TODAS las conexiones de SQLite que tenga abiertas:
 * Windows no deja borrar un archivo abierto. Los reintentos son solo red de seguridad (antivirus, indexador).
 */
export const removeDir = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
};

let template: Buffer | null = null;

/**
 * Una base ya migrada, hecha una sola vez por archivo de pruebas. Copiarla es mucho más barato que repetir todas las
 * migraciones en disco antes de cada prueba (en el runner de Windows se nota). Las pruebas de migraciones no pasan por aquí.
 */
function migratedTemplate(): Buffer {
  if (template) return template;
  const root = makeTestRoot();
  try {
    const file = join(root, 'tienda.db');
    openDatabase(file, MIGRATIONS, join(root, 'respaldos')).sqlite.close(); // al cerrar, el WAL queda dentro del archivo
    template = readFileSync(file);
  } finally {
    removeDir(root);
  }
  return template;
}

/**
 * Abre una base real en `root` (una carpeta nueva si no se da). `cleanup()` cierra la conexión y borra la carpeta.
 * Si abrir falla, la carpeta se borra aquí mismo: quien llama no recibe nada que limpiar.
 */
export function openTestDb(migrations = MIGRATIONS, root = makeTestRoot()): TestDb {
  let opened: OpenedDatabase;
  const file = join(root, 'tienda.db');
  try {
    if (migrations === MIGRATIONS && !existsSync(file)) writeFileSync(file, migratedTemplate());
    opened = openDatabase(file, migrations, join(root, 'respaldos'));
  } catch (err) {
    removeDir(root);
    throw err;
  }
  return {
    ...opened,
    root,
    audit: createAudit(opened.db),
    cleanup() {
      try { opened.sqlite.close(); } catch { /* ya cerrada */ }
      removeDir(root);
    },
  };
}

/**
 * Carpeta de migraciones con solo las primeras `count` (para probar el paso de una versión a otra).
 * Vive dentro de `root`, así se borra junto con él.
 */
export function migrationsUpTo(count: number, root: string): string {
  const folder = join(root, `migraciones-hasta-${count}`);
  mkdirSync(join(folder, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as { entries: Array<{ tag: string }> };
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify(journal));
  for (const entry of journal.entries) cpSync(join(MIGRATIONS, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  return folder;
}

let counter = 0;

/** scrypt es lento a propósito: la misma contraseña de prueba se calcula una sola vez. */
const hashes = new Map<string, Promise<string>>();
const testHash = (password: string): Promise<string> => {
  let hash = hashes.get(password);
  if (!hash) hashes.set(password, (hash = hashPassword(password)));
  return hash;
};

export async function seedOperator(
  db: OpenedDatabase['db'],
  input: { name?: string; role?: 'admin' | 'cajero'; password?: string; permissions?: string[]; active?: boolean } = {},
) {
  const at = '2026-11-11T12:00:00.000Z';
  return db.insert(operators).values({
    id: crypto.randomUUID(),
    name: input.name ?? `Usuario ${++counter}`,
    role: input.role ?? 'cajero',
    passwordHash: await testHash(input.password ?? 'clave-segura-1'),
    permissions: input.permissions ?? [],
    active: input.active ?? true,
    createdAt: at,
    updatedAt: at,
  }).returning().get();
}

/** Un producto directo en la base (sin pasar por el servicio). Para pruebas de búsqueda, existencias y rendimiento. */
export function seedProduct(
  db: OpenedDatabase['db'],
  input: { description: string; barcodes?: string[]; priceCents?: number; wholesalePriceCents?: number | null; stockQty?: number; costCents?: number | null; unit?: 'pieza' | 'granel'; active?: boolean; departmentId?: string },
) {
  const at = '2026-11-12T12:00:00.000Z';
  const row = db.insert(products).values({
    id: crypto.randomUUID(),
    description: input.description,
    searchText: normalizeText(input.description),
    departmentId: input.departmentId ?? NO_DEPARTMENT_ID,
    unit: input.unit ?? 'pieza',
    costCents: input.costCents ?? null,
    priceCents: input.priceCents ?? 1000,
    wholesalePriceCents: input.wholesalePriceCents ?? null,
    stockQty: input.stockQty ?? 0,
    active: input.active ?? true,
    createdAt: at,
    updatedAt: at,
  }).returning().get();
  for (const code of input.barcodes ?? []) {
    db.insert(productBarcodes).values({ id: crypto.randomUUID(), productId: row.id, code, createdAt: at }).run();
  }
  return row;
}
