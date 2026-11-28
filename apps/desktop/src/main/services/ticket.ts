// Tickets abiertos. main decide renglones, precios e importes; la ventana solo manda intenciones.
//
// Cada ticket abierto es una fila de `drafts` (su `id` es el UUID del ticket). El activo se guarda en `settings`.
// Cada intención es UNA transacción que guarda el ticket, escribe su fila en `ticket_events` (solo se agrega)
// y la deja en `outbox`: o queda todo o no queda nada. Después, y solo si se confirmó, se emite `ticket.changed`.
//
// Los eventos llevan signo: lo que entra al ticket es positivo y lo que sale, negativo. Así, para cada ticket,
// la suma de los importes de sus eventos es su total, y la de los negativos es lo que se quitó (pantalla de la C2).
//
// La existencia NO se descuenta aquí (eso es del cobro, C3) y vender con existencia 0 o negativa no se bloquea.

import { randomUUID } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import {
  MAX_LINES, TicketRuleError, businessDate, can, canMerge, commonLine, granelByAmount, granelByGrams, lineAmountCents,
  pieceLine, ticketTotal, toggledPriceMode, unitPriceCents, withMorePieces, withQuantityDelta,
  type Permission, type TicketLineData,
} from '@pos/core';
import {
  StoredTicket, type AddBarcodeResult, type CurrentOperator, type ProductSummary, type TicketLine, type TicketOrigin,
  type TicketSource, type TicketState, type TicketSummary, type TicketView,
} from '@pos/contracts';
import type { Db } from '../db';
import { drafts, outbox, productBarcodes, products, settings, ticketEvents, TICKET_EVENT_TYPES } from '../db/schema';
import { PosError } from '../errors';
import type { Audit } from './audit';
import type { Tx } from './stock';

export const MAX_OPEN_TICKETS = 10;
const ACTIVE_KEY = 'ticket_activo';

type Q = Db | Tx;
type EventType = (typeof TICKET_EVENT_TYPES)[number];
type ProductRow = typeof products.$inferSelect;

export interface TicketCtx {
  readonly actor: CurrentOperator;
  /** ISO en UTC. */
  readonly at: string;
  readonly date: string;
}

export interface OpenTicket {
  readonly id: string;
  readonly data: StoredTicket;
}

interface EventInput {
  readonly type: EventType;
  readonly source: TicketSource;
  readonly ticketId: string;
  readonly lineId: string | null;
  readonly productId: string | null;
  readonly description: string;
  readonly code: string | null;
  readonly qty: number;
  readonly unitPriceCents: number;
  readonly previousUnitPriceCents?: number | null;
  readonly amountCents: number;
}

const lineFacts = (line: TicketLineData) => ({
  lineId: line.id,
  productId: line.productId,
  description: line.description,
  code: line.code,
  unitPriceCents: unitPriceCents(line),
});

const toSummary = (row: ProductRow): ProductSummary => ({
  id: row.id,
  description: row.description,
  departmentId: row.departmentId,
  unit: row.unit,
  priceCents: row.priceCents,
  wholesalePriceCents: row.wholesalePriceCents,
  stockQty: row.stockQty,
  active: row.active,
});

