// «Escaneado y no cobrado»: solo lectura sobre `ticket_events`. Aquí no se escribe nada;
// la suma y el agrupado viven en `@pos/core` (`buildBitacoraReport`).

import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { buildBitacoraReport, businessDate, can, type BitacoraEvent, type BitacoraReport } from '@pos/core';
import type { CurrentOperator } from '@pos/contracts';
import type { Db } from '../db';
import { operators, products, ticketEvents } from '../db/schema';
import { PosError } from '../errors';
import type { Clock } from './auth';

export class BitacoraService {
  constructor(
    private readonly db: Db,
    private readonly session: { current(): CurrentOperator | null },
    private readonly now: Clock = Date.now,
  ) {}

  report(date: string, operatorId: string | null): BitacoraReport {
    const actor = this.session.current();
    if (!actor) throw new PosError('SIN_SESION', 'Inicia sesión para continuar.');
    if (!can(actor, 'reportes.bitacora')) throw new PosError('SIN_PERMISO', 'Tu usuario no tiene permiso para hacer esto.');

    const today = businessDate(new Date(this.now()));
    const select = () =>
      this.db
        .select({
          id: ticketEvents.id,
          ticketId: ticketEvents.ticketId,
          lineId: ticketEvents.lineId,
          businessDate: ticketEvents.businessDate,
          type: ticketEvents.type,
          description: ticketEvents.description,
          code: ticketEvents.code,
          qty: ticketEvents.qty,
          unitPriceCents: ticketEvents.unitPriceCents,
          previousUnitPriceCents: ticketEvents.previousUnitPriceCents,
          amountCents: ticketEvents.amountCents,
          operatorId: ticketEvents.operatorId,
          operatorName: operators.name,
          createdAt: ticketEvents.createdAt,
          unit: products.unit,
        })
        .from(ticketEvents)
        .innerJoin(operators, eq(operators.id, ticketEvents.operatorId))
        .leftJoin(products, eq(products.id, ticketEvents.productId));
    const toEvent = (r: ReturnType<ReturnType<typeof select>['all']>[number]): BitacoraEvent => ({
      ...r,
      unit: r.unit === 'granel' ? 'granel' : 'pieza',
    });

    const dayEvents = select().where(eq(ticketEvents.businessDate, date)).all().map(toEvent);

    // Tickets abiertos: ninguno de sus eventos es 'cobrado' ni 'ticket_eliminado'. Solo se piden al consultar hoy.
    let openEvents: BitacoraEvent[] = [];
    if (date === today) {
      const closed = this.db
        .select({ id: ticketEvents.ticketId })
        .from(ticketEvents)
        .where(inArray(ticketEvents.type, ['cobrado', 'ticket_eliminado']));
      openEvents = select().where(and(notInArray(ticketEvents.ticketId, closed), sql`${ticketEvents.type} <> 'no_encontrado'`)).all().map(toEvent);
    }

    return buildBitacoraReport({ date, today, operatorId, dayEvents, openEvents });
  }
}
