import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CurrentOperator, PrintFailure, SaleResult, TicketState } from '@pos/contracts';
import { openDatabase } from '../db';
import { appliedCommands, cashSessions, drafts, outbox, products, saleLines, sales, stockMovements, ticketEvents } from '../db/schema';
import type { Printer, SaleReceipt } from '../devices/printer';
import { NullPrinter } from '../devices/printer';
import { CashService } from './cash';
import { CASH_CLOSED, CASH_CLOSED_FROM_MOBILE } from './command-state';
import { SalesService, type ChargeInput } from './sales';
import { TicketService } from './ticket';
import { MIGRATIONS, migrationsUpTo, openTestDb, removeDir, seedOperator, seedProduct, type TestDb } from './test-db';

let t: TestDb;
let clock: number;
let who: CurrentOperator;
let admin: CurrentOperator;
let emitted: TicketState[];
let printer: Printer;
let tickets: TicketService;
let cash: CashService;
let svc: SalesService;

const asOperator = (row: Awaited<ReturnType<typeof seedOperator>>): CurrentOperator => ({
  id: row.id, name: row.name, role: row.role, permissions: row.permissions, mustChangePassword: false,
});

const rebuild = () => {
  const session = { current: () => who };
  cash = new CashService(t.db, t.audit, () => undefined, () => clock);
  tickets = new TicketService(t.db, t.audit, session, cash, (s) => emitted.push(s), () => clock);
  svc = new SalesService(t.db, t.audit, session, cash, tickets, printer, () => 'pc-1', (s) => emitted.push(s), () => clock);
};

const charge = (input: Partial<ChargeInput> & { paidCents: number }, ticketId = tickets.get().active.id): Promise<SaleResult> =>
  svc.charge({ ticketId, saleId: crypto.randomUUID(), notes: null, print: false, ...input });

const allSales = () => t.db.select().from(sales).orderBy(sql`rowid`).all();
const allLines = () => t.db.select().from(saleLines).orderBy(sql`rowid`).all();
const movements = () => t.db.select().from(stockMovements).orderBy(sql`rowid`).all();
const eventsOf = (ticketId: string) => t.db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, ticketId)).all();
const stockOf = (id: string) => t.db.select({ q: products.stockQty }).from(products).where(eq(products.id, id)).get()!.q;

const scan = (code: string, times = 1) => {
  for (let i = 0; i < times; i++) tickets.addBarcode(code, 'escaner');
};

const rejects = async (promise: Promise<unknown>, code: string, message?: RegExp) => {
  try { await promise; } catch (err) {
    expect(err).toMatchObject({ name: 'PosError', code });
    if (message) expect((err as Error).message).toMatch(message);
    return;
  }
  throw new Error(`Debía fallar con ${code}`);
};

beforeEach(async () => {
  t = openTestDb();
  clock = Date.parse('2026-11-24T18:00:00Z');
  emitted = [];
  printer = new NullPrinter();
  admin = asOperator(await seedOperator(t.db, { name: 'Doña Mary', role: 'admin' }));
  who = admin;
  rebuild();
  cash.open(50000, admin.id);
});
afterEach(() => t.cleanup());

