// Comandos del celular (E4) con una base real, los servicios de verdad y un transporte falso: la caja revalida todo,
// aplica con los mismos servicios que la ventana y avisa a la nube sin volver a aplicar.

import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { COMMAND_PERMISSION, type CommandKind } from '@pos/core';
import type { CommandResult, CurrentOperator, TicketState } from '@pos/contracts';
import { appliedCommands, auditLog, cashMovements, cashSessions, drafts, operators, outbox, sales, ticketEvents } from '../db/schema';
import type { Logger } from '../log';
import { CashService } from './cash';
import {
  BAD_FORMAT, CASH_CLOSED_FOR_ORDERS, CommandsService, NO_MOBILE_ACCESS, NO_PERMISSION, UNEXPECTED, UNREADABLE,
  type CommandsTransport, type RawCommand, type RealtimeHandle,
} from './commands';
import { CASH_CLOSED, CASH_CLOSED_FROM_MOBILE } from './command-state';
import { CorteService } from './corte';
import { SalesService } from './sales';
import { openTestDb, seedOperator, seedProduct, type TestDb } from './test-db';
import { TransportError } from './sync';
import { MAX_OPEN_TICKETS, TicketService } from './ticket';

interface Reported { id: string; status: string; result: CommandResult; appliedAt: string; deviceId: string }

class FakeTransport implements CommandsTransport {
  /** Lo que la nube tiene como `pendiente`. */
  cloud: RawCommand[] = [];
  reported: Reported[] = [];
  fetches = 0;
  failReport: TransportError | null = null;
  failFetch: TransportError | null = null;
  subscription: { input: Parameters<CommandsTransport['subscribe']>[0]; tokens: string[]; closed: number } | null = null;

  async fetchPending(_token: string, _store: string, limit: number): Promise<RawCommand[]> {
    this.fetches += 1;
    if (this.failFetch) throw this.failFetch;
    return this.cloud.slice(0, limit);
  }

  async report(_token: string, id: string, status: 'aplicado' | 'rechazado', result: CommandResult, appliedAt: string, deviceId: string): Promise<void> {
    if (this.failReport) throw this.failReport;
    this.reported.push({ id, status, result, appliedAt, deviceId });
    this.cloud = this.cloud.filter((c) => c['id'] !== id);
  }

  subscribe(input: Parameters<CommandsTransport['subscribe']>[0]): RealtimeHandle {
    const sub = { input, tokens: [] as string[], closed: 0 };
    this.subscription = sub;
    return { setToken: (t) => { sub.tokens.push(t); }, close: () => { sub.closed += 1; } };
  }
}

let t: TestDb;
let clock: number;
let transport: FakeTransport;
let service: CommandsService;
let tickets: TicketService;
let sales_: SalesService;
let cash: CashService;
let corte: CorteService;
let cashNotified: number;
let cashClosedBackups = 0;
let emitted: TicketState[];
let notices: string[];
let logged: unknown[][];
let sessionOn: boolean;
/** Qué responde la nube cuando la caja pregunta si sigue siendo la activa (ADR-017). */
let deviceState: 'activo' | 'revocado' | 'desconocido';
let blockedNow: boolean;
const oneBox = { deviceId: () => 'caja-1', checkDevice: async () => deviceState, blocked: () => blockedNow };
let who: CurrentOperator;
let mary: CurrentOperator; // admin, en la caja
let ana: string; // celular: caja.entrada y caja.corte
let luis: string; // celular: venta.eliminarTicket y caja.salida
let beto: string; // sin acceso al celular
let sabritas: string; // pieza, $18.50
let queso: string; // granel, $120 el kilo
let sessionId: string;

const asOperator = (row: { id: string; name: string; role: 'admin' | 'cajero'; permissions: string[] }): CurrentOperator => ({
  id: row.id, name: row.name, role: row.role, permissions: row.permissions, mustChangePassword: false,
});

async function mobileUser(name: string, permissions: string[], mobileAccess = true): Promise<string> {
  const row = await seedOperator(t.db, { name, role: 'cajero', permissions });
  if (mobileAccess) t.db.update(operators).set({ mobileAccess: true }).where(eq(operators.id, row.id)).run();
  return row.id;
}

const cmd = (kind: CommandKind, payload: unknown, by: string, id: string = randomUUID()): RawCommand =>
  ({ id, kind, payload, created_by: by, created_at: new Date(clock).toISOString() });

/** La nube recibe el comando y la caja hace una pasada. */
async function send(...commands: RawCommand[]): Promise<void> {
  transport.cloud.push(...commands);
  await service.poll();
}

const applied = (id: string) => t.db.select().from(appliedCommands).where(eq(appliedCommands.id, id)).get();
const reportedOf = (id: string) => transport.reported.find((r) => r.id === id);
const ticketIds = () => t.db.select().from(drafts).all().map((d) => d.id);
const lineOf = (productId: string, qty: number) => ({ productId, qty });

