// Entradas, salidas, corte y cierre de la caja (D1). Todo se calcula aquí con las funciones puras de `@pos/core`;
// la ventana no suma nada.
//
// Permisos: `caja.entrada` y `caja.salida` mueven efectivo; `caja.corte` ve el efectivo, cierra y consulta cortes
// anteriores. La ganancia, las ventas sin costo y las ventas por departamento solo salen con `reportes.ver`:
// main las pone en `null` (`redactCashCut`) en lo que responde y en lo que imprime. La foto del cierre las guarda siempre.
//
// El cierre es UNA transacción: cierra la `cash_session`, guarda la foto del corte y escribe `outbox`. Después del
// cierre, un cambio en una venta (por ejemplo una cancelación de la D2) no altera la foto: el reembolso se registra
// en la caja abierta de ese momento, no en la ya cerrada.

import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import {
  buildCashCut, businessDate, can, cashDifference, normalizeCashCut, redactCashCut, withdrawalCheck,
  type CashCut, type CashCutSnapshot, type CashCutView, type CashMovementType, type CashMovementView, type Permission,
} from '@pos/core';
import type { CashCloseResult, CashMovementResult, ClosedCashDetail, ClosedCashSummary, CurrentOperator, PrintResult } from '@pos/contracts';
import type { Db } from '../db';
import { printFailureText, type CashCutReceipt, type Printer } from '../devices/printer';
import { cashMovements, cashSessions, departments, operators, outbox, products, saleLines, saleRefundLines, saleRefunds, sales } from '../db/schema';
import { PosError } from '../errors';
import type { Audit, AuditEntry } from './audit';
import type { CashService } from './cash';
import { PRINTER_NOT_CONFIGURED } from './sales';
import type { Tx } from './stock';
import type { TicketService } from './ticket';

type Q = Db | Tx;
type SessionRow = typeof cashSessions.$inferSelect;

export const MAX_HISTORY = 60;

/** Lo que dice un comando de caja del celular cuando la caja abierta ya no es la que él vio. */
export const CASH_CHANGED = 'La caja ya cambió.';

/** Lo que queda en la bitácora de una entrada o salida. Lo usan la ventana y los comandos del celular. */
export const movementAuditEntry = (operatorId: string, type: CashMovementType, row: { id: string; amountCents: number; reason: string }): AuditEntry => ({
  action: type === 'entrada' ? 'caja.entrada' : 'caja.salida', operatorId, entity: 'cash_movements', entityId: row.id,
  data: { montoCentavos: row.amountCents, motivo: row.reason },
});

/** Lo que queda en la bitácora del cierre de caja. */
export const closeAuditEntry = (operatorId: string, sessionId: string, snapshot: CashCutSnapshot): AuditEntry => ({
  action: 'caja.cerrada', operatorId, entity: 'cash_sessions', entityId: sessionId,
  data: {
    esperadoCentavos: snapshot.cut.expectedCents, contadoCentavos: snapshot.countedCents,
    diferenciaCentavos: snapshot.differenceCents, ticketsAbiertos: snapshot.openTickets,
  },
});

export interface MovementInput {
  readonly movementId: string;
  readonly amountCents: number;
  readonly reason: string;
}

