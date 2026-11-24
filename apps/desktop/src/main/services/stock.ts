// Existencias. `stock_movements` solo se agrega (lo imponen dos triggers de la migración 0002) y
// `products.stock_qty` es una caché que se mueve en la MISMA transacción que cada movimiento.
// Aquí vive la única función que las toca; la venta (C1) y los ajustes (D3) la llamarán.

import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { outbox, products, stockMovements, STOCK_MOVEMENT_TYPES } from '../db/schema';
import { PosError } from '../errors';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export interface MovementInput {
  /** Identificador del movimiento (idempotencia: lo manda quien llama). Por omisión, uno nuevo. */
  readonly id?: string;
  readonly productId: string;
  readonly type: StockMovementType;
  /** Con signo: entra suma, sale resta. Entero (piezas, o gramos si es granel) y distinto de cero. */
  readonly qty: number;
  readonly costCents?: number | null;
  readonly operatorId: string;
  readonly reason?: string | null;
  readonly reference?: string | null;
  /** ISO en UTC. Por omisión, ahora. */
  readonly at?: string;
}

/** Debe llamarse dentro de una transacción: si algo falla, ni el movimiento ni la caché se quedan. */
export function recordMovement(tx: Tx, input: MovementInput) {
  if (!Number.isInteger(input.qty) || input.qty === 0) {
    throw new PosError('VALIDACION', 'La cantidad del movimiento debe ser un entero distinto de cero.');
  }
  const at = input.at ?? new Date().toISOString();

  const moved = tx.update(products)
    .set({ stockQty: sql`${products.stockQty} + ${input.qty}` })
    .where(eq(products.id, input.productId))
    .returning({ id: products.id })
    .get();
  if (!moved) throw new PosError('NO_ENCONTRADO', 'Ese producto no existe.');

  const row = tx.insert(stockMovements).values({
    id: input.id ?? randomUUID(),
    productId: input.productId,
    type: input.type,
    qty: input.qty,
    costCents: input.costCents ?? null,
    operatorId: input.operatorId,
    reason: input.reason ?? null,
    reference: input.reference ?? null,
    createdAt: at,
  }).returning().get();

  tx.insert(outbox).values({ entity: 'stock_movements', entityId: row.id, op: 'upsert', payload: row, createdAt: at }).run();
  return row;
}
