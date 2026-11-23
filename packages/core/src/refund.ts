// Reembolsos de una venta (D2): devolver renglones o cancelar la venta. Funciones puras, todo en enteros.
//
// Regla: lo reembolsado de un renglón nunca pasa de su importe, y el ÚLTIMO reembolso de un renglón toma el resto
// exacto (importe y costo), así no queda un centavo suelto. Las cantidades son piezas, o gramos si es granel.

import type { Cents } from './money';

export const REFUND_KINDS = ['cancelacion', 'devolucion'] as const;
export type RefundKind = (typeof REFUND_KINDS)[number];

/** Lo vendido de un renglón, tal como quedó congelado al cobrar. */
export interface RefundableLine {
  readonly unit: 'pieza' | 'granel';
  readonly qty: number;
  readonly unitPriceCents: Cents;
  readonly amountCents: Cents;
  /** Nulo si el producto no tenía costo al cobrar. */
  readonly costTotalCents: Cents | null;
}

/** Lo que ya se reembolsó de ese renglón (suma de los reembolsos anteriores). */
export interface RefundedSoFar {
  readonly qty: number;
  readonly amountCents: Cents;
  readonly costTotalCents: Cents;
}

export const NOTHING_REFUNDED: RefundedSoFar = { qty: 0, amountCents: 0, costTotalCents: 0 };

/** Lo que todavía se puede reembolsar de un renglón. */
export const remainingQty = (line: Pick<RefundableLine, 'qty'>, already: Pick<RefundedSoFar, 'qty'>): number =>
  line.qty - already.qty;

export interface RefundAmounts {
  readonly amountCents: Cents;
  /** Nulo si el renglón no tenía costo. */
  readonly costTotalCents: Cents | null;
}

/**
 * Importe y costo de reembolsar `qty` de un renglón.
 * - Pieza: cantidad × precio congelado.
 * - Granel (por kilos o por importe): proporcional, `round(importe del renglón × gramos devueltos / gramos vendidos)`.
 * - Si con esto ya no queda nada del renglón, toma el resto exacto.
 * Lanza si `qty` no es un entero entre 1 y lo que queda.
 */
export function refundLineAmounts(line: RefundableLine, already: RefundedSoFar, qty: number): RefundAmounts {
  const left = remainingQty(line, already);
  if (!Number.isInteger(qty) || qty < 1) throw new RangeError('La cantidad a reembolsar debe ser un entero mayor que cero.');
  if (qty > left) throw new RangeError('No se puede reembolsar más de lo que se vendió.');

  const amountLeft = line.amountCents - already.amountCents;
  const costLeft = line.costTotalCents === null ? null : line.costTotalCents - already.costTotalCents;
  const isLast = qty === left;

  let amountCents: Cents;
  if (isLast) amountCents = amountLeft;
  else if (line.unit === 'pieza') amountCents = Math.min(qty * line.unitPriceCents, amountLeft);
  else amountCents = Math.min(Math.round((line.amountCents * qty) / line.qty), amountLeft);

  let costTotalCents: Cents | null = null;
  if (line.costTotalCents !== null && costLeft !== null) {
    costTotalCents = isLast ? costLeft : Math.min(Math.round((line.costTotalCents * qty) / line.qty), costLeft);
  }
  return { amountCents: Math.max(0, amountCents), costTotalCents: costTotalCents === null ? null : Math.max(0, costTotalCents) };
}
