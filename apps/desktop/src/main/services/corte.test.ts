// Entradas, salidas, corte y cierre de la caja con una base real y las ventas de verdad (TicketService/SalesService).

import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { COMMON_ARTICLES_LABEL, type CashCutSnapshot } from '@pos/core';
import type { CurrentOperator } from '@pos/contracts';
import type { CashCutReceipt, Printer } from '../devices/printer';
import { cashMovements, cashSessions, departments, outbox, products, sales } from '../db/schema';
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
let mary: CurrentOperator; // admin: todo, incluido reportes.ver
let pepe: CurrentOperator; // cajero con corte y entradas, sin salidas ni reportes.ver
let cash: CashService;
let tickets: TicketService;
let sales_: SalesService;
let corte: CorteService;
let ventas: VentasService;
let receipts: CashCutReceipt[];
let printerOn: boolean;
let abarrotes: string;
let bebidas: string;

const asOperator = (row: Awaited<ReturnType<typeof seedOperator>>): CurrentOperator => ({
  id: row.id, name: row.name, role: row.role, permissions: row.permissions, mustChangePassword: false,
});

const printer: Printer = {
  get configured() { return printerOn; },
  printSale: async () => undefined,
  printCashCut: async (r) => { receipts.push(r); },
};

beforeEach(async () => {
  t = openTestDb();
  clock = Date.parse('2026-11-24T18:00:00Z');
  receipts = [];
  printerOn = true;
  printer.printCashCut = async (r) => { receipts.push(r); };
  mary = asOperator(await seedOperator(t.db, { name: 'Mary', role: 'admin' }));
  pepe = asOperator(await seedOperator(t.db, {
    name: 'Pepe', role: 'cajero', permissions: ['venta.cobrar', 'caja.corte', 'caja.entrada'],
  }));
  who = mary;
  const session = { current: () => who };
  cash = new CashService(t.db, t.audit, () => undefined, () => clock);
  tickets = new TicketService(t.db, t.audit, session, cash, () => undefined, () => clock);
  sales_ = new SalesService(t.db, t.audit, session, cash, tickets, printer, () => 'pc-1', () => undefined, () => clock);
  corte = new CorteService(t.db, t.audit, session, cash, tickets, printer, () => clock);
  ventas = new VentasService(t.db, t.audit, session, cash, corte, printer, () => 'pc-1', () => clock);
  abarrotes = t.db.select().from(departments).where(eq(departments.nameKey, 'abarrotes')).get()!.id;
  bebidas = t.db.select().from(departments).all().find((d) => d.id !== abarrotes && d.name !== 'Sin departamento')!.id;
  seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, costCents: 1000, stockQty: 50, departmentId: abarrotes });
  seedProduct(t.db, { description: 'Refresco', barcodes: ['7502'], priceCents: 1500, costCents: null, stockQty: 50, departmentId: bebidas });
  cash.open(50_000, mary.id);
});
afterEach(() => t.cleanup());

const move = (type: 'entrada' | 'salida', amountCents: number, reason = 'prueba', movementId = randomUUID()) =>
  (type === 'entrada' ? corte.entrada : corte.salida).call(corte, { movementId, amountCents, reason });

async function sell(code: string, paidCents: number) {
  tickets.addBarcode(code, 'escaner');
  return sales_.charge({ ticketId: tickets.get().active.id, saleId: randomUUID(), paidCents, notes: null, print: false });
}

const code = async (fn: () => unknown): Promise<string> => {
  try { await fn(); } catch (err) { return err instanceof PosError ? err.code : 'otro'; }
  return 'ok';
};

