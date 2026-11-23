// Inventario (D3): llegada de mercancía, ajuste por conteo y productos bajos.
//
// No mueve efectivo, así que NO exige caja abierta: solo sesión y permiso (`inventario.ajustar` para escribir,
// `inventario.ver` para la lista de bajos). Main calcula todo; la ventana manda producto, cantidad o conteo, costo,
// motivo y `movementId`.
//
// Idempotencia: `movementId` nace al abrir el diálogo y se usa como id del movimiento. Repetir la llamada con el mismo
// id responde el movimiento que ya existe, sin escribir. Con otro producto u otro tipo es CONFLICTO.
// El conteo revisa el id ANTES de calcular la diferencia: un reintento no vuelve a ajustar contra la existencia nueva.

import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { can, type Permission } from '@pos/core';
import type { CurrentOperator, LowStockItem, StockMovementResult } from '@pos/contracts';
import type { Db } from '../db';
import { departments, products, stockMovements } from '../db/schema';
import { PosError } from '../errors';
import type { Audit } from './audit';
import type { CatalogService } from './catalog';
import { recordMovement, type Tx } from './stock';

export interface AddStockInput {
  readonly movementId: string;
  readonly productId: string;
  /** Piezas, o gramos si es granel. */
  readonly qty: number;
  /** Centavos por pieza o por kilo. 0 o null = sin costo (no cambia el último costo). */
  readonly costCents: number | null;
}

export interface CountInput {
  readonly movementId: string;
  readonly productId: string;
  /** Existencia contada: piezas, o gramos si es granel. */
  readonly countedQty: number;
  readonly reason: string;
}

export class InventoryService {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly session: { current(): CurrentOperator | null },
    private readonly catalog: Pick<CatalogService, 'setLastCostIn'>,
    private readonly now: () => number = Date.now,
  ) {}

  addStock(input: AddStockInput): StockMovementResult {
    const actor = this.#actor('inventario.ajustar');
    if (!Number.isInteger(input.qty) || input.qty <= 0) throw new PosError('VALIDACION', 'La cantidad debe ser mayor que cero.');
    const cost = input.costCents === 0 ? null : input.costCents;
    if (cost !== null && (!Number.isInteger(cost) || cost < 0)) throw new PosError('VALIDACION', 'El costo no es válido.');
    const at = new Date(this.now()).toISOString();

    const result = this.db.transaction((tx) => {
      const existing = this.#existing(tx, input.movementId, input.productId, 'entrada');
      if (existing) return { result: existing, created: false };
      this.#product(tx, input.productId);
      recordMovement(tx, {
        id: input.movementId, productId: input.productId, type: 'entrada', qty: input.qty, costCents: cost,
        operatorId: actor.id, at,
      });
      this.catalog.setLastCostIn(tx, input.productId, cost, at);
      return { result: this.#view(tx, input.movementId), created: true };
    });
    if (result.created) {
      this.audit({
        action: 'inventario.entrada', operatorId: actor.id, entity: 'stock_movements', entityId: input.movementId,
        data: { productoId: input.productId, cantidad: input.qty, costoCentavos: cost },
      });
    }
    return result.result;
  }

  countAdjust(input: CountInput): StockMovementResult {
    const actor = this.#actor('inventario.ajustar');
    const reason = input.reason.trim();
    if (reason.length < 1 || reason.length > 120) throw new PosError('VALIDACION', 'El motivo es obligatorio y de hasta 120 letras.');
    if (!Number.isInteger(input.countedQty) || input.countedQty < 0) throw new PosError('VALIDACION', 'La existencia contada no puede ser negativa.');
    const at = new Date(this.now()).toISOString();

    const result = this.db.transaction((tx) => {
      const existing = this.#existing(tx, input.movementId, input.productId, 'ajuste');
      if (existing) return { result: existing, created: false };
      const product = this.#product(tx, input.productId);
      const diff = input.countedQty - product.stockQty;
      if (diff === 0) throw new PosError('VALIDACION', 'La existencia ya es esa.');
      recordMovement(tx, {
        id: input.movementId, productId: input.productId, type: 'ajuste', qty: diff, operatorId: actor.id, reason, at,
      });
      return { result: this.#view(tx, input.movementId), created: true };
    });
    if (result.created) {
      this.audit({
        action: 'inventario.ajuste', operatorId: actor.id, entity: 'stock_movements', entityId: input.movementId,
        data: { productoId: input.productId, diferencia: result.result.qty, motivo: reason },
      });
    }
    return result.result;
  }

  /** Activos con mínimo > 0 y existencia ≤ mínimo, del que más falta al que menos. Solo lectura. */
  lowStock(input: { departmentId?: string | null } = {}): LowStockItem[] {
    this.#actor('inventario.ver');
    const rows = this.db.select({
      id: products.id, description: products.description, departmentId: products.departmentId, departmentName: departments.name,
      unit: products.unit, stockQty: products.stockQty, minStock: products.minStock,
    }).from(products)
      .innerJoin(departments, eq(departments.id, products.departmentId))
      .where(and(
        eq(products.active, true), gt(products.minStock, 0), sql`${products.stockQty} <= ${products.minStock}`,
        input.departmentId ? eq(products.departmentId, input.departmentId) : undefined,
      ))
      .orderBy(sql`(${products.minStock} - ${products.stockQty}) DESC`, asc(products.searchText), asc(products.id))
      .all();
    return rows.map((r) => ({ ...r, missingQty: r.minStock - r.stockQty }));
  }

  // ---------------------------------------------------------------- internos

  #existing(tx: Tx, movementId: string, productId: string, type: 'entrada' | 'ajuste'): StockMovementResult | null {
    const row = tx.select().from(stockMovements).where(eq(stockMovements.id, movementId)).get();
    if (!row) return null;
    if (row.productId !== productId || row.type !== type) {
      throw new PosError('CONFLICTO', 'Ese identificador de movimiento ya se usó con otros datos.');
    }
    return this.#view(tx, movementId);
  }

  #product(tx: Tx, id: string) {
    const row = tx.select().from(products).where(eq(products.id, id)).get();
    if (!row) throw new PosError('NO_ENCONTRADO', 'Ese producto no existe.');
    return row;
  }

  #view(tx: Tx, movementId: string): StockMovementResult {
    const m = tx.select().from(stockMovements).where(eq(stockMovements.id, movementId)).get()!;
    const p = this.#product(tx, m.productId);
    return {
      id: m.id, productId: m.productId, type: m.type === 'entrada' ? 'entrada' : 'ajuste', qty: m.qty,
      costCents: m.costCents, reason: m.reason, unit: p.unit, stockQty: p.stockQty,
    };
  }

  #actor(permission: Permission): CurrentOperator {
    const actor = this.session.current();
    if (!actor) throw new PosError('SIN_SESION', 'Inicia sesión para continuar.');
    if (!can(actor, permission)) {
      this.audit({ action: 'permiso.denegado', operatorId: actor.id, data: { permiso: permission } });
      throw new PosError('SIN_PERMISO', 'Tu usuario no tiene permiso para hacer esto.');
    }
    return actor;
  }
}
