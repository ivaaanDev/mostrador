import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as schema from './schema';

export type Db = BetterSQLite3Database<typeof schema>;

export interface OpenedDatabase {
  readonly sqlite: Database.Database;
  readonly db: Db;
  /** Resultado de PRAGMA quick_check ('ok' si la base está sana). */
  readonly integrity: string;
  /** Copia hecha antes de aplicar migraciones nuevas, si hubo. */
  readonly preMigrationBackup: string | null;
}

/** Lo que queda escrito junto a la base cuando una migración falla. Evita reintentar en bucle. */
export interface MigrationFailure {
  /** Migración que falló (última del journal). */
  readonly tag: string;
  readonly at: string;
  /** Respaldo previo a migrar. null si la base era nueva. */
  readonly backup: string | null;
  /** Copia de la base que falló, conservada para soporte. null si no se pudo apartar. */
  readonly failedCopy: string | null;
  /** true solo si el respaldo quedó puesto como base. false si la base era nueva o la restauración falló. */
  readonly restored: boolean;
  readonly reason: string;
  /** Hasta 20 violaciones de llave foránea, para soporte. */
  readonly violations: readonly string[];
}

export class MigrationFailedError extends Error {
  readonly tag: string;
  readonly backup: string | null;
  readonly failedCopy: string | null;
  readonly restored: boolean;
  readonly reason: string;

  constructor(failure: MigrationFailure) {
    super(`Falló la migración ${failure.tag}: ${failure.reason}`);
    this.name = 'MigrationFailedError';
    this.tag = failure.tag;
    this.backup = failure.backup;
    this.failedCopy = failure.failedCopy;
    this.restored = failure.restored;
    this.reason = failure.reason;
  }
}

export const FAILURE_MARK = 'migracion-fallida.json';

export const fileStamp = (at = new Date()): string => at.toISOString().replace(/[:.]/g, '-');

const RETRYABLE = new Set(['EBUSY', 'EPERM']);

/** Reintenta una operación de archivo que Windows (antivirus) puede bloquear un momento. */
export function retryBusy<T>(op: () => T, delayMs = 200, retries = 3): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return op();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= retries || !code || !RETRYABLE.has(code)) throw err;
      if (delayMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }
}