beforeEach(async () => {
  t = openTestDb();
  clock = Date.parse('2026-11-27T18:00:00Z');
  transport = new FakeTransport();
  cashNotified = 0; cashClosedBackups = 0; emitted = []; notices = []; logged = []; sessionOn = true; deviceState = 'activo'; blockedNow = false;
  const push = (...a: unknown[]) => { logged.push(a); };
  const log = { error: push, warn: push, info: push } as unknown as Logger;

  mary = asOperator(await seedOperator(t.db, { name: 'Mary', role: 'admin' }));
  who = mary;
  ana = await mobileUser('Ana', ['caja.entrada', 'caja.corte']);
  luis = await mobileUser('Luis', ['venta.eliminarTicket', 'caja.salida']);
  beto = await mobileUser('Beto', ['caja.entrada'], false);

  const session = { current: () => who };
  cash = new CashService(t.db, t.audit, () => { cashNotified += 1; }, () => clock);
  tickets = new TicketService(t.db, t.audit, session, cash, () => undefined, () => clock);
  sales_ = new SalesService(t.db, t.audit, session, cash, tickets, { configured: false, printSale: async () => undefined, printCashCut: async () => undefined }, () => 'pc-1', () => undefined, () => clock);
  corte = new CorteService(t.db, t.audit, session, cash, tickets, { configured: false, printSale: async () => undefined, printCashCut: async () => undefined }, () => clock);
  service = new CommandsService({
    db: t.db, audit: t.audit,
    cloud: { session: () => (sessionOn ? ({ storeId: 'tienda-1' } as never) : null) },
    withToken: (fn) => fn('token-de-prueba'),
    ...oneBox,
    transport, tickets, corte, cash,
    onCashClosed: () => { cashClosedBackups += 1; },
    emitTickets: (s) => { emitted.push(s); },
    notice: (m) => { notices.push(m); },
    log, now: () => clock, pollEveryMs: 1_000_000,
  });

  sabritas = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, costCents: 1000, stockQty: 50 }).id;
  queso = seedProduct(t.db, { description: 'Queso fresco', barcodes: ['7502'], priceCents: 12_000, unit: 'granel', stockQty: 10_000 }).id;
  cash.open(50_000, mary.id);
  sessionId = cash.openSessionId()!;
  service.start();
  await service.poll();
});
afterEach(() => {
  service.stop();
  t.cleanup();
});

