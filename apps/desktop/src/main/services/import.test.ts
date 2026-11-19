import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { count, eq, ne } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_DEPARTMENT_ID, SEEDED_DEPARTMENTS } from '@pos/core';
import { auditLog, departments, outbox, productBarcodes, products, stockMovements } from '../db/schema';
import { PosError } from '../errors';
import { toCurrentOperator } from './auth';
import { CatalogService } from './catalog';
import { ImportService } from './import';
import { openTestDb, seedOperator, seedProduct, type TestDb } from './test-db';

const FIXTURE = fileURLToPath(new URL('../../../../../packages/core/test/fixtures/muestra-inventario.tsv', import.meta.url));
const HEADER = 'Codigo\tDescripcion\tPrecio Costo\tPrecio Venta\tPrecio Mayoreo\tInventario\tInv. Minimo\tDepartamento';

let t: TestDb;
let catalog: CatalogService;
let svc: ImportService;
let operatorId: string;

beforeEach(async () => {
  t = openTestDb();
  const admin = await seedOperator(t.db, { role: 'admin' });
  operatorId = admin.id;
  const session = { current: () => toCurrentOperator(admin) };
  catalog = new CatalogService(t.db, t.audit, session);
  svc = new ImportService(t.db, catalog, t.audit, session);
});
afterEach(() => { vi.restoreAllMocks(); t.cleanup(); });

/** Escribe un archivo Latin-1 en la carpeta temporal y lo registra, como haría el diálogo. */
function pick(text: string, name = 'inv.tsv'): string {
  const path = join(t.root, name);
  writeFileSync(path, Buffer.from(text, 'latin1'));
  return svc.register(path).fileId;
}
const file = (...rows: string[]) => [HEADER, ...rows].join('\r\n') + '\r\n';
const fixtureText = () => readFileSync(FIXTURE).toString('latin1');

const n = (table: SQLiteTable) => t.db.select({ c: count() }).from(table).get()!.c;
/** La cola de envío sin la bitácora (cada importación deja su propia entrada de bitácora). */
const outboxData = () => t.db.select({ c: count() }).from(outbox).where(ne(outbox.entity, 'audit_log')).get()!.c;
const byDescription = (description: string) => t.db.select().from(products).where(eq(products.description, description)).get();
const movementsOf = (id: string) => t.db.select().from(stockMovements).where(eq(stockMovements.productId, id)).all();

describe('departamentos de core = migración', () => {
  it('los 9 UUID y name_key de @pos/core son los sembrados', () => {
    const rows = t.db.select().from(departments).all();
    for (const [key, id] of SEEDED_DEPARTMENTS) expect(rows.find((r) => r.id === id)?.nameKey).toBe(key);
    expect(SEEDED_DEPARTMENTS.size).toBe(9);
    expect(rows.find((r) => r.id === NO_DEPARTMENT_ID)?.name).toBe('Sin departamento');
  });
});

describe('vista previa', () => {
  it('cuenta todo y no escribe nada', () => {
    const before = { p: n(products), o: n(outbox), m: n(stockMovements) };
    const preview = svc.preview(pick(fixtureText()));
    expect(preview.counts).toMatchObject({ rows: 22, errors: 3, ready: 19, create: 19, update: 0, unchanged: 0 });
    expect(preview.counts.invalidCodes).toBe(1);
    expect(preview.counts.granel).toBe(5);
    expect(preview.unitSignals).toEqual({ decimales: 2, granel: 1, kg: 1, kilo: 1, porKg: 1 });
    expect(preview.duplicateCodes).toEqual([{ code: '7501000000011', lines: [2, 20] }]);
    expect(preview.issues.slice(0, 2).map((i) => [i.line, i.severity])).toEqual([[18, 'error'], [19, 'error']]);
    expect(preview.issueTotals.errors).toBe(3);
    expect(preview.warningCounts.length).toBeGreaterThan(3);
    expect({ p: n(products), o: n(outbox), m: n(stockMovements) }).toEqual(before);
  });

  it('muestra como máximo 200 avisos y errores, con el total', () => {
    const rows = Array.from({ length: 300 }, (_, i) => `\tProducto ${i}\t\t$5.00\t\t1\t0\totros`);
    const preview = svc.preview(pick(file(...rows)));
    expect(preview.issues).toHaveLength(200);
    expect(preview.issueTotals.warnings).toBe(300);
    expect(preview.warningCounts).toEqual([{ message: 'Sin costo.', count: 300 }]);
  });

  it('un archivo de Excel o sin columnas se rechaza con un mensaje claro', () => {
    const excel = join(t.root, 'x.xls');
    writeFileSync(excel, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]));
    expect(() => svc.preview(svc.register(excel).fileId)).toThrow('Este archivo es de Excel. Guárdalo como texto delimitado por tabulaciones y vuelve a intentarlo.');
    expect(() => svc.preview(pick('Codigo\tDescripcion\r\nx\ty\r\n'))).toThrow(/Faltan columnas en el archivo: Precio Costo, Precio Venta/);
  });

  it('un identificador desconocido no abre nada (la ventana nunca da rutas)', () => {
    expect(() => svc.preview(crypto.randomUUID())).toThrow(PosError);
    expect(() => svc.preview(join(t.root, 'inv.tsv'))).toThrow(PosError);
  });
});

