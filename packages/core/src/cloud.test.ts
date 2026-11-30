import { describe, expect, it } from 'vitest';
import { APPEND_ONLY_TABLES, MIRROR_TABLES, isAppendOnlyTable, isMirrorEntity, otherDeviceMessage, toMirrorRow, toSnakeCase } from './index';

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

  it('las de solo agregar (la nube las protege con triggers; ver cloud-mirror.test.ts)', () => {
    expect([...APPEND_ONLY_TABLES].sort()).toEqual(
      ['audit_log', 'cash_movements', 'sale_lines', 'sale_refund_lines', 'sale_refunds', 'stock_movements', 'ticket_events'],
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

import { planOutboxRequests, sanitizeCloudError, syncBackoffMs, type OutboxItem } from './index';

const item = (outboxId: number, table: OutboxItem['table'], id: string, extra: Record<string, unknown> = {}): OutboxItem => ({
  outboxId, table, row: { store_id: STORE, id, ...extra },
});

describe('planOutboxRequests', () => {
  it('junta solo tramos consecutivos y respeta el orden (A, A, B, A → 3 peticiones)', () => {
    const plan = planOutboxRequests([
      item(1, 'products', 'p1'), item(2, 'products', 'p2'), item(3, 'stock_movements', 'm1'), item(4, 'products', 'p3'),
    ]);
    expect(plan.map((p) => [p.table, p.outboxIds])).toEqual([
      ['products', [1, 2]], ['stock_movements', [3]], ['products', [4]],
    ]);
  });

  it('separa filas de la misma tabla con distintas claves', () => {
    const plan = planOutboxRequests([item(1, 'products', 'p1', { a: 1 }), item(2, 'products', 'p2', { b: 1 })]);
    expect(plan).toHaveLength(2);
  });

  it('upsert: el mismo id dos veces deja la última versión y conserva ambos ids de outbox', () => {
    const [req] = planOutboxRequests([item(1, 'products', 'p1', { n: 1 }), item(2, 'products', 'p1', { n: 2 })]);
    expect(req!.rows).toEqual([{ store_id: STORE, id: 'p1', n: 2 }]);
    expect(req!.outboxIds).toEqual([1, 2]);
    expect(req!.appendOnly).toBe(false);
  });

  it('solo agregar: gana la primera y se marca appendOnly', () => {
    const [req] = planOutboxRequests([item(1, 'audit_log', 'a1', { n: 1 }), item(2, 'audit_log', 'a1', { n: 2 })]);
    expect(req!.rows).toEqual([{ store_id: STORE, id: 'a1', n: 1 }]);
    expect(req!.appendOnly).toBe(true);
  });

  it('sin filas, sin peticiones', () => {
    expect(planOutboxRequests([])).toEqual([]);
  });
});

describe('syncBackoffMs', () => {
  it('5 s, 10 s, 20 s… con tope de 5 min y 0 sin fallos', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 20].map(syncBackoffMs)).toEqual([0, 5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000]);
  });
});

describe('sanitizeCloudError', () => {
  it('quita valores entre comillas, ids y pares (col)=(valor)', () => {
    const msg = sanitizeCloudError('23505', 'duplicate key "sales_pkey" Key (id)=(aaaaaaaa-0000-4000-8000-000000000001) 7501055300000');
    expect(msg).not.toMatch(/sales_pkey|aaaaaaaa/);
    expect(msg.startsWith('23505: ')).toBe(true);
  });
  it('recorta y nunca queda vacío', () => {
    expect(sanitizeCloudError(null, 'x'.repeat(500)).length).toBeLessThanOrEqual(200);
    expect(sanitizeCloudError(null, null)).toBe('error');
  });
});

describe('otherDeviceMessage', () => {
  it('dice hace cuánto fue el último latido', () => {
    expect(otherDeviceMessage(null)).toBe('Esta tienda ya tiene otra caja conectada (sin latido todavía).');
    expect(otherDeviceMessage(0)).toContain('hace menos de 1 min');
    expect(otherDeviceMessage(59)).toContain('hace menos de 1 min');
    expect(otherDeviceMessage(60)).toContain('hace 1 min');
    expect(otherDeviceMessage(5 * 60 + 20)).toContain('hace 5 min');
    expect(otherDeviceMessage(3 * 3600)).toContain('hace 3 h');
    expect(otherDeviceMessage(3 * 86400)).toContain('hace 3 días');
  });
});