describe('comanda.crear', () => {
  it('crea un ticket pendiente nuevo, con origen celular, sin volverlo el activo', async () => {
    tickets.addBarcode('7501', 'escaner'); // la caja ya está atendiendo a alguien
    const before = tickets.get();
    const id = randomUUID();
    await send(cmd('comanda.crear', { lines: [lineOf(sabritas, 2), { productId: queso, grams: 500 }], note: ' sin bolsa ' }, ana, id));

    const after = tickets.get();
    expect(after.active.id).toBe(before.active.id);
    expect(after.active.lines).toEqual(before.active.lines);
    expect(after.tickets).toHaveLength(2);
    const made = after.tickets.find((x) => x.id === id)!;
    expect(made).toMatchObject({ number: 2, lineCount: 2, fromMobile: 'Ana' });
    // main calcula: 2 × $18.50 + 0.5 kg × $120.
    expect(made.totalCents).toBe(3700 + 6000);

    const events = t.db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, id)).all();
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.source === 'celular' && e.operatorId === ana && e.type === 'agregado')).toBe(true);
    expect(t.db.select().from(outbox).where(eq(outbox.entity, 'ticket_events')).all().length).toBeGreaterThanOrEqual(2);

    expect(applied(id)).toMatchObject({ status: 'aplicado', kind: 'comanda.crear', operatorId: ana });
    expect(reportedOf(id)).toMatchObject({ status: 'aplicado', result: { message: 'Comanda recibida en la caja (ticket 2).', ticketNumber: 2 } });
    expect(notices).toEqual(['Comanda nueva de Ana (2 artículos)']);
    expect(emitted.at(-1)!.tickets.map((x) => x.id)).toContain(id);
    expect(emitted.at(-1)!.active.id).toBe(before.active.id);
  });

  it('la nota viaja con el ticket y un renglón repetido por pieza se suma', async () => {
    const id = randomUUID();
    await send(cmd('comanda.crear', { lines: [lineOf(sabritas, 1), lineOf(sabritas, 2)], note: ' sin bolsa ' }, ana, id));
    const row = t.db.select().from(drafts).where(eq(drafts.id, id)).get()!;
    expect(row.data.origin).toMatchObject({ commandId: id, operatorId: ana, operatorName: 'Ana', note: 'sin bolsa' });
    expect(row.data.lines).toHaveLength(1);
    expect(row.data.lines[0]!.qty).toBe(3);
    expect(notices).toEqual(['Comanda nueva de Ana (1 artículo)']);
  });

  it('con un producto desactivado, inexistente o de otra unidad se rechaza TODA la comanda', async () => {
    const off = seedProduct(t.db, { description: 'Descontinuado', active: false }).id;
    const bad = [
      [{ productId: sabritas, qty: 1 }, { productId: off, qty: 1 }],
      [{ productId: sabritas, qty: 1 }, { productId: randomUUID(), qty: 1 }],
      [{ productId: sabritas, qty: 1 }, { productId: queso, qty: 1 }],
      [{ productId: sabritas, qty: 1 }, { productId: sabritas, grams: 100 }],
    ];
    const ids: string[] = [];
    for (const lines of bad) {
      const id = randomUUID();
      ids.push(id);
      await send(cmd('comanda.crear', { lines }, ana, id));
    }
    for (const id of ids) expect(reportedOf(id)).toMatchObject({ status: 'rechazado' });
    expect(reportedOf(ids[0]!)!.result.message).toContain('«Descontinuado» está desactivado');
    expect(reportedOf(ids[2]!)!.result.message).toContain('«Queso fresco» se vende por peso');
    expect(t.db.select().from(ticketEvents).all()).toHaveLength(0);
    expect(tickets.get().tickets).toHaveLength(1); // solo el activo vacío
    expect(notices).toEqual([]);
  });

  it('si no caben más tickets abiertos se rechaza con un mensaje', async () => {
    tickets.get();
    for (let i = 0; i < MAX_OPEN_TICKETS - 1; i += 1) {
      tickets.addBarcode('7501', 'escaner');
      tickets.park();
    }
    expect(tickets.get().tickets).toHaveLength(MAX_OPEN_TICKETS);
    const id = randomUUID();
    await send(cmd('comanda.crear', { lines: [lineOf(sabritas, 1)] }, ana, id));
    expect(reportedOf(id)).toMatchObject({ status: 'rechazado', result: { message: `La caja ya tiene ${MAX_OPEN_TICKETS} tickets abiertos. Cobra o elimina alguno.` } });
    expect(tickets.get().tickets).toHaveLength(MAX_OPEN_TICKETS);
    expect(ticketIds()).not.toContain(id);
  });

  it('con la caja cerrada se rechaza', async () => {
    await send(cmd('caja.cerrar', { cashSessionId: sessionId, countedCents: 50_000 }, ana));
    const id = randomUUID();
    await send(cmd('comanda.crear', { lines: [lineOf(sabritas, 1)] }, ana, id));
    expect(reportedOf(id)).toMatchObject({ status: 'rechazado', result: { message: CASH_CLOSED_FOR_ORDERS } });
  });

  it('no deja nada en la bitácora del aviso ni en el log: ni la nota ni los productos', async () => {
    await send(cmd('comanda.crear', { lines: [lineOf(sabritas, 1)], note: 'para la señora Gutiérrez' }, ana));
    await send(cmd('comanda.crear', { lines: [{ productId: randomUUID(), qty: 1 }], note: 'para la señora Gutiérrez' }, ana));
    expect(JSON.stringify(logged)).not.toContain('Gutiérrez');
    expect(JSON.stringify(logged)).not.toContain(sabritas);
    const audits = t.db.select().from(auditLog).all().filter((a) => a.action.startsWith('comando.') || a.action.startsWith('comanda.'));
    expect(audits.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(audits)).not.toContain('Gutiérrez');
    expect(audits.every((a) => (a.data as { via?: string }).via === 'celular')).toBe(true);
  });
});

describe('comanda.cancelar', () => {
  it('elimina la comanda abierta con sus eventos ticket_eliminado', async () => {
    const id = randomUUID();
    await send(cmd('comanda.crear', { lines: [lineOf(sabritas, 2)] }, ana, id));
    const cancel = randomUUID();
    await send(cmd('comanda.cancelar', { commandId: id }, luis, cancel));

    expect(ticketIds()).not.toContain(id);
    const events = t.db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, id)).all();
    expect(events.filter((e) => e.type === 'ticket_eliminado')).toHaveLength(1);
    expect(events.find((e) => e.type === 'ticket_eliminado')).toMatchObject({ source: 'celular', operatorId: luis, qty: -2, amountCents: -3700 });
    expect(events.reduce((sum, e) => sum + e.amountCents, 0)).toBe(0);
    expect(reportedOf(cancel)).toMatchObject({ status: 'aplicado', result: { message: 'Comanda cancelada.' } });
    expect(notices.at(-1)).toBe('Comanda cancelada desde el celular (Luis)');
  });

  it('si ya se cobró se rechaza y la venta sigue como estaba', async () => {
    const id = randomUUID();
    await send(cmd('comanda.crear', { lines: [lineOf(sabritas, 1)] }, ana, id));
    tickets.switchTo(id);
    await sales_.charge({ ticketId: id, saleId: randomUUID(), paidCents: 2000, notes: null, print: false });
    const cancel = randomUUID();
    await send(cmd('comanda.cancelar', { commandId: id }, luis, cancel));
    expect(reportedOf(cancel)).toMatchObject({ status: 'rechazado', result: { message: 'La comanda ya se cobró.' } });
    expect(t.db.select().from(sales).all()).toHaveLength(1);
  });

  it('una comanda que no existe, o que nunca se creó, se rechaza con su motivo', async () => {
    const ghost = randomUUID();
    const a = randomUUID();
    await send(cmd('comanda.cancelar', { commandId: ghost }, luis, a));
    expect(reportedOf(a)).toMatchObject({ status: 'rechazado', result: { message: 'La comanda ya no está abierta.' } });

    const lost = randomUUID();
    await send(cmd('comanda.crear', { lines: [{ productId: randomUUID(), qty: 1 }] }, ana, lost));
    const b = randomUUID();
    await send(cmd('comanda.cancelar', { commandId: lost }, luis, b));
    expect(reportedOf(b)!.result.message).toBe('Esa comanda no se llegó a crear en la caja.');
  });

  it('no cancela un ticket de la caja aunque alguien mande su id', async () => {
    tickets.addBarcode('7501', 'escaner');
    const own = tickets.get().active.id;
    const id = randomUUID();
    await send(cmd('comanda.cancelar', { commandId: own }, luis, id));
    expect(reportedOf(id)).toMatchObject({ status: 'rechazado' });
    expect(ticketIds()).toContain(own);
  });

  it('sin venta.eliminarTicket en la caja se rechaza', async () => {
    const id = randomUUID();
    await send(cmd('comanda.crear', { lines: [lineOf(sabritas, 1)] }, ana, id));
    const cancel = randomUUID();
    await send(cmd('comanda.cancelar', { commandId: id }, ana, cancel));
    expect(reportedOf(cancel)).toMatchObject({ status: 'rechazado', result: { message: NO_PERMISSION } });
    expect(ticketIds()).toContain(id);
  });
});

