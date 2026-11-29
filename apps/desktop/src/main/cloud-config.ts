// Lo que CloudService necesita de Electron y del build: cifrado del sistema y la configuración de la nube.
// Vive aparte para que los servicios se prueben sin Electron.

import { safeStorage } from 'electron';
import type { CloudApi, Vault } from './services/cloud';
import { createSupabaseApi } from './services/cloud-supabase';
import type { SyncTransport } from './services/sync';
import { createSupabaseTransport } from './services/sync-supabase';
import type { MobileUsersTransport } from './services/mobile-users';
import { createSupabaseMobileTransport } from './services/mobile-users-supabase';
import type { CommandsTransport } from './services/commands';
import { createSupabaseCommandsTransport } from './services/commands-supabase';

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

/** Transporte de los usuarios del celular (E3): upsert de `store_users` y la Edge Function `sync-user`. Solo llave publicable. */
export function mobileTransport(): MobileUsersTransport | null {
  const url = import.meta.env.MAIN_VITE_SUPABASE_URL?.trim();
  const key = import.meta.env.MAIN_VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  return url && key ? createSupabaseMobileTransport(url, key) : null;
}

/** Transporte de los comandos del celular (E4): consulta, resultado y Realtime. Solo llave publicable. */
export function commandsTransport(): CommandsTransport | null {
  const url = import.meta.env.MAIN_VITE_SUPABASE_URL?.trim();
  const key = import.meta.env.MAIN_VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  return url && key ? createSupabaseCommandsTransport(url, key) : null;
}

/** Dirección del celular, para el QR. Sin ella la caja muestra el código de tienda en grande. */
export function monitorUrl(): string | null {
  return import.meta.env.MAIN_VITE_MONITOR_URL?.trim() || null;
}
