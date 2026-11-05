// Log a archivo para diagnosticar en la tienda (%APPDATA%\Mostrador\logs\main.log en Windows).
import { app } from 'electron';
import log from 'electron-log/main';
import { join } from 'node:path';

export function initLog(): void {
  // Junto a los datos (respeta la carpeta de desarrollo y POS_DATA_DIR).
  log.transports.file.resolvePathFn = () => join(app.getPath('userData'), 'logs', 'main.log');
  log.transports.file.level = 'info';
  log.transports.file.maxSize = 5 * 1024 * 1024;
  log.transports.console.level = 'debug';
  // Nunca mostrar un diálogo nativo por un error: rompe el foco y asusta al cajero.
  log.errorHandler.startCatching({ showDialog: false });
}

export { log };
export type Logger = typeof log;
