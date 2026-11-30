// Integración contra la Supabase LOCAL (Auth, REST, Realtime y la Edge Function `sync-user` servida):
// un usuario espejo inicia sesión en el celular, ve una venta sincronizada, manda una comanda y ve su estado.
// La caja se simula con la cuenta de la tienda (sube filas como lo haría `SyncService` y resuelve comandos).
//
// Se salta sin SUPABASE_IT_URL y SUPABASE_IT_PUBLISHABLE_KEY (`npm run test:cloud` las exige). Solo usa la llave publicable.
// Cada ejecución crea su propia tienda.

import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDate, mobileEmail } from '@pos/core';
import { LoginError, MESSAGES, loadProfile, signIn } from './auth';
import { loadBitacora } from './bitacora';
import { sendCommand } from './commands';
import { loadOpenCut } from './corte';
import { cashLinkStatus, latestHeartbeat } from './device';
import { loadSaleDetail, loadToday } from './sales';
import { createSupabaseSource } from './source-supabase';
import type { MonitorSource } from './source';

const URL_ = process.env['SUPABASE_IT_URL'];
const KEY = process.env['SUPABASE_IT_PUBLISHABLE_KEY'];
const REQUIRED = process.env['SUPABASE_IT_REQUIRED'] === '1';
if (REQUIRED && (!URL_ || !KEY)) throw new Error('Faltan SUPABASE_IT_URL y SUPABASE_IT_PUBLISHABLE_KEY (ver supabase/README.md).');

const PASSWORD = 'clave-del-celular-de-luis-7';
const DEPT = 'e73b06d4-34e2-409b-a6a3-e593301c670c'; // «Abarrotes», sembrado con la tienda
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fresh = (): SupabaseClient => createClient(URL_!, KEY!, { auth: { persistSession: false, autoRefreshToken: false } });

async function waitFor(check: () => boolean | Promise<boolean>, ms = 15_000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return true;
    await sleep(150);
  }
  return false;
}

const must = async (p: PromiseLike<{ error: { message: string } | null }>, what: string): Promise<void> => {
  const { error } = await p;
  if (error) throw new Error(`${what}: ${error.message}`);
};