export class TicketService {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly session: { current(): CurrentOperator | null },
    private readonly cash: { isOpen(): boolean },
    private readonly emit: (state: TicketState) => void,
    private readonly now: () => number = Date.now,
  ) {}

  // ---------------------------------------------------------------- lectura

  /** Los tickets abiertos y el activo. Si no hay ninguno, abre uno vacío. */
  get(): TicketState {
    const actor = this.#actor();
    return this.db.transaction((tx) => {
      const active = this.#ensureActive(tx, actor.id, this.#ctx(actor).at);
      return this.#state(tx, active.id, null);
    });
  }

  /** ¿Hay algo escaneado en algún ticket abierto? El actualizador no reinicia la app mientras sea cierto. */
  hasItems(): boolean {
    return this.#openTickets(this.db).some((t) => t.data.lines.length > 0);
  }

  /** Tickets abiertos con renglones. Al cerrar la caja se avisa cuántos pasan a la siguiente. */
  openTicketCount(q: Q = this.db): number {
    return this.#openTickets(q).filter((t) => t.data.lines.length > 0).length;
  }

  // ---------------------------------------------------------------- cobro (lo usa SalesService, dentro de SU transacción)

  /** Un ticket abierto por id, o undefined. */
  openTicket(q: Q, ticketId: string): OpenTicket | undefined {
    return this.#openTickets(q).find((t) => t.id === ticketId);
  }

  /**
   * Cierra un ticket cobrado: un evento `cobrado` por renglón con cantidad e importe en negativo (así todo ticket
   * cerrado suma 0 en sus eventos), borra su fila y, si era el activo, abre uno nuevo vacío y lo activa.
   * Los pendientes se quedan. La fuente `teclado` es una convención: en `cobrado` no significa nada.
   */
  closeCharged(tx: Tx, ctx: TicketCtx, ticket: OpenTicket): void {
    for (const line of ticket.data.lines) {
      this.#event(tx, ctx, {
        type: 'cobrado', source: 'teclado', ticketId: ticket.id, ...lineFacts(line),
        qty: -line.qty, amountCents: -lineAmountCents(line),
      });
    }
    const wasActive = this.#activeId(tx) === ticket.id;
    tx.delete(drafts).where(eq(drafts.id, ticket.id)).run();
    if (wasActive) this.#create(tx, ctx);
  }

  /** El estado de los tickets, con el activo de ahora. Para armar la respuesta de un cobro. */
  activeState(q: Q): TicketState {
    const active = this.#activeId(q);
    if (!active) throw new PosError('NO_ENCONTRADO', 'No hay ticket activo.');
    return this.#state(q, active, null);
  }

  // ---------------------------------------------------------------- agregar

  /** Escáner, o código tecleado + Enter. Solo productos activos; el granel pide primero kilos o importe. */
  addBarcode(code: string, source: 'escaner' | 'teclado', qty?: number): AddBarcodeResult {
    const clean = code.trim();
    const { value, state } = this.#write<AddBarcodeResult | null>('venta.cobrar', (tx, ctx) => {
      const active = this.#ensureActive(tx, ctx.actor.id, ctx.at);
      const hit = tx.select({ product: products }).from(productBarcodes)
        .innerJoin(products, eq(products.id, productBarcodes.productId))
        .where(eq(productBarcodes.code, clean)).get()?.product;

      if (!hit || !hit.active) {
        // No cambia el ticket, pero queda en la bitácora: alguien escaneó algo que no se pudo vender.
        this.#event(tx, ctx, {
          type: 'no_encontrado', source, ticketId: active.id, lineId: null, productId: hit?.id ?? null,
          description: hit?.description ?? `Código ${clean}`, code: clean, qty: 0, unitPriceCents: 0, amountCents: 0,
        });
        return { value: { outcome: 'no_encontrado', reason: hit ? 'desactivado' : 'no_existe' }, changed: false };
      }
      // El granel todavía no se agrega: falta el peso o el importe.
      if (hit.unit === 'granel') return { value: { outcome: 'pide_granel', product: toSummary(hit) }, changed: false };

      return { value: null, lineId: this.#addProductTo(tx, ctx, active, hit, clean, source, { qty }) };
    });
    return value ?? { outcome: 'agregado', state: state! };
  }

  /** Un producto elegido a mano o el granel con su peso o importe. */
  addProduct(input: {
    productId: string; source: 'escaner' | 'busqueda' | 'teclado'; qty?: number | undefined; grams?: number | undefined; amountCents?: number | undefined;
  }): TicketState {
    return this.#writeState('venta.cobrar', (tx, ctx) => {
      const active = this.#ensureActive(tx, ctx.actor.id, ctx.at);
      const product = tx.select().from(products).where(eq(products.id, input.productId)).get();
      if (!product) throw new PosError('NO_ENCONTRADO', 'Ese producto no existe.');
      if (!product.active) throw new PosError('CONFLICTO', `«${product.description}» está desactivado.`);
      const code = tx.select({ code: productBarcodes.code }).from(productBarcodes)
        .where(eq(productBarcodes.productId, product.id)).orderBy(asc(productBarcodes.createdAt), asc(productBarcodes.code)).get()?.code ?? null;
      return this.#addProductTo(tx, ctx, active, product, code, input.source, input);
    });
  }

  /** Artículo común: sin producto y sin movimiento de inventario. */
  addCommon(input: { description: string; priceCents: number; qty: number }): TicketState {
    return this.#writeState('venta.articuloComun', (tx, ctx) => {
      const active = this.#ensureActive(tx, ctx.actor.id, ctx.at);
      this.#assertRoom(active);
      const line = commonLine({ id: randomUUID(), ...input });
      this.#save(tx, ctx, active, [...active.data.lines, line]);
      this.#event(tx, ctx, { type: 'agregado', source: 'comun', ticketId: active.id, ...lineFacts(line), qty: line.qty, amountCents: lineAmountCents(line) });
      return line.id;
    });
  }

  // ---------------------------------------------------------------- cambiar un renglón

  /** «+» y «−», de uno en uno. Restar exige `venta.borrarRenglon`: quita mercancía ya escaneada. */
  setQuantity(lineId: string, delta: 1 | -1): TicketState {
    return this.#writeState(delta > 0 ? 'venta.cobrar' : 'venta.borrarRenglon', (tx, ctx) => {
      const active = this.#ensureActive(tx, ctx.actor.id, ctx.at);
      const before = this.#line(active, lineId);
      const after = withQuantityDelta(before, delta);
      this.#save(tx, ctx, active, active.data.lines.map((l) => (l.id === lineId ? after : l)));
      this.#event(tx, ctx, {
        type: 'cantidad', source: 'teclado', ticketId: active.id, ...lineFacts(after),
        qty: delta, amountCents: lineAmountCents(after) - lineAmountCents(before),
      });
      return lineId;
    });
  }

  removeLine(lineId: string): TicketState {
    return this.#writeState('venta.borrarRenglon', (tx, ctx) => {
      const active = this.#ensureActive(tx, ctx.actor.id, ctx.at);
      const line = this.#line(active, lineId);
      this.#save(tx, ctx, active, active.data.lines.filter((l) => l.id !== lineId));
      this.#event(tx, ctx, {
        type: 'borrado', source: 'teclado', ticketId: active.id, ...lineFacts(line),
        qty: -line.qty, amountCents: -lineAmountCents(line),
      });
      return null;
    });
  }

  /** F11: mayoreo en este renglón, no en todo el ticket. */
  toggleWholesale(lineId: string): TicketState {
    return this.#writeState('venta.mayoreo', (tx, ctx) => {
      const active = this.#ensureActive(tx, ctx.actor.id, ctx.at);
      const before = this.#line(active, lineId);
      const after = toggledPriceMode(before);
      this.#save(tx, ctx, active, active.data.lines.map((l) => (l.id === lineId ? after : l)));
      this.#event(tx, ctx, {
        type: 'mayoreo', source: 'teclado', ticketId: active.id, ...lineFacts(after),
        previousUnitPriceCents: unitPriceCents(before),
        qty: after.qty - before.qty, amountCents: lineAmountCents(after) - lineAmountCents(before),
      });
      return lineId;
    });
  }

  // ---------------------------------------------------------------- varios tickets

  /** F6: deja el ticket pendiente y abre uno nuevo. */
  park(): TicketState {
    return this.#writeState('venta.cobrar', (tx, ctx) => {
      const active = this.#ensureActive(tx, ctx.actor.id, ctx.at);
      if (active.data.lines.length === 0) throw new PosError('VALIDACION', 'El ticket está vacío: no hay nada que dejar pendiente.');
      if (this.#openTickets(tx).length >= MAX_OPEN_TICKETS) {
        throw new PosError('CONFLICTO', `Ya hay ${MAX_OPEN_TICKETS} tickets abiertos. Cobra o elimina alguno.`);
      }
      this.#create(tx, ctx);
      return null;
    });
  }

  /** F5: al ticket indicado, o al siguiente en orden de creación. Un ticket vacío que se deja se descarta. */
  switchTo(ticketId?: string): TicketState {
    return this.#writeState('venta.cobrar', (tx, ctx) => {
      const active = this.#ensureActive(tx, ctx.actor.id, ctx.at);
      const open = this.#openTickets(tx);
      const target = ticketId
        ? open.find((t) => t.id === ticketId)
        : open[(open.findIndex((t) => t.id === active.id) + 1) % open.length];
      if (!target) throw new PosError('NO_ENCONTRADO', 'Ese ticket ya no está abierto.');
      if (target.id === active.id) throw new PosError('CONFLICTO', 'No hay otro ticket abierto.');
      this.#setActive(tx, ctx.at, target.id);
      if (active.data.lines.length === 0) tx.delete(drafts).where(eq(drafts.id, active.id)).run();
      return null;
    });
  }

  /** Elimina el ticket activo sin cobrar. Un ticket vacío se descarta sin permiso ni evento. */
  deleteActive(): TicketState {
    const actor = this.#actor();
    // Se mira antes de la transacción porque auditar el rechazo abre otra.
    const current = this.#openTickets(this.db).find((t) => t.id === this.#activeId(this.db));
    if (current && current.data.lines.length > 0) this.#require(actor, 'venta.eliminarTicket');
    return this.#writeState(null, (tx, ctx) => {
      const active = this.#ensureActive(tx, ctx.actor.id, ctx.at);
      this.deleteOpenIn(tx, ctx, active, 'teclado');
      return null;
    });
  }

  /**
   * Elimina un ticket abierto (no cobrado), activo o no, con un evento `ticket_eliminado` por renglón (la pantalla de la
   * C2 necesita cantidad e importe de cada uno). Si era el activo, pasa a ser activo el último que queda; si no queda
   * ninguno, se abre uno vacío. Lo usan `deleteActive` y el comando `comanda.cancelar` del celular, dentro de SU transacción.
   */
  deleteOpenIn(tx: Tx, ctx: TicketCtx, ticket: OpenTicket, source: TicketSource): void {
    for (const line of ticket.data.lines) {
      this.#event(tx, ctx, {
        type: 'ticket_eliminado', source, ticketId: ticket.id, ...lineFacts(line),
        qty: -line.qty, amountCents: -lineAmountCents(line),
      });
    }
    const wasActive = this.#activeId(tx) === ticket.id;
    tx.delete(drafts).where(eq(drafts.id, ticket.id)).run();
    if (!wasActive) return;
    const rest = this.#openTickets(tx);
    if (rest.length > 0) this.#setActive(tx, ctx.at, rest[rest.length - 1]!.id);
    else this.#ensureActive(tx, ctx.actor.id, ctx.at); // siempre queda uno abierto, vacío
  }

  /**
   * Una comanda del celular (E4): un ticket PENDIENTE nuevo con su propio id (el del comando), sin cambiar el activo.
   * Todo o nada: si un producto no existe, está desactivado o es de otra unidad, o si no caben más tickets o renglones,
   * lanza y la transacción de quien llama se deshace. Cada renglón deja su evento `agregado` con fuente `celular` y el
   * operador del celular. Precios y existencias salen de la base, no del celular.
   */
  createComandaIn(
    tx: Tx, ctx: TicketCtx,
    input: { ticketId: string; lines: readonly { productId: string; qty?: number | undefined; grams?: number | undefined }[]; origin: TicketOrigin },
  ): { number: number; lineCount: number } {
    // Siempre hay un ticket activo (puede estar vacío): la comanda nunca lo reemplaza.
    this.#ensureActive(tx, ctx.actor.id, ctx.at);
    const open = this.#openTickets(tx);
    if (open.length >= MAX_OPEN_TICKETS) {
      throw new PosError('CONFLICTO', `La caja ya tiene ${MAX_OPEN_TICKETS} tickets abiertos. Cobra o elimina alguno.`);
    }
    if (open.some((t) => t.id === input.ticketId)) throw new PosError('CONFLICTO', 'Esa comanda ya existe.');

    let ticket = this.#createRow(tx, ctx.actor.id, ctx.at, open, { id: input.ticketId, activate: false, origin: input.origin });
    for (const line of input.lines) {
      const product = tx.select().from(products).where(eq(products.id, line.productId)).get();
      if (!product) throw new PosError('NO_ENCONTRADO', 'Un producto de la comanda ya no existe.');
      if (!product.active) throw new PosError('CONFLICTO', `«${product.description}» está desactivado.`);
      if (product.unit === 'granel' && line.grams === undefined) throw new PosError('VALIDACION', `«${product.description}» se vende por peso, no por piezas.`);
      if (product.unit === 'pieza' && line.qty === undefined) throw new PosError('VALIDACION', `«${product.description}» se vende por pieza, no por peso.`);
      const code = tx.select({ code: productBarcodes.code }).from(productBarcodes)
        .where(eq(productBarcodes.productId, product.id)).orderBy(asc(productBarcodes.createdAt), asc(productBarcodes.code)).get()?.code ?? null;
      this.#addProductTo(tx, ctx, ticket, product, code, 'celular', line);
      ticket = this.openTicket(tx, input.ticketId)!;
    }
    return { number: ticket.data.number, lineCount: ticket.data.lines.length };
  }

  // ---------------------------------------------------------------- intención → transacción → evento

  /** Variante que devuelve el estado completo. `fn` devuelve el renglón a seleccionar (o null). */
  #writeState(permission: Permission | null, fn: (tx: Tx, ctx: TicketCtx) => string | null): TicketState {
    return this.#write<null>(permission, (tx, ctx) => ({ value: null, lineId: fn(tx, ctx) })).state!;
  }

  /**
   * Toda intención de escritura pasa por aquí: sesión, permiso y caja abierta; una sola transacción; y recién
   * entonces el aviso a la ventana. Si algo falla adentro, no queda ni el cambio ni su evento.
   * `changed: false` es para lo que deja evento pero no cambia el ticket (código no encontrado): no se emite.
   */
  #write<V>(
    permission: Permission | null,
    fn: (tx: Tx, ctx: TicketCtx) => { value: V; lineId?: string | null; changed?: boolean },
  ): { value: V; state: TicketState | null } {
    const actor = this.#actor();
    if (permission) this.#require(actor, permission);
    if (!this.cash.isOpen()) throw new PosError('CONFLICTO', 'Abre la caja antes de vender.');
    const ctx = this.#ctx(actor);

    let result: { value: V; state: TicketState | null };
    try {
      result = this.db.transaction((tx) => {
        const out = fn(tx, ctx);
        const active = this.#activeId(tx);
        const state = out.changed === false || !active ? null : this.#state(tx, active, out.lineId ?? null);
        return { value: out.value, state };
      });
    } catch (err) {
      if (err instanceof TicketRuleError) throw new PosError('VALIDACION', err.message);
      throw err;
    }
    if (result.state) this.emit(result.state);
    return result;
  }

  // ---------------------------------------------------------------- piezas internas

  #actor(): CurrentOperator {
    const actor = this.session.current();
    if (!actor) throw new PosError('SIN_SESION', 'Inicia sesión para continuar.');
    return actor;
  }

  #ctx(actor: CurrentOperator): TicketCtx {
    const at = new Date(this.now());
    return { actor, at: at.toISOString(), date: businessDate(at) };
  }

  #require(actor: CurrentOperator, permission: Permission): void {
    if (can(actor, permission)) return;
    this.audit({ action: 'permiso.denegado', operatorId: actor.id, data: { permiso: permission } });
    throw new PosError('SIN_PERMISO', 'Tu usuario no tiene permiso para hacer esto.');
  }

  #assertRoom(active: OpenTicket): void {
    if (active.data.lines.length >= MAX_LINES) throw new PosError('CONFLICTO', `Un ticket admite hasta ${MAX_LINES} renglones.`);
  }

  #line(active: OpenTicket, lineId: string): TicketLineData {
    const line = active.data.lines.find((l) => l.id === lineId);
    if (!line) throw new PosError('NO_ENCONTRADO', 'Ese renglón ya no está en el ticket.');
    return line;
  }

  /** Agrega un producto del catálogo al ticket activo y deja su evento. Devuelve el id del renglón. */
  #addProductTo(
    tx: Tx, ctx: TicketCtx, active: OpenTicket, product: ProductRow, code: string | null, source: TicketSource,
    opts: { qty?: number | undefined; grams?: number | undefined; amountCents?: number | undefined },
  ): string {
    const base = {
      productId: product.id,
      code,
      description: product.description,
      retailCents: product.priceCents,
      wholesaleCents: product.wholesalePriceCents,
      priceMode: 'menudeo' as const,
    };

    if (product.unit === 'granel') {
      if (opts.qty !== undefined) throw new PosError('VALIDACION', 'El granel se vende por peso o por importe, no por piezas.');
      if ((opts.grams === undefined) === (opts.amountCents === undefined)) {
        throw new PosError('VALIDACION', 'Escribe los kilos o el importe, no los dos.');
      }
      this.#assertRoom(active);
      const id = randomUUID();
      const line = opts.grams !== undefined ? granelByGrams({ id, ...base }, opts.grams) : granelByAmount({ id, ...base }, opts.amountCents!);
      this.#save(tx, ctx, active, [...active.data.lines, line]);
      this.#event(tx, ctx, { type: 'agregado', source, ticketId: active.id, ...lineFacts(line), qty: line.qty, amountCents: lineAmountCents(line) });
      return line.id;
    }

    if (opts.grams !== undefined || opts.amountCents !== undefined) {
      throw new PosError('VALIDACION', 'Este producto se vende por pieza.');
    }
    const qty = opts.qty ?? 1;
    const same = active.data.lines.find((l) => canMerge(l, product.id, 'menudeo'));
    if (same) {
      // Suma al renglón que ya estaba: el precio congelado es el de la primera vez.
      const after = withMorePieces(same, qty);
      this.#save(tx, ctx, active, active.data.lines.map((l) => (l.id === same.id ? after : l)));
      this.#event(tx, ctx, {
        type: 'agregado', source, ticketId: active.id, ...lineFacts(after), code: code ?? after.code,
        qty, amountCents: lineAmountCents(after) - lineAmountCents(same),
      });
      return same.id;
    }
    this.#assertRoom(active);
    const line = pieceLine({ id: randomUUID(), ...base }, qty);
    this.#save(tx, ctx, active, [...active.data.lines, line]);
    this.#event(tx, ctx, { type: 'agregado', source, ticketId: active.id, ...lineFacts(line), qty: line.qty, amountCents: lineAmountCents(line) });
    return line.id;
  }

  /** Cada evento se escribe junto a su fila de `outbox`, dentro de la transacción del cambio. */
  #event(tx: Tx, ctx: TicketCtx, e: EventInput): void {
    const row = tx.insert(ticketEvents).values({
      id: randomUUID(),
      ticketId: e.ticketId,
      lineId: e.lineId,
      businessDate: ctx.date,
      type: e.type,
      source: e.source,
      productId: e.productId,
      description: e.description,
      code: e.code,
      qty: e.qty,
      unitPriceCents: e.unitPriceCents,
      previousUnitPriceCents: e.previousUnitPriceCents ?? null,
      amountCents: e.amountCents,
      operatorId: ctx.actor.id,
      createdAt: ctx.at,
    }).returning().get();
    tx.insert(outbox).values({ entity: 'ticket_events', entityId: row.id, op: 'upsert', payload: row, createdAt: ctx.at }).run();
  }

  // ---------------------------------------------------------------- tickets guardados

  #activeId(q: Q): string | null {
    return q.select({ value: settings.value }).from(settings).where(eq(settings.key, ACTIVE_KEY)).get()?.value ?? null;
  }

  #setActive(tx: Tx, at: string, id: string): void {
    tx.insert(settings).values({ key: ACTIVE_KEY, value: id, updatedAt: at })
      .onConflictDoUpdate({ target: settings.key, set: { value: id, updatedAt: at } }).run();
  }

  /** Todos los tickets abiertos, en orden de creación. */
  #openTickets(q: Q): OpenTicket[] {
    return q.select().from(drafts).all()
      .map((row) => ({ id: row.id, data: StoredTicket.parse(row.data) }))
      .sort((a, b) => a.data.createdAt.localeCompare(b.data.createdAt) || a.data.number - b.data.number);
  }

  /** El ticket activo; si el guardado ya no existe, el primero abierto; si no hay ninguno, uno nuevo. */
  #ensureActive(tx: Tx, operatorId: string, at: string): OpenTicket {
    const open = this.#openTickets(tx);
    const id = this.#activeId(tx);
    const found = open.find((t) => t.id === id) ?? open[0];
    if (found) {
      if (found.id !== id) this.#setActive(tx, at, found.id);
      return found;
    }
    return this.#createRow(tx, operatorId, at, open);
  }

  #create(tx: Tx, ctx: TicketCtx): OpenTicket {
    return this.#createRow(tx, ctx.actor.id, ctx.at, this.#openTickets(tx));
  }

  #createRow(
    tx: Tx, operatorId: string, at: string, open: readonly OpenTicket[],
    opts: { id?: string; activate?: boolean; origin?: TicketOrigin } = {},
  ): OpenTicket {
    const id = opts.id ?? randomUUID();
    const data: StoredTicket = {
      number: Math.max(0, ...open.map((t) => t.data.number)) + 1, createdAt: at, lines: [],
      ...(opts.origin ? { origin: opts.origin } : {}),
    };
    tx.insert(drafts).values({ id, operatorId, data, updatedAt: at }).run();
    if (opts.activate !== false) this.#setActive(tx, at, id);
    return { id, data };
  }

  #save(tx: Tx, ctx: TicketCtx, active: OpenTicket, lines: readonly TicketLineData[]): void {
    const data: StoredTicket = { ...active.data, lines: [...lines] };
    tx.update(drafts).set({ data, operatorId: ctx.actor.id, updatedAt: ctx.at }).where(eq(drafts.id, active.id)).run();
  }

  // ---------------------------------------------------------------- estado para la ventana

  #state(q: Q, activeId: string, lastLineId: string | null): TicketState {
    const open = this.#openTickets(q);
    const active = open.find((t) => t.id === activeId);
    if (!active) throw new PosError('NO_ENCONTRADO', 'El ticket ya no existe.');

    const ids = [...new Set(active.data.lines.flatMap((l) => (l.productId ? [l.productId] : [])))];
    const stock = new Map<string, number>(ids.length
      ? q.select({ id: products.id, stockQty: products.stockQty }).from(products).where(inArray(products.id, ids)).all().map((r) => [r.id, r.stockQty])
      : []);

    const lines: TicketLine[] = active.data.lines.map((l) => ({
      id: l.id,
      productId: l.productId,
      code: l.code,
      description: l.description,
      unit: l.unit,
      priceMode: l.priceMode,
      unitPriceCents: unitPriceCents(l),
      hasWholesale: l.productId !== null && l.wholesaleCents !== null,
      qty: l.qty,
      amountCents: lineAmountCents(l),
      discountCents: l.discountCents,
      stockQty: l.productId ? (stock.get(l.productId) ?? null) : null,
    }));
    const view: TicketView = {
      id: active.id, number: active.data.number, lines, totalCents: ticketTotal(active.data.lines), note: active.data.origin?.note ?? null,
    };
    const tickets: TicketSummary[] = open.map((t) => ({
      id: t.id, number: t.data.number, lineCount: t.data.lines.length, totalCents: ticketTotal(t.data.lines),
      fromMobile: t.data.origin?.operatorName ?? null,
    }));
    return { tickets, active: view, lastLineId };
  }
}
