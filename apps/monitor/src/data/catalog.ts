// Búsqueda de productos del celular: la misma regla que `CatalogService.search` de la caja, en memoria.
// Sin acentos ni mayúsculas; por las primeras letras, o con «%» al inicio en cualquier parte; el código exacto va primero.

import { normalizeBarcode, normalizeText } from '@pos/core';
import type { ProductRow, StockRow } from './types';

export const SEARCH_LIMIT = 50;

export interface CatalogItem {
  readonly id: string;
  readonly description: string;
  readonly unit: 'pieza' | 'granel';
  readonly priceCents: number;
  /** Piezas, o gramos si es granel. */
  readonly stockQty: number;
  readonly barcodes: readonly string[];
  readonly searchText: string;
}

export function buildCatalog(products: readonly ProductRow[], stock: readonly StockRow[]): CatalogItem[] {
  const qty = new Map(stock.map((s) => [s.product_id, s.qty]));
  return products
    .filter((p) => p.active)
    .map((p): CatalogItem => ({
      id: p.id,
      description: p.description,
      unit: p.unit,
      priceCents: p.price_cents,
      stockQty: qty.get(p.id) ?? 0,
      barcodes: p.barcodes,
      searchText: normalizeText(p.description),
    }))
    .sort((a, b) => (a.searchText < b.searchText ? -1 : a.searchText > b.searchText ? 1 : a.id < b.id ? -1 : 1));
}

export function searchCatalog(catalog: readonly CatalogItem[], query: string): CatalogItem[] {
  const raw = query.trim();
  if (raw === '') return [];
  const exact = raw.startsWith('%') ? null : (catalog.find((p) => p.barcodes.includes(normalizeBarcode(raw))) ?? null);

  let match: (p: CatalogItem) => boolean;
  if (raw.startsWith('%')) {
    const inner = normalizeText(raw.slice(1));
    if (inner === '') return [];
    match = (p) => p.searchText.includes(inner);
  } else {
    const q = normalizeText(raw);
    match = (p) => p.searchText.startsWith(q);
  }
  const rows = catalog.filter((p) => p.id !== exact?.id && match(p)).slice(0, exact ? SEARCH_LIMIT - 1 : SEARCH_LIMIT);
  return exact ? [exact, ...rows] : rows;
}