describe('el total lo recalcula main', () => {
  it('pieza, granel por kilos, granel por importe, mayoreo y común: total_cents = total del ticket', async () => {
    const sabritas = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 10 });
    const queso = seedProduct(t.db, { description: 'Queso', unit: 'granel', priceCents: 18000, stockQty: 5000 });
    const jamon = seedProduct(t.db, { description: 'Jamón', unit: 'granel', priceCents: 18000, stockQty: 5000 });
    seedProduct(t.db, { description: 'Refresco', barcodes: ['7502'], priceCents: 1500, wholesalePriceCents: 1200, stockQty: 10 });

    scan('7501', 2); // 2 × 18.50 = 37.00
    tickets.addProduct({ productId: queso.id, source: 'teclado', grams: 750 }); // 0.750 kg × 180 = 135.00
    tickets.addProduct({ productId: jamon.id, source: 'teclado', amountCents: 2000 }); // exacto $20.00
    scan('7502');
    const lineId = tickets.get().active.lines.find((l) => l.description === 'Refresco')!.id;
    tickets.toggleWholesale(lineId); // 12.00
    tickets.addCommon({ description: 'Hielo', priceCents: 500, qty: 2 }); // 10.00

    const state = tickets.get();
    expect(state.active.totalCents).toBe(3700 + 13500 + 2000 + 1200 + 1000);

    const result = await charge({ paidCents: 50000 });
    const sale = allSales().at(-1)!;
    expect(sale.totalCents).toBe(21400);
    expect(result.totalCents).toBe(21400);
    expect(result.changeCents).toBe(50000 - 21400);
    expect(allLines().reduce((a, l) => a + l.amountCents, 0)).toBe(21400);
    expect(sabritas.id).toBeTruthy();
    expect(allLines().map((l) => l.priceMode)).toEqual(['menudeo', 'menudeo', 'menudeo', 'mayoreo', 'menudeo']);
  });

  it('la venta guarda folio, fecha de negocio, caja, usuario, pagó con, cambio y notas', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    scan('7501');
    const result = await charge({ paidCents: 2000, notes: '  para llevar ' });
    const sale = allSales().at(-1)!;
    expect(result).toMatchObject({ folio: 1, totalCents: 1850, paidCents: 2000, changeCents: 150, roundingCents: 0 });
    expect(sale).toMatchObject({
      folio: 1, deviceId: 'pc-1', status: 'cobrada', operatorId: admin.id, businessDate: '2026-11-24',
      paidCents: 2000, changeCents: 150, roundingCents: 0, notes: 'para llevar',
    });
    expect(sale.cashSessionId).toBe(t.db.select().from(cashSessions).get()!.id);
  });
});

describe('idempotencia', () => {
  it('cobrar dos veces con el mismo saleId deja una sola venta, con los mismos renglones y movimientos', async () => {
    const p = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 10 });
    scan('7501', 2);
    const ticketId = tickets.get().active.id;
    const saleId = crypto.randomUUID();
    const first = await svc.charge({ ticketId, saleId, paidCents: 5000, notes: null, print: true });
    const outboxAfterFirst = t.db.select().from(outbox).all().length;
    const emittedAfterFirst = emitted.length;
    const second = await svc.charge({ ticketId, saleId, paidCents: 5000, notes: null, print: true });

    expect(allSales()).toHaveLength(1);
    expect(allLines()).toHaveLength(1);
    expect(movements()).toHaveLength(1);
    expect(stockOf(p.id)).toBe(8);
    expect(second).toMatchObject({ saleId, folio: 1, totalCents: 3700, changeCents: 1300 });
    expect(first).toMatchObject({ saleId, folio: 1 });
    expect(t.db.select().from(outbox).all()).toHaveLength(outboxAfterFirst);
    expect(emitted).toHaveLength(emittedAfterFirst);
  });

  it('el mismo saleId con otro ticket se rechaza', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    scan('7501');
    const saleId = crypto.randomUUID();
    await charge({ paidCents: 5000, saleId });
    scan('7501');
    await rejects(charge({ paidCents: 5000, saleId }), 'CONFLICTO');
    expect(allSales()).toHaveLength(1);
  });

  it('un ticket ya cobrado no se cobra otra vez con otro saleId', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    scan('7501');
    const ticketId = tickets.get().active.id;
    await charge({ paidCents: 5000 }, ticketId);
    await rejects(charge({ paidCents: 5000 }, ticketId), 'NO_ENCONTRADO');
    expect(allSales()).toHaveLength(1);
  });
});

describe('existencia', () => {
  it('baja exactamente lo vendido (piezas y gramos) y el artículo común no mueve inventario', async () => {
    const sabritas = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 10 });
    const queso = seedProduct(t.db, { description: 'Queso', unit: 'granel', priceCents: 18000, stockQty: 5000 });
    scan('7501', 3);
    tickets.addProduct({ productId: queso.id, source: 'teclado', grams: 750 });
    tickets.addCommon({ description: 'Hielo', priceCents: 500, qty: 2 });

    const sale = await charge({ paidCents: 50000 });
    expect(stockOf(sabritas.id)).toBe(7);
    expect(stockOf(queso.id)).toBe(4250);
    const rows = movements();
    expect(rows).toHaveLength(2);
    expect(rows.map((m) => [m.productId, m.type, m.qty, m.reference])).toEqual([
      [sabritas.id, 'venta', -3, sale.saleId],
      [queso.id, 'venta', -750, sale.saleId],
    ]);
  });

  it('con existencia 0 se cobra igual y queda negativa', async () => {
    const p = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 0 });
    scan('7501');
    await charge({ paidCents: 1850 });
    expect(stockOf(p.id)).toBe(-1);
  });
});

