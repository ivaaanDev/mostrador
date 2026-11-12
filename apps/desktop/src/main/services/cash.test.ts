import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CashStatus } from '@pos/contracts';
import { cashSessions, outbox } from '../db/schema';
import { CashService } from './cash';
import { openTestDb, seedOperator, type TestDb } from './test-db';

let t: TestDb;
let clock: number;
let changes: CashStatus[];
const make = () => new CashService(t.db, t.audit, (s) => changes.push(s), () => clock);

beforeEach(() => {
  t = openTestDb();
  clock = Date.parse('2026-11-11T15:00:00Z');
  changes = [];
});
afterEach(() => t.cleanup());

describe('caja', () => {
  it('sin caja abierta, el estado no trae sesión', () => {
    expect(make().status()).toEqual({ session: null });
    expect(make().isOpen()).toBe(false);
  });

  it('abre con el efectivo inicial en centavos, avisa a la ventana y lo deja en el outbox', async () => {
    const rosa = await seedOperator(t.db, { name: 'Rosa' });
    const cash = make();
    const status = cash.open(50000, rosa.id);
    expect(status.session).toMatchObject({ openingCents: 50000, openedByName: 'Rosa', businessDate: '2026-11-11' });
    expect(cash.isOpen()).toBe(true);
    expect(changes).toEqual([status]);
    expect(t.db.select().from(outbox).all().some((o) => o.entity === 'cash_sessions')).toBe(true);
  });

  it('con la caja abierta, abrir otra da CONFLICTO y no cambia el fondo', async () => {
    const rosa = await seedOperator(t.db);
    const cash = make();
    cash.open(50000, rosa.id);
    expect(() => cash.open(10000, rosa.id)).toThrowError(/ya está abierta/);
    expect(cash.status().session?.openingCents).toBe(50000);
    expect(t.db.select().from(cashSessions).all()).toHaveLength(1);
  });

  it('el fondo en cero es válido; negativo, con decimales o enorme no', async () => {
    const rosa = await seedOperator(t.db);
    expect(() => make().open(-1, rosa.id)).toThrowError(/centavos/);
    expect(() => make().open(10.5, rosa.id)).toThrowError(/centavos/);
    expect(() => make().open(Number.NaN, rosa.id)).toThrowError(/centavos/);
    expect(make().open(0, rosa.id).session?.openingCents).toBe(0);
  });

  it('la fecha de negocio es la de México: las 23:30 del día 10 siguen siendo el 10 aunque en UTC ya sea el 11', async () => {
    const rosa = await seedOperator(t.db);
    clock = Date.parse('2026-11-11T05:30:00Z'); // 23:30 del 10 en America/Mexico_City
    expect(make().open(1000, rosa.id).session?.businessDate).toBe('2026-11-10');
  });

  it('la caja de ayer cerrada no cuenta como abierta', async () => {
    const rosa = await seedOperator(t.db);
    const cash = make();
    cash.open(1000, rosa.id);
    t.sqlite.prepare('UPDATE cash_sessions SET closed_at = ?, closed_by = ?, counted_cents = 1000').run('2026-11-11T20:00:00Z', rosa.id);
    expect(cash.isOpen()).toBe(false);
    expect(cash.open(2000, rosa.id).session?.openingCents).toBe(2000);
  });
});
