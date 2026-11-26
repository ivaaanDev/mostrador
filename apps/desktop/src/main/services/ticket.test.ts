import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CurrentOperator, TicketState } from '@pos/contracts';
import { openDatabase } from '../db';
import { auditLog, drafts, outbox, products, stockMovements, ticketEvents } from '../db/schema';
import { MAX_OPEN_TICKETS, TicketService } from './ticket';
import { MIGRATIONS, migrationsUpTo, openTestDb, removeDir, seedOperator, seedProduct, type TestDb } from './test-db';

let t: TestDb;
let clock: number;
let who: CurrentOperator;
let cashOpen: boolean;
let emitted: TicketState[];
let admin: CurrentOperator;

const asOperator = (row: Awaited<ReturnType<typeof seedOperator>>): CurrentOperator => ({
  id: row.id, name: row.name, role: row.role, permissions: row.permissions, mustChangePassword: false,
});

const make = () => new TicketService(t.db, t.audit, { current: () => who }, { isOpen: () => cashOpen }, (s) => emitted.push(s), () => clock);
const events = () => t.db.select().from(ticketEvents).orderBy(sql`rowid`).all();
const eventOutbox = () => t.db.select().from(outbox).where(eq(outbox.entity, 'ticket_events')).all();
const sumOf = (rows: Array<{ amountCents: number }>) => rows.reduce((a, e) => a + e.amountCents, 0);
const only = <T>(rows: readonly T[]): T => { expect(rows).toHaveLength(1); return rows[0]!; };

const rejects = (fn: () => unknown, code: string, message?: RegExp) => {
  try { fn(); } catch (err) {
    expect(err).toMatchObject({ name: 'PosError', code });
    if (message) expect((err as Error).message).toMatch(message);
    return;
  }
  throw new Error(`Debía fallar con ${code}`);
};

beforeEach(async () => {
  t = openTestDb();
  clock = Date.parse('2026-11-19T18:00:00Z');
  cashOpen = true;
  emitted = [];
  admin = asOperator(await seedOperator(t.db, { name: 'Doña Mary', role: 'admin' }));
  who = admin;
});
afterEach(() => t.cleanup());

