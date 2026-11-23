// Ventas del día (D2): lista, detalle, reimpresión, devoluciones y cancelaciones, con una base real y ventas de verdad.

import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { CurrentOperator } from '@pos/contracts';
import type { Printer, SaleReceipt } from '../devices/printer';
import {
  auditLog, cashSessions, departments, outbox, products, saleLines, saleRefundLines, saleRefunds, sales, stockMovements,
} from '../db/schema';
import { PosError } from '../errors';
import { CashService } from './cash';
import { CorteService } from './corte';
import { SalesService } from './sales';
import { openTestDb, seedOperator, seedProduct, type TestDb } from './test-db';
import { TicketService } from './ticket';
import { VentasService } from './ventas';

let t: TestDb;
let clock: number;
let who: CurrentOperator | null;
let mary: CurrentOperator; // admin
let lola: CurrentOperator; // cajera sin permisos de ventas del día, devolución ni cancelación
let cash: CashService;
let tickets: TicketService;
let sales_: SalesService;
let corte: CorteService;
let ventas: VentasService;
let receipts: SaleReceipt[];
let printerOn: boolean;
let printFails: boolean;
let abarrotes: string;
let bebidas: string;
let sabritas: ReturnType<typeof seedProduct>;
let jamon: ReturnType<typeof seedProduct>;

const asOperator = (row: Awaited<ReturnType<typeof seedOperator>>): CurrentOperator => ({
  id: row.id, name: row.name, role: row.role, permissions: row.permissions, mustChangePassword: false,
});

const printer: Printer = {
  get configured() { return printerOn; },
  printSale: async (r) => { if (printFails) throw new Error('sin papel'); receipts.push(r); },
  printCashCut: async () => undefined,
};

beforeEach(async () => {
  t = openTestDb();
  clock = Date.parse('2026-11-24T18:00:00Z'); // 12:00 en México
  receipts = [];
  printerOn = false;
  printFails = false;
  mary = asOperator(await seedOperator(t.db, { name: 'Mary', role: 'admin' }));
  lola = asOperator(await seedOperator(t.db, { name: 'Lola', role: 'cajero', permissions: ['venta.cobrar'] }));
  who = mary;
  const session = { current: () => who };
  cash = new CashService(t.db, t.audit, () => undefined, () => clock);
  tickets = new TicketService(t.db, t.audit, session, cash, () => undefined, () => clock);
  sales_ = new SalesService(t.db, t.audit, session, cash, tickets, printer, () => 'pc-1', () => undefined, () => clock);
  corte = new CorteService(t.db, t.audit, session, cash, tickets, printer, () => clock);
  ventas = new VentasService(t.db, t.audit, session, cash, corte, printer, () => 'pc-1', () => clock);
  abarrotes = t.db.select().from(departments).where(eq(departments.nameKey, 'abarrotes')).get()!.id;
  bebidas = t.db.select().from(departments).all().find((d) => d.id !== abarrotes && d.name !== 'Sin departamento')!.id;
  sabritas = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, costCents: 1000, stockQty: 50, departmentId: abarrotes });
  seedProduct(t.db, { description: 'Refresco', barcodes: ['7502'], priceCents: 1500, costCents: null, stockQty: 50, departmentId: bebidas });
  jamon = seedProduct(t.db, { description: 'Jamón', priceCents: 3333, costCents: 2000, stockQty: 10_000, unit: 'granel', departmentId: abarrotes });
  cash.open(50_000, mary.id);
});
afterEach(() => t.cleanup());

const code = async (fn: () => unknown): Promise<string> => {
  try { await fn(); } catch (err) { return err instanceof PosError ? err.code : 'otro'; }
  return 'ok';
};
const message = (fn: () => unknown): string => {
  try { fn(); } catch (err) { return err instanceof Error ? err.message : String(err); }
  return '';
};

async function charge(paidCents: number) {
  return sales_.charge({ ticketId: tickets.get().active.id, saleId: randomUUID(), paidCents, notes: null, print: false });
}
/** Vende `qty` piezas de un código de barras. */
async function sellPieces(barcode: string, qty: number, paidCents = 100_000) {
  tickets.addBarcode(barcode, 'escaner', qty);
  return charge(paidCents);
}
const refund = (saleId: string, lines: Array<{ saleLineId: string; qty: number }>, reason = 'prueba', refundId = randomUUID()) =>
  ventas.devolver({ saleId, refundId, reason, lines });