describe('caja.entrada y caja.salida', () => {
  it('registran el movimiento con el id del comando y las reglas de la D1', async () => {
    const id = randomUUID();
    await send(cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 10_000, reason: ' cambio ' }, ana, id));
    const row = t.db.select().from(cashMovements).get()!;
    expect(row).toMatchObject({ id, type: 'entrada', amountCents: 10_000, reason: 'cambio', operatorId: ana, cashSessionId: sessionId });
    expect(t.db.select().from(outbox).where(eq(outbox.entityId, id)).all()).toHaveLength(1);
    expect(reportedOf(id)).toMatchObject({ status: 'aplicado', result: { message: 'Entrada de $100.00 registrada en la caja.' } });
    expect(notices.at(-1)).toBe('Ana registró una entrada de $100.00 desde el celular');

    const out = randomUUID();
    await send(cmd('caja.salida', { cashSessionId: sessionId, amountCents: 3_000, reason: 'gas' }, luis, out));
    expect(t.db.select().from(cashMovements).where(eq(cashMovements.id, out)).get()).toMatchObject({ type: 'salida', operatorId: luis });
    expect(corte.expectedCents()).toBe(50_000 + 10_000 - 3_000);
  });

  it('una salida mayor que el efectivo esperado se rechaza', async () => {
    const id = randomUUID();
    await send(cmd('caja.salida', { cashSessionId: sessionId, amountCents: 999_999, reason: 'robo' }, luis, id));
    expect(reportedOf(id)!.status).toBe('rechazado');
    expect(t.db.select().from(cashMovements).all()).toHaveLength(0);
  });

  it('con otra caja (la actual ya cambió) se rechaza: «La caja ya cambió.»', async () => {
    const id = randomUUID();
    await send(cmd('caja.entrada', { cashSessionId: randomUUID(), amountCents: 100, reason: 'x' }, ana, id));
    expect(reportedOf(id)).toMatchObject({ status: 'rechazado', result: { message: 'La caja ya cambió.' } });

    // Se cierra y se vuelve a abrir: la caja de antes ya no es la abierta.
    await send(cmd('caja.cerrar', { cashSessionId: sessionId, countedCents: 50_000 }, ana));
    cash.open(20_000, mary.id);
    const old = randomUUID();
    await send(cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 100, reason: 'x' }, ana, old));
    expect(reportedOf(old)!.result.message).toBe('La caja ya cambió.');
    expect(t.db.select().from(cashMovements).all()).toHaveLength(0);
  });

  it('sin el permiso en la caja se rechaza y queda la bitácora del intento', async () => {
    const id = randomUUID();
    await send(cmd('caja.salida', { cashSessionId: sessionId, amountCents: 100, reason: 'x' }, ana, id));
    expect(reportedOf(id)).toMatchObject({ status: 'rechazado', result: { message: NO_PERMISSION } });
    const denied = t.db.select().from(auditLog).all().filter((a) => a.action === 'permiso.denegado');
    expect(denied.at(-1)!.data).toMatchObject({ permiso: 'caja.salida', via: 'celular' });
    expect(t.db.select().from(cashMovements).all()).toHaveLength(0);
  });
});

