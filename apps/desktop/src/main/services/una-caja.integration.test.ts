// Integración contra la Supabase LOCAL (con Realtime y la Edge Function `sync-user` servida): una sola caja por tienda
// (ADR-017). Dos cajas, A y B, con la MISMA cuenta de la tienda y cada una con su base y su `device_id`.
//
//   · A se conecta y procesa una comanda del celular.
//   · B intenta conectarse: la nube dice que ya hay otra caja (`OTRA_CAJA`). B reemplaza a A.
//   · La comanda siguiente SOLO la aplica B. A queda en «Reconecta la nube» y no aplica ni marca nada.
//
// Se salta sin SUPABASE_IT_URL y SUPABASE_IT_PUBLISHABLE_KEY (`npm run test:cloud` las exige). Solo usa la llave publicable.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { mobileEmail } from '@pos/core';
import type { CurrentOperator } from '@pos/contracts';
import { appliedCommands, drafts, operators, productBarcodes, products } from '../db/schema';
import type { Logger } from '../log';
import { CashService } from './cash';
import { CloudService, type Vault } from './cloud';
import { createSupabaseApi } from './cloud-supabase';
import { CommandsService } from './commands';
import { createSupabaseCommandsTransport } from './commands-supabase';
import { CorteService } from './corte';
import { MobileUsersService } from './mobile-users';
import { createSupabaseMobileTransport } from './mobile-users-supabase';
import { createSettings } from './settings';
import { SyncService } from './sync';
import { createSupabaseTransport } from './sync-supabase';
import { openTestDb, seedOperator, seedProduct, type TestDb } from './test-db';
import { TicketService } from './ticket';
import { queueOperator, UsersService } from './users';

const URL_ = process.env['SUPABASE_IT_URL'];
const KEY = process.env['SUPABASE_IT_PUBLISHABLE_KEY'];
const REQUIRED = process.env['SUPABASE_IT_REQUIRED'] === '1';
if (REQUIRED && (!URL_ || !KEY)) throw new Error('Faltan SUPABASE_IT_URL y SUPABASE_IT_PUBLISHABLE_KEY (ver supabase/README.md).');

const SECRET = 'clave-del-celular-de-rosa-7';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const quiet = { error: () => undefined, warn: () => undefined, info: () => undefined } as unknown as Logger;
const vault: Vault = {
  isAvailable: () => true,
  encrypt: (text) => Buffer.from([...Buffer.from(text, 'utf8')].map((b) => b ^ 0x5a)).toString('base64'),
  decrypt: (b64) => Buffer.from([...Buffer.from(b64, 'base64')].map((b) => b ^ 0x5a)).toString('utf8'),
};
const fresh = () => createClient(URL_!, KEY!, { auth: { persistSession: false, autoRefreshToken: false } });

async function waitFor(check: () => boolean | Promise<boolean>, ms = 15_000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return true;
    await sleep(150);
  }
  return false;
}

interface Box {
  readonly t: TestDb;
  readonly deviceId: string;
  readonly cloud: CloudService;
  readonly sync: SyncService;
  readonly commands: CommandsService;
  readonly cash: CashService;
}

