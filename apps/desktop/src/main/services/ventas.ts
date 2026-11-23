// Ventas del día (D2): lista, detalle, reimpresión, devoluciones y cancelaciones.
//
// Una devolución y una cancelación son REEMBOLSOS que se registran en la caja ABIERTA del momento (`cash_session_id`),
// aunque la venta sea de otra caja. El corte cuenta todas las ventas de su caja y resta los reembolsos registrados en
// ella; un corte ya cerrado no cambia (es foto). Ver ADR-012.
//
// Cada reembolso es UNA transacción: el reembolso y sus renglones, el movimiento de existencia de cada renglón con
// producto (los artículos comunes no mueven nada), la cancelación de la venta si es el caso, `audit_log` y `outbox`.
// Si algo falla no queda nada. Main calcula todos los importes; la ventana solo manda renglones y cantidades.
//
// Idempotencia: `refundId` nace al abrir el diálogo. Repetir la llamada con el mismo id responde el reembolso que ya
// existe, sin escribir. Con otra venta u otro tipo es CONFLICTO.
//
// «Devuelta» no se guarda: se calcula al consultar (todo lo cobrado ya fue reembolsado y la venta no está cancelada).

import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  businessDate, can, NOTHING_REFUNDED, refundCheck, refundLineAmounts, remainingQty,
  type Permission, type RefundableLine, type RefundedSoFar, type RefundKind,
} from '@pos/core';
import type {
  CurrentOperator, PrintResult, RefundResult, SaleDetail, SaleDetailLine, SaleListItem, SaleRefundView, SaleStatusView,
} from '@pos/contracts';
import type { Db } from '../db';
import type { Printer } from '../devices/printer';
import { operators, outbox, saleLines, saleRefundLines, saleRefunds, sales } from '../db/schema';
import { PosError } from '../errors';
import { writeAudit, type Audit } from './audit';
import type { CashService } from './cash';
import type { CorteService } from './corte';
import { PRINTER_NOT_CONFIGURED } from './sales';
import { recordMovement, type Tx } from './stock';

type Q = Db | Tx;
type SaleRow = typeof sales.$inferSelect;
type SaleLineRow = typeof saleLines.$inferSelect;

export interface ReturnInput {
  readonly saleId: string;
  readonly refundId: string;
  readonly reason: string;
  readonly lines: readonly { readonly saleLineId: string; readonly qty: number }[];
}

export interface CancelInput {
  readonly saleId: string;
  readonly refundId: string;
  readonly reason: string;
}

/** El estado que se muestra. «Devuelta» = todo lo cobrado (total + redondeo) ya se reembolsó. */
export function viewStatus(sale: Pick<SaleRow, 'status' | 'totalCents' | 'roundingCents'>, refundedCents: number, refundCount: number): SaleStatusView {
  if (sale.status === 'cancelada') return 'cancelada';
  if (refundCount > 0 && refundedCents === sale.totalCents + sale.roundingCents) return 'devuelta';
  return 'cobrada';
}