describe('aplicar', () => {
  it('crea los productos con sus códigos como texto, granel en gramos y existencia como inventario inicial', () => {
    const id = pick(fixtureText());
    svc.preview(id);
    const result = svc.apply(id);
    expect(result).toMatchObject({ created: 19, updated: 0, skipped: 3 });

    expect(byDescription('Café molido 500 g')).toBeTruthy();
    expect(catalog.byBarcode('0075010111')?.description).toBe('Café molido 500 g');
    // Código en notación científica: el producto sí, el código no.
    const sabritas = byDescription('Sabritas originales 45 g')!;
    expect(t.db.select().from(productBarcodes).where(eq(productBarcodes.productId, sabritas.id)).all()).toHaveLength(0);
    expect(sabritas.stockQty).toBe(30);
    // Granel por decimales: 12.5 kg → 12,500 g; mínimo 2 kg → 2,000 g.
    const jamon = byDescription('Jamón de pavo')!;
    expect(jamon).toMatchObject({ unit: 'granel', stockQty: 12500, minStock: 2000, departmentId: SEEDED_DEPARTMENTS.get('cremeria y lacteos') });
    expect(byDescription('Frijol negro granel')).toMatchObject({ unit: 'granel', stockQty: 40000, minStock: 5500 });
    expect(byDescription('Chorizo $/kg')).toMatchObject({ stockQty: 2250, minStock: 500 });
    // Existencia negativa aceptada.
    expect(byDescription('Cloro 1 l')?.stockQty).toBe(-2);
    // Alias y eliminados.
    expect(byDescription('Refresco cola 600 ml')?.departmentId).toBe(SEEDED_DEPARTMENTS.get('jugos y refrescos'));
    expect(byDescription('Pilas AA')?.departmentId).toBe(NO_DEPARTMENT_ID);
    expect(byDescription('Aceite Nutrioli 1 l')).toMatchObject({ priceCents: 120050, costCents: 110000, wholesalePriceCents: 115000 });

    const moves = movementsOf(jamon.id);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ type: 'inventario_inicial', qty: 12500, operatorId });
    // Todo lo que cambió viaja a la nube.
    expect(t.db.select().from(outbox).where(eq(outbox.entity, 'products')).all().length).toBeGreaterThanOrEqual(19);
    expect(t.db.select().from(auditLog).where(eq(auditLog.action, 'inventario.importado')).all()).toHaveLength(1);
  });

  it('el mismo archivo dos veces deja los mismos productos y no duplica movimientos', () => {
    const text = fixtureText();
    const first = pick(text);
    svc.preview(first);
    svc.apply(first);
    const snapshot = { p: n(products), c: n(productBarcodes), m: n(stockMovements), o: outboxData() };
    const stocks = t.db.select({ id: products.id, q: products.stockQty }).from(products).all();

    const second = pick(text, 'otra-vez.tsv');
    const preview = svc.preview(second);
    expect(preview.counts).toMatchObject({ create: 0, update: 0, unchanged: 19, stockChanges: 0 });
    const result = svc.apply(second);
    expect(result).toMatchObject({ created: 0, updated: 0, unchanged: 19, stockChanges: 0 });
    expect({ p: n(products), c: n(productBarcodes), m: n(stockMovements), o: outboxData() }).toEqual(snapshot);
    expect(t.db.select({ id: products.id, q: products.stockQty }).from(products).all()).toEqual(stocks);
  });

  it('reimportar: existencia distinta → ajuste por la diferencia; igual → nada; celda vacía → nada', () => {
    const a = pick(file('111\tLeche entera 1 l\t$15.00\t$22.00\t\t10\t2\tcremeria y lacteos', '222\tCrema 200 ml\t$10.00\t$18.00\t\t5\t1\tcremeria y lacteos', '333\tYogurt\t$8.00\t$12.00\t\t7\t1\tcremeria y lacteos'));
    svc.preview(a);
    svc.apply(a);

    // Leche: de 10 a 6 (ajuste de -4). Crema: igual. Yogurt: celda vacía.
    const b = pick(file('111\tLeche entera 1 l\t$15.00\t$22.00\t\t6\t2\tcremeria y lacteos', '222\tCrema 200 ml\t$10.00\t$18.00\t\t5\t1\tcremeria y lacteos', '333\tYogurt\t$8.00\t$12.00\t\t\t1\tcremeria y lacteos'), 'b.tsv');
    const preview = svc.preview(b);
    expect(preview.counts).toMatchObject({ create: 0, update: 1, unchanged: 2, stockChanges: 1 });
    svc.apply(b);

    const leche = byDescription('Leche entera 1 l')!;
    expect(leche.stockQty).toBe(6);
    expect(movementsOf(leche.id).map((m) => [m.type, m.qty, m.reason])).toEqual([
      ['inventario_inicial', 10, 'Importación'], ['ajuste', -4, 'Reimportación'],
    ]);
    expect(movementsOf(byDescription('Crema 200 ml')!.id)).toHaveLength(1);
    expect(byDescription('Yogurt')?.stockQty).toBe(7);
    expect(movementsOf(byDescription('Yogurt')!.id)).toHaveLength(1);
  });

  it('sin código válido empata por descripción normalizada + departamento y actualiza', () => {
    const a = pick(file('\tCafé  Molido\t$5.00\t$10.00\t\t4\t0\tabarrotes', '\tCafé Molido\t$5.00\t$10.00\t\t4\t0\totros'));
    svc.preview(a);
    svc.apply(a);
    expect(n(products)).toBe(2);
    const b = pick(file('\tcafe molido\t$6.00\t$12.00\t\t4\t0\tabarrotes'), 'b.tsv');
    svc.preview(b);
    expect(svc.apply(b)).toMatchObject({ created: 0, updated: 1 });
    expect(n(products)).toBe(2);
    expect(t.db.select().from(products).where(eq(products.priceCents, 1200)).all()).toHaveLength(1);
  });

  it('empata por código aunque la descripción cambie, y conserva los demás códigos del producto', () => {
    const seeded = seedProduct(t.db, { description: 'Refresco viejo', barcodes: ['AAA', 'BBB'] });
    const a = pick(file('BBB\tRefresco nuevo\t$5.00\t$10.00\t\t0\t0\totros'));
    svc.preview(a);
    svc.apply(a);
    expect(n(products)).toBe(1);
    expect(catalog.get(seeded.id)).toMatchObject({ description: 'Refresco nuevo', barcodes: expect.arrayContaining(['AAA', 'BBB']) });
  });

  it('un código nuevo para un producto que llegó con el código dañado lo actualiza; si ya tiene otro código, es otro producto', () => {
    const a = pick(file('7.5E+12\tLeche\t$5.00\t$10.00\t\t3\t0\totros', '999\tAtún\t$5.00\t$10.00\t\t3\t0\totros'));
    svc.preview(a);
    svc.apply(a);
    const b = pick(file('7501234567890\tLeche\t$5.00\t$10.00\t\t3\t0\totros', '888\tAtún\t$5.00\t$10.00\t\t3\t0\totros'), 'b.tsv');
    svc.preview(b);
    expect(svc.apply(b)).toMatchObject({ created: 1, updated: 1 });
    expect(n(products)).toBe(3);
    expect(catalog.byBarcode('7501234567890')?.description).toBe('Leche');
  });

  it('con existencia, la unidad no cambia y sale el aviso', () => {
    const a = pick(file('111\tJamón\t$5.00\t$10.00\t\t4\t0\tabarrotes'));
    svc.preview(a);
    svc.apply(a);
    expect(byDescription('Jamón')?.unit).toBe('pieza');
    const b = pick(file('111\tJamón\t$5.00\t$10.00\t\t4.5\t0\tabarrotes'), 'b.tsv');
    const preview = svc.preview(b);
    expect(preview.issues.map((i) => i.message)).toContain('La unidad del archivo no coincide con la del producto (tiene existencia): se conserva la actual.');
    svc.apply(b);
    const jamon = byDescription('Jamón')!;
    expect(jamon).toMatchObject({ unit: 'pieza', stockQty: 5 });
  });

  it('descripción repetida en la base: el renglón se salta y se reporta', () => {
    seedProduct(t.db, { description: 'Pan', departmentId: SEEDED_DEPARTMENTS.get('otros')! });
    seedProduct(t.db, { description: 'Pan', departmentId: SEEDED_DEPARTMENTS.get('otros')! });
    const a = pick(file('\tPan\t$1.00\t$2.00\t\t1\t0\totros', '\tQueso\t$1.00\t$2.00\t\t1\t0\totros'));
    const preview = svc.preview(a);
    expect(preview.counts).toMatchObject({ errors: 1, ready: 1, create: 1 });
    expect(preview.issues[0]).toMatchObject({ line: 2, severity: 'error' });
    expect(svc.apply(a)).toMatchObject({ created: 1, skipped: 1 });
  });
});

