// Sesión de la caja. Vive en main, no en la ventana: si la ventana se recarga o se cae,
// el cajero sigue con su sesión y su venta en curso.

import { and, asc, eq } from 'drizzle-orm';
import { sanitizeCashierPermissions } from '@pos/core';
import type { CurrentOperator, OperatorSummary } from '@pos/contracts';
import type { Db } from '../db';
import { operators } from '../db/schema';
import { PosError } from '../errors';
import type { Audit } from './audit';
import { verifyPin } from './pin';

const MAX_FAILS = 5;
const LOCK_MS = 60_000;

export class AuthService {
  #current: CurrentOperator | null = null;
  readonly #fails = new Map<string, { count: number; lockedUntil: number }>();

  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly onChange: (operator: CurrentOperator | null) => void,
  ) {}

  current(): CurrentOperator | null {
    return this.#current;
  }

  listOperators(): OperatorSummary[] {
    return this.db
      .select({ id: operators.id, name: operators.name, role: operators.role })
      .from(operators)
      .where(eq(operators.active, true))
      .orderBy(asc(operators.role), asc(operators.name)) // 'admin' < 'cajero'
      .all();
  }

  async login(operatorId: string, pin: string): Promise<CurrentOperator> {
    const lock = this.#fails.get(operatorId);
    if (lock && lock.lockedUntil > Date.now()) {
      const seconds = Math.ceil((lock.lockedUntil - Date.now()) / 1000);
      throw new PosError('BLOQUEADO', `Demasiados intentos. Espera ${seconds} segundos.`);
    }

    const op = this.db.select().from(operators)
      .where(and(eq(operators.id, operatorId), eq(operators.active, true)))
      .get();
    if (!op) throw new PosError('NO_ENCONTRADO', 'Ese usuario no existe o está desactivado.');

    if (!(await verifyPin(pin, op.pinHash))) {
      const count = (lock?.count ?? 0) + 1;
      if (count >= MAX_FAILS) {
        this.#fails.set(operatorId, { count: 0, lockedUntil: Date.now() + LOCK_MS });
        this.audit({ action: 'sesion.bloqueada', operatorId, data: { intentos: count } });
        throw new PosError('BLOQUEADO', 'Demasiados intentos. Espera 60 segundos.');
      }
      this.#fails.set(operatorId, { count, lockedUntil: 0 });
      this.audit({ action: 'sesion.pin_incorrecto', operatorId });
      throw new PosError('CREDENCIALES', `PIN incorrecto. Te quedan ${MAX_FAILS - count} intentos.`);
    }

    this.#fails.delete(operatorId);
    this.#current = {
      id: op.id,
      name: op.name,
      role: op.role,
      permissions: op.role === 'admin' ? [] : sanitizeCashierPermissions(op.permissions),
    };
    this.audit({ action: 'sesion.inicio', operatorId: op.id });
    this.onChange(this.#current);
    return this.#current;
  }

  logout(): void {
    if (!this.#current) return;
    this.audit({ action: 'sesion.cierre', operatorId: this.#current.id });
    this.#current = null;
    this.onChange(null);
  }
}