describe('entradas y salidas', () => {
  it('guardan el movimiento con quién, cuándo y por qué, y su fila en outbox en la misma transacción', () => {
    const r = move('entrada', 10_000, ' cambio del dueño ');
    expect(r.movement).toMatchObject({ type: 'entrada', amountCents: 10_000, reason: 'cambio del dueño', operatorName: 'Mary' });
    expect(r.expectedCents).toBe(60_000);
    const row = t.db.select().from(cashMovements).get()!;
    expect(row.businessDate).toBe('2026-11-24');
    const queued = t.db.select().from(outbox).where(eq(outbox.entity, 'cash_movements')).all();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ entityId: row.id, op: 'upsert' });
  });

  it('una salida mayor que el efectivo esperado se rechaza y no deja nada; igual al esperado sí pasa', () => {
    expect(() => move('salida', 50_001)).toThrow(/No hay tanto efectivo en caja/);
    expect(t.db.select().from(cashMovements).all()).toHaveLength(0);
    expect(t.db.select().from(outbox).where(eq(outbox.entity, 'cash_movements')).all()).toHaveLength(0);
    expect(move('salida', 50_000).expectedCents).toBe(0);
  });

  it('el esperado de la salida incluye las ventas y las entradas', async () => {
    await sell('7501', 2_000); // +18.50
    move('entrada', 1_000);
    // 500.00 inicial + 18.50 de venta + 10.00 de entrada = 528.50
    expect(() => move('salida', 52_851)).toThrow(/No hay tanto efectivo/);
    expect(move('salida', 52_850).expectedCents).toBe(0);
  });

  it('repetir el mismo movementId responde el que ya existe sin duplicar; con otros datos es CONFLICTO', async () => {
    const id = randomUUID();
    move('entrada', 500, 'a', id);
    const again = move('entrada', 500, 'a', id);
    expect(again.movement.id).toBe(id);
    expect(t.db.select().from(cashMovements).all()).toHaveLength(1);
    expect(t.db.select().from(outbox).where(eq(outbox.entity, 'cash_movements')).all()).toHaveLength(1);
    expect(await code(() => move('entrada', 600, 'a', id))).toBe('CONFLICTO');
    expect(await code(() => move('salida', 500, 'a', id))).toBe('CONFLICTO');
  });

  it('monto y motivo se validan en main', async () => {
    expect(await code(() => move('entrada', 0))).toBe('VALIDACION');
    expect(await code(() => move('entrada', -5))).toBe('VALIDACION');
    expect(await code(() => move('entrada', 10.5))).toBe('VALIDACION');
    expect(await code(() => move('entrada', 100, '   '))).toBe('VALIDACION');
    expect(await code(() => move('entrada', 100, 'x'.repeat(121)))).toBe('VALIDACION');
    expect(move('entrada', 100, 'x'.repeat(120)).movement.reason).toHaveLength(120);
  });

  it('permisos: sin caja.salida es SIN_PERMISO (y lo anota); sin sesión es SIN_SESION', async () => {
    who = pepe;
    expect(move('entrada', 100).movement.operatorName).toBe('Pepe');
    expect(await code(() => move('salida', 100))).toBe('SIN_PERMISO');
    expect(t.db.select().from(cashMovements).all()).toHaveLength(1);
    who = null;
    expect(await code(() => move('entrada', 100))).toBe('SIN_SESION');
  });

  it('sin caja abierta no se mueve efectivo', async () => {
    await corte.close(50_000, false);
    expect(await code(() => move('entrada', 100))).toBe('CONFLICTO');
  });
});

