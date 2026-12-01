// Sincronización: vacía `outbox` hacia las tablas espejo de la nube (E2, ADR-014).
//
// - Solo está activa con sesión de la nube. Nunca bloquea la ventana ni la venta: la red es asíncrona y las
//   lecturas de SQLite son cortas.
// - Envía EN ORDEN de inserción, por lotes, agrupando tramos consecutivos de la misma tabla (`planOutboxRequests`).
//   La confirmación es por petición: una petición que falla no marca ninguna de sus filas.
// - Red o 5xx: espera creciente (5 s → 5 min) sin perder el orden. Fila rechazada para siempre: queda «atorada» con
//   su error (sin datos) y las demás siguen. Sesión revocada o refresh inválido: se detiene y pide reconectar.
// - Token: el refresh token rota en cada uso; el NUEVO se guarda cifrado ANTES de usar la sesión nueva.
// - Nunca a logs: token, correo, contraseña ni contenido de las filas.

import { and, asc, count, eq, inArray, isNotNull, isNull, lt } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import {
  planOutboxRequests, sanitizeCloudError, syncBackoffMs, toMirrorRow,
  type MirrorTable, type OutboxItem,
} from '@pos/core';
import type { StuckChange, SyncStatus } from '@pos/contracts';
import type { Db } from '../db';
import { outbox } from '../db/schema';
import type { Logger } from '../log';
import type { Audit } from './audit';
import type { CloudService } from './cloud';
import type { Settings } from './settings';

/**
 * Cómo falló una llamada a la nube:
 * - `red`: sin internet, 5xx, 408 o 429. Se reintenta.
 * - `auth`: el access token ya no sirve (401). Se renueva una vez.
 * - `sesion`: el refresh token ya no sirve, o la caja fue revocada. Hay que reconectar.
 * - `permanente`: la nube rechazó los datos (validación, RLS, columna). Reintentar igual no sirve.
 */
export type TransportErrorKind = 'red' | 'auth' | 'sesion' | 'permanente';

export class TransportError extends Error {
  constructor(readonly kind: TransportErrorKind, readonly code: string | null = null, message: string = kind) {
    super(message);
    this.name = 'TransportError';
  }
}

export interface RefreshedSession {
  readonly accessToken: string;
  /** El refresh token NUEVO: el anterior ya no sirve. */
  readonly refreshToken: string;
  /** Cuándo vence el access token (ms desde 1970). */
  readonly expiresAtMs: number;
}

export interface SendRequest {
  readonly table: MirrorTable;
  readonly rows: Record<string, unknown>[];
  /** Solo agregar: `ignoreDuplicates` (ON CONFLICT DO NOTHING). */
  readonly appendOnly: boolean;
}

/** Lo que SyncService necesita de la red. Lanza `TransportError`. */
export interface SyncTransport {
  refresh(refreshToken: string): Promise<RefreshedSession>;
  send(accessToken: string, request: SendRequest): Promise<void>;
  /** Devuelve `revoked_at` del equipo (null si sigue activo). */
  heartbeat(accessToken: string, deviceId: string): Promise<{ revokedAt: string | null }>;
  /** Libera el lugar de este equipo en la nube (ADR-017). Idempotente. */
  release(accessToken: string, deviceId: string): Promise<void>;
}

/** Resultado de revisar si esta caja sigue siendo la activa de la tienda. */
export type DeviceCheck = 'activo' | 'revocado' | 'desconocido';

export interface SyncDeps {
  readonly db: Db;
  readonly sqlite: Database.Database;
  readonly settings: Settings;
  readonly cloud: CloudService;
  readonly transport: SyncTransport | null;
  readonly audit: Audit;
  readonly log: Logger;
  readonly emit: (status: SyncStatus) => void;
  readonly currentOperatorId: () => string | null;
  /** Tras cada pasada sin fallas de red (E3: reintentar los cambios pendientes de los usuarios del celular). Nunca lanza. */
  readonly afterPass?: () => Promise<void>;
  /** Cada vez que se renueva el access token (E4: Realtime sigue con el nuevo). Nunca lanza. */
  readonly onAccessToken?: (accessToken: string) => void;
  readonly batchSize?: number;
  readonly flushEveryMs?: number;
  readonly heartbeatEveryMs?: number;
  readonly debounceMs?: number;
  readonly purgeAfterDays?: number;
  readonly now?: () => number;
}

const REFRESH_MARGIN_MS = 2 * 60_000;
const HOUR_MS = 3_600_000;

