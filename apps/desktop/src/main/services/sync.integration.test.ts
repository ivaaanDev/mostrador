// Integración contra la Supabase LOCAL (CLI + podman o docker): conectar con la cuenta de la tienda, importar la
// muestra de inventario, vender, cobrar, devolver, cancelar y cerrar corte; vaciar la cola con el SyncService
// real y comprobar que cada tabla espejo tiene lo esperado y que una segunda pasada no duplica nada.
//
// Se salta sin SUPABASE_IT_URL y SUPABASE_IT_PUBLISHABLE_KEY. `npm run test:cloud` las exige (ver supabase/README.md).
// Solo usa la llave publicable y una cuenta nueva por corrida: nunca la llave secreta.

import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { count, eq, isNotNull, isNull } from 'drizzle-orm';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { MIRROR_TABLES, type MirrorEntity } from '@pos/core';
import type { CurrentOperator } from '@pos/contracts';
import { NullPrinter } from '../devices/printer';
import { operators, outbox, productBarcodes, products, sales } from '../db/schema';
import type { Logger } from '../log';
import { CashService } from './cash';
import { CatalogService } from './catalog';
import { CloudService, type Vault } from './cloud';
import { createSupabaseApi } from './cloud-supabase';
import { CorteService } from './corte';
import { ImportService } from './import';
import { InventoryService } from './inventory';
import { SalesService } from './sales';
import { createSettings } from './settings';
import { SyncService } from './sync';
import { createSupabaseTransport } from './sync-supabase';
import { openTestDb, seedOperator, type TestDb } from './test-db';
import { TicketService } from './ticket';
import { queueOperator } from './users';
import { VentasService } from './ventas';

const URL_ = process.env['SUPABASE_IT_URL'];
const KEY = process.env['SUPABASE_IT_PUBLISHABLE_KEY'];
const REQUIRED = process.env['SUPABASE_IT_REQUIRED'] === '1';
const FIXTURE = fileURLToPath(new URL('../../../../../packages/core/test/fixtures/muestra-inventario.tsv', import.meta.url));

if (REQUIRED && (!URL_ || !KEY)) throw new Error('Faltan SUPABASE_IT_URL y SUPABASE_IT_PUBLISHABLE_KEY (ver supabase/README.md).');

