import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeText } from '@pos/core';
import { departments, outbox, productBarcodes, products } from '../db/schema';
import { recordMovement } from './stock';
import { toCurrentOperator } from './auth';
import { CatalogService, NO_DEPARTMENT_ID, SEARCH_LIMIT, WARN_BELOW_COST, WARN_NO_COST, type ProductInput } from './catalog';
import { openDatabase } from '../db';
import { MIGRATIONS, migrationsUpTo, openTestDb, removeDir, seedOperator, seedProduct, type TestDb } from './test-db';

let t: TestDb;
let catalog: CatalogService;
let abarrotes: string;

const input = (patch: Partial<ProductInput> = {}): ProductInput => ({
  description: 'Café molido 500 g',
  departmentId: abarrotes,
  unit: 'pieza',
  costCents: 5000,
  priceCents: 8000,
  wholesalePriceCents: null,
  minStock: 0,
  barcodes: [],
  ...patch,
});

beforeEach(async () => {
  t = openTestDb();
  const admin = await seedOperator(t.db, { role: 'admin' });
  catalog = new CatalogService(t.db, t.audit, { current: () => toCurrentOperator(admin) });
  abarrotes = t.db.select().from(departments).where(eq(departments.nameKey, 'abarrotes')).get()!.id;
});
afterEach(() => t.cleanup());

const names = (list: Array<{ description: string }>) => list.map((p) => p.description);

describe('siembra de departamentos', () => {
  it('trae los 10 departamentos y cada name_key es el nombre normalizado', () => {
    const rows = t.db.select().from(departments).all();
    expect(rows).toHaveLength(10);
    for (const row of rows) expect(row.nameKey).toBe(normalizeText(row.name));
    expect(rows.map((r) => r.name)).toEqual(expect.arrayContaining(['Abarrotes', 'Cremería y lácteos', 'Suavizantes', 'Sin departamento']));
    expect(rows.find((r) => r.id === NO_DEPARTMENT_ID)?.name).toBe('Sin departamento');
  });

  it('no manda la siembra a la nube desde la migración', () => {
    expect(t.db.select().from(outbox).where(eq(outbox.entity, 'departments')).all()).toHaveLength(0);
  });
});

describe('departamentos', () => {
  it('no repite nombres sin importar acentos ni mayúsculas', () => {
    expect(() => catalog.createDepartment('CREMERIA Y LACTEOS')).toThrow(/Ya existe/);
    expect(() => catalog.createDepartment('  abarrotes ')).toThrow(/Ya existe/);
    expect(catalog.createDepartment('Mascotas')).toMatchObject({ name: 'Mascotas', active: true, locked: false });
  });

  it('renombrar a un nombre ajeno falla; a uno propio con otras mayúsculas, no', () => {
    const botanas = catalog.listDepartments().find((d) => d.name === 'Botanas y dulces')!;
    expect(() => catalog.renameDepartment(botanas.id, 'galletas')).toThrow(/Ya existe/);
    expect(catalog.renameDepartment(botanas.id, 'BOTANAS Y DULCES').name).toBe('BOTANAS Y DULCES');
  });

  it('«Sin departamento» no se desactiva; los demás sí, y se reactivan', () => {
    expect(() => catalog.setDepartmentActive(NO_DEPARTMENT_ID, false)).toThrow(/no se puede desactivar/);
    expect(catalog.setDepartmentActive(abarrotes, false).active).toBe(false);
    expect(catalog.setDepartmentActive(abarrotes, true).active).toBe(true);
    expect(catalog.listDepartments().find((d) => d.id === NO_DEPARTMENT_ID)?.locked).toBe(true);
  });

  it('un departamento desactivado no se ofrece para productos nuevos, pero los que ya lo tienen lo conservan', () => {
    const { product } = catalog.create(input());
    catalog.setDepartmentActive(abarrotes, false);
    expect(() => catalog.create(input({ description: 'Otro' }))).toThrow(/desactivado/);
    expect(catalog.update({ ...input({ description: 'Café molido 250 g' }), id: product.id }).product.departmentId).toBe(abarrotes);
  });

  it('cada cambio queda en outbox', () => {
    const d = catalog.createDepartment('Mascotas');
    catalog.setDepartmentActive(d.id, false);
    const rows = t.db.select().from(outbox).where(eq(outbox.entity, 'departments')).all();
    expect(rows).toHaveLength(2);
    expect(rows[1]?.payload).toMatchObject({ id: d.id, name: 'Mascotas', active: false });
  });
});