describe('caja.cerrar', () => {
  it('al cerrar la caja desde el celular dispara el respaldo, y un rechazo no', async () => {
    await send(cmd('caja.cerrar', { cashSessionId: randomUUID(), countedCents: 0 }, ana, randomUUID()));
    expect(cashClosedBackups).toBe(0);
    await send(cmd('caja.cerrar', { cashSessionId: sessionId, countedCents: 50_000 }, ana));
    expect(cashClosedBackups).toBe(1);
  });

  it('cierra con la foto de la D1, avisa y conserva los tickets abiertos', async () => {
    tickets.addBarcode('7501', 'escaner');
    const open = tickets.get().active.id;
    const id = randomUUID();
    cashNotified = 0;
    await send(cmd('caja.cerrar', { cashSessionId: sessionId, countedCents: 49_000 }, ana, id));

    const row = t.db.select().from(cashSessions).where(eq(cashSessions.id, sessionId)).get()!;
    expect(row).toMatchObject({ closedBy: ana, countedCents: 49_000, expectedCents: 50_000 });
    expect(row.cutSummary).toMatchObject({ countedCents: 49_000, differenceCents: -1_000, openTickets: 1 });
    expect(cash.isOpen()).toBe(false);
    expect(cashNotified).toBe(1);
    expect(notices.at(-1)).toBe('La caja se cerró desde el celular (Ana)');
    expect(reportedOf(id)).toMatchObject({ status: 'aplicado', result: { message: 'Caja cerrada. Faltan $10.00.', differenceCents: -1_000 } });
    expect(ticketIds()).toContain(open);
    expect(t.db.select().from(outbox).where(eq(outbox.entity, 'cash_sessions')).all().length).toBeGreaterThanOrEqual(1);
  });

  it('con otra caja, o ya cerrada, se rechaza', async () => {
    const wrong = randomUUID();
    await send(cmd('caja.cerrar', { cashSessionId: randomUUID(), countedCents: 0 }, ana, wrong));
    expect(reportedOf(wrong)!.result.message).toBe('La caja ya cambió.');
    expect(cash.isOpen()).toBe(true);

    await send(cmd('caja.cerrar', { cashSessionId: sessionId, countedCents: 50_000 }, ana));
    const again = randomUUID();
    await send(cmd('caja.cerrar', { cashSessionId: sessionId, countedCents: 50_000 }, ana, again));
    expect(reportedOf(again)!.status).toBe('rechazado');
  });

  it('cobrar después en la caja da el mensaje de «se cerró desde el celular» y el ticket queda intacto', async () => {
    tickets.addBarcode('7501', 'escaner');
    const before = tickets.get();
    await send(cmd('caja.cerrar', { cashSessionId: sessionId, countedCents: 50_000 }, ana));
    const eventsBefore = t.db.select().from(ticketEvents).all().length;
    await expect(sales_.charge({ ticketId: before.active.id, saleId: randomUUID(), paidCents: 2000, notes: null, print: false }))
      .rejects.toMatchObject({ code: 'CONFLICTO', message: CASH_CLOSED_FROM_MOBILE });
    expect(t.db.select().from(drafts).where(eq(drafts.id, before.active.id)).get()?.data.lines).toHaveLength(1);
    expect(t.db.select().from(ticketEvents).all()).toHaveLength(eventsBefore);
    expect(t.db.select().from(sales).all()).toHaveLength(0);
  });

  it('si la caja se cerró en la caja misma, el mensaje es el de «está cerrada»', async () => {
    tickets.addBarcode('7501', 'escaner');
    const id = tickets.get().active.id;
    await corte.close(50_000, false);
    await expect(sales_.charge({ ticketId: id, saleId: randomUUID(), paidCents: 2000, notes: null, print: false }))
      .rejects.toMatchObject({ code: 'CONFLICTO', message: CASH_CLOSED });
  });
});

describe('revalidación local', () => {
  it('un usuario al que la caja le quitó el permiso es rechazado aunque la nube lo haya aceptado', async () => {
    t.db.update(operators).set({ permissions: [] }).where(eq(operators.id, ana)).run();
    const id = randomUUID();
    await send(cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 100, reason: 'x' }, ana, id));
    expect(reportedOf(id)).toMatchObject({ status: 'rechazado', result: { message: NO_PERMISSION } });
  });

  it('desactivado, sin acceso al celular o inexistente: rechazado', async () => {
    t.db.update(operators).set({ active: false }).where(eq(operators.id, ana)).run();
    const payload = { cashSessionId: sessionId, amountCents: 100, reason: 'x' };
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    await send(cmd('caja.entrada', payload, ana, ids[0]));
    await send(cmd('caja.entrada', payload, beto, ids[1]));
    await send(cmd('caja.entrada', payload, randomUUID(), ids[2]));
    for (const id of ids) expect(reportedOf(id)).toMatchObject({ status: 'rechazado', result: { message: NO_MOBILE_ACCESS } });
    expect(t.db.select().from(cashMovements).all()).toHaveLength(0);
  });

  it('los permisos de cada tipo son los del catálogo, no los de quien tenga la sesión en la caja', async () => {
    who = mary; // la admin tiene la sesión abierta en la caja
    const id = randomUUID();
    await send(cmd('caja.salida', { cashSessionId: sessionId, amountCents: 100, reason: 'x' }, ana, id));
    expect(reportedOf(id)!.status).toBe('rechazado');
    for (const kind of Object.keys(COMMAND_PERMISSION)) expect(typeof COMMAND_PERMISSION[kind as CommandKind]).toBe('string');
  });

  it('el payload se valida con zod otra vez: llaves de más, cantidades malas y tipos desconocidos', async () => {
    const bad: RawCommand[] = [
      cmd('comanda.crear', { lines: [{ productId: sabritas, qty: 1, price: 1 }] }, ana),
      cmd('comanda.crear', { lines: [{ productId: sabritas, qty: 0 }] }, ana),
      cmd('comanda.crear', { lines: [{ productId: sabritas, qty: 1, grams: 5 }] }, ana),
      cmd('comanda.crear', { lines: [] }, ana),
      cmd('caja.entrada', { cashSessionId: sessionId, amountCents: -5, reason: 'x' }, ana),
      cmd('caja.cerrar', { cashSessionId: sessionId }, ana),
    ];
    await send(...bad);
    for (const c of bad) expect(reportedOf(c['id'] as string)).toMatchObject({ status: 'rechazado', result: { message: BAD_FORMAT } });
    const odd = cmd('caja.cerrar', {}, ana);
    odd['kind'] = 'reporte.todo';
    await send(odd);
    expect(reportedOf(odd['id'] as string)).toMatchObject({ status: 'rechazado', result: { message: UNREADABLE } });
    expect(cash.isOpen()).toBe(true);
  });
});