describe('costo congelado', () => {
  it('cost_cents y cost_total_cents: pieza, granel por kilos y granel por importe; nulos sin costo', async () => {
    const pieza = seedProduct(t.db, { description: 'Pieza', barcodes: ['C1'], priceCents: 2000, costCents: 1200, stockQty: 10 });
    const kilos = seedProduct(t.db, { description: 'Granel kilos', unit: 'granel', priceCents: 18000, costCents: 10033, stockQty: 5000 });
    const importe = seedProduct(t.db, { description: 'Granel importe', unit: 'granel', priceCents: 18000, costCents: 10000, stockQty: 5000 });
    const sinCosto = seedProduct(t.db, { description: 'Sin costo', barcodes: ['C4'], priceCents: 500, stockQty: 10 });

    scan('C1', 3);
    tickets.addProduct({ productId: kilos.id, source: 'teclado', grams: 750 });
    tickets.addProduct({ productId: importe.id, source: 'teclado', amountCents: 2000 });
    scan('C4');
    tickets.addCommon({ description: 'Hielo', priceCents: 500, qty: 1 });

    await charge({ paidCents: 100000 });
    const rows = allLines();
    expect(rows.map((l) => [l.costCents, l.costTotalCents])).toEqual([
      [1200, 3600],
      [10033, 7525], // 0.750 kg × $100.33 = 75.2475 → 75.25
      [10000, 1110], // $20 a $180/kg = 111 g; 111 g × $100 = 11.10
      [null, null],
      [null, null], // común: sin producto
    ]);
    expect(rows[2]!.qty).toBe(111);

    // El catálogo cambia después: lo vendido no.
    t.db.update(products).set({ costCents: 9999 }).where(eq(products.id, pieza.id)).run();
    expect(allLines()[0]).toMatchObject({ costCents: 1200, costTotalCents: 3600 });
    expect(sinCosto.id).toBeTruthy();
  });

  it('el precio congelado del ticket es el que se vende aunque el catálogo suba antes de cobrar', async () => {
    const p = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    scan('7501');
    t.db.update(products).set({ priceCents: 9999 }).where(eq(products.id, p.id)).run();
    await charge({ paidCents: 2000 });
    expect(allSales()[0]!.totalCents).toBe(1850);
    expect(allLines()[0]!.unitPriceCents).toBe(1850);
  });
});

describe('folio', () => {
  it('es consecutivo, 1, 2, 3, y tiene índice único por PC', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    const folios: number[] = [];
    for (let i = 0; i < 3; i++) {
      scan('7501');
      folios.push((await charge({ paidCents: 2000 })).folio);
    }
    expect(folios).toEqual([1, 2, 3]);
    const index = t.sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'sales_device_folio_uq'").get() as { sql: string };
    expect(index.sql).toMatch(/UNIQUE/i);
    expect(index.sql).toMatch(/device_id.*folio/);
  });

  it('un cobro rechazado no gasta folio', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    scan('7501');
    await rejects(charge({ paidCents: 100 }), 'VALIDACION');
    expect((await charge({ paidCents: 1850 })).folio).toBe(1);
  });
});

describe('pagó con', () => {
  it('menor al total se rechaza y no escribe nada; igual al total sirve y da cambio 0', async () => {
    const p = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 5 });
    scan('7501');
    const draftsBefore = JSON.stringify(t.db.select().from(drafts).all());
    await rejects(charge({ paidCents: 1849 }), 'VALIDACION', /Falta dinero/);
    expect(allSales()).toHaveLength(0);
    expect(movements()).toHaveLength(0);
    expect(stockOf(p.id)).toBe(5);
    expect(JSON.stringify(t.db.select().from(drafts).all())).toBe(draftsBefore);

    const ok = await charge({ paidCents: 1850 });
    expect(ok.changeCents).toBe(0);
  });

  it('un ticket vacío no se cobra', async () => {
    await rejects(charge({ paidCents: 1000 }), 'VALIDACION', /vacío/);
    expect(allSales()).toHaveLength(0);
  });
});