describe.skipIf(!URL_ || !KEY)('una sola caja por tienda contra Supabase local', () => {
  let a: Box;
  let b: Box;
  let ownerEmail = '';
  const ownerPassword = 'contrasena-de-prueba-123';
  let rosa: SupabaseClient;
  let rosaId = '';
  let productId = '';
  let mobile: MobileUsersService;

  /** Una caja con su base, su equipo y sus servicios reales. Todavía NO se conecta. */
  function makeBox(name: string): Box {
    const t = openTestDb();
    const settings = createSettings(t.db);
    settings.set('store_name', 'Tienda de una caja');
    const deviceId = randomUUID();
    settings.set('device_id', deviceId);
    settings.set('mode', 'local');
    let syncRef: SyncService | null = null;
    let commandsRef: CommandsService | null = null;
    const cloud = new CloudService({
      settings, audit: t.audit, api: createSupabaseApi(URL_!, KEY!), vault, log: quiet,
      currentOperatorId: () => null, deviceName: () => name,
      needsReconnect: () => syncRef?.needsReconnect() ?? false,
      onChange: () => { syncRef?.start(); commandsRef?.start(); },
      releaseDevice: () => syncRef?.releaseDevice() ?? Promise.resolve(false),
    });
    const sync = new SyncService({
      db: t.db, sqlite: t.sqlite, settings, cloud, transport: createSupabaseTransport(URL_!, KEY!), audit: t.audit,
      log: quiet, emit: () => undefined, currentOperatorId: () => null,
      onAccessToken: (token) => commandsRef?.setToken(token),
    });
    syncRef = sync;
    const admin = { id: randomUUID(), name: 'Mary', role: 'admin', permissions: [], mustChangePassword: false } as CurrentOperator;
    const session = { current: () => admin, refresh: () => undefined };
    const cash = new CashService(t.db, t.audit, () => undefined);
    const tickets = new TicketService(t.db, t.audit, session, cash, () => undefined);
    const corte = new CorteService(t.db, t.audit, session, cash, tickets, { configured: false, printSale: async () => undefined, printCashCut: async () => undefined });
    const commands = new CommandsService({
      db: t.db, audit: t.audit, cloud, log: quiet,
      withToken: (fn) => sync.withAccessToken(fn),
      deviceId: () => settings.get('device_id'),
      checkDevice: () => sync.checkDevice(),
      blocked: () => sync.blocked(),
      transport: createSupabaseCommandsTransport(URL_!, KEY!),
      tickets, corte, cash,
      emitTickets: () => undefined, notice: () => undefined,
      pollEveryMs: 600_000,
    });
    commandsRef = commands;
    return { t, deviceId, cloud, sync, commands, cash };
  }

  const submit = (kind: string, payload: unknown, id: string = randomUUID()) =>
    rosa.rpc('submit_command', { p_id: id, p_kind: kind, p_payload: payload }).then((res) => ({ id, ...res }));
  const status = async (id: string): Promise<string | undefined> =>
    ((await rosa.from('store_commands').select('status').eq('id', id).limit(1)).data?.[0] as { status: string } | undefined)?.status;
  const hasTicket = (box: Box, id: string) => box.t.db.select().from(drafts).where(eq(drafts.id, id)).get() !== undefined;
  const applied = (box: Box, id: string) => box.t.db.select().from(appliedCommands).where(eq(appliedCommands.id, id)).get();

  beforeAll(async () => {
    a = makeBox('Caja A');
    b = makeBox('Caja B');

    ownerEmail = `una-caja-${randomUUID().slice(0, 8)}@prueba.local`;
    const up = await fresh().auth.signUp({ email: ownerEmail, password: ownerPassword });
    if (up.error) throw new Error(`signUp: ${up.error.name}`);
    await a.cloud.connect(ownerEmail, ownerPassword);

    // Rosa, usuaria del celular: se crea en la caja A (con `sync-user`) y su fila llega a la nube.
    mobile = new MobileUsersService({
      db: a.t.db, audit: a.t.audit, cloud: a.cloud, log: quiet,
      withToken: (fn) => a.sync.withAccessToken(fn),
      transport: createSupabaseMobileTransport(URL_!, KEY!),
    });
    await mobile.ensureStoreCode();
    const adminRow = await seedOperator(a.t.db, { name: 'Mary', role: 'admin' });
    const adminOp: CurrentOperator = { id: adminRow.id, name: 'Mary', role: 'admin', permissions: [], mustChangePassword: false };
    queueOperator(a.t.db, a.t.db.select().from(operators).where(eq(operators.id, adminRow.id)).get()!);
    const users = new UsersService(a.t.db, a.t.audit, { current: () => adminOp, refresh: () => undefined }, Date.now, mobile);
    const rosaUser = await users.create({ name: 'Rosa Celular', role: 'cajero', password: 'clave-de-rosa-1', permissions: ['caja.entrada', 'venta.eliminarTicket'] });
    rosaId = rosaUser.id;
    await users.setMobileAccess(rosaId, true, SECRET);

    // Las dos cajas conocen a Rosa y el producto con los mismos ids (la tienda tiene un solo catálogo).
    const sabritas = seedProduct(a.t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 50 });
    productId = sabritas.id;
    b.t.db.insert(products).values(sabritas).run();
    for (const code of a.t.db.select().from(productBarcodes).where(eq(productBarcodes.productId, productId)).all()) {
      b.t.db.insert(productBarcodes).values(code).run();
    }
    b.t.db.insert(operators).values(a.t.db.select().from(operators).where(eq(operators.id, rosaId)).get()!).run();
    a.cash.open(50_000, adminRow.id);
    const bAdmin = await seedOperator(b.t.db, { name: 'Mary B', role: 'admin' });
    b.cash.open(50_000, bAdmin.id);

    a.sync.start();
    a.commands.start();
    if (!(await waitFor(() => a.sync.status().pending === 0 && a.sync.status().state === 'al_dia', 30_000))) {
      throw new Error('La cola de A no se vació');
    }
    const login = await fresh().auth.signInWithPassword({ email: mobileEmail('Rosa Celular', a.cloud.session()!.storeCode!)!, password: SECRET });
    if (login.error || !login.data.session) throw new Error('Rosa no pudo entrar al celular');
    rosa = createClient(URL_!, KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${login.data.session.access_token}` } },
    });
  }, 120_000);

  afterAll(() => {
    for (const box of [a, b]) {
      box?.commands.stop();
      box?.sync.stop();
      box?.t.cleanup();
    }
  });

  it('A procesa una comanda y la marca con su equipo', async () => {
    const first = await submit('comanda.crear', { lines: [{ productId, qty: 1 }] });
    expect(first.error).toBeNull();
    await a.commands.poll();
    expect(await waitFor(async () => (await status(first.id)) === 'aplicado')).toBe(true);
    expect(hasTicket(a, first.id)).toBe(true);
    expect(hasTicket(b, first.id)).toBe(false);
  });

  it('B no puede conectarse mientras A está activa: OTRA_CAJA con el último latido; no guarda nada', async () => {
    await a.sync.checkDevice(); // late: A tiene un último latido reciente
    await expect(b.cloud.connect(ownerEmail, ownerPassword)).rejects.toMatchObject({
      code: 'OTRA_CAJA', message: expect.stringMatching(/^Esta tienda ya tiene otra caja conectada \(último latido hace menos de 1 min\)\.$/),
    });
    expect(b.cloud.session()).toBeNull();
    // A sigue activa.
    await expect(a.sync.checkDevice()).resolves.toBe('activo');
  });

  it('B reemplaza a A; la comanda siguiente solo la aplica B y A queda en «Reconecta la nube»', async () => {
    await expect(b.cloud.connect(ownerEmail, ownerPassword, { replace: true })).resolves.toMatchObject({ connected: true });
    expect(b.cloud.session()).not.toBeNull();
    b.commands.start();

    const second = await submit('comanda.crear', { lines: [{ productId, qty: 2 }] });
    expect(second.error).toBeNull();

    // A todavía no se ha enterado (hasta 60 s sin latido): lo intenta y la revisión previa la detiene.
    await a.commands.poll();
    expect(hasTicket(a, second.id)).toBe(false);
    expect(applied(a, second.id)).toBeUndefined();
    expect(a.sync.status().state).toBe('reconectar');
    expect(a.sync.blocked()).toBe(true);

    await b.commands.poll();
    expect(await waitFor(async () => (await status(second.id)) === 'aplicado')).toBe(true);
    expect(hasTicket(b, second.id)).toBe(true);
    expect(hasTicket(a, second.id)).toBe(false);

    // Otra pasada de A no cambia nada: no aplica, no marca.
    await a.commands.poll();
    await a.commands.reportPending();
    expect(applied(a, second.id)).toBeUndefined();
  }, 60_000);

  it('el candado de la nube: aunque A insista, no puede marcar un comando', async () => {
    const third = await submit('comanda.crear', { lines: [{ productId, qty: 1 }] });
    expect(third.error).toBeNull();
    // Se usa el transporte de A directo, sin las revisiones previas: solo queda el candado de la base.
    const token = await a.sync.withAccessToken(async (t) => t).catch(() => null);
    expect(token).toBeNull(); // A está en «Reconecta la nube»: ni siquiera le dan un token
    expect(await status(third.id)).toBe('pendiente');
    await b.commands.poll();
    expect(await waitFor(async () => (await status(third.id)) === 'aplicado')).toBe(true);
  }, 60_000);

  it('desconectar con internet libera el lugar: otra caja se conecta sin reemplazar a nadie', async () => {
    await b.cloud.disconnect();
    expect(b.cloud.session()).toBeNull();
    // A se reconecta sin pedir reemplazo, porque B liberó su lugar.
    await expect(a.cloud.connect(ownerEmail, ownerPassword)).resolves.toMatchObject({ connected: true });
    await expect(a.sync.checkDevice()).resolves.toBe('activo');
  }, 60_000);
});
