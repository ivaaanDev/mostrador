// Reporte «Escaneado y no cobrado». Funciones puras sobre los eventos de `ticket_events` (solo se agrega, con signo):
// aquí se agrupa y se suma; main solo las lee de la base. La ventana nunca suma nada.
// Lo cobrado no aparece. Los tickets abiertos y los cambios a mayoreo van aparte y NO suman al total de «no cobrado».

export interface BitacoraEvent {
  readonly id: string;
  readonly ticketId: string;
  readonly lineId: string | null;
  readonly businessDate: string;
  readonly type: 'agregado' | 'cantidad' | 'mayoreo' | 'borrado' | 'ticket_eliminado' | 'no_encontrado' | 'cobrado';
  readonly description: string;
  readonly code: string | null;
  /** Con signo. Piezas, o gramos si es granel. */
  readonly qty: number;
  readonly unitPriceCents: number;
  readonly previousUnitPriceCents: number | null;
  /** Con signo. */
  readonly amountCents: number;
  readonly operatorId: string;
  readonly operatorName: string;
  readonly createdAt: string;
  /** 'granel' si el producto se vende por gramos; los artículos comunes son 'pieza'. */
  readonly unit: 'pieza' | 'granel';
}

export type UnpaidKind = 'borrado' | 'cantidad' | 'ticket_eliminado';

export interface UnpaidRow {
  readonly id: string;
  readonly at: string;
  readonly operatorId: string;
  readonly operatorName: string;
  readonly ticketId: string;
  /** «Ticket N»: orden del primer evento del día. */
  readonly ticketLabel: string;
  readonly description: string;
  readonly code: string | null;
  /** Positiva: lo que se quitó. */
  readonly qty: number;
  readonly unit: 'pieza' | 'granel';
  readonly amountCents: number;
  readonly kind: UnpaidKind;
}

export interface UnpaidTotal { readonly count: number; readonly amountCents: number }
export interface OperatorTotal extends UnpaidTotal { readonly operatorId: string; readonly operatorName: string }

export interface NotFoundItem { readonly id: string; readonly at: string; readonly operatorName: string; readonly code: string }

export interface OpenTicketLine {
  readonly lineId: string;
  readonly description: string;
  readonly code: string | null;
  readonly qty: number;
  readonly unit: 'pieza' | 'granel';
  readonly amountCents: number;
}

export interface OpenTicket {
  readonly ticketId: string;
  readonly shortId: string;
  readonly startedAt: string;
  readonly operatorId: string;
  readonly operatorName: string;
  readonly lines: readonly OpenTicketLine[];
  /** Suma de todos sus eventos. */
  readonly totalCents: number;
}

export interface WholesaleChange {
  readonly id: string;
  readonly at: string;
  readonly operatorName: string;
  readonly ticketLabel: string;
  readonly description: string;
  readonly previousCents: number;
  readonly newCents: number;
  /** Diferencia en el importe del renglón (el `amount_cents` del evento, con signo). */
  readonly diffCents: number;
}

export interface BitacoraReport {
  readonly date: string;
  readonly rows: readonly UnpaidRow[];
  readonly totalsByOperator: readonly OperatorTotal[];
  readonly dayTotal: UnpaidTotal;
  readonly notFound: { readonly count: number; readonly items: readonly NotFoundItem[] };
  /** Solo al consultar hoy; vacío en días anteriores. */
  readonly openTickets: readonly OpenTicket[];
  readonly wholesale: { readonly changes: readonly WholesaleChange[]; readonly count: number; readonly diffCents: number };
}

const byTimeThenId = (a: BitacoraEvent, b: BitacoraEvent): number =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * @param dayEvents todos los eventos del día consultado (de todos los usuarios; el filtro de usuario se aplica aquí,
 *                  para que «Ticket N» sea el mismo con cualquier filtro).
 * @param openEvents todos los eventos de los tickets que siguen abiertos (sin `cobrado` ni `ticket_eliminado`), sin importar el día.
 */
