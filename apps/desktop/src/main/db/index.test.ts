import Database from 'better-sqlite3';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAILURE_MARK, MigrationFailedError, openDatabase, retryBusy } from './index';

const BP = '--> statement-breakpoint\n';

const V0 = [
  'CREATE TABLE parent (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL);',
  'CREATE TABLE child_a (id TEXT PRIMARY KEY NOT NULL, parent_id TEXT NOT NULL REFERENCES parent(id) ON DELETE CASCADE);',
  'CREATE TABLE child_b (id TEXT PRIMARY KEY NOT NULL, parent_id TEXT NOT NULL REFERENCES parent(id) ON DELETE CASCADE);',
].join('\n' + BP);

/** Reconstruir el padre completo: crear nueva, copiar, borrar, renombrar. */
const REBUILD_PARENT_OK = [
  'CREATE TABLE parent_new (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, note TEXT);',
  'INSERT INTO parent_new (id, name) SELECT id, name FROM parent;',
  'DROP TABLE parent;',
  'ALTER TABLE parent_new RENAME TO parent;',
].join('\n' + BP);

/** Reconstruir el padre perdiendo una fila: sus hijas quedan huérfanas. */
const REBUILD_PARENT_LOSSY = REBUILD_PARENT_OK.replace(
  'SELECT id, name FROM parent;',
  "SELECT id, name FROM parent WHERE id <> 'p2';",
);

interface Step {
  tag: string;
  sql: string;
}