describe('los CHECK de sales', () => {
  const insert = (v: { rounding: number; total: number; paid: number; change: number; status?: string; folio?: number }) => {
    const cashId = t.db.select().from(cashSessions).get()!.id;
    t.sqlite.prepare(
      `INSERT INTO sales (id, folio, device_id, ticket_id, business_date, cash_session_id, operator_id,
        total_cents, rounding_cents, paid_cents, change_cents, status, created_at)
       VALUES (?, ?, 'pc-x', ?, '2026-11-24', ?, ?, ?, ?, ?, ?, ?, '2026-11-24T18:00:00.000Z')`,
    ).run(crypto.randomUUID(), v.folio ?? 1, crypto.randomUUID(), cashId, admin.id, v.total, v.rounding, v.paid, v.change, v.status ?? 'cobrada');
  };

  it('acepta un redondeo distinto de 0, positivo o negativo, con paid y change coherentes', () => {
    expect(() => insert({ rounding: -30, total: 1030, paid: 1000, change: 0, folio: 1 })).not.toThrow(); // debe 10.00
    expect(() => insert({ rounding: 20, total: 980, paid: 1500, change: 500, folio: 2 })).not.toThrow(); // debe 10.00
  });

  it('rechaza un cambio incoherente, un pago menor a total + redondeo y un total negativo', () => {
    expect(() => insert({ rounding: 0, total: 1000, paid: 1500, change: 400 })).toThrow(/CHECK/);
    expect(() => insert({ rounding: 20, total: 1000, paid: 1010, change: 0 })).toThrow(/CHECK/);
    expect(() => insert({ rounding: 0, total: -1, paid: 0, change: 1 })).toThrow(/CHECK/);
  });

  it("acepta 'cancelada' y rechaza cualquier otro estado", () => {
    expect(() => insert({ rounding: 0, total: 100, paid: 100, change: 0, status: 'cancelada', folio: 1 })).not.toThrow();
    expect(() => insert({ rounding: 0, total: 100, paid: 100, change: 0, status: 'otra', folio: 2 })).toThrow(/CHECK/);
  });
});

describe('eventos «cobrado»', () => {
  it('uno por renglón, en negativo, y el ticket cobrado suma 0', async () => {
    const queso = seedProduct(t.db, { description: 'Queso', unit: 'granel', priceCents: 18000, stockQty: 5000 });
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 10 });
    scan('7501', 2);
    tickets.addProduct({ productId: queso.id, source: 'teclado', grams: 750 });
    tickets.addCommon({ description: 'Hielo', priceCents: 500, qty: 2 });
    const lineId = tickets.get().active.lines[0]!.id;
    tickets.setQuantity(lineId, 1); // un evento más antes de cobrar
    const ticketId = tickets.get().active.id;

    await charge({ paidCents: 50000 }, ticketId);
    const events = eventsOf(ticketId);
    const cobrados = events.filter((e) => e.type === 'cobrado');
    expect(cobrados).toHaveLength(3);
    expect(cobrados.every((e) => e.qty < 0 && e.amountCents < 0)).toBe(true);
    expect(cobrados.map((e) => e.qty).sort((a, b) => a - b)).toEqual([-750, -3, -2]);
    expect(events.reduce((a, e) => a + e.amountCents, 0)).toBe(0);
  });

  it('un ticket eliminado también suma 0 (misma invariante)', () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    scan('7501', 2);
    const ticketId = tickets.get().active.id;
    tickets.deleteActive();
    expect(eventsOf(ticketId).reduce((a, e) => a + e.amountCents, 0)).toBe(0);
  });

  it('cada evento deja su fila en outbox, igual que la venta y sus renglones', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 5 });
    scan('7501');
    await charge({ paidCents: 2000 });
    const entities = t.db.select({ e: outbox.entity }).from(outbox).all().map((r) => r.e);
    const count = (name: string) => entities.filter((e) => e === name).length;
    expect(count('sales')).toBe(1);
    expect(count('sale_lines')).toBe(1);
    expect(count('stock_movements')).toBe(1);
    expect(count('ticket_events')).toBe(t.db.select().from(ticketEvents).all().length);
  });
});

