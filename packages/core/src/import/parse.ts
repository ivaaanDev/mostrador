// Lee el TSV de Abarrotes PDV (Latin-1) y lo convierte en productos listos para revisar. Todo puro: sin disco ni base.
// Columnas fijas: Codigo, Descripcion, Precio Costo, Precio Venta, Precio Mayoreo, Inventario, Inv. Minimo, Departamento.

import { normalizeBarcode, normalizeText } from '../text';
import { mapDepartment } from './departments';
import { hasFraction, parseDecimalText, parseMoneyToCents, toStoredQty } from './numbers';

export const IMPORT_COLUMNS = [
  'Codigo', 'Descripcion', 'Precio Costo', 'Precio Venta', 'Precio Mayoreo', 'Inventario', 'Inv. Minimo', 'Departamento',
] as const;
type Column = (typeof IMPORT_COLUMNS)[number];

export const EXCEL_MESSAGE = 'Este archivo es de Excel. Guárdalo como texto delimitado por tabulaciones y vuelve a intentarlo.';

/** El archivo no se puede leer como inventario (Excel, vacío, faltan columnas). El mensaje ya es para la persona. */
export class ImportFormatError extends Error {
  override readonly name = 'ImportFormatError';
}

export type UnitSignal = 'decimales' | 'granel' | 'kg' | 'kilo' | 'porKg';
export const UNIT_SIGNALS: readonly UnitSignal[] = ['decimales', 'granel', 'kg', 'kilo', 'porKg'];

export type ImportWarningKind =
  | 'sinCosto' | 'precioMenorCosto' | 'precioCero' | 'codigoInvalido' | 'codigoRepetido'
  | 'existenciaNegativa' | 'minimoInvalido' | 'unidadDistinta';

export const WARNING_TEXT: Record<ImportWarningKind, string> = {
  sinCosto: 'Sin costo.',
  precioMenorCosto: 'El precio es menor que el costo.',
  precioCero: 'El precio es 0.',
  codigoInvalido: 'El código viene en notación científica: se importa el producto sin ese código.',
  codigoRepetido: 'El código ya está en otro renglón del archivo: se importa sin ese código.',
  existenciaNegativa: 'Existencia negativa.',
  minimoInvalido: 'El mínimo no es válido: se usa 0.',
  unidadDistinta: 'La unidad del archivo no coincide con la del producto (tiene existencia): se conserva la actual.',
};

export interface ImportItem {
  /** Número de renglón del archivo (el de los encabezados es el 1). */
  readonly line: number;
  readonly description: string;
  /** Código válido, o null. */
  readonly code: string | null;
  readonly departmentId: string;
  readonly costCents: number | null;
  readonly priceCents: number;
  readonly wholesalePriceCents: number | null;
  /** Inferida; ver `inferUnit`. */
  readonly unit: 'pieza' | 'granel';
  readonly unitSignals: readonly UnitSignal[];
  /** Existencia tal como viene (piezas o kilos), o null si la celda está vacía (no cambia la existencia). */
  readonly stockRaw: number | null;
  readonly minRaw: number;
  readonly warnings: readonly ImportWarningKind[];
}

export interface ImportRowError {
  readonly line: number;
  readonly message: string;
  readonly description: string;
}

export interface ParsedInventory {
  readonly items: readonly ImportItem[];
  readonly errors: readonly ImportRowError[];
  /** Renglones con datos (sin contar encabezados ni vacíos). */
  readonly rowCount: number;
  /** Productos con código repetido en el archivo: el código y los renglones donde aparece. */
  readonly duplicateCodes: ReadonlyArray<{ code: string; lines: readonly number[] }>;
}

/** Latin-1: cada byte es un carácter. Abarrotes PDV nunca exporta en UTF-8. (Sin TextDecoder: core no depende de DOM ni de Node.) */
export function decodeLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return out;
}

export function isExcelFile(bytes: Uint8Array): boolean {
  const ole = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  return ole || zip;
}

/** Espacios repetidos o en los lados → uno solo. También quita el espacio duro. */
export const cleanSpaces = (text: string): string => text.replace(/[\s ]+/gu, ' ').trim();