let root: string;
let counter = 0;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mostrador-db-'));
});
afterEach(() => {
  // Cada prueba cierra sus conexiones; los reintentos son solo red de seguridad para Windows.
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function makeMigrations(steps: Step[]): string {
  const folder = join(root, `migraciones-${counter++}`);
  mkdirSync(join(folder, 'meta'), { recursive: true });
  steps.forEach((s) => writeFileSync(join(folder, `${s.tag}.sql`), s.sql));
  const entries = steps.map((s, i) => ({ idx: i, version: '6', when: 1_700_000_000_000 + i * 1000, tag: s.tag, breakpoints: true }));
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({ version: '7', dialect: 'sqlite', entries }));
  return folder;
}

const dbFile = () => join(root, 'datos', 'tienda.db');
const backups = () => join(root, 'respaldos');
const open = (folder: string) => openDatabase(dbFile(), folder, backups());

function seed(folder: string): void {
  const o = open(folder);
  o.sqlite.exec(`
    INSERT INTO parent (id, name) VALUES ('p1', 'uno'), ('p2', 'dos');
    INSERT INTO child_a (id, parent_id) VALUES ('a1', 'p1'), ('a2', 'p2');
    INSERT INTO child_b (id, parent_id) VALUES ('b1', 'p1'), ('b2', 'p2');
  `);
  o.sqlite.close();
}

function expectFailure(folder: string): MigrationFailedError {
  try {
    open(folder);
  } catch (err) {
    expect(err).toBeInstanceOf(MigrationFailedError);
    return err as MigrationFailedError;
  }
  throw new Error('openDatabase debía fallar');
}

const count = (db: Database.Database, table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('migraciones seguras', () => {
  it('reconstruir la tabla padre no pierde a las hijas', () => {
    seed(makeMigrations([{ tag: '0000_inicial', sql: V0 }]));
    const o = open(makeMigrations([{ tag: '0000_inicial', sql: V0 }, { tag: '0001_padre', sql: REBUILD_PARENT_OK }]));
    expect(count(o.sqlite, 'child_a')).toBe(2);
    expect(count(o.sqlite, 'child_b')).toBe(2);
    expect(o.sqlite.pragma('foreign_key_check')).toEqual([]);
    expect(o.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(o.preMigrationBackup).not.toBeNull();
    o.sqlite.close();
  });

  it('una violación nueva restaura el respaldo y conserva la base fallida', () => {
    const v0 = makeMigrations([{ tag: '0000_inicial', sql: V0 }]);
    seed(v0);
    const bad = makeMigrations([{ tag: '0000_inicial', sql: V0 }, { tag: '0001_padre', sql: REBUILD_PARENT_LOSSY }]);
    const err = expectFailure(bad);

    expect(err.restored).toBe(true);
    expect(err.tag).toBe('0001_padre');
    expect(err.backup).toMatch(/antes-de-actualizar-/);
    expect(err.failedCopy).toMatch(/tienda\.db\.fallida-/);

    const files = readdirSync(join(root, 'datos'));
    expect(files.some((f) => f.startsWith('tienda.db.fallida-'))).toBe(true);
    expect(files).not.toContain('tienda.db.tmp');
    expect(files).not.toContain('tienda.db-wal');
    expect(files).not.toContain('tienda.db-shm');
    expect(existsSync(join(root, 'datos', FAILURE_MARK))).toBe(true);
    const mark = JSON.parse(readFileSync(join(root, 'datos', FAILURE_MARK), 'utf8')) as { restored: boolean; failedCopy: string };
    expect(mark.restored).toBe(true);
    expect(mark.failedCopy).toBe(err.failedCopy);

    const restored = new Database(dbFile());
    expect(restored.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(count(restored, '__drizzle_migrations')).toBe(1);
    expect(count(restored, 'parent')).toBe(2);
    expect(count(restored, 'child_a')).toBe(2);
    restored.close();
  });

  it('no reintenta en bucle la misma migración fallida', () => {
    seed(makeMigrations([{ tag: '0000_inicial', sql: V0 }]));
    const bad = makeMigrations([{ tag: '0000_inicial', sql: V0 }, { tag: '0001_padre', sql: REBUILD_PARENT_LOSSY }]);
    expectFailure(bad);
    const filesBefore = readdirSync(join(root, 'datos')).sort();
    const backupsBefore = readdirSync(backups()).sort();

    const again = expectFailure(bad);
    expect(again.restored).toBe(true);
    expect(readdirSync(join(root, 'datos')).sort()).toEqual(filesBefore);
    expect(readdirSync(backups()).sort()).toEqual(backupsBefore);
  });

  it('una migración nueva borra la marca y se aplica', () => {
    seed(makeMigrations([{ tag: '0000_inicial', sql: V0 }]));
    expectFailure(makeMigrations([{ tag: '0000_inicial', sql: V0 }, { tag: '0001_padre', sql: REBUILD_PARENT_LOSSY }]));

    const fixed = makeMigrations([
      { tag: '0000_inicial', sql: V0 },
      { tag: '0001_padre', sql: REBUILD_PARENT_OK },
      { tag: '0002_nota', sql: 'ALTER TABLE parent ADD COLUMN extra TEXT;' },
    ]);
    const o = open(fixed);
    expect(existsSync(join(root, 'datos', FAILURE_MARK))).toBe(false);
    expect(count(o.sqlite, 'child_a')).toBe(2);
    o.sqlite.close();
  });

  it('huérfanos que ya existían no bloquean una migración sana', () => {
    const v0 = makeMigrations([{ tag: '0000_inicial', sql: V0 }]);
    seed(v0);
    const raw = new Database(dbFile());
    raw.pragma('foreign_keys = OFF');
    raw.exec("INSERT INTO child_a (id, parent_id) VALUES ('huerfano', 'no-existe');");
    raw.close();

    const o = open(makeMigrations([{ tag: '0000_inicial', sql: V0 }, { tag: '0001_nota', sql: 'ALTER TABLE parent ADD COLUMN extra TEXT;' }]));
    expect(count(o.sqlite, 'child_a')).toBe(3);
    o.sqlite.close();
  });

  it('un huérfano previo en una tabla con UUID que se reconstruye no cuenta como nuevo', () => {
    const v0 = makeMigrations([{ tag: '0000_inicial', sql: V0 }]);
    seed(v0);
    const raw = new Database(dbFile());
    raw.pragma('foreign_keys = OFF');
    // Se borra una fila antes del huérfano para que el rowid cambie al reconstruir.
    raw.exec("INSERT INTO child_a (id, parent_id) VALUES ('0-huerfano', 'no-existe'); DELETE FROM child_a WHERE id = 'a1';");
    raw.close();

    const rebuildChild = [
      'CREATE TABLE child_a_new (id TEXT PRIMARY KEY NOT NULL, parent_id TEXT NOT NULL REFERENCES parent(id) ON DELETE CASCADE, note TEXT);',
      'INSERT INTO child_a_new (id, parent_id) SELECT id, parent_id FROM child_a ORDER BY id DESC;',
      'DROP TABLE child_a;',
      'ALTER TABLE child_a_new RENAME TO child_a;',
    ].join('\n' + BP);
    const o = open(makeMigrations([{ tag: '0000_inicial', sql: V0 }, { tag: '0001_hija', sql: rebuildChild }]));
    expect(count(o.sqlite, 'child_a')).toBe(2);
    o.sqlite.close();
  });

  it('un error de SQL en la migración también restaura y marca', () => {
    seed(makeMigrations([{ tag: '0000_inicial', sql: V0 }]));
    const err = expectFailure(
      makeMigrations([{ tag: '0000_inicial', sql: V0 }, { tag: '0001_rota', sql: 'ALTER TABLE no_existe ADD COLUMN x TEXT;' }]),
    );
    expect(err.restored).toBe(true);
    expect(err.reason).toMatch(/no_existe/);
    expect(existsSync(join(root, 'datos', FAILURE_MARK))).toBe(true);
    const restored = new Database(dbFile());
    expect(count(restored, 'parent')).toBe(2);
    restored.close();
  });

  it('una base nueva que falla no restaura nada y lo dice', () => {
    const err = expectFailure(makeMigrations([{ tag: '0000_rota', sql: 'CREATE TABLE x (;' }]));
    expect(err.restored).toBe(false);
    expect(err.backup).toBeNull();
    expect(err.failedCopy).toMatch(/tienda\.db\.fallida-/);
    const mark = JSON.parse(readFileSync(join(root, 'datos', FAILURE_MARK), 'utf8')) as { restored: boolean };
    expect(mark.restored).toBe(false);
  });

  it('si no se puede restaurar el respaldo, restored es false y conserva ambas rutas', () => {
    seed(makeMigrations([{ tag: '0000_inicial', sql: V0 }]));
    const bad = makeMigrations([{ tag: '0000_inicial', sql: V0 }, { tag: '0001_padre', sql: REBUILD_PARENT_LOSSY }]);
    // Un directorio donde debería ir el archivo temporal hace fallar la copia (EISDIR, no reintentable).
    mkdirSync(join(root, 'datos', 'tienda.db.tmp'));
    const err = expectFailure(bad);
    expect(err.restored).toBe(false);
    expect(err.backup).not.toBeNull();
    expect(err.failedCopy).not.toBeNull();
    expect(existsSync(err.failedCopy as string)).toBe(true);
    expect(existsSync(err.backup as string)).toBe(true);
    // La marca impide que la siguiente apertura cree una base vacía encima.
    expect(expectFailure(bad).restored).toBe(false);
    expect(existsSync(dbFile())).toBe(false);
  });

  it('si la restauración falló, un journal distinto no borra la marca ni crea una base vacía', () => {
    seed(makeMigrations([{ tag: '0000_inicial', sql: V0 }]));
    const bad = makeMigrations([{ tag: '0000_inicial', sql: V0 }, { tag: '0001_padre', sql: REBUILD_PARENT_LOSSY }]);
    mkdirSync(join(root, 'datos', 'tienda.db.tmp'));
    expect(expectFailure(bad).restored).toBe(false);

    const newer = makeMigrations([
      { tag: '0000_inicial', sql: V0 },
      { tag: '0001_padre', sql: REBUILD_PARENT_OK },
      { tag: '0002_nota', sql: 'ALTER TABLE parent ADD COLUMN extra TEXT;' },
    ]);
    const err = expectFailure(newer);
    expect(err.restored).toBe(false);
    expect(err.tag).toBe('0001_padre');
    expect(existsSync(join(root, 'datos', FAILURE_MARK))).toBe(true);
    expect(existsSync(dbFile())).toBe(false);
  });

  it('si no se puede escribir la marca, igual lanza MigrationFailedError y lo anota', () => {
    seed(makeMigrations([{ tag: '0000_inicial', sql: V0 }]));
    // Un directorio con el nombre de la marca hace fallar la escritura.
    mkdirSync(join(root, 'datos', FAILURE_MARK));
    const err = expectFailure(
      makeMigrations([{ tag: '0000_inicial', sql: V0 }, { tag: '0001_padre', sql: REBUILD_PARENT_LOSSY }]),
    );
    expect(err.reason).toMatch(/no se pudo escribir la marca/);
  });
});

describe('retryBusy', () => {
  const busy = () => Object.assign(new Error('ocupado'), { code: 'EBUSY' });

  it('reintenta ante EBUSY y EPERM hasta tener éxito', () => {
    let calls = 0;
    const result = retryBusy(() => {
      calls++;
      if (calls === 1) throw busy();
      if (calls === 2) throw Object.assign(new Error('permiso'), { code: 'EPERM' });
      return 'listo';
    }, 0);
    expect(result).toBe('listo');
    expect(calls).toBe(3);
  });

  it('se rinde tras 3 reintentos', () => {
    let calls = 0;
    expect(() =>
      retryBusy(() => {
        calls++;
        throw busy();
      }, 0),
    ).toThrow('ocupado');
    expect(calls).toBe(4);
  });

  it('no reintenta otros errores', () => {
    let calls = 0;
    expect(() =>
      retryBusy(() => {
        calls++;
        throw Object.assign(new Error('no existe'), { code: 'ENOENT' });
      }, 0),
    ).toThrow('no existe');
    expect(calls).toBe(1);
  });
});
