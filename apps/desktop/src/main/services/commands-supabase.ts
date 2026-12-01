// Transporte real de los comandos del celular (E4). Solo URL y llave publicable; cada llamada va con el access token de
// la cuenta de la tienda (el token lo da `SyncService.withAccessToken`). Nunca la llave secreta.
//
// Realtime solo despierta a la caja: el evento no se usa para nada más que para volver a consultar. Los errores salen
// como `TransportError` clasificados por `classifyError`: nunca el mensaje ni los datos de la respuesta.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { CommandResult } from '@pos/contracts';
import type { CommandsTransport, RawCommand, RealtimeHandle } from './commands';
import { classifyError } from './sync-supabase';
import { TransportError } from './sync';

export function createSupabaseCommandsTransport(url: string, publishableKey: string): CommandsTransport {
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
  const red = (e: unknown): TransportError => new TransportError('red', null, e instanceof Error ? e.name : 'error');

  return {
    async fetchPending(accessToken, storeId, limit): Promise<RawCommand[]> {
      let res;
      try {
        res = await clientFor(accessToken).from('store_commands')
          .select('id, kind, payload, created_by, created_at')
          .eq('store_id', storeId).eq('status', 'pendiente')
          .order('created_at', { ascending: true }).limit(limit);
      } catch (e) {
        throw red(e);
      }
      if (res.error) throw classifyError({ status: res.status, code: res.error.code, message: res.error.message });
      return res.data as RawCommand[];
    },

    async report(accessToken, id, status, result: CommandResult, appliedAt, deviceId): Promise<void> {
      const client = clientFor(accessToken);
      let res;
      try {
        res = await client.from('store_commands')
          .update({ status, result, applied_at: appliedAt, resolved_by_device: deviceId })
          .eq('id', id).eq('status', 'pendiente')
          .select('id');
      } catch (e) {
        throw red(e);
      }
      if (res.error) throw classifyError({ status: res.status, code: res.error.code, message: res.error.message });
      if (res.data.length > 0) return;
      // Ninguna fila cambió: o ya estaba resuelto (todo bien) o RLS no dejó actualizarla (no está todo bien).
      let check;
      try {
        check = await client.from('store_commands').select('status').eq('id', id).limit(1);
      } catch (e) {
        throw red(e);
      }
      if (check.error) throw classifyError({ status: check.status, code: check.error.code, message: check.error.message });
      const state = (check.data[0] as { status?: unknown } | undefined)?.status;
      if (state !== undefined && state !== 'pendiente') return;
      throw new TransportError('permanente', 'NO_ACTUALIZADO', 'la nube no dejó actualizar el comando');
    },

    subscribe({ storeId, accessToken, onInsert, onStatus }): RealtimeHandle {
      // Un cliente propio, solo para Realtime. `setAuth` pone el token de la cuenta de la tienda: sin él, RLS no deja
      // pasar ningún evento.
      const client = createClient(url, publishableKey, options);
      void client.realtime.setAuth(accessToken);
      const channel = client.channel(`comandos-${storeId}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'store_commands', filter: `store_id=eq.${storeId}` }, () => onInsert())
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') onStatus('subscribed');
          else if (status === 'CLOSED') onStatus('closed');
          else onStatus('error');
        });
      return {
        setToken(token) { void client.realtime.setAuth(token); },
        close() {
          void client.removeChannel(channel);
          void client.realtime.disconnect();
        },
      };
    },
  };
}