describe.skipIf(!URL_ || !KEY)('el celular contra Supabase local', () => {
  const at = new Date().toISOString();
  const today = businessDate();
  const ids = {
    rosa: randomUUID(), luis: randomUUID(), session: randomUUID(), sale: randomUUID(), line: randomUUID(), product: randomUUID(),
    ticket: randomUUID(), device: randomUUID(), event: randomUUID(),
  };
  let owner: SupabaseClient;
  let ownerEmail = '';
  const ownerPassword = 'contrasena-de-prueba-123';
  let storeId = '';
  let code = '';
  let luis: MonitorSource; // cajero: venta.verDelDia, caja.corte; sin reportes.ver
  let rosa: MonitorSource; // admin
  let luisClient: SupabaseClient;

  const userRow = (id: string, name: string, role: 'admin' | 'cajero', permissions: string[], extra: { active?: boolean } = {}) => ({
    store_id: storeId, id, name, role, permissions, active: extra.active ?? true, mobile_access: true, created_at: at, updated_at: at,
  });
  const syncUser = async (id: string, password?: string) => {
    const { error } = await owner.functions.invoke('sync-user', { body: { storeId, userId: id, ...(password ? { password } : {}) } });
    if (error) {
      const body: unknown = await (error as { context?: Response }).context?.json().catch(() => null);
      throw new Error(`sync-user: ${error.name} ${JSON.stringify(body)}`);
    }
  };

  beforeAll(async () => {
    owner = fresh();
    ownerEmail = `tienda-celular-${randomUUID().slice(0, 8)}@prueba.local`;
    const up = await owner.auth.signUp({ email: ownerEmail, password: ownerPassword });
    if (up.error) throw new Error(`signUp: ${up.error.name}`);
    if (!up.data.session) await owner.auth.signInWithPassword({ email: ownerEmail, password: ownerPassword });
    const created = await owner.rpc('create_store', { p_name: 'Tienda del celular' });
    if (created.error || typeof created.data !== 'string') throw new Error('create_store falló');
    storeId = created.data;
    const stores = await owner.from('stores').select('code').eq('id', storeId).limit(1);
    code = (stores.data?.[0] as { code: string }).code;

    // Lo que la caja ya sincronizó: usuarios, producto, una caja abierta con una venta de $50 (costo $30) y un latido.
    await must(owner.from('store_users').upsert([
      userRow(ids.rosa, 'Rosa Pérez', 'admin', []),
      userRow(ids.luis, 'Luis Gómez', 'cajero', ['venta.verDelDia', 'caja.corte']),
    ], { onConflict: 'store_id,id' }), 'store_users');
    await must(owner.from('products').upsert({
      store_id: storeId, id: ids.product, description: 'Sabritas 45 g', department_id: DEPT, unit: 'pieza', cost_cents: 1500, price_cents: 2500,
      wholesale_price_cents: null, min_stock: 0, active: true, barcodes: ['7501234'], created_at: at, updated_at: at,
    }, { onConflict: 'store_id,id' }), 'products');
    await must(owner.from('stock_movements').upsert({
      store_id: storeId, id: randomUUID(), product_id: ids.product, type: 'entrada', qty: 10, cost_cents: 1500, operator_id: ids.rosa, created_at: at,
    }, { onConflict: 'store_id,id', ignoreDuplicates: true }), 'stock');
    await must(owner.from('cash_sessions').upsert({
      store_id: storeId, id: ids.session, business_date: today, opened_at: at, opened_by: ids.rosa, opening_cents: 50000,
    }, { onConflict: 'store_id,id' }), 'cash_sessions');
    await must(owner.from('sales').upsert({
      store_id: storeId, id: ids.sale, folio: 1, device_id: ids.device, ticket_id: ids.ticket, business_date: today, cash_session_id: ids.session,
      operator_id: ids.rosa, total_cents: 5000, rounding_cents: 0, paid_cents: 5000, change_cents: 0, status: 'cobrada', created_at: at,
    }, { onConflict: 'store_id,id' }), 'sales');
    await must(owner.from('sale_lines').upsert({
      store_id: storeId, id: ids.line, sale_id: ids.sale, position: 1, ticket_line_id: randomUUID(), product_id: ids.product, code: '7501234',
      description: 'Sabritas 45 g', unit: 'pieza', price_mode: 'menudeo', unit_price_cents: 2500, qty: 2, discount_cents: 0, amount_cents: 5000,
      cost_cents: 1500, cost_total_cents: 3000,
    }, { onConflict: 'store_id,id', ignoreDuplicates: true }), 'sale_lines');
    await must(owner.from('ticket_events').upsert({
      store_id: storeId, id: ids.event, ticket_id: randomUUID(), line_id: randomUUID(), business_date: today, type: 'agregado', source: 'escaner',
      product_id: ids.product, description: 'Sabritas 45 g', code: '7501234', qty: 1, unit_price_cents: 2500, amount_cents: 2500, operator_id: ids.rosa, created_at: at,
    }, { onConflict: 'store_id,id', ignoreDuplicates: true }), 'ticket_events');
    await must(owner.from('devices').insert({ id: ids.device, store_id: storeId, name: 'Caja 1', last_seen_at: new Date().toISOString() }), 'devices');

    await syncUser(ids.rosa, PASSWORD);
    await syncUser(ids.luis, PASSWORD);

    luisClient = fresh();
    luis = createSupabaseSource(luisClient);
    rosa = createSupabaseSource(fresh());
  }, 90_000);

  afterAll(async () => { await luisClient?.removeAllChannels(); });

  it('LA CUENTA DE LA TIENDA NO PUEDE ENTRAR en el celular', async () => {
    // Con el flujo normal: el correo se arma con el usuario y el código; la cuenta de la tienda no tiene ese correo.
    const viaForm = createSupabaseSource(fresh());
    await expect(signIn(viaForm, { code, user: 'tienda', password: ownerPassword })).rejects.toMatchObject({ text: MESSAGES.badCredentials });

    // Aunque alguien lograra iniciar sesión con la cuenta de la tienda, el celular la rechaza y cierra la sesión.
    const direct = createSupabaseSource(fresh());
    expect((await direct.signIn(ownerEmail, ownerPassword)).failure).toBeNull();
    expect(await direct.currentUserId()).not.toBeNull();
    const rejected = await loadProfile(direct).then(() => null, (e: unknown) => e);
    expect(rejected).toBeInstanceOf(LoginError);
    expect((rejected as LoginError).text).toBe(MESSAGES.noAccess);
    expect(await direct.currentUserId()).toBeNull();
  });

  it('un usuario espejo inicia sesión con su código, usuario y contraseña', async () => {
    const profile = await signIn(luis, { code: code.toLowerCase(), user: 'luis gómez', password: PASSWORD });
    expect(profile).toMatchObject({ id: ids.luis, name: 'Luis Gómez', role: 'cajero', permissions: ['venta.verDelDia', 'caja.corte'] });
    expect(profile.store).toMatchObject({ id: storeId, code });
    expect(mobileEmail('luis gómez', code)).toBe(`luis.gomez.${code.toLowerCase()}@pos.invalid`);
    await expect(signIn(createSupabaseSource(fresh()), { code, user: 'Luis Gómez', password: 'otra-clave-123' })).rejects.toMatchObject({ text: MESSAGES.badCredentials });
  });

  it('ve la venta sincronizada: Hoy, detalle sin costo y el corte sin ganancia', async () => {
    const today_ = await loadToday(luis, Date.now());
    expect(today_).toMatchObject({ date: today, salesCount: 1, salesCents: 5000, refundsCount: 0, netCents: 5000 });

    const detail = await loadSaleDetail(luis, ids.sale);
    expect(detail?.sale).toMatchObject({ folio: 1, totalCents: 5000, status: 'cobrada' });
    expect(detail?.lines[0]).toMatchObject({ description: 'Sabritas 45 g', amount_cents: 5000, cost_cents: null, cost_total_cents: null });

    const cut = await loadOpenCut(luis, false);
    expect(cut?.cashSessionId).toBe(ids.session);
    expect(cut?.cut.expectedCents).toBe(55000);
    expect(cut?.cut.profitCents).toBeNull();
    expect(cut?.cut.departments).toBeNull();
  });

  it('el admin sí ve el costo, la ganancia, los departamentos y la bitácora; Luis no ve la bitácora', async () => {
    await signIn(rosa, { code, user: 'Rosa Pérez', password: PASSWORD });
    const detail = await loadSaleDetail(rosa, ids.sale);
    expect(detail?.lines[0]?.cost_total_cents).toBe(3000);
    const cut = await loadOpenCut(rosa, true);
    expect(cut?.cut.profitCents).toBe(2000);
    expect(cut?.cut.departments?.[0]).toMatchObject({ name: 'Abarrotes', amountCents: 5000 });

    const report = await loadBitacora(rosa, today, Date.now());
    expect(report.openTickets).toHaveLength(1);
    const hidden = await loadBitacora(luis, today, Date.now());
    expect(hidden.openTickets).toHaveLength(0);
    expect(hidden.rows).toHaveLength(0);
  });

  it('ve el latido de la caja', async () => {
    const devices = await luis.devices();
    expect(devices).toHaveLength(1);
    expect(cashLinkStatus(latestHeartbeat(devices), Date.now()).connected).toBe(true);
    expect(cashLinkStatus(latestHeartbeat(devices), Date.now() + 10 * 60_000).label).toMatch(/^Caja sin conexión desde hace 10 min$/);
  });

  it('una venta nueva llega por Realtime', async () => {
    let woke = 0;
    let connected = false;
    const off = luis.subscribe(['sales'], () => { woke += 1; }, (c) => { connected = c; });
    expect(await waitFor(() => connected)).toBe(true);
    // Tras un `db reset`, Realtime tarda en notar la tabla nueva de la publicación: se insiste con ventas distintas.
    let inserted = 0;
    for (let folio = 2; folio < 6 && woke === 0; folio += 1) {
      await must(owner.from('sales').upsert({
        store_id: storeId, id: randomUUID(), folio, device_id: ids.device, ticket_id: randomUUID(), business_date: today, cash_session_id: ids.session,
        operator_id: ids.rosa, total_cents: 1000, rounding_cents: 0, paid_cents: 1000, change_cents: 0, status: 'cobrada', created_at: new Date().toISOString(),
      }, { onConflict: 'store_id,id' }), `sale ${folio}`);
      inserted += 1;
      await waitFor(() => woke > 0, 4_000);
    }
    expect(woke).toBeGreaterThan(0);
    expect((await loadToday(luis, Date.now())).salesCount).toBe(1 + inserted);
    off();
  });

  it('manda una comanda con permiso: Luis no tiene venta.cobrar por configuración, pero es «siempre» del cajero', async () => {
    let woke = 0;
    let connected = false;
    const off = luis.subscribe(['store_commands'], () => { woke += 1; }, (c) => { connected = c; });
    expect(await waitFor(() => connected)).toBe(true);

    const sent = await sendCommand(luis, 'comanda.crear', { lines: [{ productId: ids.product, qty: 3 }], note: 'Para la mesa 2' });
    expect(sent.status).toBe('pendiente');
    expect((await luis.commandRow(sent.id))?.status).toBe('pendiente');

    // La «caja» (cuenta de la tienda) la aplica y escribe el resultado; el celular lo ve por Realtime.
    woke = 0;
    await must(owner.from('store_commands').update({
      status: 'aplicado', result: { message: 'Comanda recibida en la caja (ticket 4).', ticketNumber: 4 }, applied_at: new Date().toISOString(),
      resolved_by_device: ids.device, // una sola caja por tienda: la nube pide el equipo activo (ADR-017)
    }).eq('id', sent.id), 'resolver comando');
    expect(await waitFor(() => woke > 0)).toBe(true);
    const row = await luis.commandRow(sent.id);
    expect(row?.status).toBe('aplicado');
    expect(row?.result).toMatchObject({ ticketNumber: 4, message: 'Comanda recibida en la caja (ticket 4).' });
    off();

    // Reenviar con el mismo id no duplica.
    const again = await sendCommand(luis, 'comanda.crear', { lines: [{ productId: ids.product, qty: 3 }], note: 'Para la mesa 2' }, {}, sent.id);
    expect(again.id).toBe(sent.id);
    const { data } = await owner.from('store_commands').select('id').eq('id', sent.id);
    expect(data).toHaveLength(1);
  });

  it('sin el permiso, la nube lo rechaza con un mensaje en español', async () => {
    const e = await sendCommand(luis, 'comanda.cancelar', { commandId: randomUUID() }).then(() => null, (err: unknown) => err);
    expect(e).toMatchObject({ code: 'SIN_PERMISO', text: 'Tu usuario no tiene permiso para hacer esto.' });
  });

  it('un usuario desactivado ya no entra: «Tu usuario está desactivado»', async () => {
    await must(owner.from('store_users').upsert(userRow(ids.luis, 'Luis Gómez', 'cajero', ['venta.verDelDia', 'caja.corte'], { active: false }), { onConflict: 'store_id,id' }), 'desactivar');
    await syncUser(ids.luis);
    const e = await signIn(createSupabaseSource(fresh()), { code, user: 'Luis Gómez', password: PASSWORD }).then(() => null, (err: unknown) => err);
    expect(e).toBeInstanceOf(LoginError);
    expect((e as LoginError).text).toBe(MESSAGES.banned);
  });
});