describe('agregar', () => {
  it('escanear dos veces el mismo producto suma al renglón, y cada escaneo deja su evento', () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    const svc = make();
    const first = svc.addBarcode('7501', 'escaner');
    const second = svc.addBarcode('7501', 'escaner');

    expect(first.outcome).toBe('agregado');
    if (second.outcome !== 'agregado') throw new Error('debía agregar');
    const line = only(second.state.active.lines);
    expect(line).toMatchObject({ description: 'Sabritas', code: '7501', qty: 2, unitPriceCents: 1850, amountCents: 3700 });
    expect(second.state.active.totalCents).toBe(3700);
    expect(second.state.lastLineId).toBe(line.id);

    const rows = events();
    expect(rows.map((e) => [e.type, e.source, e.qty, e.amountCents])).toEqual([
      ['agregado', 'escaner', 1, 1850],
      ['agregado', 'escaner', 1, 1850],
    ]);
    expect(rows[0]).toMatchObject({ lineId: line.id, code: '7501', description: 'Sabritas', unitPriceCents: 1850, operatorId: admin.id, businessDate: '2026-11-19' });
    expect(eventOutbox()).toHaveLength(2);
    expect(emitted).toHaveLength(2);
  });

  it('INS Varios: la cantidad entra de una vez, como un solo evento', () => {
    seedProduct(t.db, { description: 'Refresco', barcodes: ['111'], priceCents: 1500 });
    const result = make().addBarcode('111', 'teclado', 3);
    if (result.outcome !== 'agregado') throw new Error('debía agregar');
    expect(only(result.state.active.lines)).toMatchObject({ qty: 3, amountCents: 4500 });
    expect(only(events())).toMatchObject({ type: 'agregado', source: 'teclado', qty: 3, amountCents: 4500 });
  });

  it('un código inexistente o de un producto desactivado deja su evento y no toca el ticket', () => {
    seedProduct(t.db, { description: 'Viejito', barcodes: ['999'], active: false });
    const svc = make();
    expect(svc.addBarcode('000', 'escaner')).toEqual({ outcome: 'no_encontrado', reason: 'no_existe' });
    expect(svc.addBarcode('999', 'escaner')).toEqual({ outcome: 'no_encontrado', reason: 'desactivado' });

    expect(svc.get().active.lines).toHaveLength(0);
    expect(events().map((e) => [e.type, e.description, e.code, e.qty, e.amountCents, e.lineId])).toEqual([
      ['no_encontrado', 'Código 000', '000', 0, 0, null],
      ['no_encontrado', 'Viejito', '999', 0, 0, null],
    ]);
    expect(eventOutbox()).toHaveLength(2);
    expect(emitted).toHaveLength(0); // el ticket no cambió: nada que avisar
  });

  it('un granel escaneado pide peso o importe y todavía no escribe nada', () => {
    seedProduct(t.db, { description: 'Jamón', barcodes: ['222'], unit: 'granel', priceCents: 18000 });
    const result = make().addBarcode('222', 'escaner');
    expect(result).toMatchObject({ outcome: 'pide_granel', product: { description: 'Jamón', unit: 'granel' } });
    expect(events()).toHaveLength(0);
    expect(emitted).toHaveLength(0);
  });

  it('granel por importe: el importe es exactamente lo tecleado y los gramos salen enteros', () => {
    const jamon = seedProduct(t.db, { description: 'Jamón', unit: 'granel', priceCents: 18000, barcodes: ['222'] });
    const state = make().addProduct({ productId: jamon.id, source: 'escaner', amountCents: 2000 });
    expect(only(state.active.lines)).toMatchObject({ unit: 'granel', qty: 111, amountCents: 2000, code: '222' });
    expect(only(events())).toMatchObject({ type: 'agregado', qty: 111, amountCents: 2000, unitPriceCents: 18000 });
  });

  it('granel por kilos: 0.750 kg a $180 el kilo = $135.00; cada pesada es otro renglón', () => {
    const jamon = seedProduct(t.db, { description: 'Jamón', unit: 'granel', priceCents: 18000 });
    const svc = make();
    svc.addProduct({ productId: jamon.id, source: 'busqueda', grams: 750 });
    const state = svc.addProduct({ productId: jamon.id, source: 'busqueda', grams: 250 });
    expect(state.active.lines.map((l) => [l.qty, l.amountCents])).toEqual([[750, 13500], [250, 4500]]);
  });

  it('el granel necesita peso o importe (uno solo) y no admite piezas; la pieza no admite peso', () => {
    const jamon = seedProduct(t.db, { description: 'Jamón', unit: 'granel', priceCents: 18000 });
    const pieza = seedProduct(t.db, { description: 'Galletas' });
    const svc = make();
    rejects(() => svc.addProduct({ productId: jamon.id, source: 'busqueda' }), 'VALIDACION');
    rejects(() => svc.addProduct({ productId: jamon.id, source: 'busqueda', grams: 100, amountCents: 500 }), 'VALIDACION');
    rejects(() => svc.addProduct({ productId: jamon.id, source: 'busqueda', qty: 2 }), 'VALIDACION');
    rejects(() => svc.addProduct({ productId: pieza.id, source: 'busqueda', grams: 100 }), 'VALIDACION');
    expect(events()).toHaveLength(0);
  });

  it('artículo común: sin producto, con su evento y sin tocar la existencia', () => {
    const state = make().addCommon({ description: 'Bolsa de hielo', priceCents: 2500, qty: 2 });
    expect(only(state.active.lines)).toMatchObject({ productId: null, code: null, stockQty: null, amountCents: 5000 });
    expect(only(events())).toMatchObject({ type: 'agregado', source: 'comun', productId: null, code: null, qty: 2, amountCents: 5000 });
    expect(t.db.select().from(stockMovements).all()).toHaveLength(0);
  });

  it('la existencia se muestra pero no se descuenta; con 0 o negativa se vende igual', () => {
    const sinExistencia = seedProduct(t.db, { description: 'Agotado', barcodes: ['333'], stockQty: -2 });
    const svc = make();
    const result = svc.addBarcode('333', 'escaner');
    if (result.outcome !== 'agregado') throw new Error('debía agregar');
    expect(only(result.state.active.lines).stockQty).toBe(-2);
    expect(t.db.select().from(products).where(eq(products.id, sinExistencia.id)).get()?.stockQty).toBe(-2);
    expect(t.db.select().from(stockMovements).all()).toHaveLength(0);
  });

  it('el precio se congela al agregar aunque el catálogo cambie después', () => {
    const p = seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, wholesalePriceCents: 1700 });
    const svc = make();
    svc.addBarcode('7501', 'escaner');
    t.db.update(products).set({ priceCents: 2500, wholesalePriceCents: 2300 }).where(eq(products.id, p.id)).run();

    // Escanear otra vez suma al mismo renglón, con el precio de la primera vez.
    const again = svc.addBarcode('7501', 'escaner');
    if (again.outcome !== 'agregado') throw new Error('debía agregar');
    expect(only(again.state.active.lines)).toMatchObject({ qty: 2, unitPriceCents: 1850, amountCents: 3700 });

    // Mayoreo también usa el precio de mayoreo congelado.
    const wholesale = svc.toggleWholesale(only(again.state.active.lines).id);
    expect(only(wholesale.active.lines)).toMatchObject({ unitPriceCents: 1700, amountCents: 3400 });

    // Un renglón nuevo, en otro ticket, ya toma el precio nuevo.
    svc.park();
    const fresh = svc.addBarcode('7501', 'escaner');
    if (fresh.outcome !== 'agregado') throw new Error('debía agregar');
    expect(only(fresh.state.active.lines).unitPriceCents).toBe(2500);
  });

  it('con el mismo producto en mayoreo, escanear crea otro renglón (no se mezclan los precios)', () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, wholesalePriceCents: 1700 });
    const svc = make();
    const first = svc.addBarcode('7501', 'escaner');
    if (first.outcome !== 'agregado') throw new Error('debía agregar');
    svc.toggleWholesale(only(first.state.active.lines).id);
    const second = svc.addBarcode('7501', 'escaner');
    if (second.outcome !== 'agregado') throw new Error('debía agregar');
    expect(second.state.active.lines.map((l) => [l.priceMode, l.qty, l.unitPriceCents])).toEqual([['mayoreo', 1, 1700], ['menudeo', 1, 1850]]);
  });
});