const cancel = (saleId: string, reason = 'prueba', refundId = randomUUID()) => ventas.cancelar({ saleId, refundId, reason });
const linesOf = (saleId: string) => t.db.select().from(saleLines).where(eq(saleLines.saleId, saleId)).orderBy(saleLines.position).all();
const stockOf = (id: string) => t.db.select().from(products).where(eq(products.id, id)).get()!.stockQty;
const expected = () => corte.cut().cut.expectedCents;
const rowCounts = () => ({
  refunds: t.db.select().from(saleRefunds).all().length,
  refundLines: t.db.select().from(saleRefundLines).all().length,
  movements: t.db.select().from(stockMovements).all().length,
  outbox: t.db.select().from(outbox).all().length,
  audit: t.db.select().from(auditLog).all().length,
});

describe('devolver', () => {
  it('pieza: cantidad × precio congelado; regresa la existencia y deja todo en la misma transacción', async () => {
    const sale = await sellPieces('7501', 3); // 3 × 18.50 = 55.50
    const [line] = linesOf(sale.saleId);
    expect(stockOf(sabritas.id)).toBe(47);

    // El precio del catálogo cambia después: el reembolso usa el precio congelado.
    t.db.update(products).set({ priceCents: 9_999 }).where(eq(products.id, sabritas.id)).run();
    const before = rowCounts();
    const result = refund(sale.saleId, [{ saleLineId: line!.id, qty: 1 }], 'no le gustó');

    expect(result.sale.status).toBe('cobrada');
    expect(result.sale.refundedCents).toBe(1_850);
    expect(result.sale.lines[0]).toMatchObject({ returnedQty: 1, returnedCents: 1_850, remainingQty: 2 });
    expect(result.expectedCents).toBe(50_000 + 5_550 - 1_850);
    expect(stockOf(sabritas.id)).toBe(48);

    const row = t.db.select().from(saleRefunds).get()!;
    expect(row).toMatchObject({
      kind: 'devolucion', amountCents: 1_850, costTotalCents: 1_000, reason: 'no le gustó', operatorId: mary.id,
      cashSessionId: t.db.select().from(cashSessions).get()!.id, businessDate: '2026-11-24',
    });
    const move = t.db.select().from(stockMovements).where(eq(stockMovements.type, 'devolucion')).get()!;
    expect(move).toMatchObject({ productId: sabritas.id, qty: 1, reference: row.id, operatorId: mary.id });

    // outbox: reembolso, su renglón, el movimiento y la bitácora; audit_log con lo hecho.
    const after = rowCounts();
    expect(after.refunds - before.refunds).toBe(1);
    expect(after.refundLines - before.refundLines).toBe(1);
    expect(after.movements - before.movements).toBe(1);
    expect(after.outbox - before.outbox).toBe(4);
    expect(after.audit - before.audit).toBe(1);
    expect(t.db.select().from(auditLog).where(eq(auditLog.action, 'venta.devolucion')).get()?.entityId).toBe(row.id);
  });

  it('el corte muestra la línea de reembolsos y el esperado baja', async () => {
    const sale = await sellPieces('7501', 3);
    refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 1 }]);
    const { cut } = corte.cut();
    expect(cut.cashSalesCents).toBe(5_550);
    expect(cut.refundsCents).toBe(1_850);
    expect(cut.refundsCount).toBe(1);
    expect(cut.expectedCents).toBe(50_000 + 5_550 - 1_850);
  });

  it('granel: proporcional, el último toma el resto exacto y la existencia vuelve en gramos', async () => {
    // $20.00 de jamón a $33.33/kg: gramos = round(2000 × 1000 / 3333) = 600 y el importe es exactamente lo tecleado.
    tickets.addProduct({ productId: jamon.id, source: 'busqueda', amountCents: 2_000 });
    const sale = await charge(2_000);
    const [line] = linesOf(sale.saleId);
    expect(line).toMatchObject({ qty: 600, amountCents: 2_000 });
    expect(stockOf(jamon.id)).toBe(9_400);

    const a = refund(sale.saleId, [{ saleLineId: line!.id, qty: 200 }]);
    const b = refund(sale.saleId, [{ saleLineId: line!.id, qty: 200 }]);
    const c = refund(sale.saleId, [{ saleLineId: line!.id, qty: 200 }]);
    const amounts = t.db.select().from(saleRefundLines).all().map((r) => r.amountCents);
    expect(amounts).toEqual([667, 667, 666]); // round(2000×200/600) dos veces y el resto exacto
    expect(amounts.reduce((x, y) => x + y, 0)).toBe(2_000);
    const costs = t.db.select().from(saleRefundLines).all().map((r) => r.costTotalCents);
    expect(costs.reduce((x, y) => x! + y!, 0)).toBe(linesOf(sale.saleId)[0]!.costTotalCents);
    expect(a.sale.status).toBe('cobrada');
    expect(b.sale.status).toBe('cobrada');
    expect(c.sale.status).toBe('devuelta');
    expect(stockOf(jamon.id)).toBe(10_000); // gramos, no kilos
    expect(t.db.select().from(stockMovements).where(eq(stockMovements.type, 'devolucion')).all().map((m) => m.qty)).toEqual([200, 200, 200]);
  });

  it('los artículos comunes se reembolsan sin mover la existencia', async () => {
    tickets.addCommon({ description: 'Bolsa suelta', priceCents: 1_000, qty: 10 }); // $100.00
    const sale = await charge(10_000);
    const movements = t.db.select().from(stockMovements).all().length;
    const result = refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 3 }]);
    expect(result.sale.refundedCents).toBe(3_000);
    expect(t.db.select().from(stockMovements).all().length).toBe(movements);
  });

  it('más de lo vendido (o de lo que queda) se rechaza y no deja nada', async () => {
    const sale = await sellPieces('7501', 2);
    const [line] = linesOf(sale.saleId);
    const before = rowCounts();
    expect(message(() => refund(sale.saleId, [{ saleLineId: line!.id, qty: 3 }]))).toMatch(/más de lo vendido/);
    refund(sale.saleId, [{ saleLineId: line!.id, qty: 1 }]);
    expect(await code(() => refund(sale.saleId, [{ saleLineId: line!.id, qty: 2 }]))).toBe('VALIDACION');
    expect(rowCounts().refunds - before.refunds).toBe(1);
    expect(stockOf(sabritas.id)).toBe(49);
  });

  it('un renglón repetido, o de otra venta, es VALIDACION', async () => {
    const one = await sellPieces('7501', 2);
    const two = await sellPieces('7502', 2);
    const lineOne = linesOf(one.saleId)[0]!.id;
    expect(await code(() => refund(one.saleId, [{ saleLineId: lineOne, qty: 1 }, { saleLineId: lineOne, qty: 1 }]))).toBe('VALIDACION');
    expect(await code(() => refund(one.saleId, [{ saleLineId: linesOf(two.saleId)[0]!.id, qty: 1 }]))).toBe('VALIDACION');
    expect(await code(() => refund(randomUUID(), [{ saleLineId: lineOne, qty: 1 }]))).toBe('NO_ENCONTRADO');
  });

  it('el motivo es obligatorio', async () => {
    const sale = await sellPieces('7501', 1);
    expect(await code(() => refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 1 }], '   '))).toBe('VALIDACION');
    expect(t.db.select().from(saleRefunds).all()).toHaveLength(0);
  });

  it('con la caja cerrada es CONFLICTO', async () => {
    const sale = await sellPieces('7501', 1);
    await corte.close(50_000 + 1_850, false);
    expect(await code(() => refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 1 }]))).toBe('CONFLICTO');
    expect(await code(() => cancel(sale.saleId))).toBe('CONFLICTO');
  });
});

