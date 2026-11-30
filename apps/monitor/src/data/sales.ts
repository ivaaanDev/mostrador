// Hoy y Ventas del día. Las cifras salen de las ventas y reembolsos que ya llegaron a la nube.

import { businessDate } from '@pos/core';
import { nameOf, userNameMap } from './names';
import type { MonitorSource } from './source';
import type { RefundRow, SaleLineRow, SaleRow } from './types';

export interface TodayView {
  readonly date: string;
  readonly salesCount: number;
  /** Todo lo cobrado hoy (cobradas y canceladas; lo que lo quita es el reembolso), con redondeo. */
  readonly salesCents: number;
  readonly refundsCount: number;
  readonly refundsCents: number;
  readonly netCents: number;
}

const saleTotal = (s: Pick<SaleRow, 'total_cents' | 'rounding_cents'>): number => s.total_cents + s.rounding_cents;

export async function loadToday(source: MonitorSource, now: number): Promise<TodayView> {
  const date = businessDate(new Date(now));
  const [sales, refunds] = await Promise.all([source.salesOfDay(date), source.refundsOfDay(date)]);
  const salesCents = sales.reduce((sum, s) => sum + saleTotal(s), 0);
  const refundsCents = refunds.reduce((sum, r) => sum + r.amount_cents, 0);
  return { date, salesCount: sales.length, salesCents, refundsCount: refunds.length, refundsCents, netCents: salesCents - refundsCents };
}

export type SaleStatusView = 'cobrada' | 'cancelada' | 'devuelta';

/** Igual que `viewStatus` de la caja: «devuelta» = todo lo cobrado (total + redondeo) ya se reembolsó. */
export function viewStatus(sale: Pick<SaleRow, 'status' | 'total_cents' | 'rounding_cents'>, refundedCents: number, refundCount: number): SaleStatusView {
  if (sale.status === 'cancelada') return 'cancelada';
  if (refundCount > 0 && refundedCents === saleTotal(sale)) return 'devuelta';
  return 'cobrada';
}

export interface SaleListItem {
  readonly id: string;
  readonly folio: number;
  readonly createdAt: string;
  readonly operatorName: string;
  readonly totalCents: number;
  readonly status: SaleStatusView;
}

function refundTotals(refunds: readonly RefundRow[]): Map<string, { cents: number; count: number }> {
  const bySale = new Map<string, { cents: number; count: number }>();
  for (const r of refunds) {
    const e = bySale.get(r.sale_id) ?? { cents: 0, count: 0 };
    e.cents += r.amount_cents;
    e.count += 1;
    bySale.set(r.sale_id, e);
  }
  return bySale;
}

/** Ventas de un día (más reciente primero) o, con `folio`, las que tengan ese folio. */
export async function loadSales(source: MonitorSource, query: { readonly date: string; readonly folio?: number | null }): Promise<SaleListItem[]> {
  const [sales, names] = await Promise.all([
    query.folio ? source.salesByFolio(query.folio) : source.salesOfDay(query.date),
    userNameMap(source),
  ]);
  const totals = refundTotals(await source.refundsOfSales(sales.map((s) => s.id)));
  return [...sales]
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.folio - a.folio)
    .map((s): SaleListItem => {
      const t = totals.get(s.id);
      return {
        id: s.id, folio: s.folio, createdAt: s.created_at, operatorName: nameOf(names, s.operator_id),
        totalCents: saleTotal(s), status: viewStatus(s, t?.cents ?? 0, t?.count ?? 0),
      };
    });
}

export interface SaleDetailView {
  readonly sale: SaleListItem;
  readonly paidCents: number;
  readonly changeCents: number;
  readonly roundingCents: number;
  readonly notes: string | null;
  readonly cancelReason: string | null;
  /** `cost_*` viene en null si el usuario no tiene `reportes.ver`. */
  readonly lines: readonly SaleLineRow[];
  readonly refunds: readonly { readonly id: string; readonly kind: 'cancelacion' | 'devolucion'; readonly reason: string; readonly amountCents: number; readonly createdAt: string }[];
}

export async function loadSaleDetail(source: MonitorSource, saleId: string): Promise<SaleDetailView | null> {
  const list = await loadSalesById(source, saleId);
  if (!list) return null;
  const [lines, refunds] = await Promise.all([source.saleLinesOfSales([saleId]), source.refundsOfSales([saleId])]);
  return {
    sale: list.item,
    paidCents: list.row.paid_cents,
    changeCents: list.row.change_cents,
    roundingCents: list.row.rounding_cents,
    notes: list.row.notes,
    cancelReason: list.row.cancel_reason,
    lines: [...lines].sort((a, b) => a.position - b.position),
    refunds: refunds
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((r) => ({ id: r.id, kind: r.kind, reason: r.reason, amountCents: r.amount_cents, createdAt: r.created_at })),
  };
}

async function loadSalesById(source: MonitorSource, saleId: string): Promise<{ row: SaleRow; item: SaleListItem } | null> {
  const found = await source.saleById(saleId);
  if (!found) return null;
  const names = await userNameMap(source);
  const t = refundTotals(await source.refundsOfSales([saleId])).get(saleId);
  return {
    row: found,
    item: {
      id: found.id, folio: found.folio, createdAt: found.created_at, operatorName: nameOf(names, found.operator_id),
      totalCents: saleTotal(found), status: viewStatus(found, t?.cents ?? 0, t?.count ?? 0),
    },
  };
}