describe('cambiar un renglón', () => {
  const setup = () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, wholesalePriceCents: 1700 });
    const svc = make();
    const added = svc.addBarcode('7501', 'escaner');
    if (added.outcome !== 'agregado') throw new Error('debía agregar');
    return { svc, line: only(added.state.active.lines) };
  };

  it('«+» suma 1 y deja exactamente un evento «cantidad» con el importe de ese uno', () => {
    const { svc, line } = setup();
    const before = events().length;
    const state = svc.setQuantity(line.id, 1);
    expect(only(state.active.lines)).toMatchObject({ qty: 2, amountCents: 3700 });
    const added = events().slice(before);
    expect(added.map((e) => [e.type, e.source, e.qty, e.amountCents])).toEqual([['cantidad', 'teclado', 1, 1850]]);
  });

  it('«−» resta 1 con su evento en negativo, y no baja de 1', () => {
    const { svc, line } = setup();
    svc.setQuantity(line.id, 1);
    const state = svc.setQuantity(line.id, -1);
    expect(only(state.active.lines).qty).toBe(1);
    expect(events().at(-1)).toMatchObject({ type: 'cantidad', qty: -1, amountCents: -1850 });

    const count = events().length;
    rejects(() => svc.setQuantity(line.id, -1), 'VALIDACION', /Supr/);
    expect(events()).toHaveLength(count);
  });

  it('«+» no aplica al granel', () => {
    const jamon = seedProduct(t.db, { description: 'Jamón', unit: 'granel', priceCents: 18000 });
    const svc = make();
    const state = svc.addProduct({ productId: jamon.id, source: 'busqueda', grams: 500 });
    const count = events().length;
    rejects(() => svc.setQuantity(only(state.active.lines).id, 1), 'VALIDACION');
    expect(events()).toHaveLength(count);
  });

  it('F11 alterna el precio de ese renglón y guarda el precio de antes y el de ahora', () => {
    const { svc, line } = setup();
    svc.setQuantity(line.id, 1);
    const on = svc.toggleWholesale(line.id);
    expect(only(on.active.lines)).toMatchObject({ priceMode: 'mayoreo', unitPriceCents: 1700, amountCents: 3400 });
    expect(events().at(-1)).toMatchObject({ type: 'mayoreo', unitPriceCents: 1700, previousUnitPriceCents: 1850, qty: 0, amountCents: -300 });

    svc.toggleWholesale(line.id);
    expect(events().at(-1)).toMatchObject({ unitPriceCents: 1850, previousUnitPriceCents: 1700, amountCents: 300 });
  });

  it('un producto sin precio de mayoreo avisa y no escribe nada', () => {
    seedProduct(t.db, { description: 'Sin mayoreo', barcodes: ['444'] });
    const svc = make();
    const added = svc.addBarcode('444', 'escaner');
    if (added.outcome !== 'agregado') throw new Error('debía agregar');
    const count = events().length;
    rejects(() => svc.toggleWholesale(only(added.state.active.lines).id), 'VALIDACION', /no tiene precio de mayoreo/);
    expect(events()).toHaveLength(count);
  });

  it('borrar un renglón deja su cantidad e importe completos, en negativo', () => {
    const { svc, line } = setup();
    svc.setQuantity(line.id, 1);
    const state = svc.removeLine(line.id);
    expect(state.active.lines).toHaveLength(0);
    expect(events().at(-1)).toMatchObject({ type: 'borrado', lineId: line.id, qty: -2, amountCents: -3700, unitPriceCents: 1850 });
  });

  it('un renglón que ya no existe da NO_ENCONTRADO', () => {
    const { svc } = setup();
    rejects(() => svc.removeLine(crypto.randomUUID()), 'NO_ENCONTRADO');
  });
});

