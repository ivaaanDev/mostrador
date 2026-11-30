// Corte del celular: la misma cuenta que `CorteService.#cutFor` de la caja, con `buildCashCut` de @pos/core
// sobre lo que ya llegó a la nube. Sin `reportes.ver`, la ganancia, las ventas sin costo y los departamentos van en null.

import {
  buildCashCut, normalizeCashCut, redactCashCut, type CashCut, type CashCutLine, type CashCutRefundLine, type CashMovementView,
} from '@pos/core';
import { nameOf, uniq, userNameMap } from './names';
import type { MonitorSource } from './source';
import type { CashSessionRow, ProductRow, SaleLineRow } from './types';

export interface OpenCutView {
  readonly cashSessionId: string;
  readonly businessDate: string;
  readonly openedAt: string;
  readonly cut: CashCut;
}

/** Una caja abierta con su corte; si hay más de una, la más reciente. `null` si no hay caja abierta. */
export async function loadOpenCut(source: MonitorSource, canSeeReports: boolean): Promise<OpenCutView | null> {
  const open = [...(await source.openCash())].sort((a, b) => b.opened_at.localeCompare(a.opened_at))[0];
  if (!open) return null;
  const session = await source.cashSession(open.id);
  if (!session) return null;
  const cut = await cutFor(source, session);
  return { cashSessionId: session.id, businessDate: session.business_date, openedAt: session.opened_at, cut: redactCashCut(cut, canSeeReports) };
}

export async function cutFor(source: MonitorSource, session: Pick<CashSessionRow, 'id' | 'opening_cents'>): Promise<CashCut> {
  const [movementRows, sales, refunds, names, departments] = await Promise.all([
    source.cashMovements(session.id),
    source.salesOfSession(session.id),
    source.refundsOfSession(session.id),
    userNameMap(source),
    source.departments(),
  ]);
  const [saleLines, refundLineRows] = await Promise.all([
    source.saleLinesOfSales(sales.map((s) => s.id)),
    source.refundLinesOf(refunds.map((r) => r.id)),
  ]);
  // Los renglones reembolsados pueden ser de ventas de otra caja: se piden por id.
  const have = new Map<string, SaleLineRow>(saleLines.map((l) => [l.id, l]));
  const missing = uniq(refundLineRows.map((l) => l.sale_line_id)).filter((id) => !have.has(id));
  for (const l of await source.saleLinesByIds(missing)) have.set(l.id, l);

  // El departamento es el ACTUAL del producto; un artículo común no tiene producto y sale sin departamento.
  const productIds = uniq([...saleLines.map((l) => l.product_id), ...[...have.values()].map((l) => l.product_id)]);
  const products = new Map<string, ProductRow>((await source.productsByIds(productIds)).map((p) => [p.id, p]));
  const deptName = new Map(departments.map((d) => [d.id, d.name]));
  const dept = (productId: string | null): { departmentId: string | null; departmentName: string | null } => {
    const p = productId === null ? undefined : products.get(productId);
    return p ? { departmentId: p.department_id, departmentName: deptName.get(p.department_id) ?? null } : { departmentId: null, departmentName: null };
  };

  const movements: CashMovementView[] = [...movementRows]
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((m) => ({ id: m.id, type: m.type, amountCents: m.amount_cents, reason: m.reason, operatorName: nameOf(names, m.operator_id), createdAt: m.created_at }));
  const lines: CashCutLine[] = saleLines.map((l) => ({ saleId: l.sale_id, ...dept(l.product_id), amountCents: l.amount_cents, costTotalCents: l.cost_total_cents }));
  const refundLines: CashCutRefundLine[] = refundLineRows.flatMap((l) => {
    const sold = have.get(l.sale_line_id);
    return sold ? [{ refundId: l.refund_id, ...dept(sold.product_id), amountCents: l.amount_cents, costTotalCents: l.cost_total_cents }] : [];
  });

  return buildCashCut({
    openingCents: session.opening_cents,
    movements,
    sales: sales.map((s) => ({ id: s.id, status: s.status, totalCents: s.total_cents, roundingCents: s.rounding_cents })),
    lines,
    refunds: refunds.map((r) => ({ id: r.id, amountCents: r.amount_cents })),
    refundLines,
  });
}

export interface ClosedCutView {
  readonly cashSessionId: string;
  readonly businessDate: string;
  readonly openedAt: string;
  readonly closedAt: string;
  readonly countedCents: number | null;
  readonly expectedCents: number | null;
  readonly differenceCents: number | null;
  readonly cut: CashCut | null;
}

interface Summary { cut?: unknown; differenceCents?: unknown }
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Cortes cerrados, de la foto `cut_summary` (la nube ya quita la ganancia y los departamentos sin `reportes.ver`). */
export async function loadHistory(source: MonitorSource, canSeeReports: boolean, limit = 30): Promise<ClosedCutView[]> {
  const rows = await source.closedSessions(limit);
  return rows
    .filter((r): r is CashSessionRow & { closed_at: string } => r.closed_at !== null)
    .map((r) => {
      const s = (r.cut_summary && typeof r.cut_summary === 'object' ? r.cut_summary : {}) as Summary;
      const raw = s.cut && typeof s.cut === 'object' ? (s.cut as Parameters<typeof normalizeCashCut>[0]) : null;
      return {
        cashSessionId: r.id, businessDate: r.business_date, openedAt: r.opened_at, closedAt: r.closed_at,
        countedCents: r.counted_cents, expectedCents: r.expected_cents, differenceCents: num(s.differenceCents),
        cut: raw ? redactCashCut(normalizeCashCut(raw), canSeeReports) : null,
      };
    });
}