describe('idempotencia y aviso a la nube', () => {
  it('el mismo comando dos veces aplica una sola vez', async () => {
    const id = randomUUID();
    const c = cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 10_000, reason: 'cambio' }, ana, id);
    await send(c);
    await send(c); // la nube lo vuelve a entregar (por ejemplo, Realtime y la consulta a la vez)
    expect(t.db.select().from(cashMovements).all()).toHaveLength(1);
    expect(transport.reported.filter((r) => r.id === id)).toHaveLength(1);
    expect(corte.expectedCents()).toBe(60_000);
    // Se detecta de entrada, sin chocar con nada: no hay errores en el log ni rechazos anotados.
    expect(logged).toHaveLength(0);
    expect(applied(id)!.status).toBe('aplicado');
  });

  it('dos pasadas a la vez no duplican nada', async () => {
    const id = randomUUID();
    transport.cloud.push(cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 5_000, reason: 'x' }, ana, id));
    await Promise.all([service.poll(), service.poll(), service.poll()]);
    expect(t.db.select().from(cashMovements).all()).toHaveLength(1);
  });

  it('si falla avisar a la nube, no se vuelve a aplicar y el aviso se reintenta', async () => {
    transport.failReport = new TransportError('red', null, 'sin internet');
    const id = randomUUID();
    const c = cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 10_000, reason: 'cambio' }, ana, id);
    await send(c);
    expect(t.db.select().from(cashMovements).all()).toHaveLength(1);
    expect(applied(id)).toMatchObject({ status: 'aplicado', reportedAt: null });
    expect(service.unreported()).toBe(1);

    await service.poll(); // sigue sin internet
    expect(t.db.select().from(cashMovements).all()).toHaveLength(1);

    transport.failReport = null;
    await service.poll();
    expect(t.db.select().from(cashMovements).all()).toHaveLength(1);
    expect(reportedOf(id)).toMatchObject({ status: 'aplicado' });
    expect(applied(id)!.reportedAt).not.toBeNull();
    expect(service.unreported()).toBe(0);
    expect(corte.expectedCents()).toBe(60_000);
  });

  it('tras reiniciar la caja (otro servicio, misma base) un comando ya aplicado no se repite', async () => {
    const id = randomUUID();
    const c = cmd('comanda.crear', { lines: [lineOf(sabritas, 1)] }, ana, id);
    transport.failReport = new TransportError('red', null, 'sin internet');
    await send(c);
    service.stop();
    transport.failReport = null;
    const again = new CommandsService({
      db: t.db, audit: t.audit, cloud: { session: () => ({ storeId: 'tienda-1' } as never) }, withToken: (fn) => fn('t'), ...oneBox, transport,
      tickets, corte, cash, emitTickets: () => undefined, notice: () => undefined, log: { error() {}, warn() {}, info() {} } as unknown as Logger,
      now: () => clock, pollEveryMs: 1_000_000,
    });
    again.start();
    await again.poll();
    again.stop();
    expect(logged).toHaveLength(0);
    expect(t.db.select().from(auditLog).all().filter((a) => a.action === 'comando.rechazado')).toHaveLength(0);
    expect(t.db.select().from(drafts).where(eq(drafts.id, id)).all()).toHaveLength(1);
    expect(t.db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, id)).all()).toHaveLength(1);
    expect(reportedOf(id)).toMatchObject({ status: 'aplicado' });
  });

  it('aplicar y anotar van en UNA transacción: si falla anotar, no queda ni el cambio', async () => {
    t.sqlite.exec(`CREATE TRIGGER test_no_applied BEFORE INSERT ON applied_commands BEGIN SELECT RAISE(ABORT, 'falla de prueba'); END`);
    const id = randomUUID();
    await send(cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 10_000, reason: 'cambio' }, ana, id));
    expect(t.db.select().from(cashMovements).all()).toHaveLength(0);
    expect(t.db.select().from(outbox).where(eq(outbox.entityId, id)).all()).toHaveLength(0);
    expect(applied(id)).toBeUndefined();

    t.sqlite.exec('DROP TRIGGER test_no_applied');
    await service.poll();
    expect(t.db.select().from(cashMovements).all()).toHaveLength(1);
    expect(reportedOf(id)).toMatchObject({ status: 'aplicado' });
  });

  it('un rechazo permanente al avisar queda con su código y no frena a los demás', async () => {
    const original = transport.report.bind(transport);
    transport.report = async (token, id, status, result, at, deviceId) => {
      if (id === bad) throw new TransportError('permanente', 'NO_ACTUALIZADO', 'no');
      return original(token, id, status, result, at, deviceId);
    };
    const bad = randomUUID();
    const good = randomUUID();
    await send(
      cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 100, reason: 'a' }, ana, bad),
      cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 200, reason: 'b' }, ana, good),
    );
    expect(applied(bad)).toMatchObject({ reportedAt: null, reportAttempts: 1, reportError: 'NO_ACTUALIZADO' });
    expect(reportedOf(good)).toMatchObject({ status: 'aplicado' });
  });

  it('se aplican en el orden en que la nube los entrega', async () => {
    const a = randomUUID();
    const b = randomUUID();
    await send(
      cmd('comanda.crear', { lines: [lineOf(sabritas, 1)] }, ana, a),
      cmd('comanda.crear', { lines: [lineOf(sabritas, 2)] }, ana, b),
    );
    const numbers = new Map(tickets.get().tickets.map((x) => [x.id, x.number]));
    expect(numbers.get(a)).toBeLessThan(numbers.get(b)!);
  });
});

