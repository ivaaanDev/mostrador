// Implementación real de CloudApi con supabase-js. Solo usa la URL y la llave publicable.
// Nunca la llave secreta: cada llamada va con la sesión de la cuenta de la tienda y la limita RLS.

import { createClient } from '@supabase/supabase-js';
import { PosError } from '../errors';
import type { CloudApi, CloudSession } from './cloud';

const NETWORK = 'No se pudo conectar con la nube. Revisa el internet e inténtalo otra vez.';

function fail(message: string): never {
  throw new PosError('INTERNO', message);
}

export function createSupabaseApi(url: string, publishableKey: string): CloudApi {
  return {
    async signIn(email, password): Promise<CloudSession> {
      // Sin persistencia ni renovación automática: el token lo guarda CloudService, cifrado.
      const client = createClient(url, publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error || !data.session) {
        if (error?.status === 400 || error?.code === 'invalid_credentials') {
          throw new PosError('CREDENCIALES', 'Correo o contraseña incorrectos.');
        }
        return fail(NETWORK);
      }
      const userId = data.user.id;

      return {
        userId,
        refreshToken: data.session.refresh_token,

        async isMobileUser() {
          const { data: rows, error: e } = await client.from('store_users').select('id').eq('auth_user_id', userId).limit(1);
          if (e) return fail(NETWORK);
          return rows.length > 0;
        },

        async ownedStore() {
          const { data: rows, error: e } = await client
            .from('store_members').select('store:stores(id, name, code)').eq('user_id', userId).eq('role', 'owner').limit(1);
          if (e) return fail(NETWORK);
          const store = (rows[0] as { store: { id: string; name: string; code: string } | null } | undefined)?.store;
          return store ?? null;
        },

        async createStore(name) {
          const { data: id, error: e } = await client.rpc('create_store', { p_name: name });
          if (e || typeof id !== 'string') return fail(NETWORK);
          const { data: rows, error: e2 } = await client.from('stores').select('code').eq('id', id).limit(1);
          if (e2) return fail(NETWORK);
          const code = (rows[0] as { code: string } | undefined)?.code;
          return { id, name, ...(code ? { code } : {}) };
        },

        async registerDevice({ storeId, deviceId, name }) {
          const { data: existing, error: e1 } = await client.from('devices').select('revoked_at, store_id').eq('id', deviceId).limit(1);
          if (e1) return fail(NETWORK);
          const found = existing[0] as { revoked_at: string | null; store_id: string } | undefined;
          if (found?.revoked_at) throw new PosError('VALIDACION', 'Esta caja fue desactivada desde la nube.');
          if (found && found.store_id !== storeId) throw new PosError('CONFLICTO', 'Esta caja ya está ligada a otra tienda.');
          if (found) return; // ya estaba registrada
          const { error: e2 } = await client.from('devices').insert({ id: deviceId, store_id: storeId, name, activated_by: userId });
          if (e2) return fail(NETWORK);
        },
      };
    },
  };
}
