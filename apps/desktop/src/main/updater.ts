// Actualizaciones: se descargan solas en segundo plano y la ventana muestra "Actualización disponible".
// Se instalan al cerrar la app o con "Reiniciar y actualizar", nunca a mitad de una venta.

import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateState } from '@pos/contracts';
import { PosError } from './errors';
import type { Logger } from './log';

const CHECK_EVERY_MS = 4 * 3_600_000;

export class Updater {
  #state: UpdateState = { kind: 'inactivo', reason: 'Aún no se revisa.' };

  constructor(
    private readonly log: Logger,
    private readonly emit: (state: UpdateState) => void,
    /** false si hay una venta en curso. */
    private readonly canRestart: () => boolean,
  ) {}

  state(): UpdateState {
    return this.#state;
  }

  start(): void {
    if (!app.isPackaged) {
      this.#set({ kind: 'inactivo', reason: 'Las actualizaciones solo funcionan en la app instalada.' });
      return;
    }
    const config = join(process.resourcesPath, 'app-update.yml');
    if (!existsSync(config) || readFileSync(config, 'utf8').includes('REEMPLAZAR')) {
      this.#set({ kind: 'inactivo', reason: 'Falta configurar el servidor de actualizaciones.' });
      return;
    }

    autoUpdater.logger = this.log;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('checking-for-update', () => this.#set({ kind: 'buscando' }));
    autoUpdater.on('update-not-available', () => this.#set({ kind: 'al-dia' }));
    autoUpdater.on('update-available', (info) => this.#set({ kind: 'descargando', version: info.version, percent: 0 }));
    autoUpdater.on('download-progress', (p) => {
      const version = this.#state.kind === 'descargando' ? this.#state.version : '';
      this.#set({ kind: 'descargando', version, percent: Math.round(p.percent) });
    });
    autoUpdater.on('update-downloaded', (info) => this.#set({ kind: 'lista', version: info.version }));
    autoUpdater.on('error', (err) => {
      this.log.warn('[actualizaciones]', err);
      this.#set({ kind: 'error', message: 'No se pudo revisar si hay actualizaciones. Se intentará más tarde.' });
    });

    const check = () => { autoUpdater.checkForUpdates().catch(() => undefined); };
    check();
    setInterval(check, CHECK_EVERY_MS).unref();
  }

  installNow(): void {
    if (this.#state.kind !== 'lista') throw new PosError('CONFLICTO', 'No hay una actualización lista para instalar.');
    if (!this.canRestart()) throw new PosError('CONFLICTO', 'Termina o vacía la venta en curso antes de actualizar.');
    setImmediate(() => autoUpdater.quitAndInstall());
  }

  #set(state: UpdateState): void {
    this.#state = state;
    this.emit(state);
  }
}