describe('errores inesperados', () => {
  it('un bug no atora la cola para siempre: a la tercera falla se rechaza', async () => {
    service.stop();
    let boom = true;
    const broken = new CommandsService({
      db: t.db, audit: t.audit, cloud: { session: () => ({ storeId: 'tienda-1' } as never) }, withToken: (fn) => fn('t'), ...oneBox, transport,
      tickets: { ...tickets, createComandaIn: () => { if (boom) throw new Error('bug'); return { number: 1, lineCount: 1 }; }, deleteOpenIn: tickets.deleteOpenIn.bind(tickets), openTicket: tickets.openTicket.bind(tickets), activeState: tickets.activeState.bind(tickets) } as never,
      corte, cash, emitTickets: () => undefined, notice: () => undefined, log: { error: (...a: unknown[]) => logged.push(a), warn() {}, info() {} } as unknown as Logger,
      now: () => clock, pollEveryMs: 1_000_000,
    });
    broken.start();
    await broken.poll(); // la pasada del arranque, todavía sin comandos
    const id = randomUUID();
    transport.cloud.push(cmd('comanda.crear', { lines: [lineOf(sabritas, 1)] }, ana, id));
    await broken.poll();
    await broken.poll();
    expect(applied(id)).toBeUndefined();
    expect(reportedOf(id)).toBeUndefined();
    await broken.poll();
    expect(reportedOf(id)).toMatchObject({ status: 'rechazado', result: { message: UNEXPECTED } });
    boom = false;
    broken.stop();
    expect(JSON.stringify(logged)).not.toContain(sabritas);
  });
});

describe('sin nube, nada corre', () => {
  it('sin sesión de la nube no consulta, no se suscribe y no aplica', async () => {
    service.stop();
    sessionOn = false;
    const idle = new CommandsService({
      db: t.db, audit: t.audit, cloud: { session: () => null }, withToken: (fn) => fn('t'), ...oneBox, transport, tickets, corte, cash,
      emitTickets: () => undefined, notice: () => undefined, log: { error() {}, warn() {}, info() {} } as unknown as Logger, now: () => clock,
    });
    const fetchesBefore = transport.fetches;
    transport.subscription = null;
    transport.cloud.push(cmd('caja.cerrar', { cashSessionId: sessionId, countedCents: 0 }, ana));
    idle.start();
    await idle.poll();
    idle.stop();
    expect(transport.fetches).toBe(fetchesBefore);
    expect(transport.subscription).toBeNull();
    expect(cash.isOpen()).toBe(true);
  });

  it('sin transporte (la versión no trae la nube) tampoco', async () => {
    service.stop();
    const idle = new CommandsService({
      db: t.db, audit: t.audit, cloud: { session: () => ({ storeId: 'x' } as never) }, withToken: (fn) => fn('t'), ...oneBox, transport: null, tickets, corte, cash,
      emitTickets: () => undefined, notice: () => undefined, log: { error() {}, warn() {}, info() {} } as unknown as Logger, now: () => clock,
    });
    idle.start();
    await idle.poll();
    idle.stop();
    expect(cash.isOpen()).toBe(true);
  });

  it('sin internet la consulta falla en silencio y se reintenta después', async () => {
    transport.failFetch = new TransportError('red', null, 'sin internet');
    transport.cloud.push(cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 100, reason: 'x' }, ana));
    await service.poll();
    expect(t.db.select().from(cashMovements).all()).toHaveLength(0);
    expect(logged).toHaveLength(0);
    transport.failFetch = null;
    await service.poll();
    expect(t.db.select().from(cashMovements).all()).toHaveLength(1);
  });
});

