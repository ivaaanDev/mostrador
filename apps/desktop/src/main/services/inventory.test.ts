import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { CurrentOperator } from '@pos/contracts';
import { auditLog, cashSessions, departments, outbox, products, stockMovements } from '../db/schema';
import { CatalogService } from './catalog';
import { InventoryService } from './inventory';
import { openTestDb, seedOperator, seedProduct, type TestDb } from './test-db';

let t: TestDb;
let inv: InventoryService;
let who: CurrentOperator | null;
let admin: CurrentOperator;
let lola: CurrentOperator;

const asOperator = (row: Awaited<ReturnType<typeof seedOperator>>): CurrentOperator => ({
  id: row.id, name: row.name, role: row.role, permissions: row.permissions, mustChangePassword: false,
});
const prod = (id: string) => t.db.select().from(products).where(eq(products.id, id)).get()!;
const movements = (id: string) => t.db.select().from(stockMovements).where(eq(stockMovements.productId, id)).all();
const sum = (id: string) => movements(id).reduce((a, m) => a + m.qty, 0);
const code = (fn: () => unknown): string | null => {
  try { fn(); return null; } catch (err) { return (err as { code?: string }).code ?? 'OTRO'; }
};
const add = (productId: string, qty: number, costCents: number | null = null, movementId = randomUUID()) =>
  inv.addStock({ movementId, productId, qty, costCents });
const count = (productId: string, countedQty: number, reason = 'Conteo', movementId = randomUUID()) =>
  inv.countAdjust({ movementId, productId, countedQty, reason });

beforeEach(async () => {
  t = openTestDb();
  admin = asOperator(await seedOperator(t.db, { name: 'Mary', role: 'admin' }));
  lola = asOperator(await seedOperator(t.db, { name: 'Lola', role: 'cajero', permissions: ['venta.cobrar'] }));
  who = admin;
  const catalog = new CatalogService(t.db, t.audit, { current: () => who });
  inv = new InventoryService(t.db, t.audit, { current: () => who }, catalog);
});
afterEach(() => t.cleanup());

describe('agregar a inventario', () => {
  it('suma la existencia, guarda el costo del movimiento y actualiza el último costo', () => {
    const p = seedProduct(t.db, { description: 'Café', stockQty: 5, costCents: 1000 });
    const r = add(p.id, 10, 1250);
    expect(r).toMatchObject({ type: 'entrada', qty: 10, costCents: 1250, stockQty: 15, unit: 'pieza' });
    expect(prod(p.id)).toMatchObject({ stockQty: 15, costCents: 1250 });
    expect(movements(p.id)).toHaveLength(1);
    const queued = t.db.select().from(outbox).all();
    expect(queued.filter((o) => o.entity === 'stock_movements')).toHaveLength(1);
    expect(queued.filter((o) => o.entity === 'products')).toHaveLength(1);
  });

  it('granel: llega en gramos y el costo es por kilo', () => {
    const p = seedProduct(t.db, { description: 'Frijol', unit: 'granel', stockQty: 500 });
    const r = add(p.id, 25_000, 3200);
    expect(r).toMatchObject({ qty: 25_000, stockQty: 25_500, unit: 'granel' });
    expect(prod(p.id).costCents).toBe(3200);
  });

  it('costo 0 se guarda como null y no pisa el último costo; sin costo tampoco', () => {
    const p = seedProduct(t.db, { description: 'Café', costCents: 1000 });
    expect(add(p.id, 3, 0).costCents).toBeNull();
    expect(add(p.id, 3, null).costCents).toBeNull();
    expect(prod(p.id)).toMatchObject({ costCents: 1000, stockQty: 6 });
    expect(movements(p.id).every((m) => m.costCents === null)).toBe(true);
    expect(t.db.select().from(outbox).all().filter((o) => o.entity === 'products')).toHaveLength(0);
  });

  it('cantidad cero, negativa o con decimales: VALIDACION; producto inexistente: NO_ENCONTRADO', () => {
    const p = seedProduct(t.db, { description: 'Café' });
    expect(code(() => add(p.id, 0))).toBe('VALIDACION');
    expect(code(() => add(p.id, -2))).toBe('VALIDACION');
    expect(code(() => add(p.id, 1.5))).toBe('VALIDACION');
    expect(code(() => add(randomUUID(), 1))).toBe('NO_ENCONTRADO');
    expect(movements(p.id)).toHaveLength(0);
  });

  it('funciona con la caja cerrada (no mueve efectivo)', () => {
    expect(t.db.select().from(cashSessions).all()).toHaveLength(0);
    const p = seedProduct(t.db, { description: 'Café' });
    expect(add(p.id, 4, 900).stockQty).toBe(4);
  });

  it('mismo movementId no duplica; con otro producto o tipo es CONFLICTO', () => {
    const p = seedProduct(t.db, { description: 'Café' });
    const other = seedProduct(t.db, { description: 'Azúcar' });
    const id = randomUUID();
    add(p.id, 10, 1000, id);
    const again = add(p.id, 10, 1000, id);
    expect(again.stockQty).toBe(10);
    expect(movements(p.id)).toHaveLength(1);
    expect(t.db.select().from(outbox).all().filter((o) => o.entity === 'stock_movements')).toHaveLength(1);
    expect(code(() => add(other.id, 10, null, id))).toBe('CONFLICTO');
    expect(code(() => count(p.id, 3, 'x', id))).toBe('CONFLICTO');
    expect(prod(p.id).stockQty).toBe(10);
  });

  it('si falla el costo no queda el movimiento (atómico)', () => {
    const p = seedProduct(t.db, { description: 'Café' });
    t.sqlite.exec(`CREATE TRIGGER falla BEFORE UPDATE OF cost_cents ON products BEGIN SELECT RAISE(ABORT, 'falla'); END`);
    expect(code(() => add(p.id, 5, 700))).not.toBeNull();
    expect(movements(p.id)).toHaveLength(0);
    expect(prod(p.id).stockQty).toBe(0);
  });
});