describe('corte de la caja abierta', () => {
  it('suma inicial, entradas, ventas en efectivo y salidas, con la lista de movimientos', async () => {
    await sell('7501', 2_000); // 18.50, con costo 10.00
    await sell('7502', 1_500); // 15.00, sin costo
    clock += 60_000;
    move('entrada', 10_000, 'cambio');
    clock += 60_000;
    move('salida', 5_000, 'proveedor');

    const view = corte.cut();
    expect(view.cut).toMatchObject({
      openingCents: 50_000, inflowsCents: 10_000, outflowsCents: 5_000, cashSalesCents: 3_350, salesCount: 2,
      expectedCents: 58_350,
    });
    expect(view.cut.movements.map((m) => [m.type, m.amountCents, m.reason, m.operatorName])).toEqual([
      ['entrada', 10_000, 'cambio', 'Mary'], ['salida', 5_000, 'proveedor', 'Mary'],
    ]);
    expect(view.countedCents).toBeNull();
    expect(view.differenceCents).toBeNull();
  });

  it('ganancia solo de renglones con costo; las ventas sin costo van aparte; ventas por departamento y comunes', async () => {
    await sell('7501', 2_000);
    await sell('7502', 1_500);
    tickets.addCommon({ description: 'Hielo', priceCents: 500, qty: 2 });
    await sales_.charge({ ticketId: tickets.get().active.id, saleId: randomUUID(), paidCents: 1_000, notes: null, print: false });

    const { cut } = corte.cut();
    expect(cut.profitCents).toBe(850); // 1850 − 1000
    expect(cut.salesWithoutCostCents).toBe(1_500 + 1_000); // refresco sin costo + hielo común
    expect(cut.departments).toEqual([
      { departmentId: abarrotes, name: expect.any(String), amountCents: 1_850 },
      { departmentId: bebidas, name: expect.any(String), amountCents: 1_500 },
      { departmentId: null, name: COMMON_ARTICLES_LABEL, amountCents: 1_000 },
    ]);
  });

  it('la ganancia usa el costo congelado al cobrar y el departamento ACTUAL del producto', async () => {
    await sell('7501', 2_000);
    t.db.update(products).set({ costCents: 1_800, departmentId: bebidas }).where(eq(products.description, 'Sabritas')).run();
    const { cut } = corte.cut();
    expect(cut.profitCents).toBe(850);
    expect(cut.departments).toEqual([{ departmentId: bebidas, name: expect.any(String), amountCents: 1_850 }]);
  });

  it('ventas con redondeo: cuenta total + redondeo', async () => {
    await sell('7501', 2_000);
    // El redondeo de hoy es 0; se fuerza uno en la base respetando los CHECK (pagó lo mismo, el cambio sube 3).
    t.sqlite.prepare('UPDATE sales SET rounding_cents = -3, change_cents = change_cents + 3').run();
    const { cut } = corte.cut();
    expect(cut.cashSalesCents).toBe(1_847);
    expect(cut.roundingCents).toBe(-3);
    expect(cut.expectedCents).toBe(51_847);
  });

  // CAMBIO DE REGLA (D2, ADR-012). En la D1 esta prueba decía «una venta cancelada no cuenta». Ahora el corte cuenta
  // TODAS las ventas de su caja y resta los reembolsos REGISTRADOS en ella. Se exige lo mismo de fondo (tras cancelar,
  // efectivo, ganancia y departamentos quedan como si la venta no existiera), pero por la vía del reembolso.
  it('cambiar el estado a «cancelada» sin un reembolso no altera el corte: lo que resta es el reembolso', async () => {
    await sell('7501', 2_000);
    await sell('7502', 1_500);
    const before = corte.cut().cut;
    t.db.update(sales).set({ status: 'cancelada' }).where(eq(sales.folio, 1)).run();
    expect(corte.cut().cut).toEqual(before);
    expect(before.cashSalesCents).toBe(3_350);
    expect(before.refundsCents).toBe(0);
  });

  it('cancelar con el servicio deja el corte como si la venta no existiera, con su línea de reembolsos', async () => {
    await sell('7501', 2_000);
    await sell('7502', 1_500);
    const first = t.db.select().from(sales).where(eq(sales.folio, 1)).get()!;
    ventas.cancelar({ saleId: first.id, refundId: randomUUID(), reason: 'se equivocó' });
    const { cut } = corte.cut();
    expect(cut.cashSalesCents).toBe(3_350);
    expect(cut.salesCount).toBe(2);
    expect(cut.refundsCents).toBe(1_850);
    expect(cut.refundsCount).toBe(1);
    expect(cut.expectedCents).toBe(50_000 + 3_350 - 1_850);
    expect(cut.profitCents).toBe(0);
    expect(cut.salesWithoutCostCents).toBe(1_500);
    expect(cut.departments).toEqual([{ departmentId: bebidas, name: expect.any(String), amountCents: 1_500 }]);
  });

  it('con contado, main calcula la diferencia (contado − esperado) y cuenta los tickets abiertos con renglones', async () => {
    tickets.addBarcode('7501', 'escaner');
    tickets.park();
    expect(corte.cut(49_000)).toMatchObject({ countedCents: 49_000, differenceCents: -1_000, openTickets: 1 });
    expect(corte.cut(51_000).differenceCents).toBe(1_000);
    expect(corte.cut(50_000).differenceCents).toBe(0);
    expect(t.db.select().from(cashSessions).where(eq(cashSessions.id, cash.openSessionId()!)).get()?.closedAt).toBeNull();
  });

  it('sin caja.corte es SIN_PERMISO; sin caja abierta es CONFLICTO', async () => {
    const lola = asOperator(await seedOperator(t.db, { name: 'Lola', role: 'cajero', permissions: ['venta.cobrar'] }));
    who = lola;
    expect(await code(() => corte.cut())).toBe('SIN_PERMISO');
    expect(await code(() => corte.history())).toBe('SIN_PERMISO');
    who = mary;
    await corte.close(50_000, false);
    expect(await code(() => corte.cut())).toBe('CONFLICTO');
  });
});

