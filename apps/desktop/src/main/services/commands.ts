// Comandos del celular (E4, ADR-016): la caja trae los de `store_commands`, los valida OTRA VEZ y los aplica con los
// mismos servicios que usa la ventana.
//
// Reglas que no se negocian:
//  · La nube ya validó forma y permiso, pero la caja NO se fía: zod otra vez y los permisos del operador LOCAL
//    (el `operators.id` es el `store_users.id` de quien lo mandó). Si la caja le quitó el permiso, se rechaza aunque
//    la nube lo haya aceptado. Tampoco importa quién tenga la sesión abierta en la caja.
//  · El id del comando es la llave de idempotencia (el ticket de una comanda, el movimiento de una entrada). Aplicar y
//    escribir `applied_commands` es UNA transacción. Después se avisa a la nube (con reintento); un reintento nunca
//    vuelve a aplicar.
//  · Realtime solo DESPIERTA: nunca se aplica lo que trae el evento. Siempre se consulta la lista de pendientes en
//    orden de llegada. Además se consulta al arrancar, al (re)conectar y cada 30 s, por si Realtime falla.
//  · El texto que ve el celular (`result.message`) va en español y nunca lleva datos de la venta ni de otros usuarios.
//  · Sin nube conectada, nada de esto corre.

import { and, asc, eq, isNull, lt } from 'drizzle-orm';
import { TicketRuleError, businessDate, can, formatMXN, COMMAND_PERMISSION, type CommandKind } from '@pos/core';
import {
  COMMAND_SCHEMAS, StoreCommandRow, type CommandPayload, type CommandResult, type CurrentOperator, type TicketOrigin, type TicketState,
} from '@pos/contracts';
import type { Db } from '../db';
import { appliedCommands, operators, sales } from '../db/schema';
import { PosError } from '../errors';
import type { Logger } from '../log';
import type { Audit, AuditEntry } from './audit';
import { writeAudit } from './audit';
import { toCurrentOperator } from './auth';
import type { CashService } from './cash';
import type { CloudService } from './cloud';
import { closeAuditEntry, movementAuditEntry, type CorteService } from './corte';
import type { Tx } from './stock';
import { TransportError } from './sync';
import type { TicketCtx, TicketService } from './ticket';

/** Un comando pendiente como lo trae la nube. Sin validar: la caja lo revisa. */
export type RawCommand = Record<string, unknown>;

export interface RealtimeHandle {
  /** El access token se renovó: Realtime debe seguir con el nuevo. */
  setToken(accessToken: string): void;
  close(): void;
}

/** Lo que CommandsService necesita de la red. Lanza `TransportError`. */
export interface CommandsTransport {
  /** Comandos `pendiente` de la tienda, del más viejo al más nuevo, hasta `limit`. */
  fetchPending(accessToken: string, storeId: string, limit: number): Promise<RawCommand[]>;
  /** Marca el comando como `aplicado` o `rechazado`. Si ya estaba resuelto, no hace nada (no es error). */
  report(
    accessToken: string, id: string, status: 'aplicado' | 'rechazado', result: CommandResult, appliedAt: string, deviceId: string,
  ): Promise<void>;
  /** Escucha los INSERT de `store_commands` de la tienda. Solo despierta: no entrega datos. */
  subscribe(input: {
    storeId: string;
    accessToken: string;
    onInsert: () => void;
    onStatus: (status: 'subscribed' | 'closed' | 'error') => void;
  }): RealtimeHandle;
}

export interface CommandsDeps {
  readonly db: Db;
  readonly audit: Audit;
  readonly cloud: Pick<CloudService, 'session'>;
  /** Id de ESTA caja (`settings.device_id`). La nube solo deja marcar comandos al equipo activo de la tienda. */
  readonly deviceId: () => string | null;
  /** Revisa con la nube que esta caja siga siendo la activa (ADR-017). `SyncService.checkDevice`. */
  readonly checkDevice: () => Promise<'activo' | 'revocado' | 'desconocido'>;
  /** Esta caja fue reemplazada o hay que reconectar: no procesa ningún comando. `SyncService.blocked`. */
  readonly blocked: () => boolean;
  /** `SyncService.withAccessToken`: el único dueño del refresh token. */
  readonly withToken: <T>(fn: (accessToken: string) => Promise<T>) => Promise<T>;
  readonly transport: CommandsTransport | null;
  readonly tickets: Pick<TicketService, 'createComandaIn' | 'deleteOpenIn' | 'openTicket' | 'activeState'>;
  readonly corte: Pick<CorteService, 'moveIn' | 'closeIn'>;
  readonly cash: Pick<CashService, 'openSessionId' | 'notify'>;
  /** `ticket.changed`: los tickets abiertos cambiaron. */
  readonly emitTickets: (state: TicketState) => void;
  /** Aviso corto a la ventana (sin robar el foco). */
  readonly notice: (message: string) => void;
  /** La caja se cerró desde el celular (después de confirmar): respaldo automático. */
  readonly onCashClosed?: () => void;
  readonly log: Logger;
  readonly now?: () => number;
  readonly pollEveryMs?: number;
}

