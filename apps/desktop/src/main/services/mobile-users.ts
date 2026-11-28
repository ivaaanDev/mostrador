// Usuarios con acceso desde el celular (E3, ADR-015): el espejo de cada uno en Supabase Auth.
//
// La caja es la fuente de verdad (usuarios, contraseñas y permisos). El espejo lo mantiene la Edge Function `sync-user`,
// que la caja llama con la sesión de la cuenta de la tienda (nunca con la llave secreta). Dos tipos de operación:
//
//  · CON contraseña (dar acceso, cambiar la contraseña, el cambio voluntario en Login): en línea o no son. Primero
//    `sync-user` y, solo si responde bien, se escribe en SQLite. Sin internet no cambia nada.
//  · SIN contraseña (desactivar, activar, quitar el acceso, renombrar): se aplican en la caja siempre y quedan
//    pendientes en `mobile_user_sync` hasta que `sync-user` responde bien. `sync-user` es una conciliación (deja el
//    espejo como dice la fila de `store_users`), así que reintentarla es seguro.
//
// La contraseña solo viaja a `sync-user`: nunca a `outbox`, logs, `audit_log` ni `settings`. Los mensajes de error que
// llegan de la nube son códigos fijos que aquí se traducen; nunca se muestra ni se guarda el texto que traiga la red.

import { eq } from 'drizzle-orm';
import { findMobileUsernameClash, mobilePasswordCheck, mobileUsername, toMirrorRow } from '@pos/core';
import type { MobilePendingUser } from '@pos/contracts';
import type { Db } from '../db';
import { mobileUserSync, operators } from '../db/schema';
import { PosError } from '../errors';
import type { Logger } from '../log';
import type { Audit } from './audit';
import type { OperatorRow, Clock } from './auth';
import type { CloudService } from './cloud';
import { getMobileState, isMobileLinked, markMobileLinked, markMobilePending } from './mobile-state';
import { TransportError } from './sync';
import { hashPassword } from './password';
import { operatorOutboxPayload, queueOperator } from './users';

/** Lo que MobileUsersService necesita de la red. Lanza `TransportError`. Los errores de sync-user llevan su código fijo. */
export interface MobileUsersTransport {
  /** Sube la fila del usuario (upsert por tienda e id) con la cuenta de la tienda. */
  upsertStoreUser(accessToken: string, row: Record<string, unknown>): Promise<void>;
  /** Llama a `sync-user`. Sin `password` solo concilia. */
  syncUser(accessToken: string, input: { storeId: string; userId: string; password?: string }): Promise<void>;
  /** Código corto de la tienda, o null si la nube no lo dio. */
  storeCode(accessToken: string, storeId: string): Promise<string | null>;
}

export interface MobileUsersDeps {
  readonly db: Db;
  readonly audit: Audit;
  readonly cloud: Pick<CloudService, 'session' | 'saveStoreCode'>;
  /** `SyncService.withAccessToken`: el único dueño del refresh token. */
  readonly withToken: <T>(fn: (accessToken: string) => Promise<T>) => Promise<T>;
  readonly transport: MobileUsersTransport | null;
  readonly log: Logger;
  readonly now?: Clock;
}

export const OFFLINE_PASSWORD = 'Se necesita internet para cambiar la contraseña de un usuario con acceso desde el celular';
const OFFLINE_ACCESS = 'Se necesita internet para dar acceso desde el celular. Revisa la conexión e inténtalo otra vez';
const NO_CLOUD_PASSWORD = 'Conecta la caja a la nube (pestaña Nube) para cambiar la contraseña de un usuario con acceso desde el celular';
const NO_CLOUD_ACCESS = 'Conecta la caja a la nube (pestaña Nube) para dar acceso desde el celular';
export const WEAK_PASSWORD = 'Esa contraseña es muy fácil de adivinar; usa otra';

