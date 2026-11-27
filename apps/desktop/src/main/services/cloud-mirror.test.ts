// Contrato outbox → tablas espejo. Corre un recorrido real con los servicios de la caja y comprueba que CADA
// fila que quedó en `outbox` cabe en su tabla de la nube (las migraciones de supabase/): toda clave es columna,
// toda columna obligatoria viene, y los tipos coinciden. Si alguien agrega una columna o una entidad en la caja
// y no en la nube, esta prueba falla antes de que la sincronización (E2) se atore con una fila rechazada.

import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { APPEND_ONLY_TABLES, MIRROR_TABLES, toMirrorRow } from '@pos/core';
import type { CurrentOperator } from '@pos/contracts';
import { NullPrinter } from '../devices/printer';
import { departments, operators, outbox } from '../db/schema';
import { CashService } from './cash';
import { CatalogService } from './catalog';
import { CorteService } from './corte';
import { InventoryService } from './inventory';
import { SalesService } from './sales';
import { openTestDb, seedOperator, type TestDb } from './test-db';
import { TicketService } from './ticket';
import { queueOperator } from './users';
import { VentasService } from './ventas';

const STORE = 'aaaaaaaa-0000-4000-8000-000000000001';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ------------------------------------------------------------------ esquema de la nube, leído de las migraciones
interface Column { readonly type: string; readonly notNull: boolean; readonly hasDefault: boolean }

function readCloudSchema(): Map<string, Map<string, Column>> {
  const dir = fileURLToPath(new URL('../../../../../supabase/migrations/', import.meta.url));
  const tables = new Map<string, Map<string, Column>>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(dir + file, 'utf8');
    for (const m of sql.matchAll(/create table public\.(\w+) \(\n([\s\S]*?)\n\);/g)) {
      const cols = new Map<string, Column>();
      for (const raw of m[2]!.split('\n')) {
        const line = raw.trim().replace(/,$/, '');
        if (line === '' || line.startsWith('--')) continue;
        if (/^(primary key|unique|check|constraint|foreign key)\b/i.test(line)) continue;
        const [name, type] = line.split(/\s+/);
        cols.set(name!, { type: type!, notNull: /\bnot null\b/i.test(line), hasDefault: /\bdefault\b/i.test(line) });
      }
      tables.set(m[1]!, cols);
    }
  }
  return tables;
}

function checkValue(table: string, column: string, spec: Column, value: unknown): string | null {
  const where = `${table}.${column}`;
  if (value === null) return spec.notNull ? `${where} no admite null` : null;
  switch (spec.type) {
    case 'uuid': return typeof value === 'string' && UUID.test(value) ? null : `${where} debe ser UUID y es ${JSON.stringify(value)}`;
    case 'bigint': return Number.isInteger(value) ? null : `${where} debe ser entero y es ${JSON.stringify(value)}`;
    case 'boolean': return typeof value === 'boolean' ? null : `${where} debe ser booleano`;
    case 'date': return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? null : `${where} debe ser fecha YYYY-MM-DD`;
    case 'timestamptz': return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? null : `${where} debe ser fecha y hora`;
    case 'jsonb': return typeof value === 'object' ? null : `${where} debe ser objeto o arreglo JSON`;
    case 'text[]': return Array.isArray(value) && value.every((v) => typeof v === 'string') ? null : `${where} debe ser arreglo de texto`;
    case 'text': return typeof value === 'string' ? null : `${where} debe ser texto`;
    default: return `${where}: tipo ${spec.type} sin regla en la prueba`;
  }
}

// ------------------------------------------------------------------ recorrido real de la caja
let t: TestDb;
let clock: number;

beforeEach(() => { t = openTestDb(); });
afterEach(() => t.cleanup());