describe('cancelar', () => {
  it('reembolsa todo, marca la venta y regresa la existencia', async () => {
    const sale = await sellPieces('7501', 3);
    const result = cancel(sale.saleId, 'se equivocó de cliente');
    expect(result.sale).toMatchObject({
      status: 'cancelada', refundedCents: 5_550, cancelledByName: 'Mary', cancelReason: 'se equivocó de cliente',
    });
    expect(result.sale.cancelledAt).toBe(new Date(clock).toISOString());
    expect(result.expectedCents).toBe(50_000);
    expect(stockOf(sabritas.id)).toBe(50);
    expect(t.db.select().from(stockMovements).where(eq(stockMovements.type, 'cancelacion')).get()).toMatchObject({ qty: 3 });
    expect(t.db.select().from(sales).get()).toMatchObject({ status: 'cancelada', cancelledBy: mary.id });
    expect(t.db.select().from(auditLog).where(eq(auditLog.action, 'venta.cancelada')).all()).toHaveLength(1);
    expect(t.db.select().from(outbox).where(eq(outbox.entity, 'sales')).all().length).toBeGreaterThan(1); // cobro y cancelación
  });

  it('con devoluciones previas, solo regresa lo que falta', async () => {
    const sale = await sellPieces('7501', 3); // 55.50
    refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 1 }]);
    const result = cancel(sale.saleId);
    const kinds = t.db.select().from(saleRefunds).all();
    expect(kinds.map((r) => [r.kind, r.amountCents])).toEqual([['devolucion', 1_850], ['cancelacion', 3_700]]);
    expect(result.sale.refundedCents).toBe(5_550);
    expect(t.db.select().from(stockMovements).where(eq(stockMovements.type, 'cancelacion')).get()).toMatchObject({ qty: 2 });
    expect(stockOf(sabritas.id)).toBe(50);
  });

  it('vender $100 → devolver $30 → cancelar el resto deja el esperado en el inicial', async () => {
    tickets.addCommon({ description: 'Varios', priceCents: 1_000, qty: 10 });
    const sale = await charge(10_000);
    expect(expected()).toBe(60_000);
    refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 3 }]);
    expect(expected()).toBe(57_000);
    cancel(sale.saleId);
    expect(expected()).toBe(50_000);
    const { cut } = corte.cut();
    expect(cut.refundsCents).toBe(10_000);
    expect(cut.refundsCount).toBe(2);
    expect(cut.cashSalesCents).toBe(10_000);
  });

  it('cancelar dos veces es CONFLICTO y no duplica nada', async () => {
    const sale = await sellPieces('7501', 1);
    cancel(sale.saleId);
    const before = rowCounts();
    expect(await code(() => cancel(sale.saleId))).toBe('CONFLICTO');
    expect(await code(() => refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 1 }]))).toBe('CONFLICTO');
    expect(rowCounts()).toEqual(before);
    expect(stockOf(sabritas.id)).toBe(50);
  });

  it('una venta ya devuelta por completo: cancelar da VALIDACION «Ya se devolvió todo» y sigue «cobrada» en la base', async () => {
    const sale = await sellPieces('7501', 2);
    refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 2 }]);
    expect(message(() => cancel(sale.saleId))).toBe('Ya se devolvió todo.');
    expect(await code(() => cancel(sale.saleId))).toBe('VALIDACION');
    expect(t.db.select().from(sales).get()?.status).toBe('cobrada');
    expect(t.db.select().from(saleRefunds).all()).toHaveLength(1);
  });
});