export class CorteService {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly session: { current(): CurrentOperator | null },
    private readonly cash: Pick<CashService, 'notify'>,
    private readonly tickets: Pick<TicketService, 'openTicketCount'>,
    private readonly printer: Printer,
    private readonly now: () => number = Date.now,
  ) {}

  /** Se llama después de cerrar la caja (ya confirmado). Lo conecta `createServices` al respaldo automático. */
  onClosed: (() => void) | null = null;

  // ---------------------------------------------------------------- entradas y salidas

  entrada(input: MovementInput): CashMovementResult {
    return this.#move('entrada', input);
  }

  salida(input: MovementInput): CashMovementResult {
    return this.#move('salida', input);
  }

  #move(type: CashMovementType, input: MovementInput): CashMovementResult {
    const actor = this.#actor(type === 'entrada' ? 'caja.entrada' : 'caja.salida');
    const at = new Date(this.now());
    const done = this.db.transaction((tx) => this.moveIn(tx, actor, type, input, at));

    if (!done.replayed) this.audit(movementAuditEntry(actor.id, type, done.row));
    const movement: CashMovementView = {
      id: done.row.id, type, amountCents: done.row.amountCents, reason: done.row.reason,
      operatorName: this.#operatorName(this.db, done.row.operatorId), createdAt: done.row.createdAt,
    };
    const owner = this.db.select().from(cashSessions).where(eq(cashSessions.id, done.row.cashSessionId)).get();
    return { movement, expectedCents: owner ? this.#cutFor(this.db, owner).expectedCents : 0 };
  }

  /**
   * La entrada o salida, dentro de la transacción de quien llama (la ventana o un comando del celular). No revisa
   * permisos: eso es de quien llama. Con `expectedSessionId`, la caja abierta DEBE ser esa («La caja ya cambió.»).
   * Idempotente por `movementId`: el mismo movimiento otra vez responde el que ya existe, sin escribir.
   */
  moveIn(
    tx: Tx, actor: CurrentOperator, type: CashMovementType, input: MovementInput, at: Date, expectedSessionId?: string,
  ): { row: typeof cashMovements.$inferSelect; replayed: boolean } {
    const reason = input.reason.trim();
    if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
      throw new PosError('VALIDACION', 'El monto debe ser mayor que cero, en centavos enteros.');
    }
    if (reason.length < 1 || reason.length > 120) throw new PosError('VALIDACION', 'El motivo es obligatorio y de hasta 120 letras.');

    // Mismo movimiento otra vez (doble Enter, reintento): se responde el que ya existe, sin escribir.
    const existing = tx.select().from(cashMovements).where(eq(cashMovements.id, input.movementId)).get();
    if (existing) {
      if (existing.type !== type || existing.amountCents !== input.amountCents) {
        throw new PosError('CONFLICTO', 'Ese identificador de movimiento ya se usó con otros datos.');
      }
      return { row: existing, replayed: true };
    }

    const open = this.#openSession(tx);
    if (expectedSessionId !== undefined && open?.id !== expectedSessionId) throw new PosError('CONFLICTO', CASH_CHANGED);
    if (!open) throw new PosError('CONFLICTO', 'Abre la caja antes de mover efectivo.');
    if (type === 'salida') {
      const message = withdrawalCheck(this.#cutFor(tx, open).expectedCents, input.amountCents);
      if (message) throw new PosError('VALIDACION', message);
    }
    const row = tx.insert(cashMovements).values({
      id: input.movementId,
      cashSessionId: open.id,
      type,
      amountCents: input.amountCents,
      reason,
      operatorId: actor.id,
      businessDate: businessDate(at),
      createdAt: at.toISOString(),
    }).returning().get();
    tx.insert(outbox).values({ entity: 'cash_movements', entityId: row.id, op: 'upsert', payload: row, createdAt: row.createdAt }).run();
    return { row, replayed: false };
  }

  // ---------------------------------------------------------------- corte de la caja abierta

  /** El corte de la caja abierta, sin cerrarla. Con `countedCents`, calcula la diferencia (no escribe nada). */
  cut(countedCents?: number): CashCutView {
    const actor = this.#actor('caja.corte');
    const open = this.#openSession(this.db);
    if (!open) throw new PosError('CONFLICTO', 'La caja está cerrada.');
    const full = this.#cutFor(this.db, open);
    return {
      cut: redactCashCut(full, can(actor, 'reportes.ver')),
      countedCents: countedCents ?? null,
      differenceCents: countedCents === undefined ? null : cashDifference(countedCents, full.expectedCents),
      openTickets: this.tickets.openTicketCount(),
    };
  }

  /** Cierra la caja con el efectivo contado. Los tickets con renglones se quedan para la siguiente caja. */
  async close(countedCents: number, print: boolean): Promise<CashCloseResult> {
    const actor = this.#actor('caja.corte');
    const closedAt = new Date(this.now()).toISOString();

    const done = this.db.transaction((tx) => this.closeIn(tx, actor, countedCents, closedAt));

    this.audit(closeAuditEntry(actor.id, done.updated.id, done.snapshot));
    this.cash.notify();
    try { this.onClosed?.(); } catch { /* un respaldo nunca deshace ni frena el cierre */ }

    const cut = redactCashCut(done.snapshot.cut, can(actor, 'reportes.ver'));
    const printWarning = print
      ? await this.#print(actor, {
        businessDate: done.updated.businessDate, openedByName: done.openedByName, closedByName: actor.name, closedAt,
        cut, countedCents, differenceCents: done.snapshot.differenceCents,
      }, done.updated.id)
      : null;
    return { cut, countedCents, differenceCents: done.snapshot.differenceCents, openTickets: done.snapshot.openTickets, printWarning };
  }

  /**
   * El cierre, dentro de la transacción de quien llama (la ventana o un comando del celular): cierra la `cash_session`,
   * guarda la foto del corte y escribe `outbox`. No revisa permisos ni avisa: eso es de quien llama. Con
   * `expectedSessionId`, la caja abierta DEBE ser esa («La caja ya cambió.»).
   */
  closeIn(tx: Tx, actor: CurrentOperator, countedCents: number, closedAt: string, expectedSessionId?: string) {
    if (!Number.isSafeInteger(countedCents) || countedCents < 0) {
      throw new PosError('VALIDACION', 'El efectivo contado debe ser un monto en centavos enteros y sin negativos.');
    }
    const open = this.#openSession(tx);
    if (expectedSessionId !== undefined && open?.id !== expectedSessionId) throw new PosError('CONFLICTO', CASH_CHANGED);
    if (!open) throw new PosError('CONFLICTO', 'La caja ya está cerrada.');
    const full = this.#cutFor(tx, open);
    const differenceCents = cashDifference(countedCents, full.expectedCents);
    const openTickets = this.tickets.openTicketCount(tx);
    const snapshot: CashCutSnapshot = { cut: full, countedCents, differenceCents, openTickets };

    const updated = tx.update(cashSessions)
      .set({ closedAt, closedBy: actor.id, countedCents, expectedCents: full.expectedCents, cutSummary: snapshot })
      .where(and(eq(cashSessions.id, open.id), isNull(cashSessions.closedAt)))
      .returning().get();
    if (!updated) throw new PosError('CONFLICTO', 'La caja ya está cerrada.');
    tx.insert(outbox).values({ entity: 'cash_sessions', entityId: updated.id, op: 'upsert', payload: updated, createdAt: closedAt }).run();
    return { updated, snapshot, openedByName: this.#operatorName(tx, open.openedBy) };
  }

  /** Imprime el corte de la caja abierta. */
  async printCut(): Promise<PrintResult> {
    const actor = this.#actor('caja.corte');
    const open = this.#openSession(this.db);
    if (!open) throw new PosError('CONFLICTO', 'La caja está cerrada.');
    const cut = redactCashCut(this.#cutFor(this.db, open), can(actor, 'reportes.ver'));
    const printWarning = await this.#print(actor, {
      businessDate: open.businessDate, openedByName: this.#operatorName(this.db, open.openedBy), closedByName: null, closedAt: null,
      cut, countedCents: null, differenceCents: null,
    }, open.id);
    return { printWarning };
  }

  // ---------------------------------------------------------------- cortes anteriores (solo lectura, de la foto)

  history(limit: number = MAX_HISTORY): ClosedCashSummary[] {
    this.#actor('caja.corte');
    const opener = alias(operators, 'opener');
    const closer = alias(operators, 'closer');
    return this.db
      .select({
        id: cashSessions.id, businessDate: cashSessions.businessDate, openedAt: cashSessions.openedAt, closedAt: cashSessions.closedAt,
        openedByName: opener.name, closedByName: closer.name, expectedCents: cashSessions.expectedCents, countedCents: cashSessions.countedCents,
      })
      .from(cashSessions)
      .innerJoin(opener, eq(opener.id, cashSessions.openedBy))
      .innerJoin(closer, eq(closer.id, cashSessions.closedBy))
      .where(and(isNotNull(cashSessions.closedAt), isNotNull(cashSessions.cutSummary)))
      .orderBy(desc(cashSessions.closedAt))
      .limit(Math.min(Math.max(1, Math.trunc(limit)), MAX_HISTORY))
      .all()
      .map((r) => ({
        id: r.id, businessDate: r.businessDate, openedAt: r.openedAt, closedAt: r.closedAt ?? '',
        openedByName: r.openedByName, closedByName: r.closedByName,
        expectedCents: r.expectedCents ?? 0, countedCents: r.countedCents ?? 0,
        differenceCents: (r.countedCents ?? 0) - (r.expectedCents ?? 0),
      }));
  }

  historyDetail(sessionId: string): ClosedCashDetail {
    const actor = this.#actor('caja.corte');
    const { summary, snapshot } = this.#closed(sessionId);
    return { ...summary, cut: redactCashCut(snapshot.cut, can(actor, 'reportes.ver')), openTickets: snapshot.openTickets };
  }

  /** Los datos son los de la foto; lo que se oculta depende de quien lo reimprime, no de quien lo cerró. */
  async reprint(sessionId: string): Promise<PrintResult> {
    const actor = this.#actor('caja.corte');
    const { summary, snapshot } = this.#closed(sessionId);
    const printWarning = await this.#print(actor, {
      businessDate: summary.businessDate, openedByName: summary.openedByName, closedByName: summary.closedByName, closedAt: summary.closedAt,
      cut: redactCashCut(snapshot.cut, can(actor, 'reportes.ver')), countedCents: snapshot.countedCents, differenceCents: snapshot.differenceCents, reprint: true,
    }, sessionId);
    return { printWarning };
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

  #openSession(q: Q): SessionRow | undefined {
    return q.select().from(cashSessions).where(isNull(cashSessions.closedAt)).orderBy(desc(cashSessions.openedAt)).limit(1).get();
  }

  #operatorName(q: Q, id: string): string {
    return q.select({ name: operators.name }).from(operators).where(eq(operators.id, id)).get()?.name ?? '';
  }

  /** El corte completo (sin redactar) de una caja, calculado con lo que hay ahora en la base. */
  #cutFor(q: Q, session: SessionRow): CashCut {
    const movements = q
      .select({
        id: cashMovements.id, type: cashMovements.type, amountCents: cashMovements.amountCents, reason: cashMovements.reason,
        operatorName: operators.name, createdAt: cashMovements.createdAt,
      })
      .from(cashMovements)
      .innerJoin(operators, eq(operators.id, cashMovements.operatorId))
      .where(eq(cashMovements.cashSessionId, session.id))
      .orderBy(cashMovements.createdAt)
      .all();
    const saleRows = q
      .select({ id: sales.id, status: sales.status, totalCents: sales.totalCents, roundingCents: sales.roundingCents })
      .from(sales)
      .where(eq(sales.cashSessionId, session.id))
      .all();
    // El departamento es el ACTUAL del producto; un artículo común no tiene producto y sale sin departamento.
    const lines = q
      .select({
        saleId: saleLines.saleId, departmentId: departments.id, departmentName: departments.name,
        amountCents: saleLines.amountCents, costTotalCents: saleLines.costTotalCents,
      })
      .from(saleLines)
      .innerJoin(sales, eq(sales.id, saleLines.saleId))
      .leftJoin(products, eq(products.id, saleLines.productId))
      .leftJoin(departments, eq(departments.id, products.departmentId))
      .where(eq(sales.cashSessionId, session.id))
      .all();
    // Reembolsos REGISTRADOS en esta caja (D2), sea de la caja que sea la venta. Se restan de lo vendido.
    const refunds = q
      .select({ id: saleRefunds.id, amountCents: saleRefunds.amountCents })
      .from(saleRefunds)
      .where(eq(saleRefunds.cashSessionId, session.id))
      .all();
    const refundLines = q
      .select({
        refundId: saleRefundLines.refundId, departmentId: departments.id, departmentName: departments.name,
        amountCents: saleRefundLines.amountCents, costTotalCents: saleRefundLines.costTotalCents,
      })
      .from(saleRefundLines)
      .innerJoin(saleRefunds, eq(saleRefunds.id, saleRefundLines.refundId))
      .innerJoin(saleLines, eq(saleLines.id, saleRefundLines.saleLineId))
      .leftJoin(products, eq(products.id, saleLines.productId))
      .leftJoin(departments, eq(departments.id, products.departmentId))
      .where(eq(saleRefunds.cashSessionId, session.id))
      .all();
    return buildCashCut({ openingCents: session.openingCents, movements, sales: saleRows, lines, refunds, refundLines });
  }

  /** El efectivo esperado de la caja abierta (nulo si no hay). Dentro de una transacción, la valida con lo que hay ahí. */
  expectedCents(q: Q = this.db): number | null {
    const open = this.#openSession(q);
    return open ? this.#cutFor(q, open).expectedCents : null;
  }

  #closed(sessionId: string): { summary: ClosedCashSummary; snapshot: CashCutSnapshot } {
    const opener = alias(operators, 'opener');
    const closer = alias(operators, 'closer');
    const row = this.db
      .select({
        id: cashSessions.id, businessDate: cashSessions.businessDate, openedAt: cashSessions.openedAt, closedAt: cashSessions.closedAt,
        openedByName: opener.name, closedByName: closer.name, expectedCents: cashSessions.expectedCents, countedCents: cashSessions.countedCents,
        cutSummary: cashSessions.cutSummary,
      })
      .from(cashSessions)
      .innerJoin(opener, eq(opener.id, cashSessions.openedBy))
      .innerJoin(closer, eq(closer.id, cashSessions.closedBy))
      .where(and(eq(cashSessions.id, sessionId), isNotNull(cashSessions.closedAt), isNotNull(cashSessions.cutSummary)))
      .get();
    if (!row?.cutSummary) throw new PosError('NO_ENCONTRADO', 'Ese corte no existe o la caja sigue abierta.');
    const expectedCents = row.expectedCents ?? 0;
    const countedCents = row.countedCents ?? 0;
    return {
      summary: {
        id: row.id, businessDate: row.businessDate, openedAt: row.openedAt, closedAt: row.closedAt ?? '',
        openedByName: row.openedByName, closedByName: row.closedByName,
        expectedCents, countedCents, differenceCents: countedCents - expectedCents,
      },
      // Una foto de antes de la D2 no trae reembolsos: se lee como cero.
      snapshot: { ...row.cutSummary, cut: normalizeCashCut(row.cutSummary.cut) },
    };
  }

  /** Imprimir nunca deshace el cierre: un fallo vuelve como aviso. */
  async #print(actor: CurrentOperator, receipt: Omit<CashCutReceipt, 'printedAt'>, sessionId: string): Promise<string | null> {
    if (!this.printer.configured) return PRINTER_NOT_CONFIGURED;
    try {
      await this.printer.printCashCut({ ...receipt, printedAt: new Date(this.now()).toISOString() });
      return null;
    } catch (err) {
      this.audit({ action: 'caja.impresion_fallida', operatorId: actor.id, entity: 'cash_sessions', entityId: sessionId, data: { error: String(err) } });
      return printFailureText('No se pudo imprimir el corte.', err);
    }
  }
}