/** «7.5010E+12» → true. Excel destruyó ese código: no se puede recuperar. */
export const isScientificCode = (code: string): boolean => /^[+-]?\d+([.,]\d*)?e[+-]?\d+$/i.test(code.trim());

/** Renglones del TSV, cada uno con su número. Sin manejo de comillas: una « " » en la descripción es una pulgada. */
export function parseTsv(text: string): Array<{ line: number; cells: string[] }> {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const out: Array<{ line: number; cells: string[] }> = [];
  lines.forEach((raw, i) => {
    if (raw.trim() !== '') out.push({ line: i + 1, cells: raw.split('\t') });
  });
  return out;
}

/** Granel por la existencia con decimales, o por una señal en el nombre («granel», « kg», «kilo», «/kg»). */
export function inferUnit(description: string, stockRaw: number | null): { unit: 'pieza' | 'granel'; signals: UnitSignal[] } {
  const text = normalizeText(description);
  const signals: UnitSignal[] = [];
  if (stockRaw !== null && hasFraction(stockRaw)) signals.push('decimales');
  if (text.includes('granel')) signals.push('granel');
  if (text.includes(' kg')) signals.push('kg');
  if (text.includes('kilo')) signals.push('kilo');
  if (text.includes('/kg')) signals.push('porKg');
  return { unit: signals.length > 0 ? 'granel' : 'pieza', signals };
}

/** Los encabezados se comparan sin acentos ni mayúsculas. Devuelve el índice de cada columna. */
function mapHeader(cells: readonly string[]): Record<Column, number> {
  const keys = cells.map((c) => normalizeText(c));
  const found = {} as Record<Column, number>;
  const missing: string[] = [];
  for (const col of IMPORT_COLUMNS) {
    const at = keys.indexOf(normalizeText(col));
    if (at < 0) missing.push(col); else found[col] = at;
  }
  if (missing.length > 0) {
    throw new ImportFormatError(`Faltan columnas en el archivo: ${missing.join(', ')}.`);
  }
  return found;
}

export function parseInventory(bytes: Uint8Array): ParsedInventory {
  if (isExcelFile(bytes)) throw new ImportFormatError(EXCEL_MESSAGE);
  const rows = parseTsv(decodeLatin1(bytes));
  const [header, ...body] = rows;
  if (!header) throw new ImportFormatError('El archivo está vacío.');
  const col = mapHeader(header.cells);

  const items: ImportItem[] = [];
  const errors: ImportRowError[] = [];

  for (const { line, cells } of body) {
    const at = (c: Column) => cleanSpaces(cells[col[c]] ?? '');
    const description = at('Descripcion');
    const fail = (message: string) => errors.push({ line, message, description });

    if (description === '') { fail('Falta la descripción.'); continue; }
    if (description.length > 120) { fail('La descripción tiene más de 120 letras.'); continue; }

    const price = parseMoneyToCents(at('Precio Venta'));
    if (price === null || Number.isNaN(price)) { fail('El precio de venta falta o no es un número.'); continue; }
    if (price < 0) { fail('El precio de venta es negativo.'); continue; }
    const cost = parseMoneyToCents(at('Precio Costo'));
    if (cost !== null && (Number.isNaN(cost) || cost < 0)) { fail('El costo no es un número válido.'); continue; }
    const wholesale = parseMoneyToCents(at('Precio Mayoreo'));
    if (wholesale !== null && (Number.isNaN(wholesale) || wholesale < 0)) { fail('El precio de mayoreo no es un número válido.'); continue; }
    if (price > 10_000_000 || (cost ?? 0) > 10_000_000 || (wholesale ?? 0) > 10_000_000) { fail('Un precio pasa de $100,000.'); continue; }

    const stock = parseDecimalText(at('Inventario'));
    if (stock !== null && (Number.isNaN(stock) || Math.abs(stock) > 100_000_000)) { fail('La existencia no es un número válido.'); continue; }
    const minimum = parseDecimalText(at('Inv. Minimo'));

    const warnings: ImportWarningKind[] = [];
    // Un costo de 0 es «sin costo»: nadie vende a costo cero.
    const costCents = cost === null || cost === 0 ? null : cost;
    if (costCents === null) warnings.push('sinCosto');
    else if (price < costCents) warnings.push('precioMenorCosto');
    if (price === 0) warnings.push('precioCero');
    if (stock !== null && stock < 0) warnings.push('existenciaNegativa');

    const minRaw = minimum === null || Number.isNaN(minimum) || minimum < 0 || minimum > 100_000 ? 0 : minimum;
    if (minimum !== null && minRaw !== minimum) warnings.push('minimoInvalido');

    const rawCode = normalizeBarcode(cells[col['Codigo']] ?? '');
    let code: string | null = null;
    if (rawCode !== '') {
      if (isScientificCode(rawCode) || rawCode.length > 64) warnings.push('codigoInvalido');
      else code = rawCode;
    }

    const { unit, signals } = inferUnit(description, stock);
    items.push({
      line,
      description,
      code,
      departmentId: mapDepartment(at('Departamento')).id,
      costCents,
      priceCents: price,
      wholesalePriceCents: wholesale === null || wholesale === 0 ? null : wholesale,
      unit,
      unitSignals: signals,
      stockRaw: stock,
      minRaw,
      warnings,
    });
  }

  const unique = markRepeats(items);
  return { items: unique.items, duplicateCodes: unique.duplicateCodes, errors: [...errors, ...unique.repeated].sort((a, b) => a.line - b.line), rowCount: body.length };
}