describe('estado «Devuelta» (calculado, no se guarda)', () => {
  it('sale en la lista y en el detalle cuando lo reembolsado es total + redondeo; la base sigue «cobrada»', async () => {
    const sale = await sellPieces('7501', 2);
    const line = linesOf(sale.saleId)[0]!.id;
    refund(sale.saleId, [{ saleLineId: line, qty: 1 }]);
    expect(ventas.list()[0]).toMatchObject({ status: 'cobrada', refundedCents: 1_850 });
    refund(sale.saleId, [{ saleLineId: line, qty: 1 }]);
    expect(ventas.list()[0]).toMatchObject({ status: 'devuelta', refundedCents: 3_700 });
    expect(ventas.detail(sale.saleId).status).toBe('devuelta');
    expect(t.db.select().from(sales).get()?.status).toBe('cobrada');
  });

  it('con redondeo: una devolución parcial no lo toca; cancelar (o la devolución que deja la venta sin nada) lo regresa', async () => {
    const one = await sellPieces('7501', 2); // 37.00
    t.sqlite.prepare('UPDATE sales SET rounding_cents = -3, change_cents = change_cents + 3 WHERE id = ?').run(one.saleId);
    const lineOne = linesOf(one.saleId)[0]!.id;

    // Parcial: solo el renglón.
    const partial = refund(one.saleId, [{ saleLineId: lineOne, qty: 1 }]);
    expect(partial.sale.refundedCents).toBe(1_850);
    expect(partial.sale.status).toBe('cobrada');
    // Cancelar el resto regresa lo que falta MÁS el redondeo: se debía 36.97.
    const cancelled = cancel(one.saleId);
    expect(cancelled.sale.refundedCents).toBe(3_700 - 3);
    expect(t.db.select().from(saleRefunds).all().map((r) => r.amountCents)).toEqual([1_850, 1_850 - 3]);
    expect(cancelled.expectedCents).toBe(50_000);

    // Devolver todo renglón por renglón también termina en total + redondeo y en «Devuelta».
    const two = await sellPieces('7502', 2); // 30.00
    t.sqlite.prepare('UPDATE sales SET rounding_cents = 2, change_cents = change_cents - 2 WHERE id = ?').run(two.saleId);
    const done = refund(two.saleId, [{ saleLineId: linesOf(two.saleId)[0]!.id, qty: 2 }]);
    expect(done.sale.refundedCents).toBe(3_002);
    expect(done.sale.status).toBe('devuelta');
    expect(expected()).toBe(50_000);
  });
});