/** Texto en español de cada código de `sync-user`. Cualquier otro se muestra como genérico. */
const CODE_TEXT: Record<string, { code: 'VALIDACION' | 'CONFLICTO' | 'INTERNO'; text: string }> = {
  CONTRASENA_DEBIL: { code: 'VALIDACION', text: WEAK_PASSWORD },
  CONTRASENA_CORTA: { code: 'VALIDACION', text: 'La contraseña del celular debe tener al menos 8 caracteres' },
  FALTA_CONTRASENA: { code: 'VALIDACION', text: 'Falta la contraseña del celular de este usuario. Ponla con «Contraseña»' },
  NOMBRE_INVALIDO: { code: 'VALIDACION', text: 'El nombre de este usuario no sirve para entrar desde el celular. Usa letras o números' },
  NOMBRE_REPETIDO: { code: 'CONFLICTO', text: 'Otro usuario de la tienda da el mismo nombre de entrada en el celular' },
  CUENTA_DE_TIENDA: { code: 'CONFLICTO', text: 'La cuenta de la tienda no puede ser un usuario del celular' },
  CORREO_OCUPADO: { code: 'CONFLICTO', text: 'Ese nombre de entrada ya lo usa otra cuenta' },
  SIN_PERMISO: { code: 'CONFLICTO', text: 'La cuenta de la nube no es la dueña de esta tienda. Reconecta con la cuenta de la tienda' },
  NO_ENCONTRADO: { code: 'INTERNO', text: 'La nube todavía no tiene a este usuario. Inténtalo en un momento' },
};
const GENERIC = 'La nube no pudo completar el cambio. Inténtalo otra vez';

const toTransportError = (e: unknown): TransportError =>
  e instanceof TransportError ? e : new TransportError('red', null, e instanceof Error ? e.name : 'error');

/** Texto fijo del rechazo permanente (sin datos), para la lista de pendientes. */
const permanentText = (err: TransportError): string => (err.code ? CODE_TEXT[err.code]?.text : undefined) ?? GENERIC;

export class MobileUsersService {
  #retrying = false;

  constructor(private readonly deps: MobileUsersDeps) {}

