import { describe, expect, it } from 'vitest';
import {
  MAX_PIECES, TicketRuleError, canMerge, commonLine, granelByAmount, granelByGrams, lineAmountCents, parseKilos,
  pieceLine, ticketTotal, toggledPriceMode, unitPriceCents, withMorePieces, withQuantityDelta, type NewLineBase,
} from './index';

const base = (patch: Partial<NewLineBase> = {}): NewLineBase => ({
  id: 'l1', productId: 'p1', code: '7501', description: 'Producto', retailCents: 1850, wholesaleCents: 1700, priceMode: 'menudeo', ...patch,
});

describe('pieza', () => {
  it('importe = precio × cantidad, en centavos enteros', () => {
    const line = pieceLine(base(), 3);
    expect(lineAmountCents(line)).toBe(5550);
    expect(unitPriceCents(line)).toBe(1850);
    expect(line.discountCents).toBe(0);
  });

  it('rechaza cantidades que no son enteros positivos ni pasan del máximo', () => {
    for (const qty of [0, -1, 1.5, Number.NaN, MAX_PIECES + 1]) expect(() => pieceLine(base(), qty)).toThrow(TicketRuleError);
  });

  it('«+» y «−» de una en una, sin bajar de 1', () => {
    const line = pieceLine(base(), 1);
    expect(withQuantityDelta(line, 1).qty).toBe(2);
    expect(() => withQuantityDelta(line, -1)).toThrow(/Supr/);
    expect(withQuantityDelta(pieceLine(base(), 5), -1).qty).toBe(4);
    expect(() => withQuantityDelta(pieceLine(base(), MAX_PIECES), 1)).toThrow(TicketRuleError);
  });

  it('suma piezas a un renglón existente', () => {
    expect(withMorePieces(pieceLine(base(), 2), 3).qty).toBe(5);
    expect(() => withMorePieces(pieceLine(base(), MAX_PIECES), 1)).toThrow(TicketRuleError);
  });

  it('solo se suma con el mismo producto y el mismo modo de precio', () => {
    const line = pieceLine(base(), 1);
    expect(canMerge(line, 'p1', 'menudeo')).toBe(true);
    expect(canMerge(line, 'p1', 'mayoreo')).toBe(false);
    expect(canMerge(line, 'p2', 'menudeo')).toBe(false);
    expect(canMerge(granelByGrams(base(), 500), 'p1', 'menudeo')).toBe(false);
    expect(canMerge(commonLine({ id: 'c', description: 'x', priceCents: 100, qty: 1 }), 'p1', 'menudeo')).toBe(false);
  });
});

describe('granel', () => {
  const kg = base({ retailCents: 18000, wholesaleCents: 16000 });

  it('por kilos: 0.750 kg a $180 el kilo = $135.00', () => {
    const grams = parseKilos('0.750');
    expect(grams).toBe(750);
    const line = granelByGrams(kg, grams ?? 0);
    expect(line.qty).toBe(750);
    expect(lineAmountCents(line)).toBe(13500);
  });

  it('por kilos redondea el importe una sola vez', () => {
    // 333 g × 1799 / 1000 = 599.07 → 599; 333 g × 18001 / 1000 = 5994.3 → 5994
    expect(lineAmountCents(granelByGrams(base({ retailCents: 1799 }), 333))).toBe(599);
    expect(lineAmountCents(granelByGrams(base({ retailCents: 18001 }), 333))).toBe(5994);
  });

  it('por importe: el importe es exactamente lo tecleado y los gramos se derivan, enteros', () => {
    const line = granelByAmount(kg, 2000); // $20 a $180/kg → 111.11 g
    expect(line.qty).toBe(111);
    expect(Number.isInteger(line.qty)).toBe(true);
    expect(line.fixedAmountCents).toBe(2000);
    expect(lineAmountCents(line)).toBe(2000);
  });

  it('por importe, varios importes dan siempre ese importe', () => {
    for (const amount of [50, 150, 999, 2050, 12345]) {
      expect(lineAmountCents(granelByAmount(base({ retailCents: 21900 }), amount)), String(amount)).toBe(amount);
    }
  });

  it('rechaza pesos o importes imposibles', () => {
    expect(() => granelByGrams(kg, 0)).toThrow(TicketRuleError);
    expect(() => granelByGrams(kg, 1.5)).toThrow(TicketRuleError);
    expect(() => granelByGrams(kg, 100_001)).toThrow(TicketRuleError);
    expect(() => granelByAmount(kg, 0)).toThrow(TicketRuleError);
    expect(() => granelByAmount(kg, 10.5)).toThrow(TicketRuleError);
    expect(() => granelByAmount(base({ retailCents: 0 }), 500)).toThrow(/precio por kilo/);
    expect(() => granelByAmount(base({ retailCents: 20_000_00 }), 1)).toThrow(/1 gramo/);
  });

  it('«+» y «−» no aplican al granel', () => {
    expect(() => withQuantityDelta(granelByGrams(kg, 500), 1)).toThrow(TicketRuleError);
    expect(() => withMorePieces(granelByGrams(kg, 500), 1)).toThrow(TicketRuleError);
  });
});

