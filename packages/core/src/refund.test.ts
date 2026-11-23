import { describe, expect, it } from 'vitest';
import { NOTHING_REFUNDED, refundLineAmounts, remainingQty, type RefundableLine, type RefundedSoFar } from './refund';

const piece = (qty: number, unitPriceCents: number, costTotalCents: number | null = null): RefundableLine => ({
  unit: 'pieza', qty, unitPriceCents, amountCents: qty * unitPriceCents, costTotalCents,
});
// 1 kg 000 g a $33.33/kg por importe: el importe del renglón es lo tecleado, los gramos se derivan.
const granel = (grams: number, amountCents: number, costTotalCents: number | null = null): RefundableLine => ({
  unit: 'granel', qty: grams, unitPriceCents: 0, amountCents, costTotalCents,
});
const add = (a: RefundedSoFar, qty: number, r: { amountCents: number; costTotalCents: number | null }): RefundedSoFar => ({
  qty: a.qty + qty, amountCents: a.amountCents + r.amountCents, costTotalCents: a.costTotalCents + (r.costTotalCents ?? 0),
});

describe('refundLineAmounts', () => {
  it('pieza: cantidad × precio congelado; lo que queda baja', () => {
    const line = piece(5, 1_850, 1_000);
    const r = refundLineAmounts(line, NOTHING_REFUNDED, 2);
    expect(r).toEqual({ amountCents: 3_700, costTotalCents: 400 }); // costo total del renglón (5 pz) = 1_000
    expect(remainingQty(line, add(NOTHING_REFUNDED, 2, r))).toBe(3);
  });

  it('el último reembolso de un renglón toma el resto exacto: la suma es el importe del renglón, sin centavos sueltos', () => {
    // 3 piezas con descuento ya incluido en el importe: 1_000 no se reparte parejo entre 3.
    const line: RefundableLine = { unit: 'pieza', qty: 3, unitPriceCents: 334, amountCents: 1_000, costTotalCents: 700 };
    let done = NOTHING_REFUNDED;
    let total = 0;
    let cost = 0;
    for (let i = 0; i < 3; i += 1) {
      const r = refundLineAmounts(line, done, 1);
      total += r.amountCents;
      cost += r.costTotalCents ?? 0;
      done = add(done, 1, r);
    }
    expect(total).toBe(1_000);
    expect(cost).toBe(700);
    expect(remainingQty(line, done)).toBe(0);
  });

  it('granel: proporcional con round(importe × gramos devueltos / gramos vendidos), y el resto exacto en el último', () => {
    const line = granel(750, 2_000, 1_001); // $20.00 por 750 g
    const first = refundLineAmounts(line, NOTHING_REFUNDED, 250);
    expect(first.amountCents).toBe(Math.round((2_000 * 250) / 750)); // 667
    expect(first.costTotalCents).toBe(Math.round((1_001 * 250) / 750)); // 334
    const second = refundLineAmounts(line, add(NOTHING_REFUNDED, 250, first), 250);
    expect(second.amountCents).toBe(667);
    const last = refundLineAmounts(line, add(add(NOTHING_REFUNDED, 250, first), 250, second), 250);
    expect(last.amountCents).toBe(2_000 - 667 - 667); // 666: el resto exacto
    expect(first.amountCents + second.amountCents + last.amountCents).toBe(2_000);
    expect(first.costTotalCents! + second.costTotalCents! + last.costTotalCents!).toBe(1_001);
  });

  it('sin costo congelado, el costo del reembolso es nulo', () => {
    expect(refundLineAmounts(piece(2, 500), NOTHING_REFUNDED, 1).costTotalCents).toBeNull();
  });

  it('rechaza cero, negativos, decimales y más de lo que queda', () => {
    const line = piece(3, 100);
    expect(() => refundLineAmounts(line, NOTHING_REFUNDED, 0)).toThrow();
    expect(() => refundLineAmounts(line, NOTHING_REFUNDED, -1)).toThrow();
    expect(() => refundLineAmounts(line, NOTHING_REFUNDED, 1.5)).toThrow();
    expect(() => refundLineAmounts(line, NOTHING_REFUNDED, 4)).toThrow(/más de lo que se vendió/);
    expect(() => refundLineAmounts(line, { qty: 2, amountCents: 200, costTotalCents: 0 }, 2)).toThrow();
  });

  it('nunca pasa del importe del renglón, aunque el redondeo empuje', () => {
    const line = granel(3, 2); // $0.02 en 3 g: round(2×1/3)=1 cada vez
    let done = NOTHING_REFUNDED;
    let sum = 0;
    for (let i = 0; i < 3; i += 1) {
      const r = refundLineAmounts(line, done, 1);
      sum += r.amountCents;
      done = add(done, 1, r);
    }
    expect(sum).toBe(2);
  });
});
