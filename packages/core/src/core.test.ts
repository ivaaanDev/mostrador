import { describe, expect, it } from 'vitest';
import {
  ScanDetector, businessDate, calibrateMaxGap, can, compareCash, defaultCashierPermissions, expectedCash,
  gramsForAmount, lineAmount, parseKilos, parsePesos, sanitizeCashierPermissions,
} from './index';

describe('dinero', () => {
  it('convierte texto a centavos', () => {
    expect(parsePesos('45')).toBe(4500);
    expect(parsePesos('45.5')).toBe(4550);
    expect(parsePesos('45,50')).toBe(4550);
    expect(parsePesos('$1,200.00')).toBe(120000);
    expect(parsePesos('.5')).toBe(50);
  });

  it('rechaza lo que no es un importe', () => {
    for (const bad of ['', '.', 'abc', '-5', '1.234', '1.2.3']) expect(parsePesos(bad)).toBeNull();
  });
});

describe('cantidades', () => {
  it('calcula partidas por pieza y por kilo', () => {
    expect(lineAmount('pz', 2100, 3)).toBe(6300);
    expect(lineAmount('kg', 16800, 250)).toBe(4200); // ¼ kg de jamón a $168
    expect(lineAmount('kg', 16800, 119)).toBe(1999); // redondeo una sola vez
  });

  it('no acepta cantidades no enteras o negativas', () => {
    expect(() => lineAmount('pz', 100, 0)).toThrow();
    expect(() => lineAmount('kg', 100, 1.5)).toThrow();
  });

  it('convierte kilos a gramos e importe a gramos', () => {
    expect(parseKilos('0.25')).toBe(250);
    expect(parseKilos('1,5')).toBe(1500);
    expect(parseKilos('.125')).toBe(125);
    expect(parseKilos('1.2345')).toBeNull();
    expect(gramsForAmount(16800, 2000)).toBe(119);
  });
});

describe('permisos', () => {
  const cajero = { role: 'cajero' as const, permissions: ['caja.gasto', 'inventario.editar'] };

  it('el admin puede todo', () => {
    expect(can({ role: 'admin', permissions: [] }, 'inventario.editar')).toBe(true);
  });

  it('un cajero solo tiene lo que se le activó', () => {
    expect(can(cajero, 'venta.cobrar')).toBe(true); // siempre
    expect(can(cajero, 'caja.gasto')).toBe(true); // activado
    expect(can(cajero, 'venta.cancelar')).toBe(false); // no activado
  });

  it('un cajero nunca toca el inventario, aunque la lista diga lo contrario', () => {
    expect(can(cajero, 'inventario.editar')).toBe(false);
    expect(sanitizeCashierPermissions(['inventario.editar', 'caja.gasto', 'x', 'caja.gasto'])).toEqual(['caja.gasto']);
  });

  it('los permisos por omisión de un cajero son otorgables', () => {
    const defaults = defaultCashierPermissions();
    expect(defaults).toContain('venta.mayoreo');
    expect(sanitizeCashierPermissions(defaults)).toEqual(defaults);
  });
});

describe('caja', () => {
  it('calcula lo esperado y la diferencia', () => {
    const expected = expectedCash({
      opening: 50000, cashSales: 380000, cashRefunds: 2000, inflows: 0, expenses: 47400, withdrawals: 200000,
    });
    expect(expected).toBe(180600);
    expect(compareCash(180600, expected)).toEqual({ kind: 'cuadra' });
    expect(compareCash(178600, expected)).toEqual({ kind: 'faltante', amount: 2000 });
    expect(compareCash(181100, expected)).toEqual({ kind: 'sobrante', amount: 500 });
  });
});

describe('fecha de negocio', () => {
  it('usa la hora de la tienda, no UTC', () => {
    // 2 de octubre 23:30 en Ciudad de México = 3 de octubre 05:30 UTC
    expect(businessDate(new Date('2026-10-03T05:30:00Z'))).toBe('2026-10-02');
  });
});

describe('detector de escáner', () => {
  const type = (d: ScanDetector, text: string, start: number, gap: number) => {
    let t = start;
    const steps = [...text].map((ch) => {
      t += gap;
      return d.key(ch, t);
    });
    return { steps, t };
  };

  it('reconoce una lectura rápida terminada en Enter', () => {
    const d = new ScanDetector();
    const { steps, t } = type(d, '7501055300846', 1000, 8);
    expect(steps[0]).toEqual({ type: 'start' });
    expect(d.key('Enter', t + 8)).toMatchObject({ type: 'scan', code: '7501055300846' });
  });

  it('no confunde a una persona tecleando', () => {
    const d = new ScanDetector();
    const { t } = type(d, '7501', 1000, 180);
    expect(d.key('Enter', t + 200)).toEqual({ type: 'enter' });
  });

  it('ignora Shift en medio de la lectura', () => {
    const d = new ScanDetector();
    d.key('A', 1000);
    d.key('Shift', 1004);
    d.key('B', 1008);
    d.key('C', 1016);
    d.key('1', 1024);
    expect(d.key('Enter', 1030)).toMatchObject({ type: 'scan', code: 'ABC1' });
  });

  it('descarta códigos demasiado cortos y teclas sostenidas', () => {
    const d = new ScanDetector();
    const { t } = type(d, '12', 1000, 5);
    expect(d.key('Enter', t + 5)).toEqual({ type: 'enter' });
    d.key('5', 2000);
    expect(d.key('5', 2030, true)).toEqual({ type: 'ignore' });
  });

  it('acepta Tab como terminador si el escáner así se configuró', () => {
    const d = new ScanDetector({ terminators: ['Tab'] });
    const { t } = type(d, '0012345', 1000, 6);
    expect(d.key('Tab', t + 6)).toMatchObject({ type: 'scan', code: '0012345' });
  });

  it('calibra el umbral con una lectura de prueba', () => {
    expect(calibrateMaxGap(8)).toBe(25);
    expect(calibrateMaxGap(20)).toBe(50);
    expect(calibrateMaxGap(60)).toBe(80);
  });
});