export function openDatabase(file: string, migrationsFolder: string, backupsDir: string): OpenedDatabase {
  mkdirSync(dirname(file), { recursive: true });
  const lastTag = lastJournalTag(migrationsFolder);

  // Antes de abrir nada: si esta misma migración ya falló, no se toca la base ni se reintenta.
  const mark = join(dirname(file), FAILURE_MARK);
  const previous = readFailure(mark);
  if (previous) {
    // Si la restauración falló había un respaldo sin poner: solo soporte lo resuelve, aunque cambie el journal.
    const needsSupport = !previous.restored && previous.backup !== null;
    if (previous.tag === lastTag || needsSupport) throw new MigrationFailedError(previous);
    rmSync(mark, { force: true }); // falla segura y llegó una versión con otra migración: se puede intentar
  }

  const isNew = !existsSync(file);
  const sqlite = new Database(file);

  sqlite.pragma('journal_mode = WAL');
  // FULL: cada venta confirmada sobrevive a un apagón. Las ventas son pocas por minuto; el costo no se nota.
  sqlite.pragma('synchronous = FULL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const integrity = isNew ? 'ok' : String(sqlite.pragma('quick_check', { simple: true }));

  let preMigrationBackup: string | null = null;
  const pending = hasPendingMigrations(sqlite, migrationsFolder);
  if (pending) {
    const before = countViolations(sqlite);
    if (!isNew) {
      mkdirSync(backupsDir, { recursive: true });
      preMigrationBackup = join(backupsDir, `antes-de-actualizar-${fileStamp()}.db`);
      sqlite.exec(`VACUUM INTO '${preMigrationBackup.replaceAll("'", "''")}'`);
    }

    const db = drizzle({ client: sqlite, schema, casing: 'snake_case' });
    let reason: string | null = null;
    let violations: string[] = [];
    // foreign_keys no cambia dentro de una transacción, y migrate() abre una: se apaga antes y se revisa después.
    sqlite.pragma('foreign_keys = OFF');
    try {
      migrate(db, { migrationsFolder });
      const after = countViolations(sqlite);
      violations = increased(before, after);
      if (violations.length > 0) reason = `llaves foráneas rotas: ${violations.join(', ')}`;
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }

    if (reason === null) {
      sqlite.pragma('foreign_keys = ON');
      return { sqlite, db, integrity, preMigrationBackup };
    }

    sqlite.close();
    let failure = rollback(file, preMigrationBackup, lastTag, reason, violations);
    try {
      writeFileSync(mark, JSON.stringify(failure, null, 2));
    } catch (err) {
      failure = { ...failure, reason: `${failure.reason}; no se pudo escribir la marca: ${String(err)}` };
    }
    throw new MigrationFailedError(failure);
  }

  const db = drizzle({ client: sqlite, schema, casing: 'snake_case' });
  return { sqlite, db, integrity, preMigrationBackup };
}

/** Aparta la base fallida y deja el respaldo como base, sin que exista nunca una base a medio copiar. */
function rollback(
  file: string,
  backup: string | null,
  tag: string,
  reason: string,
  violations: string[],
): MigrationFailure {
  const base = { tag, at: new Date().toISOString(), backup, reason, violations: violations.slice(0, 20) };
  const failedCopy = `${file}.fallida-${fileStamp()}`;
  try {
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
    retryBusy(() => renameSync(file, failedCopy));
  } catch (err) {
    return { ...base, failedCopy: null, restored: false, reason: `${reason}; no se pudo apartar la base: ${String(err)}` };
  }
  if (backup === null) return { ...base, failedCopy, restored: false };
  try {
    const tmp = `${file}.tmp`;
    retryBusy(() => copyFileSync(backup, tmp));
    retryBusy(() => renameSync(tmp, file));
  } catch (err) {
    try {
      rmSync(`${file}.tmp`, { force: true });
    } catch {
      // limpieza de mejor esfuerzo: lo importante es devolver el fallo con sus rutas
    }
    return { ...base, failedCopy, restored: false, reason: `${reason}; no se pudo restaurar el respaldo: ${String(err)}` };
  }
  return { ...base, failedCopy, restored: true };
}

function readFailure(mark: string): MigrationFailure | null {
  if (!existsSync(mark)) return null;
  try {
    const raw = JSON.parse(readFileSync(mark, 'utf8')) as Partial<MigrationFailure>;
    if (typeof raw.tag !== 'string') return null;
    return {
      tag: raw.tag,
      at: raw.at ?? '',
      backup: raw.backup ?? null,
      failedCopy: raw.failedCopy ?? null,
      restored: raw.restored === true,
      reason: raw.reason ?? '',
      violations: raw.violations ?? [],
    };
  } catch {
    return null;
  }
}

/** Violaciones por pareja (tabla, tabla padre). No usa rowid: al reconstruir una tabla con llave de texto cambia. */
function countViolations(sqlite: Database.Database): Map<string, number> {
  const rows = sqlite.pragma('foreign_key_check') as { table: string; parent: string }[];
  const counts = new Map<string, number>();
  for (const { table, parent } of rows) {
    const key = `${table} → ${parent}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function increased(before: Map<string, number>, after: Map<string, number>): string[] {
  return [...after].filter(([key, n]) => n > (before.get(key) ?? 0)).map(([key, n]) => `${key} (${n})`);
}

function readJournal(folder: string): { entries: { tag: string }[] } {
  return JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string }[] };
}

function lastJournalTag(folder: string): string {
  const entries = readJournal(folder).entries;
  return entries[entries.length - 1]?.tag ?? '';
}

function hasPendingMigrations(sqlite: Database.Database, folder: string): boolean {
  const journal = readJournal(folder);
  const table = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'").get();
  if (!table) return journal.entries.length > 0;
  const { n } = sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number };
  return n < journal.entries.length;
}
