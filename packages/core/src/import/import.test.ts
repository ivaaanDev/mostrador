import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  EXCEL_MESSAGE, ImportFormatError, NO_DEPARTMENT_ID, SEEDED_DEPARTMENTS, cleanSpaces, decodeLatin1, inferUnit,
  isExcelFile, isScientificCode, mapDepartment, parseDecimalText, parseInventory, parseMoneyToCents, parseTsv, toStoredQty,
} from '../index';

const fixture = (): Uint8Array =>
  new Uint8Array(readFileSync(fileURLToPath(new URL('../../test/fixtures/muestra-inventario.tsv', import.meta.url))));
const tsv = (...lines: string[]) => new Uint8Array(Buffer.from(lines.join('\r\n'), 'latin1'));

describe('números', () => {
  it('precios con $ y comas → centavos enteros', () => {
    expect(parseMoneyToCents('$1,200.50')).toBe(120050);
    expect(parseMoneyToCents('$8.5')).toBe(850);
    expect(parseMoneyToCents('45,50')).toBe(4550);
    expect(parseMoneyToCents('0.285')).toBe(29);
    expect(parseMoneyToCents('')).toBeNull();
    expect(parseMoneyToCents('abc')).toBeNaN();
    expect(parseMoneyToCents('-$3.00')).toBe(-300);
  });
  it('existencias con decimales', () => {
    expect(parseDecimalText('12.5')).toBe(12.5);
    expect(parseDecimalText('1,250')).toBe(1250);
    expect(parseDecimalText('2,5')).toBe(2.5);
    expect(parseDecimalText(' ')).toBeNull();
    expect(toStoredQty('granel', 998.53)).toBe(998530);
    expect(toStoredQty('granel', 2.25)).toBe(2250);
    expect(toStoredQty('pieza', 24)).toBe(24);
  });
  it('espacios y notación científica', () => {
    expect(cleanSpaces('  Sabritas   originales   45 g ')).toBe('Sabritas originales 45 g');
    expect(isScientificCode('7.5010E+12')).toBe(true);
    expect(isScientificCode('7e12')).toBe(true);
    expect(isScientificCode('0075010111')).toBe(false);
    expect(isScientificCode('7501000000011')).toBe(false);
  });
});

describe('archivo', () => {
  it('lee Latin-1 con acentos', () => {
    expect(decodeLatin1(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0xf1]))).toBe('Café ñ');
  });
  it('parseTsv numera los renglones del archivo y se salta los vacíos', () => {
    const rows = parseTsv('a\tb\r\n\r\nc\td\r\n');
    expect(rows).toEqual([{ line: 1, cells: ['a', 'b'] }, { line: 3, cells: ['c', 'd'] }]);
  });
  it('detecta Excel binario y .xlsx', () => {
    expect(isExcelFile(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0]))).toBe(true);
    expect(isExcelFile(new Uint8Array([0x50, 0x4b, 3, 4]))).toBe(true);
    expect(isExcelFile(fixture())).toBe(false);
    expect(() => parseInventory(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).toThrow(EXCEL_MESSAGE);
  });
  it('si faltan encabezados, dice cuáles', () => {
    expect(() => parseInventory(tsv('Codigo\tDescripcion\tPrecio Venta', 'x\ty\t1'))).toThrow(ImportFormatError);
    expect(() => parseInventory(tsv('Codigo\tDescripcion\tPrecio Venta', 'x\ty\t1')))
      .toThrow(/Precio Costo, Precio Mayoreo, Inventario, Inv\. Minimo, Departamento/);
  });
  it('los encabezados no distinguen acentos ni mayúsculas ni el orden', () => {
    const parsed = parseInventory(tsv(
      'DEPARTAMENTO\tdescripción\tcódigo\tprecio venta\tprecio costo\tprecio mayoreo\tinventario\tinv. minimo',
      'otros\tCosa\t123\t5\t3\t\t2\t1',
    ));
    expect(parsed.items[0]).toMatchObject({ description: 'Cosa', code: '123', priceCents: 500, costCents: 300 });
  });
});