const PAGE = 50;
/** Veces que un comando puede fallar por un error inesperado (un bug) antes de rechazarlo para no atorar la cola. */
const MAX_UNEXPECTED = 3;
/** Veces que se intenta avisar a la nube un rechazo permanente antes de dejarlo. */
const MAX_REPORT_ATTEMPTS = 20;

export const UNREADABLE = 'Este comando no se pudo leer en la caja.';
export const BAD_FORMAT = 'El comando no tiene el formato correcto.';
export const NO_MOBILE_ACCESS = 'Tu usuario ya no tiene acceso desde el celular.';
export const NO_PERMISSION = 'Tu usuario no tiene permiso para hacer esto.';
export const UNEXPECTED = 'La caja no pudo aplicar este comando.';
export const CASH_CLOSED_FOR_ORDERS = 'La caja está cerrada. Ábrela en la caja para recibir comandas.';

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

interface Effects {
  readonly notice?: string;
  readonly tickets?: boolean;
  readonly cash?: boolean;
  /** La caja se cerró: toca un respaldo. */
  readonly cashClosed?: boolean;
}

interface Applied {
  readonly result: CommandResult;
  readonly effects: Effects;
}

export class CommandsService {
  readonly #pollEvery: number;
  #gen = 0;
  #active = false;
  #current: Promise<void> | null = null;
  #again = false;
  #reporting = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #realtime: RealtimeHandle | null = null;
  #subscribing = false;
  readonly #unexpected = new Map<string, number>();

  constructor(private readonly deps: CommandsDeps) {
    this.#pollEvery = deps.pollEveryMs ?? 30_000;
  }

  // ------------------------------------------------------------------ ciclo de vida

  /** Arranca si hay sesión de la nube y transporte; si no, deja todo parado. Se puede llamar otra vez (reinicia). */
  start(): void {
    this.stop();
    if (!this.deps.transport || this.deps.cloud.session() === null) return;
    this.#active = true;
    this.#timer = setInterval(() => {
      void this.poll();
      if (!this.#realtime) void this.#subscribe();
    }, this.#pollEvery);
    this.#timer.unref?.();
    void this.poll();
    void this.#subscribe();
  }

  stop(): void {
    this.#gen += 1;
    this.#active = false;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    try { this.#realtime?.close(); } catch { /* ya estaba cerrado */ }
    this.#realtime = null;
    this.#subscribing = false;
  }

  /** El access token se renovó: Realtime sigue con el nuevo. */
  setToken(accessToken: string): void {
    try { this.#realtime?.setToken(accessToken); } catch { /* el respaldo de 30 s cubre */ }
  }

  async #subscribe(): Promise<void> {
    const session = this.deps.cloud.session();
    const { transport } = this.deps;
    if (!this.#active || this.#subscribing || this.#realtime || !session || !transport) return;
    const gen = this.#gen;
    this.#subscribing = true;
    try {
      const token = await this.deps.withToken(async (t) => t);
      if (gen !== this.#gen) return;
      this.#realtime = transport.subscribe({
        storeId: session.storeId,
        accessToken: token,
        onInsert: () => { void this.poll(); },
        // Cada (re)conexión consulta los pendientes: lo que llegó mientras estuvo caído no se pierde.
        onStatus: (status) => { if (status === 'subscribed') void this.poll(); },
      });
    } catch {
      // Sin internet o sin Realtime: la consulta cada 30 s cubre; se reintenta en el siguiente ciclo.
    } finally {
      this.#subscribing = false;
    }
  }

  // ------------------------------------------------------------------ consulta y aplicación