describe('reportes.ver: ganancia, ventas sin costo y departamentos', () => {
  beforeEach(async () => { await sell('7501', 2_000); await sell('7502', 1_500); });

  it('el cajero con caja.corte y sin reportes.ver recibe esos campos en null; el efectivo sí', async () => {
    who = pepe;
    const view = corte.cut(60_000);
    expect(view.cut.departments).toBeNull();
    expect(view.cut.profitCents).toBeNull();
    expect(view.cut.salesWithoutCostCents).toBeNull();
    expect(view.cut).toMatchObject({ cashSalesCents: 3_350, expectedCents: 53_350 });

    who = mary;
    const full = corte.cut();
    expect(full.cut.profitCents).toBe(850);
    expect(full.cut.salesWithoutCostCents).toBe(1_500);
    expect(full.cut.departments).toHaveLength(2);
  });

  it('también en el resultado del cierre y en lo que se imprime; la foto guarda todo', async () => {
    who = pepe;
    const closed = await corte.close(53_000, true);
    expect(closed.cut).toMatchObject({ departments: null, profitCents: null, salesWithoutCostCents: null, expectedCents: 53_350 });
    expect(closed.differenceCents).toBe(-350);
    expect(closed.printWarning).toBeNull();
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.cut).toMatchObject({ departments: null, profitCents: null, salesWithoutCostCents: null });
    expect(receipts[0]).toMatchObject({ closedByName: 'Pepe', openedByName: 'Mary', countedCents: 53_000, differenceCents: -350 });

    const row = t.db.select().from(cashSessions).get()!;
    expect(row.cutSummary!.cut.profitCents).toBe(850);
    expect(row.cutSummary!.cut.departments).toHaveLength(2);
    expect(row.cutSummary!.cut.salesWithoutCostCents).toBe(1_500);
  });

  it('el historial, su detalle y la reimpresión también redactan; el admin ve todo', async () => {
    await corte.close(53_350, false);
    const id = t.db.select().from(cashSessions).get()!.id;

    who = pepe;
    const detail = corte.historyDetail(id);
    expect(detail.cut).toMatchObject({ departments: null, profitCents: null, salesWithoutCostCents: null, expectedCents: 53_350 });
    await corte.reprint(id);
    expect(receipts.at(-1)!.cut).toMatchObject({ departments: null, profitCents: null, salesWithoutCostCents: null });

    who = mary;
    expect(corte.historyDetail(id).cut.profitCents).toBe(850);
    await corte.reprint(id);
    expect(receipts.at(-1)!.cut.profitCents).toBe(850);
    expect(receipts.at(-1)!.cut.departments).toHaveLength(2);
  });

  it('imprimir el corte abierto también va redactado', async () => {
    who = pepe;
    await corte.printCut();
    expect(receipts[0]!.cut).toMatchObject({ departments: null, profitCents: null, salesWithoutCostCents: null });
    expect(receipts[0]).toMatchObject({ closedByName: null, countedCents: null });
  });
});