describe('cada intención deja exactamente su evento', () => {
  it('una secuencia completa, con la misma cantidad de filas en outbox', () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, wholesalePriceCents: 1700 });
    seedProduct(t.db, { description: 'Jamón', unit: 'granel', priceCents: 18000 });
    const jamon = t.db.select().from(products).where(eq(products.description, 'Jamón')).get()!;
    const svc = make();

    const a = svc.addBarcode('7501', 'escaner');                                   // agregado
    if (a.outcome !== 'agregado') throw new Error('debía agregar');
    const id = only(a.state.active.lines).id;
    svc.setQuantity(id, 1);                                                        // cantidad
    svc.toggleWholesale(id);                                                       // mayoreo
    svc.addProduct({ productId: jamon.id, source: 'busqueda', amountCents: 2000 }); // agregado
    svc.addCommon({ description: 'Hielo', priceCents: 2500, qty: 1 });             // agregado (común)
    svc.removeLine(id);                                                            // borrado
    svc.addBarcode('nada', 'teclado');                                             // no_encontrado
    svc.deleteActive();                                                            // ticket_eliminado ×2

    expect(events().map((e) => [e.type, e.source])).toEqual([
      ['agregado', 'escaner'], ['cantidad', 'teclado'], ['mayoreo', 'teclado'], ['agregado', 'busqueda'],
      ['agregado', 'comun'], ['borrado', 'teclado'], ['no_encontrado', 'teclado'],
      ['ticket_eliminado', 'teclado'], ['ticket_eliminado', 'teclado'],
    ]);
    expect(eventOutbox()).toHaveLength(events().length);
  });

  it('la fecha de negocio es la de México, no la del día UTC', () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'] });
    clock = Date.parse('2026-11-20T03:30:00Z'); // 21:30 del 19 en la Ciudad de México
    make().addBarcode('7501', 'escaner');
    expect(only(events()).businessDate).toBe('2026-11-19');
  });
});

