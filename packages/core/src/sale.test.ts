import { describe, expect, it } from 'vitest';
import { amountDueCents, canPay, changeCents, lineCostCents } from './sale';
import { granelByAmount, granelByGrams, pieceLine, type NewLineBase } from './ticket';

describe('cobro', () => {
  it('hoy no hay redondeo: se debe el total', () => {
    expect(amountDueCents(22450)).toEqual({ roundingCents: 0, dueCents: 22450 });
  });

  it('cambio exacto en centavos', () => {
    expect(changeCents(22450, 50000)).toBe(27550);
    expect(changeCents(22450, 22450)).toBe(0);
  });

  it('lo pagado menor a lo que se debe no alcanza ni da cambio', () => {
    expect(canPay(22450, 22449)).toBe(false);
    expect(canPay(22450, 22450)).toBe(true);
    expect(() => changeCents(22450, 22449)).toThrow(RangeError);
  });

  it('un monto que no es entero no alcanza', () => {
    expect(canPay(100, 100.5)).toBe(false);
  });
});

describe('costo del renglón', () => {
  const base = (retailCents: number): NewLineBase => ({
    id: crypto.randomUUID(), productId: crypto.randomUUID(), code: null, description: 'X',
    retailCents, wholesaleCents: null, priceMode: 'menudeo',
  });

  it('pieza: costo × piezas', () => {
    expect(lineCostCents(pieceLine(base(1850), 3), 1200)).toBe(3600);
  });

  it('granel por kilos: costo por kilo × gramos / 1000, con un solo redondeo', () => {
    // 0.750 kg a $100.33 el kilo = 7524.75 → 7525
    expect(lineCostCents(granelByGrams(base(18000), 750), 10033)).toBe(7525);
  });

  it('granel por importe: usa los gramos derivados, no el importe', () => {
    const line = granelByAmount(base(18000), 2000); // $20 a $180/kg = 111 g (111.11 redondeado)
    expect(line.qty).toBe(111);
    expect(lineCostCents(line, 10000)).toBe(1110);
  });

  it('sin costo, nulo', () => {
    expect(lineCostCents(pieceLine(base(1850), 3), null)).toBeNull();
  });
});
