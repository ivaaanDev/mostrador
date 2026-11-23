import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { outbox, products, stockMovements } from '../db/schema';
import { recordMovement } from './stock';
import { openTestDb, seedOperator, seedProduct, type TestDb } from './test-db';

let t: TestDb;
let operatorId: string;
let productId: string;

const stock = (id = productId) => t.db.select().from(products).where(eq(products.id, id)).get()!.stockQty;
const sumOfMovements = (id = productId) => t.db.select().from(stockMovements).where(eq(stockMovements.productId, id)).all().reduce((a, m) => a + m.qty, 0);
const move = (qty: number, type: Parameters<typeof recordMovement>[1]['type'] = 'entrada', id = productId) =>
  t.db.transaction((tx) => recordMovement(tx, { productId: id, type, qty, operatorId }));

beforeEach(async () => {
  t = openTestDb();
  operatorId = (await seedOperator(t.db, { role: 'admin' })).id;
  productId = seedProduct(t.db, { description: 'Café molido' }).id;
});
afterEach(() => t.cleanup());

describe('existencias', () => {
  it('stock_qty es la suma de los movimientos, con entradas, ventas y devoluciones mezcladas', () => {
    const other = seedProduct(t.db, { description: 'Azúcar' }).id;
    move(100, 'inventario_inicial');
    move(-3, 'venta');
    move(-2, 'venta');
    move(2, 'cancelacion');
    move(40, 'entrada');
    move(-7, 'ajuste');
    move(1, 'devolucion');
    move(25, 'entrada', other);
    expect(stock()).toBe(131);
    expect(stock()).toBe(sumOfMovements());
    expect(stock(other)).toBe(25);
    expect(stock(other)).toBe(sumOfMovements(other));
  });

  it('puede quedar en negativo: vender sin existencia no se bloquea aquí', () => {
    move(-5, 'venta');
    expect(stock()).toBe(-5);
  });

  it('el granel cuenta en gramos enteros', () => {
    const kilo = seedProduct(t.db, { description: 'Frijol a granel', unit: 'granel' }).id;
    move(25_000, 'entrada', kilo);
    move(-350, 'venta', kilo);
    expect(stock(kilo)).toBe(24_650);
  });

  it('si la transacción falla a medias, ni el movimiento ni la caché se quedan', () => {
    move(10);
    expect(() => t.db.transaction((tx) => {
      recordMovement(tx, { productId, type: 'venta', qty: -4, operatorId });
      throw new Error('falló después');
    })).toThrow('falló después');
    expect(stock()).toBe(10);
    expect(sumOfMovements()).toBe(10);
  });

  it('rechaza cantidad cero o con decimales, y un producto que no existe', () => {
    expect(() => move(0)).toThrow(/distinto de cero/);
    expect(() => move(1.5)).toThrow(/entero/);
    expect(() => move(1, 'entrada', crypto.randomUUID())).toThrow(/no existe/);
    expect(stock()).toBe(0);
    expect(t.db.select().from(stockMovements).all()).toHaveLength(0);
  });

  it('cada movimiento queda en outbox en la misma transacción', () => {
    const row = move(12);
    const queued = t.db.select().from(outbox).where(eq(outbox.entity, 'stock_movements')).all();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ entityId: row.id, op: 'upsert' });
  });
});

describe('solo se agrega', () => {
  it('existen los dos triggers de stock_movements', () => {
    const triggers = t.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'stock_movements' ORDER BY name").all();
    expect(triggers).toEqual([{ name: 'stock_movements_no_delete' }, { name: 'stock_movements_no_update' }]);
  });

  it('un movimiento no se edita ni se borra', () => {
    const row = move(10);
    expect(() => t.sqlite.prepare('UPDATE stock_movements SET qty = 99 WHERE id = ?').run(row.id)).toThrow(/no se edita/);
    expect(() => t.sqlite.prepare('DELETE FROM stock_movements WHERE id = ?').run(row.id)).toThrow(/no se borra/);
    expect(() => t.sqlite.prepare('DELETE FROM stock_movements').run()).toThrow(/no se borra/);
    expect(sumOfMovements()).toBe(10);
  });

  it('la base rechaza cantidad cero y precios negativos aunque alguien se salte el servicio', () => {
    expect(() => t.sqlite.prepare('INSERT INTO stock_movements (id, product_id, type, qty, operator_id, created_at) VALUES (?, ?, ?, 0, ?, ?)')
      .run(crypto.randomUUID(), productId, 'ajuste', operatorId, 'x')).toThrow(/CHECK/);
    expect(() => t.sqlite.prepare('UPDATE products SET price_cents = -1 WHERE id = ?').run(productId)).toThrow(/CHECK/);
  });
});

describe('recordMovement con id', () => {
  it('usa el id que recibe como id del movimiento y de su fila en outbox', () => {
    const id = crypto.randomUUID();
    const row = t.db.transaction((tx) => recordMovement(tx, { id, productId, type: 'entrada', qty: 2, operatorId }));
    expect(row.id).toBe(id);
    expect(t.db.select().from(outbox).all().some((o) => o.entityId === id)).toBe(true);
  });
});
