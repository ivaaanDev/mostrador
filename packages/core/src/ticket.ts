// Renglones del ticket. Funciones puras: sin base, sin reloj, sin Electron.
// Dinero en centavos y granel en gramos, siempre enteros. main las llama; la ventana nunca calcula importes.
//
// El precio se congela al agregar el renglón: `retailCents` y `wholesaleCents` son una copia del catálogo de ese
// momento. F11 solo alterna entre esos dos valores; nunca vuelve a leer el producto.

import type { Cents } from './money';
import { gramsForAmount, lineAmount } from './quantity';

export type TicketUnit = 'pieza' | 'granel';
export type PriceMode = 'menudeo' | 'mayoreo';

export const MAX_PIECES = 9_999;
/** 100 kg. */
export const MAX_GRAMS = 100_000;
/** $100,000: el mismo tope que un precio en el contrato. */
export const MAX_AMOUNT_CENTS = 10_000_000;
export const MAX_LINES = 500;

export interface TicketLineData {
  /** UUID del renglón: a él apuntan las intenciones (borrar, mayoreo, «+»). */
  readonly id: string;
  /** Nulo en un artículo común. */
  readonly productId: string | null;
  readonly code: string | null;
  readonly description: string;
  readonly unit: TicketUnit;
  readonly priceMode: PriceMode;
  /** Precio de menudeo congelado; por kilo si es granel. */
  readonly retailCents: Cents;
  /** Precio de mayoreo congelado, o null si el producto no tiene. */
  readonly wholesaleCents: Cents | null;
  /** Piezas, o gramos si es granel. */
  readonly qty: number;
  /** Granel por importe: el importe exacto que se tecleó. Los gramos de `qty` se derivan de él. */
  readonly fixedAmountCents: Cents | null;
  /** Aplicarlo queda fuera de la C1: siempre 0. */
  readonly discountCents: Cents;
}

/** Una regla del ticket que no se cumple. main la convierte en un aviso para el cajero. */
export class TicketRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TicketRuleError';
  }
}

const fail = (message: string): never => {
  throw new TicketRuleError(message);
};

const assertInt = (value: number, label: string): void => {
  if (!Number.isSafeInteger(value)) fail(`${label} debe ser un número entero.`);
};

/** Precio unitario vigente del renglón (por kilo si es granel). */
export const unitPriceCents = (line: TicketLineData): Cents =>
  line.priceMode === 'mayoreo' && line.wholesaleCents !== null ? line.wholesaleCents : line.retailCents;

/** Importe del renglón: el exacto si fue por importe; si no, precio × cantidad con un solo redondeo. */
export const lineAmountCents = (line: TicketLineData): Cents => {
  const gross = line.fixedAmountCents ?? lineAmount(line.unit === 'granel' ? 'kg' : 'pz', unitPriceCents(line), line.qty);
  return gross - line.discountCents;
};

export const ticketTotal = (lines: readonly TicketLineData[]): Cents =>
  lines.reduce((sum, line) => sum + lineAmountCents(line), 0);

export interface NewLineBase {
  readonly id: string;
  readonly productId: string | null;
  readonly code: string | null;
  readonly description: string;
  readonly retailCents: Cents;
  readonly wholesaleCents: Cents | null;
  readonly priceMode: PriceMode;
}

const assertPrices = (base: NewLineBase): void => {
  assertInt(base.retailCents, 'El precio');
  if (base.retailCents < 0 || base.retailCents > MAX_AMOUNT_CENTS) fail('El precio no es válido.');
  if (base.wholesaleCents !== null) {
    assertInt(base.wholesaleCents, 'El precio de mayoreo');
    if (base.wholesaleCents < 0 || base.wholesaleCents > MAX_AMOUNT_CENTS) fail('El precio de mayoreo no es válido.');
  }
  if (base.priceMode === 'mayoreo' && base.wholesaleCents === null) fail('Este producto no tiene precio de mayoreo.');
};

const assertPieces = (qty: number): void => {
  assertInt(qty, 'La cantidad');
  if (qty < 1) fail('La cantidad debe ser al menos 1.');
  if (qty > MAX_PIECES) fail(`La cantidad máxima por renglón es ${MAX_PIECES}.`);
};

const assertGrams = (grams: number): void => {
  assertInt(grams, 'El peso');
  if (grams < 1) fail('El peso debe ser de al menos 1 gramo.');
  if (grams > MAX_GRAMS) fail('El peso máximo por renglón es de 100 kg.');
};

