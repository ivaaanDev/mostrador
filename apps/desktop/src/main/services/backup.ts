// Respaldos (F2). Siempre con la API de respaldo en línea de SQLite (`.backup()`), nunca copiando el archivo con el
// WAL abierto. Dos copias por respaldo:
//   1. interna, en `<datos>\respaldos` (junto a los respaldos de antes de migrar, que usan otro prefijo y no se rotan);
//   2. externa, fuera de los datos de la app: la carpeta que eligió la admin o, por omisión, Documentos\Mostrador\Respaldos.
// Si la carpeta elegida no está disponible (USB desconectada), se respalda en la de por omisión y se avisa.
// Nada de esto bloquea la venta: es asíncrono y un fallo solo deja un aviso.

import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { copyFile, rename } from 'node:fs/promises';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { BACKUP_KEEP, backupDue } from '@pos/core';
import type { BackupInfo, BackupStatus } from '@pos/contracts';
import { fileStamp } from '../db';
import { PosError } from '../errors';
import type { Logger } from '../log';
import type { Settings } from './settings';

const PREFIX = 'respaldo-';

export type BackupReason = 'manual' | 'auto' | 'corte' | 'cierre';

interface Last { createdAt: string; bytes: number; file: string; reason: string; warning: string | null }

export interface BackupDeps {
  sqlite: Database.Database;
  /** Carpeta interna (datos de la app). */
  dir: string;
  /** Carpeta externa por omisión (Documentos\Mostrador\Respaldos). */
  defaultFolder: string;
  /** Carpeta de los datos de la app: no se acepta una carpeta externa dentro de ella. */
  dataDir: string;
  settings: Settings;
  log: Logger;
  emit?: (status: BackupStatus) => void;
  now?: () => Date;
}

export class BackupService {
  #timer: NodeJS.Timeout | null = null;
  #running: Promise<BackupStatus> | null = null;

  constructor(private readonly d: BackupDeps) {}

  /** Un respaldo a la vez: si ya hay uno corriendo, se reutiliza. */
  now(reason: BackupReason): Promise<BackupStatus> {
    this.#running ??= this.#run(reason).finally(() => { this.#running = null; });
    return this.#running;
  }

  /** Respaldo sin esperar y sin lanzar error (al cerrar el corte, tras la transacción). */
  fireAndForget(reason: BackupReason): void {
    this.now(reason).catch((err) => this.d.log.error(`[respaldo] ${reason} falló`, err));
  }

  status(): BackupStatus {
    const custom = this.#customFolder();
    const last = this.#last();
    return {
      last: last ? { createdAt: last.createdAt, bytes: last.bytes, file: last.file, reason: last.reason } : null,
      // La carpeta donde caería un respaldo AHORA: la elegida si está disponible; si no, la de por omisión.
      folder: custom && isWritableDir(custom) ? custom : this.d.defaultFolder,
      defaultFolder: this.d.defaultFolder,
      customFolder: custom,
      warning: last?.warning ?? null,
    };
  }

