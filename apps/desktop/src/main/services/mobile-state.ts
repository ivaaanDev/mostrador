// Estado local del usuario espejo del celular (tabla `mobile_user_sync`). Solo lee y escribe SQLite: sin red.
// Lo usan UsersService (marca pendientes dentro de su transacción) y MobileUsersService (concilia con la nube).

import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { mobileUserSync } from '../db/schema';
import type { Tx } from './stock';

type Reader = Pick<Db, 'select'> | Tx;
type Writer = Pick<Db, 'insert'> | Tx;

export const getMobileState = (db: Reader, operatorId: string) =>
  db.select().from(mobileUserSync).where(eq(mobileUserSync.operatorId, operatorId)).get();

/** ¿Ya existe su usuario espejo en la nube? */
export const isMobileLinked = (db: Reader, operatorId: string): boolean => getMobileState(db, operatorId)?.linkedAt != null;

/** Quedó ligado: la nube creó o actualizó el espejo. No toca `pending`. */
export function markMobileLinked(db: Writer, operatorId: string, at: string): void {
  db.insert(mobileUserSync).values({ operatorId, linkedAt: at, pending: false, attempts: 0, lastError: null, updatedAt: at })
    .onConflictDoUpdate({ target: mobileUserSync.operatorId, set: { linkedAt: at, updatedAt: at } }).run();
}

/**
 * Hay un cambio (desactivar, activar, quitar el acceso, renombrar) que el espejo todavía no tiene.
 * Solo si el espejo ya existe: sin espejo no hay nada que conciliar (dar acceso exige contraseña y pasa por `activate`).
 */
export function markMobilePending(db: Reader & Writer, operatorId: string, at: string): void {
  const state = getMobileState(db, operatorId);
  if (state?.linkedAt == null) return;
  db.insert(mobileUserSync).values({ operatorId, linkedAt: state.linkedAt, pending: true, attempts: 0, lastError: null, updatedAt: at })
    .onConflictDoUpdate({ target: mobileUserSync.operatorId, set: { pending: true, attempts: 0, lastError: null, updatedAt: at } }).run();
}