describe('tickets pendientes', () => {
  it('al cobrar queda un ticket nuevo vacío y activo, y el pendiente sigue ahí', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    seedProduct(t.db, { description: 'Agua', barcodes: ['7502'], priceCents: 1000 });
    scan('7501');
    const pendingId = tickets.get().active.id;
    tickets.park();
    scan('7502');
    const chargedId = tickets.get().active.id;

    const result = await charge({ paidCents: 1000 }, chargedId);
    expect(result.state.active.lines).toHaveLength(0);
    expect(result.state.active.id).not.toBe(chargedId);
    expect(result.state.tickets.map((x) => x.id)).toContain(pendingId);
    expect(result.state.tickets).toHaveLength(2);
    expect(result.state.tickets.find((x) => x.id === pendingId)).toMatchObject({ lineCount: 1, totalCents: 1850 });
    expect(emitted.at(-1)).toEqual(result.state);
  });

  it('cobrar un ticket que no es el activo deja el activo como estaba', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    seedProduct(t.db, { description: 'Agua', barcodes: ['7502'], priceCents: 1000 });
    scan('7501');
    const firstId = tickets.get().active.id;
    tickets.park();
    scan('7502');
    const activeId = tickets.get().active.id;

    const result = await charge({ paidCents: 1850 }, firstId);
    expect(result.state.active.id).toBe(activeId);
    expect(result.state.tickets).toHaveLength(1);
  });
});

describe('permisos y caja', () => {
  it('sin sesión: SIN_SESION', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    scan('7501');
    const ticketId = tickets.get().active.id;
    who = null as unknown as CurrentOperator;
    await rejects(charge({ paidCents: 5000 }, ticketId), 'SIN_SESION');
  });

  it('venta.cobrar es «siempre» del cajero (catálogo de @pos/core): un cajero cobra y la venta queda a su nombre', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    const rosa = asOperator(await seedOperator(t.db, { name: 'Rosa', role: 'cajero', permissions: [] }));
    who = rosa;
    scan('7501');
    await charge({ paidCents: 2000 });
    expect(allSales()[0]!.operatorId).toBe(rosa.id);
  });

  it('con la caja cerrada: CONFLICTO y no queda nada', async () => {
    const p = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 5 });
    scan('7501');
    const ticketId = tickets.get().active.id;
    t.db.update(cashSessions).set({ closedAt: '2026-11-24T19:00:00.000Z' }).run();
    await rejects(charge({ paidCents: 5000 }, ticketId), 'CONFLICTO', /caja/);
    expect(allSales()).toHaveLength(0);
    expect(stockOf(p.id)).toBe(5);
    expect(t.db.select().from(drafts).all()).toHaveLength(1);
  });

  it('con la caja cerrada en la caja: «La caja está cerrada…» y el ticket queda idéntico', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 5 });
    scan('7501', 2);
    const ticketId = tickets.get().active.id;
    t.db.update(cashSessions).set({ closedAt: '2026-11-24T19:00:00.000Z' }).run();
    const draftBefore = JSON.stringify(t.db.select().from(drafts).all());
    const eventsBefore = JSON.stringify(t.db.select().from(ticketEvents).all());
    await rejects(charge({ paidCents: 5000 }, ticketId), 'CONFLICTO', /^La caja está cerrada\. Abre la caja y vuelve a cobrar este ticket\.$/);
    await expect(charge({ paidCents: 5000 }, ticketId)).rejects.toMatchObject({ message: CASH_CLOSED });
    expect(JSON.stringify(t.db.select().from(drafts).all())).toBe(draftBefore);
    expect(JSON.stringify(t.db.select().from(ticketEvents).all())).toBe(eventsBefore);
    expect(allSales()).toHaveLength(0);
  });

  it('con la caja cerrada por un comando del celular: «La caja se cerró desde el celular…» y el ticket queda idéntico', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 5 });
    scan('7501', 2);
    const ticketId = tickets.get().active.id;
    const closedAt = '2026-11-24T19:00:00.000Z';
    t.db.update(cashSessions).set({ closedAt }).run();
    // Un cierre del celular de OTRA hora no cuenta: solo el que cerró ESTA caja.
    t.db.insert(appliedCommands).values({ id: crypto.randomUUID(), kind: 'caja.cerrar', operatorId: admin.id, status: 'aplicado', result: { message: 'x' }, appliedAt: '2026-11-20T10:00:00.000Z' }).run();
    await rejects(charge({ paidCents: 5000 }, ticketId), 'CONFLICTO', /^La caja está cerrada\./);
    t.db.insert(appliedCommands).values({ id: crypto.randomUUID(), kind: 'caja.cerrar', operatorId: admin.id, status: 'aplicado', result: { message: 'x' }, appliedAt: closedAt }).run();
    const draftBefore = JSON.stringify(t.db.select().from(drafts).all());
    const eventsBefore = JSON.stringify(t.db.select().from(ticketEvents).all());
    await rejects(charge({ paidCents: 5000 }, ticketId), 'CONFLICTO', /^La caja se cerró desde el celular\. Abre la caja y vuelve a cobrar este ticket\.$/);
    await expect(charge({ paidCents: 5000 }, ticketId)).rejects.toMatchObject({ message: CASH_CLOSED_FROM_MOBILE });
    expect(JSON.stringify(t.db.select().from(drafts).all())).toBe(draftBefore);
    expect(JSON.stringify(t.db.select().from(ticketEvents).all())).toBe(eventsBefore);
    expect(allSales()).toHaveLength(0);
  });
});