describe('ajuste por conteo', () => {
  it('diferencia exacta, positiva y negativa, con motivo', () => {
    const p = seedProduct(t.db, { description: 'Café', stockQty: 10 });
    expect(count(p.id, 14, 'Encontré una caja')).toMatchObject({ type: 'ajuste', qty: 4, stockQty: 14, reason: 'Encontré una caja' });
    expect(count(p.id, 6, 'Merma')).toMatchObject({ qty: -8, stockQty: 6 });
    expect(count(p.id, 0, 'Se acabó')).toMatchObject({ qty: -6, stockQty: 0 });
    expect(prod(p.id).stockQty).toBe(sum(p.id) + 10);
  });

  it('parte de una existencia negativa', () => {
    const p = seedProduct(t.db, { description: 'Café', stockQty: -3 });
    expect(count(p.id, 2).qty).toBe(5);
    expect(prod(p.id).stockQty).toBe(2);
  });

  it('diferencia 0: VALIDACION «La existencia ya es esa» y no escribe', () => {
    const p = seedProduct(t.db, { description: 'Café', stockQty: 7 });
    let message = '';
    try { count(p.id, 7); } catch (err) { message = (err as Error).message; }
    expect(message).toBe('La existencia ya es esa.');
    expect(code(() => count(p.id, 7))).toBe('VALIDACION');
    expect(movements(p.id)).toHaveLength(0);
  });

  it('conteo negativo o con decimales y motivo vacío o de más: VALIDACION', () => {
    const p = seedProduct(t.db, { description: 'Café', stockQty: 7 });
    expect(code(() => count(p.id, -1))).toBe('VALIDACION');
    expect(code(() => count(p.id, 2.5))).toBe('VALIDACION');
    expect(code(() => count(p.id, 3, '   '))).toBe('VALIDACION');
    expect(code(() => count(p.id, 3, 'x'.repeat(121)))).toBe('VALIDACION');
    expect(count(p.id, 3, 'x'.repeat(120)).stockQty).toBe(3);
  });

  it('funciona con la caja cerrada', () => {
    const p = seedProduct(t.db, { description: 'Café', stockQty: 7 });
    expect(t.db.select().from(cashSessions).all()).toHaveLength(0);
    expect(count(p.id, 9).stockQty).toBe(9);
  });

  it('mismo movementId no duplica ni vuelve a calcular contra la existencia nueva', () => {
    const p = seedProduct(t.db, { description: 'Café', stockQty: 10 });
    const id = randomUUID();
    count(p.id, 4, 'Conteo', id);
    const again = count(p.id, 4, 'Conteo', id);
    expect(again).toMatchObject({ qty: -6, stockQty: 4 });
    expect(movements(p.id)).toHaveLength(1);
    // Aunque la existencia cambie entre intentos, el reintento responde el movimiento original.
    add(p.id, 5);
    expect(count(p.id, 4, 'Conteo', id).qty).toBe(-6);
    expect(prod(p.id).stockQty).toBe(9);
  });

  it('anota el motivo en la bitácora', () => {
    const p = seedProduct(t.db, { description: 'Café', stockQty: 10 });
    count(p.id, 4, 'Merma');
    expect(t.db.select().from(auditLog).all().some((a) => a.action === 'inventario.ajuste')).toBe(true);
  });
});

