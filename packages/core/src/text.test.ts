import { describe, expect, it } from 'vitest';
import { normalizeBarcode, normalizeText } from './index';

describe('normalizeText', () => {
  it('quita acentos y pasa a minúsculas', () => {
    expect(normalizeText('Café')).toBe('cafe');
    expect(normalizeText('CREMERÍA Y LÁCTEOS')).toBe('cremeria y lacteos');
    expect(normalizeText('Jabón Ñandú')).toBe('jabon nandu');
  });

  it('junta espacios y recorta', () => {
    expect(normalizeText('  café   molido\t500 g ')).toBe('cafe molido 500 g');
  });

  it('es idempotente', () => {
    const once = normalizeText('Botanas y Dulces');
    expect(normalizeText(once)).toBe(once);
  });

  it('no toca números ni símbolos', () => {
    expect(normalizeText('Coca-Cola 600ml')).toBe('coca-cola 600ml');
  });
});

describe('normalizeBarcode', () => {
  it('recorta y deja el texto como está (ceros a la izquierda incluidos)', () => {
    expect(normalizeBarcode(' 0075010111 ')).toBe('0075010111');
  });
});