  /** La admin eligió una carpeta. Debe existir, poder escribirse y estar fuera de los datos de la app. */
  setFolder(folder: string): BackupStatus {
    const target = resolve(folder);
    const rel = relative(resolve(this.d.dataDir), target);
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
      throw new PosError('VALIDACION', 'Elige una carpeta fuera de los datos de Mostrador.');
    }
    if (!isWritableDir(target)) throw new PosError('VALIDACION', 'No se puede guardar en esa carpeta. Elige otra.');
    this.d.settings.set('backup_secondary_dir', target);
    return this.#publish();
  }

  useDefaultFolder(): BackupStatus {
    this.d.settings.delete('backup_secondary_dir');
    return this.#publish();
  }

  /** Respaldos de la carpeta interna, del más nuevo al más viejo. */
  list(): BackupInfo[] {
    return listBackups(this.d.dir).map((f) => describe(join(this.d.dir, f)));
  }

  /** Respaldo automático si todavía no hay uno del día de negocio. Revisa al arrancar y cada 30 minutos. */
  scheduleDaily(): void {
    const check = () => {
      if (backupDue(this.#last()?.createdAt ?? null, this.#clock())) this.fireAndForget('auto');
    };
    check();
    this.#timer = setInterval(check, 30 * 60_000);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  async #run(reason: BackupReason): Promise<BackupStatus> {
    const { dir, sqlite } = this.d;
    mkdirSync(dir, { recursive: true });
    const name = `${PREFIX}${fileStamp(this.#clock())}-${reason}.db`;
    const file = join(dir, name);
    const tmp = `${file}.tmp`;

    try {
      await sqlite.backup(tmp);
      verifyBackup(tmp);
      await rename(tmp, file);
    } catch (err) {
      rmQuiet(tmp);
      throw err;
    }
    rotate(dir);

    // Copia externa, ya con el archivo cerrado y verificado (sin WAL).
    const { folder, warning } = await this.#copyOut(file, name);
    const info = describe(file);
    const last: Last = { createdAt: this.#clock().toISOString(), bytes: info.bytes, file: join(folder ?? dir, name), reason, warning };
    this.d.settings.set('backup_last', JSON.stringify(last));
    this.d.log.info(`[respaldo] ${name} (${info.bytes} bytes)${warning ? ` · ${warning}` : ''}`);
    return this.#publish();
  }

  async #copyOut(file: string, name: string): Promise<{ folder: string | null; warning: string | null }> {
    const custom = this.#customFolder();
    const fallbackNote = `La carpeta de respaldos no está disponible. Se respaldó en ${this.d.defaultFolder}.`;
    if (custom) {
      if (isWritableDir(custom)) {
        try {
          await copyAtomic(file, custom, name);
          rotate(custom);
          return { folder: custom, warning: null };
        } catch (err) {
          this.d.log.warn('[respaldo] la carpeta elegida falló', err);
        }
      }
    }
    try {
      mkdirSync(this.d.defaultFolder, { recursive: true });
      await copyAtomic(file, this.d.defaultFolder, name);
      rotate(this.d.defaultFolder);
      return { folder: this.d.defaultFolder, warning: custom ? fallbackNote : null };
    } catch (err) {
      this.d.log.warn('[respaldo] la carpeta por omisión falló', err);
      return { folder: null, warning: 'No se pudo copiar el respaldo fuera de los datos de Mostrador. Revisa la carpeta de respaldos.' };
    }
  }

  #customFolder(): string | null {
    return this.d.settings.get('backup_secondary_dir');
  }

  #last(): Last | null {
    const raw = this.d.settings.get('backup_last');
    if (!raw) return null;
    try { return JSON.parse(raw) as Last; } catch { return null; }
  }

  #clock(): Date {
    return (this.d.now ?? (() => new Date()))();
  }

  #publish(): BackupStatus {
    const s = this.status();
    this.d.emit?.(s);
    return s;
  }
}

/**
 * La copia debe abrir y pasar `integrity_check`; si no, no es un respaldo. Se abre de escritura SOLO para dejarla en
 * modo `delete`: así es un único archivo (sin `-wal` ni `-shm`) y restaurarla es reemplazar un archivo. No cambia datos.
 */
function verifyBackup(file: string): void {
  const db = new Database(file);
  try {
    db.pragma('journal_mode = delete');
    const rows = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if (rows.length !== 1 || rows[0]?.integrity_check !== 'ok') throw new Error('El respaldo no pasó la revisión de integridad.');
  } finally {
    db.close();
  }
}

/** Copia a `.tmp` y renombra: nunca queda un respaldo a medias con nombre de respaldo. */
async function copyAtomic(file: string, folder: string, name: string): Promise<void> {
  const tmp = join(folder, `${name}.tmp`);
  try {
    await copyFile(file, tmp);
    await rename(tmp, join(folder, name));
  } catch (err) {
    rmQuiet(tmp);
    throw err;
  }
}

/** La carpeta existe y se puede escribir. No la crea: una USB desconectada no debe recrear su ruta en otro disco. */
export function isWritableDir(folder: string): boolean {
  try {
    if (!existsSync(folder) || !statSync(folder).isDirectory()) return false;
    const probe = join(folder, `.prueba-${process.pid}.tmp`);
    writeFileSync(probe, '');
    unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function listBackups(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.startsWith(PREFIX) && f.endsWith('.db')).sort().reverse();
}

function describe(file: string): BackupInfo {
  const st = statSync(file);
  return { file, createdAt: st.mtime.toISOString(), bytes: st.size };
}

/** Conserva los últimos BACKUP_KEEP `respaldo-*.db`; no toca ningún otro archivo. */
function rotate(dir: string): void {
  for (const old of listBackups(dir).slice(BACKUP_KEEP)) rmQuiet(join(dir, old));
}

function rmQuiet(file: string): void {
  try { rmSync(file, { force: true }); } catch { /* ya no estaba */ }
}
