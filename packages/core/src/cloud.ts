// Contrato entre `outbox` (caja) y las tablas espejo de Supabase.
// La caja guarda cada cambio como { entity, payload } con claves camelCase. La nube acepta ese payload
// tal cual: la única transformación es mecánica (camelCase → snake_case de las claves de primer nivel,
// `store_id` y el nombre de la tabla). Lo usará la sincronización (E2); una prueba en `desktop`
// comprueba que cada payload real cabe en su tabla.

/** Entidad de `outbox` → tabla espejo. `operators` se llama `store_users` en la nube. */
export const MIRROR_TABLES = {
  operators: 'store_users',
  departments: 'departments',
  products: 'products',
  stock_movements: 'stock_movements',
  ticket_events: 'ticket_events',
  sales: 'sales',
  sale_lines: 'sale_lines',
  sale_refunds: 'sale_refunds',
  sale_refund_lines: 'sale_refund_lines',
  cash_sessions: 'cash_sessions',
  cash_movements: 'cash_movements',
  audit_log: 'audit_log',
} as const;

export type MirrorEntity = keyof typeof MIRROR_TABLES;
export type MirrorTable = (typeof MIRROR_TABLES)[MirrorEntity];

/** Tablas que en la nube (igual que en la caja) solo admiten agregar: se envían con ON CONFLICT DO NOTHING. */
export const APPEND_ONLY_TABLES: readonly MirrorTable[] = [
  'stock_movements',
  'ticket_events',
  'cash_movements',
  'sale_refunds',
  'sale_refund_lines',
  'audit_log',
];

/** Columnas que identifican una fila en el upsert. */
export const MIRROR_CONFLICT_TARGET = 'store_id,id';

export const isMirrorEntity = (entity: string): entity is MirrorEntity =>
  Object.prototype.hasOwnProperty.call(MIRROR_TABLES, entity);

export const isAppendOnlyTable = (table: MirrorTable): boolean => APPEND_ONLY_TABLES.includes(table);

export const toSnakeCase = (key: string): string => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export interface MirrorRow {
  readonly table: MirrorTable;
  readonly row: Record<string, unknown>;
}

/** Payload de `outbox` → fila de la tabla espejo. Solo cambian los nombres de las claves de primer nivel. */
export function toMirrorRow(entity: string, payload: unknown, storeId: string): MirrorRow {
  if (!isMirrorEntity(entity)) throw new Error(`La entidad «${entity}» no tiene tabla espejo.`);
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error(`El payload de «${entity}» no es un objeto.`);
  }
  const row: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value !== undefined) row[toSnakeCase(key)] = value;
  }
  // Al final, para que ningún payload pueda mandar la fila a otra tienda.
  row['store_id'] = storeId;
  return { table: MIRROR_TABLES[entity], row };
}