  /**
   * Una pasada: avisa lo pendiente de avisar, trae los comandos nuevos, los aplica en orden y avisa. Nunca lanza.
   * Si ya hay una en curso, pide otra vuelta y devuelve ESA pasada: quien espera, espera de verdad.
   */
  poll(): Promise<void> {
    if (!this.#active || !this.deps.transport || this.deps.cloud.session() === null || this.deps.blocked()) return Promise.resolve();
    if (this.#current) {
      this.#again = true;
      return this.#current;
    }
    this.#current = this.#pollLoop().finally(() => { this.#current = null; });
    return this.#current;
  }

  async #pollLoop(): Promise<void> {
    const session = this.deps.cloud.session();
    const { transport } = this.deps;
    if (!session || !transport) return;
    const gen = this.#gen;
    try {
      do {
        this.#again = false;
        // Solo la caja ACTIVA de la tienda trae y aplica comandos. Si no se puede comprobar (sin internet), tampoco.
        if (this.deps.blocked() || (await this.deps.checkDevice()) !== 'activo' || gen !== this.#gen) return;
        await this.reportPending();
        const rows = await this.deps.withToken((token) => transport.fetchPending(token, session.storeId, PAGE));
        if (gen !== this.#gen) return;
        for (const raw of rows) {
          if (gen !== this.#gen || this.deps.blocked()) return;
          this.#resolve(raw);
        }
        await this.reportPending();
        // Si la página venía llena puede haber más.
        if (rows.length >= PAGE) this.#again = true;
      } while (this.#again && gen === this.#gen);
    } catch (e) {
      const err = e instanceof TransportError ? e : null;
      // Sin internet es lo normal en una tienda: no se llena el log. Lo demás sí queda, sin datos.
      if (err?.kind !== 'red') this.deps.log.warn(`[comandos] la consulta falló (${err?.kind ?? 'error'}${err?.code ? ` ${err.code}` : ''})`);
    }
  }

  /** Resuelve UN comando de la nube: lo aplica o lo rechaza, y lo deja anotado. Nunca lanza. */
  #resolve(raw: RawCommand): void {
    const id = typeof raw['id'] === 'string' ? raw['id'] : null;
    if (id === null) return;
    const at = new Date((this.deps.now ?? Date.now)());
    const kindText = typeof raw['kind'] === 'string' ? raw['kind'] : 'desconocido';
    const createdBy = typeof raw['created_by'] === 'string' ? raw['created_by'] : '';

    const parsed = StoreCommandRow.safeParse(raw);
    if (!parsed.success) {
      this.#recordRejection(id, kindText, createdBy, UNREADABLE, at);
      return;
    }
    const row = parsed.data;

    try {
      const applied = this.deps.db.transaction((tx): Applied | null => {
        // Ya resuelto antes (por ejemplo, el aviso a la nube falló): no se aplica otra vez.
        if (tx.select({ id: appliedCommands.id }).from(appliedCommands).where(eq(appliedCommands.id, row.id)).get()) return null;
        const payload = COMMAND_SCHEMAS[row.kind].safeParse(row.payload);
        if (!payload.success) throw new PosError('VALIDACION', BAD_FORMAT);
        const actor = this.#localActor(tx, row.created_by, row.kind);
        const ctx: TicketCtx = { actor, at: at.toISOString(), date: businessDate(at) };
        const out = this.#run(tx, row.kind, row.id, payload.data, ctx, at);
        tx.insert(appliedCommands).values({
          id: row.id, kind: row.kind, operatorId: row.created_by, status: 'aplicado', result: out.result, appliedAt: ctx.at,
        }).run();
        this.#audit(tx, row.id, ctx.at, {
          action: `comando.${row.kind}`, operatorId: actor.id, entity: 'applied_commands', entityId: row.id,
          data: { tipo: row.kind },
        });
        return out;
      });
      this.#unexpected.delete(row.id);
      if (applied) this.#afterCommit(applied.effects);
    } catch (err) {
      if (err instanceof PosError || err instanceof TicketRuleError) {
        this.#unexpected.delete(row.id);
        this.#recordRejection(row.id, row.kind, row.created_by, err.message, at, err instanceof PosError && err.code === 'SIN_PERMISO' ? COMMAND_PERMISSION[row.kind] : undefined);
        return;
      }
      // Un error que no esperábamos (un bug): no se rechaza de inmediato, pero tampoco se atora la cola para siempre.
      const failures = (this.#unexpected.get(row.id) ?? 0) + 1;
      this.#unexpected.set(row.id, failures);
      this.deps.log.error(`[comandos] error inesperado al aplicar ${row.kind} (intento ${failures})`, err instanceof Error ? err.name : 'error');
      if (failures >= MAX_UNEXPECTED) {
        this.#unexpected.delete(row.id);
        this.#recordRejection(row.id, row.kind, row.created_by, UNEXPECTED, at);
      }
    }
  }

  /** El operador LOCAL que mandó el comando: existe, está activo, tiene acceso al celular y el permiso del tipo. */
  #localActor(tx: Tx, operatorId: string, kind: CommandKind): CurrentOperator {
    const row = tx.select().from(operators).where(eq(operators.id, operatorId)).get();
    if (!row || !row.active || !row.mobileAccess) throw new PosError('SIN_PERMISO', NO_MOBILE_ACCESS);
    const actor = toCurrentOperator(row);
    if (!can(actor, COMMAND_PERMISSION[kind])) throw new PosError('SIN_PERMISO', NO_PERMISSION);
    return actor;
  }

  #audit(tx: Tx, commandId: string, at: string, entry: AuditEntry): void {
    writeAudit(tx, { ...entry, data: { ...entry.data, via: 'celular', comando: commandId } }, at);
  }