describe('alta y edición de productos', () => {
  it('guarda el producto con sus códigos como texto, recortados y sin repetir', () => {
    const { product } = catalog.create(input({ barcodes: [' 0075010111 ', '7501055300075', '0075010111', '  '] }));
    expect(product.barcodes).toEqual(['0075010111', '7501055300075']);
    const row = t.db.select().from(products).where(eq(products.id, product.id)).get()!;
    expect(row.searchText).toBe('cafe molido 500 g');
    expect(row.stockQty).toBe(0);
  });

  it('rechaza un código que ya es de otro producto y dice cuál', () => {
    catalog.create(input({ description: 'Sabritas Original', barcodes: ['7501011123588'] }));
    expect(() => catalog.create(input({ barcodes: ['7501011123588'] }))).toThrow('El código 7501011123588 ya es del producto «Sabritas Original».');
    expect(t.db.select().from(products).all()).toHaveLength(1);
  });

  it('al editar puede conservar sus propios códigos, agregar otros y quitar los que sobran', () => {
    const { product } = catalog.create(input({ barcodes: ['111', '222'] }));
    const out = catalog.update({ ...input({ barcodes: ['222', '333'] }), id: product.id }).product;
    expect(out.barcodes).toEqual(['222', '333']);
    expect(t.db.select().from(productBarcodes).all().map((r) => r.code).sort()).toEqual(['222', '333']);
    // El código quitado queda libre para otro producto.
    expect(() => catalog.create(input({ description: 'Otro', barcodes: ['111'] }))).not.toThrow();
  });

  it('al editar, un código de otro producto falla', () => {
    catalog.create(input({ description: 'Sabritas', barcodes: ['111'] }));
    const { product } = catalog.create(input({ barcodes: ['222'] }));
    expect(() => catalog.update({ ...input({ barcodes: ['111'] }), id: product.id })).toThrow(/ya es del producto «Sabritas»/);
  });

  it('avisa, sin bloquear, cuando no hay costo o el precio es menor que el costo', () => {
    expect(catalog.create(input({ costCents: null })).warnings).toEqual([WARN_NO_COST]);
    expect(catalog.create(input({ description: 'Barato', costCents: 9000, priceCents: 8000 })).warnings).toEqual([WARN_BELOW_COST]);
    expect(catalog.create(input({ description: 'Normal' })).warnings).toEqual([]);
  });

  it('costo 0 se guarda como «sin costo» (null), al crear y al editar, y avisa', () => {
    const created = catalog.create(input({ description: 'Gratis', costCents: 0 }));
    expect(created.warnings).toEqual([WARN_NO_COST]);
    const stored = () => t.db.select({ cost: products.costCents }).from(products).where(eq(products.id, created.product.id)).get()!.cost;
    expect(stored()).toBeNull();

    catalog.update({ ...input({ description: 'Gratis', costCents: 700 }), id: created.product.id });
    expect(stored()).toBe(700);
    const back = catalog.update({ ...input({ description: 'Gratis', costCents: 0 }), id: created.product.id });
    expect(stored()).toBeNull();
    expect(back.warnings).toEqual([WARN_NO_COST]);
  });

  it('un precio negativo no entra, ni por el servicio ni por la base', () => {
    expect(() => catalog.create(input({ priceCents: -1 }))).toThrow();
    expect(t.db.select().from(products).all()).toHaveLength(0);
  });

  it('un departamento que no existe falla', () => {
    expect(() => catalog.create(input({ departmentId: crypto.randomUUID() }))).toThrow(/no existe/);
  });

  it('no deja cambiar entre pieza y granel con existencia distinta de cero; con cero sí', async () => {
    const { product } = catalog.create(input());
    const operatorId = (await seedOperator(t.db, { role: 'admin' })).id;
    t.db.transaction((tx) => recordMovement(tx, { productId: product.id, type: 'entrada', qty: 12, operatorId }));
    expect(() => catalog.update({ ...input({ unit: 'granel' }), id: product.id })).toThrow(/No se puede cambiar entre pieza y granel/);
    expect(t.db.select().from(products).where(eq(products.id, product.id)).get()?.unit).toBe('pieza');
    // Editar otras cosas con la misma unidad sigue permitido.
    expect(catalog.update({ ...input({ priceCents: 9000 }), id: product.id }).product.priceCents).toBe(9000);
    t.db.transaction((tx) => recordMovement(tx, { productId: product.id, type: 'ajuste', qty: -12, operatorId }));
    expect(catalog.update({ ...input({ unit: 'granel' }), id: product.id }).product.unit).toBe('granel');
  });

  it('desactivar nunca borra, y el producto sigue en la base', () => {
    const { product } = catalog.create(input({ barcodes: ['111'] }));
    expect(catalog.setActive(product.id, false).active).toBe(false);
    expect(t.db.select().from(products).all()).toHaveLength(1);
    expect(catalog.setActive(product.id, true).active).toBe(true);
  });

  it('cada alta y cambio deja su fila en outbox con los códigos, sin existencia ni costo de más', () => {
    const { product } = catalog.create(input({ barcodes: ['111'] }));
    catalog.update({ ...input({ priceCents: 8500, barcodes: ['111', '222'] }), id: product.id });
    catalog.setActive(product.id, false);
    const rows = t.db.select().from(outbox).where(eq(outbox.entity, 'products')).all();
    expect(rows).toHaveLength(3);
    expect(rows[2]?.payload).toMatchObject({ id: product.id, priceCents: 8500, active: false, barcodes: ['111', '222'] });
    expect(rows[0]?.payload).not.toHaveProperty('stockQty');
    expect(rows[0]?.payload).not.toHaveProperty('searchText');
  });

  it('si el alta falla a medias, no queda nada en outbox ni en productos', () => {
    catalog.create(input({ description: 'Sabritas', barcodes: ['111'] }));
    const before = t.db.select().from(outbox).all().length;
    expect(() => catalog.create(input({ barcodes: ['999', '111'] }))).toThrow();
    expect(t.db.select().from(outbox).all()).toHaveLength(before);
    expect(t.db.select().from(productBarcodes).all().map((r) => r.code)).toEqual(['111']);
  });
});