describe('impresión', () => {
  let receipts: SaleReceipt[];
  let failures: PrintFailure[];
  /** Con impresora. `print` decide qué pasa con cada ticket. */
  const withPrinter = (print: (r: SaleReceipt) => Promise<void> = async () => undefined) => {
    receipts = [];
    failures = [];
    printer = { configured: true, printSale: (r) => { receipts.push(r); return print(r); }, printCashCut: async () => undefined };
    rebuild();
    svc.onPrintFailed = (f) => failures.push(f);
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    scan('7501');
  };

  it('print: false no imprime; print: true imprime el ticket una vez, con los datos de la venta', async () => {
    withPrinter();
    await charge({ paidCents: 2000, print: false });
    expect(receipts).toHaveLength(0);
    scan('7501');
    const ok = await charge({ paidCents: 2000, print: true });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      saleId: ok.saleId, folio: 2, totalCents: 1850, changeCents: 150, operatorName: 'Doña Mary', reprint: false,
      lines: [{ description: 'Sabritas', qty: 1, amountCents: 1850 }],
    });
    expect(failures).toHaveLength(0);
  });

  it('con «Imprimir al cobrar» apagado, print: true no imprime', async () => {
    withPrinter();
    svc.printOnCharge = () => false;
    await charge({ paidCents: 2000, print: true });
    expect(receipts).toHaveLength(0);
    expect(allSales()).toHaveLength(1);
  });

  it('print: true sin impresora cobra igual y no avisa nada', async () => {
    const failed = vi.fn();
    svc.onPrintFailed = failed;
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    scan('7501');
    await charge({ paidCents: 2000, print: true });
    expect(allSales()).toHaveLength(1);
    expect(failed).not.toHaveBeenCalled();
  });

  it('si la impresora falla, la venta queda cobrada y sale el aviso', async () => {
    withPrinter(async () => { throw new Error('sin papel'); });
    const sale = await charge({ paidCents: 2000, print: true });
    await vi.waitFor(() => expect(failures).toEqual([{ saleId: sale.saleId, folio: 1, message: 'No se pudo imprimir el ticket.' }]));
    expect(allSales()).toMatchObject([{ id: sale.saleId, status: 'cobrada' }]);
  });

  it('el cobro responde aunque la impresora nunca conteste', async () => {
    withPrinter(() => new Promise(() => undefined));
    await expect(charge({ paidCents: 2000, print: true })).resolves.toMatchObject({ folio: 1, changeCents: 150 });
    expect(receipts).toHaveLength(1);
  });

  it('al imprimir, la venta ya está confirmada en la base', async () => {
    let saved = 0;
    withPrinter(async () => { saved = t.sqlite.inTransaction ? -1 : allSales().length; });
    await charge({ paidCents: 2000, print: true });
    expect(saved).toBe(1);
  });
});

