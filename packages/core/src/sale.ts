// Cobro en efectivo. Funciones puras: dinero en centavos, siempre enteros.
//
// PENDIENTE de la clienta: el redondeo. Hoy no se redondea nada (`roundingCents = 0`). Cuando responda, el cambio
// vive SOLO en `amountDueCents`; la tabla `sales` ya guarda `rounding_cents` y sus CHECK ya lo contemplan.

import type { Cents } from './money';
import { lineAmount } from './quantity';
import type { TicketUnit } from './ticket';

export interface AmountDue {
  /** Ajuste por redondeo, con signo: lo que se suma al total para saber cuánto se debe. Hoy siempre 0. */
  readonly roundingCents: Cents;
  /** Lo que el cliente debe pagar: total + redondeo. */
  readonly dueCents: Cents;
}

/** Regla de redondeo aislada. Hoy: sin redondeo. */
export function amountDueCents(totalCents: Cents): AmountDue {
  const roundingCents = 0;
  return { roundingCents, dueCents: totalCents + roundingCents };
}

/** ¿Alcanza lo que pagó? */
export const canPay = (dueCents: Cents, paidCents: Cents): boolean =>
  Number.isSafeInteger(paidCents) && paidCents >= dueCents;

/** Cambio exacto, en centavos. Si no alcanza, es un error de quien llama: se revisa antes con `canPay`. */
export function changeCents(dueCents: Cents, paidCents: Cents): Cents {
  if (!canPay(dueCents, paidCents)) throw new RangeError('Lo pagado no alcanza para cubrir el total.');
  return paidCents - dueCents;
}

/**
 * Costo total del renglón: el mismo redondeo que el importe (`lineAmount`). En pieza, costo × piezas; en granel,
 * costo por kilo × gramos / 1000 (por kilos o por importe: `qty` ya son los gramos). Nulo si el producto no tiene costo.
 */
export function lineCostCents(line: { readonly unit: TicketUnit; readonly qty: number }, costCents: Cents | null): Cents | null {
  if (costCents === null) return null;
  return lineAmount(line.unit === 'granel' ? 'kg' : 'pz', costCents, line.qty);
}
