// Cuentas de la caja y corte. Funciones puras: todo en centavos enteros. main las llama; la ventana no suma nada.
//
// Efectivo esperado = efectivo inicial + entradas + ventas en efectivo (total + redondeo de las 'cobrada') − salidas.
// Las ventas 'cancelada' no cuentan.
//
// PENDIENTE de la clienta: el tope de salidas. Hoy no hay tope; la regla vive SOLO en `withdrawalCheck`.

import { formatMXN, type Cents } from './money';

export const CASH_MOVEMENT_TYPES = ['entrada', 'salida'] as const;
export type CashMovementType = (typeof CASH_MOVEMENT_TYPES)[number];

/** Motivo de una entrada o salida: obligatorio, de 1 a 120 letras. */
export const CASH_REASON_MAX = 120;

/** Tope de una salida. PENDIENTE de la clienta: `null` = sin tope. */
export const MAX_WITHDRAWAL_CENTS: Cents | null = null;

export interface CashMovementView {
  readonly id: string;
  readonly type: CashMovementType;
  readonly amountCents: Cents;
  readonly reason: string;
  readonly operatorName: string;
  /** ISO en UTC. */
  readonly createdAt: string;
}

/** Ventas de un departamento. `departmentId` nulo = «Artículos comunes» (sin producto). */
export interface DepartmentSales {
  readonly departmentId: string | null;
  readonly name: string;
  readonly amountCents: Cents;
}

export const COMMON_ARTICLES_LABEL = 'Artículos comunes';

/**
 * El corte de una caja. Lo de efectivo lo ve quien tiene `caja.corte`; `departments`, `profitCents` y
 * `salesWithoutCostCents` solo llegan con `reportes.ver` (`redactCashCut` los pone en `null`).
 */
export interface CashCut {
  readonly openingCents: Cents;
  readonly inflowsCents: Cents;
  readonly outflowsCents: Cents;
  /** Ventas cobradas en efectivo: total + redondeo de cada venta 'cobrada'. */
  readonly cashSalesCents: Cents;
  /** Parte de `cashSalesCents` que es redondeo (con signo). */
  readonly roundingCents: Cents;
  readonly salesCount: number;
  readonly expectedCents: Cents;
  /** De la más vieja a la más nueva. */
  readonly movements: readonly CashMovementView[];
  readonly departments: readonly DepartmentSales[] | null;
  /** Σ (importe − costo) de los renglones con costo. */
  readonly profitCents: Cents | null;
  /** Importe de los renglones sin costo registrado (los comunes entre ellos). No entran en la ganancia. */
  readonly salesWithoutCostCents: Cents | null;
}

export interface CashCutSale {
  readonly id: string;
  readonly status: 'cobrada' | 'cancelada';
  readonly totalCents: Cents;
  readonly roundingCents: Cents;
}

export interface CashCutLine {
  readonly saleId: string;
  /** Departamento actual del producto; nulo si el renglón es un artículo común. */
  readonly departmentId: string | null;
  readonly departmentName: string | null;
  readonly amountCents: Cents;
  /** Nulo si el producto no tenía costo al cobrar. */
  readonly costTotalCents: Cents | null;
}

export interface BuildCashCutInput {
  readonly openingCents: Cents;
  readonly movements: readonly CashMovementView[];
  readonly sales: readonly CashCutSale[];
  readonly lines: readonly CashCutLine[];
}