  #now(): string {
    return new Date((this.deps.now ?? Date.now)()).toISOString();
  }

  #row(id: string): OperatorRow {
    const row = this.deps.db.select().from(operators).where(eq(operators.id, id)).get();
    if (!row) throw new PosError('NO_ENCONTRADO', 'Ese usuario no existe.');
    return row;
  }

  /** Sesión de la nube y transporte, o el aviso de que hay que conectar la nube. */
  #cloud(noCloud: string) {
    const session = this.deps.cloud.session();
    const { transport } = this.deps;
    if (!session || !transport) throw new PosError('VALIDACION', `${noCloud}.`);
    return { session, transport };
  }

  /** Traduce un fallo de red o de sync-user a lo que ve el administrador. */
  #fail(e: unknown, offline: string): PosError {
    const err = toTransportError(e);
    if (err.kind === 'red') return new PosError('INTERNO', `${offline}.`);
    if (err.kind === 'sesion' || err.kind === 'auth') return new PosError('INTERNO', 'Reconecta la nube (pestaña Nube) e inténtalo otra vez.');
    const known = err.code ? CODE_TEXT[err.code] : undefined;
    if (known) return new PosError(known.code, `${known.text}.`);
    this.deps.log.warn(`[celular] sync-user rechazó el cambio${err.code ? ` (${err.code})` : ''}`);
    return new PosError('INTERNO', `${GENERIC}.`);
  }

  // ------------------------------------------------------------------ dar o quitar el acceso

  /**
   * Da acceso desde el celular: pone `password` en la caja y en el espejo a la vez. En línea o no es.
   * `actorId` es quien lo hace (para la bitácora). Devuelve la fila ya guardada.
   */
  async activate(actorId: string, id: string, password: string): Promise<OperatorRow> {
    const before = this.#row(id);
    if (!before.active) throw new PosError('VALIDACION', 'Activa al usuario antes de darle acceso desde el celular.');
    const weak = mobilePasswordCheck(password);
    if (weak) throw new PosError('VALIDACION', weak);
    if (mobileUsername(before.name) === null) {
      throw new PosError('VALIDACION', `${CODE_TEXT['NOMBRE_INVALIDO']!.text}.`);
    }
    const others = this.deps.db.select({ id: operators.id, name: operators.name, mobileAccess: operators.mobileAccess }).from(operators).all()
      .filter((o) => o.mobileAccess);
    if (findMobileUsernameClash(others, before.name, id)) throw new PosError('CONFLICTO', `${CODE_TEXT['NOMBRE_REPETIDO']!.text}.`);
    const { session, transport } = this.#cloud(NO_CLOUD_ACCESS);

    const passwordHash = await hashPassword(password); // asíncrono: fuera de la transacción
    const flipped = !before.mobileAccess;
    let mustRevertLocally = false;
    try {
      await this.deps.withToken(async (token) => {
        // La función lee `store_users`: la fila debe estar ya con el acceso, aunque `outbox` no haya llegado.
        // Lleva el MISMO `updated_at` de la caja: no pisa nada más nuevo y se puede deshacer con el mismo sello.
        await transport.upsertStoreUser(token, this.#cloudRow(before, session.storeId, true));
        try {
          await transport.syncUser(token, { storeId: session.storeId, userId: id, password });
        } catch (e) {
          if (flipped) {
            try { await transport.upsertStoreUser(token, this.#cloudRow(before, session.storeId, before.mobileAccess)); } catch { mustRevertLocally = true; }
          }
          throw e;
        }
      });
    } catch (e) {
      // Si no se pudo deshacer el acceso en la nube, la caja manda su verdad con un sello más nuevo (por `outbox`).
      if (mustRevertLocally) this.#touch(id);
      throw this.#fail(e, OFFLINE_ACCESS);
    }

    const at = this.#now();
    const after = this.deps.db.transaction((tx) => {
      const updated = tx.update(operators)
        // La contraseña la puso el administrador, pero un usuario del celular no se obliga a cambiarla: cambiarla pide internet.
        .set({ mobileAccess: true, passwordHash, mustChangePassword: false, failedAttempts: 0, lockedUntil: null, updatedAt: at })
        .where(eq(operators.id, id)).returning().get();
      markMobileLinked(tx, id, at);
      queueOperator(tx, updated);
      return updated;
    });
    this.deps.audit({
      action: 'usuario.acceso_celular_activado', operatorId: actorId, entity: 'operators', entityId: id, data: { nombre: after.name },
    });
    return after;
  }

  /**
   * Quita el acceso desde el celular. Se aplica en la caja siempre; el espejo se banea en cuanto haya internet
   * (queda pendiente y se reintenta). No pide contraseña.
   */
  revoke(actorId: string, id: string): OperatorRow {
    const at = this.#now();
    const after = this.deps.db.transaction((tx) => {
      const current = tx.select().from(operators).where(eq(operators.id, id)).get();
      if (!current) throw new PosError('NO_ENCONTRADO', 'Ese usuario no existe.');
      const updated = tx.update(operators).set({ mobileAccess: false, updatedAt: at }).where(eq(operators.id, id)).returning().get();
      markMobilePending(tx, id, at);
      queueOperator(tx, updated);
      return updated;
    });
    this.deps.audit({
      action: 'usuario.acceso_celular_quitado', operatorId: actorId, entity: 'operators', entityId: id, data: { nombre: after.name },
    });
    this.kick();
    return after;
  }

  // ------------------------------------------------------------------ cambiar la contraseña

  /**
   * Antes de guardar la contraseña nueva de `id` en la caja. Si no tiene acceso desde el celular, no hace nada.
   * Si lo tiene: pide 8 caracteres, exige internet y cambia primero el espejo. Si algo falla, lanza y la caja no cambia.
   */
  async beforePasswordChange(id: string, password: string): Promise<void> {
    const row = this.deps.db.select().from(operators).where(eq(operators.id, id)).get();
    if (!row?.mobileAccess) return;
    const weak = mobilePasswordCheck(password);
    if (weak) throw new PosError('VALIDACION', weak);
    const { session, transport } = this.#cloud(NO_CLOUD_PASSWORD);
    // Un usuario con acceso de antes de la E3 (solo guardado) todavía no tiene espejo: este cambio lo crea.
    const needsRow = !isMobileLinked(this.deps.db, id);
    try {
      await this.deps.withToken(async (token) => {
        if (needsRow) await transport.upsertStoreUser(token, this.#cloudRow(row, session.storeId, true));
        await transport.syncUser(token, { storeId: session.storeId, userId: id, password });
      });
    } catch (e) {
      throw this.#fail(e, OFFLINE_PASSWORD);
    }
    markMobileLinked(this.deps.db, id, this.#now());
  }

  // ------------------------------------------------------------------ pendientes

  /** Intenta ya, sin esperar a la siguiente pasada. Nunca lanza. */
  kick(): void {
    void this.retryPending().catch(() => undefined);
  }

  /** Concilia con la nube los cambios pendientes. Se detiene al primer fallo de red. Nunca lanza. */
  async retryPending(): Promise<void> {
    if (this.#retrying) return;
    const { db, transport } = this.deps;
    const pending = db.select().from(mobileUserSync).where(eq(mobileUserSync.pending, true)).all().filter((r) => r.lastError === null);
    if (pending.length === 0) return;
    this.#retrying = true;
    try {
      for (const state of pending) {
        const session = this.deps.cloud.session();
        if (!session || !transport) return;
        const row = db.select().from(operators).where(eq(operators.id, state.operatorId)).get();
        if (!row) {
          db.update(mobileUserSync).set({ pending: false }).where(eq(mobileUserSync.operatorId, state.operatorId)).run();
          continue;
        }
        try {
          await this.deps.withToken(async (token) => {
            await transport.upsertStoreUser(token, this.#cloudRow(row, session.storeId, row.mobileAccess));
            await transport.syncUser(token, { storeId: session.storeId, userId: row.id });
          });
          db.update(mobileUserSync).set({ pending: false, attempts: 0, lastError: null, updatedAt: this.#now() })
            .where(eq(mobileUserSync.operatorId, row.id)).run();
        } catch (e) {
          const err = toTransportError(e);
          const attempts = state.attempts + 1;
          if (err.kind === 'permanente') {
            // Reintentar igual no sirve: queda con su texto fijo hasta que el administrador cambie algo.
            db.update(mobileUserSync).set({ attempts, lastError: permanentText(err), updatedAt: this.#now() })
              .where(eq(mobileUserSync.operatorId, row.id)).run();
            this.deps.log.warn(`[celular] cambio pendiente rechazado${err.code ? ` (${err.code})` : ''}`);
            continue;
          }
          // Sin internet o sesión caída: se cuenta el intento y se espera a la siguiente pasada.
          db.update(mobileUserSync).set({ attempts }).where(eq(mobileUserSync.operatorId, row.id)).run();
          return;
        }
      }
    } catch (err) {
      this.deps.log.error('[celular] error inesperado al conciliar usuarios', err instanceof Error ? err.name : 'error');
    } finally {
      this.#retrying = false;
    }
  }

  /** Para la pestaña Nube. Sin datos sensibles. */
  pendingList(): MobilePendingUser[] {
    const { db } = this.deps;
    return db.select().from(mobileUserSync).where(eq(mobileUserSync.pending, true)).all().flatMap((s) => {
      const row = db.select({ name: operators.name }).from(operators).where(eq(operators.id, s.operatorId)).get();
      return row ? [{ name: row.name, error: s.lastError, attempts: s.attempts }] : [];
    });
  }

  /** Las sesiones de la E2 no traen el código de tienda: se pide una vez y se guarda. Nunca lanza. */
  async ensureStoreCode(): Promise<void> {
    const session = this.deps.cloud.session();
    const { transport } = this.deps;
    if (!session || session.storeCode || !transport) return;
    try {
      const code = await this.deps.withToken((token) => transport.storeCode(token, session.storeId));
      if (code) this.deps.cloud.saveStoreCode(code);
    } catch {
      // Sin internet: se vuelve a pedir la próxima vez que se abra la pestaña.
    }
  }

  // ------------------------------------------------------------------ utilidades

  /** La fila del usuario como la acepta `store_users`. Nunca lleva hash ni contadores. */
  #cloudRow(row: OperatorRow, storeId: string, mobileAccess: boolean): Record<string, unknown> {
    return toMirrorRow('operators', { ...operatorOutboxPayload(row), mobileAccess }, storeId).row;
  }

  /** Sella la fila con la hora de ahora y la manda por `outbox`: así la verdad de la caja gana en la nube. */
  #touch(id: string): void {
    const at = this.#now();
    this.deps.db.transaction((tx) => {
      const updated = tx.update(operators).set({ updatedAt: at }).where(eq(operators.id, id)).returning().get();
      if (updated) queueOperator(tx, updated);
    });
  }

  /** Para pruebas y la pantalla: ¿está ligado? */
  isLinked(id: string): boolean {
    return isMobileLinked(this.deps.db, id);
  }

  state(id: string) {
    return getMobileState(this.deps.db, id);
  }
}
