// El corte del celular da lo mismo que `buildCashCut` de la caja con los mismos datos.

import { buildCashCut, redactCashCut } from '@pos/core';
import { describe, expect, it } from 'vitest';
import { loadHistory, loadOpenCut } from './corte';
import { emptyData, fakeSource } from './fake-source';
import type { SaleLineRow } from './types';

const S1 = 'c5000000-0000-0000-0000-000000000001'; // caja abierta
const S0 = 'c5000000-0000-0000-0000-000000000000'; // caja de ayer
const DEP_A = 'd0000000-0000-0000-0000-00000000000a';
const DEP_B = 'd0000000-0000-0000-0000-00000000000b';
const P1 = 'e0000000-0000-0000-0000-000000000001';
const P2 = 'e0000000-0000-0000-0000-000000000002';

const line = (id: string, saleId: string, productId: string | null, amount: number, cost: number | null, extra: Partial<SaleLineRow> = {}): SaleLineRow => ({
  id, sale_id: saleId, position: 1, product_id: productId, code: null, description: 'x', unit: 'pieza', price_mode: 'menudeo',
  unit_price_cents: amount, qty: 1, amount_cents: amount, cost_cents: cost, cost_total_cents: cost, ...extra,
});

function world() {
  const d = emptyData();
  d.users = [{ id: 'u1', name: 'Rosa' }, { id: 'u2', name: 'Luis' }];
  d.departments = [{ id: DEP_A, name: 'Abarrotes' }, { id: DEP_B, name: 'Bebidas' }];
  d.products = [
    { id: P1, description: 'Sabritas', department_id: DEP_A, unit: 'pieza', price_cents: 2000, wholesale_price_cents: null, active: true, barcodes: [] },
    { id: P2, description: 'Jamón', department_id: DEP_B, unit: 'granel', price_cents: 18000, wholesale_price_cents: null, active: true, barcodes: [] },
  ];
  d.sessions = [
    { id: S1, business_date: '2026-11-25', opened_at: '2026-11-25T14:00:00Z', opening_cents: 50000, closed_at: null, counted_cents: null, expected_cents: null, cut_summary: null },
    { id: S0, business_date: '2026-11-24', opened_at: '2026-11-24T14:00:00Z', opening_cents: 10000, closed_at: '2026-11-25T01:00:00Z', counted_cents: 12000, expected_cents: 12000, cut_summary: null },
  ];
  const sale = (id: string, folio: number, total: number, rounding: number, status: 'cobrada' | 'cancelada', session = S1) => ({
    id, folio, business_date: '2026-11-25', cash_session_id: session, operator_id: 'u1', total_cents: total, rounding_cents: rounding,
    paid_cents: total + rounding, change_cents: 0, notes: null, status, created_at: `2026-11-25T15:0${folio}:00Z`, cancelled_at: null, cancel_reason: null,
  });
  d.sales = [
    sale('s1', 1, 4000, 0, 'cobrada'),
    sale('s2', 2, 5400, 50, 'cobrada'), // granel + común, con redondeo forzado
    sale('s3', 3, 2000, 0, 'cancelada'),
    sale('s4', 4, 9000, 0, 'cobrada', S0), // de la caja de ayer
  ];
  d.lines = [
    line('l1', 's1', P1, 4000, 2400, { qty: 2 }),
    line('l2', 's2', P2, 5000, 3000, { unit: 'granel', qty: 278 }),
    line('l3', 's2', null, 400, null), // artículo común
    line('l4', 's3', P1, 2000, 1200),
    line('l5', 's4', P1, 9000, 5400, { qty: 4 }), // de ayer: se devuelve hoy
  ];
  d.refunds = [
    { id: 'r1', sale_id: 's3', kind: 'cancelacion', cash_session_id: S1, reason: 'Error', amount_cents: 2000, cost_total_cents: 1200, business_date: '2026-11-25', created_at: '2026-11-25T16:00:00Z' },
    { id: 'r2', sale_id: 's4', kind: 'devolucion', cash_session_id: S1, reason: 'Roto', amount_cents: 2250, cost_total_cents: 1350, business_date: '2026-11-25', created_at: '2026-11-25T16:10:00Z' },
  ];
  d.refundLines = [
    { id: 'rl1', refund_id: 'r1', sale_line_id: 'l4', qty: 1, amount_cents: 2000, cost_total_cents: 1200 },
    { id: 'rl2', refund_id: 'r2', sale_line_id: 'l5', qty: 1, amount_cents: 2250, cost_total_cents: 1350 },
  ];
  d.movements = [
    { id: 'm1', cash_session_id: S1, type: 'entrada', amount_cents: 1000, reason: 'Cambio', operator_id: 'u2', created_at: '2026-11-25T14:30:00Z' },
    { id: 'm2', cash_session_id: S1, type: 'salida', amount_cents: 300, reason: 'Hielo', operator_id: 'u1', created_at: '2026-11-25T15:30:00Z' },
    { id: 'm3', cash_session_id: S0, type: 'salida', amount_cents: 999, reason: 'Ayer', operator_id: 'u1', created_at: '2026-11-24T20:00:00Z' },
  ];
  return d;
}

