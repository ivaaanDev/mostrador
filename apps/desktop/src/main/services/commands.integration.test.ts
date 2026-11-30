// Integración contra la Supabase LOCAL (con Realtime y la Edge Function `sync-user` servida): un usuario del celular
// (el espejo de la E3) manda cada tipo de comando con `submit_command`, la caja los trae y los aplica con los servicios
// reales, y el celular ve el estado y el resultado. Dos casos entran por Realtime, sin consulta manual.
//
// Se salta sin SUPABASE_IT_URL y SUPABASE_IT_PUBLISHABLE_KEY (`npm run test:cloud` las exige). Solo usa la llave publicable.
// Sin la caja de la tienda de otro, sin llave secreta: cada prueba crea su propia tienda.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { mobileEmail } from '@pos/core';
import type { CurrentOperator, TicketState } from '@pos/contracts';
import { appliedCommands, cashMovements, cashSessions, drafts, operators, ticketEvents } from '../db/schema';
import type { Logger } from '../log';
import { CashService } from './cash';
import { CloudService, type Vault } from './cloud';
import { createSupabaseApi } from './cloud-supabase';
import { CommandsService, type CommandsTransport } from './commands';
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

interface CommandRow { id: string; status: string; result: { message: string; ticketNumber?: number; differenceCents?: number } | null; applied_at: string | null }