describe('eventos con signo (para «Escaneado y no cobrado»)', () => {
  it('tras agregar, restar, borrar y eliminar el ticket, lo negativo suma exactamente lo que se quitó', () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['A'], priceCents: 1850, wholesalePriceCents: 1700 });
    seedProduct(t.db, { description: 'Refresco', barcodes: ['B'], priceCents: 1500 });
    seedProduct(t.db, { description: 'Galletas', barcodes: ['C'], priceCents: 1000 });
    const svc = make();
    const add = (code: string, qty = 1) => {
      const r = svc.addBarcode(code, 'escaner', qty);
      if (r.outcome !== 'agregado') throw new Error('debía agregar');
      return r.state;
    };
    add('A', 3); // 5550
    add('B', 2); // 3000
    const state = add('C');  // 1000
    const [a, b] = state.active.lines;

    svc.setQuantity(a!.id, -1);   // quita 1850
    svc.removeLine(b!.id);        // quita 3000
    expect(sumOf(events().filter((e) => e.amountCents < 0))).toBe(-1850 - 3000);

    // Lo que queda en el ticket es la suma de TODOS los eventos.
    const remaining = svc.get().active;
    expect(remaining.totalCents).toBe(3700 + 1000);
    expect(sumOf(events())).toBe(remaining.totalCents);

    svc.deleteActive(); // un evento por renglón
    const gone = events().filter((e) => e.type === 'ticket_eliminado');
    expect(gone).toHaveLength(2);
    expect(gone.map((e) => [e.qty, e.amountCents]).sort()).toEqual([[-1, -1000], [-2, -3700]].sort());
    expect(sumOf(events().filter((e) => e.amountCents < 0))).toBe(-(5550 + 3000 + 1000));
    expect(sumOf(events())).toBe(0); // todo lo que entró, salió
    expect(events().filter((e) => e.qty < 0).reduce((n, e) => n + e.qty, 0)).toBe(-(3 + 2 + 1));
  });

  it('con mayoreo en medio, la suma de los importes sigue siendo el total del ticket', () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['A'], priceCents: 1850, wholesalePriceCents: 1700 });
    seedProduct(t.db, { description: 'Jamón', unit: 'granel', priceCents: 18000, wholesalePriceCents: 15000 });
    const jamon = t.db.select().from(products).where(eq(products.description, 'Jamón')).get()!;
    const svc = make();
    const r = svc.addBarcode('A', 'escaner', 4);
    if (r.outcome !== 'agregado') throw new Error('debía agregar');
    const lineA = only(r.state.active.lines).id;
    const g = svc.addProduct({ productId: jamon.id, source: 'busqueda', amountCents: 2000 });
    const lineJ = g.active.lines[1]!.id;

    svc.toggleWholesale(lineA);
    svc.toggleWholesale(lineJ); // por importe: sigue valiendo $20.00, cambian los gramos
    svc.toggleWholesale(lineA);
    const total = svc.get().active.totalCents;
    expect(total).toBe(4 * 1850 + 2000);
    expect(sumOf(events())).toBe(total);
    // El evento de mayoreo del granel por importe lleva la diferencia de gramos (111 → 133) y 0 de importe.
    expect(events().filter((e) => e.type === 'mayoreo' && e.lineId === lineJ)).toMatchObject([{ qty: 22, amountCents: 0, unitPriceCents: 15000, previousUnitPriceCents: 18000 }]);
  });

  it('eliminar un ticket de 3 renglones escribe 3 eventos, uno por renglón', () => {
    seedProduct(t.db, { description: 'A', barcodes: ['A'], priceCents: 100 });
    seedProduct(t.db, { description: 'B', barcodes: ['B'], priceCents: 200 });
    const svc = make();
    svc.addBarcode('A', 'escaner');
    svc.addBarcode('B', 'escaner', 2);
    svc.addCommon({ description: 'Hielo', priceCents: 300, qty: 1 });
    const before = events().length;
    const state = svc.deleteActive();
    const gone = events().slice(before);
    expect(gone.map((e) => [e.type, e.description, e.qty, e.amountCents])).toEqual([
      ['ticket_eliminado', 'A', -1, -100], ['ticket_eliminado', 'B', -2, -400], ['ticket_eliminado', 'Hielo', -1, -300],
    ]);
    expect(new Set(gone.map((e) => e.ticketId)).size).toBe(1);
    expect(state.active.lines).toHaveLength(0);
    expect(state.tickets).toHaveLength(1);
  });
});

