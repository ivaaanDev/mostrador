// Sesión de la caja. Vive en main, no en la ventana: si la ventana se recarga o se cae,
// el cajero sigue con su sesión y su venta en curso.
//
// La sesión guarda solo el id del usuario. Rol, permisos, si está activo y si debe cambiar su contraseña
// se leen de la base en cada `current()`: si el admin le quita un permiso o lo desactiva, la siguiente
// llamada ya lo refleja (y si lo desactivó, la sesión se cierra).
//
// Bloqueo por intentos: 5 contraseñas incorrectas seguidas bloquean 5 minutos. Los contadores viven en
// SQLite (reiniciar la app no los borra). El intento se cuenta ANTES de verificar la contraseña, así
// ninguna ráfaga de intentos en paralelo logra más de 5 pruebas por ventana de bloqueo.

import { and, asc, eq } from 'drizzle-orm';
import { sanitizeCashierPermissions } from '@pos/core';
import type { CurrentOperator, OperatorSummary } from '@pos/contracts';
import type { Db } from '../db';
import { operators } from '../db/schema';
import { PosError } from '../errors';
import type { Audit } from './audit';
import { decoyHash, hashPassword, verifyPassword } from './password';

export const MAX_FAILS = 5;
export const LOCK_MS = 5 * 60_000;

export type Clock = () => number;
export type OperatorRow = typeof operators.$inferSelect;

export const toCurrentOperator = (row: OperatorRow): CurrentOperator => ({
  id: row.id,
  name: row.name,
  role: row.role,
  permissions: row.role === 'admin' ? [] : sanitizeCashierPermissions(row.permissions),
  mustChangePassword: row.mustChangePassword,
});

const lockedError = (msLeft: number): PosError => {
  const minutes = Math.max(1, Math.ceil(msLeft / 60_000));
  return new PosError(
    'BLOQUEADO',
    `Usuario bloqueado. Intenta en ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'} o pide al administrador que lo desbloquee.`,
  );
};

export class AuthService {
  #id: string | null = null;

