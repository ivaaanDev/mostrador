// Cantidades. 'pz': piezas enteras. 'kg': precio por kilo, cantidad guardada en GRAMOS (entero).

import type { Cents } from './money';

export type Unit = 'pz' | 'kg';

/** Importe de una partida. Para kg se redondea una sola vez: precio_kg × gramos / 1000. */
export function lineAmount(unit: Unit, unitPrice: Cents, qty: number): Cents {
  if (!Number.isSafeInteger(qty) || qty <= 0) throw new RangeError('La cantidad debe ser un entero positivo.');
  return unit === 'kg' ? Math.round((unitPrice * qty) / 1000) : unitPrice * qty;
}

/** "0.250", ".5", "1,250" (kilos) → gramos, o null. */
export function parseKilos(text: string): number | null {
  const clean = text.trim().replace(',', '.');
  if (clean === '' || clean === '.' || !/^\d*\.?\d{0,3}$/.test(clean)) return null;
  const [int = '0', dec = ''] = clean.split('.');
  return Number(int || '0') * 1000 + Number(dec.padEnd(3, '0'));
}

/** Gramos que corresponden a un importe ("deme 20 pesos de jamón"). */
export const gramsForAmount = (pricePerKg: Cents, amount: Cents): number => Math.round((amount * 1000) / pricePerKg);

export const formatQty = (unit: Unit, qty: number): string => (unit === 'kg' ? `${(qty / 1000).toFixed(3)} kg` : `${qty} pz`);