describe('búsqueda', () => {
  beforeEach(() => {
    for (const description of ['Café molido 500 g', 'Café soluble', 'Azúcar estándar', 'Galletas Marías', 'Leche Lala', 'Cafetera chica']) {
      seedProduct(t.db, { description });
    }
    seedProduct(t.db, { description: 'Descafeinado', active: true });
    seedProduct(t.db, { description: 'Café viejo', active: false });
  });

  it('busca por las primeras letras, sin acentos ni mayúsculas', () => {
    expect(names(catalog.search('cafe'))).toEqual(['Café molido 500 g', 'Café soluble', 'Cafetera chica']);
    expect(names(catalog.search('CAFÉ'))).toEqual(names(catalog.search('cafe')));
    expect(names(catalog.search('azucar'))).toEqual(['Azúcar estándar']);
    expect(names(catalog.search('  galletas  '))).toEqual(['Galletas Marías']);
  });

  it('por prefijo no encuentra palabras del medio', () => {
    expect(names(catalog.search('molido'))).toEqual([]);
    expect(names(catalog.search('soluble'))).toEqual([]);
  });

  it('con % busca en toda la descripción', () => {
    expect(names(catalog.search('%molido'))).toEqual(['Café molido 500 g']);
    expect(names(catalog.search('%CAFE'))).toEqual(['Café molido 500 g', 'Café soluble', 'Cafetera chica', 'Descafeinado']);
    expect(names(catalog.search('%maria'))).toEqual(['Galletas Marías']);
  });

  it('«_» y «%» a medias no se comportan como comodín', () => {
    expect(catalog.search('c_fe')).toEqual([]);
    expect(catalog.search('%c%fe')).toEqual([]);
  });

  it('un texto vacío o un solo «%» lista los primeros productos activos', () => {
    expect(catalog.search('')).toHaveLength(7);
    expect(catalog.search('%')).toHaveLength(7);
  });

  it('no muestra los desactivados salvo que se pida', () => {
    expect(names(catalog.search('cafe'))).not.toContain('Café viejo');
    expect(names(catalog.search('cafe', { includeInactive: true }))).toContain('Café viejo');
  });

  it('encuentra por código exacto y lo pone primero sin repetirlo', () => {
    const hit = seedProduct(t.db, { description: 'Zumo de piña', barcodes: ['7501055300075'] });
    expect(catalog.search('7501055300075').map((p) => p.id)).toEqual([hit.id]);
    expect(catalog.search(' 7501055300075 ')).toHaveLength(1);
    const confusing = seedProduct(t.db, { description: '7501055300075 caja', barcodes: [] });
    expect(catalog.search('7501055300075').map((p) => p.id)).toEqual([hit.id, confusing.id]);
  });

  it('nunca devuelve más de 50 resultados', () => {
    t.sqlite.transaction(() => {
      for (let i = 0; i < 120; i++) seedProduct(t.db, { description: `Refresco ${i}` });
    })();
    expect(catalog.search('refresco')).toHaveLength(SEARCH_LIMIT);
    expect(catalog.search('%refresco')).toHaveLength(SEARCH_LIMIT);
    expect(catalog.search('')).toHaveLength(SEARCH_LIMIT);
  });

  it('un resultado nunca trae el costo', () => {
    seedProduct(t.db, { description: 'Con costo', costCents: 1234, barcodes: ['555'] });
    for (const hit of [...catalog.search('con costo'), catalog.byBarcode('555')!]) {
      expect(hit).not.toHaveProperty('costCents');
      expect(Object.keys(hit).sort()).toEqual(['active', 'departmentId', 'description', 'id', 'priceCents', 'stockQty', 'unit', 'wholesalePriceCents']);
    }
  });
});

