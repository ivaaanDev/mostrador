// Transporte real de la sincronización con supabase-js. Solo URL y llave publicable; cada llamada va con el
// access token de la cuenta de la tienda y la limita RLS. Nunca la llave secreta.
//
// Aquí vive TODA la clasificación de errores de la red (`classifyError`): el resto del código solo ve
// `TransportError`. Ningún mensaje, `details` ni `hint` de PostgREST sale de este archivo con datos adentro.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { MIRROR_CONFLICT_TARGET } from '@pos/core';
import { TransportError, type RefreshedSession, type SendRequest, type SyncTransport } from './sync';

interface ErrorLike {
  readonly status?: number;
  readonly code?: string;
  readonly message?: string;
  readonly name?: string;
}

/** Códigos de PostgREST/GoTrue que significan «el token ya no sirve». */
const AUTH_CODES = new Set(['PGRST301', 'PGRST302', 'PGRST303', 'bad_jwt', 'no_authorization']);
/** Errores de auth que dicen que el refresh token ya no sirve (hay que reconectar). */
const DEAD_SESSION = new Set([
  'refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired',
  'user_not_found', 'user_banned', 'invalid_grant',
]);

export function classifyError(err: ErrorLike | null | undefined): TransportError {
  const status = err?.status;
  const code = err?.code ?? null;
  const message = err?.message ?? err?.name ?? 'error';
  // La nube no deja marcar un comando a una caja revocada (ADR-017): hay que reconectar.
  if (message === 'CAJA_REVOCADA') return new TransportError('sesion', 'CAJA_REVOCADA', 'caja revocada');
  // Sin respuesta del servidor (fetch falló) o fallas temporales.
  if (status === undefined || status === 0 || status >= 500 || status === 408 || status === 429) {
    return new TransportError('red', code ?? (status ? String(status) : null), message);
  }
  if (status === 401 || (code !== null && AUTH_CODES.has(code))) return new TransportError('auth', code, message);
  return new TransportError('permanente', code ?? String(status), message);
}

export function createSupabaseTransport(url: string, publishableKey: string): SyncTransport {
  const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } } as const;
  // Un cliente solo para renovar la sesión; otro (por token) para los datos.
  const authClient = createClient(url, publishableKey, options);
  let dataClient: { token: string; client: SupabaseClient } | null = null;

  const dataFor = (accessToken: string): SupabaseClient => {
    if (dataClient?.token !== accessToken) {
      dataClient = {
        token: accessToken,
        client: createClient(url, publishableKey, { ...options, global: { headers: { Authorization: `Bearer ${accessToken}` } } }),
      };
    }
    return dataClient.client;
  };

  return {
    async refresh(refreshToken): Promise<RefreshedSession> {
      let result;
      try {
        result = await authClient.auth.refreshSession({ refresh_token: refreshToken });
      } catch (e) {
        throw new TransportError('red', null, e instanceof Error ? e.name : 'error');
      }
      const { data, error } = result;
      if (error || !data.session) {
        const code = (error as ErrorLike | null)?.code ?? null;
        const status = (error as ErrorLike | null)?.status;
        // 4xx de auth = el token ya no sirve. Sin estado, 5xx o 429 = red.
        if ((code !== null && DEAD_SESSION.has(code)) || status === 400 || status === 401 || status === 403) {
          throw new TransportError('sesion', code, error?.message ?? 'sesión inválida');
        }
        throw new TransportError('red', code, error?.message ?? 'sin respuesta');
      }
      const s = data.session;
      return {
        accessToken: s.access_token,
        refreshToken: s.refresh_token,
        expiresAtMs: (s.expires_at ?? Math.floor(Date.now() / 1000) + 3600) * 1000,
      };
    },

    async send(accessToken, request: SendRequest): Promise<void> {
      const client = dataFor(accessToken);
      let error: ErrorLike | null;
      try {
        const res = await client.from(request.table).upsert(request.rows, {
          onConflict: MIRROR_CONFLICT_TARGET,
          ignoreDuplicates: request.appendOnly,
        });
        error = res.error ? { status: res.status, code: res.error.code, message: res.error.message } : null;
      } catch (e) {
        throw new TransportError('red', null, e instanceof Error ? e.name : 'error');
      }
      if (error) throw classifyError(error);
    },

    async heartbeat(accessToken, deviceId) {
      const client = dataFor(accessToken);
      let res;
      try {
        res = await client.rpc('device_heartbeat', { p_device: deviceId });
      } catch (e) {
        throw new TransportError('red', null, e instanceof Error ? e.name : 'error');
      }
      if (res.error) {
        // P0002: el equipo no existe o ya no es de esta cuenta. Equivale a «reconecta».
        if (res.error.code === 'P0002') throw new TransportError('sesion', 'P0002', 'equipo no encontrado');
        throw classifyError({ status: res.status, code: res.error.code, message: res.error.message });
      }
      return { revokedAt: typeof res.data === 'string' ? res.data : null };
    },

    async release(accessToken, deviceId) {
      let res;
      try {
        res = await dataFor(accessToken).rpc('release_device', { p_device: deviceId });
      } catch (e) {
        throw new TransportError('red', null, e instanceof Error ? e.name : 'error');
      }
      if (res.error) throw classifyError({ status: res.status, code: res.error.code, message: res.error.message });
    },
  };
}