describe('permisos', () => {
  const asCashier = async (permissions: string[]) => {
    who = asOperator(await seedOperator(t.db, { name: `Rosa ${permissions.join()}`, role: 'cajero', permissions }));
  };

  const withLine = () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850, wholesalePriceCents: 1700 });
    const svc = make();
    const r = svc.addBarcode('7501', 'escaner');
    if (r.outcome !== 'agregado') throw new Error('debía agregar');
    return { svc, id: only(r.state.active.lines).id };
  };

  it('un cajero sin venta.borrarRenglon recibe SIN_PERMISO al borrar y al restar, y no cambia nada', async () => {
    const { svc, id } = withLine();
    svc.setQuantity(id, 1);
    await asCashier([]);
    const count = events().length;
    rejects(() => svc.removeLine(id), 'SIN_PERMISO');
    rejects(() => svc.setQuantity(id, -1), 'SIN_PERMISO');
    expect(events()).toHaveLength(count);
    expect(svc.get().active.lines[0]?.qty).toBe(2);
    expect(t.db.select().from(auditLog).where(eq(auditLog.action, 'permiso.denegado')).all()).toHaveLength(2);
    // Sumar sí puede: es vender.
    expect(only(svc.setQuantity(id, 1).active.lines).qty).toBe(3);
  });

  it('con el permiso, el cajero borra y resta', async () => {
    const { svc, id } = withLine();
    svc.setQuantity(id, 1);
    await asCashier(['venta.borrarRenglon']);
    expect(only(svc.setQuantity(id, -1).active.lines).qty).toBe(1);
    expect(svc.removeLine(id).active.lines).toHaveLength(0);
  });

  it('mayoreo, artículo común y eliminar el ticket piden su permiso', async () => {
    const { svc, id } = withLine();
    await asCashier([]);
    rejects(() => svc.toggleWholesale(id), 'SIN_PERMISO');
    rejects(() => svc.addCommon({ description: 'Hielo', priceCents: 100, qty: 1 }), 'SIN_PERMISO');
    rejects(() => svc.deleteActive(), 'SIN_PERMISO');
    expect(events()).toHaveLength(1);

    await asCashier(['venta.mayoreo', 'venta.articuloComun', 'venta.eliminarTicket']);
    expect(only(svc.toggleWholesale(id).active.lines).priceMode).toBe('mayoreo');
    expect(svc.addCommon({ description: 'Hielo', priceCents: 100, qty: 1 }).active.lines).toHaveLength(2);
    expect(svc.deleteActive().active.lines).toHaveLength(0);
  });

  it('un ticket vacío se descarta sin permiso y sin evento', async () => {
    const svc = make();
    svc.get();
    await asCashier([]);
    expect(svc.deleteActive().active.lines).toHaveLength(0);
    expect(events()).toHaveLength(0);
  });

  it('sin sesión, SIN_SESION', () => {
    const svc = new TicketService(t.db, t.audit, { current: () => null }, { isOpen: () => true }, () => undefined, () => clock);
    rejects(() => svc.get(), 'SIN_SESION');
    rejects(() => svc.addBarcode('1', 'escaner'), 'SIN_SESION');
  });

  it('con la caja cerrada no se vende: CONFLICTO y no queda nada', () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'] });
    cashOpen = false;
    const svc = make();
    rejects(() => svc.addBarcode('7501', 'escaner'), 'CONFLICTO', /Abre la caja/);
    rejects(() => svc.addCommon({ description: 'Hielo', priceCents: 100, qty: 1 }), 'CONFLICTO');
    expect(events()).toHaveLength(0);
    expect(t.db.select().from(drafts).all()).toHaveLength(0);
  });
});