  /**
   * E3: se llama antes de guardar la contraseña nueva. Un usuario con acceso desde el celular cambia primero su espejo
   * (pide internet); si lanza, la contraseña de la caja no cambia. Lo conecta `createServices`.
   */
  beforePasswordChange: ((id: string, next: string) => Promise<void>) | null = null;

  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly onChange: (operator: CurrentOperator | null) => void,
    private readonly now: Clock = Date.now,
  ) {}

  /** El usuario con sesión, leído de la base ahora mismo. Si ya no existe o está desactivado, cierra la sesión. */
  current(): CurrentOperator | null {
    const id = this.#id;
    if (!id) return null;
    const row = this.db.select().from(operators).where(eq(operators.id, id)).get();
    if (!row?.active) {
      this.#id = null;
      this.audit({ action: 'sesion.cerrada_por_sistema', operatorId: id, data: { motivo: 'usuario desactivado' } });
      this.onChange(null);
      return null;
    }
    return toCurrentOperator(row);
  }

  /** Avisa a la ventana si cambió el usuario con sesión (permisos, rol, contraseña pendiente o baja). */
  refresh(): void {
    if (!this.#id) return;
    const operator = this.current(); // si lo dieron de baja, current() ya avisó con null
    if (operator) this.onChange(operator);
  }

  listOperators(): OperatorSummary[] {
    return this.db
      .select({ id: operators.id, name: operators.name, role: operators.role })
      .from(operators)
      .where(eq(operators.active, true))
      .orderBy(asc(operators.role), asc(operators.name)) // 'admin' < 'cajero'
      .all();
  }

  async login(operatorId: string, password: string): Promise<CurrentOperator> {
    const row = await this.#checkPassword(operatorId, password);
    this.#id = row.id;
    const operator = toCurrentOperator(row);
    this.audit({ action: 'sesion.inicio', operatorId: row.id });
    this.onChange(operator);
    return operator;
  }

  async changePassword(current: string, next: string): Promise<CurrentOperator> {
    const id = this.#id;
    if (!id) throw new PosError('SIN_SESION', 'Inicia sesión para continuar.');
    await this.#checkPassword(id, current);
    if (current === next) throw new PosError('VALIDACION', 'La contraseña nueva debe ser distinta de la actual.');
    await this.beforePasswordChange?.(id, next);
    const passwordHash = await hashPassword(next);
    if (this.#id !== id) throw new PosError('SIN_SESION', 'Inicia sesión para continuar.');
    this.db.update(operators)
      .set({ passwordHash, mustChangePassword: false, updatedAt: new Date(this.now()).toISOString() })
      .where(eq(operators.id, id))
      .run();
    this.audit({ action: 'usuario.contrasena_cambiada', operatorId: id, entity: 'operators', entityId: id });
    const operator = this.current();
    if (!operator) throw new PosError('SIN_SESION', 'Inicia sesión para continuar.');
    this.onChange(operator);
    return operator;
  }

  logout(): void {
    const id = this.#id;
    if (!id) return;
    this.audit({ action: 'sesion.cierre', operatorId: id });
    this.#id = null;
    this.onChange(null);
  }

  /** Cuenta el intento, verifica y, si acierta, deja los contadores en cero. */
  async #checkPassword(operatorId: string, password: string): Promise<OperatorRow> {
    const reserved = this.#reserveAttempt(operatorId);
    if (!reserved) {
      await verifyPassword(password, await decoyHash()); // tarda lo mismo que un usuario real
      throw new PosError('NO_ENCONTRADO', 'Ese usuario no existe o está desactivado.');
    }

    if (!(await verifyPassword(password, reserved.row.passwordHash))) {
      if (reserved.count >= MAX_FAILS) {
        this.audit({ action: 'sesion.bloqueada', operatorId, data: { intentos: reserved.count } });
        throw new PosError('BLOQUEADO', 'Usuario bloqueado por 5 minutos. Pide al administrador que lo desbloquee.');
      }
      this.audit({ action: 'sesion.contrasena_incorrecta', operatorId, data: { intentos: reserved.count } });
      const left = MAX_FAILS - reserved.count;
      throw new PosError('CREDENCIALES', `Contraseña incorrecta. Te quedan ${left} ${left === 1 ? 'intento' : 'intentos'}.`);
    }

    const fresh = this.db.update(operators)
      .set({ failedAttempts: 0, lockedUntil: null })
      .where(eq(operators.id, operatorId))
      .returning()
      .get();
    if (!fresh?.active) throw new PosError('NO_ENCONTRADO', 'Ese usuario no existe o está desactivado.');
    return fresh;
  }

  /**
   * Revisa el bloqueo y suma el intento, todo de una vez (sin esperas entre leer y escribir).
   * Al llegar al quinto, deja puesto el bloqueo: si ese intento acierta, se quita; si falla, ya está bloqueado.
   * Devuelve null si el usuario no existe o está desactivado.
   */
  #reserveAttempt(operatorId: string): { row: OperatorRow; count: number } | null {
    return this.db.transaction((tx) => {
      const row = tx.select().from(operators)
        .where(and(eq(operators.id, operatorId), eq(operators.active, true)))
        .get();
      if (!row) return null;

      const now = this.now();
      let failed = row.failedAttempts;
      if (row.lockedUntil) {
        const until = Date.parse(row.lockedUntil);
        if (until > now) throw lockedError(until - now);
        failed = 0; // el bloqueo ya venció: se empieza de cero
      }

      const count = failed + 1;
      const lockedUntil = count >= MAX_FAILS ? new Date(now + LOCK_MS).toISOString() : null;
      tx.update(operators).set({ failedAttempts: count, lockedUntil }).where(eq(operators.id, operatorId)).run();
      return { row, count };
    });
  }
}