export function buildBitacoraReport(input: {
  date: string;
  today: string;
  operatorId: string | null;
  dayEvents: readonly BitacoraEvent[];
  openEvents: readonly BitacoraEvent[];
}): BitacoraReport {
  const { date, today, operatorId } = input;
  const day = [...input.dayEvents].sort(byTimeThenId);
  const mine = (e: BitacoraEvent) => operatorId === null || e.operatorId === operatorId;

  const ticketNumber = new Map<string, number>();
  for (const e of day) if (!ticketNumber.has(e.ticketId)) ticketNumber.set(e.ticketId, ticketNumber.size + 1);
  const label = (ticketId: string) => `Ticket ${ticketNumber.get(ticketId) ?? '?'}`;

  const rows: UnpaidRow[] = [];
  const notFoundItems: NotFoundItem[] = [];
  const changes: WholesaleChange[] = [];
  for (const e of day) {
    if (!mine(e)) continue;
    if (e.type === 'borrado' || e.type === 'ticket_eliminado' || (e.type === 'cantidad' && e.qty < 0)) {
      rows.push({
        id: e.id, at: e.createdAt, operatorId: e.operatorId, operatorName: e.operatorName, ticketId: e.ticketId,
        ticketLabel: label(e.ticketId), description: e.description, code: e.code,
        qty: Math.abs(e.qty), unit: e.unit, amountCents: Math.abs(e.amountCents), kind: e.type,
      });
    } else if (e.type === 'no_encontrado') {
      notFoundItems.push({ id: e.id, at: e.createdAt, operatorName: e.operatorName, code: e.code ?? e.description });
    } else if (e.type === 'mayoreo') {
      changes.push({
        id: e.id, at: e.createdAt, operatorName: e.operatorName, ticketLabel: label(e.ticketId), description: e.description,
        previousCents: e.previousUnitPriceCents ?? 0, newCents: e.unitPriceCents, diffCents: e.amountCents,
      });
    }
  }

  const perOperator = new Map<string, { operatorName: string; count: number; amountCents: number }>();
  let dayCount = 0;
  let dayAmount = 0;
  for (const r of rows) {
    const t = perOperator.get(r.operatorId) ?? { operatorName: r.operatorName, count: 0, amountCents: 0 };
    t.count += 1;
    t.amountCents += r.amountCents;
    perOperator.set(r.operatorId, t);
    dayCount += 1;
    dayAmount += r.amountCents;
  }
  const totalsByOperator = [...perOperator.entries()]
    .map(([id, t]) => ({ operatorId: id, ...t }))
    .sort((a, b) => a.operatorName.localeCompare(b.operatorName, 'es'));

  return {
    date,
    rows,
    totalsByOperator,
    dayTotal: { count: dayCount, amountCents: dayAmount },
    notFound: { count: notFoundItems.length, items: notFoundItems },
    openTickets: date === today ? buildOpenTickets(input.openEvents, operatorId) : [],
    wholesale: { changes, count: changes.length, diffCents: changes.reduce((a, c) => a + c.diffCents, 0) },
  };
}

function buildOpenTickets(events: readonly BitacoraEvent[], operatorId: string | null): OpenTicket[] {
  const byTicket = new Map<string, BitacoraEvent[]>();
  for (const e of [...events].sort(byTimeThenId)) {
    if (e.type === 'no_encontrado') continue;
    const list = byTicket.get(e.ticketId) ?? [];
    list.push(e);
    byTicket.set(e.ticketId, list);
  }
  const out: OpenTicket[] = [];
  for (const [ticketId, list] of byTicket) {
    if (list.some((e) => e.type === 'cobrado' || e.type === 'ticket_eliminado')) continue;
    const first = list[0];
    if (!first || (operatorId !== null && first.operatorId !== operatorId)) continue;
    const lines = new Map<string, { first: BitacoraEvent; qty: number; amountCents: number }>();
    for (const e of list) {
      if (e.lineId === null) continue;
      const l = lines.get(e.lineId) ?? { first: e, qty: 0, amountCents: 0 };
      l.qty += e.qty;
      l.amountCents += e.amountCents;
      lines.set(e.lineId, l);
    }
    const open = [...lines.entries()]
      .filter(([, l]) => l.qty !== 0)
      .map(([lineId, l]) => ({
        lineId, description: l.first.description, code: l.first.code, qty: l.qty, unit: l.first.unit, amountCents: l.amountCents,
      }));
    if (open.length === 0) continue;
    out.push({
      ticketId, shortId: ticketId.slice(0, 6), startedAt: first.createdAt, operatorId: first.operatorId,
      operatorName: first.operatorName, lines: open, totalCents: list.reduce((a, e) => a + e.amountCents, 0),
    });
  }
  return out.sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
}