const make = (base: NewLineBase, unit: TicketUnit, qty: number, fixedAmountCents: Cents | null): TicketLineData => ({
  id: base.id,
  productId: base.productId,
  code: base.code,
  description: base.description,
  unit,
  priceMode: base.priceMode,
  retailCents: base.retailCents,
  wholesaleCents: base.wholesaleCents,
  qty,
  fixedAmountCents,
  discountCents: 0,
});

/** Un renglón por pieza. */
export function pieceLine(base: NewLineBase, qty: number): TicketLineData {
  assertPrices(base);
  assertPieces(qty);
  return make(base, 'pieza', qty, null);
}

/** Granel por peso: los gramos que se tecleó (ya convertidos con `parseKilos`). */
export function granelByGrams(base: NewLineBase, grams: number): TicketLineData {
  assertPrices(base);
  assertGrams(grams);
  return make(base, 'granel', grams, null);
}

/** Granel por importe: el importe es exactamente lo tecleado y los gramos se derivan, redondeados. */
export function granelByAmount(base: NewLineBase, amountCents: Cents): TicketLineData {
  assertPrices(base);
  assertInt(amountCents, 'El importe');
  if (amountCents < 1 || amountCents > MAX_AMOUNT_CENTS) fail('El importe no es válido.');
  const price = base.priceMode === 'mayoreo' && base.wholesaleCents !== null ? base.wholesaleCents : base.retailCents;
  if (price <= 0) fail('Este producto no tiene precio por kilo: no se puede vender por importe.');
  const grams = gramsForAmount(price, amountCents);
  if (grams < 1) fail('Ese importe no alcanza para 1 gramo.');
  assertGrams(grams);
  return make(base, 'granel', grams, amountCents);
}

/** Artículo común: sin producto y sin código. Nunca mueve existencia. */
export function commonLine(input: { id: string; description: string; priceCents: Cents; qty: number }): TicketLineData {
  const description = input.description.trim();
  if (description === '') fail('Escribe la descripción.');
  return pieceLine({
    id: input.id, productId: null, code: null, description,
    retailCents: input.priceCents, wholesaleCents: null, priceMode: 'menudeo',
  }, input.qty);
}

/** F11: alterna entre el precio de menudeo y el de mayoreo congelados. */
export function toggledPriceMode(line: TicketLineData): TicketLineData {
  if (line.productId === null) return fail('Un artículo común no tiene precio de mayoreo.');
  if (line.wholesaleCents === null) return fail('Este producto no tiene precio de mayoreo.');
  const next: PriceMode = line.priceMode === 'mayoreo' ? 'menudeo' : 'mayoreo';
  if (line.fixedAmountCents === null) return { ...line, priceMode: next };
  // Por importe: el importe no cambia; los gramos se calculan otra vez con el otro precio.
  const price = next === 'mayoreo' ? line.wholesaleCents : line.retailCents;
  if (price <= 0) fail('Ese precio por kilo es 0: no se puede calcular el peso.');
  const grams = gramsForAmount(price, line.fixedAmountCents);
  if (grams < 1) fail('Con ese precio el importe no alcanza para 1 gramo.');
  assertGrams(grams);
  return { ...line, priceMode: next, qty: grams };
}

/** «+» y «−»: solo piezas, de una en una, entre 1 y el máximo. Para quitar el renglón se usa Supr. */
export function withQuantityDelta(line: TicketLineData, delta: 1 | -1): TicketLineData {
  if (line.unit === 'granel') fail('El granel se vende por peso o por importe: borra el renglón y agrégalo otra vez.');
  const qty = line.qty + delta;
  if (qty < 1) fail('Ya está en 1. Usa Supr para borrar el renglón.');
  if (qty > MAX_PIECES) fail(`La cantidad máxima por renglón es ${MAX_PIECES}.`);
  return { ...line, qty };
}

/** Suma piezas a un renglón existente (el producto ya estaba con el mismo modo de precio). */
export function withMorePieces(line: TicketLineData, extra: number): TicketLineData {
  if (line.unit === 'granel') fail('El granel no se suma: cada pesada es un renglón.');
  assertPieces(extra);
  const qty = line.qty + extra;
  if (qty > MAX_PIECES) fail(`La cantidad máxima por renglón es ${MAX_PIECES}.`);
  return { ...line, qty };
}

/** ¿Este renglón se suma con una pieza más del mismo producto y modo de precio? */
export const canMerge = (line: TicketLineData, productId: string, priceMode: PriceMode): boolean =>
  line.unit === 'pieza' && line.productId === productId && line.priceMode === priceMode;
