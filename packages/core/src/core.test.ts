import { describe, expect, it } from 'vitest';
import {
  ALL_PERMISSIONS, PERMISSIONS, ScanDetector, businessDate, calibrateMaxGap, can, compareCash,
  defaultCashierPermissions, expectedCash, gramsForAmount, grantableToCashier, isPasswordScan, lineAmount, parseKilos,
  parsePesos, sanitizeCashierPermissions,
} from './index';
import type { ScanStep } from './index';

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
  const cajero = { role: 'cajero' as const, permissions: ['caja.salida', 'inventario.editar', 'admin.usuarios'] };

  it('el admin puede todo', () => {
    expect(can({ role: 'admin', permissions: [] }, 'inventario.editar')).toBe(true);
  });

  it('un cajero solo tiene lo que se le activó', () => {
    expect(can(cajero, 'venta.cobrar')).toBe(true); // siempre
    expect(can(cajero, 'caja.salida')).toBe(true); // activado
    expect(can(cajero, 'venta.cancelar')).toBe(false); // no activado
  });

  it('un cajero nunca toca el inventario, aunque la lista diga lo contrario', () => {
    expect(can(cajero, 'inventario.editar')).toBe(false);
    expect(sanitizeCashierPermissions(['inventario.editar', 'caja.salida', 'x', 'caja.salida'])).toEqual(['caja.salida']);
  });

  it('inventario, bitácora y administración son «nunca» para un cajero, estén o no en su lista', () => {
    const nunca = ALL_PERMISSIONS.filter((p) => PERMISSIONS[p].cajero === 'nunca');
    expect(nunca).toEqual(expect.arrayContaining([
      'inventario.ver', 'inventario.editar', 'inventario.ajustar', 'inventario.importar',
      'reportes.bitacora', 'admin.usuarios', 'admin.configuracion',
    ]));
    for (const p of nunca) {
      expect(can({ role: 'cajero', permissions: [p] }, p)).toBe(false);
      expect(grantableToCashier()).not.toContain(p);
    }
    expect(sanitizeCashierPermissions(nunca)).toEqual([]);
    expect(can(cajero, 'admin.usuarios')).toBe(false);
  });

  it('las claves viejas ya no existen y se descartan al leer', () => {
    expect(sanitizeCashierPermissions(['caja.gasto', 'caja.retiro', 'caja.verReportes'])).toEqual([]);
  });

  it('un cajero nuevo puede cobrar y abrir caja sin que nadie se lo active', () => {
    const nuevo = { role: 'cajero' as const, permissions: defaultCashierPermissions() };
    expect(can(nuevo, 'venta.cobrar')).toBe(true);
    expect(can(nuevo, 'caja.abrir')).toBe(true);
    expect(can(nuevo, 'caja.salida')).toBe(false);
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

  it('una tecla suelta («+» de una persona) no es ráfaga; dos o más teclas rápidas sí', () => {
    const d = new ScanDetector();
    d.key('+', 1000);
    expect(d.isReading(1000)).toBe(true); // ya está en el buffer del detector…
    expect(d.isBurst(1000)).toBe(false); // …pero una sola tecla no es una lectura
    d.key('7', 1008);
    expect(d.isBurst(1008)).toBe(true);
    expect(d.isBurst(1500)).toBe(false); // y la ráfaga se acaba cuando pasa el tiempo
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

  it('con el umbral calibrado y los primeros caracteres más lentos, sigue siendo una sola lectura', () => {
    const d = new ScanDetector({ maxGapMs: 25 });
    const steps: ScanStep[] = [];
    let t = 1000;
    [...'7501011123588'].forEach((ch, i) => {
      t += i < 3 ? 24 - i : 4; // 24, 23, 22 ms al arrancar y luego 4 ms
      steps.push(d.key(ch, t));
    });
    expect(steps.filter((s) => s.type === 'start')).toHaveLength(1);
    expect(d.key('Enter', t + 4)).toMatchObject({ type: 'scan', code: '7501011123588' });
  });

  it('un tropiezo del sistema a media lectura no la parte (caso del CI)', () => {
    const d = new ScanDetector();
    const first = type(d, '7501', 1000, 4);
    const second = type(d, '011123588', first.t + 60, 4); // pausa de 60 ms tras "7501"
    expect([...first.steps, ...second.steps].filter((s) => s.type === 'start')).toHaveLength(1);
    const step = d.key('Enter', second.t + 4);
    expect(step).toMatchObject({ type: 'scan', code: '7501011123588' });
    // El tropiezo no entra en el promedio de calibración.
    expect((step as { avgGapMs: number }).avgGapMs).toBe(4);
  });

  it('un tropiezo justo antes del Enter tampoco impide reconocer la lectura', () => {
    const d = new ScanDetector();
    const { t } = type(d, '7501011123588', 1000, 4);
    expect(d.key('Enter', t + 100)).toMatchObject({ type: 'scan', code: '7501011123588' });
  });

  it('una persona que escribe y luego escanea: el inicio de la lectura cae en el primer dígito', () => {
    const d = new ScanDetector();
    const typed = type(d, 'Sabritas', 1000, 90);
    const scan = type(d, '7501011123588', typed.t + 90, 4);
    expect(scan.steps[0]).toEqual({ type: 'start' });
    expect(d.key('Enter', scan.t + 4)).toMatchObject({ type: 'scan', code: '7501011123588' });
  });

  it('tropiezo tras solo 2 caracteres: se encadena y el código sale completo', () => {
    const d = new ScanDetector();
    const first = type(d, '75', 1000, 4);
    expect(first.steps[0]).toEqual({ type: 'start' }); // la foto de antes del "7" se toma aquí
    const rest = type(d, '01011123588', first.t + 60, 4);
    // El segundo inicio avisa que sigue a una ráfaga previa: se conserva la foto de antes del "7".
    expect(rest.steps[0]).toEqual({ type: 'start', chained: true });
    expect(d.key('Enter', rest.t + 4)).toMatchObject({ type: 'scan', code: '7501011123588', avgGapMs: 4 });
  });

  it('el tecleo humano lento nunca encadena', () => {
    const d = new ScanDetector();
    const steps = type(d, 'Sabritas', 1000, 90).steps;
    expect(steps.every((s) => s.type === 'start' && s.chained === undefined)).toBe(true);
  });

  it('una sola tecla suelta no encadena, ni pasado maxStallMs', () => {
    const d = new ScanDetector();
    d.key('7', 1000);
    expect(d.key('5', 1100)).toEqual({ type: 'start' }); // la anterior no tuvo intervalo rápido
    const e = new ScanDetector();
    type(e, '75', 1000, 4);
    expect(e.key('0', 1008 + 400)).toEqual({ type: 'start' }); // pasa de 300 ms
  });

  it('encadenar no vuelve código a dos letras rápidas de una persona', () => {
    const d = new ScanDetector();
    const first = type(d, 'ok', 1000, 20);
    const rest = type(d, 'xy', first.t + 150, 20); // otra pareja rápida, encadenada
    expect(rest.steps[0]).toEqual({ type: 'start', chained: true });
    expect(d.key('Enter', rest.t + 10)).toEqual({ type: 'enter' }); // la parte final no llega a minLength
  });

  it('dos letras rápidas de una persona no cuentan: "ok" y Enter 150 ms después es Enter humano', () => {
    const d = new ScanDetector();
    const { t } = type(d, 'ok', 1000, 20);
    expect(d.key('Enter', t + 150)).toEqual({ type: 'enter' });
  });

  it('tres letras rápidas y una pausa de 200 ms cortan la ráfaga', () => {
    const d = new ScanDetector();
    const { t } = type(d, 'abc', 1000, 20);
    expect(d.key('d', t + 200)).toMatchObject({ type: 'start' }); // corta (encadenado: la anterior tuvo intervalos rápidos)
    // Con la ráfaga cortada, un Enter rápido no la completa: "d" es demasiado corto.
    expect(d.key('Enter', t + 210)).toEqual({ type: 'enter' });
  });

  it('un tropiezo con cuatro letras rápidas ya se tolera, pero uno mayor que maxStallMs corta', () => {
    const tolerated = new ScanDetector();
    const a = type(tolerated, 'abcd', 1000, 20);
    expect(tolerated.key('e', a.t + 200)).toEqual({ type: 'char' });

    const cut = new ScanDetector();
    const b = type(cut, 'abcd', 1000, 20);
    expect(cut.key('e', b.t + 500)).toEqual({ type: 'start' });
  });

  it('isReading dura lo que dura el tropiezo tolerado, no más', () => {
    const d = new ScanDetector();
    const { t } = type(d, '7501', 1000, 4);
    expect(d.isReading(t + 100)).toBe(true);
    expect(d.isReading(t + 400)).toBe(false);
    const person = new ScanDetector();
    const p = type(person, 'ab', 1000, 20);
    expect(person.isReading(p.t + 100)).toBe(false);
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

describe('escáner en el campo de contraseña', () => {
  const keys = (text: string, gap: number, enter = true) => {
    const list = [...text].map((key, i) => ({ key, at: i * gap }));
    return enter ? [...list, { key: 'Enter', at: text.length * gap }] : list;
  };

  it('8 caracteres o más, rápidos y con Enter es un escaneo', () => {
    expect(isPasswordScan(keys('7501055300', 5), 40)).toBe(true);
    expect(isPasswordScan(keys('12345678', 5), 40)).toBe(true);
  });

  it('una contraseña de 6 tecleada rápido sí se envía', () => {
    expect(isPasswordScan(keys('abc123', 4), 40)).toBe(false);
    expect(isPasswordScan(keys('1234567', 4), 40)).toBe(false);
  });

  it('un intervalo mayor que maxGapMs, aunque sea uno solo, no es escaneo', () => {
    const slow = keys('7501055300', 5).map((k, i) => (i >= 5 ? { ...k, at: k.at + 60 } : k));
    expect(isPasswordScan(slow, 40)).toBe(false);
  });

  it('el Enter tardío tampoco cuenta, y sin Enter no hay escaneo', () => {
    const late = keys('7501055300', 5);
    late[late.length - 1] = { key: 'Enter', at: 10 * 5 + 200 };
    expect(isPasswordScan(late, 40)).toBe(false);
    expect(isPasswordScan(keys('7501055300', 5, false), 40)).toBe(false);
    expect(isPasswordScan([], 40)).toBe(false);
  });
});
