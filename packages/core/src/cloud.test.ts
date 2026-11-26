import { describe, expect, it } from 'vitest';
import { APPEND_ONLY_TABLES, MIRROR_TABLES, isAppendOnlyTable, isMirrorEntity, toMirrorRow, toSnakeCase } from './index';

const STORE = 'aaaaaaaa-0000-0000-0000-000000000001';

describe('toMirrorRow', () => {
  it('pasa las claves de camelCase a snake_case y agrega store_id', () => {
    const { table, row } = toMirrorRow('sales', { id: 'x', cashSessionId: 'c', roundingCents: 0, cancelledAt: null }, STORE);
    expect(table).toBe('sales');
    expect(row).toEqual({ store_id: STORE, id: 'x', cash_session_id: 'c', rounding_cents: 0, cancelled_at: null });
  });

  it('operators va a store_users', () => {
    expect(toMirrorRow('operators', { id: 'u', mobileAccess: true }, STORE).table).toBe('store_users');
  });

  it('no toca los objetos y arreglos anidados (cutSummary, barcodes, permissions)', () => {
    const cutSummary = { cut: { profitCents: 5 }, openTickets: 0 };
    const { row } = toMirrorRow('cash_sessions', { id: 'c', cutSummary }, STORE);
    expect(row['cut_summary']).toBe(cutSummary);
    expect(toMirrorRow('products', { id: 'p', barcodes: ['1', '2'] }, STORE).row['barcodes']).toEqual(['1', '2']);
  });

  it('un store_id en el payload no puede pisar el de la tienda', () => {
    expect(toMirrorRow('sales', { id: 'x', storeId: 'otra' }, STORE).row['store_id']).toBe(STORE);
  });

  it('una entidad desconocida o un payload que no es objeto fallan', () => {
    expect(() => toMirrorRow('drafts', {}, STORE)).toThrow(/no tiene tabla espejo/);
    expect(() => toMirrorRow('sales', null, STORE)).toThrow(/no es un objeto/);
    expect(() => toMirrorRow('sales', [], STORE)).toThrow(/no es un objeto/);
  });
});

describe('tablas espejo', () => {
  it('toSnakeCase', () => {
    expect(toSnakeCase('previousUnitPriceCents')).toBe('previous_unit_price_cents');
    expect(toSnakeCase('id')).toBe('id');
  });

  it('las de solo agregar son las que la caja protege con triggers', () => {
    expect([...APPEND_ONLY_TABLES].sort()).toEqual(
      ['audit_log', 'cash_movements', 'sale_refund_lines', 'sale_refunds', 'stock_movements', 'ticket_events'],
    );
    expect(isAppendOnlyTable('sales')).toBe(false);
    expect(isAppendOnlyTable('stock_movements')).toBe(true);
  });

  it('isMirrorEntity no se confunde con propiedades heredadas', () => {
    expect(isMirrorEntity('operators')).toBe(true);
    expect(isMirrorEntity('toString')).toBe(false);
    expect(Object.keys(MIRROR_TABLES)).toHaveLength(12);
  });
});