describe('productos bajos en inventario', () => {
  const dept = () => t.db.select().from(departments).all();

  it('incluye existencia ≤ mínimo; excluye mínimo 0, inactivos y los que están por encima', () => {
    const igual = seedProduct(t.db, { description: 'Igual', stockQty: 5 });
    const menor = seedProduct(t.db, { description: 'Menor', stockQty: 2 });
    const negativo = seedProduct(t.db, { description: 'Negativo', stockQty: -4 });
    const arriba = seedProduct(t.db, { description: 'Arriba', stockQty: 6 });
    const sinMinimo = seedProduct(t.db, { description: 'Sin mínimo', stockQty: 0 });
    const inactivo = seedProduct(t.db, { description: 'Inactivo', stockQty: 0, active: false });
    for (const p of [igual, menor, negativo, arriba, inactivo]) t.db.update(products).set({ minStock: 5 }).where(eq(products.id, p.id)).run();
    const rows = inv.lowStock();
    expect(rows.map((r) => r.description)).toEqual(['Negativo', 'Menor', 'Igual']);
    expect(rows.map((r) => r.missingQty)).toEqual([9, 3, 0]);
    expect(rows.map((r) => r.id)).not.toContain(sinMinimo.id);
  });

  it('muestra existencia y mínimo con su unidad (granel en gramos) y el departamento', () => {
    const p = seedProduct(t.db, { description: 'Frijol', unit: 'granel', stockQty: 1500 });
    t.db.update(products).set({ minStock: 5000 }).where(eq(products.id, p.id)).run();
    expect(inv.lowStock()[0]).toMatchObject({ unit: 'granel', stockQty: 1500, minStock: 5000, missingQty: 3500, departmentName: 'Sin departamento' });
  });

  it('filtra por departamento', () => {
    const abarrotes = dept().find((d) => d.nameKey === 'abarrotes')!;
    const a = seedProduct(t.db, { description: 'A', departmentId: abarrotes.id });
    const b = seedProduct(t.db, { description: 'B' });
    for (const p of [a, b]) t.db.update(products).set({ minStock: 2 }).where(eq(products.id, p.id)).run();
    expect(inv.lowStock({ departmentId: abarrotes.id }).map((r) => r.id)).toEqual([a.id]);
    expect(inv.lowStock({ departmentId: null })).toHaveLength(2);
  });

  it('una entrada que supera el mínimo saca al producto de la lista', () => {
    const p = seedProduct(t.db, { description: 'A' });
    t.db.update(products).set({ minStock: 4 }).where(eq(products.id, p.id)).run();
    expect(inv.lowStock()).toHaveLength(1);
    add(p.id, 5);
    expect(inv.lowStock()).toHaveLength(0);
  });
});

describe('permisos', () => {
  it('el cajero recibe SIN_PERMISO en los tres y no se escribe nada', () => {
    const p = seedProduct(t.db, { description: 'Café', stockQty: 3 });
    who = lola;
    expect(code(() => add(p.id, 1))).toBe('SIN_PERMISO');
    expect(code(() => count(p.id, 1))).toBe('SIN_PERMISO');
    expect(code(() => inv.lowStock())).toBe('SIN_PERMISO');
    expect(movements(p.id)).toHaveLength(0);
    expect(t.db.select().from(auditLog).all().filter((a) => a.action === 'permiso.denegado')).toHaveLength(3);
  });

  it('sin sesión es SIN_SESION', () => {
    who = null;
    expect(code(() => inv.lowStock())).toBe('SIN_SESION');
    expect(code(() => add(randomUUID(), 1))).toBe('SIN_SESION');
  });
});
