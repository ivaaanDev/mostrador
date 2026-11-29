// Lectura del estado local de los comandos del celular (tabla `applied_commands`). Solo SQLite: sin red.

import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../db';
import { appliedCommands, cashSessions } from '../db/schema';
import type { Tx } from './stock';

type Q = Db | Tx;

export const CASH_CLOSED_FROM_MOBILE = 'La caja se cerró desde el celular. Abre la caja y vuelve a cobrar este ticket.';
export const CASH_CLOSED = 'La caja está cerrada. Abre la caja y vuelve a cobrar este ticket.';

/**
 * ¿La última caja la cerró un comando `caja.cerrar` del celular? El comando y el cierre se escriben en la misma
 * transacción con la misma hora, así que `applied_at` del comando es igual a `closed_at` de la caja.
 */
export function lastCloseWasFromMobile(q: Q): boolean {
  const last = q.select({ closedAt: cashSessions.closedAt }).from(cashSessions).orderBy(desc(cashSessions.openedAt)).limit(1).get();
  if (!last?.closedAt) return false;
  return q.select({ id: appliedCommands.id }).from(appliedCommands)
    .where(and(eq(appliedCommands.kind, 'caja.cerrar'), eq(appliedCommands.status, 'aplicado'), eq(appliedCommands.appliedAt, last.closedAt)))
    .get() !== undefined;
}
