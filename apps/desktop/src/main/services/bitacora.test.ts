// «Escaneado y no cobrado»: totales exactos con una base real y eventos de verdad (los escribe TicketService/SalesService).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { count } from 'drizzle-orm';
import type { CurrentOperator } from '@pos/contracts';
import { NullPrinter } from '../devices/printer';
import { outbox, ticketEvents } from '../db/schema';
import { BitacoraService } from './bitacora';
import { CashService } from './cash';
import { SalesService } from './sales';
import { openTestDb, seedOperator, seedProduct, type TestDb } from './test-db';
import { TicketService } from './ticket';

const YESTERDAY = '2026-11-23T18:00:00Z';
const TODAY = '2026-11-24T18:00:00Z'; // 12:00 en México
const LATE_TODAY = '2026-11-25T03:00:00Z'; // ya es 25 en UTC, pero 21:00 del 24 en México

let t: TestDb;
let clock: number;
let who: CurrentOperator | null;
let mary: CurrentOperator;
let pepe: CurrentOperator;
let tickets: TicketService;
let sales: SalesService;
let report: BitacoraService;

const asOperator = (row: Awaited<ReturnType<typeof seedOperator>>): CurrentOperator => ({
  id: row.id, name: row.name, role: row.role, permissions: row.permissions, mustChangePassword: false,
});
const at = (iso: string) => { clock = Date.parse(iso); };
const lineOf = (name: string) => tickets.get().active.lines.find((l) => l.description === name)!;

beforeEach(async () => {
  t = openTestDb();
  mary = asOperator(await seedOperator(t.db, { name: 'Mary', role: 'admin' }));
  pepe = asOperator(await seedOperator(t.db, { name: 'Pepe', role: 'cajero', permissions: ['venta.cobrar', 'venta.borrarRenglon'] }));
  who = mary;
  const session = { current: () => who };
  clock = Date.parse(TODAY);
  const cash = new CashService(t.db, t.audit, () => undefined, () => clock);
  tickets = new TicketService(t.db, t.audit, session, cash, () => undefined, () => clock);
  sales = new SalesService(t.db, t.audit, session, cash, tickets, new NullPrinter(), () => 'pc-1', () => undefined, () => clock);
  report = new BitacoraService(t.db, session, () => clock);
  seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, stockQty: 50 });
  seedProduct(t.db, { description: 'Refresco', barcodes: ['7502'], priceCents: 1500, wholesalePriceCents: 1200, stockQty: 50 });
  cash.open(50000, mary.id);
});
afterEach(() => t.cleanup());

/** Pepe deja un ticket abierto desde ayer; hoy Mary hace de todo y Pepe borra un renglón. */
async function scenario() {
  at(YESTERDAY);
  who = pepe;
  tickets.addBarcode('7501', 'escaner');
  tickets.park(); // sigue abierto, desde ayer

  at(TODAY);
  who = mary;
  // Ticket A: 2 sabritas + 1 refresco; mayoreo ida y vuelta en el refresco; resta 1 sabritas; borra el refresco; cobra el resto.
  tickets.addBarcode('7501', 'escaner');
  tickets.addBarcode('7501', 'escaner');
  tickets.addBarcode('7502', 'escaner');
  tickets.toggleWholesale(lineOf('Refresco').id); // 1500 → 1200 (−300)
  tickets.toggleWholesale(lineOf('Refresco').id); // 1200 → 1500 (+300)
  tickets.setQuantity(lineOf('Sabritas').id, -1); // cantidad restada: 1850
  tickets.removeLine(lineOf('Refresco').id); // renglón borrado: 1500
  await sales.charge({ ticketId: tickets.get().active.id, saleId: crypto.randomUUID(), paidCents: 1850, notes: null, print: false });

  // Pepe escanea una sabritas y la borra (1850).
  who = pepe;
  tickets.addBarcode('7501', 'escaner');
  tickets.removeLine(lineOf('Sabritas').id);

  // Mary: código que no existe, y un ticket con refresco en mayoreo que elimina (1200).
  who = mary;
  tickets.addBarcode('9999', 'escaner');
  tickets.addBarcode('7502', 'escaner');
  tickets.toggleWholesale(lineOf('Refresco').id); // −300
  tickets.deleteActive();
}

