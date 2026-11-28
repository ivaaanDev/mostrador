// Transporte real de los usuarios del celular (E3). Solo URL y llave publicable; cada llamada va con el access token
// de la cuenta de la tienda (el token lo da `SyncService.withAccessToken`). Nunca la llave secreta: esa solo existe en el
// entorno de la Edge Function.
//
// Los errores salen como `TransportError` con solo el código fijo de `sync-user`: jamás el mensaje, el cuerpo de la
// respuesta ni la contraseña.

import { createClient, FunctionsFetchError, FunctionsHttpError, FunctionsRelayError, type SupabaseClient } from '@supabase/supabase-js';
import { MIRROR_CONFLICT_TARGET } from '@pos/core';
import type { MobileUsersTransport } from './mobile-users';
import { classifyError } from './sync-supabase';
import { TransportError } from './sync';

export function createSupabaseMobileTransport(url: string, publishableKey: string): MobileUsersTransport {
  const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } } as const;
  let cached: { token: string; client: SupabaseClient } | null = null;
  const clientFor = (accessToken: string): SupabaseClient => {
    if (cached?.token !== accessToken) {
      cached = {
        token: accessToken,
        client: createClient(url, publishableKey, { ...options, global: { headers: { Authorization: `Bearer ${accessToken}` } } }),
      };
    }
    return cached.client;
  };

  return {
    async upsertStoreUser(accessToken, row) {
      let res;
      try {
        res = await clientFor(accessToken).from('store_users').upsert(row, { onConflict: MIRROR_CONFLICT_TARGET });
      } catch (e) {
        throw new TransportError('red', null, e instanceof Error ? e.name : 'error');
      }
      if (res.error) throw classifyError({ status: res.status, code: res.error.code, message: res.error.message });
    },

    async syncUser(accessToken, { storeId, userId, password }) {
      let result;
      try {
        result = await clientFor(accessToken).functions.invoke('sync-user', {
          headers: { Authorization: `Bearer ${accessToken}` },
          body: { storeId, userId, ...(password !== undefined ? { password } : {}) },
        });
      } catch (e) {
        throw new TransportError('red', null, e instanceof Error ? e.name : 'error');
      }
      const { error } = result;
      if (!error) return;
      if (error instanceof FunctionsFetchError || error instanceof FunctionsRelayError) throw new TransportError('red', null, error.name);
      if (error instanceof FunctionsHttpError) {
        const response = error.context as Response;
        let code: string | null = null;
        try {
          const body: unknown = await response.json();
          const c = (body as { error?: unknown } | null)?.error;
          if (typeof c === 'string' && /^[A-Z_]{3,40}$/.test(c)) code = c;
        } catch {
          // Sin cuerpo legible: se decide solo por el estado.
        }
        if (response.status === 401) throw new TransportError('auth', code ?? 'SIN_SESION', 'sesión vencida');
        if (response.status >= 500 || response.status === 408 || response.status === 429) throw new TransportError('red', code, `función ${response.status}`);
        throw new TransportError('permanente', code, `función ${response.status}`);
      }
      throw new TransportError('red', null, 'error');
    },

    async storeCode(accessToken, storeId) {
      let res;
      try {
        res = await clientFor(accessToken).from('stores').select('code').eq('id', storeId).limit(1);
      } catch (e) {
        throw new TransportError('red', null, e instanceof Error ? e.name : 'error');
      }
      if (res.error) throw classifyError({ status: res.status, code: res.error.code, message: res.error.message });
      const code = (res.data[0] as { code?: unknown } | undefined)?.code;
      return typeof code === 'string' ? code : null;
    },
  };
}
