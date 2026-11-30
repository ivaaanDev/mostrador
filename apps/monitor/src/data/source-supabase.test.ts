// El adaptador real con un cliente de supabase-js falso: cierre de sesión local, errores y paginación.

import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { SourceError } from './source';
import { createSupabaseSource, toSourceError } from './source-supabase';

describe('toSourceError', () => {
  it('una falla de red es «network»; un permiso negado, «denied»; lo demás, «unknown»', () => {
    expect(toSourceError({ message: 'TypeError: Failed to fetch' }).kind).toBe('network');
    expect(toSourceError({ code: '42501', message: 'permission denied' }).kind).toBe('denied');
    expect(toSourceError({ code: '23505', message: 'duplicate' }).kind).toBe('unknown');
  });
});

describe('createSupabaseSource', () => {
  it('cerrar sesión es SOLO de este teléfono (no cierra la caja ni otros equipos)', async () => {
    const calls: unknown[] = [];
    const client = { auth: { signOut: async (opts: unknown) => { calls.push(opts); return { error: null }; } } } as unknown as SupabaseClient;
    await createSupabaseSource(client).signOut();
    expect(calls).toEqual([{ scope: 'local' }]);
  });

  it('submit_command: el texto de la excepción de SQL es el código', async () => {
    const client = { rpc: async () => ({ data: null, error: { message: 'SIN_ACCESO', code: 'P0001' } }) } as unknown as SupabaseClient;
    expect(await createSupabaseSource(client).submitCommand('id', 'comanda.crear', {})).toEqual({ ok: false, code: 'SIN_ACCESO' });
  });

  it('submit_command: una falla de red se lanza como «network», no como un código', async () => {
    const client = { rpc: async () => { throw new TypeError('Failed to fetch'); } } as unknown as SupabaseClient;
    await expect(createSupabaseSource(client).submitCommand('id', 'comanda.crear', {})).rejects.toMatchObject({ kind: 'network' });
  });

  it('el inicio de sesión distingue contraseña mala, usuario desactivado y sin red', async () => {
    const make = (error: unknown | null, throws = false) => ({
      auth: { signInWithPassword: async () => { if (throws) throw new TypeError('Failed to fetch'); return { data: { user: error ? null : { id: 'u' } }, error }; } },
    }) as unknown as SupabaseClient;
    const login = (c: SupabaseClient) => createSupabaseSource(c).signIn('a@b', 'x');
    expect((await login(make(null))).userId).toBe('u');
    expect((await login(make({ code: 'invalid_credentials', status: 400 }))).failure).toBe('invalid_credentials');
    expect((await login(make({ code: 'user_banned', status: 400 }))).failure).toBe('banned');
    expect((await login(make({ name: 'AuthRetryableFetchError', status: 0 }))).failure).toBe('network');
    expect((await login(make(null, true))).failure).toBe('network');
  });

  it('pagina de 1000 en 1000 hasta que una página venga incompleta', async () => {
    const pages: [number, number][] = [];
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ product_id: `p${i}`, qty: i }));
    const chain = {
      select: () => chain, order: () => chain,
      range: (a: number, b: number) => { pages.push([a, b]); return Promise.resolve({ data: rows(a === 0 ? 1000 : 250), error: null }); },
    };
    const client = { from: () => chain } as unknown as SupabaseClient;
    expect(await createSupabaseSource(client).stock()).toHaveLength(1250);
    expect(pages).toEqual([[0, 999], [1000, 1999]]);
  });

  it('los ids se piden en tandas (la dirección no se hace enorme) y sin repetir', async () => {
    const sizes: number[] = [];
    const chain = { select: () => chain, in: (_c: string, part: string[]) => { sizes.push(part.length); return Promise.resolve({ data: [], error: null }); } };
    const client = { from: () => chain } as unknown as SupabaseClient;
    const ids = [...Array.from({ length: 200 }, (_, i) => `id${i}`), 'id0', 'id1'];
    await createSupabaseSource(client).saleLinesOfSales(ids);
    expect(sizes).toEqual([80, 80, 40]);
  });

  it('un error de la base se lanza como SourceError', async () => {
    const chain = { select: () => chain, order: () => chain, range: () => Promise.resolve({ data: null, error: { code: '42501', message: 'denied' } }) };
    const client = { from: () => chain } as unknown as SupabaseClient;
    await expect(createSupabaseSource(client).stock()).rejects.toBeInstanceOf(SourceError);
  });
});