describe('cerrar el corte', () => {
  it('cierra la caja, guarda contado, esperado y la foto completa, y escribe outbox, todo junto', async () => {
    await sell('7501', 2_000);
    move('entrada', 10_000, 'cambio');
    clock += 3_600_000;
    const result = await corte.close(60_000, false);

    // Esperado: 500.00 + 100.00 + 18.50 = 618.50; contado 600.00.
    expect(result).toMatchObject({ countedCents: 60_000, differenceCents: -1_850, openTickets: 0, printWarning: null });
    const row = t.db.select().from(cashSessions).get()!;
    expect(row).toMatchObject({ closedBy: mary.id, countedCents: 60_000, expectedCents: 61_850 });
    expect(row.closedAt).toBe(new Date(clock).toISOString());
    const snap: CashCutSnapshot = row.cutSummary!;
    expect(snap).toMatchObject({ countedCents: 60_000, differenceCents: -1_850, openTickets: 0 });
    expect(snap.cut).toMatchObject({ openingCents: 50_000, inflowsCents: 10_000, cashSalesCents: 1_850, expectedCents: 61_850, profitCents: 850 });
    const queued = t.db.select().from(outbox).where(eq(outbox.entity, 'cash_sessions')).all();
    expect(queued.map((q) => q.entityId)).toEqual([row.id, row.id]); // la apertura y el cierre
    expect(queued.at(-1)!.payload).toMatchObject({ countedCents: 60_000, expectedCents: 61_850 });
    expect(cash.status().session).toBeNull();
  });

  it('avisa cuántos tickets abiertos con renglones quedan; se quedan para la siguiente caja', async () => {
    tickets.addBarcode('7501', 'escaner');
    tickets.park();
    tickets.addBarcode('7502', 'escaner');
    tickets.park(); // el activo es uno vacío
    const result = await corte.close(50_000, false);
    expect(result.openTickets).toBe(2);
    cash.open(10_000, mary.id);
    expect(tickets.get().tickets.filter((x) => x.lineCount > 0)).toHaveLength(2);
  });

  it('después de cerrar avisa para el respaldo; si no cierra, no avisa; si el respaldo falla, el cierre sigue', async () => {
    let backups = 0;
    corte.onClosed = () => { backups += 1; };
    expect(await code(() => corte.close(-1, false))).toBe('VALIDACION');
    expect(backups).toBe(0);
    await corte.close(50_000, false);
    expect(backups).toBe(1);
    expect(await code(() => corte.close(1, false))).toBe('CONFLICTO');
    expect(backups).toBe(1);

    cash.open(10_000, mary.id);
    corte.onClosed = () => { throw new Error('disco lleno'); };
    await expect(corte.close(10_000, false)).resolves.toMatchObject({ countedCents: 10_000 });
    expect(cash.status().session).toBeNull();
  });

  it('cerrar dos veces es CONFLICTO y el primer cierre no cambia', async () => {
    await corte.close(50_000, false);
    const before = JSON.stringify(t.db.select().from(cashSessions).get());
    expect(await code(() => corte.close(1, false))).toBe('CONFLICTO');
    expect(JSON.stringify(t.db.select().from(cashSessions).get())).toBe(before);
  });

  it('un contado inválido no cierra', async () => {
    expect(await code(() => corte.close(-1, false))).toBe('VALIDACION');
    expect(await code(() => corte.close(10.5, false))).toBe('VALIDACION');
    expect(cash.isOpen()).toBe(true);
  });

  it('después de cerrar no se puede vender (CONFLICTO) y la app vuelve a pedir el efectivo inicial', async () => {
    tickets.addBarcode('7501', 'escaner');
    const ticketId = tickets.get().active.id;
    await corte.close(50_000, false);
    expect(cash.status().session).toBeNull();
    expect(await code(() => tickets.addBarcode('7502', 'escaner'))).toBe('CONFLICTO');
    expect(await code(() => sales_.charge({ ticketId, saleId: randomUUID(), paidCents: 5_000, notes: null, print: false }))).toBe('CONFLICTO');
    expect(t.db.select().from(sales).all()).toHaveLength(0);
    // Abrir otra vez sí deja vender, con el ticket que quedó.
    cash.open(20_000, mary.id);
    expect(await sales_.charge({ ticketId, saleId: randomUUID(), paidCents: 5_000, notes: null, print: false })).toMatchObject({ folio: 1 });
  });

  it('sin impresora avisa «Impresora no configurada»; si falla, el corte queda cerrado', async () => {
    printerOn = false;
    expect((await corte.close(50_000, true)).printWarning).toBe('Impresora no configurada');
    cash.open(0, mary.id);
    printerOn = true;
    printer.printCashCut = async () => { throw new Error('sin papel'); };
    const result = await corte.close(0, true);
    expect(result.printWarning).toBe('No se pudo imprimir el corte.');
    expect(cash.isOpen()).toBe(false);
  });

  it('si algo falla al cerrar, no queda cerrado a medias', async () => {
    t.sqlite.exec('CREATE TRIGGER falla_outbox BEFORE INSERT ON outbox WHEN NEW.entity = \'cash_sessions\' BEGIN SELECT RAISE(ABORT, \'boom\'); END;');
    await expect(corte.close(50_000, false)).rejects.toThrow(/boom/);
    const row = t.db.select().from(cashSessions).get()!;
    expect(row).toMatchObject({ closedAt: null, countedCents: null, expectedCents: null, cutSummary: null });
  });
});