/**
 * Un código repetido se queda con el primer renglón y los demás van sin código (con aviso).
 * Un renglón SIN código válido solo se importa si es el primero de su nombre + departamento y ningún otro renglón con
 * ese nombre y departamento trae código: sin código no hay cómo distinguirlos, y juntarlos movería la existencia de un
 * lado a otro en cada reimportación. Los demás se saltan con un error.
 */
function markRepeats(items: ImportItem[]): {
  items: ImportItem[]; duplicateCodes: Array<{ code: string; lines: number[] }>; repeated: ImportRowError[];
} {
  const linesByCode = new Map<string, number[]>();
  for (const it of items) {
    if (it.code !== null) linesByCode.set(it.code, [...(linesByCode.get(it.code) ?? []), it.line]);
  }
  const duplicateCodes = [...linesByCode].filter(([, lines]) => lines.length > 1).map(([code, lines]) => ({ code, lines }));

  const seenCode = new Set<string>();
  const deduped = items.map((it) => {
    if (it.code === null) return it;
    if (!seenCode.has(it.code)) { seenCode.add(it.code); return it; }
    return { ...it, code: null, warnings: [...it.warnings, 'codigoRepetido' as const] };
  });

  const keyOf = (it: ImportItem) => `${normalizeText(it.description)}|${it.departmentId}`;
  const groupHasCode = new Set(deduped.filter((it) => it.code !== null).map(keyOf));
  const firstNoCode = new Map<string, number>();
  const kept: ImportItem[] = [];
  const repeated: ImportRowError[] = [];
  for (const it of deduped) {
    const key = keyOf(it);
    if (it.code !== null) { kept.push(it); continue; }
    const first = firstNoCode.get(key);
    if (first === undefined && !groupHasCode.has(key)) { firstNoCode.set(key, it.line); kept.push(it); continue; }
    repeated.push({
      line: it.line,
      description: it.description,
      message: first === undefined
        ? 'Mismo nombre y departamento que otro renglón con código, y este no tiene código válido: no se sabe si es el mismo producto.'
        : `Repetido: mismo nombre y departamento que el renglón ${first}, y sin código válido. Solo se importa el primero.`,
    });
  }
  return { items: kept, duplicateCodes, repeated };
}

/** Existencia lista para guardar en la unidad efectiva, o null si la celda venía vacía. */
export const storedStock = (item: ImportItem, unit: 'pieza' | 'granel'): number | null =>
  item.stockRaw === null ? null : toStoredQty(unit, item.stockRaw);

export const storedMinimum = (item: ImportItem, unit: 'pieza' | 'granel'): number => toStoredQty(unit, item.minRaw);