describe('reporte del día', () => {
  it('un ticket con todo tipo de eventos da los totales exactos y lo cobrado no aparece', async () => {
    await scenario();
    const r = report.report('2026-11-24', null);

    expect(r.rows.map((x) => [x.operatorName, x.kind, x.description, x.qty, x.amountCents]).sort()).toEqual([
      ['Mary', 'borrado', 'Refresco', 1, 1500],
      ['Mary', 'cantidad', 'Sabritas', 1, 1850],
      ['Mary', 'ticket_eliminado', 'Refresco', 1, 1200],
      ['Pepe', 'borrado', 'Sabritas', 1, 1850],
    ]);
    expect(r.dayTotal).toEqual({ count: 4, amountCents: 1500 + 1850 + 1200 + 1850 });
    expect(r.totalsByOperator).toEqual([
      { operatorId: mary.id, operatorName: 'Mary', count: 3, amountCents: 4550 },
      { operatorId: pepe.id, operatorName: 'Pepe', count: 1, amountCents: 1850 },
    ]);
    // La sabritas que sí se cobró (1850) no está en ninguna fila.
    expect(r.rows.filter((x) => x.kind === 'cantidad')).toHaveLength(1);
    expect(r.notFound.count).toBe(1);
    expect(r.notFound.items[0]).toMatchObject({ code: '9999', operatorName: 'Mary' });
  });

  it('mayoreo: cada cambio con su precio anterior y nuevo, total propio fuera del de no cobrado', async () => {
    await scenario();
    const r = report.report('2026-11-24', null);
    const changes = r.wholesale.changes.map((c) => [c.description, c.previousCents, c.newCents, c.diffCents]);
    // Ida y vuelta en el mismo renglón (−300, +300) y un tercer cambio (−300).
    expect(changes).toEqual(expect.arrayContaining([['Refresco', 1500, 1200, -300], ['Refresco', 1200, 1500, 300]]));
    expect(r.wholesale.count).toBe(3);
    expect(r.wholesale.diffCents).toBe(-300);
    expect(r.dayTotal.amountCents).toBe(6400); // el mayoreo no entra
  });

  it('filtra por usuario: filas, totales, mayoreo y códigos no encontrados', async () => {
    await scenario();
    const p = report.report('2026-11-24', pepe.id);
    expect(p.rows).toHaveLength(1);
    expect(p.dayTotal).toEqual({ count: 1, amountCents: 1850 });
    expect(p.totalsByOperator.map((x) => x.operatorName)).toEqual(['Pepe']);
    expect(p.notFound.count).toBe(0);
    expect(p.wholesale.count).toBe(0);
    const m = report.report('2026-11-24', mary.id);
    expect(m.dayTotal).toEqual({ count: 3, amountCents: 4550 });
    expect(m.notFound.count).toBe(1);
  });

  it('filtra por día de negocio de México, no por el día UTC', async () => {
    await scenario();
    at(LATE_TODAY);
    tickets.addBarcode('8888', 'escaner'); // 25 en UTC, 24 en México
    const d24 = report.report('2026-11-24', null);
    expect(d24.notFound.count).toBe(2);
    const d25 = report.report('2026-11-25', null);
    expect(d25.notFound.count).toBe(0);
    expect(d25.rows).toHaveLength(0);
    expect(report.report('2026-11-23', null).rows).toHaveLength(0);
  });
});

describe('tickets abiertos ahora', () => {
  it('uno que empezó ayer y sigue abierto sale hoy y no al consultar ayer; no suma al no cobrado', async () => {
    await scenario();
    const today = report.report('2026-11-24', null);
    expect(today.openTickets).toHaveLength(1);
    expect(today.openTickets[0]).toMatchObject({ operatorName: 'Pepe', totalCents: 1850, startedAt: '2026-11-23T18:00:00.000Z' });
    expect(today.openTickets[0]!.lines).toMatchObject([{ description: 'Sabritas', qty: 1, amountCents: 1850 }]);
    expect(today.dayTotal.amountCents).toBe(6400);

    expect(report.report('2026-11-23', null).openTickets).toEqual([]);
    expect(report.report('2026-11-22', null).openTickets).toEqual([]);
  });

  it('respeta el filtro de usuario y desaparece al cobrarlo', async () => {
    await scenario();
    expect(report.report('2026-11-24', mary.id).openTickets).toEqual([]);
    expect(report.report('2026-11-24', pepe.id).openTickets).toHaveLength(1);

    const parked = report.report('2026-11-24', null).openTickets[0]!;
    await sales.charge({ ticketId: parked.ticketId, saleId: crypto.randomUUID(), paidCents: 1850, notes: null, print: false });
    expect(report.report('2026-11-24', null).openTickets).toEqual([]);
  });

  it('un ticket al que se le borró todo no aparece como abierto', async () => {
    tickets.addBarcode('7501', 'escaner');
    tickets.removeLine(lineOf('Sabritas').id);
    expect(report.report('2026-11-24', null).openTickets).toEqual([]);
  });
});

describe('acceso y solo lectura', () => {
  it('un cajero recibe SIN_PERMISO y sin sesión SIN_SESION', async () => {
    await scenario();
    who = pepe;
    expect(() => report.report('2026-11-24', null)).toThrowError(expect.objectContaining({ code: 'SIN_PERMISO' }));
    who = null;
    expect(() => report.report('2026-11-24', null)).toThrowError(expect.objectContaining({ code: 'SIN_SESION' }));
  });

  it('consultar no escribe nada', async () => {
    await scenario();
    const size = () => [t.db.select({ n: count() }).from(ticketEvents).get()!.n, t.db.select({ n: count() }).from(outbox).get()!.n];
    const before = size();
    report.report('2026-11-24', null);
    report.report('2026-11-23', pepe.id);
    expect(size()).toEqual(before);
  });
});