describe('mayoreo (por renglón)', () => {
  it('alterna entre los dos precios congelados, de ida y vuelta', () => {
    const line = pieceLine(base(), 4);
    const mayoreo = toggledPriceMode(line);
    expect(mayoreo.priceMode).toBe('mayoreo');
    expect(lineAmountCents(mayoreo)).toBe(6800);
    expect(lineAmountCents(toggledPriceMode(mayoreo))).toBe(7400);
  });

  it('sin precio de mayoreo avisa', () => {
    expect(() => toggledPriceMode(pieceLine(base({ wholesaleCents: null }), 1))).toThrow('Este producto no tiene precio de mayoreo.');
  });

  it('un artículo común no tiene mayoreo', () => {
    expect(() => toggledPriceMode(commonLine({ id: 'c', description: 'Bolsa', priceCents: 300, qty: 1 }))).toThrow(TicketRuleError);
  });

  it('por importe conserva el importe y recalcula los gramos', () => {
    const line = granelByAmount(base({ retailCents: 18000, wholesaleCents: 15000 }), 2000);
    expect(line.qty).toBe(111);
    const mayoreo = toggledPriceMode(line);
    expect(mayoreo.qty).toBe(133); // 2000 × 1000 / 15000 = 133.3
    expect(lineAmountCents(mayoreo)).toBe(2000);
    expect(toggledPriceMode(mayoreo).qty).toBe(111);
  });

  it('un renglón creado en mayoreo sin precio de mayoreo se rechaza', () => {
    expect(() => pieceLine(base({ wholesaleCents: null, priceMode: 'mayoreo' }), 1)).toThrow(TicketRuleError);
  });
});

describe('artículo común', () => {
  it('no tiene producto ni código, y el importe es precio × cantidad', () => {
    const line = commonLine({ id: 'c1', description: '  Bolsa de hielo ', priceCents: 2500, qty: 2 });
    expect(line.productId).toBeNull();
    expect(line.code).toBeNull();
    expect(line.description).toBe('Bolsa de hielo');
    expect(lineAmountCents(line)).toBe(5000);
  });

  it('exige descripción', () => {
    expect(() => commonLine({ id: 'c1', description: '   ', priceCents: 100, qty: 1 })).toThrow(TicketRuleError);
  });
});

describe('total', () => {
  it('suma los importes de todos los renglones', () => {
    const lines = [pieceLine(base(), 2), granelByAmount(base({ id: 'l2', retailCents: 18000 }), 2000), commonLine({ id: 'c', description: 'x', priceCents: 350, qty: 1 })];
    expect(ticketTotal(lines)).toBe(3700 + 2000 + 350);
    expect(ticketTotal([])).toBe(0);
  });
});
