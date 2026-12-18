// Cobro en efectivo. main recalcula el total desde el ticket guardado: la ventana solo manda el ticket, el id de la
// venta y lo que pagó el cliente; nunca importes de renglones.
//
// Todo el cobro es UNA transacción: venta, renglones (con precio, modo y costo congelados), movimientos de existencia,
// eventos `cobrado` del ticket, `outbox` y el borrado del borrador. Si algo falla, no queda ninguna de esas cosas y el
// ticket sigue como estaba. El folio se calcula adentro, así que una falla no lo gasta (sin huecos).
//
// Idempotencia: el `saleId` nace al abrir el diálogo de cobro. Repetir `charge` con el mismo id devuelve la venta
// que ya existe, sin escribir ni imprimir de nuevo.
//
// Impresión (F1): se manda DESPUÉS del commit y sin esperarla. Una impresora lenta, apagada o ausente nunca frena ni
// deshace un cobro; si falla, queda en la bitácora y sale el aviso `onPrintFailed`.

import { randomUUID } from 'node:crypto';
import { eq, max } from 'drizzle-orm';
import { amountDueCents, businessDate, can, canPay, changeCents, formatMXN, lineAmountCents, lineCostCents, ticketTotal, unitPriceCents } from '@pos/core';
import type { CurrentOperator, PrintFailure, SaleResult, TicketState } from '@pos/contracts';
import type { Db } from '../db';
import { printFailureText, type Printer } from '../devices/printer';
import { outbox, products, saleLines, sales } from '../db/schema';
import { PosError } from '../errors';
import type { Audit } from './audit';
import type { CashService } from './cash';
import { CASH_CLOSED, CASH_CLOSED_FROM_MOBILE, lastCloseWasFromMobile } from './command-state';
import { loadSaleReceipt } from './receipt';
import { recordMovement } from './stock';
import type { TicketService } from './ticket';

export const PRINTER_NOT_CONFIGURED = 'Impresora no configurada';

export interface ChargeInput {
  readonly ticketId: string;
  readonly saleId: string;
  readonly paidCents: number;
  readonly notes: string | null;
  readonly print: boolean;
}

type SaleRow = typeof sales.$inferSelect;

export class SalesService {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly session: { current(): CurrentOperator | null },
    private readonly cash: Pick<CashService, 'openSessionId'>,
    private readonly tickets: TicketService,
    private readonly printer: Printer,
    private readonly deviceId: () => string | null,
    private readonly emit: (state: TicketState) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** ¿El ajuste «Imprimir al cobrar» está encendido? Apagado, F1 cobra sin imprimir. Lo conecta `createServices`. */
  printOnCharge: () => boolean = () => true;
  /** Se llama si el ticket de un cobro no se pudo imprimir. La venta ya quedó cobrada. */
  onPrintFailed: ((failure: PrintFailure) => void) | null = null;