describe('una falla a media transacción no deja nada', () => {
  it('si falla el outbox de un renglón: ticket intacto, sin venta, movimientos, eventos ni avisos; el folio no se gasta', async () => {
    const p = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 10 });
    scan('7501', 2);
    const ticketId = tickets.get().active.id;
    const before = {
      drafts: JSON.stringify(t.db.select().from(drafts).all()),
      events: t.db.select().from(ticketEvents).all().length,
      outbox: t.db.select().from(outbox).all().length,
      emitted: emitted.length,
    };

    t.sqlite.exec("CREATE TEMP TRIGGER falla_renglon BEFORE INSERT ON main.outbox WHEN NEW.entity = 'sale_lines' BEGIN SELECT RAISE(ABORT, 'falla de prueba'); END;");
    try {
      await expect(charge({ paidCents: 5000 }, ticketId)).rejects.toThrow(/falla de prueba/);
    } finally {
      t.sqlite.exec('DROP TRIGGER falla_renglon');
    }

    expect(JSON.stringify(t.db.select().from(drafts).all())).toBe(before.drafts);
    expect(allSales()).toHaveLength(0);
    expect(allLines()).toHaveLength(0);
    expect(movements()).toHaveLength(0);
    expect(stockOf(p.id)).toBe(10);
    expect(t.db.select().from(ticketEvents).all()).toHaveLength(before.events);
    expect(t.db.select().from(outbox).all()).toHaveLength(before.outbox);
    expect(emitted).toHaveLength(before.emitted);

    expect((await charge({ paidCents: 5000 }, ticketId)).folio).toBe(1);
  });

  it('si falla a media transacción al escribir un evento «cobrado», tampoco queda la venta', async () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 10 });
    scan('7501');
    const ticketId = tickets.get().active.id;
    t.sqlite.exec("CREATE TEMP TRIGGER falla_cobrado BEFORE INSERT ON main.ticket_events WHEN NEW.type = 'cobrado' BEGIN SELECT RAISE(ABORT, 'falla de prueba'); END;");
    try {
      await expect(charge({ paidCents: 5000 }, ticketId)).rejects.toThrow(/falla de prueba/);
    } finally {
      t.sqlite.exec('DROP TRIGGER falla_cobrado');
    }
    expect(allSales()).toHaveLength(0);
    expect(movements()).toHaveLength(0);
    expect(t.db.select().from(drafts).all()).toHaveLength(1);
    expect(eventsOf(ticketId).some((e) => e.type === 'cobrado')).toBe(false);
  });
});

describe('rendimiento', () => {
  it('cobrar un ticket de 50 renglones tarda menos de 200 ms (mediana)', async () => {
    for (let i = 0; i < 50; i++) seedProduct(t.db, { description: `Producto ${i}`, barcodes: [`P${i}`], priceCents: 1000 + i, costCents: 500, stockQty: 100 });
    // El ticket se arma UNA vez con 50 escaneos reales; cada repetición cobra una copia suya sembrada directo en la base.
    // Así lo que se mide es solo el cobro, y la preparación no depende de la velocidad del equipo (en Windows se comía los 5 s de Vitest).
    for (let i = 0; i < 50; i++) scan(`P${i}`);
    const template = tickets.get().active;
    expect(template.lines).toHaveLength(50);
    const row = t.db.select().from(drafts).where(eq(drafts.id, template.id)).get()!;
    const times: number[] = [];
    for (let run = 0; run < 7; run++) {
      const ticketId = crypto.randomUUID();
      t.db.insert(drafts).values({ ...row, id: ticketId }).run();
      const start = performance.now();
      await charge({ paidCents: 10_000_000 }, ticketId);
      times.push(performance.now() - start);
    }
    expect(allLines()).toHaveLength(350);
    times.sort((a, b) => a - b);
    expect(times[3]!).toBeLessThan(200);
  }, 30_000);
});

describe('migración 0004', () => {
  it('se aplica sobre una base de la C1 sin violar llaves y deja las tablas vacías', async () => {
    const folder = join(t.root, 'viejas');
    const old = openDatabase(join(folder, 'tienda.db'), migrationsUpTo(4, t.root), join(folder, 'respaldos'));
    const rosa = await seedOperator(old.db, { name: 'Rosa' });
    const product = seedProduct(old.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    old.sqlite.close();

    const upgraded = openDatabase(join(folder, 'tienda.db'), MIGRATIONS, join(folder, 'respaldos'));
    try {
      expect(upgraded.sqlite.pragma('foreign_key_check')).toEqual([]);
      expect(upgraded.db.select().from(sales).all()).toHaveLength(0);
      expect(upgraded.db.select().from(saleLines).all()).toHaveLength(0);
      expect(upgraded.sqlite.prepare('SELECT name FROM operators WHERE id = ?').get(rosa.id)).toEqual({ name: 'Rosa' });
      expect(upgraded.sqlite.prepare('SELECT price_cents FROM products WHERE id = ?').get(product.id)).toEqual({ price_cents: 1850 });
    } finally {
      upgraded.sqlite.close();
      removeDir(folder);
    }
  });
});
