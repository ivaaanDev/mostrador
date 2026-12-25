import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { settings } from '../db/schema';

export type SettingKey =
  | 'store_id'
  | 'store_name'
  | 'device_id'
  | 'mode'
  | 'scanner_max_gap_ms'
  | 'backup_secondary_dir'
  /** JSON con el último respaldo (hora, tamaño, archivo, motivo y aviso). */
  | 'backup_last'
  | 'ticket_activo'
  /** JSON con la configuración de la impresora (F1). Solo de esta caja: no va a la nube. */
  | 'print_config'
  /** Sesión de la nube cifrada con safeStorage (base64). Nunca en texto plano. */
  | 'cloud_session'
  /** Tienda de la nube con la que esta caja sincronizó por primera vez. NO se borra al desconectar: una caja no mezcla tiendas. */
  | 'cloud_synced_store_id';

export interface Settings {
  get(key: SettingKey): string | null;
  set(key: SettingKey, value: string): void;
  delete(key: SettingKey): void;
}

export function createSettings(db: Db): Settings {
  return {
    get(key) {
      return db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get()?.value ?? null;
    },
    set(key, value) {
      const updatedAt = new Date().toISOString();
      db.insert(settings).values({ key, value, updatedAt })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt } })
        .run();
    },
    delete(key) {
      db.delete(settings).where(eq(settings.key, key)).run();
    },
  };
}