describe.skipIf(!URL_ || !KEY)('comandos del celular contra Supabase local', () => {
  let t: TestDb;
  let ticketsService: TicketService;
  let cash: CashService;
  let corte: CorteService;
  let commands: CommandsService;
  let sync: SyncService;
  let cloud: CloudService;
  let mobile: MobileUsersService;
  let subscribed = false;
  let ownerEmail = '';
  let ownerPassword = '';
  let rosa: SupabaseClient; // el celular de Rosa
  let rosaId = '';
  let sessionId = '';
  let sabritas = '';
  let queso = '';
  let emitted: TicketState[] = [];
  let notices: string[] = [];

  const submit = (kind: string, payload: unknown, id: string = randomUUID()) =>
    rosa.rpc('submit_command', { p_id: id, p_kind: kind, p_payload: payload }).then((res) => ({ id, ...res }));
  const row = async (id: string): Promise<CommandRow | undefined> =>
    ((await rosa.from('store_commands').select('id, status, result, applied_at').eq('id', id).limit(1)).data?.[0]) as CommandRow | undefined;
  const settled = async (id: string): Promise<CommandRow> => {
    expect(await waitFor(async () => (await row(id))?.status !== 'pendiente')).toBe(true);
    return (await row(id))!;
  };

  beforeAll(async () => {
    t = openTestDb();
    const settings = createSettings(t.db);
    settings.set('store_name', 'Tienda de comandos');
    settings.set('device_id', randomUUID());
    settings.set('mode', 'local');
    cloud = new CloudService({
      settings, audit: t.audit, api: createSupabaseApi(URL_!, KEY!), vault, log: quiet,
      currentOperatorId: () => null, deviceName: () => 'Caja de integración',
    });
    ownerEmail = `caja-${randomUUID().slice(0, 8)}@prueba.local`;
    ownerPassword = 'contrasena-de-prueba-123';
    const up = await fresh().auth.signUp({ email: ownerEmail, password: ownerPassword });
    if (up.error) throw new Error(`signUp: ${up.error.name}`);
    await cloud.connect(ownerEmail, ownerPassword);

    sync = new SyncService({
      db: t.db, sqlite: t.sqlite, settings, cloud, transport: createSupabaseTransport(URL_!, KEY!), audit: t.audit,
      log: quiet, emit: () => undefined, currentOperatorId: () => null,
      afterPass: async () => { await mobile.retryPending(); },
      onAccessToken: (token) => commands?.setToken(token),
    });
    mobile = new MobileUsersService({
      db: t.db, audit: t.audit, cloud, log: quiet,
      withToken: (fn) => sync.withAccessToken(fn),
      transport: createSupabaseMobileTransport(URL_!, KEY!),
    });
    await mobile.ensureStoreCode();

    const admin = await seedOperator(t.db, { name: 'Mary', role: 'admin' });
    const adminOp: CurrentOperator = { id: admin.id, name: 'Mary', role: 'admin', permissions: [], mustChangePassword: false };
    queueOperator(t.db, t.db.select().from(operators).where(eq(operators.id, admin.id)).get()!);
    const session = { current: () => adminOp, refresh: () => undefined };
    const users = new UsersService(t.db, t.audit, session, Date.now, mobile);
    const rosaUser = await users.create({
      name: 'Rosa Celular', role: 'cajero', password: 'clave-de-rosa-1',
      permissions: ['caja.entrada', 'caja.salida', 'caja.corte', 'venta.eliminarTicket'],
    });
    rosaId = rosaUser.id;
    await users.setMobileAccess(rosaId, true, SECRET);

    cash = new CashService(t.db, t.audit, () => undefined);
    ticketsService = new TicketService(t.db, t.audit, session, cash, () => undefined);
    corte = new CorteService(t.db, t.audit, session, cash, ticketsService, { configured: false, printSale: async () => undefined, printCashCut: async () => undefined });
    sabritas = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, costCents: 1000, stockQty: 50 }).id;
    queso = seedProduct(t.db, { description: 'Queso fresco', barcodes: ['7502'], priceCents: 12_000, unit: 'granel', stockQty: 10_000 }).id;
    cash.open(50_000, admin.id);
    sessionId = cash.openSessionId()!;

    // Vacía `outbox` (usuarios, caja abierta) para que la nube conozca todo lo anterior. `flush()` regresa de inmediato si
    // `start()` ya lanzó una pasada, así que se espera a que la cola quede vacía (no solo a que regrese la llamada).
    sync.start();
    await sync.flush();
    if (!(await waitFor(() => sync.status().pending === 0 && sync.status().state === 'al_dia', 30_000))) {
      throw new Error('La cola de envío no se vació');
    }

    // El celular de Rosa: el usuario espejo que creó `sync-user` entra con su correo sintético.
    const login = await fresh().auth.signInWithPassword({ email: mobileEmail('Rosa Celular', cloud.session()!.storeCode!)!, password: SECRET });
    if (login.error || !login.data.session) throw new Error('Rosa no pudo entrar al celular');
    rosa = createClient(URL_!, KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${login.data.session.access_token}` } },
    });
    // Rosa ya cuenta para la nube: su fila de `store_users` está activa y con acceso al celular (si no, no la podría leer).
    if (!(await waitFor(async () => ((await rosa.from('store_users').select('id').eq('id', rosaId)).data ?? []).length === 1, 20_000))) {
      throw new Error('La nube todavía no reconoce a Rosa como usuaria del celular');
    }

    // El servicio real, con Realtime real. Solo el INSERT y el (re)conectar lo despiertan: la consulta de respaldo va muy espaciada.
    const real = createSupabaseCommandsTransport(URL_!, KEY!);
    const spy: CommandsTransport = {
      fetchPending: (...a) => real.fetchPending(...a),
      report: (...a) => real.report(...a),
      subscribe: (input) => real.subscribe({ ...input, onStatus: (s) => { if (s === 'subscribed') subscribed = true; input.onStatus(s); } }),
    };
    commands = new CommandsService({
      db: t.db, audit: t.audit, cloud, log: quiet,
      withToken: (fn) => sync.withAccessToken(fn),
      deviceId: () => settings.get('device_id'),
      checkDevice: () => sync.checkDevice(),
      blocked: () => sync.blocked(),
      transport: spy, tickets: ticketsService, corte, cash,
      emitTickets: (s) => { emitted.push(s); },
      notice: (m) => { notices.push(m); },
      pollEveryMs: 600_000,
    });
  }, 120_000);

  afterAll(() => {
    commands?.stop();
    sync?.stop();
    t?.cleanup();
  });

  it('el celular no puede insertar directo ni marcar «aplicado»', async () => {
    const id = randomUUID();
    const direct = await rosa.from('store_commands').insert({ id, store_id: cloud.session()!.storeId, kind: 'caja.cerrar', payload: {}, created_by: rosaId });
    expect(direct.error).not.toBeNull();

    const sent = await submit('caja.entrada', { cashSessionId: sessionId, amountCents: 100, reason: 'prueba de permisos' });
    expect(sent.error).toBeNull();
    const patch = await rosa.from('store_commands').update({ status: 'aplicado', result: { message: 'listo' }, applied_at: new Date().toISOString() }).eq('id', sent.id).select('id');
    expect(patch.data ?? []).toHaveLength(0);
    expect((await row(sent.id))!.status).toBe('pendiente');
    // Se deja para que la caja la aplique con los demás.
    await commands.poll().catch(() => undefined);
  });

  it('errores de la RPC con código fijo: formato, permiso, id ocupado', async () => {
    const bad = await submit('caja.entrada', { cashSessionId: sessionId, amountCents: 0, reason: 'x' });
    expect(bad.error?.message).toBe('FORMATO');
    const noPerm = await submit('comanda.crear', { lines: [{ productId: sabritas, qty: 1 }], extra: 1 });
    expect(noPerm.error?.message).toBe('FORMATO');
    const ok = await submit('caja.entrada', { cashSessionId: sessionId, amountCents: 100, reason: 'a' });
    expect(ok.error).toBeNull();
    const again = await submit('caja.entrada', { cashSessionId: sessionId, amountCents: 100, reason: 'a' }, ok.id);
    expect(again.error).toBeNull();
    expect((again.data as { id: string }).id).toBe(ok.id);
    const clash = await submit('caja.salida', { cashSessionId: sessionId, amountCents: 100, reason: 'a' }, ok.id);
    expect(clash.error?.message).toBe('ID_OCUPADO');
  });

  it('Realtime calentado: un comando nuevo llega solo, sin consulta manual', async () => {
    commands.start();
    expect(await waitFor(() => subscribed, 20_000)).toBe(true);
    await commands.poll(); // lo que mandaron las pruebas anteriores
    // `SUBSCRIBED` llega antes de que el servidor de Realtime esté recibiendo cambios de la base (pasa en una pila recién
    // levantada, como la del CI). Se manda un comando de calentamiento hasta que uno llegue por Realtime. La consulta de
    // respaldo está espaciada a 10 minutos, así que nada de esto lo atiende ella.
    let attempts = 0;
    let woke = false;
    while (!woke && attempts < 12) {
      attempts += 1;
      const ping = await submit('caja.entrada', { cashSessionId: sessionId, amountCents: 1, reason: 'calentamiento' });
      expect(ping.error).toBeNull();
      woke = await waitFor(async () => (await row(ping.id))?.status === 'aplicado', 4_000);
    }
    expect(woke).toBe(true);
  }, 90_000);

  it('cada tipo: el celular lo manda, la caja lo aplica y el celular ve el estado y el resultado', async () => {
    ticketsService.addBarcode('7501', 'escaner'); // la caja está atendiendo a alguien
    const activeBefore = ticketsService.get().active.id;
    emitted = []; notices = [];

    // comanda.crear — entra por Realtime, sin consulta manual.
    const crear = await submit('comanda.crear', { lines: [{ productId: sabritas, qty: 2 }, { productId: queso, grams: 500 }], note: 'Pasa por ella a las 5' });
    expect(crear.error).toBeNull();
    const made = await settled(crear.id);
    expect(made).toMatchObject({ status: 'aplicado', result: { message: expect.stringContaining('Comanda recibida') } });
    expect(typeof made.result!.ticketNumber).toBe('number');
    expect(made.applied_at).not.toBeNull();
    expect(ticketsService.get().active.id).toBe(activeBefore);
    const ticket = t.db.select().from(drafts).where(eq(drafts.id, crear.id)).get()!;
    expect(ticket.data.origin).toMatchObject({ operatorName: 'Rosa Celular', note: 'Pasa por ella a las 5' });
    expect(t.db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, crear.id)).all().every((e) => e.source === 'celular' && e.operatorId === rosaId)).toBe(true);
    expect(notices).toContain('Comanda nueva de Rosa Celular (2 artículos)');
    expect(emitted.length).toBeGreaterThan(0);

    // caja.entrada y caja.salida
    const entrada = await submit('caja.entrada', { cashSessionId: sessionId, amountCents: 10_000, reason: 'cambio del banco' });
    expect(await settled(entrada.id)).toMatchObject({ status: 'aplicado', result: { message: 'Entrada de $100.00 registrada en la caja.' } });
    expect(t.db.select().from(cashMovements).where(eq(cashMovements.id, entrada.id)).get()).toMatchObject({ type: 'entrada', amountCents: 10_000, operatorId: rosaId });

    const salida = await submit('caja.salida', { cashSessionId: sessionId, amountCents: 2_500, reason: 'gas' });
    expect(await settled(salida.id)).toMatchObject({ status: 'aplicado' });

    // Rechazos con su mensaje en español, visible para el celular.
    const grande = await submit('caja.salida', { cashSessionId: sessionId, amountCents: 99_999_999, reason: 'demasiado' });
    const rejected = await settled(grande.id);
    expect(rejected.status).toBe('rechazado');
    expect(rejected.result!.message.length).toBeGreaterThan(5);
    const otraCaja = await submit('caja.entrada', { cashSessionId: randomUUID(), amountCents: 100, reason: 'x' });
    expect(await settled(otraCaja.id)).toMatchObject({ status: 'rechazado', result: { message: 'La caja ya cambió.' } });

    // comanda.cancelar
    const cancelar = await submit('comanda.cancelar', { commandId: crear.id });
    expect(await settled(cancelar.id)).toMatchObject({ status: 'aplicado', result: { message: 'Comanda cancelada.' } });
    expect(t.db.select().from(drafts).where(eq(drafts.id, crear.id)).get()).toBeUndefined();
    const otra = await submit('comanda.cancelar', { commandId: crear.id });
    expect(await settled(otra.id)).toMatchObject({ status: 'rechazado', result: { message: 'La comanda ya no está abierta.' } });

    // La caja tiene la lista de lo aplicado, y todo lo que se aplicó ya se avisó a la nube.
    expect(await waitFor(() => commands.unreported() === 0)).toBe(true);
    expect(t.db.select().from(appliedCommands).all().length).toBeGreaterThanOrEqual(6);
  }, 90_000);

  it('el token renovado llega a Realtime: después de renovarlo siguen llegando comandos', async () => {
    const next = await fresh().auth.signInWithPassword({ email: ownerEmail, password: ownerPassword });
    expect(next.error).toBeNull();
    commands.setToken(next.data.session!.access_token);
    await sleep(500);
    const id = (await submit('caja.entrada', { cashSessionId: sessionId, amountCents: 300, reason: 'con token nuevo' })).id;
    expect(await settled(id)).toMatchObject({ status: 'aplicado' });
  }, 40_000);

  it('caja.cerrar: cierra con la foto, avisa y deja los tickets; lo siguiente da «La caja ya cambió.»', async () => {
    notices = [];
    const open = ticketsService.get().active.id;
    const cerrar = await submit('caja.cerrar', { cashSessionId: sessionId, countedCents: 57_500 });
    const done = await settled(cerrar.id);
    expect(done.status).toBe('aplicado');
    expect(done.result!.message).toMatch(/^Caja cerrada\./);
    expect(typeof done.result!.differenceCents).toBe('number');
    const closed = t.db.select().from(cashSessions).where(eq(cashSessions.id, sessionId)).get()!;
    expect(closed).toMatchObject({ countedCents: 57_500 });
    expect(closed.closedAt).not.toBeNull();
    expect(cash.isOpen()).toBe(false);
    expect(notices).toContain('La caja se cerró desde el celular (Rosa Celular)');
    expect(t.db.select().from(drafts).where(eq(drafts.id, open)).get()).toBeDefined();

    const late = await submit('caja.entrada', { cashSessionId: sessionId, amountCents: 100, reason: 'tarde' });
    expect(await settled(late.id)).toMatchObject({ status: 'rechazado', result: { message: 'La caja ya cambió.' } });
  }, 40_000);

  it('los eventos de la comanda (fuente «celular») llegan a la nube y nada queda atorado', async () => {
    expect(await waitFor(() => sync.status().pending === 0, 30_000)).toBe(true);
    expect(sync.status().stuck).toBe(0);
    const owner = fresh();
    expect((await owner.auth.signInWithPassword({ email: ownerEmail, password: ownerPassword })).error).toBeNull();
    const { data, error } = await owner.from('ticket_events').select('source, type, operator_id').eq('source', 'celular');
    expect(error).toBeNull();
    // Dos renglones agregados y los dos eliminados al cancelar la comanda.
    expect(data?.filter((e) => e.type === 'agregado')).toHaveLength(2);
    expect(data?.filter((e) => e.type === 'ticket_eliminado')).toHaveLength(2);
    expect(data?.every((e) => e.operator_id === rosaId)).toBe(true);
  }, 60_000);

  it('el estado de la nube coincide con lo que anotó la caja', async () => {
    const mine = (await rosa.from('store_commands').select('id, status')).data as { id: string; status: string }[];
    expect(mine.length).toBeGreaterThanOrEqual(8);
    expect(mine.filter((c) => c.status === 'pendiente')).toHaveLength(0);
    const local = new Map(t.db.select().from(appliedCommands).all().map((c) => [c.id, c.status]));
    for (const c of mine) expect(local.get(c.id), c.id).toBe(c.status);
  });
});
