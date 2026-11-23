// Cuentas de la caja y corte. Funciones puras: todo en centavos enteros. main las llama; la ventana no suma nada.
//
// Efectivo esperado = efectivo inicial + entradas + ventas − reembolsos − salidas.
// - Ventas: TODAS las de la caja (total + redondeo), cobradas o canceladas: el dinero entró.
// - Reembolsos (D2): cancelaciones y devoluciones REGISTRADAS en esta caja, sin importar de qué caja era la venta.
// - Salidas: solo las manuales (F8).
// La ganancia, las ventas sin costo y los departamentos siguen la misma regla: se suma por las ventas de la caja
// y se resta por los renglones reembolsados en ella (con su costo proporcional).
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
  /** Ventas en efectivo de la caja: total + redondeo de cada venta (cobrada o cancelada: el dinero entró). */
  readonly cashSalesCents: Cents;
  /** Parte de `cashSalesCents` que es redondeo (con signo). */
  readonly roundingCents: Cents;
  readonly salesCount: number;
  /** Cancelaciones y devoluciones registradas en esta caja (D2), sin importar de qué caja era la venta. */
  readonly refundsCents: Cents;
  readonly refundsCount: number;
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

/** Un reembolso registrado en la caja (encabezado). `amountCents` ya incluye el redondeo si la venta quedó sin nada. */
export interface CashCutRefund {
  readonly id: string;
  readonly amountCents: Cents;
}

/** Un renglón reembolsado en la caja. El departamento es el ACTUAL del producto (nulo si es un artículo común). */
export interface CashCutRefundLine {
  readonly refundId: string;
  readonly departmentId: string | null;
  readonly departmentName: string | null;
  readonly amountCents: Cents;
  /** Costo proporcional de lo reembolsado; nulo si el renglón no tenía costo. */
  readonly costTotalCents: Cents | null;
}

export interface BuildCashCutInput {
  readonly openingCents: Cents;
  readonly movements: readonly CashMovementView[];
  readonly sales: readonly CashCutSale[];
  readonly lines: readonly CashCutLine[];
  readonly refunds?: readonly CashCutRefund[];
  readonly refundLines?: readonly CashCutRefundLine[];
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
    // Cobrada o cancelada, el efectivo entró: lo que sale de la caja es el reembolso, no el estado.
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

  let refundsCents = 0;
  const refundIds = new Set<string>();
  for (const r of input.refunds ?? []) {
    refundsCents += r.amountCents;
    refundIds.add(r.id);
  }
  const touched = new Set<string | null>();
  for (const l of input.refundLines ?? []) {
    const key = l.departmentId;
    const entry = byDepartment.get(key) ?? { name: key === null ? COMMON_ARTICLES_LABEL : (l.departmentName ?? ''), amountCents: 0 };
    entry.amountCents -= l.amountCents;
    byDepartment.set(key, entry);
    touched.add(key);
    if (l.costTotalCents === null) salesWithoutCostCents -= l.amountCents;
    else profitCents -= l.amountCents - l.costTotalCents;
  }
  // Un departamento que quedó en cero por reembolsos no se muestra.
  for (const key of touched) if (byDepartment.get(key)?.amountCents === 0) byDepartment.delete(key);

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
    refundsCents,
    refundsCount: refundIds.size,
    expectedCents: input.openingCents + inflowsCents + cashSalesCents - refundsCents - outflowsCents,
    movements: input.movements,
    departments,
    profitCents,
    salesWithoutCostCents,
  };
}

/** Una foto guardada antes de la D2 no trae reembolsos: se lee como cero (no se recalcula nada). */
export function normalizeCashCut(cut: Omit<CashCut, 'refundsCents' | 'refundsCount'> & Partial<Pick<CashCut, 'refundsCents' | 'refundsCount'>>): CashCut {
  return { ...cut, refundsCents: cut.refundsCents ?? 0, refundsCount: cut.refundsCount ?? 0 };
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

/**
 * ¿Se puede regresar este monto de la caja abierta? Devuelve el mensaje de error, o `null` si se puede.
 * Solo exige que no sea mayor que el efectivo esperado. El tope de la clienta es de las salidas (`withdrawalCheck`), no de esto.
 */
export function refundCheck(expectedCents: Cents, amountCents: Cents): string | null {
  if (amountCents > expectedCents) {
    return `No hay tanto efectivo en caja para regresar. Debe haber ${formatMXN(expectedCents)} y el reembolso es de ${formatMXN(amountCents)}.`;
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
