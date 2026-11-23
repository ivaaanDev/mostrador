import { describe, expect, it } from 'vitest';
import {
  COMMON_ARTICLES_LABEL, buildCashCut, cashDifference, redactCashCut, withdrawalCheck,
  type CashCutLine, type CashCutSale, type CashMovementView,
} from './cash';

const move = (id: string, type: 'entrada' | 'salida', amountCents: number): CashMovementView => ({
  id, type, amountCents, reason: 'prueba', operatorName: 'Mary', createdAt: '2026-11-24T18:00:00.000Z',
});
const sale = (id: string, totalCents: number, roundingCents = 0, status: 'cobrada' | 'cancelada' = 'cobrada'): CashCutSale => ({
  id, status, totalCents, roundingCents,
});
const line = (saleId: string, departmentId: string | null, amountCents: number, costTotalCents: number | null): CashCutLine => ({
  saleId, departmentId, departmentName: departmentId === null ? null : `Depto ${departmentId}`, amountCents, costTotalCents,
});

describe('buildCashCut', () => {
  it('efectivo esperado = inicial + entradas + ventas (con redondeo) − salidas', () => {
    const cut = buildCashCut({
      openingCents: 50_000,
      movements: [move('a', 'entrada', 10_000), move('b', 'salida', 5_000), move('c', 'salida', 1_000)],
      sales: [sale('s1', 10_000, 0), sale('s2', 2_503, -3), sale('s3', 998, 2)],
      lines: [],
    });
    expect(cut.inflowsCents).toBe(10_000);
    expect(cut.outflowsCents).toBe(6_000);
    expect(cut.cashSalesCents).toBe(10_000 + 2_500 + 1_000);
    expect(cut.roundingCents).toBe(-1);
    expect(cut.salesCount).toBe(3);
    expect(cut.expectedCents).toBe(50_000 + 10_000 + 13_500 - 6_000);
  });

  it('una venta cancelada no cuenta: ni el efectivo, ni la ganancia, ni los departamentos', () => {
    const cut = buildCashCut({
      openingCents: 0,
      movements: [],
      sales: [sale('ok', 1_000), sale('mala', 9_999, 0, 'cancelada')],
      lines: [line('ok', 'd1', 1_000, 400), line('mala', 'd2', 9_999, 1_000)],
    });
    expect(cut.cashSalesCents).toBe(1_000);
    expect(cut.salesCount).toBe(1);
    expect(cut.profitCents).toBe(600);
    expect(cut.salesWithoutCostCents).toBe(0);
    expect(cut.departments).toEqual([{ departmentId: 'd1', name: 'Depto d1', amountCents: 1_000 }]);
  });

  it('ganancia solo de renglones con costo; los sin costo (y los comunes) van aparte', () => {
    const cut = buildCashCut({
      openingCents: 0,
      movements: [],
      sales: [sale('s1', 3_000)],
      lines: [line('s1', 'd1', 1_000, 600), line('s1', 'd1', 500, null), line('s1', null, 1_500, null)],
    });
    expect(cut.profitCents).toBe(400);
    expect(cut.salesWithoutCostCents).toBe(2_000);
  });

  it('ventas por departamento: mayor primero (empate por nombre) y los artículos comunes en su propio renglón, al final', () => {
    const cut = buildCashCut({
      openingCents: 0,
      movements: [],
      sales: [sale('s1', 6_000)],
      lines: [line('s1', null, 5_000, null), line('s1', 'chico', 100, 50), line('s1', 'grande', 500, 200), line('s1', 'chico', 400, 100)],
    });
    // «chico» y «grande» empatan en 500: se ordenan por nombre. Los comunes van al final aunque vendan más.
    expect(cut.departments).toEqual([
      { departmentId: 'chico', name: 'Depto chico', amountCents: 500 },
      { departmentId: 'grande', name: 'Depto grande', amountCents: 500 },
      { departmentId: null, name: COMMON_ARTICLES_LABEL, amountCents: 5_000 },
    ]);
  });

  it('sin nada, el esperado es el efectivo inicial', () => {
    const cut = buildCashCut({ openingCents: 50_000, movements: [], sales: [], lines: [] });
    expect(cut.expectedCents).toBe(50_000);
    expect(cut.profitCents).toBe(0);
    expect(cut.departments).toEqual([]);
  });
});

describe('redactCashCut', () => {
  const full = buildCashCut({
    openingCents: 100,
    movements: [],
    sales: [sale('s1', 1_000)],
    lines: [line('s1', 'd1', 1_000, 400)],
  });

  it('sin reportes.ver quita ganancia, ventas sin costo y departamentos, y deja el efectivo', () => {
    const cut = redactCashCut(full, false);
    expect(cut.departments).toBeNull();
    expect(cut.profitCents).toBeNull();
    expect(cut.salesWithoutCostCents).toBeNull();
    expect(cut.expectedCents).toBe(full.expectedCents);
    expect(cut.cashSalesCents).toBe(1_000);
  });

  it('con reportes.ver lo deja completo', () => {
    expect(redactCashCut(full, true)).toBe(full);
  });
});

describe('withdrawalCheck y diferencia', () => {
  it('una salida mayor que lo esperado se rechaza con un mensaje claro', () => {
    expect(withdrawalCheck(10_000, 10_000)).toBeNull();
    expect(withdrawalCheck(10_000, 10_001)).toMatch(/No hay tanto efectivo en caja.*\$100\.00.*\$100\.01/);
  });

  it('la diferencia es contado − esperado', () => {
    expect(cashDifference(9_000, 10_000)).toBe(-1_000);
    expect(cashDifference(10_500, 10_000)).toBe(500);
    expect(cashDifference(10_000, 10_000)).toBe(0);
  });
});