describe('seguridad del archivo', () => {
  it('apply exige la vista previa y falla si el archivo cambió', () => {
    const path = join(t.root, 'inv.tsv');
    writeFileSync(path, Buffer.from(file('1\tCosa\t$1.00\t$2.00\t\t1\t0\totros'), 'latin1'));
    const { fileId } = svc.register(path);
    expect(() => svc.apply(fileId)).toThrow('Revisa primero la vista previa.');
    svc.preview(fileId);
    writeFileSync(path, Buffer.from(file('1\tCosa\t$1.00\t$2.00\t\t1\t0\totros', '2\tOtra\t$1.00\t$2.00\t\t1\t0\totros'), 'latin1'));
    expect(() => svc.apply(fileId)).toThrow('El archivo cambió. Repite la vista previa.');
    expect(n(products)).toBe(0);
    // Tras el cambio hay que repetir la vista previa; con ella sí se aplica.
    svc.preview(fileId);
    expect(svc.apply(fileId).created).toBe(2);
  });

  it('un archivo aplicado no se aplica otra vez sin nueva vista previa', () => {
    const id = pick(file('1\tCosa\t$1.00\t$2.00\t\t1\t0\totros'));
    svc.preview(id);
    svc.apply(id);
    expect(() => svc.apply(id)).toThrow('Revisa primero la vista previa.');
  });

  it('sin sesión no hace nada', () => {
    const anon = new ImportService(t.db, catalog, t.audit, { current: () => null });
    expect(() => anon.preview(anon.register(join(t.root, 'x')).fileId)).toThrow(PosError);
  });
});

describe('transacción completa', () => {
  it('si un renglón truena al aplicar, no queda nada', () => {
    const id = pick(fixtureText());
    svc.preview(id);
    const base = { p: n(products), c: n(productBarcodes), m: n(stockMovements), o: n(outbox), a: n(auditLog) };

    const real = catalog.createIn.bind(catalog);
    let calls = 0;
    vi.spyOn(catalog, 'createIn').mockImplementation((tx, input, at) => {
      if (++calls === 12) throw new Error('falla a media importación');
      return real(tx, input, at);
    });
    expect(() => svc.apply(id)).toThrow('falla a media importación');
    expect(calls).toBe(12);
    expect({ p: n(products), c: n(productBarcodes), m: n(stockMovements), o: n(outbox), a: n(auditLog) }).toEqual(base);
  });

  it('un departamento desactivado en un renglón tardío deshace todo', () => {
    t.db.update(departments).set({ active: false }).where(eq(departments.id, SEEDED_DEPARTMENTS.get('otros')!)).run();
    const id = pick(fixtureText());
    expect(() => svc.preview(id)).toThrow(/desactivado/);
    expect(n(products)).toBe(0);
    expect(n(outbox)).toBe(0);
  });
});
