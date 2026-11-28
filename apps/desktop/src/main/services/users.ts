// Administración de usuarios (solo admin; el permiso lo exige el canal IPC y main lo valida otra vez al leer la sesión).
// Reglas:
//   - Nunca se borra un usuario: se desactiva.
//   - La tienda nunca se queda sin un admin activo (se revisa dentro de la misma transacción que el cambio).
//   - Nadie se desactiva ni se cambia el rol a sí mismo.
//   - Un cajero nunca recibe permisos que el catálogo marca como «nunca» (sanitizeCashierPermissions).
//   - Cada cambio queda en `outbox` (sin hash ni contadores) y en la bitácora (sin contraseñas).

import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { defaultCashierPermissions, findMobileUsernameClash, sanitizeCashierPermissions } from '@pos/core';
import type { CurrentOperator, UserSummary } from '@pos/contracts';
import type { Db } from '../db';
import { operators, outbox } from '../db/schema';
import { PosError } from '../errors';
import type { Audit } from './audit';
import { toCurrentOperator, type Clock, type OperatorRow } from './auth';
import { getMobileState, isMobileLinked, markMobilePending } from './mobile-state';
import { hashPassword } from './password';

/** Lo que `UsersService` necesita de la sesión. Es `AuthService`, pero así las pruebas pueden suplantarlo. */
export interface SessionView {
  current(): CurrentOperator | null;
  refresh(): void;
}

