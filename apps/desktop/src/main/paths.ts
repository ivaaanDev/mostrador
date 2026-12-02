import { app } from 'electron';
import { join } from 'node:path';

export interface AppPaths {
  /** Carpeta de datos del usuario (%APPDATA%\Mostrador en Windows). Nunca junto al .exe. */
  readonly data: string;
  readonly database: string;
  readonly backups: string;
  /** Carpeta externa de respaldos por omisión: fuera de los datos de la app (Documentos\Mostrador\Respaldos). */
  readonly externalBackups: string;
  /** Migraciones de drizzle. Dentro del .asar en la app instalada (fs puede leerlo). */
  readonly migrations: string;
}

/**
 * Solo en desarrollo:
 *   - los datos van a "Mostrador (desarrollo)" para no mezclarse con la app instalada en la misma PC;
 *   - POS_DATA_DIR permite aislarlos aún más (pruebas e2e, varias tiendas de prueba).
 * Debe llamarse antes de pedir el candado de instancia única, porque el candado vive en userData.
 */
export function applyDataDirOverride(): void {
  if (app.isPackaged) return;
  const override = process.env['POS_DATA_DIR'];
  app.setPath('userData', override || `${app.getPath('userData')} (desarrollo)`);
}

export function resolvePaths(): AppPaths {
  const data = app.getPath('userData');
  return {
    data,
    database: join(data, 'datos', 'tienda.db'),
    backups: join(data, 'respaldos'),
    externalBackups: externalBackupsDir(data),
    migrations: join(app.getAppPath(), 'drizzle'),
  };
}

/**
 * Documentos\Mostrador\Respaldos. En desarrollo y en las pruebas no se ensucia Documentos: POS_BACKUP_DIR, o una
 * carpeta hermana de los datos (nunca dentro de ellos).
 */
function externalBackupsDir(data: string): string {
  if (!app.isPackaged) return process.env['POS_BACKUP_DIR'] || `${data} (respaldos externos)`;
  return join(app.getPath('documents'), 'Mostrador', 'Respaldos');
}