describe('idempotencia', () => {
  it('el mismo refundId responde el reembolso que ya existe y no duplica nada', async () => {
    const sale = await sellPieces('7501', 3);
    const lines = [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 1 }];
    const id = randomUUID();
    const first = refund(sale.saleId, lines, 'x', id);
    const before = rowCounts();
    const again = refund(sale.saleId, lines, 'x', id);
    expect(again.sale.refundedCents).toBe(first.sale.refundedCents);
    expect(rowCounts()).toEqual(before);
    expect(stockOf(sabritas.id)).toBe(48);
  });

  it('el mismo refundId de una cancelación repetida tampoco duplica; con otra venta u otro tipo es CONFLICTO', async () => {
    const one = await sellPieces('7501', 1);
    const two = await sellPieces('7502', 1);
    const id = randomUUID();
    cancel(one.saleId, 'x', id);
    const before = rowCounts();
    expect(cancel(one.saleId, 'x', id).sale.status).toBe('cancelada');
    expect(rowCounts()).toEqual(before);
    expect(await code(() => cancel(two.saleId, 'x', id))).toBe('CONFLICTO');
    expect(await code(() => refund(one.saleId, [{ saleLineId: linesOf(one.saleId)[0]!.id, qty: 1 }], 'x', id))).toBe('CONFLICTO');
  });
});