describe('departamentos', () => {
  it('cada uno de los 9 nombres tal como vienen en el CSV', () => {
    const asInCsv: Array<[string, string]> = [
      ['abarrotes', 'abarrotes'],
      ['botanas y dulces', 'botanas y dulces'],
      ['limpieza e higiene', 'limpieza e higiene'],
      ['jugos y refresco', 'jugos y refrescos'],
      ['cremeria y lacteos', 'cremeria y lacteos'],
      ['galletas', 'galletas'],
      ['otros', 'otros'],
      ['desechables', 'desechables'],
      ['suavisantes', 'suavizantes'],
    ];
    for (const [csv, key] of asInCsv) {
      expect(mapDepartment(csv), csv).toEqual({ id: SEEDED_DEPARTMENTS.get(key), known: true });
    }
    expect(new Set(asInCsv.map(([, key]) => SEEDED_DEPARTMENTS.get(key))).size).toBe(9);
  });
  it('mayúsculas y acentos no estorban', () => {
    expect(mapDepartment('  CREMERÍA Y Lácteos ').id).toBe(SEEDED_DEPARTMENTS.get('cremeria y lacteos'));
  });
  it('«3», «0», vacío, eliminados y desconocidos → Sin departamento', () => {
    for (const raw of ['3', '0', '8', '9', '', '- Sin Departamento - (Eliminado 23/08/2019)', '} (Eliminado 26/03/2023)', 'Ferretería']) {
      expect(mapDepartment(raw), raw).toEqual({ id: NO_DEPARTMENT_ID, known: false });
    }
  });
});

describe('unidad', () => {
  it('decimales y palabras del nombre', () => {
    expect(inferUnit('Jamón', 12.5)).toEqual({ unit: 'granel', signals: ['decimales'] });
    expect(inferUnit('Frijol granel', 4)).toEqual({ unit: 'granel', signals: ['granel'] });
    // «kg», «kilo» y «/kg» en el nombre ya no cuentan: son envases que se venden por pieza.
    expect(inferUnit('Animalitos Gapsa 5 Kg', 877)).toEqual({ unit: 'pieza', signals: [] });
    expect(inferUnit('Azúcar 1 KG', 4)).toEqual({ unit: 'pieza', signals: [] });
    expect(inferUnit('Queso KILO', null)).toEqual({ unit: 'pieza', signals: [] });
    expect(inferUnit('Chorizo $/kg', 1)).toEqual({ unit: 'pieza', signals: [] });
    expect(inferUnit('Chorizo $/kg', 2.25)).toEqual({ unit: 'granel', signals: ['decimales'] });
    expect(inferUnit('Galletas 170 g', 24)).toEqual({ unit: 'pieza', signals: [] });
    expect(inferUnit('Pila AA', null)).toEqual({ unit: 'pieza', signals: [] });
  });
});