/** Lo que la caja arma con los mismos datos (lo escribimos a mano, sin pasar por el adaptador). */
const expectedCut = () => buildCashCut({
  openingCents: 50000,
  movements: [
    { id: 'm1', type: 'entrada', amountCents: 1000, reason: 'Cambio', operatorName: 'Luis', createdAt: '2026-11-25T14:30:00Z' },
    { id: 'm2', type: 'salida', amountCents: 300, reason: 'Hielo', operatorName: 'Rosa', createdAt: '2026-11-25T15:30:00Z' },
  ],
  sales: [
    { id: 's1', status: 'cobrada', totalCents: 4000, roundingCents: 0 },
    { id: 's2', status: 'cobrada', totalCents: 5400, roundingCents: 50 },
    { id: 's3', status: 'cancelada', totalCents: 2000, roundingCents: 0 },
  ],
  lines: [
    { saleId: 's1', departmentId: DEP_A, departmentName: 'Abarrotes', amountCents: 4000, costTotalCents: 2400 },
    { saleId: 's2', departmentId: DEP_B, departmentName: 'Bebidas', amountCents: 5000, costTotalCents: 3000 },
    { saleId: 's2', departmentId: null, departmentName: null, amountCents: 400, costTotalCents: null },
    { saleId: 's3', departmentId: DEP_A, departmentName: 'Abarrotes', amountCents: 2000, costTotalCents: 1200 },
  ],
  refunds: [{ id: 'r1', amountCents: 2000 }, { id: 'r2', amountCents: 2250 }],
  refundLines: [
    { refundId: 'r1', departmentId: DEP_A, departmentName: 'Abarrotes', amountCents: 2000, costTotalCents: 1200 },
    { refundId: 'r2', departmentId: DEP_A, departmentName: 'Abarrotes', amountCents: 2250, costTotalCents: 1350 },
  ],
});

describe('corte del celular = corte de la caja', () => {
  it('con pieza, granel, común, cancelada, reembolso de otra caja y redondeo ≠ 0 da el mismo corte', async () => {
    const view = await loadOpenCut(fakeSource(world()), true);
    expect(view?.cashSessionId).toBe(S1);
    expect(view?.cut).toEqual(expectedCut());
    // 50000 + 1000 + (4000 + 5450 + 2000) − (2000 + 2250) − 300 = 57,900
    expect(view?.cut.expectedCents).toBe(57900);
  });

  it('no cuenta lo de otra caja (ventas, movimientos) y sí el reembolso registrado en esta', async () => {
    const view = await loadOpenCut(fakeSource(world()), true);
    expect(view?.cut.salesCount).toBe(3);
    expect(view?.cut.refundsCount).toBe(2);
    expect(view?.cut.movements.map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('sin reportes.ver: ganancia, ventas sin costo y departamentos en null (igual que redactCashCut)', async () => {
    const view = await loadOpenCut(fakeSource(world()), false);
    expect(view?.cut).toEqual(redactCashCut(expectedCut(), false));
    expect(view?.cut.profitCents).toBeNull();
    expect(view?.cut.departments).toBeNull();
    expect(view?.cut.salesWithoutCostCents).toBeNull();
    expect(view?.cut.expectedCents).toBe(57900);
  });

  it('el departamento es el ACTUAL del producto', async () => {
    const d = world();
    d.products = d.products.map((p) => (p.id === P1 ? { ...p, department_id: DEP_B } : p));
    const view = await loadOpenCut(fakeSource(d), true);
    expect(view?.cut.departments?.find((x) => x.departmentId === DEP_A)).toBeUndefined();
  });

  it('sin caja abierta no hay corte', async () => {
    const d = world();
    d.sessions = d.sessions.filter((s) => s.closed_at !== null);
    expect(await loadOpenCut(fakeSource(d), true)).toBeNull();
  });

  it('con dos cajas abiertas toma la más reciente', async () => {
    const d = world();
    d.sessions.push({ id: 'otra', business_date: '2026-11-26', opened_at: '2026-11-26T14:00:00Z', opening_cents: 100, closed_at: null, counted_cents: null, expected_cents: null, cut_summary: null });
    expect((await loadOpenCut(fakeSource(d), true))?.cashSessionId).toBe('otra');
  });
});

describe('cortes anteriores', () => {
  it('salen de cut_summary, y una foto sin reembolsos se lee con cero', async () => {
    const d = world();
    const photo = { cut: { ...expectedCut(), refundsCents: undefined, refundsCount: undefined }, countedCents: 12000, differenceCents: 0, openTickets: 0 };
    d.sessions[1] = { ...d.sessions[1]!, cut_summary: JSON.parse(JSON.stringify(photo)) };
    const [h] = await loadHistory(fakeSource(d), true);
    expect(h?.cashSessionId).toBe(S0);
    expect(h?.differenceCents).toBe(0);
    expect(h?.cut?.refundsCents).toBe(0);
    expect(h?.cut?.refundsCount).toBe(0);
  });

  it('sin reportes.ver también los redacta aquí', async () => {
    const d = world();
    d.sessions[1] = { ...d.sessions[1]!, cut_summary: { cut: expectedCut(), countedCents: 1, differenceCents: -5, openTickets: 0 } };
    const [h] = await loadHistory(fakeSource(d), false);
    expect(h?.cut?.profitCents).toBeNull();
    expect(h?.cut?.departments).toBeNull();
    expect(h?.differenceCents).toBe(-5);
  });
});