/** Lo que `UsersService` necesita de los usuarios del celular (E3). Lo implementa `MobileUsersService`. */
export interface MobileBridge {
  activate(actorId: string, id: string, password: string): Promise<OperatorRow>;
  revoke(actorId: string, id: string): OperatorRow;
  /** Antes de guardar una contraseña nueva. No hace nada si el usuario no tiene acceso desde el celular. */
  beforePasswordChange(id: string, password: string): Promise<void>;
  /** Intenta conciliar lo pendiente ya. Nunca lanza. */
  kick(): void;
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Lo que viaja a la nube de un usuario: nunca el hash, la contraseña ni los contadores de bloqueo. */
export const operatorOutboxPayload = (row: OperatorRow) => ({
  id: row.id,
  name: row.name,
  role: row.role,
  permissions: row.role === 'admin' ? [] : sanitizeCashierPermissions(row.permissions),
  active: row.active,
  mobileAccess: row.mobileAccess,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export function queueOperator(db: Pick<Db, 'insert'> | Tx, row: OperatorRow): void {
  db.insert(outbox).values({
    entity: 'operators',
    entityId: row.id,
    op: 'upsert',
    payload: operatorOutboxPayload(row),
    createdAt: row.updatedAt,
  }).run();
}

const sameName = (a: string, b: string): boolean => a.trim().toLocaleLowerCase('es-MX') === b.trim().toLocaleLowerCase('es-MX');

export class UsersService {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly session: SessionView,
    private readonly now: Clock = Date.now,
    private readonly mobile?: MobileBridge,
  ) {}

  list(): UserSummary[] {
    return this.db.select().from(operators).orderBy(asc(operators.role), asc(operators.name)).all().map((row) => this.#summary(row));
  }

  async create(input: {
    name: string;
    role: 'admin' | 'cajero';
    password: string;
    permissions?: readonly string[] | undefined;
  }): Promise<UserSummary> {
    const actor = this.#actor();
    const passwordHash = await hashPassword(input.password); // asíncrono: fuera de la transacción
    const at = new Date(this.now()).toISOString();
    const name = input.name.trim();

    const row = this.db.transaction((tx) => {
      this.#assertNameFree(tx, name);
      const created = tx.insert(operators).values({
        id: randomUUID(),
        name,
        role: input.role,
        passwordHash,
        permissions: input.role === 'admin' ? [] : sanitizeCashierPermissions(input.permissions ?? defaultCashierPermissions()),
        // La contraseña la puso el admin: quien entra elige la suya.
        mustChangePassword: true,
        // El acceso desde el celular se da después, con `setMobileAccess` (pide contraseña y nube).
        mobileAccess: false,
        createdAt: at,
        updatedAt: at,
      }).returning().get();
      queueOperator(tx, created);
      return created;
    });

    this.audit({
      action: 'usuario.creado', operatorId: actor.id, entity: 'operators', entityId: row.id,
      data: { nombre: row.name, rol: row.role, permisos: row.permissions, celular: row.mobileAccess },
    });
    return this.#summary(row);
  }

  update(input: {
    id: string;
    name?: string | undefined;
    role?: 'admin' | 'cajero' | undefined;
    permissions?: readonly string[] | undefined;
  }): UserSummary {
    const actor = this.#actor();

    const { before, after } = this.db.transaction((tx) => {
      const current = this.#find(tx, input.id);
      const role = input.role ?? current.role;
      if (role !== current.role) {
        if (current.id === actor.id) throw new PosError('CONFLICTO', 'No puedes cambiar tu propio rol.');
        if (current.role === 'admin' && current.active) this.#assertOtherAdmin(tx, current.id);
      }
      const name = input.name?.trim() ?? current.name;
      const renamed = name !== current.name;
      if (!sameName(name, current.name)) this.#assertNameFree(tx, name, current.id);
      const hasMirror = current.mobileAccess || isMobileLinked(tx, current.id);
      // El correo del celular sale del nombre: dos nombres no pueden dar el mismo usuario de entrada.
      if (renamed && hasMirror && findMobileUsernameClash(
        tx.select({ id: operators.id, name: operators.name, mobileAccess: operators.mobileAccess }).from(operators).all().filter((o) => o.mobileAccess),
        name, current.id,
      )) {
        throw new PosError('CONFLICTO', 'Otro usuario con acceso desde el celular da el mismo nombre de entrada. Cambia el nombre.');
      }

      const permissions = role === 'admin'
        ? []
        : sanitizeCashierPermissions(input.permissions ?? (current.role === 'admin' ? defaultCashierPermissions() : current.permissions));
      const updated = tx.update(operators)
        .set({ name, role, permissions, updatedAt: new Date(this.now()).toISOString() })
        .where(eq(operators.id, current.id))
        .returning()
        .get();
      queueOperator(tx, updated);
      // Cambió el nombre: el correo del espejo cambia en cuanto haya internet.
      if (renamed) markMobilePending(tx, current.id, updated.updatedAt);
      return { before: current, after: updated };
    });
    if (after.name !== before.name) this.mobile?.kick();

    this.audit({
      action: 'usuario.editado', operatorId: actor.id, entity: 'operators', entityId: after.id,
      data: {
        nombre: after.name, rol: after.role, permisos: after.permissions, celular: after.mobileAccess,
        antes: { nombre: before.name, rol: before.role, permisos: before.permissions, celular: before.mobileAccess },
      },
    });
    if (after.id === actor.id) this.session.refresh();
    return this.#summary(after);
  }

  async setPassword(id: string, password: string): Promise<UserSummary> {
    const actor = this.#actor();
    const target = this.#find(this.db, id);
    // Con acceso desde el celular: 8 caracteres y primero el espejo (pide internet). Si falla, la caja no cambia.
    if (target.mobileAccess) await this.mobile?.beforePasswordChange(id, password);
    const passwordHash = await hashPassword(password);
    const row = this.db.transaction((tx) => {
      this.#find(tx, id);
      return tx.update(operators)
        // A otro usuario se le pone una contraseña temporal: la cambia al entrar. A uno mismo, no.
        // Un usuario del celular no se obliga a cambiarla: cambiarla pide internet y no debe quedarse sin vender.
        .set({ passwordHash, mustChangePassword: id !== actor.id && !target.mobileAccess, updatedAt: new Date(this.now()).toISOString() })
        .where(eq(operators.id, id))
        .returning()
        .get();
    });
    this.audit({ action: 'usuario.contrasena_restablecida', operatorId: actor.id, entity: 'operators', entityId: id });
    if (id === actor.id) this.session.refresh();
    return this.#summary(row);
  }

  setActive(id: string, active: boolean): UserSummary {
    const actor = this.#actor();
    const row = this.db.transaction((tx) => {
      const current = this.#find(tx, id);
      if (!active && current.active) {
        if (current.id === actor.id) throw new PosError('CONFLICTO', 'No puedes desactivar tu propio usuario.');
        if (current.role === 'admin') this.#assertOtherAdmin(tx, current.id);
      }
      const updated = tx.update(operators)
        .set({ active, updatedAt: new Date(this.now()).toISOString() })
        .where(eq(operators.id, id))
        .returning()
        .get();
      queueOperator(tx, updated);
      // Desactivar banea su espejo del celular y activar lo desbanea: en cuanto haya internet.
      if (active !== current.active) markMobilePending(tx, id, updated.updatedAt);
      return updated;
    });
    this.mobile?.kick();
    this.audit({
      action: active ? 'usuario.activado' : 'usuario.desactivado', operatorId: actor.id, entity: 'operators', entityId: id,
      data: { nombre: row.name },
    });
    return this.#summary(row);
  }

  /** Con `enabled`, `password` es obligatoria: se pone en la caja y en el celular a la vez (pide internet). */
  async setMobileAccess(id: string, enabled: boolean, password?: string): Promise<UserSummary> {
    const actor = this.#actor();
    if (!this.mobile) throw new PosError('VALIDACION', 'El acceso desde el celular no está disponible en esta versión.');
    if (enabled) {
      if (password === undefined) throw new PosError('VALIDACION', 'Escribe la contraseña que usará en el celular.');
      const row = await this.mobile.activate(actor.id, id, password);
      if (id === actor.id) this.session.refresh();
      return this.#summary(row);
    }
    return this.#summary(this.mobile.revoke(actor.id, id));
  }

  unlock(id: string): UserSummary {
    const actor = this.#actor();
    const row = this.db.transaction((tx) => {
      this.#find(tx, id);
      return tx.update(operators).set({ failedAttempts: 0, lockedUntil: null }).where(eq(operators.id, id)).returning().get();
    });
    this.audit({ action: 'usuario.desbloqueado', operatorId: actor.id, entity: 'operators', entityId: id, data: { nombre: row.name } });
    return this.#summary(row);
  }

  #actor(): CurrentOperator {
    const operator = this.session.current();
    if (!operator) throw new PosError('SIN_SESION', 'Inicia sesión para continuar.');
    return operator;
  }

  #find(tx: Tx | Db, id: string): OperatorRow {
    const row = tx.select().from(operators).where(eq(operators.id, id)).get();
    if (!row) throw new PosError('NO_ENCONTRADO', 'Ese usuario no existe.');
    return row;
  }

  #assertNameFree(tx: Tx, name: string, exceptId?: string): void {
    const taken = tx.select({ id: operators.id, name: operators.name }).from(operators).all()
      .some((o) => o.id !== exceptId && sameName(o.name, name));
    if (taken) throw new PosError('CONFLICTO', 'Ya existe un usuario con ese nombre.');
  }

  /** Debe quedar al menos otro admin activo además de `exceptId`. */
  #assertOtherAdmin(tx: Tx, exceptId: string): void {
    const others = tx.select({ id: operators.id, role: operators.role, active: operators.active }).from(operators).all()
      .filter((o) => o.id !== exceptId && o.role === 'admin' && o.active);
    if (others.length === 0) throw new PosError('CONFLICTO', 'La tienda no puede quedarse sin un administrador activo.');
  }

  #summary(row: OperatorRow): UserSummary {
    const operator = toCurrentOperator(row);
    const locked = row.lockedUntil !== null && Date.parse(row.lockedUntil) > this.now();
    const mobile = getMobileState(this.db, row.id);
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      permissions: operator.permissions,
      active: row.active,
      mobileAccess: row.mobileAccess,
      mobileLinked: mobile?.linkedAt != null,
      mobilePending: mobile?.pending ?? false,
      mustChangePassword: row.mustChangePassword,
      lockedUntil: locked ? row.lockedUntil : null,
    };
  }
}
