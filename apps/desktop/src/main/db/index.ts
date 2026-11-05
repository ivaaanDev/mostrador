import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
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

export const fileStamp = (at = new Date()): string => at.toISOString().replace(/[:.]/g, '-');

export function openDatabase(file: string, migrationsFolder: string, backupsDir: string): OpenedDatabase {
  mkdirSync(dirname(file), { recursive: true });
  const isNew = !existsSync(file);
  const sqlite = new Database(file);

  sqlite.pragma('journal_mode = WAL');
  // FULL: cada venta confirmada sobrevive a un apagón. Las ventas son pocas por minuto; el costo no se nota.
  sqlite.pragma('synchronous = FULL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const integrity = isNew ? 'ok' : String(sqlite.pragma('quick_check', { simple: true }));

  let preMigrationBackup: string | null = null;
  if (!isNew && hasPendingMigrations(sqlite, migrationsFolder)) {
    mkdirSync(backupsDir, { recursive: true });
    preMigrationBackup = join(backupsDir, `antes-de-actualizar-${fileStamp()}.db`);
    sqlite.exec(`VACUUM INTO '${preMigrationBackup.replaceAll("'", "''")}'`);
  }

  const db = drizzle({ client: sqlite, schema, casing: 'snake_case' });
  migrate(db, { migrationsFolder });

  return { sqlite, db, integrity, preMigrationBackup };
}

function hasPendingMigrations(sqlite: Database.Database, folder: string): boolean {
  const journal = JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as { entries: unknown[] };
  const table = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'").get();
  if (!table) return journal.entries.length > 0;
  const { n } = sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number };
  return n < journal.entries.length;
}