describe('por código de barras', () => {
  it('encuentra el producto con cualquiera de sus códigos, tratados como texto', () => {
    const { product } = catalog.create(input({ barcodes: ['0075010111', '7501055300075'] }));
    expect(catalog.byBarcode('0075010111')?.id).toBe(product.id);
    expect(catalog.byBarcode(' 7501055300075 ')?.id).toBe(product.id);
    expect(catalog.byBarcode('75010111')).toBeNull();
    expect(catalog.byBarcode('')).toBeNull();
  });

  it('para vender, un producto desactivado no sale; en Productos, sí', () => {
    const { product } = catalog.create(input({ barcodes: ['111'] }));
    catalog.setActive(product.id, false);
    expect(catalog.byBarcode('111')).toBeNull();
    expect(catalog.byBarcode('111', { includeInactive: false })).toBeNull();
    expect(catalog.byBarcode('111', { includeInactive: true })).toMatchObject({ id: product.id, active: false });
  });
});

describe('rendimiento', () => {
  it('con 5,000 productos, la búsqueda responde en menos de 50 ms y el prefijo usa el índice de search_text', () => {
    const words = ['Café', 'Azúcar', 'Leche', 'Galletas', 'Jabón', 'Refresco', 'Aceite', 'Frijol', 'Arroz', 'Sopa'];
    t.sqlite.transaction(() => {
      for (let i = 0; i < 5000; i++) seedProduct(t.db, { description: `${words[i % words.length]} marca ${i}`, barcodes: [String(7501000000000 + i)] });
    })();

    const median = (query: string) => {
      catalog.search(query); // calentar
      const times: number[] = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        catalog.search(query);
        times.push(performance.now() - start);
      }
      return times.sort((a, b) => a - b)[2]!;
    };
    expect(median('cafe')).toBeLessThan(50);
    expect(median('%marca 4')).toBeLessThan(50);
    expect(median('7501000004999')).toBeLessThan(50);

    // El SQL real que arma search(), con sus parámetros en el mismo orden: activo, límite inferior, superior, límite.
    const seen: string[] = [];
    const prepare = t.sqlite.prepare.bind(t.sqlite);
    const spy = vi.spyOn(t.sqlite, 'prepare').mockImplementation(((source: string) => { seen.push(source); return prepare(source); }) as typeof t.sqlite.prepare);
    catalog.search('zzz');
    spy.mockRestore();
    const sql = seen.find((s) => s.includes('"products"') && s.includes('search_text'))!;
    expect(sql.match(/\?/g)).toHaveLength(4);
    const plan = t.sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(1, 'cafe', 'cafe￿', 50) as Array<{ detail: string }>;
    const details = plan.map((p) => p.detail).join(' | ');
    expect(details).toMatch(/SEARCH .*products_search_text_idx/);
    expect(details).not.toMatch(/SCAN products/);
  }, 30_000);
});

describe('migración 0002', () => {
  it('se aplica sobre una base de B1 con datos, sin violar llaves foráneas y sin tocar a los usuarios', async () => {
    const folder = join(t.root, 'viejas');
    const old = openDatabase(join(folder, 'tienda.db'), migrationsUpTo(2, t.root), join(folder, 'respaldos'));
    const cajero = await seedOperator(old.db, { name: 'Rosa' });
    old.sqlite.close();

    const upgraded = openDatabase(join(folder, 'tienda.db'), MIGRATIONS, join(folder, 'respaldos'));
    try {
      expect(upgraded.sqlite.pragma('foreign_key_check')).toEqual([]);
      expect(upgraded.db.select().from(departments).all()).toHaveLength(10);
      expect(upgraded.sqlite.prepare('SELECT name FROM operators WHERE id = ?').get(cajero.id)).toEqual({ name: 'Rosa' });
    } finally {
      upgraded.sqlite.close();
      removeDir(folder);
    }
  });
});
