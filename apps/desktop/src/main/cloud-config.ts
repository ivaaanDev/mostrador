// Lo que CloudService necesita de Electron y del build: cifrado del sistema y la configuración de la nube.
// Vive aparte para que los servicios se prueben sin Electron.

import { safeStorage } from 'electron';
import type { CloudApi, Vault } from './services/cloud';
import { createSupabaseApi } from './services/cloud-supabase';
import type { SyncTransport } from './services/sync';
import { createSupabaseTransport } from './services/sync-supabase';

/** safeStorage: DPAPI en Windows. En Linux sin llavero cae a «basic_text» (sin protección real): se rechaza. */
export function electronVault(): Vault {
  return {
    isAvailable: () => {
      if (!safeStorage.isEncryptionAvailable()) return false;
      if (process.platform === 'linux') {
        const backend = (safeStorage as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend?.();
        if (backend === 'basic_text' || backend === 'unknown') return false;
      }
      return true;
    },
    encrypt: (text) => safeStorage.encryptString(text).toString('base64'),
    decrypt: (base64) => safeStorage.decryptString(Buffer.from(base64, 'base64')),
  };
}

/** URL y llave PUBLICABLE salen de la configuración de build (apps/desktop/.env.local). Sin ellas, no hay nube. */
export function cloudApi(): CloudApi | null {
  const url = import.meta.env.MAIN_VITE_SUPABASE_URL?.trim();
  const key = import.meta.env.MAIN_VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  return url && key ? createSupabaseApi(url, key) : null;
}

/** Transporte de la sincronización: misma URL y llave publicable. Sin ellas, la caja trabaja sin nube. */
export function syncTransport(): SyncTransport | null {
  const url = import.meta.env.MAIN_VITE_SUPABASE_URL?.trim();
  const key = import.meta.env.MAIN_VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  return url && key ? createSupabaseTransport(url, key) : null;
}
