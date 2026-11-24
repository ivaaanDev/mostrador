// Catálogo: departamentos, productos y códigos de barras.
// Reglas:
//   - Nunca se borra nada: se desactiva. «Sin departamento» no se puede desactivar.
//   - El precio no puede ser negativo. Costo vacío o precio menor al costo se permiten, con aviso.
//   - Los códigos son texto, se recortan y son únicos en toda la tienda; si chocan, el error dice con qué producto.
//   - La unidad (pieza o granel) no cambia mientras la existencia sea distinta de cero.
//   - La búsqueda nunca devuelve el costo ni más de 50 filas.
//   - Cada alta o cambio se escribe en `outbox` en la misma transacción. La existencia (`stock_qty`) no viaja
//     en el producto: la nube la deriva de los movimientos (ADR-011).

import { randomUUID } from 'node:crypto';
import { and, asc, eq, gte, inArray, lt, ne, sql, type SQL } from 'drizzle-orm';
import { NO_DEPARTMENT_ID, normalizeBarcode, normalizeText } from '@pos/core';
import type { CurrentOperator, Department, ProductDetail, ProductSaveResult, ProductSummary } from '@pos/contracts';
import type { Db } from '../db';
import { departments, outbox, productBarcodes, products } from '../db/schema';
import { PosError } from '../errors';
import type { Audit } from './audit';
import type { Tx } from './stock';

// «Sin departamento» vive en @pos/core (lo usa también el importador); aquí se reexporta.
export { NO_DEPARTMENT_ID };

export const SEARCH_LIMIT = 50;
export const WARN_NO_COST = 'Sin costo: no se podrá calcular la ganancia.';
export const WARN_BELOW_COST = 'El precio es menor que el costo.';

type ProductRow = typeof products.$inferSelect;
type DepartmentRow = typeof departments.$inferSelect;

export interface ProductInput {
  description: string;
  departmentId: string;
  unit: 'pieza' | 'granel';
  costCents: number | null;
  priceCents: number;
  wholesalePriceCents: number | null;
  minStock: number;
  barcodes: readonly string[];
}

const summaryColumns = {
  id: products.id,
  description: products.description,
  departmentId: products.departmentId,
  unit: products.unit,
  priceCents: products.priceCents,
  wholesalePriceCents: products.wholesalePriceCents,
  stockQty: products.stockQty,
  active: products.active,
};

const toDepartment = (row: DepartmentRow): Department => ({
  id: row.id, name: row.name, active: row.active, locked: row.id === NO_DEPARTMENT_ID,
});