describe('la foto del corte no cambia', () => {
  it('aunque después se cancele una venta o cambie el departamento, el corte cerrado sigue igual', async () => {
    await sell('7501', 2_000);
    await sell('7502', 1_500);
    await corte.close(53_350, false);
    const id = t.db.select().from(cashSessions).get()!.id;
    const before = JSON.stringify(t.db.select().from(cashSessions).get());
    const detailBefore = JSON.stringify(corte.historyDetail(id));

    t.db.update(sales).set({ status: 'cancelada' }).run();
    t.db.update(products).set({ departmentId: bebidas, costCents: 5 }).run();

    expect(JSON.stringify(t.db.select().from(cashSessions).get())).toBe(before);
    expect(JSON.stringify(corte.historyDetail(id))).toBe(detailBefore);
    expect(corte.historyDetail(id).cut.cashSalesCents).toBe(3_350);
  });
});

describe('fotos de antes de la D2', () => {
  it('una foto sin reembolsos se lee con reembolsos en cero y no se recalcula', async () => {
    await sell('7501', 2_000);
    await corte.close(50_000 + 1_850, false);
    const row = t.db.select().from(cashSessions).get()!;
    // Se simula la foto vieja: sin `refundsCents` ni `refundsCount`.
    const old = JSON.parse(JSON.stringify(row.cutSummary)) as { cut: Record<string, unknown> };
    delete old.cut['refundsCents'];
    delete old.cut['refundsCount'];
    t.sqlite.prepare('UPDATE cash_sessions SET cut_summary = ? WHERE id = ?').run(JSON.stringify(old), row.id);
    const detail = corte.historyDetail(row.id);
    expect(detail.cut.refundsCents).toBe(0);
    expect(detail.cut.refundsCount).toBe(0);
    expect(detail.cut.expectedCents).toBe(51_850);
  });
});