describe('caja', () => {
  it('un reembolso mayor que el efectivo esperado se rechaza con un mensaje claro y no deja nada', async () => {
    const sale = await sellPieces('7501', 3); // 55.50
    await corte.close(55_500 + 50_000, false);
    clock += 3_600_000;
    cash.open(3_000, mary.id); // la caja nueva solo tiene $30.00
    const before = rowCounts();
    expect(message(() => cancel(sale.saleId))).toMatch(/No hay tanto efectivo en caja para regresar.*\$30\.00.*\$55\.50/);
    expect(rowCounts()).toEqual(before);
    expect(t.db.select().from(sales).get()?.status).toBe('cobrada');
    expect(stockOf(sabritas.id)).toBe(47);
    // Una devolución más chica sí cabe.
    refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 1 }]);
    expect(expected()).toBe(3_000 - 1_850);
  });

  it('el reembolso de una venta de una caja ya cerrada aparece en la caja abierta y no cambia la foto de la cerrada', async () => {
    const sale = await sellPieces('7501', 2); // 37.00
    await corte.close(50_000 + 3_700, false);
    const closed = t.db.select().from(cashSessions).get()!;
    const snapshotBefore = JSON.stringify(t.db.select().from(cashSessions).get());
    const detailBefore = JSON.stringify(corte.historyDetail(closed.id));

    clock += 86_400_000;
    cash.open(20_000, mary.id);
    const open = t.db.select().from(cashSessions).all().find((s) => s.closedAt === null)!;
    const result = cancel(sale.saleId, 'se devolvió al día siguiente');

    expect(result.expectedCents).toBe(20_000 - 3_700);
    const { cut } = corte.cut();
    expect(cut.cashSalesCents).toBe(0);
    expect(cut.refundsCents).toBe(3_700);
    expect(cut.expectedCents).toBe(16_300);
    expect(cut.profitCents).toBe(-1_700); // −(3 700 − 2 000): la ganancia de esa venta ya se contó en la caja cerrada
    expect(t.db.select().from(saleRefunds).get()?.cashSessionId).toBe(open.id);
    expect(result.sale.refunds[0]?.cashSessionId).toBe(open.id);

    expect(JSON.stringify(t.db.select().from(cashSessions).where(eq(cashSessions.id, closed.id)).get())).toBe(snapshotBefore);
    expect(JSON.stringify(corte.historyDetail(closed.id))).toBe(detailBefore);
    expect(corte.historyDetail(closed.id).cut.refundsCents).toBe(0);
  });

  it('ganancia, ventas sin costo y departamentos salen netos de reembolsos', async () => {
    const a = await sellPieces('7501', 2); // 37.00, costo 20.00, abarrotes
    const b = await sellPieces('7502', 2); // 30.00, sin costo, bebidas
    expect(corte.cut().cut).toMatchObject({ profitCents: 1_700, salesWithoutCostCents: 3_000 });

    refund(a.saleId, [{ saleLineId: linesOf(a.saleId)[0]!.id, qty: 1 }]); // −18.50, costo −10.00
    refund(b.saleId, [{ saleLineId: linesOf(b.saleId)[0]!.id, qty: 1 }]); // −15.00 sin costo
    const { cut } = corte.cut();
    expect(cut.profitCents).toBe(1_700 - 850);
    expect(cut.salesWithoutCostCents).toBe(3_000 - 1_500);
    expect(cut.departments).toEqual([
      { departmentId: abarrotes, name: expect.any(String), amountCents: 1_850 },
      { departmentId: bebidas, name: expect.any(String), amountCents: 1_500 },
    ]);
    expect(cut.expectedCents).toBe(50_000 + 6_700 - 3_350);
  });

  it('un reembolso de un artículo común resta de «Artículos comunes» y de ventas sin costo', async () => {
    tickets.addCommon({ description: 'Bolsa', priceCents: 500, qty: 2 });
    const sale = await charge(1_000);
    refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 1 }]);
    const { cut } = corte.cut();
    expect(cut.salesWithoutCostCents).toBe(500);
    expect(cut.departments).toEqual([{ departmentId: null, name: 'Artículos comunes', amountCents: 500 }]);
  });
});

describe('atomicidad', () => {
  it('si falla el movimiento de existencia, no queda ni el reembolso, ni la cancelación, ni el outbox', async () => {
    const sale = await sellPieces('7501', 2);
    const before = rowCounts();
    t.sqlite.exec(`CREATE TRIGGER boom BEFORE INSERT ON stock_movements WHEN NEW.type = 'cancelacion'
      BEGIN SELECT RAISE(ABORT, 'falla de prueba'); END;`);
    expect(() => cancel(sale.saleId)).toThrow(/falla de prueba/);
    expect(rowCounts()).toEqual(before);
    expect(t.db.select().from(sales).get()).toMatchObject({ status: 'cobrada', cancelledAt: null, cancelledBy: null, cancelReason: null });
    expect(stockOf(sabritas.id)).toBe(48);
    expect(expected()).toBe(50_000 + 3_700);
  });
});

