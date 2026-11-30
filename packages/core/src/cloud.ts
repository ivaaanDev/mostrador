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

/**
 * Tablas que en la nube solo admiten agregar: se envían con ON CONFLICT DO NOTHING. Una prueba (`cloud-mirror.test.ts`)
 * exige que esta lista coincida con los triggers `*_solo_agregar` de las migraciones de supabase/.
 */
export const APPEND_ONLY_TABLES: readonly MirrorTable[] = [
  'sale_lines',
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

// ------------------------------------------------------------------ sincronización (E2)

/** Una fila de `outbox` ya convertida a fila espejo. */
export interface OutboxItem {
  readonly outboxId: number;
  readonly table: MirrorTable;
  readonly row: Record<string, unknown>;
}

/** Una petición a la nube: filas de UNA tabla con las mismas claves. `outboxIds` incluye las deduplicadas. */
export interface SyncRequest {
  readonly table: MirrorTable;
  /** Solo agregar: ON CONFLICT DO NOTHING (ignoreDuplicates). */
  readonly appendOnly: boolean;
  readonly rows: Record<string, unknown>[];
  readonly outboxIds: number[];
}

/**
 * Agrupa filas de outbox (ya en orden de inserción) en peticiones, sin cambiar el orden:
 * solo se juntan tramos CONSECUTIVOS de la misma tabla y el mismo conjunto de claves (PostgREST rellena con NULL
 * las claves que faltan en algunas filas). Dentro de una petición un mismo id no puede repetirse (Postgres falla):
 * en upsert gana la última versión; en solo agregar, la primera (las demás serían ignoradas igual).
 */
export function planOutboxRequests(items: readonly OutboxItem[]): SyncRequest[] {
  const out: { req: SyncRequest; keys: string; byId: Map<string, number> }[] = [];
  for (const item of items) {
    const keys = Object.keys(item.row).sort().join(',');
    const last = out[out.length - 1];
    if (!last || last.req.table !== item.table || last.keys !== keys) {
      out.push({
        req: { table: item.table, appendOnly: isAppendOnlyTable(item.table), rows: [], outboxIds: [] },
        keys,
        byId: new Map(),
      });
    }
    const cur = out[out.length - 1]!;
    cur.req.outboxIds.push(item.outboxId);
    const id = String(item.row['id']);
    const at = cur.byId.get(id);
    if (at === undefined) {
      cur.byId.set(id, cur.req.rows.length);
      cur.req.rows.push(item.row);
    } else if (!cur.req.appendOnly) {
      cur.req.rows[at] = item.row;
    }
  }
  return out.map((o) => o.req);
}

export const SYNC_BACKOFF_FIRST_MS = 5_000;
export const SYNC_BACKOFF_MAX_MS = 300_000;

/** Espera tras `failures` fallos de red seguidos (1 → 5 s, 2 → 10 s, … tope 5 min). */
export function syncBackoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(SYNC_BACKOFF_MAX_MS, SYNC_BACKOFF_FIRST_MS * 2 ** (failures - 1));
}

/**
 * Error de la nube apto para guardar y mostrar: código + mensaje SIN valores. PostgREST pone el dato en
 * `details` y a veces entre comillas en `message`; aquí solo queda el texto de la regla.
 */
export function sanitizeCloudError(code: string | null | undefined, message: string | null | undefined): string {
  const text = (message ?? '')
    .replace(/"[^"]*"/g, '«…»')
    .replace(/'[^']*'/g, '«…»')
    .replace(/\([^)]*\)=\([^)]*\)/g, '(…)')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '«id»')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  const c = (code ?? '').trim().slice(0, 20);
  return [c, text].filter((s) => s !== '').join(': ') || 'error';
}

/**
 * Aviso de «la tienda ya tiene otra caja» (ADR-017). `idleSeconds` es el tiempo desde el último latido de la otra
 * caja, medido por el servidor; `null` si todavía no ha latido.
 */
export function otherDeviceMessage(idleSeconds: number | null): string {
  const base = 'Esta tienda ya tiene otra caja conectada';
  if (idleSeconds === null) return `${base} (sin latido todavía).`;
  if (idleSeconds < 60) return `${base} (último latido hace menos de 1 min).`;
  const minutes = Math.floor(idleSeconds / 60);
  if (minutes < 60) return `${base} (último latido hace ${minutes} min).`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${base} (último latido hace ${hours} h).`;
  return `${base} (último latido hace ${Math.floor(hours / 24)} días).`;
}