describe('cortes anteriores', () => {
  it('lista las cajas cerradas, de la más reciente a la más vieja, con esperado, contado y diferencia', async () => {
    await corte.close(50_500, false); // sobra 5.00
    clock += 86_400_000;
    cash.open(10_000, pepe.id);
    who = pepe;
    await corte.close(9_000, false); // faltan 10.00
    who = mary;
    clock += 86_400_000;
    cash.open(0, mary.id); // abierta: no sale

    const list = corte.history();
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ openedByName: 'Pepe', closedByName: 'Pepe', expectedCents: 10_000, countedCents: 9_000, differenceCents: -1_000, businessDate: '2026-11-25' });
    expect(list[1]).toMatchObject({ openedByName: 'Mary', closedByName: 'Mary', expectedCents: 50_000, countedCents: 50_500, differenceCents: 500 });
  });

  it('respeta el límite, y nunca más de 60', async () => {
    for (let i = 0; i < 3; i += 1) {
      await corte.close(i, false);
      clock += 60_000;
      cash.open(0, mary.id);
    }
    expect(corte.history(2)).toHaveLength(2);
    expect(corte.history(2).map((h) => h.countedCents)).toEqual([2, 1]);
    expect(corte.history(500)).toHaveLength(3);
  });

  it('el detalle de una caja abierta o que no existe es NO_ENCONTRADO', async () => {
    const open = cash.openSessionId()!;
    expect(await code(() => corte.historyDetail(open))).toBe('NO_ENCONTRADO');
    expect(await code(() => corte.historyDetail(randomUUID()))).toBe('NO_ENCONTRADO');
    expect(await code(() => corte.reprint(open))).toBe('NO_ENCONTRADO');
  });
});

describe('cash_movements solo se agrega', () => {
  it('los dos triggers existen en sqlite_master', () => {
    const names = t.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'cash_movements' ORDER BY name").all() as Array<{ name: string }>;
    expect(names.map((n) => n.name)).toEqual(['cash_movements_no_delete', 'cash_movements_no_update']);
  });

  it('UPDATE y DELETE abortan; una corrección es un movimiento contrario', () => {
    const { movement } = move('entrada', 1_000, 'error de dedo');
    expect(() => t.sqlite.prepare('UPDATE cash_movements SET amount_cents = 1 WHERE id = ?').run(movement.id)).toThrow(/solo se agrega/);
    expect(() => t.sqlite.prepare('DELETE FROM cash_movements WHERE id = ?').run(movement.id)).toThrow(/solo se agrega/);
    move('salida', 1_000, 'corrección del error de dedo');
    expect(corte.cut().cut.expectedCents).toBe(50_000);
    expect(t.db.select().from(cashMovements).all()).toHaveLength(2);
  });

  it('los CHECK de la base: tipo, monto y motivo', () => {
    const insert = (type: string, amount: number, reason: string) => t.sqlite.prepare(
      'INSERT INTO cash_movements (id, cash_session_id, type, amount_cents, reason, operator_id, business_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(randomUUID(), cash.openSessionId(), type, amount, reason, mary.id, '2026-11-24', '2026-11-24T18:00:00.000Z');
    expect(() => insert('robo', 100, 'x')).toThrow(/CHECK/);
    expect(() => insert('entrada', 0, 'x')).toThrow(/CHECK/);
    expect(() => insert('entrada', 100, '')).toThrow(/CHECK/);
    expect(() => insert('entrada', 100, 'x'.repeat(121))).toThrow(/CHECK/);
    expect(() => insert('entrada', 100, 'x')).not.toThrow();
  });
});