describe('permisos', () => {
  it('sin los permisos, devolver, cancelar y consultar dan SIN_PERMISO (y quedan en la bitácora)', async () => {
    const sale = await sellPieces('7501', 1);
    const line = linesOf(sale.saleId)[0]!.id;
    who = lola;
    const before = rowCounts();
    expect(await code(() => refund(sale.saleId, [{ saleLineId: line, qty: 1 }]))).toBe('SIN_PERMISO');
    expect(await code(() => cancel(sale.saleId))).toBe('SIN_PERMISO');
    expect(await code(() => ventas.list())).toBe('SIN_PERMISO');
    expect(await code(() => ventas.detail(sale.saleId))).toBe('SIN_PERMISO');
    expect(await code(() => ventas.reprint(sale.saleId))).toBe('SIN_PERMISO');
    expect(rowCounts()).toMatchObject({ refunds: before.refunds, movements: before.movements });
    expect(t.db.select().from(auditLog).where(eq(auditLog.action, 'permiso.denegado')).all().length).toBeGreaterThanOrEqual(5);
    who = mary;
    expect(t.db.select().from(sales).get()?.status).toBe('cobrada');
  });

  it('cada permiso es independiente: devolver no permite cancelar', async () => {
    const pepe = asOperator(await seedOperator(t.db, { name: 'Pepe', role: 'cajero', permissions: ['venta.cobrar', 'venta.devolucion', 'venta.verDelDia'] }));
    const sale = await sellPieces('7501', 2);
    who = pepe;
    expect(() => refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 1 }])).not.toThrow();
    expect(await code(() => cancel(sale.saleId))).toBe('SIN_PERMISO');
  });

  it('sin sesión es SIN_SESION', async () => {
    who = null;
    expect(await code(() => ventas.list())).toBe('SIN_SESION');
    expect(await code(() => cancel(randomUUID()))).toBe('SIN_SESION');
  });
});

describe('lista y detalle', () => {
  it('lista por día de negocio (hoy por omisión) y por folio sea del día que sea', async () => {
    const one = await sellPieces('7501', 1);
    clock += 86_400_000;
    const two = await sellPieces('7502', 1);
    // Hoy (24 → 25 de noviembre): solo la segunda.
    expect(ventas.list().map((s) => s.folio)).toEqual([2]);
    expect(ventas.list({ date: '2026-11-24' }).map((s) => s.folio)).toEqual([1]);
    expect(ventas.list({ date: '2026-11-23' })).toEqual([]);
    // Con folio, ignora el día.
    expect(ventas.list({ folio: 1 })[0]).toMatchObject({ id: one.saleId, folio: 1, operatorName: 'Mary', status: 'cobrada', refundedCents: 0, totalCents: 1_850 });
    expect(ventas.list({ folio: 2 })[0]?.id).toBe(two.saleId);
    expect(ventas.list({ folio: 99 })).toEqual([]);
  });

  it('con varias ventas, la más nueva primero y cada una con lo reembolsado', async () => {
    const a = await sellPieces('7501', 2);
    const b = await sellPieces('7502', 1);
    refund(a.saleId, [{ saleLineId: linesOf(a.saleId)[0]!.id, qty: 1 }]);
    cancel(b.saleId);
    const list = ventas.list();
    expect(list.map((s) => [s.folio, s.status, s.refundedCents])).toEqual([[2, 'cancelada', 1_500], [1, 'cobrada', 1_850]]);
  });

  it('el detalle trae renglones con lo devuelto y lo que queda, y los reembolsos con quién y por qué', async () => {
    const sale = await sellPieces('7501', 3);
    refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 2 }], 'dos dañadas');
    const detail = ventas.detail(sale.saleId);
    expect(detail).toMatchObject({ folio: 1, totalCents: 5_550, paidCents: 100_000, changeCents: 94_450, refundedCents: 3_700 });
    expect(detail.lines[0]).toMatchObject({ description: 'Sabritas', qty: 3, returnedQty: 2, remainingQty: 1 });
    expect(detail.refunds).toHaveLength(1);
    expect(detail.refunds[0]).toMatchObject({ kind: 'devolucion', reason: 'dos dañadas', operatorName: 'Mary', amountCents: 3_700 });
    expect(detail.refunds[0]?.lines[0]).toMatchObject({ description: 'Sabritas', qty: 2, amountCents: 3_700 });
    expect(await code(() => ventas.detail(randomUUID()))).toBe('NO_ENCONTRADO');
  });
});

