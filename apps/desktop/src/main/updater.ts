// Actualizaciones (ADR-007, ADR-018): se buscan al arrancar y cada 6 horas, se descargan solas en segundo plano
// y se instalan AL CERRAR Mostrador. Reiniciar ya mismo solo se permite sin tickets con renglones ni cobro abierto
// (`restartBlockReason`); main lo decide, la ventana solo lo muestra. Nunca se reinicia sola.

import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { restartBlockReason, UPDATE_CHECK_EVERY_MS } from '@pos/core';
import type { UpdateState } from '@pos/contracts';
import { PosError } from './errors';
import type { Logger } from './log';

/** Lo que usamos de `autoUpdater`; se inyecta para probar la política sin Electron. */
export interface UpdaterBackend {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  logger?: unknown;
  on(event: string, listener: (...args: any[]) => void): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(): void;
}

export interface UpdaterEnv {
  /** null = se puede actualizar; si no, el motivo por el que no. */
  unavailableReason(): string | null;
}

function electronEnv(): UpdaterEnv {
  return {
    unavailableReason() {
      if (!app.isPackaged) return 'Las actualizaciones solo funcionan en la app instalada.';
      const config = join(process.resourcesPath, 'app-update.yml');
      if (!existsSync(config) || readFileSync(config, 'utf8').includes('REEMPLAZAR')) return 'Falta configurar el servidor de actualizaciones.';
      return null;
    },
  };
}

export class Updater {
  #state: UpdateState = { kind: 'inactivo', reason: 'Aún no se revisa.' };
  #ready: string | null = null; // versión descargada
  #chargeOpen = false;
  #timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly log: Logger,
    private readonly emit: (state: UpdateState) => void,
    /** Tickets abiertos con al menos un renglón. */
    private readonly ticketsWithLines: () => number,
    private readonly backend: UpdaterBackend = autoUpdater as unknown as UpdaterBackend,
    private readonly env: UpdaterEnv = electronEnv(),
  ) {}

  state(): UpdateState {
    return this.#state;
  }

  start(): void {
    const unavailable = this.env.unavailableReason();
    if (unavailable) {
      this.#set({ kind: 'inactivo', reason: unavailable });
      return;
    }

    const b = this.backend;
    b.logger = this.log;
    b.autoDownload = true;
    // Instala al cerrar la app: es la única vía en la que se instala sin que alguien lo pida.
    b.autoInstallOnAppQuit = true;
    b.on('checking-for-update', () => { if (this.#ready === null) this.#set({ kind: 'buscando' }); });
    b.on('update-not-available', () => { if (this.#ready === null) this.#set({ kind: 'al-dia' }); });
    b.on('update-available', (info: { version: string }) => { if (this.#ready === null) this.#set({ kind: 'descargando', version: info.version, percent: 0 }); });
    b.on('download-progress', (p: { percent: number }) => {
      if (this.#ready !== null) return;
      const version = this.#state.kind === 'descargando' ? this.#state.version : '';
      this.#set({ kind: 'descargando', version, percent: Math.round(p.percent) });
    });
    // Descargada: solo se avisa. NUNCA se llama a quitAndInstall aquí.
    b.on('update-downloaded', (info: { version: string }) => { this.#ready = info.version; this.refresh(); });
    b.on('error', (err: unknown) => {
      this.log.warn('[actualizaciones]', err);
      if (this.#ready === null) this.#set({ kind: 'error', message: 'No se pudo revisar si hay actualizaciones. Se intentará más tarde.' });
    });

    const check = () => { b.checkForUpdates().catch(() => undefined); };
    check();
    this.#timer = setInterval(check, UPDATE_CHECK_EVERY_MS);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** La ventana avisa si el diálogo de cobro está abierto. Se reinicia al recargar la ventana. */
  setChargeOpen(open: boolean): void {
    if (this.#chargeOpen === open) return;
    this.#chargeOpen = open;
    this.refresh();
  }

  /** Recalcula si se puede reiniciar (cambió un ticket o el cobro) y avisa solo si el estado cambió. */
  refresh(): void {
    if (this.#ready === null) return;
    const next: UpdateState = { kind: 'lista', version: this.#ready, blockedReason: this.#blockReason() };
    const prev = this.#state;
    if (prev.kind === 'lista' && prev.version === next.version && prev.blockedReason === next.blockedReason) return;
    this.#set(next);
  }

  installNow(): void {
    if (this.#ready === null) throw new PosError('CONFLICTO', 'No hay una actualización lista para instalar.');
    const reason = this.#blockReason();
    if (reason) throw new PosError('CONFLICTO', reason);
    setImmediate(() => this.backend.quitAndInstall());
  }

  #blockReason(): string | null {
    return restartBlockReason({ ticketsWithLines: this.ticketsWithLines(), chargeOpen: this.#chargeOpen });
  }

  #set(state: UpdateState): void {
    this.#state = state;
    this.emit(state);
  }
}