export class VentasService {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly session: { current(): CurrentOperator | null },
    private readonly cash: Pick<CashService, 'openSessionId'>,
    private readonly corte: Pick<CorteService, 'expectedCents'>,
    private readonly printer: Printer,
    private readonly deviceId: () => string | null,
    private readonly now: () => number = Date.now,
  ) {}

  // ---------------------------------------------------------------- consulta

  /** Ventas de un día de negocio (hoy por omisión) o, con folio, esa venta sea del día que sea. De la más nueva a la más vieja. */
  list(input: { date?: string; folio?: number } = {}): SaleListItem[] {
    this.#actor('venta.verDelDia');
    const where = input.folio !== undefined
      ? and(eq(sales.folio, input.folio), eq(sales.deviceId, this.deviceId() ?? ''))
      : eq(sales.businessDate, input.date ?? businessDate(new Date(this.now())));
    const rows = this.db
      .select({ sale: sales, operatorName: operators.name })
      .from(sales)
      .innerJoin(operators, eq(operators.id, sales.operatorId))
      .where(where)
      .orderBy(sql`${sales.folio} desc`)
      .all();
    if (rows.length === 0) return [];

    const totals = new Map<string, { cents: number; count: number }>();
    const grouped = this.db
      .select({ saleId: saleRefunds.saleId, cents: sql<number>`sum(${saleRefunds.amountCents})`, count: sql<number>`count(*)` })
      .from(saleRefunds)
      .where(inArray(saleRefunds.saleId, rows.map((r) => r.sale.id)))
      .groupBy(saleRefunds.saleId)
      .all();
    for (const g of grouped) totals.set(g.saleId, { cents: Number(g.cents), count: Number(g.count) });

    return rows.map(({ sale, operatorName }) => {
      const refunded = totals.get(sale.id) ?? { cents: 0, count: 0 };
      return this.#item(sale, operatorName, refunded.cents, refunded.count);
    });
  }

  detail(saleId: string): SaleDetail {
    this.#actor('venta.verDelDia');
    return this.#detail(this.db, saleId);
  }

  /** Reimprime el ticket. Nunca escribe en la venta; un fallo vuelve como aviso. */
  async reprint(saleId: string): Promise<PrintResult> {
    const actor = this.#actor('venta.verDelDia');
    const sale = this.db
      .select({ sale: sales, operatorName: operators.name })
      .from(sales)
      .innerJoin(operators, eq(operators.id, sales.operatorId))
      .where(eq(sales.id, saleId))
      .get();
    if (!sale) throw new PosError('NO_ENCONTRADO', 'Esa venta no existe.');
    if (!this.printer.configured) return { printWarning: PRINTER_NOT_CONFIGURED };
    const lines = this.db.select().from(saleLines).where(eq(saleLines.saleId, saleId)).orderBy(saleLines.position).all();
    try {
      await this.printer.printSale({
        folio: sale.sale.folio, createdAt: sale.sale.createdAt, operatorName: sale.operatorName,
        lines: lines.map((l) => ({
          description: l.description, qty: l.qty, unit: l.unit, unitPriceCents: l.unitPriceCents, amountCents: l.amountCents,
        })),
        totalCents: sale.sale.totalCents, roundingCents: sale.sale.roundingCents, paidCents: sale.sale.paidCents,
        changeCents: sale.sale.changeCents, notes: sale.sale.notes, reprint: true,
      });
      return { printWarning: null };
    } catch (err) {
      this.audit({ action: 'venta.impresion_fallida', operatorId: actor.id, entity: 'sales', entityId: saleId, data: { error: String(err) } });
      return { printWarning: 'No se pudo imprimir el ticket.' };
    }
  }

  // ---------------------------------------------------------------- reembolsos

  devolver(input: ReturnInput): RefundResult {
    return this.#refund('devolucion', 'venta.devolucion', input);
  }

  cancelar(input: CancelInput): RefundResult {
    return this.#refund('cancelacion', 'venta.cancelar', { ...input, lines: null });
  }

  #refund(
    kind: RefundKind,
    permission: Permission,
    input: { saleId: string; refundId: string; reason: string; lines: ReturnInput['lines'] | null },
  ): RefundResult {
    const actor = this.#actor(permission);
    const reason = input.reason.trim();
    if (reason.length < 1 || reason.length > 120) throw new PosError('VALIDACION', 'El motivo es obligatorio y de hasta 120 letras.');
    const at = new Date(this.now());
    const createdAt = at.toISOString();

    const done = this.db.transaction((tx) => {
      // Mismo reembolso otra vez (doble Enter, reintento): se responde el que ya existe, sin escribir.
      const existing = tx.select().from(saleRefunds).where(eq(saleRefunds.id, input.refundId)).get();
      if (existing) {
        if (existing.saleId !== input.saleId || existing.kind !== kind) {
          throw new PosError('CONFLICTO', 'Ese identificador de reembolso ya se usó con otros datos.');
        }
        return { refund: existing, replayed: true };
      }

      const cashSessionId = this.cash.openSessionId(tx);
      if (!cashSessionId) throw new PosError('CONFLICTO', 'Abre la caja antes de regresar dinero.');

      const sale = tx.select().from(sales).where(eq(sales.id, input.saleId)).get();
      if (!sale) throw new PosError('NO_ENCONTRADO', 'Esa venta no existe.');
      if (sale.status === 'cancelada') throw new PosError('CONFLICTO', 'Esa venta ya está cancelada.');

      const lines = tx.select().from(saleLines).where(eq(saleLines.saleId, sale.id)).orderBy(saleLines.position).all();
      const prior = this.#refundedByLine(tx, sale.id);
      const soFar = (line: SaleLineRow): RefundedSoFar => prior.get(line.id) ?? NOTHING_REFUNDED;
      if (lines.every((l) => remainingQty(l, soFar(l)) === 0)) throw new PosError('VALIDACION', 'Ya se devolvió todo.');

      // Qué renglones y cuánto de cada uno.
      const wanted = new Map<string, number>();
      if (input.lines === null) {
        for (const l of lines) if (remainingQty(l, soFar(l)) > 0) wanted.set(l.id, remainingQty(l, soFar(l)));
      } else {
        for (const item of input.lines) {
          if (wanted.has(item.saleLineId)) throw new PosError('VALIDACION', 'Un renglón viene repetido.');
          wanted.set(item.saleLineId, item.qty);
        }
      }

      const picked: { line: SaleLineRow; qty: number; amountCents: number; costTotalCents: number | null }[] = [];
      for (const [lineId, qty] of wanted) {
        const line = lines.find((l) => l.id === lineId);
        if (!line) throw new PosError('VALIDACION', 'Ese renglón no es de esta venta.');
        if (qty > remainingQty(line, soFar(line))) {
          throw new PosError('VALIDACION', `No se puede devolver más de lo vendido: «${line.description}».`);
        }
        const amounts = refundLineAmounts(asRefundable(line), soFar(line), qty);
        picked.push({ line, qty, ...amounts });
      }

      // Si con esto no queda nada por reembolsar, este reembolso también regresa el redondeo de la venta
      // (una devolución parcial no lo toca). Así lo reembolsado siempre llega a total + redondeo, ni un centavo más.
      const pickedQty = new Map(picked.map((p) => [p.line.id, p.qty]));
      const completes = lines.every((l) => remainingQty(l, soFar(l)) - (pickedQty.get(l.id) ?? 0) === 0);
      const linesCents = picked.reduce((sum, p) => sum + p.amountCents, 0);
      const amountCents = linesCents + (completes ? sale.roundingCents : 0);
      const costs = picked.map((p) => p.costTotalCents).filter((c): c is number => c !== null);
      const costTotalCents = costs.length === 0 ? null : costs.reduce((a, b) => a + b, 0);

      // No se puede regresar más efectivo del que hay en la caja abierta.
      const message = refundCheck(this.corte.expectedCents(tx) ?? 0, amountCents);
      if (message) throw new PosError('VALIDACION', message);

      const refund = tx.insert(saleRefunds).values({
        id: input.refundId, saleId: sale.id, kind, cashSessionId, operatorId: actor.id, reason,
        amountCents, costTotalCents, businessDate: businessDate(at), createdAt,
      }).returning().get();
      tx.insert(outbox).values({ entity: 'sale_refunds', entityId: refund.id, op: 'upsert', payload: refund, createdAt }).run();

      for (const p of picked) {
        const row = tx.insert(saleRefundLines).values({
          id: randomUUID(), refundId: refund.id, saleLineId: p.line.id, qty: p.qty,
          amountCents: p.amountCents, costTotalCents: p.costTotalCents,
        }).returning().get();
        tx.insert(outbox).values({ entity: 'sale_refund_lines', entityId: row.id, op: 'upsert', payload: row, createdAt }).run();
        // Los artículos comunes no tienen producto: no mueven existencia. En granel, `qty` ya son gramos.
        if (p.line.productId) {
          recordMovement(tx, {
            productId: p.line.productId, type: kind === 'cancelacion' ? 'cancelacion' : 'devolucion', qty: p.qty,
            costCents: p.line.costCents, operatorId: actor.id, reason, reference: refund.id, at: createdAt,
          });
        }
      }

      if (kind === 'cancelacion') {
        const cancelled = tx.update(sales)
          .set({ status: 'cancelada', cancelledAt: createdAt, cancelledBy: actor.id, cancelReason: reason })
          .where(and(eq(sales.id, sale.id), eq(sales.status, 'cobrada')))
          .returning().get();
        if (!cancelled) throw new PosError('CONFLICTO', 'Esa venta ya está cancelada.');
        tx.insert(outbox).values({ entity: 'sales', entityId: cancelled.id, op: 'upsert', payload: cancelled, createdAt }).run();
      }

      writeAudit(tx, {
        action: kind === 'cancelacion' ? 'venta.cancelada' : 'venta.devolucion',
        operatorId: actor.id, entity: 'sale_refunds', entityId: refund.id,
        data: {
          ventaId: sale.id, folio: sale.folio, montoCentavos: amountCents, motivo: reason,
          renglones: picked.map((p) => ({ renglon: p.line.id, cantidad: p.qty, importeCentavos: p.amountCents })),
        },
      }, createdAt);
      return { refund, replayed: false };
    });

    return { sale: this.#detail(this.db, done.refund.saleId), expectedCents: this.corte.expectedCents() ?? 0 };
  }

  // ---------------------------------------------------------------- internos

  #actor(permission: Permission): CurrentOperator {
    const actor = this.session.current();
    if (!actor) throw new PosError('SIN_SESION', 'Inicia sesión para continuar.');
    if (!can(actor, permission)) {
      this.audit({ action: 'permiso.denegado', operatorId: actor.id, data: { permiso: permission } });
      throw new PosError('SIN_PERMISO', 'Tu usuario no tiene permiso para hacer esto.');
    }
    return actor;
  }

  #item(sale: SaleRow, operatorName: string, refundedCents: number, refundCount: number): SaleListItem {
    return {
      id: sale.id, folio: sale.folio, businessDate: sale.businessDate, createdAt: sale.createdAt, operatorName,
      totalCents: sale.totalCents, roundingCents: sale.roundingCents,
      status: viewStatus(sale, refundedCents, refundCount), refundedCents,
    };
  }

  /** Lo ya reembolsado de cada renglón de una venta. */
  #refundedByLine(q: Q, saleId: string): Map<string, RefundedSoFar> {
    const rows = q
      .select({ lineId: saleRefundLines.saleLineId, qty: saleRefundLines.qty, amountCents: saleRefundLines.amountCents, costTotalCents: saleRefundLines.costTotalCents })
      .from(saleRefundLines)
      .innerJoin(saleRefunds, eq(saleRefunds.id, saleRefundLines.refundId))
      .where(eq(saleRefunds.saleId, saleId))
      .all();
    const out = new Map<string, RefundedSoFar>();
    for (const r of rows) {
      const before = out.get(r.lineId) ?? NOTHING_REFUNDED;
      out.set(r.lineId, {
        qty: before.qty + r.qty,
        amountCents: before.amountCents + r.amountCents,
        costTotalCents: before.costTotalCents + (r.costTotalCents ?? 0),
      });
    }
    return out;
  }

  #detail(q: Q, saleId: string): SaleDetail {
    const row = q
      .select({ sale: sales, operatorName: operators.name })
      .from(sales)
      .innerJoin(operators, eq(operators.id, sales.operatorId))
      .where(eq(sales.id, saleId))
      .get();
    if (!row) throw new PosError('NO_ENCONTRADO', 'Esa venta no existe.');
    const { sale } = row;

    const lines = q.select().from(saleLines).where(eq(saleLines.saleId, saleId)).orderBy(saleLines.position).all();
    const byLine = this.#refundedByLine(q, saleId);
    const refundRows = q
      .select({ refund: saleRefunds, operatorName: operators.name })
      .from(saleRefunds)
      .innerJoin(operators, eq(operators.id, saleRefunds.operatorId))
      .where(eq(saleRefunds.saleId, saleId))
      .orderBy(saleRefunds.createdAt, sql`${saleRefunds}.rowid`)
      .all();
    const refundLineRows = q
      .select({ line: saleRefundLines })
      .from(saleRefundLines)
      .innerJoin(saleRefunds, eq(saleRefunds.id, saleRefundLines.refundId))
      .where(eq(saleRefunds.saleId, saleId))
      .all();
    const byId = new Map(lines.map((l) => [l.id, l]));

    const refunds: SaleRefundView[] = refundRows.map(({ refund, operatorName }) => ({
      id: refund.id, kind: refund.kind, reason: refund.reason, operatorName, amountCents: refund.amountCents,
      createdAt: refund.createdAt, cashSessionId: refund.cashSessionId,
      lines: refundLineRows.filter((r) => r.line.refundId === refund.id).map(({ line }) => ({
        saleLineId: line.saleLineId, description: byId.get(line.saleLineId)?.description ?? '', qty: line.qty,
        unit: byId.get(line.saleLineId)?.unit ?? 'pieza', amountCents: line.amountCents,
      })),
    }));
    const refundedCents = refunds.reduce((sum, r) => sum + r.amountCents, 0);

    const detailLines: SaleDetailLine[] = lines.map((l) => {
      const done = byLine.get(l.id) ?? NOTHING_REFUNDED;
      return {
        id: l.id, description: l.description, unit: l.unit, qty: l.qty, unitPriceCents: l.unitPriceCents,
        amountCents: l.amountCents, returnedQty: done.qty, returnedCents: done.amountCents, remainingQty: remainingQty(l, done),
      };
    });
    const cancelledByName = sale.cancelledBy
      ? (q.select({ name: operators.name }).from(operators).where(eq(operators.id, sale.cancelledBy)).get()?.name ?? null)
      : null;

    return {
      ...this.#item(sale, row.operatorName, refundedCents, refunds.length),
      paidCents: sale.paidCents, changeCents: sale.changeCents, notes: sale.notes,
      cancelledAt: sale.cancelledAt, cancelledByName, cancelReason: sale.cancelReason,
      lines: detailLines, refunds,
    };
  }
}

const asRefundable = (l: SaleLineRow): RefundableLine => ({
  unit: l.unit, qty: l.qty, unitPriceCents: l.unitPriceCents, amountCents: l.amountCents, costTotalCents: l.costTotalCents,
});
