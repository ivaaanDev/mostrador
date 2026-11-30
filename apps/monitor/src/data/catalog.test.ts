import { describe, expect, it } from 'vitest';
import { buildCatalog, SEARCH_LIMIT, searchCatalog } from './catalog';
import type { ProductRow } from './types';

const product = (id: string, description: string, over: Partial<ProductRow> = {}): ProductRow => ({
  id, description, department_id: 'd', unit: 'pieza', price_cents: 1000, wholesale_price_cents: null, active: true, barcodes: [], ...over,
});

const catalog = buildCatalog(
  [
    product('1', 'Café molido 250 g', { barcodes: ['750100'] }),
    product('2', 'Cafetera chica'),
    product('3', 'Jamón de pavo', { unit: 'granel', price_cents: 18000 }),
    product('4', 'Azúcar molida'),
    product('5', 'Café viejo', { active: false }),
    product('6', 'Sal', { barcodes: ['cafe'] }),
  ],
  [{ product_id: '1', qty: 7 }, { product_id: '3', qty: 1500 }],
);

describe('búsqueda de productos', () => {
  it('sin acentos ni mayúsculas, por las primeras letras', () => {
    expect(searchCatalog(catalog, 'CAFE').map((p) => p.id)).toEqual(['1', '2']); // los códigos se comparan tal cual
    expect(searchCatalog(catalog, 'cafe').map((p) => p.id)).toEqual(['6', '1', '2']); // el código «cafe» exacto va primero
    expect(searchCatalog(catalog, 'jamon').map((p) => p.id)).toEqual(['3']);
    expect(searchCatalog(catalog, 'azucar').map((p) => p.id)).toEqual(['4']);
  });

  it('«%» al inicio busca en cualquier parte', () => {
    expect(searchCatalog(catalog, '%molid').map((p) => p.id).sort()).toEqual(['1', '4']);
    expect(searchCatalog(catalog, '%')).toEqual([]);
  });

  it('el código exacto va primero', () => {
    expect(searchCatalog(catalog, '750100')[0]?.id).toBe('1');
  });

  it('no trae productos desactivados y trae la existencia (gramos en granel)', () => {
    expect(searchCatalog(catalog, 'cafe viejo')).toEqual([]);
    expect(searchCatalog(catalog, 'jamon')[0]?.stockQty).toBe(1500);
    expect(searchCatalog(catalog, 'cafetera')[0]?.stockQty).toBe(0);
  });

  it('búsqueda vacía no trae nada', () => expect(searchCatalog(catalog, '  ')).toEqual([]));

  it('máximo 50', () => {
    const many = buildCatalog(Array.from({ length: 120 }, (_, i) => product(`p${String(i).padStart(3, '0')}`, `Galleta ${i}`)), []);
    expect(searchCatalog(many, 'galleta')).toHaveLength(SEARCH_LIMIT);
  });
});
