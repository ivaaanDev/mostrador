// «Escaneado y no cobrado» en el celular: `buildBitacoraReport` de @pos/core sobre `ticket_events` de la nube,
// armando los eventos como los arma `BitacoraService` en la caja.

import { buildBitacoraReport, businessDate, type BitacoraEvent, type BitacoraReport } from '@pos/core';
import { nameOf, uniq, userNameMap } from './names';
import type { MonitorSource } from './source';
import type { TicketEventRow } from './types';

export function toBitacoraEvents(
  rows: readonly TicketEventRow[],
  names: ReadonlyMap<string, string>,
  units: ReadonlyMap<string, 'pieza' | 'granel'>,
): BitacoraEvent[] {
  return rows.map((r): BitacoraEvent => ({
    id: r.id, ticketId: r.ticket_id, lineId: r.line_id, businessDate: r.business_date, type: r.type, description: r.description,
    code: r.code, qty: r.qty, unitPriceCents: r.unit_price_cents, previousUnitPriceCents: r.previous_unit_price_cents,
    amountCents: r.amount_cents, operatorId: r.operator_id, operatorName: nameOf(names, r.operator_id), createdAt: r.created_at,
    unit: r.product_id !== null && units.get(r.product_id) === 'granel' ? 'granel' : 'pieza',
  }));
}

export async function loadBitacora(source: MonitorSource, date: string, now: number, operatorId: string | null = null): Promise<BitacoraReport> {
  const today = businessDate(new Date(now));
  const [dayRows, openRows, names] = await Promise.all([
    source.ticketEventsOfDay(date),
    // Los tickets abiertos solo se piden al consultar hoy, igual que en la caja.
    date === today ? source.openTicketEvents() : Promise.resolve([] as TicketEventRow[]),
    userNameMap(source),
  ]);
  const products = await source.productsByIds(uniq([...dayRows, ...openRows].map((r) => r.product_id)));
  const units = new Map(products.map((p) => [p.id, p.unit]));
  return buildBitacoraReport({
    date, today, operatorId,
    dayEvents: toBitacoraEvents(dayRows, names, units),
    openEvents: toBitacoraEvents(openRows, names, units),
  });
}
