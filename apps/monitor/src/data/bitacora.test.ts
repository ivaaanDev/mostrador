import { buildBitacoraReport, type BitacoraEvent } from '@pos/core';
import { describe, expect, it } from 'vitest';
import { loadBitacora } from './bitacora';
import { emptyData, fakeSource } from './fake-source';
import type { TicketEventRow } from './types';

const NOW = Date.parse('2026-11-25T20:00:00Z'); // 14:00 en México: «hoy» = 2026-11-25
const P_GRANEL = 'e0000000-0000-0000-0000-000000000002';

const ev = (id: string, ticket: string, type: TicketEventRow['type'], qty: number, amount: number, extra: Partial<TicketEventRow> = {}): TicketEventRow => ({
  id, ticket_id: ticket, line_id: `line-${id}`, business_date: '2026-11-25', type, product_id: null, description: `Producto ${id}`, code: '111', qty,
  unit_price_cents: 1000, previous_unit_price_cents: null, amount_cents: amount, operator_id: 'u1', created_at: `2026-11-25T15:0${id}:00Z`, ...extra,
});

function world() {
  const d = emptyData();
  d.users = [{ id: 'u1', name: 'Rosa' }, { id: 'u2', name: 'Luis' }];
  d.products = [{ id: P_GRANEL, description: 'Jamón', department_id: 'd', unit: 'granel', price_cents: 18000, wholesale_price_cents: null, active: true, barcodes: [] }];
  d.events = [
    ev('1', 't1', 'agregado', 1, 1000),
    ev('2', 't1', 'borrado', -1, -1000),
    ev('3', 't2', 'agregado', 250, 4500, { product_id: P_GRANEL, operator_id: 'u2' }),
    ev('4', 't2', 'ticket_eliminado', -250, -4500, { product_id: P_GRANEL, operator_id: 'u2' }),
    ev('5', 't3', 'mayoreo', 0, -200, { previous_unit_price_cents: 1000, unit_price_cents: 800 }),
    ev('6', 't4', 'no_encontrado', 0, 0, { code: '999' }),
    ev('7', 't5', 'agregado', 1, 1000, { business_date: '2026-11-24', created_at: '2026-11-24T15:00:00Z' }),
  ];
  d.openEvents = [ev('5', 't3', 'mayoreo', 0, -200, { previous_unit_price_cents: 1000, unit_price_cents: 800 }), ev('8', 't6', 'agregado', 1, 700, { business_date: '2026-11-24', created_at: '2026-11-24T16:00:00Z' })];
  return d;
}

const asEvents = (rows: TicketEventRow[], granel: Set<string> = new Set()): BitacoraEvent[] =>
  rows.map((r) => ({
    id: r.id, ticketId: r.ticket_id, lineId: r.line_id, businessDate: r.business_date, type: r.type, description: r.description, code: r.code,
    qty: r.qty, unitPriceCents: r.unit_price_cents, previousUnitPriceCents: r.previous_unit_price_cents, amountCents: r.amount_cents,
    operatorId: r.operator_id, operatorName: r.operator_id === 'u1' ? 'Rosa' : 'Luis', createdAt: r.created_at,
    unit: r.product_id && granel.has(r.product_id) ? 'granel' : 'pieza',
  }));

describe('bitácora del celular = bitácora de la caja', () => {
  it('hoy: el mismo reporte que buildBitacoraReport con los mismos eventos, incluido un abierto de ayer', async () => {
    const d = world();
    const got = await loadBitacora(fakeSource(d), '2026-11-25', NOW);
    const want = buildBitacoraReport({
      date: '2026-11-25', today: '2026-11-25', operatorId: null,
      dayEvents: asEvents(d.events.filter((e) => e.business_date === '2026-11-25'), new Set([P_GRANEL])),
      openEvents: asEvents(d.openEvents, new Set([P_GRANEL])),
    });
    expect(got).toEqual(want);
    expect(got.dayTotal.amountCents).toBe(5500);
    expect(got.rows.find((r) => r.description === 'Producto 4')?.unit).toBe('granel');
    expect(got.notFound.count).toBe(1);
    expect(got.openTickets.map((t) => t.operatorName)).toContain('Rosa');
  });

  it('un día anterior no pide tickets abiertos', async () => {
    const got = await loadBitacora(fakeSource(world()), '2026-11-24', NOW);
    expect(got.openTickets).toEqual([]);
  });
});
