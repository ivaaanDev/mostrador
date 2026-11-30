import { describe, expect, it } from 'vitest';
import { emptyData, fakeSource } from './fake-source';
import { loadSaleDetail, loadSales, loadToday, viewStatus } from './sales';
import type { SaleRow } from './types';

const NOW = Date.parse('2026-11-25T20:00:00Z'); // 14:00 en México
const sale = (id: string, folio: number, total: number, over: Partial<SaleRow> = {}): SaleRow => ({
  id, folio, business_date: '2026-11-25', cash_session_id: 'c', operator_id: 'u1', total_cents: total, rounding_cents: 0, paid_cents: total, change_cents: 0,
  notes: null, status: 'cobrada', created_at: `2026-11-25T15:0${folio}:00Z`, cancelled_at: null, cancel_reason: null, ...over,
});

function world() {
  const d = emptyData();
  d.users = [{ id: 'u1', name: 'Rosa' }];
  d.sales = [
    sale('a', 1, 1000),
    sale('b', 2, 2000, { status: 'cancelada', cancel_reason: 'Error' }),
    sale('c', 3, 3000, { rounding_cents: 50, paid_cents: 3050 }),
    sale('old', 9, 7777, { business_date: '2026-11-24' }),
  ];
  d.refunds = [
    { id: 'r1', sale_id: 'b', kind: 'cancelacion', cash_session_id: 'c', reason: 'Error', amount_cents: 2000, cost_total_cents: null, business_date: '2026-11-25', created_at: '2026-11-25T16:00:00Z' },
    { id: 'r2', sale_id: 'c', kind: 'devolucion', cash_session_id: 'c', reason: 'Roto', amount_cents: 3050, cost_total_cents: null, business_date: '2026-11-25', created_at: '2026-11-25T16:05:00Z' },
  ];
  return d;
}

describe('Hoy', () => {
  it('suma las ventas del día de negocio (todas) y resta los reembolsos', async () => {
    const t = await loadToday(fakeSource(world()), NOW);
    expect(t).toEqual({ date: '2026-11-25', salesCount: 3, salesCents: 6050, refundsCount: 2, refundsCents: 5050, netCents: 1000 });
  });

  it('el día de negocio es el de México: a las 02:00 UTC todavía es el día anterior', async () => {
    const t = await loadToday(fakeSource(world()), Date.parse('2026-11-26T02:00:00Z'));
    expect(t.date).toBe('2026-11-25');
    expect(t.salesCount).toBe(3);
  });
});

describe('Ventas del día', () => {
  it('lista la más reciente primero con su estado: cancelada y devuelta', async () => {
    const list = await loadSales(fakeSource(world()), { date: '2026-11-25' });
    expect(list.map((s) => [s.folio, s.status, s.totalCents])).toEqual([[3, 'devuelta', 3050], [2, 'cancelada', 2000], [1, 'cobrada', 1000]]);
    expect(list[0]?.operatorName).toBe('Rosa');
  });

  it('busca por folio, de cualquier día', async () => {
    expect((await loadSales(fakeSource(world()), { date: '2026-11-25', folio: 9 })).map((s) => s.id)).toEqual(['old']);
  });

  it('«devuelta» exige reembolsar total + redondeo', () => {
    const s = { status: 'cobrada' as const, total_cents: 3000, rounding_cents: 50 };
    expect(viewStatus(s, 3000, 1)).toBe('cobrada');
    expect(viewStatus(s, 3050, 1)).toBe('devuelta');
    expect(viewStatus({ ...s, status: 'cancelada' }, 3050, 1)).toBe('cancelada');
  });

  it('el detalle trae renglones en orden, con el costo en null si la nube lo quitó, y sus reembolsos', async () => {
    const d = world();
    d.lines = [
      { id: 'l2', sale_id: 'c', position: 2, product_id: null, code: null, description: 'B', unit: 'pieza', price_mode: 'menudeo', unit_price_cents: 1000, qty: 1, amount_cents: 1000, cost_cents: null, cost_total_cents: null },
      { id: 'l1', sale_id: 'c', position: 1, product_id: 'p', code: '1', description: 'A', unit: 'pieza', price_mode: 'mayoreo', unit_price_cents: 2000, qty: 1, amount_cents: 2000, cost_cents: null, cost_total_cents: null },
    ];
    const detail = await loadSaleDetail(fakeSource(d), 'c');
    expect(detail?.lines.map((l) => l.id)).toEqual(['l1', 'l2']);
    expect(detail?.lines.every((l) => l.cost_total_cents === null)).toBe(true);
    expect(detail?.refunds).toHaveLength(1);
    expect(detail?.roundingCents).toBe(50);
    expect(await loadSaleDetail(fakeSource(d), 'nope')).toBeNull();
  });
});
