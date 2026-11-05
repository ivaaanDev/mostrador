// Cuentas de la caja. Todo en centavos.

import type { Cents } from './money';

export interface CashTotals {
  /** Fondo con el que se abrió. */
  readonly opening: Cents;
  /** Ventas cobradas en efectivo (ya sin canceladas). */
  readonly cashSales: Cents;
  /** Devoluciones pagadas en efectivo. */
  readonly cashRefunds: Cents;
  /** Entradas de efectivo que no son venta (cambio que trae el dueño, etc.). */
  readonly inflows: Cents;
  /** Gastos y pagos a proveedores hechos con dinero del cajón. */
  readonly expenses: Cents;
  /** Retiros parciales (sangrías). */
  readonly withdrawals: Cents;
}

/** Lo que debe haber en el cajón. */
export const expectedCash = (t: CashTotals): Cents =>
  t.opening + t.cashSales - t.cashRefunds + t.inflows - t.expenses - t.withdrawals;

export type CashCheck = { kind: 'cuadra' } | { kind: 'faltante'; amount: Cents } | { kind: 'sobrante'; amount: Cents };

export function compareCash(counted: Cents, expected: Cents): CashCheck {
  const diff = counted - expected;
  if (diff === 0) return { kind: 'cuadra' };
  return diff < 0 ? { kind: 'faltante', amount: -diff } : { kind: 'sobrante', amount: diff };
}