export class CatalogService {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly session: { current(): CurrentOperator | null },
    private readonly now: () => number = Date.now,
  ) {}

  // ---------------------------------------------------------------- búsqueda

  /**
   * Por las primeras letras de la descripción; con «%» al inicio, en cualquier parte. Sin acentos ni mayúsculas.
   * Un código exacto va primero. Máximo 50.
   */
  search(query: string, opts: { includeInactive?: boolean } = {}): ProductSummary[] {
    const raw = query.trim();
    const activeOnly: SQL | undefined = opts.includeInactive ? undefined : eq(products.active, true);

    const exact = raw === '' || raw.startsWith('%') ? null : this.byBarcode(raw, opts);

    let match: SQL | undefined;
    if (raw.startsWith('%')) {
      const inner = normalizeText(raw.slice(1));
      if (inner !== '') match = sql`instr(${products.searchText}, ${inner}) > 0`;
    } else if (raw !== '') {
      const q = normalizeText(raw);
      // Rango sobre el índice de search_text: más rápido que LIKE y sin escapar «%» ni «_».
      match = and(gte(products.searchText, q), lt(products.searchText, `${q}￿`));
    }

    const rows = this.db.select(summaryColumns).from(products)
      .where(and(activeOnly, match, exact ? ne(products.id, exact.id) : undefined))
      .orderBy(asc(products.searchText), asc(products.id))
      .limit(exact ? SEARCH_LIMIT - 1 : SEARCH_LIMIT)
      .all();
    return exact ? [exact, ...rows] : rows;
  }

  /** Por código exacto. Para vender, solo productos activos. */
  byBarcode(code: string, opts: { includeInactive?: boolean } = {}): ProductSummary | null {
    const clean = normalizeBarcode(code);
    if (clean === '') return null;
    const row = this.db.select(summaryColumns).from(productBarcodes)
      .innerJoin(products, eq(products.id, productBarcodes.productId))
      .where(and(eq(productBarcodes.code, clean), opts.includeInactive ? undefined : eq(products.active, true)))
      .get();
    return row ?? null;
  }

  get(id: string): ProductDetail {
    return this.#detail(this.db, this.#find(this.db, id));
  }

  // ---------------------------------------------------------------- productos

  create(input: ProductInput): ProductSaveResult {
    const actor = this.#actor();
    const at = new Date(this.now()).toISOString();
    const product = this.db.transaction((tx) => this.createIn(tx, input, at));

    this.audit({
      action: 'producto.creado', operatorId: actor.id, entity: 'products', entityId: product.id,
      data: { descripcion: product.description, precio: product.priceCents, codigos: product.barcodes },
    });
    return { product, warnings: warningsFor(input) };
  }

  /** El alta sin abrir transacción ni auditar: para que el importador meta todo en una sola. */
  createIn(tx: Tx, input: ProductInput, at: string): ProductDetail {
    const codes = this.#cleanCodes(input.barcodes);
    this.#assertDepartmentUsable(tx, input.departmentId);
    this.#assertCodesFree(tx, codes, null);
    const created = tx.insert(products).values({
      id: randomUUID(),
      description: input.description.trim(),
      searchText: normalizeText(input.description),
      departmentId: input.departmentId,
      unit: input.unit,
      costCents: noCostIfZero(input.costCents),
      priceCents: input.priceCents,
      wholesalePriceCents: input.wholesalePriceCents,
      minStock: input.minStock,
      createdAt: at,
      updatedAt: at,
    }).returning().get();
    for (const code of codes) tx.insert(productBarcodes).values({ id: randomUUID(), productId: created.id, code, createdAt: at }).run();
    this.#queueProduct(tx, created, codes);
    return this.#detail(tx, created);
  }

  update(input: ProductInput & { id: string; active?: boolean | undefined }): ProductSaveResult {
    const actor = this.#actor();
    const at = new Date(this.now()).toISOString();
    const { before, after } = this.db.transaction((tx) => this.updateIn(tx, input, at));

    this.audit({
      action: 'producto.editado', operatorId: actor.id, entity: 'products', entityId: after.id,
      data: {
        descripcion: after.description, precio: after.priceCents, codigos: after.barcodes,
        antes: { descripcion: before.description, precio: before.priceCents, costo: before.costCents },
      },
    });
    return { product: after, warnings: warningsFor(input) };
  }

  /** La edición sin abrir transacción ni auditar: para que el importador meta todo en una sola. */
  updateIn(tx: Tx, input: ProductInput & { id: string; active?: boolean | undefined }, at: string): { before: ProductRow; after: ProductDetail } {
    const codes = this.#cleanCodes(input.barcodes);
    const current = this.#find(tx, input.id);
    if (input.unit !== current.unit && current.stockQty !== 0) {
      throw new PosError('CONFLICTO', `«${current.description}» tiene existencia (${current.stockQty}). No se puede cambiar entre pieza y granel mientras la existencia no sea cero.`);
    }
    if (input.departmentId !== current.departmentId) this.#assertDepartmentUsable(tx, input.departmentId);
    this.#assertCodesFree(tx, codes, current.id);

    const updated = tx.update(products).set({
      description: input.description.trim(),
      searchText: normalizeText(input.description),
      departmentId: input.departmentId,
      unit: input.unit,
      costCents: noCostIfZero(input.costCents),
      priceCents: input.priceCents,
      wholesalePriceCents: input.wholesalePriceCents,
      minStock: input.minStock,
      active: input.active ?? current.active,
      updatedAt: at,
    }).where(eq(products.id, current.id)).returning().get();

    // Se reemplaza el juego de códigos: los que ya estaban se quedan, los quitados se borran.
    const had = tx.select({ code: productBarcodes.code }).from(productBarcodes).where(eq(productBarcodes.productId, current.id)).all().map((r) => r.code);
    const removed = had.filter((c) => !codes.includes(c));
    if (removed.length) tx.delete(productBarcodes).where(and(eq(productBarcodes.productId, current.id), inArray(productBarcodes.code, removed))).run();
    for (const code of codes.filter((c) => !had.includes(c))) {
      tx.insert(productBarcodes).values({ id: randomUUID(), productId: current.id, code, createdAt: at }).run();
    }
    this.#queueProduct(tx, updated, codes);
    return { before: current, after: this.#detail(tx, updated) };
  }

  /** Último costo de una llegada de mercancía (D3). En la transacción de quien llama; costo 0 = sin costo, no cambia nada. */
  setLastCostIn(tx: Tx, productId: string, costCents: number | null, at: string): void {
    if (costCents === null || costCents === 0) return;
    this.#find(tx, productId);
    const updated = tx.update(products).set({ costCents, updatedAt: at }).where(eq(products.id, productId)).returning().get();
    this.#queueProduct(tx, updated, this.#codesOf(tx, productId));
  }

  setActive(id: string, active: boolean): ProductDetail {
    const actor = this.#actor();
    const at = new Date(this.now()).toISOString();
    const detail = this.db.transaction((tx) => {
      this.#find(tx, id);
      const updated = tx.update(products).set({ active, updatedAt: at }).where(eq(products.id, id)).returning().get();
      this.#queueProduct(tx, updated, this.#codesOf(tx, id));
      return this.#detail(tx, updated);
    });
    this.audit({
      action: active ? 'producto.activado' : 'producto.desactivado', operatorId: actor.id, entity: 'products', entityId: id,
      data: { descripcion: detail.description },
    });
    return detail;
  }

  // ---------------------------------------------------------------- departamentos

  listDepartments(): Department[] {
    return this.db.select().from(departments).all()
      .sort((a, b) => a.name.localeCompare(b.name, 'es-MX'))
      .map(toDepartment);
  }

  createDepartment(name: string): Department {
    const actor = this.#actor();
    const at = new Date(this.now()).toISOString();
    const row = this.db.transaction((tx) => {
      this.#assertDepartmentNameFree(tx, name);
      const created = tx.insert(departments).values({
        id: randomUUID(), name: name.trim(), nameKey: normalizeText(name), createdAt: at, updatedAt: at,
      }).returning().get();
      this.#queueDepartment(tx, created);
      return created;
    });
    this.audit({ action: 'departamento.creado', operatorId: actor.id, entity: 'departments', entityId: row.id, data: { nombre: row.name } });
    return toDepartment(row);
  }

  renameDepartment(id: string, name: string): Department {
    const actor = this.#actor();
    const at = new Date(this.now()).toISOString();
    const { before, after } = this.db.transaction((tx) => {
      const current = this.#findDepartment(tx, id);
      this.#assertDepartmentNameFree(tx, name, id);
      const updated = tx.update(departments)
        .set({ name: name.trim(), nameKey: normalizeText(name), updatedAt: at })
        .where(eq(departments.id, id)).returning().get();
      this.#queueDepartment(tx, updated);
      return { before: current, after: updated };
    });
    this.audit({
      action: 'departamento.renombrado', operatorId: actor.id, entity: 'departments', entityId: id,
      data: { nombre: after.name, antes: before.name },
    });
    return toDepartment(after);
  }

  setDepartmentActive(id: string, active: boolean): Department {
    const actor = this.#actor();
    const at = new Date(this.now()).toISOString();
    const row = this.db.transaction((tx) => {
      this.#findDepartment(tx, id);
      if (!active && id === NO_DEPARTMENT_ID) throw new PosError('CONFLICTO', '«Sin departamento» no se puede desactivar.');
      const updated = tx.update(departments).set({ active, updatedAt: at }).where(eq(departments.id, id)).returning().get();
      this.#queueDepartment(tx, updated);
      return updated;
    });
    this.audit({
      action: active ? 'departamento.activado' : 'departamento.desactivado', operatorId: actor.id, entity: 'departments', entityId: id,
      data: { nombre: row.name },
    });
    return toDepartment(row);
  }

  // ---------------------------------------------------------------- privados

  #actor(): CurrentOperator {
    const operator = this.session.current();
    if (!operator) throw new PosError('SIN_SESION', 'Inicia sesión para continuar.');
    return operator;
  }

  #find(tx: Pick<Db, 'select'> | Tx, id: string): ProductRow {
    const row = tx.select().from(products).where(eq(products.id, id)).get();
    if (!row) throw new PosError('NO_ENCONTRADO', 'Ese producto no existe.');
    return row;
  }

  #findDepartment(tx: Tx, id: string): DepartmentRow {
    const row = tx.select().from(departments).where(eq(departments.id, id)).get();
    if (!row) throw new PosError('NO_ENCONTRADO', 'Ese departamento no existe.');
    return row;
  }

  #codesOf(tx: Pick<Db, 'select'> | Tx, productId: string): string[] {
    return tx.select({ code: productBarcodes.code }).from(productBarcodes)
      .where(eq(productBarcodes.productId, productId)).orderBy(asc(productBarcodes.createdAt), asc(productBarcodes.code)).all()
      .map((r) => r.code);
  }

  #detail(tx: Pick<Db, 'select'> | Tx, row: ProductRow): ProductDetail {
    return {
      id: row.id,
      description: row.description,
      unit: row.unit,
      priceCents: row.priceCents,
      wholesalePriceCents: row.wholesalePriceCents,
      stockQty: row.stockQty,
      active: row.active,
      departmentId: row.departmentId,
      costCents: row.costCents,
      minStock: row.minStock,
      barcodes: this.#codesOf(tx, row.id),
    };
  }

  /** Recorta, quita vacíos y repetidos de la misma lista. */
  #cleanCodes(list: readonly string[]): string[] {
    return [...new Set(list.map(normalizeBarcode).filter((c) => c !== ''))];
  }

  /** Un código que ya es de OTRO producto falla con el nombre de ese producto. El UNIQUE de la base es la red de seguridad. */
  #assertCodesFree(tx: Tx, codes: readonly string[], ownerId: string | null): void {
    if (codes.length === 0) return;
    const taken = tx.select({ code: productBarcodes.code, description: products.description }).from(productBarcodes)
      .innerJoin(products, eq(products.id, productBarcodes.productId))
      .where(and(inArray(productBarcodes.code, [...codes]), ownerId ? ne(productBarcodes.productId, ownerId) : undefined))
      .all();
    const first = taken[0];
    if (first) throw new PosError('CONFLICTO', `El código ${first.code} ya es del producto «${first.description}».`);
  }

  #assertDepartmentUsable(tx: Tx, id: string): void {
    const dept = this.#findDepartment(tx, id);
    if (!dept.active) throw new PosError('CONFLICTO', `El departamento «${dept.name}» está desactivado.`);
  }

  #assertDepartmentNameFree(tx: Tx, name: string, exceptId?: string): void {
    const key = normalizeText(name);
    const taken = tx.select({ id: departments.id }).from(departments).where(eq(departments.nameKey, key)).get();
    if (taken && taken.id !== exceptId) throw new PosError('CONFLICTO', 'Ya existe un departamento con ese nombre.');
  }

  /** Lo que viaja a la nube de un producto: con sus códigos, sin `stock_qty` ni `search_text` (ADR-011). */
  #queueProduct(tx: Tx, row: ProductRow, barcodes: readonly string[]): void {
    tx.insert(outbox).values({
      entity: 'products',
      entityId: row.id,
      op: 'upsert',
      payload: {
        id: row.id,
        description: row.description,
        departmentId: row.departmentId,
        unit: row.unit,
        costCents: row.costCents,
        priceCents: row.priceCents,
        wholesalePriceCents: row.wholesalePriceCents,
        minStock: row.minStock,
        active: row.active,
        barcodes,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      },
      createdAt: row.updatedAt,
    }).run();
  }

  #queueDepartment(tx: Tx, row: DepartmentRow): void {
    tx.insert(outbox).values({
      entity: 'departments',
      entityId: row.id,
      op: 'upsert',
      payload: { id: row.id, name: row.name, active: row.active, createdAt: row.createdAt, updatedAt: row.updatedAt },
      createdAt: row.updatedAt,
    }).run();
  }
}

/** Costo 0 es «sin costo» (igual que en el importador): así «con costo» siempre significa que hay un costo real. */
export const noCostIfZero = (costCents: number | null): number | null => (costCents === 0 ? null : costCents);

export function warningsFor(input: { costCents: number | null; priceCents: number }): string[] {
  if (input.costCents === null || input.costCents === 0) return [WARN_NO_COST];
  return input.priceCents < input.costCents ? [WARN_BELOW_COST] : [];
}