  /** Aplica el comando con los mismos servicios de la ventana. Dentro de la transacción de quien llama. */
  #run(tx: Tx, kind: CommandKind, id: string, payload: unknown, ctx: TicketCtx, at: Date): Applied {
    const { actor } = ctx;
    switch (kind) {
      case 'comanda.crear': {
        const p = payload as CommandPayload<'comanda.crear'>;
        if (!this.deps.cash.openSessionId(tx)) throw new PosError('CONFLICTO', CASH_CLOSED_FOR_ORDERS);
        const origin: TicketOrigin = { commandId: id, operatorId: actor.id, operatorName: actor.name, note: p.note?.trim() ? p.note.trim() : null };
        const made = this.deps.tickets.createComandaIn(tx, ctx, { ticketId: id, lines: p.lines, origin });
        this.#audit(tx, id, ctx.at, {
          action: 'comanda.celular', operatorId: actor.id, entity: 'drafts', entityId: id, data: { ticket: made.number, renglones: made.lineCount },
        });
        return {
          result: { message: `Comanda recibida en la caja (ticket ${made.number}).`, ticketNumber: made.number },
          effects: { tickets: true, notice: `Comanda nueva de ${actor.name} (${plural(made.lineCount, 'artículo', 'artículos')})` },
        };
      }
      case 'comanda.cancelar': {
        const p = payload as CommandPayload<'comanda.cancelar'>;
        const ticket = this.deps.tickets.openTicket(tx, p.commandId);
        if (!ticket || ticket.data.origin?.commandId !== p.commandId) {
          if (tx.select({ id: sales.id }).from(sales).where(eq(sales.ticketId, p.commandId)).get()) {
            throw new PosError('CONFLICTO', 'La comanda ya se cobró.');
          }
          const created = tx.select({ status: appliedCommands.status }).from(appliedCommands).where(eq(appliedCommands.id, p.commandId)).get();
          throw new PosError('NO_ENCONTRADO', created?.status === 'rechazado' ? 'Esa comanda no se llegó a crear en la caja.' : 'La comanda ya no está abierta.');
        }
        this.deps.tickets.deleteOpenIn(tx, ctx, ticket, 'celular');
        this.#audit(tx, id, ctx.at, {
          action: 'comanda.celular_cancelada', operatorId: actor.id, entity: 'drafts', entityId: p.commandId, data: { ticket: ticket.data.number },
        });
        return {
          result: { message: 'Comanda cancelada.' },
          effects: { tickets: true, notice: `Comanda cancelada desde el celular (${actor.name})` },
        };
      }
      case 'caja.entrada':
      case 'caja.salida': {
        const p = payload as CommandPayload<'caja.entrada'>;
        const type = kind === 'caja.entrada' ? 'entrada' : 'salida';
        // El id del comando es el del movimiento: reintentar jamás lo duplica.
        const done = this.deps.corte.moveIn(tx, actor, type, { movementId: id, amountCents: p.amountCents, reason: p.reason }, at, p.cashSessionId);
        if (!done.replayed) this.#audit(tx, id, ctx.at, movementAuditEntry(actor.id, type, done.row));
        const money = formatMXN(done.row.amountCents);
        return {
          result: { message: `${type === 'entrada' ? 'Entrada' : 'Salida'} de ${money} registrada en la caja.` },
          effects: { notice: `${actor.name} registró ${type === 'entrada' ? 'una entrada' : 'una salida'} de ${money} desde el celular` },
        };
      }
      case 'caja.cerrar': {
        const p = payload as CommandPayload<'caja.cerrar'>;
        const done = this.deps.corte.closeIn(tx, actor, p.countedCents, ctx.at, p.cashSessionId);
        this.#audit(tx, id, ctx.at, closeAuditEntry(actor.id, done.updated.id, done.snapshot));
        const diff = done.snapshot.differenceCents;
        const how = diff === 0 ? 'Sin diferencia.' : diff > 0 ? `Sobran ${formatMXN(diff)}.` : `Faltan ${formatMXN(-diff)}.`;
        return {
          result: { message: `Caja cerrada. ${how}`, differenceCents: diff },
          effects: { cash: true, cashClosed: true, notice: `La caja se cerró desde el celular (${actor.name})` },
        };
      }
    }
  }

  /** Rechazo: queda anotado (para no volver a intentarlo) con el motivo en español. Una transacción aparte, chica. */
  #recordRejection(id: string, kind: string, operatorId: string, message: string, at: Date, deniedPermission?: string): void {
    const iso = at.toISOString();
    try {
      this.deps.db.transaction((tx) => {
        if (tx.select({ id: appliedCommands.id }).from(appliedCommands).where(eq(appliedCommands.id, id)).get()) return;
        tx.insert(appliedCommands).values({ id, kind, operatorId, status: 'rechazado', result: { message }, appliedAt: iso }).run();
        if (deniedPermission) {
          writeAudit(tx, { action: 'permiso.denegado', operatorId: operatorId || null, data: { permiso: deniedPermission, via: 'celular' } }, iso);
        }
        writeAudit(tx, {
          action: 'comando.rechazado', operatorId: operatorId || null, entity: 'applied_commands', entityId: id, data: { tipo: kind, motivo: message, via: 'celular' },
        }, iso);
      });
    } catch (err) {
      this.deps.log.error('[comandos] no se pudo anotar un rechazo', err instanceof Error ? err.name : 'error');
    }
  }

  /** Avisos a la ventana, ya con todo confirmado. Un fallo aquí no deshace nada. */
  #afterCommit(effects: Effects): void {
    try {
      if (effects.tickets) this.deps.emitTickets(this.deps.tickets.activeState(this.deps.db));
      if (effects.cash) this.deps.cash.notify();
      if (effects.cashClosed) this.deps.onCashClosed?.();
      if (effects.notice) this.deps.notice(effects.notice);
    } catch (err) {
      this.deps.log.warn('[comandos] no se pudo avisar a la ventana', err instanceof Error ? err.name : 'error');
    }
  }

  // ------------------------------------------------------------------ avisar a la nube

  /**
   * Manda a la nube el estado y el resultado de lo ya resuelto. Si falla, queda para la siguiente pasada; NUNCA se
   * vuelve a aplicar. Nunca lanza.
   */
  async reportPending(): Promise<void> {
    const { db, transport } = this.deps;
    const deviceId = this.deps.deviceId();
    if (!this.#active || !transport || this.#reporting || !deviceId || this.deps.blocked()) return;
    this.#reporting = true;
    const gen = this.#gen;
    try {
      const rows = db.select().from(appliedCommands)
        .where(and(isNull(appliedCommands.reportedAt), lt(appliedCommands.reportAttempts, MAX_REPORT_ATTEMPTS)))
        .orderBy(asc(appliedCommands.appliedAt)).limit(PAGE).all();
      for (const row of rows) {
        if (gen !== this.#gen || this.deps.blocked()) return;
        try {
          await this.deps.withToken((token) => transport.report(token, row.id, row.status, row.result, row.appliedAt, deviceId));
          db.update(appliedCommands).set({ reportedAt: new Date((this.deps.now ?? Date.now)()).toISOString(), reportError: null })
            .where(eq(appliedCommands.id, row.id)).run();
        } catch (e) {
          const err = e instanceof TransportError ? e : new TransportError('red', null, 'error');
          // Sin internet o sesión caída: se espera a la siguiente pasada, sin contar intentos.
          if (err.kind !== 'permanente') return;
          db.update(appliedCommands).set({ reportAttempts: row.reportAttempts + 1, reportError: err.code ?? 'rechazado' })
            .where(eq(appliedCommands.id, row.id)).run();
          this.deps.log.warn(`[comandos] la nube rechazó el resultado${err.code ? ` (${err.code})` : ''}`);
        }
      }
    } catch (err) {
      this.deps.log.error('[comandos] error inesperado al avisar a la nube', err instanceof Error ? err.name : 'error');
    } finally {
      this.#reporting = false;
    }
  }

  /** Cuántos resultados faltan por avisar a la nube. Para pruebas y diagnóstico. */
  unreported(): number {
    return this.deps.db.select({ id: appliedCommands.id }).from(appliedCommands).where(isNull(appliedCommands.reportedAt)).all().length;
  }
}