describe('Realtime solo despierta', () => {
  it('se suscribe con el token y la tienda; un INSERT dispara la consulta, no se usa lo que trae el evento', async () => {
    const sub = transport.subscription!;
    expect(sub).not.toBeNull();
    expect(sub.input).toMatchObject({ storeId: 'tienda-1', accessToken: 'token-de-prueba' });
    const fetchesBefore = transport.fetches;
    const id = randomUUID();
    transport.cloud.push(cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 700, reason: 'x' }, ana, id));
    sub.input.onInsert();
    await service.poll();
    expect(transport.fetches).toBeGreaterThan(fetchesBefore);
    expect(t.db.select().from(cashMovements).get()).toMatchObject({ id, amountCents: 700 });
  });

  it('cada (re)conexión consulta los pendientes', async () => {
    const sub = transport.subscription!;
    const fetchesBefore = transport.fetches;
    transport.cloud.push(cmd('caja.entrada', { cashSessionId: sessionId, amountCents: 900, reason: 'x' }, ana));
    sub.input.onStatus('subscribed');
    await service.poll();
    expect(transport.fetches).toBeGreaterThan(fetchesBefore);
    expect(t.db.select().from(cashMovements).all()).toHaveLength(1);
  });

  it('el token renovado llega a Realtime y al parar se cierra el canal', () => {
    service.setToken('token-nuevo');
    expect(transport.subscription!.tokens).toEqual(['token-nuevo']);
    service.stop();
    expect(transport.subscription!.closed).toBe(1);
  });
});

describe('una sola caja por tienda (ADR-017)', () => {
  const entry = (id: string, cents = 100): RawCommand => cmd('caja.entrada', { cashSessionId: sessionId, amountCents: cents, reason: 'x' }, ana, id);
  const movements = () => t.db.select().from(cashMovements).all().length;

  it('al marcar un comando dice con qué caja lo hace', async () => {
    const id = randomUUID();
    await send(entry(id));
    expect(reportedOf(id)).toMatchObject({ status: 'aplicado', deviceId: 'caja-1' });
  });

  it('con la caja activa, aplica normal', async () => {
    await send(entry(randomUUID()));
    expect(movements()).toBe(1);
  });

  it('una caja revocada (la nube lo dice) no trae ni aplica ni marca NINGÚN comando', async () => {
    deviceState = 'revocado';
    const id = randomUUID();
    const fetches = transport.fetches;
    await send(entry(id), cmd('comanda.crear', { lines: [{ productId: sabritas, qty: 1 }] }, ana));
    expect(transport.fetches).toBe(fetches);
    expect(movements()).toBe(0);
    expect(applied(id)).toBeUndefined();
    expect(transport.reported).toHaveLength(0);
    expect(transport.cloud).toHaveLength(2); // siguen pendientes en la nube: los toma la caja nueva
  });

  it('sin poder comprobarlo (sin internet) tampoco aplica nada', async () => {
    deviceState = 'desconocido';
    await send(entry(randomUUID()));
    expect(movements()).toBe(0);
    expect(transport.reported).toHaveLength(0);
  });

  it('en «Reconecta la nube» (blocked) no consulta ni avisa, aunque haya resultados sin avisar', async () => {
    transport.failReport = new TransportError('red', null, 'sin internet');
    const id = randomUUID();
    await send(entry(id));
    expect(applied(id)).toMatchObject({ reportedAt: null });
    transport.failReport = null;
    blockedNow = true;
    const fetches = transport.fetches;
    await service.poll();
    await service.reportPending();
    expect(transport.fetches).toBe(fetches);
    expect(transport.reported).toHaveLength(0);
    expect(applied(id)).toMatchObject({ reportedAt: null });
  });

  it('tras el reemplazo, la caja vieja no aplica ni marca la comanda siguiente', async () => {
    const first = randomUUID();
    await send(entry(first));
    expect(reportedOf(first)).toBeDefined();

    deviceState = 'revocado'; // otra caja reemplazó a esta
    const second = randomUUID();
    await send(entry(second, 200));
    expect(applied(second)).toBeUndefined();
    expect(reportedOf(second)).toBeUndefined();
    expect(movements()).toBe(1);
  });

  it('si la nube rechaza marcar por «CAJA_REVOCADA», no cuenta como rechazo permanente y no vuelve a aplicar', async () => {
    transport.failReport = new TransportError('sesion', 'CAJA_REVOCADA', 'caja revocada');
    const id = randomUUID();
    await send(entry(id));
    expect(applied(id)).toMatchObject({ status: 'aplicado', reportedAt: null, reportAttempts: 0, reportError: null });
    expect(movements()).toBe(1);
    transport.failReport = null;
    await service.poll();
    expect(movements()).toBe(1); // nunca se aplica dos veces
  });
});