export function buildCashCut(input: BuildCashCutInput): CashCut {
  let inflowsCents = 0;
  let outflowsCents = 0;
  for (const m of input.movements) {
    if (m.type === 'entrada') inflowsCents += m.amountCents;
    else outflowsCents += m.amountCents;
  }

  const counted = new Set<string>();
  let cashSalesCents = 0;
  let roundingCents = 0;
  for (const s of input.sales) {
    if (s.status !== 'cobrada') continue;
    counted.add(s.id);
    cashSalesCents += s.totalCents + s.roundingCents;
    roundingCents += s.roundingCents;
  }

  const byDepartment = new Map<string | null, { name: string; amountCents: Cents }>();
  let profitCents = 0;
  let salesWithoutCostCents = 0;
  for (const l of input.lines) {
    if (!counted.has(l.saleId)) continue;
    const key = l.departmentId;
    const entry = byDepartment.get(key) ?? { name: key === null ? COMMON_ARTICLES_LABEL : (l.departmentName ?? ''), amountCents: 0 };
    entry.amountCents += l.amountCents;
    byDepartment.set(key, entry);
    if (l.costTotalCents === null) salesWithoutCostCents += l.amountCents;
    else profitCents += l.amountCents - l.costTotalCents;
  }
  // Mayor venta primero; los artículos comunes siempre al final.
  const departments = [...byDepartment.entries()]
    .map(([departmentId, v]): DepartmentSales => ({ departmentId, name: v.name, amountCents: v.amountCents }))
    .sort((a, b) => {
      if ((a.departmentId === null) !== (b.departmentId === null)) return a.departmentId === null ? 1 : -1;
      return b.amountCents - a.amountCents || a.name.localeCompare(b.name, 'es');
    });

  return {
    openingCents: input.openingCents,
    inflowsCents,
    outflowsCents,
    cashSalesCents,
    roundingCents,
    salesCount: counted.size,
    expectedCents: input.openingCents + inflowsCents + cashSalesCents - outflowsCents,
    movements: input.movements,
    departments,
    profitCents,
    salesWithoutCostCents,
  };
}

/** Quita lo que solo ve quien tiene `reportes.ver`. Se aplica en main, antes de responder o imprimir. */
export function redactCashCut(cut: CashCut, canSeeReports: boolean): CashCut {
  if (canSeeReports) return cut;
  return { ...cut, departments: null, profitCents: null, salesWithoutCostCents: null };
}

/**
 * ¿Se puede sacar este monto? Devuelve el mensaje de error, o `null` si se puede.
 * Hoy solo se exige que no sea mayor que el efectivo esperado; el tope de la clienta entra aquí.
 */
export function withdrawalCheck(expectedCents: Cents, amountCents: Cents): string | null {
  if (amountCents > expectedCents) {
    return `No hay tanto efectivo en caja. Debe haber ${formatMXN(expectedCents)} y quieres sacar ${formatMXN(amountCents)}.`;
  }
  if (MAX_WITHDRAWAL_CENTS !== null && amountCents > MAX_WITHDRAWAL_CENTS) {
    return `Una salida no puede ser de más de ${formatMXN(MAX_WITHDRAWAL_CENTS)}.`;
  }
  return null;
}

export type CashCheck = { kind: 'cuadra' } | { kind: 'faltante'; amount: Cents } | { kind: 'sobrante'; amount: Cents };

export function compareCash(counted: Cents, expected: Cents): CashCheck {
  const diff = counted - expected;
  if (diff === 0) return { kind: 'cuadra' };
  return diff < 0 ? { kind: 'faltante', amount: -diff } : { kind: 'sobrante', amount: diff };
}

/** Contado − esperado: negativo es faltante, positivo es sobrante. */
export const cashDifference = (counted: Cents, expected: Cents): Cents => counted - expected;

/** El corte con lo que se tecleó al cerrar. */
export interface CashCutView {
  readonly cut: CashCut;
  readonly countedCents: Cents | null;
  readonly differenceCents: Cents | null;
  /** Tickets con renglones que se quedan para la siguiente caja. */
  readonly openTickets: number;
}

/** La foto que se guarda al cerrar (`cash_sessions.cut_summary`). Siempre completa, sin redactar. */
export interface CashCutSnapshot {
  readonly cut: CashCut;
  readonly countedCents: Cents;
  readonly differenceCents: Cents;
  readonly openTickets: number;
}