  async charge(input: ChargeInput): Promise<SaleResult> {
    const actor = this.session.current();
    if (!actor) throw new PosError('SIN_SESION', 'Inicia sesión para continuar.');
    if (!can(actor, 'venta.cobrar')) {
      this.audit({ action: 'permiso.denegado', operatorId: actor.id, data: { permiso: 'venta.cobrar' } });
      throw new PosError('SIN_PERMISO', 'Tu usuario no tiene permiso para hacer esto.');
    }
    const deviceId = this.deviceId();
    if (!deviceId) throw new PosError('CONFLICTO', 'La tienda no está configurada.');

    const at = new Date(this.now());
    const createdAt = at.toISOString();
    const notes = input.notes?.trim() ? input.notes.trim() : null;

    const done = this.db.transaction((tx) => {
      // Misma venta otra vez (doble F2, reintento): se responde la que ya existe.
      const existing = tx.select().from(sales).where(eq(sales.id, input.saleId)).get();
      if (existing) {
        if (existing.ticketId !== input.ticketId) throw new PosError('CONFLICTO', 'Ese identificador de venta ya se usó en otro ticket.');
        return { sale: existing, replayed: true, state: this.tickets.activeState(tx) };
      }

      const cashSessionId = this.cash.openSessionId(tx);
      if (!cashSessionId) throw new PosError('CONFLICTO', lastCloseWasFromMobile(tx) ? CASH_CLOSED_FROM_MOBILE : CASH_CLOSED);

      const ticket = this.tickets.openTicket(tx, input.ticketId);
      if (!ticket) throw new PosError('NO_ENCONTRADO', 'Ese ticket ya no está abierto.');
      if (ticket.data.lines.length === 0) throw new PosError('VALIDACION', 'El ticket está vacío: no hay nada que cobrar.');

      const totalCents = ticketTotal(ticket.data.lines);
      const { roundingCents, dueCents } = amountDueCents(totalCents);
      if (!canPay(dueCents, input.paidCents)) {
        throw new PosError('VALIDACION', `Falta dinero: el cliente debe ${formatMXN(dueCents)}.`);
      }

      const folio = (tx.select({ last: max(sales.folio) }).from(sales).where(eq(sales.deviceId, deviceId)).get()?.last ?? 0) + 1;
      const sale = tx.insert(sales).values({
        id: input.saleId,
        folio,
        deviceId,
        ticketId: ticket.id,
        businessDate: businessDate(at),
        cashSessionId,
        operatorId: actor.id,
        totalCents,
        roundingCents,
        paidCents: input.paidCents,
        changeCents: changeCents(dueCents, input.paidCents),
        notes,
        status: 'cobrada',
        createdAt,
      }).returning().get();
      tx.insert(outbox).values({ entity: 'sales', entityId: sale.id, op: 'upsert', payload: sale, createdAt }).run();

      ticket.data.lines.forEach((line, index) => {
        // El costo se congela ahora, como estaba en el catálogo al cobrar (el precio ya venía congelado del ticket).
        let costCents: number | null = null;
        if (line.productId) {
          const product = tx.select({ costCents: products.costCents }).from(products).where(eq(products.id, line.productId)).get();
          if (!product) throw new PosError('NO_ENCONTRADO', `«${line.description}» ya no existe en el catálogo.`);
          costCents = product.costCents;
        }
        const row = tx.insert(saleLines).values({
          id: randomUUID(),
          saleId: sale.id,
          position: index + 1,
          ticketLineId: line.id,
          productId: line.productId,
          code: line.code,
          description: line.description,
          unit: line.unit,
          priceMode: line.priceMode,
          unitPriceCents: unitPriceCents(line),
          qty: line.qty,
          fixedAmountCents: line.fixedAmountCents,
          discountCents: line.discountCents,
          amountCents: lineAmountCents(line),
          costCents,
          costTotalCents: lineCostCents(line, costCents),
        }).returning().get();
        tx.insert(outbox).values({ entity: 'sale_lines', entityId: row.id, op: 'upsert', payload: row, createdAt }).run();

        // Los artículos comunes no tienen producto: no mueven inventario.
        if (line.productId) {
          recordMovement(tx, {
            productId: line.productId, type: 'venta', qty: -line.qty, costCents,
            operatorId: actor.id, reference: sale.id, at: createdAt,
          });
        }
      });

      this.tickets.closeCharged(tx, { actor, at: createdAt, date: sale.businessDate }, ticket);
      return { sale, replayed: false, state: this.tickets.activeState(tx) };
    });

    if (!done.replayed) this.emit(done.state);
    if (!done.replayed && input.print && this.printer.configured && this.printOnCharge()) void this.#print(actor, done.sale);
    return {
      saleId: done.sale.id,
      folio: done.sale.folio,
      totalCents: done.sale.totalCents,
      roundingCents: done.sale.roundingCents,
      paidCents: done.sale.paidCents,
      changeCents: done.sale.changeCents,
      state: done.state,
    };
  }

  /** Nunca lanza: nadie la espera. Un fallo queda en la bitácora y sale como aviso. */
  async #print(actor: CurrentOperator, sale: SaleRow): Promise<void> {
    try {
      const receipt = loadSaleReceipt(this.db, sale.id, { printedAt: new Date(this.now()).toISOString(), reprint: false });
      if (receipt) await this.printer.printSale(receipt);
    } catch (err) {
      try {
        this.onPrintFailed?.({ saleId: sale.id, folio: sale.folio, message: printFailureText('No se pudo imprimir el ticket.', err) });
        this.audit({ action: 'venta.impresion_fallida', operatorId: actor.id, entity: 'sales', entityId: sale.id, data: { error: String(err) } });
      } catch { /* la app se está cerrando: la venta ya está guardada */ }
    }
  }
}
