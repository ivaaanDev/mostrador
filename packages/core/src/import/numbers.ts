// Números del archivo de Abarrotes PDV → enteros del sistema (centavos y gramos). Todo puro.

/** «$1,200.50» → 120050. Vacío → null. Con más de 2 decimales se redondea al centavo. No válido → NaN. */
export function parseMoneyToCents(text: string): number | null {
  const n = parseDecimalText(text.replace(/\$/g, ''));
  if (n === null) return null;
  if (Number.isNaN(n)) return Number.NaN;
  // toFixed quita el ruido de coma flotante (0.285 * 100 = 28.499999…) antes de redondear.
  return Math.round(Number((n * 100).toFixed(6)));
}

/**
 * Decimal escrito a mano → número, o null si está vacío, o NaN si no es un número.
 * Una coma seguida de exactamente 3 dígitos al final es de miles («1,250»); otra coma sola es decimal («2,5»).
 */
export function parseDecimalText(text: string): number | null {
  const clean = text.trim().replace(/\s/g, '');
  if (clean === '') return null;
  const normalized = clean.includes('.')
    ? clean.replace(/,/g, '')
    : /^-?\d{1,3}(,\d{3})+$/.test(clean) ? clean.replace(/,/g, '') : clean.replace(',', '.');
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

/** Existencia del archivo (piezas, o kilos si es granel) → entero guardado: piezas, o gramos. */
export function toStoredQty(unit: 'pieza' | 'granel', raw: number): number {
  return unit === 'granel' ? Math.round(raw * 1000) : Math.round(raw);
}

export const hasFraction = (n: number): boolean => Math.abs(n - Math.round(n)) > 1e-9;