describe('una falla a media transacción no deja nada', () => {
  it('si falla el outbox, no quedan ni el cambio del ticket ni el evento, y no se avisa a la ventana', () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1850 });
    const svc = make();
    svc.addBarcode('7501', 'escaner');
    const ticketBefore = JSON.stringify(t.db.select().from(drafts).all());
    const eventsBefore = events().length;
    const outboxBefore = t.db.select().from(outbox).all().length;
    const emittedBefore = emitted.length;

    t.sqlite.exec("CREATE TEMP TRIGGER falla_outbox BEFORE INSERT ON main.outbox WHEN NEW.entity = 'ticket_events' BEGIN SELECT RAISE(ABORT, 'falla de prueba'); END;");
    try {
      expect(() => svc.addBarcode('7501', 'escaner')).toThrow(/falla de prueba/);
      expect(() => svc.addCommon({ description: 'Hielo', priceCents: 100, qty: 1 })).toThrow(/falla de prueba/);
    } finally {
      t.sqlite.exec('DROP TRIGGER falla_outbox');
    }

    expect(JSON.stringify(t.db.select().from(drafts).all())).toBe(ticketBefore);
    expect(events()).toHaveLength(eventsBefore);
    expect(t.db.select().from(outbox).all()).toHaveLength(outboxBefore);
    expect(emitted).toHaveLength(emittedBefore);
    expect(only(svc.get().active.lines).qty).toBe(1);
  });
});

describe('ticket_events solo se agrega', () => {
  it('los dos triggers existen en sqlite_master', () => {
    const triggers = t.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'ticket_events' ORDER BY name").all();
    expect(triggers).toEqual([{ name: 'ticket_events_no_delete' }, { name: 'ticket_events_no_update' }]);
  });

  it('editar o borrar un evento aborta', () => {
    seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'] });
    make().addBarcode('7501', 'escaner');
    expect(() => t.sqlite.prepare('UPDATE ticket_events SET qty = 99').run()).toThrow(/solo se agrega/);
    expect(() => t.sqlite.prepare('DELETE FROM ticket_events').run()).toThrow(/solo se agrega/);
    expect(only(events()).qty).toBe(1);
  });
});

describe('varios tickets', () => {
  const scanInto = (svc: TicketService, code: string) => {
    const r = svc.addBarcode(code, 'escaner');
    if (r.outcome !== 'agregado') throw new Error('debía agregar');
    return r.state;
  };

  it('F6 deja el ticket pendiente y abre uno vacío; F5 vuelve; todo queda guardado', () => {
    seedProduct(t.db, { description: 'A', barcodes: ['A'], priceCents: 100 });
    seedProduct(t.db, { description: 'B', barcodes: ['B'], priceCents: 200 });
    const svc = make();
    const first = scanInto(svc, 'A').active;
    const parked = svc.park();
    expect(parked.active.lines).toHaveLength(0);
    expect(parked.active.number).toBe(2);
    expect(parked.tickets.map((x) => [x.number, x.lineCount, x.totalCents])).toEqual([[1, 1, 100], [2, 0, 0]]);

    scanInto(svc, 'B');
    const back = svc.switchTo();
    expect(back.active.id).toBe(first.id);
    expect(back.tickets.map((x) => x.lineCount)).toEqual([1, 1]);

    // Una instancia nueva sobre la misma base (reiniciar la app) ve lo mismo.
    const restarted = make().get();
    expect(restarted.active.id).toBe(first.id);
    expect(restarted.tickets).toEqual(back.tickets);
    expect(make().hasItems()).toBe(true);
  });

  it('F6 con el ticket vacío avisa, y F5 con uno solo también', () => {
    const svc = make();
    rejects(() => svc.park(), 'VALIDACION', /vacío/);
    rejects(() => svc.switchTo(), 'CONFLICTO', /No hay otro ticket abierto/);
  });

  it('al dejar un ticket vacío se descarta (sin evento)', () => {
    seedProduct(t.db, { description: 'A', barcodes: ['A'], priceCents: 100 });
    const svc = make();
    scanInto(svc, 'A');
    svc.park();                  // ticket 2, vacío
    const state = svc.switchTo(); // vuelve al 1 y el 2 se descarta
    expect(state.tickets.map((x) => x.number)).toEqual([1]);
    expect(t.db.select().from(drafts).all()).toHaveLength(1);
    expect(events()).toHaveLength(1);
  });

  it(`hay un máximo de ${MAX_OPEN_TICKETS} tickets abiertos`, () => {
    seedProduct(t.db, { description: 'A', barcodes: ['A'], priceCents: 100 });
    const svc = make();
    for (let i = 1; i < MAX_OPEN_TICKETS; i++) { scanInto(svc, 'A'); svc.park(); }
    scanInto(svc, 'A');
    rejects(() => svc.park(), 'CONFLICTO', /tickets abiertos/);
  });

  it('F5 con un id va a ese ticket; uno que ya no existe da NO_ENCONTRADO', () => {
    seedProduct(t.db, { description: 'A', barcodes: ['A'], priceCents: 100 });
    const svc = make();
    const first = scanInto(svc, 'A').active.id;
    scanInto(svc, 'A');
    svc.park();
    scanInto(svc, 'A');
    expect(svc.switchTo(first).active.id).toBe(first);
    rejects(() => svc.switchTo(crypto.randomUUID()), 'NO_ENCONTRADO');
  });

  it('eliminar un ticket pasa a otro abierto, o abre uno vacío si era el único', () => {
    seedProduct(t.db, { description: 'A', barcodes: ['A'], priceCents: 100 });
    const svc = make();
    const first = scanInto(svc, 'A').active.id;
    svc.park();
    scanInto(svc, 'A');
    const afterOne = svc.deleteActive();
    expect(afterOne.active.id).toBe(first);
    const afterAll = svc.deleteActive();
    expect(afterAll.active.id).not.toBe(first);
    expect(afterAll.active.lines).toHaveLength(0);
    expect(afterAll.tickets).toHaveLength(1);
  });
});

