// Dinero en centavos (enteros) de punta a punta. Solo se formatea al mostrar.

export type Cents = number;

export function assertCents(value: number, label = 'importe'): asserts value is Cents {
  if (!Number.isSafeInteger(value)) throw new RangeError(`El ${label} debe ser un entero en centavos.`);
}

const mxn = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });

export const formatMXN = (cents: Cents): string => mxn.format(cents / 100);

/**
 * Texto escrito por una persona → centavos, o null si no es válido.
 * Acepta "45", "45.5", "45,50", "$1,200.00". No acepta negativos ni más de 2 decimales.
 */
export function parsePesos(text: string): Cents | null {
  const clean = text.trim().replace(/[$\s]/g, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (clean === '' || !/^\d*\.?\d{0,2}$/.test(clean) || clean === '.') return null;
  const [int = '0', dec = ''] = clean.split('.');
  return Number(int || '0') * 100 + Number(dec.padEnd(2, '0'));
}

export const sumCents = (values: readonly Cents[]): Cents => values.reduce((a, b) => a + b, 0);