async function walkThroughTheStore(): Promise<void> {
  clock = Date.parse('2026-11-24T18:00:00Z');
  const mary = await seedOperator(t.db, { name: 'Mary', role: 'admin' });
  const op: CurrentOperator = { id: mary.id, name: mary.name, role: 'admin', permissions: [], mustChangePassword: false };
  const session = { current: () => op };
  const deviceId = randomUUID(); // en la caja real, device_id es un UUID

  const cash = new CashService(t.db, t.audit, () => undefined, () => clock);
  const catalog = new CatalogService(t.db, t.audit, session, () => clock);
  const inventory = new InventoryService(t.db, t.audit, session, catalog, () => clock);
  const tickets = new TicketService(t.db, t.audit, session, cash, () => undefined, () => clock);
  const sales = new SalesService(t.db, t.audit, session, cash, tickets, new NullPrinter(), () => deviceId, () => undefined, () => clock);
  const corte = new CorteService(t.db, t.audit, session, cash, tickets, new NullPrinter(), () => clock);
  const ventas = new VentasService(t.db, t.audit, session, cash, corte, new NullPrinter(), () => deviceId, () => clock);

  // usuarios (operators → store_users)
  queueOperator(t.db, t.db.select().from(operators).where(eq(operators.id, mary.id)).get()!);

  // catálogo: departamento nuevo y un producto con dos códigos y precio de mayoreo
  const department = catalog.createDepartment('Mascotas');
  const created = catalog.create({
    description: 'Croquetas 1 kg', departmentId: department.id, unit: 'pieza', costCents: 5000, priceCents: 8000,
    wholesalePriceCents: 7500, minStock: 2, barcodes: ['7701', '7702'],
  });
  const other = catalog.create({
    description: 'Collar', departmentId: department.id, unit: 'pieza', costCents: null, priceCents: 3000,
    wholesalePriceCents: null, minStock: 0, barcodes: ['7703'],
  });

  // inventario: entrada con costo y conteo con diferencia
  inventory.addStock({ movementId: randomUUID(), productId: created.product.id, qty: 20, costCents: 5200 });
  inventory.addStock({ movementId: randomUUID(), productId: other.product.id, qty: 10, costCents: null });
  inventory.countAdjust({ movementId: randomUUID(), productId: other.product.id, countedQty: 8, reason: 'Conteo de prueba' });

  // caja: abrir
  cash.open(50_000, mary.id);

  // ticket 1: agregar, no encontrado, mayoreo, borrar renglón, cobrar
  tickets.addBarcode('7701', 'escaner', 2);
  tickets.addBarcode('9999999', 'escaner');
  tickets.addBarcode('7703', 'teclado');
  const lines = tickets.get().active.lines;
  tickets.toggleWholesale(lines.find((l) => l.description === 'Croquetas 1 kg')!.id);
  tickets.removeLine(lines.find((l) => l.description === 'Collar')!.id);
  const sale = await sales.charge({ ticketId: tickets.get().active.id, saleId: randomUUID(), paidCents: 20_000, notes: 'nota', print: false });

  // ticket 2: se arma y se elimina
  tickets.addBarcode('7703', 'escaner');
  tickets.deleteActive();

  // venta 2 para cancelarla completa
  tickets.addBarcode('7703', 'escaner');
  const sale2 = await sales.charge({ ticketId: tickets.get().active.id, saleId: randomUUID(), paidCents: 3000, notes: null, print: false });

  // devolución parcial y cancelación
  const detail = ventas.detail(sale.saleId);
  ventas.devolver({ saleId: sale.saleId, refundId: randomUUID(), reason: 'Bolsa rota', lines: [{ saleLineId: detail.lines[0]!.id, qty: 1 }] });
  ventas.cancelar({ saleId: sale2.saleId, refundId: randomUUID(), reason: 'Error de captura' });

  // movimientos de caja y cierre
  corte.entrada({ movementId: randomUUID(), amountCents: 1000, reason: 'Cambio' });
  corte.salida({ movementId: randomUUID(), amountCents: 500, reason: 'Agua' });
  await corte.close(60_000, false);
}

describe('outbox → tablas espejo', () => {
  it('cada fila real del outbox cabe en su tabla de la nube', async () => {
    await walkThroughTheStore();
    const schema = readCloudSchema();
    const rows = t.db.select().from(outbox).all();
    const problems: string[] = [];
    const seen = new Set<string>();

    for (const entry of rows) {
      seen.add(entry.entity);
      expect(entry.op).toBe('upsert');
      const { table, row } = toMirrorRow(entry.entity, entry.payload, STORE);
      const cols = schema.get(table);
      if (!cols) { problems.push(`la nube no tiene la tabla ${table}`); continue; }

      for (const key of Object.keys(row)) {
        const spec = cols.get(key);
        if (!spec) { problems.push(`${table}.${key} no existe en la nube (viene de ${entry.entity})`); continue; }
        const bad = checkValue(table, key, spec, row[key]);
        if (bad) problems.push(bad);
      }
      for (const [name, spec] of cols) {
        if (spec.notNull && !spec.hasDefault && !(name in row)) problems.push(`${table}.${name} es obligatoria y la caja no la manda`);
      }
    }
    expect([...new Set(problems)]).toEqual([]);

    // Ninguna entidad de la caja se queda sin tabla, y ninguna tabla espejo se queda sin probar.
    expect([...seen].sort()).toEqual(Object.keys(MIRROR_TABLES).sort());
  });

  it('ningún payload lleva secretos de la caja', async () => {
    await walkThroughTheStore();
    const text = JSON.stringify(t.db.select().from(outbox).all().map((r) => r.payload));
    for (const secret of ['password', 'passwordHash', 'failedAttempts', 'lockedUntil', 'mustChangePassword', 'stockQty', 'searchText']) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it('APPEND_ONLY de @pos/core coincide con los triggers «solo agregar» de las migraciones de la nube', () => {
    const dir = fileURLToPath(new URL('../../../../../supabase/migrations/', import.meta.url));
    const protectedTables = new Set<string>();
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = readFileSync(dir + file, 'utf8');
      // Los bloques `foreach t in array array['a', 'b'] loop … t || '_solo_agregar' …`
      for (const m of sql.matchAll(/foreach t in array array\[([^\]]*)\]\s*loop([\s\S]*?)end loop/g)) {
        if (!m[2]!.includes('_solo_agregar')) continue;
        for (const name of m[1]!.matchAll(/'(\w+)'/g)) protectedTables.add(name[1]!);
      }
    }
    expect([...protectedTables].sort()).toEqual([...APPEND_ONLY_TABLES].sort());
    // Y todas son tablas espejo que la caja envía.
    for (const table of APPEND_ONLY_TABLES) expect(Object.values(MIRROR_TABLES)).toContain(table);
  });

  it('la nube conoce los 10 departamentos fijos de la caja', () => {
    const sql = readFileSync(fileURLToPath(new URL('../../../../../supabase/migrations/20261125000002_espejo.sql', import.meta.url)), 'utf8');
    const cloudIds = [...sql.matchAll(/\('([0-9a-f-]{36})', '([^']+)'\)/g)].map((m) => `${m[1]}|${m[2]}`).sort();
    const local = t.db.select().from(departments).all().map((d) => `${d.id}|${d.name}`).sort();
    expect(local).toHaveLength(10);
    expect(cloudIds).toEqual(local);
  });
});