describe('muestra de ~20 renglones', () => {
  const parsed = parseInventory(fixture());
  const byLine = (line: number) => parsed.items.find((i) => i.line === line);

  it('separa productos y errores con su número de renglón', () => {
    expect(parsed.rowCount).toBe(22);
    expect(parsed.errors.map((e) => e.line)).toEqual([18, 19, 22]);
    expect(parsed.errors[0]?.message).toMatch(/descripción/);
    expect(parsed.errors[1]?.message).toMatch(/precio de venta/);
    expect(parsed.errors[2]?.message).toMatch(/Repetido: .* renglón 21/);
    expect(parsed.items).toHaveLength(19);
  });
  it('código como texto, con su cero a la izquierda', () => {
    expect(byLine(3)?.code).toBe('0075010111');
  });
  it('código en notación científica: sin código, con aviso, el producto sí', () => {
    expect(byLine(4)).toMatchObject({ code: null, description: 'Sabritas originales 45 g' });
    expect(byLine(4)?.warnings).toContain('codigoInvalido');
  });
  it('precios con $ y comas', () => {
    expect(byLine(5)).toMatchObject({ priceCents: 120050, costCents: 110000, wholesalePriceCents: 115000 });
  });
  it('avisos: sin costo, precio menor al costo, precio 0, existencia negativa', () => {
    expect(byLine(6)?.warnings).toContain('sinCosto');
    expect(byLine(7)?.warnings).toContain('precioMenorCosto');
    expect(byLine(8)?.warnings).toContain('precioCero');
    expect(byLine(17)?.warnings).toContain('existenciaNegativa');
    expect(byLine(17)?.stockRaw).toBe(-2);
  });
  it('alias de departamento y los eliminados', () => {
    expect(byLine(7)?.departmentId).toBe(SEEDED_DEPARTMENTS.get('jugos y refrescos'));
    expect(byLine(8)?.departmentId).toBe(SEEDED_DEPARTMENTS.get('suavizantes'));
    expect(byLine(15)?.departmentId).toBe(NO_DEPARTMENT_ID);
    expect(byLine(16)?.departmentId).toBe(NO_DEPARTMENT_ID);
  });
  it('granel por decimales o por «granel», y existencia en kilos (el servicio la pasa a gramos)', () => {
    expect(byLine(9)).toMatchObject({ unit: 'granel', unitSignals: ['decimales'], stockRaw: 12.5 });
    expect(byLine(10)?.unitSignals).toEqual(['granel']);
    expect(byLine(11)).toMatchObject({ unit: 'pieza', unitSignals: [] });
    expect(byLine(12)).toMatchObject({ unit: 'pieza', unitSignals: [] });
    expect(byLine(13)).toMatchObject({ unit: 'granel', minRaw: 0.5 });
    expect(byLine(2)?.unit).toBe('pieza');
  });
  it('código repetido en el archivo: se reporta y el segundo producto va sin código', () => {
    expect(parsed.duplicateCodes).toEqual([{ code: '7501000000011', lines: [2, 20] }]);
    expect(byLine(2)?.code).toBe('7501000000011');
    expect(byLine(20)).toMatchObject({ code: null });
    expect(byLine(20)?.warnings).toContain('codigoRepetido');
  });
  it('mismo nombre y departamento sin código: solo entra el primero; existencia vacía → null', () => {
    expect(byLine(21)).toMatchObject({ stockRaw: null, minRaw: 0 });
    expect(byLine(22)).toBeUndefined();
  });
  it('con códigos válidos distintos, el mismo nombre son dos productos', () => {
    const two = parseInventory(tsv(
      'Codigo\tDescripcion\tPrecio Costo\tPrecio Venta\tPrecio Mayoreo\tInventario\tInv. Minimo\tDepartamento',
      '111\tPan\t\t$5\t\t1\t0\totros', '222\tPan\t\t$6\t\t1\t0\totros',
    ));
    expect(two.items).toHaveLength(2);
    expect(two.errors).toHaveLength(0);
  });
  it('un renglón sin código con el mismo nombre que otro con código se salta (en cualquier orden)', () => {
    const head = 'Codigo\tDescripcion\tPrecio Costo\tPrecio Venta\tPrecio Mayoreo\tInventario\tInv. Minimo\tDepartamento';
    for (const rows of [['\tPan\t\t$5\t\t1\t0\totros', '222\tPan\t\t$6\t\t1\t0\totros'], ['222\tPan\t\t$6\t\t1\t0\totros', '\tPan\t\t$5\t\t1\t0\totros']]) {
      const parsed = parseInventory(tsv(head, ...rows));
      expect(parsed.items.map((i) => i.code)).toEqual(['222']);
      expect(parsed.errors).toHaveLength(1);
    }
  });
  it('espacios normalizados y acentos intactos', () => {
    expect(byLine(4)?.description).toBe('Sabritas originales 45 g');
    expect(byLine(9)?.description).toBe('Jamón de pavo');
  });
});