export class SyncService {
  readonly #batch: number;
  readonly #flushEvery: number;
  readonly #heartbeatEvery: number;
  readonly #debounce: number;
  readonly #purgeDays: number;

  #gen = 0;
  #active = false;
  #running = false;
  #again = false;
  #failures = 0;
  #nextAllowedAt = 0;
  #needsReconnect = false;
  #lastSyncAt: string | null = null;
  #access: { token: string; expiresAtMs: number } | null = null;
  #refreshing: Promise<string> | null = null;
  #timers: ReturnType<typeof setInterval>[] = [];
  #debounceTimer: ReturnType<typeof setTimeout> | null = null;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #lastEmitted = '';

  constructor(private readonly deps: SyncDeps) {
    this.#batch = deps.batchSize ?? 200;
    this.#flushEvery = deps.flushEveryMs ?? 30_000;
    this.#heartbeatEvery = deps.heartbeatEveryMs ?? 60_000;
    this.#debounce = deps.debounceMs ?? 1_500;
    this.#purgeDays = deps.purgeAfterDays ?? 30;
    this.#installTrigger();
  }

  // ------------------------------------------------------------------ ciclo de vida

  /** Arranca si hay sesión y transporte; si no, deja todo parado. Se puede llamar otra vez (reinicia). */
  start(): void {
    this.stop();
    this.#needsReconnect = false;
    this.#failures = 0;
    this.#nextAllowedAt = 0;
    if (!this.deps.transport || this.deps.cloud.session() === null) {
      this.#emit();
      return;
    }
    this.#active = true;
    this.#timers.push(setInterval(() => void this.flush(), this.#flushEvery));
    this.#timers.push(setInterval(() => void this.#beat(), this.#heartbeatEvery));
    this.#timers.push(setInterval(() => this.#purge(), HOUR_MS));
    for (const t of this.#timers) t.unref?.();
    this.#purge();
    this.#emit();
    void this.#beat();
    void this.flush();
  }

  /** Para todo. Lo que esté en vuelo se descarta sin marcar nada. */
  stop(): void {
    this.#gen += 1;
    this.#active = false;
    this.#access = null;
    this.#refreshing = null;
    for (const t of this.#timers) clearInterval(t);
    this.#timers = [];
    if (this.#debounceTimer) clearTimeout(this.#debounceTimer);
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#debounceTimer = null;
    this.#retryTimer = null;
  }

  /** ¿La sincronización pidió «Reconecta la nube»? */
  needsReconnect(): boolean {
    return this.#needsReconnect;
  }

  /** Esta caja ya no es la activa de la tienda (o hay que reconectar): no envía ni procesa comandos. */
  blocked(): boolean {
    return this.#needsReconnect;
  }

  /**
   * Revisa con la nube (el mismo latido) que esta caja siga siendo la activa. `revocado` deja la sincronización en
   * «Reconecta la nube»; `desconocido` es sin internet o sin sincronización activa: no prueba nada.
   */
  async checkDevice(): Promise<DeviceCheck> {
    if (this.#needsReconnect) return 'revocado';
    if (!this.#active) return 'desconocido';
    return this.#beat();
  }

  /** Libera el lugar de esta caja en la nube, con tope de tiempo. Nunca lanza; false si no se pudo. */
  async releaseDevice(timeoutMs = 5_000): Promise<boolean> {
    const deviceId = this.deps.settings.get('device_id');
    const { transport } = this.deps;
    if (!deviceId || !transport || this.deps.cloud.session() === null || this.#needsReconnect) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const run = this.withAccessToken((token) => transport.release(token, deviceId)).then(() => true);
      const limit = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
      run.catch(() => undefined);
      return await Promise.race([run, limit]);
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // ------------------------------------------------------------------ estado

  status(): SyncStatus {
    if (!this.deps.transport || this.deps.cloud.session() === null) {
      return { state: 'sin_nube', pending: 0, stuck: 0, lastSyncAt: null };
    }
    const { db } = this.deps;
    const pending = db.select({ n: count() }).from(outbox).where(and(isNull(outbox.sentAt), isNull(outbox.lastError))).get()?.n ?? 0;
    const stuck = db.select({ n: count() }).from(outbox).where(and(isNull(outbox.sentAt), isNotNull(outbox.lastError))).get()?.n ?? 0;
    const state: SyncStatus['state'] =
      this.#needsReconnect ? 'reconectar'
      : this.#failures > 0 ? 'sin_internet'
      : pending > 0 ? 'enviando'
      : 'al_dia';
    return { state, pending, stuck, lastSyncAt: this.#lastSyncAt };
  }

  /** Los cambios que la nube rechazó. Sin el contenido. */
  stuck(): StuckChange[] {
    return this.deps.db
      .select({ id: outbox.id, entity: outbox.entity, createdAt: outbox.createdAt, error: outbox.lastError, attempts: outbox.attempts })
      .from(outbox)
      .where(and(isNull(outbox.sentAt), isNotNull(outbox.lastError)))
      .orderBy(asc(outbox.id))
      .limit(200)
      .all()
      .map((r) => ({ ...r, error: r.error ?? 'error' }));
  }

  /** El admin reintenta: los atorados vuelven a la cola. Sin `ids`, todos. */
  retryStuck(ids?: readonly number[]): SyncStatus {
    const { db } = this.deps;
    const where = ids && ids.length > 0
      ? and(isNull(outbox.sentAt), isNotNull(outbox.lastError), inArray(outbox.id, [...ids]))
      : and(isNull(outbox.sentAt), isNotNull(outbox.lastError));
    const changed = db.update(outbox).set({ lastError: null }).where(where).run().changes;
    if (changed > 0) {
      this.deps.audit({ action: 'nube.reintento', operatorId: this.deps.currentOperatorId(), data: { cambios: changed } });
      this.#nextAllowedAt = 0;
      void this.flush();
    }
    return this.#emit();
  }

  // ------------------------------------------------------------------ envío

  /** Una pasada completa (todos los lotes). Si ya hay una en curso, pide otra al terminar. */
  async flush(): Promise<void> {
    if (!this.#active) return;
    if (this.#running) { this.#again = true; return; }
    if (this.#now() < this.#nextAllowedAt) return;
    const gen = this.#gen;
    this.#running = true;
    try {
      do {
        this.#again = false;
        this.#emit();
        await this.#pass(gen);
      } while (this.#again && gen === this.#gen && this.#now() >= this.#nextAllowedAt);
      // Con `outbox` ya vaciado (así las filas de store_users ya llegaron) y con internet, se atiende lo pendiente del celular.
      if (gen === this.#gen && this.#active && this.#failures === 0 && this.deps.afterPass) await this.deps.afterPass();
    } catch (err) {
      // Un error inesperado (un bug) no debe tumbar nada: se deja constancia sin datos y la cola queda intacta.
      this.deps.log.error('[nube] error inesperado al enviar', err instanceof Error ? err.name : 'error');
    } finally {
      this.#running = false;
      if (gen === this.#gen) this.#emit();
    }
  }

  async #pass(gen: number): Promise<void> {
    const { db, cloud } = this.deps;
    for (;;) {
      const session = cloud.session();
      if (!session || gen !== this.#gen) return;
      const rows = db.select({ id: outbox.id, entity: outbox.entity, op: outbox.op, payload: outbox.payload })
        .from(outbox)
        .where(and(isNull(outbox.sentAt), isNull(outbox.lastError)))
        .orderBy(asc(outbox.id))
        .limit(this.#batch)
        .all();
      if (rows.length === 0) return;

      const items: OutboxItem[] = [];
      for (const r of rows) {
        if (r.op !== 'upsert') { this.#stick(r.id, 'operación no soportada'); continue; }
        try {
          const { table, row } = toMirrorRow(r.entity, r.payload, session.storeId);
          items.push({ outboxId: r.id, table, row });
        } catch {
          this.#stick(r.id, 'la fila no se pudo preparar');
        }
      }
      const byId = new Map(items.map((i) => [i.outboxId, i]));

      for (const req of planOutboxRequests(items)) {
        const result = await this.#post({ table: req.table, rows: req.rows, appendOnly: req.appendOnly }, gen);
        if (result.kind === 'stop') return;
        if (result.kind === 'ok') {
          this.#sent(req.outboxIds, req.table, session.storeId, gen);
          continue;
        }
        // La nube rechazó la petición. Se reenvía fila por fila, en orden: las buenas pasan y las malas se atoran.
        for (const outboxId of req.outboxIds) {
          const item = byId.get(outboxId);
          if (!item) continue;
          const one = await this.#post({ table: item.table, rows: [item.row], appendOnly: req.appendOnly }, gen);
          if (one.kind === 'stop') return;
          if (one.kind === 'ok') this.#sent([outboxId], item.table, session.storeId, gen);
          else if (gen === this.#gen) {
            this.#stick(outboxId, sanitizeCloudError(one.code, one.message));
            this.deps.log.warn(`[nube] fila atorada: ${item.table} (outbox ${outboxId}) ${one.code ?? ''}`.trim());
          }
        }
      }
      if (rows.length < this.#batch) return;
    }
  }

  async #post(
    request: SendRequest,
    gen: number,
  ): Promise<{ kind: 'ok' } | { kind: 'stop' } | { kind: 'permanente'; code: string | null; message: string }> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const token = await this.#accessToken(gen);
        if (gen !== this.#gen) return { kind: 'stop' };
        await this.deps.transport!.send(token, request);
        return gen === this.#gen ? { kind: 'ok' } : { kind: 'stop' };
      } catch (e) {
        if (gen !== this.#gen) return { kind: 'stop' };
        const err = toTransportError(e);
        if (err.kind === 'auth' && attempt === 0) { this.#access = null; continue; }
        if (err.kind === 'auth' || err.kind === 'sesion') { this.#reconnect(); return { kind: 'stop' }; }
        if (err.kind === 'red') { this.#networkFailure(err.code); return { kind: 'stop' }; }
        return { kind: 'permanente', code: err.code, message: err.message };
      }
    }
    return { kind: 'stop' };
  }

  // ------------------------------------------------------------------ token

  /**
   * Corre `fn` con un access token vigente. Es la ÚNICA vía para que otro servicio hable con la nube: el refresh token
   * rota en cada uso y solo este servicio lo renueva (y guarda el nuevo, cifrado, antes de usarlo). Si `fn` recibe un 401
   * (`TransportError` de tipo `auth`), renueva una vez y reintenta. Sin sesión o con «Reconecta la nube», lanza `sesion`.
   */
  async withAccessToken<T>(fn: (accessToken: string) => Promise<T>): Promise<T> {
    if (!this.deps.transport || this.deps.cloud.session() === null) throw new TransportError('sesion', 'SIN_NUBE', 'sin nube');
    if (this.#needsReconnect) throw new TransportError('sesion', 'RECONECTAR', 'hay que reconectar');
    const gen = this.#gen;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const token = await this.#accessToken(gen);
        if (gen !== this.#gen) throw new TransportError('red', null, 'cancelado');
        return await fn(token);
      } catch (e) {
        const err = toTransportError(e);
        if (gen !== this.#gen) throw err;
        if (err.kind === 'auth' && attempt === 0) { this.#access = null; continue; }
        if (err.kind === 'auth') { this.#reconnect(); throw new TransportError('sesion', err.code, err.message); }
        if (err.kind === 'sesion') this.#reconnect();
        throw err;
      }
    }
    throw new TransportError('red', null, 'sin respuesta');
  }

  /** Access token vigente. Renueva (una a la vez) si falta o está por vencer. */
  async #accessToken(gen: number): Promise<string> {
    const now = this.#now();
    if (this.#access && this.#access.expiresAtMs - REFRESH_MARGIN_MS > now) return this.#access.token;
    if (!this.#refreshing) {
      this.#refreshing = this.#renew(gen).finally(() => { this.#refreshing = null; });
    }
    return this.#refreshing;
  }

  async #renew(gen: number): Promise<string> {
    const session = this.deps.cloud.session();
    if (!session) throw new TransportError('sesion', null, 'sin sesión');
    const fresh = await this.deps.transport!.refresh(session.refreshToken);
    if (gen !== this.#gen) throw new TransportError('red', null, 'cancelado');
    // PRIMERO se guarda el refresh token nuevo (síncrono, cifrado); después se usa la sesión nueva.
    // Si la app muere aquí, al arrancar la caja sigue conectada con el token vigente.
    if (!this.deps.cloud.saveRefreshToken(fresh.refreshToken)) throw new TransportError('sesion', null, 'sin sesión');
    this.#access = { token: fresh.accessToken, expiresAtMs: fresh.expiresAtMs };
    try { this.deps.onAccessToken?.(fresh.accessToken); } catch { /* quien escucha no puede romper la renovación */ }
    return fresh.accessToken;
  }

  // ------------------------------------------------------------------ latido y purga

  async #beat(): Promise<DeviceCheck> {
    if (!this.#active) return 'desconocido';
    const deviceId = this.deps.settings.get('device_id');
    if (!deviceId) return 'desconocido';
    const gen = this.#gen;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const token = await this.#accessToken(gen);
        const { revokedAt } = await this.deps.transport!.heartbeat(token, deviceId);
        if (gen !== this.#gen) return 'desconocido';
        if (revokedAt !== null) { this.#reconnect(); return 'revocado'; }
        return 'activo';
      } catch (e) {
        if (gen !== this.#gen) return 'desconocido';
        const err = toTransportError(e);
        if (err.kind === 'auth' && attempt === 0) { this.#access = null; continue; }
        if (err.kind === 'auth' || err.kind === 'sesion') { this.#reconnect(); return 'revocado'; }
        // Red o error permanente (por ejemplo, la migración del latido aún no está en la nube): el envío de datos no depende de esto.
        this.deps.log.warn(`[nube] latido falló (${err.kind}${err.code ? ` ${err.code}` : ''})`);
        return 'desconocido';
      }
    }
    return 'desconocido';
  }

  #purge(): void {
    const cutoff = new Date(this.#now() - this.#purgeDays * 24 * HOUR_MS).toISOString();
    this.deps.db.delete(outbox).where(and(isNotNull(outbox.sentAt), lt(outbox.sentAt, cutoff))).run();
  }

  // ------------------------------------------------------------------ marcas

  #sent(ids: number[], table: MirrorTable, storeId: string, gen: number): void {
    if (gen !== this.#gen) return;
    const at = new Date(this.#now()).toISOString();
    this.deps.db.update(outbox).set({ sentAt: at }).where(inArray(outbox.id, ids)).run();
    // Primera confirmación: esta caja queda ligada a esa tienda y no se mezcla con otra.
    if (this.deps.settings.get('cloud_synced_store_id') === null) this.deps.settings.set('cloud_synced_store_id', storeId);
    this.#failures = 0;
    this.#nextAllowedAt = 0;
    this.#lastSyncAt = at;
    this.deps.log.info(`[nube] enviadas ${ids.length} fila(s) de ${table}`);
  }

  #stick(id: number, error: string): void {
    const row = this.deps.db.select({ attempts: outbox.attempts }).from(outbox).where(eq(outbox.id, id)).get();
    this.deps.db.update(outbox).set({ lastError: error, attempts: (row?.attempts ?? 0) + 1 }).where(eq(outbox.id, id)).run();
  }

  #networkFailure(code: string | null): void {
    this.#failures += 1;
    const wait = syncBackoffMs(this.#failures);
    this.#nextAllowedAt = this.#now() + wait;
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = setTimeout(() => { this.#retryTimer = null; void this.flush(); }, wait);
    this.#retryTimer.unref?.();
    this.deps.log.warn(`[nube] sin conexión${code ? ` (${code})` : ''}; reintento en ${Math.round(wait / 1000)} s`);
    this.#emit();
  }

  #reconnect(): void {
    if (this.#needsReconnect) return;
    this.#needsReconnect = true;
    this.#access = null;
    for (const t of this.#timers) clearInterval(t);
    this.#timers = [];
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    this.#active = false;
    this.deps.log.warn('[nube] la sesión ya no sirve; hay que reconectar la nube');
    this.#emit();
  }

  // ------------------------------------------------------------------ aviso de filas nuevas

  /**
   * Trigger TEMPORAL (vive solo en esta conexión, no es migración): al insertar en `outbox` solo agenda un
   * envío con debounce. La función no toca la base ni lanza errores: corre dentro de la transacción de la venta.
   */
  #installTrigger(): void {
    try {
      this.deps.sqlite.function('pos_outbox_kick', () => { this.#kick(); return 0; });
      this.deps.sqlite.exec(
        'CREATE TEMP TRIGGER IF NOT EXISTS pos_outbox_kick_trg AFTER INSERT ON main.outbox BEGIN SELECT pos_outbox_kick(); END',
      );
    } catch (err) {
      this.deps.log.warn('[nube] no se pudo instalar el aviso de cambios', err instanceof Error ? err.name : 'error');
    }
  }

  #kick(): void {
    try {
      if (!this.#active || this.#debounceTimer) return;
      this.#debounceTimer = setTimeout(() => { this.#debounceTimer = null; void this.flush(); }, this.#debounce);
      this.#debounceTimer.unref?.();
    } catch {
      // Nunca lanza: se está escribiendo una venta.
    }
  }

  // ------------------------------------------------------------------ utilidades

  #now(): number {
    return (this.deps.now ?? Date.now)();
  }

  #emit(): SyncStatus {
    const status = this.status();
    const key = JSON.stringify(status);
    if (key !== this.#lastEmitted) {
      this.#lastEmitted = key;
      this.deps.emit(status);
    }
    return status;
  }
}

function toTransportError(e: unknown): TransportError {
  if (e instanceof TransportError) return e;
  // Algo que no clasificamos (casi siempre una caída de red dentro de fetch): se trata como red y no se pierde nada.
  return new TransportError('red', null, e instanceof Error ? e.name : 'error');
}
