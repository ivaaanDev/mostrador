// Respaldos locales con la API de respaldo en línea de SQLite (no bloquea la venta).
// Copia principal en %APPDATA%\Mostrador\respaldos y, si se configuró, una segunda copia
// en otra carpeta (otro disco o una USB). Se conservan los últimos KEEP de cada carpeta.

import type Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { BackupInfo } from '@pos/contracts';
import { fileStamp } from '../db';
import type { Logger } from '../log';

const KEEP = 30;
const PREFIX = 'respaldo-';

export class BackupService {
  #timer: NodeJS.Timeout | null = null;
  #running: Promise<BackupInfo> | null = null;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly dir: string,
    private readonly secondaryDir: () => string | null,
    private readonly log: Logger,
  ) {}

  /** Un respaldo a la vez: si ya hay uno corriendo, se reutiliza. */
  now(reason: 'manual' | 'auto' | 'corte' | 'cierre'): Promise<BackupInfo> {
    this.#running ??= this.#run(reason).finally(() => { this.#running = null; });
    return this.#running;
  }

  async #run(reason: string): Promise<BackupInfo> {
    mkdirSync(this.dir, { recursive: true });
    const name = `${PREFIX}${fileStamp()}-${reason}.db`;
    const file = join(this.dir, name);
    await this.sqlite.backup(file);

    const second = this.secondaryDir();
    if (second) {
      try {
        mkdirSync(second, { recursive: true });
        copyFileSync(file, join(second, name));
        rotate(second);
      } catch (err) {
        // Una USB desconectada no debe tumbar el respaldo principal.
        this.log.warn('[respaldo] no se pudo copiar a la segunda carpeta', err);
      }
    }
    rotate(this.dir);
    const info = describe(file);
    this.log.info(`[respaldo] ${info.file} (${info.bytes} bytes)`);
    return info;
  }

  list(): BackupInfo[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => f.endsWith('.db'))
      .map((f) => describe(join(this.dir, f)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Respaldo automático si el último tiene más de `hours` horas. Revisa cada 30 minutos. */
  schedule(hours: number): void {
    const check = () => {
      const latest = this.list().find((b) => basename(b.file).startsWith(PREFIX));
      const age = latest ? Date.now() - Date.parse(latest.createdAt) : Number.POSITIVE_INFINITY;
      if (age >= hours * 3_600_000) {
        this.now('auto').catch((err) => this.log.error('[respaldo] automático falló', err));
      }
    };
    check();
    this.#timer = setInterval(check, 30 * 60_000);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
  }
}

function describe(file: string): BackupInfo {
  const st = statSync(file);
  return { file, createdAt: st.mtime.toISOString(), bytes: st.size };
}

function rotate(dir: string): void {
  const files = readdirSync(dir)
    .filter((f) => f.startsWith(PREFIX) && f.endsWith('.db'))
    .sort()
    .reverse();
  for (const old of files.slice(KEEP)) unlinkSync(join(dir, old));
}