describe('rendimiento', () => {
  it('con un ticket de 50 renglones, escanear hasta ticket.changed tarda menos de 100 ms (mediana)', () => {
    for (let i = 0; i < 50; i++) seedProduct(t.db, { description: `Producto ${i}`, barcodes: [`P${i}`], priceCents: 1000 + i });
    const svc = make();
    for (let i = 0; i < 50; i++) svc.addBarcode(`P${i}`, 'escaner');
    expect(svc.get().active.lines).toHaveLength(50);

    const times: number[] = [];
    for (let i = 0; i < 21; i++) {
      const start = performance.now();
      svc.addBarcode(`P${i}`, 'escaner');
      expect(emitted.at(-1)?.active.lines).toHaveLength(50);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    expect(times[10]!).toBeLessThan(100);
  }, 30_000);
});

describe('migración 0003', () => {
  it('se aplica sobre una base de B3: borra los borradores del esqueleto y crea la bitácora, sin violar llaves', async () => {
    const folder = join(t.root, 'viejas');
    const old = openDatabase(join(folder, 'tienda.db'), migrationsUpTo(3, t.root), join(folder, 'respaldos'));
    const rosa = await seedOperator(old.db, { name: 'Rosa' });
    old.sqlite.prepare("INSERT INTO drafts (id, operator_id, data, updated_at) VALUES ('actual', ?, ?, '2026-11-12T12:00:00.000Z')")
      .run(rosa.id, JSON.stringify({ priceList: 'menudeo', lines: [{ productId: '7501055300846', qty: 3 }] }));
    old.sqlite.close();

    const upgraded = openDatabase(join(folder, 'tienda.db'), MIGRATIONS, join(folder, 'respaldos'));
    try {
      expect(upgraded.sqlite.pragma('foreign_key_check')).toEqual([]);
      expect(upgraded.db.select().from(drafts).all()).toHaveLength(0);
      expect(upgraded.db.select().from(ticketEvents).all()).toHaveLength(0);
      expect(upgraded.sqlite.prepare('SELECT name FROM operators WHERE id = ?').get(rosa.id)).toEqual({ name: 'Rosa' });
    } finally {
      upgraded.sqlite.close();
      removeDir(folder);
    }
  });
});
