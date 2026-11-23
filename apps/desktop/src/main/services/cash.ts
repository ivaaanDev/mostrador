// Caja abierta del turno. Una sola sin cerrar por PC. El corte que la cierra es de la tarea D1.
// Dinero en centavos, siempre entero. La fecha de negocio es la de America/Mexico_City.

import { randomUUID } from 'node:crypto';
import { desc, eq, isNull } from 'drizzle-orm';
import { businessDate } from '@pos/core';
import type { CashSession, CashStatus } from '@pos/contracts';
import type { Db } from '../db';
import { cashSessions, operators, outbox } from '../db/schema';
import { PosError } from '../errors';
import type { Audit } from './audit';
import type { Clock } from './auth';
import type { Tx } from './stock';

export class CashService {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly onChange: (status: CashStatus) => void,
    private readonly now: Clock = Date.now,
  ) {}

  status(): CashStatus {
    const row = this.db
      .select({
        id: cashSessions.id,
        businessDate: cashSessions.businessDate,
        openedAt: cashSessions.openedAt,
        openedByName: operators.name,
        openingCents: cashSessions.openingCents,
      })
      .from(cashSessions)
      .innerJoin(operators, eq(operators.id, cashSessions.openedBy))
      .where(isNull(cashSessions.closedAt))
      .orderBy(desc(cashSessions.openedAt))
      .limit(1)
      .get();
    const session: CashSession | null = row ?? null;
    return { session };
  }

  /** El id de la caja abierta, o null. Acepta una transacción para leerlo dentro de ella (el cobro lo guarda en la venta). */
  openSessionId(q: Db | Tx = this.db): string | null {
    return q.select({ id: cashSessions.id }).from(cashSessions).where(isNull(cashSessions.closedAt))
      .orderBy(desc(cashSessions.openedAt)).limit(1).get()?.id ?? null;
  }

  /** Avisa a la ventana el estado actual (después de cerrar la caja). */
  notify(): void {
    this.onChange(this.status());
  }

  isOpen(): boolean {
    return this.status().session !== null;
  }

  open(openingCents: number, operatorId: string): CashStatus {
    if (!Number.isSafeInteger(openingCents) || openingCents < 0) {
      throw new PosError('VALIDACION', 'El efectivo inicial debe ser un monto en centavos, entero y sin negativos.');
    }
    const at = new Date(this.now());

    const row = this.db.transaction((tx) => {
      const existing = tx.select({ id: cashSessions.id }).from(cashSessions).where(isNull(cashSessions.closedAt)).get();
      if (existing) throw new PosError('CONFLICTO', 'La caja ya está abierta.');
      const created = tx.insert(cashSessions).values({
        id: randomUUID(),
        businessDate: businessDate(at),
        openedAt: at.toISOString(),
        openedBy: operatorId,
        openingCents,
      }).returning().get();
      tx.insert(outbox).values({ entity: 'cash_sessions', entityId: created.id, op: 'upsert', payload: created, createdAt: created.openedAt }).run();
      return created;
    });

    this.audit({
      action: 'caja.abierta', operatorId, entity: 'cash_sessions', entityId: row.id,
      data: { fondoCentavos: row.openingCents, fechaNegocio: row.businessDate },
    });
    const status = this.status();
    this.onChange(status);
    return status;
  }
}