describe('reimprimir', () => {
  it('sin impresora avisa «Impresora no configurada» y no escribe nada', async () => {
    const sale = await sellPieces('7501', 1);
    const before = { rows: rowCounts(), sale: JSON.stringify(t.db.select().from(sales).get()) };
    expect(await ventas.reprint(sale.saleId)).toEqual({ printWarning: 'Impresora no configurada' });
    expect(rowCounts()).toEqual(before.rows);
    expect(JSON.stringify(t.db.select().from(sales).get())).toBe(before.sale);
  });

  it('con impresora manda el ticket marcado como copia; un fallo vuelve como aviso', async () => {
    const sale = await sellPieces('7501', 2);
    printerOn = true;
    expect(await ventas.reprint(sale.saleId)).toEqual({ printWarning: null });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ folio: 1, reprint: true, totalCents: 3_700, operatorName: 'Mary' });
    expect(receipts[0]?.lines[0]).toMatchObject({ description: 'Sabritas', qty: 2, amountCents: 3_700 });

    printFails = true;
    expect((await ventas.reprint(sale.saleId)).printWarning).toBe('No se pudo imprimir el ticket.');
    expect(await code(() => ventas.reprint(randomUUID()))).toBe('NO_ENCONTRADO');
  });
});

describe('solo se agrega', () => {
  it('hay cuatro triggers en sqlite_master y editar o borrar un reembolso falla', async () => {
    const names = t.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'sale_refund%' ORDER BY name").all() as Array<{ name: string }>;
    expect(names.map((n) => n.name)).toEqual([
      'sale_refund_lines_no_delete', 'sale_refund_lines_no_update', 'sale_refunds_no_delete', 'sale_refunds_no_update',
    ]);

    const sale = await sellPieces('7501', 2);
    refund(sale.saleId, [{ saleLineId: linesOf(sale.saleId)[0]!.id, qty: 1 }]);
    expect(() => t.sqlite.prepare('UPDATE sale_refunds SET amount_cents = 1').run()).toThrow(/solo se agrega/);
    expect(() => t.sqlite.prepare('DELETE FROM sale_refunds').run()).toThrow(/solo se agrega/);
    expect(() => t.sqlite.prepare('UPDATE sale_refund_lines SET qty = 5').run()).toThrow(/solo se agrega/);
    expect(() => t.sqlite.prepare('DELETE FROM sale_refund_lines').run()).toThrow(/solo se agrega/);
    expect(t.db.select().from(saleRefunds).get()?.amountCents).toBe(1_850);
  });

  it('una venta tiene a lo más una cancelación, aunque se intente por debajo del servicio', async () => {
    const sale = await sellPieces('7501', 1);
    cancel(sale.saleId);
    const row = t.db.select().from(saleRefunds).get()!;
    expect(() => t.sqlite.prepare(
      `INSERT INTO sale_refunds (id, sale_id, kind, cash_session_id, operator_id, reason, amount_cents, business_date, created_at)
       VALUES (?, ?, 'cancelacion', ?, ?, 'otra', 0, '2026-11-24', '2026-11-24T18:00:00.000Z')`,
    ).run(randomUUID(), row.saleId, row.cashSessionId, row.operatorId)).toThrow(/UNIQUE/);
  });

  it('los CHECK de la base: motivo vacío, tipo raro, cantidad cero', async () => {
    const sale = await sellPieces('7501', 1);
    const insert = (kind: string, reason: string) => () => t.sqlite.prepare(
      `INSERT INTO sale_refunds (id, sale_id, kind, cash_session_id, operator_id, reason, amount_cents, business_date, created_at)
       VALUES (?, ?, ?, (SELECT id FROM cash_sessions LIMIT 1), ?, ?, 0, '2026-11-24', '2026-11-24T18:00:00.000Z')`,
    ).run(randomUUID(), sale.saleId, kind, mary.id, reason);
    expect(insert('devolucion', '')).toThrow(/CHECK/);
    expect(insert('regalo', 'x')).toThrow(/CHECK/);
    expect(insert('devolucion', 'x'.repeat(121))).toThrow(/CHECK/);
    expect(insert('devolucion', 'x')).not.toThrow();
  });
});