const vault: Vault = {
  isAvailable: () => true,
  encrypt: (text) => Buffer.from([...Buffer.from(text, 'utf8')].map((b) => b ^ 0x5a)).toString('base64'),
  decrypt: (b64) => Buffer.from([...Buffer.from(b64, 'base64')].map((b) => b ^ 0x5a)).toString('utf8'),
};
const quiet = { error: () => undefined, warn: () => undefined, info: () => undefined } as unknown as Logger;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!URL_ || !KEY)('sincronización contra Supabase local', () => {
  const email = `tienda-${randomUUID().slice(0, 8)}@prueba.local`;
  const password = 'contrasena-de-prueba-123';
  let t: TestDb;
  let cloud: CloudService;
  let sync: SyncService;
  let client: SupabaseClient;
  let storeId: string;
  let deviceId: string;

  beforeAll(async () => {
    // La cuenta de la tienda (el registro está abierto solo en la base local de pruebas).
    client = createClient(URL_!, KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    const signUp = await client.auth.signUp({ email, password });
    if (signUp.error) throw new Error(`signUp: ${signUp.error.name}`);
    if (!signUp.data.session) {
      const signedIn = await client.auth.signInWithPassword({ email, password });
      if (signedIn.error) throw new Error(`signIn: ${signedIn.error.name}`);
    }

    t = openTestDb();
    deviceId = randomUUID();
    const settings = createSettings(t.db);
    settings.set('store_name', 'Tienda de integración');
    settings.set('device_id', deviceId);
    settings.set('mode', 'local');

    // Conectar con el CloudService real (crea la tienda, registra el equipo, guarda el token cifrado).
    cloud = new CloudService({
      settings, audit: t.audit, api: createSupabaseApi(URL_!, KEY!), vault, log: quiet,
      currentOperatorId: () => null, deviceName: () => 'Caja de integración',
    });
    await cloud.connect(email, password);
    storeId = cloud.session()!.storeId;

    // ---- el recorrido de la caja ----
    let clock = Date.parse('2026-11-24T18:00:00Z');
    const mary = await seedOperator(t.db, { name: 'Mary', role: 'admin' });
    const op: CurrentOperator = { id: mary.id, name: mary.name, role: 'admin', permissions: [], mustChangePassword: false };
    const session = { current: () => op };
    const cash = new CashService(t.db, t.audit, () => undefined, () => clock);
    const catalog = new CatalogService(t.db, t.audit, session, () => clock);
    const inventory = new InventoryService(t.db, t.audit, session, catalog, () => clock);
    const tickets = new TicketService(t.db, t.audit, session, cash, () => undefined, () => clock);
    const salesSvc = new SalesService(t.db, t.audit, session, cash, tickets, new NullPrinter(), () => deviceId, () => undefined, () => clock);
    const corte = new CorteService(t.db, t.audit, session, cash, tickets, new NullPrinter(), () => clock);
    const ventas = new VentasService(t.db, t.audit, session, cash, corte, new NullPrinter(), () => deviceId, () => clock);

    queueOperator(t.db, t.db.select().from(operators).where(eq(operators.id, mary.id)).get()!);

    // Importar la muestra de inventario (22 renglones, Latin-1).
    const importer = new ImportService(t.db, catalog, t.audit, session);
    const path = join(t.root, 'muestra.tsv');
    writeFileSync(path, readFileSync(FIXTURE));
    const fileId = importer.register(path).fileId;
    importer.preview(fileId);
    importer.apply(fileId);

    const department = catalog.createDepartment('Mascotas');
    const croquetas = catalog.create({
      description: 'Croquetas 1 kg', departmentId: department.id, unit: 'pieza', costCents: 5000, priceCents: 8000,
      wholesalePriceCents: 7500, minStock: 2, barcodes: ['7701', '7702'],
    });
    const collar = catalog.create({
      description: 'Collar', departmentId: department.id, unit: 'pieza', costCents: null, priceCents: 3000,
      wholesalePriceCents: null, minStock: 0, barcodes: ['7703'],
    });
    inventory.addStock({ movementId: randomUUID(), productId: croquetas.product.id, qty: 20, costCents: 5200 });
    inventory.addStock({ movementId: randomUUID(), productId: collar.product.id, qty: 10, costCents: null });
    inventory.countAdjust({ movementId: randomUUID(), productId: collar.product.id, countedQty: 8, reason: 'Conteo de prueba' });

    cash.open(50_000, mary.id);
    tickets.addBarcode('7701', 'escaner', 2);
    tickets.addBarcode('9999999', 'escaner');
    tickets.addBarcode('7703', 'teclado');
    const lines = tickets.get().active.lines;
    tickets.toggleWholesale(lines.find((l) => l.description === 'Croquetas 1 kg')!.id);
    tickets.removeLine(lines.find((l) => l.description === 'Collar')!.id);
    const sale = await salesSvc.charge({ ticketId: tickets.get().active.id, saleId: randomUUID(), paidCents: 20_000, notes: 'nota', print: false });
    tickets.addBarcode('7703', 'escaner');
    tickets.deleteActive();
    tickets.addBarcode('7703', 'escaner');
    const sale2 = await salesSvc.charge({ ticketId: tickets.get().active.id, saleId: randomUUID(), paidCents: 3000, notes: null, print: false });
    const detail = ventas.detail(sale.saleId);
    ventas.devolver({ saleId: sale.saleId, refundId: randomUUID(), reason: 'Bolsa rota', lines: [{ saleLineId: detail.lines[0]!.id, qty: 1 }] });
    ventas.cancelar({ saleId: sale2.saleId, refundId: randomUUID(), reason: 'Error de captura' });
    corte.entrada({ movementId: randomUUID(), amountCents: 1000, reason: 'Cambio' });
    corte.salida({ movementId: randomUUID(), amountCents: 500, reason: 'Agua' });
    clock += 60_000;
    await corte.close(60_000, false);

    sync = new SyncService({
      db: t.db, sqlite: t.sqlite, settings, cloud, transport: createSupabaseTransport(URL_!, KEY!), audit: t.audit, log: quiet,
      emit: () => undefined, currentOperatorId: () => null,
    });
  }, 60_000);

  afterAll(() => { sync?.stop(); t?.cleanup(); });

  /** Espera a que la cola quede vacía (con lotes chicos hay varias vueltas). */
  async function drain(): Promise<void> {
    for (let i = 0; i < 150; i += 1) {
      await sync.flush();
      const { pending } = sync.status();
      if (pending === 0) { await sleep(300); if (sync.status().pending === 0) return; }
      await sleep(200);
    }
    throw new Error(`La cola no se vació: ${JSON.stringify(sync.status())}`);
  }

  async function cloudIds(table: string): Promise<string[]> {
    // product_barcodes no tiene `id`: su llave es (producto, código).
    const { data, error } = await client.from(table).select('*').eq('store_id', storeId).range(0, 9_999);
    if (error) throw new Error(`${table}: ${error.code}`);
    return (data as Record<string, string>[]).map((r) => (table === 'product_barcodes' ? `${r['product_id']}|${r['code']}` : r['id']!)).sort();
  }
  const localIds = (entity: string): string[] =>
    [...new Set(t.db.select({ id: outbox.entityId }).from(outbox).where(eq(outbox.entity, entity)).all().map((r) => r.id))].sort();

  async function snapshotCounts(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const table of [...Object.values(MIRROR_TABLES), 'product_barcodes']) out[table] = (await cloudIds(table)).length;
    return out;
  }

  it('vacía la cola: cada tabla espejo tiene las filas de la caja', async () => {
    const queued = t.db.select({ n: count() }).from(outbox).get()!.n;
    expect(queued).toBeGreaterThan(50);

    sync.start();
    await drain();

    expect(sync.stuck()).toEqual([]);
    expect(sync.status()).toMatchObject({ state: 'al_dia', pending: 0, stuck: 0 });
    expect(t.db.select({ n: count() }).from(outbox).where(isNull(outbox.sentAt)).get()!.n).toBe(0);
    expect(t.db.select({ n: count() }).from(outbox).where(isNotNull(outbox.lastError)).get()!.n).toBe(0);

    for (const entity of Object.keys(MIRROR_TABLES) as MirrorEntity[]) {
      const table = MIRROR_TABLES[entity];
      const want = localIds(entity);
      const got = await cloudIds(table);
      expect(want.length, `${entity} tiene filas en la prueba`).toBeGreaterThan(0);
      // Los 10 departamentos fijos los siembra la nube al crear la tienda; la caja solo manda los que agrega.
      if (entity === 'departments') expect(got).toEqual(expect.arrayContaining(want));
      else expect(got, table).toEqual(want);
    }
    expect((await cloudIds('departments')).length).toBe(10 + localIds('departments').length);
  }, 120_000);

  it('los datos llegan completos: producto, venta cancelada y corte cerrado', async () => {
    const local = t.db.select().from(products).where(eq(products.description, 'Croquetas 1 kg')).get()!;
    const { data: p } = await client.from('products').select('*').eq('store_id', storeId).eq('id', local.id).single();
    expect(p).toMatchObject({ description: 'Croquetas 1 kg', price_cents: 8000, cost_cents: 5200, barcodes: ['7701', '7702'] });

    const codes = (await cloudIds('product_barcodes')).length;
    expect(codes).toBe(t.db.select({ n: count() }).from(productBarcodes).get()!.n);

    const localSales = t.db.select().from(sales).all();
    const { data: s } = await client.from('sales').select('id, status, total_cents').eq('store_id', storeId);
    expect((s as { id: string; status: string; total_cents: number }[]).map((r) => [r.id, r.status, r.total_cents]).sort())
      .toEqual(localSales.map((r) => [r.id, r.status, r.totalCents]).sort());
    expect(localSales.map((r) => r.status).sort()).toEqual(['cancelada', 'cobrada']);

    const { data: c } = await client.from('cash_sessions').select('closed_at, expected_cents').eq('store_id', storeId);
    expect((c as { closed_at: string | null }[]).every((r) => r.closed_at !== null)).toBe(true);
  }, 60_000);

  it('el latido deja la hora del servidor en devices.last_seen_at', async () => {
    const { data } = await client.from('devices').select('last_seen_at, revoked_at').eq('id', deviceId).single();
    expect(data).toMatchObject({ revoked_at: null });
    expect((data as { last_seen_at: string | null }).last_seen_at).not.toBeNull();
  });

  it('una segunda pasada con todo «sin enviar» no duplica ni atora nada', async () => {
    const before = await snapshotCounts();
    t.db.update(outbox).set({ sentAt: null, lastError: null }).run();
    expect(sync.status().pending).toBeGreaterThan(50);

    await drain();

    expect(sync.status()).toMatchObject({ state: 'al_dia', pending: 0, stuck: 0 });
    expect(await snapshotCounts()).toEqual(before);
  }, 120_000);

  it('la cuenta de la tienda no puede borrar ni editar lo ya enviado de solo agregar', async () => {
    const del = await client.from('stock_movements').delete().eq('store_id', storeId).select();
    expect(del.error !== null || (del.data ?? []).length === 0).toBe(true);
  });
});
