// Esquema local (SQLite). Fuente de verdad de la tienda; la nube es una réplica.
// Convenciones: ids UUID generados en la PC, fechas ISO-8601 en UTC, dinero en centavos (INTEGER),
// cantidades por kilo en gramos. Columnas en snake_case (casing configurado en drizzle).
//
// Para cambiar el esquema: edita este archivo y corre `npm run db:generate -w @pos/desktop`.
// Nunca edites una migración ya publicada; crea una nueva.

import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { CASH_MOVEMENT_TYPES, REFUND_KINDS, type CashCutSnapshot } from '@pos/core';
import type { CommandResult, StoredTicket } from '@pos/contracts';

/** Configuración de la tienda y de esta PC (clave → valor). */
export const settings = sqliteTable('settings', {
  key: text().primaryKey(),
  value: text().notNull(),
  updatedAt: text().notNull(),
});

/**
 * Usuarios que operan la caja con usuario y contraseña (scrypt). Los cajeros no son usuarios de la nube
 * hasta que se les da acceso desde el celular (semana E). `password_hash` nunca sale de main.
 */
export const operators = sqliteTable('operators', {
  id: text().primaryKey(),
  name: text().notNull(),
  role: text({ enum: ['admin', 'cajero'] }).notNull(),
  passwordHash: text().notNull(),
  permissions: text({ mode: 'json' }).$type<string[]>().notNull(),
  active: integer({ mode: 'boolean' }).notNull().default(true),
  /** La siguiente vez que entre, main solo le deja cambiar su contraseña. */
  mustChangePassword: integer({ mode: 'boolean' }).notNull().default(false),
  /** Intentos fallidos seguidos. Vuelve a 0 al acertar o al vencer el bloqueo. */
  failedAttempts: integer().notNull().default(0),
  /** ISO en UTC. Mientras sea futura, el usuario no puede entrar. */
  lockedUntil: text(),
  /** Solo se guarda: la nube llega en la semana E. */
  mobileAccess: integer({ mode: 'boolean' }).notNull().default(false),
  createdAt: text().notNull(),
  updatedAt: text().notNull(),
});

/** Una caja, con su efectivo inicial. Una sola sin cerrar por PC. Al cerrar guarda el contado y la foto del corte (D1). */
export const cashSessions = sqliteTable(
  'cash_sessions',
  {
    id: text().primaryKey(),
    /** YYYY-MM-DD en America/Mexico_City. */
    businessDate: text().notNull(),
    openedAt: text().notNull(),
    openedBy: text().notNull().references(() => operators.id),
    /** Centavos, entero. */
    openingCents: integer().notNull(),
    closedAt: text(),
    closedBy: text().references(() => operators.id),
    countedCents: integer(),
    /** Lo esperado al cerrar (foto). Nulo mientras la caja está abierta. */
    expectedCents: integer(),
    /** Foto del corte al cerrar (`CashCutSnapshot`, completa). Un cambio posterior no la altera. */
    cutSummary: text({ mode: 'json' }).$type<CashCutSnapshot>(),
  },
  (t) => [index('cash_sessions_closed_idx').on(t.closedAt)],
);

/**
 * Entradas y salidas de efectivo de una caja. Solo se agrega (dos triggers de la migración 0005 lo imponen):
 * una corrección es un movimiento contrario, nunca una edición.
 */
export const cashMovements = sqliteTable(
  'cash_movements',
  {
    id: text().primaryKey(),
    cashSessionId: text().notNull().references(() => cashSessions.id),
    type: text({ enum: CASH_MOVEMENT_TYPES }).notNull(),
    amountCents: integer().notNull(),
    reason: text().notNull(),
    operatorId: text().notNull().references(() => operators.id),
    businessDate: text().notNull(),
    createdAt: text().notNull(),
  },
  (t) => [
    index('cash_movements_session_idx').on(t.cashSessionId, t.createdAt),
    check('cash_movements_type_ck', sql`${t.type} IN ('entrada', 'salida')`),
    check('cash_movements_amount_ck', sql`${t.amountCents} > 0`),
    check('cash_movements_reason_ck', sql`length(${t.reason}) BETWEEN 1 AND 120`),
  ],
);

/**
 * Un ticket abierto (la venta en curso o un pendiente). El `id` es el UUID del ticket y queda igual hasta
 * que se cobra o se elimina. Se guarda en cada cambio: una caída o un cierre no lo pierden.
 */
export const drafts = sqliteTable('drafts', {
  id: text().primaryKey(),
  operatorId: text().references(() => operators.id),
  data: text({ mode: 'json' }).$type<StoredTicket>().notNull(),
  updatedAt: text().notNull(),
});

/** Bitácora de auditoría: quién hizo qué y cuándo. Se replica a la nube para el monitor. */
export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text().primaryKey(),
    at: text().notNull(),
    operatorId: text(),
    action: text().notNull(),
    entity: text(),
    entityId: text(),
    data: text({ mode: 'json' }).$type<Record<string, unknown>>(),
  },
  (t) => [index('audit_log_at_idx').on(t.at)],
);

/** Cola de envío a la nube (patrón outbox). Se escribe en la misma transacción que el cambio. */
export const outbox = sqliteTable(
  'outbox',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    entity: text().notNull(),
    entityId: text().notNull(),
    op: text({ enum: ['upsert', 'delete'] }).notNull(),
    payload: text({ mode: 'json' }).$type<unknown>().notNull(),
    createdAt: text().notNull(),
    attempts: integer().notNull().default(0),
    lastError: text(),
    sentAt: text(),
  },
  (t) => [index('outbox_pending_idx').on(t.sentAt, t.id)],
);

export const PRODUCT_UNITS = ['pieza', 'granel'] as const;
export const STOCK_MOVEMENT_TYPES = ['inventario_inicial', 'entrada', 'ajuste', 'venta', 'cancelacion', 'devolucion'] as const;

/** Departamentos. `name_key` es el nombre sin acentos ni mayúsculas: ahí vive la unicidad. Nunca se borran. */
export const departments = sqliteTable(
  'departments',
  {
    id: text().primaryKey(),
    name: text().notNull(),
    nameKey: text().notNull(),
    active: integer({ mode: 'boolean' }).notNull().default(true),
    createdAt: text().notNull(),
    updatedAt: text().notNull(),
  },
  (t) => [uniqueIndex('departments_name_key_uq').on(t.nameKey)],
);

/**
 * Productos. Pieza se cuenta en piezas; granel en gramos y su precio es por kilo. Todo entero.
 * `stock_qty` es una caché: se mueve en la misma transacción que cada fila de `stock_movements`.
 */
export const products = sqliteTable(
  'products',
  {
    id: text().primaryKey(),
    description: text().notNull(),
    /** Descripción en minúsculas y sin acentos (`normalizeText`). La búsqueda usa esta columna. */
    searchText: text().notNull(),
    departmentId: text().notNull().references(() => departments.id),
    unit: text({ enum: PRODUCT_UNITS }).notNull(),
    costCents: integer(),
    priceCents: integer().notNull(),
    wholesalePriceCents: integer(),
    minStock: integer().notNull().default(0),
    stockQty: integer().notNull().default(0),
    active: integer({ mode: 'boolean' }).notNull().default(true),
    createdAt: text().notNull(),
    updatedAt: text().notNull(),
  },
  (t) => [
    index('products_search_text_idx').on(t.searchText),
    index('products_department_idx').on(t.departmentId),
    check('products_price_ck', sql`${t.priceCents} >= 0`),
    check('products_cost_ck', sql`${t.costCents} IS NULL OR ${t.costCents} >= 0`),
    check('products_wholesale_ck', sql`${t.wholesalePriceCents} IS NULL OR ${t.wholesalePriceCents} >= 0`),
    check('products_min_stock_ck', sql`${t.minStock} >= 0`),
  ],
);

/** Códigos de barras: texto (nunca número), varios por producto, únicos en toda la tienda. */
export const productBarcodes = sqliteTable(
  'product_barcodes',
  {
    id: text().primaryKey(),
    productId: text().notNull().references(() => products.id),
    code: text().notNull(),
    createdAt: text().notNull(),
  },
  (t) => [
    uniqueIndex('product_barcodes_code_uq').on(t.code),
    index('product_barcodes_product_idx').on(t.productId),
  ],
);

/**
 * Movimientos de existencia. Solo se agrega: dos triggers (en la migración 0002, no en el snapshot de Drizzle)
 * rechazan UPDATE y DELETE. La cantidad lleva signo.
 */
export const stockMovements = sqliteTable(
  'stock_movements',
  {
    id: text().primaryKey(),
    productId: text().notNull().references(() => products.id),
    type: text({ enum: STOCK_MOVEMENT_TYPES }).notNull(),
    qty: integer().notNull(),
    costCents: integer(),
    operatorId: text().notNull().references(() => operators.id),
    reason: text(),
    reference: text(),
    createdAt: text().notNull(),
  },
  (t) => [
    index('stock_movements_product_idx').on(t.productId, t.createdAt),
    check('stock_movements_qty_ck', sql`${t.qty} <> 0`),
  ],
);

export const TICKET_EVENT_TYPES = ['agregado', 'cantidad', 'mayoreo', 'borrado', 'ticket_eliminado', 'no_encontrado', 'cobrado'] as const;
export const TICKET_EVENT_SOURCES = ['escaner', 'busqueda', 'comun', 'teclado', 'celular'] as const;

/**
 * Bitácora del ticket: todo lo que se escaneó o agregó, aunque después se borre. Solo se agrega: dos triggers
 * (en la migración 0003, no en el snapshot de Drizzle) rechazan UPDATE y DELETE.
 * `qty` y `amount_cents` llevan signo: lo que entra al ticket es positivo y lo que sale, negativo.
 * 'cobrado' lo escribe la C3. `product_id`, descripción y código son una copia: el catálogo puede cambiar.
 */
export const ticketEvents = sqliteTable(
  'ticket_events',
  {
    id: text().primaryKey(),
    ticketId: text().notNull(),
    /** El renglón afectado. Nulo en 'no_encontrado'. */
    lineId: text(),
    businessDate: text().notNull(),
    type: text({ enum: TICKET_EVENT_TYPES }).notNull(),
    source: text({ enum: TICKET_EVENT_SOURCES }).notNull(),
    productId: text().references(() => products.id),
    description: text().notNull(),
    code: text(),
    /** Con signo. Piezas, o gramos si es granel. */
    qty: integer().notNull(),
    /** Precio unitario vigente (por kilo si es granel). */
    unitPriceCents: integer().notNull(),
    /** Solo en 'mayoreo': el precio unitario de antes. */
    previousUnitPriceCents: integer(),
    /** Con signo. */
    amountCents: integer().notNull(),
    operatorId: text().notNull().references(() => operators.id),
    createdAt: text().notNull(),
  },
  (t) => [
    index('ticket_events_day_operator_idx').on(t.businessDate, t.operatorId),
    index('ticket_events_ticket_idx').on(t.ticketId, t.createdAt),
  ],
);

export const SALE_STATUSES = ['cobrada', 'cancelada'] as const;

/**
 * Ventas cobradas. `folio` es consecutivo por PC (`device_id`), sin huecos, calculado dentro de la transacción del cobro.
 * Lo que se debe es `total_cents + rounding_cents` (el redondeo puede ser negativo; hoy es 0, PENDIENTE de la clienta).
 * Los CHECK ya contemplan redondeo y `cancelada` (la D2 cancela): cambiarlos después obliga a reconstruir la tabla.
 * La C3 escribe 'cobrada'; la D2 la pasa a 'cancelada' (con sus tres columnas de cancelación).
 */
export const sales = sqliteTable(
  'sales',
  {
    id: text().primaryKey(),
    folio: integer().notNull(),
    deviceId: text().notNull(),
    /** El ticket (fila de `drafts`) que se cobró. Un ticket se cobra una sola vez. */
    ticketId: text().notNull(),
    businessDate: text().notNull(),
    cashSessionId: text().notNull().references(() => cashSessions.id),
    operatorId: text().notNull().references(() => operators.id),
    totalCents: integer().notNull(),
    roundingCents: integer().notNull().default(0),
    paidCents: integer().notNull(),
    changeCents: integer().notNull(),
    notes: text(),
    status: text({ enum: SALE_STATUSES }).notNull().default('cobrada'),
    createdAt: text().notNull(),
    /** Solo al cancelar (D2): cuándo, quién y por qué. Es lo único de `sales` que cambia después de cobrar. */
    cancelledAt: text(),
    cancelledBy: text().references(() => operators.id),
    cancelReason: text(),
  },
  (t) => [
    uniqueIndex('sales_device_folio_uq').on(t.deviceId, t.folio),
    uniqueIndex('sales_ticket_uq').on(t.ticketId),
    index('sales_business_date_idx').on(t.businessDate),
    index('sales_cash_session_idx').on(t.cashSessionId),
    check('sales_total_ck', sql`${t.totalCents} >= 0`),
    check('sales_status_ck', sql`${t.status} IN ('cobrada', 'cancelada')`),
    check('sales_paid_ck', sql`${t.paidCents} >= ${t.totalCents} + ${t.roundingCents}`),
    check('sales_change_ck', sql`${t.changeCents} = ${t.paidCents} - (${t.totalCents} + ${t.roundingCents})`),
  ],
);

/**
 * Renglones de la venta, con precio, modo de precio y costo congelados. `cost_cents` es unitario (por kilo en granel);
 * `cost_total_cents` es el costo del renglón con el mismo redondeo que el importe (la D1 lo suma para la ganancia).
 * Ambos son nulos si el producto no tenía costo al cobrar.
 */
export const saleLines = sqliteTable(
  'sale_lines',
  {
    id: text().primaryKey(),
    saleId: text().notNull().references(() => sales.id),
    position: integer().notNull(),
    ticketLineId: text().notNull(),
    /** Nulo en un artículo común. */
    productId: text().references(() => products.id),
    code: text(),
    description: text().notNull(),
    unit: text({ enum: PRODUCT_UNITS }).notNull(),
    priceMode: text({ enum: ['menudeo', 'mayoreo'] }).notNull(),
    unitPriceCents: integer().notNull(),
    /** Piezas, o gramos si es granel. */
    qty: integer().notNull(),
    fixedAmountCents: integer(),
    discountCents: integer().notNull().default(0),
    amountCents: integer().notNull(),
    costCents: integer(),
    costTotalCents: integer(),
  },
  (t) => [
    uniqueIndex('sale_lines_sale_position_uq').on(t.saleId, t.position),
    index('sale_lines_product_idx').on(t.productId),
    check('sale_lines_qty_ck', sql`${t.qty} > 0`),
  ],
);

/**
 * Reembolsos de una venta (D2): devoluciones y cancelaciones. Se registran en la caja ABIERTA del momento
 * (`cash_session_id`), aunque la venta sea de otra caja: el corte resta lo reembolsado en SU caja. Solo se agrega
 * (dos triggers de la migración 0006 lo imponen). Una venta tiene a lo más una cancelación (índice único parcial).
 * `amount_cents` es la suma de sus renglones; la cancelación (o la devolución que deja la venta sin nada) suma
 * además el redondeo de la venta.
 */
export const saleRefunds = sqliteTable(
  'sale_refunds',
  {
    id: text().primaryKey(),
    saleId: text().notNull().references(() => sales.id),
    kind: text({ enum: REFUND_KINDS }).notNull(),
    cashSessionId: text().notNull().references(() => cashSessions.id),
    operatorId: text().notNull().references(() => operators.id),
    reason: text().notNull(),
    amountCents: integer().notNull(),
    /** Nulo si ningún renglón tenía costo. */
    costTotalCents: integer(),
    businessDate: text().notNull(),
    createdAt: text().notNull(),
  },
  (t) => [
    index('sale_refunds_sale_idx').on(t.saleId),
    index('sale_refunds_session_idx').on(t.cashSessionId),
    uniqueIndex('sale_refunds_one_cancel_uq').on(t.saleId).where(sql`${t.kind} = 'cancelacion'`),
    check('sale_refunds_kind_ck', sql`${t.kind} IN ('cancelacion', 'devolucion')`),
    check('sale_refunds_reason_ck', sql`length(${t.reason}) BETWEEN 1 AND 120`),
    check('sale_refunds_amount_ck', sql`${t.amountCents} >= 0`),
  ],
);

/** Renglones de un reembolso. `qty` en piezas, o gramos si es granel. Solo se agrega (triggers de la 0006). */
export const saleRefundLines = sqliteTable(
  'sale_refund_lines',
  {
    id: text().primaryKey(),
    refundId: text().notNull().references(() => saleRefunds.id),
    saleLineId: text().notNull().references(() => saleLines.id),
    qty: integer().notNull(),
    amountCents: integer().notNull(),
    costTotalCents: integer(),
  },
  (t) => [
    index('sale_refund_lines_refund_idx').on(t.refundId),
    index('sale_refund_lines_line_idx').on(t.saleLineId),
    check('sale_refund_lines_qty_ck', sql`${t.qty} > 0`),
    check('sale_refund_lines_amount_ck', sql`${t.amountCents} >= 0`),
  ],
);

/**
 * Estado del usuario espejo del celular (E3), por usuario de la caja. Sin contraseñas ni correos.
 * `linked_at`: ya existe el espejo en la nube. `pending`: hay que conciliarlo con `sync-user` (desactivar, activar,
 * quitar el acceso o cambiar el nombre) y todavía no se pudo. `last_error`: rechazo permanente, sin datos.
 */
export const mobileUserSync = sqliteTable('mobile_user_sync', {
  operatorId: text().primaryKey().references(() => operators.id),
  linkedAt: text(),
  pending: integer({ mode: 'boolean' }).notNull().default(false),
  attempts: integer().notNull().default(0),
  lastError: text(),
  updatedAt: text().notNull(),
});

/**
 * Comandos del celular que la caja ya resolvió (E4, ADR-016). El `id` es el del comando en la nube y es la llave de
 * idempotencia: si está aquí, no se aplica otra vez. Se escribe en la MISMA transacción que el cambio. `reported_at`
 * queda nulo hasta que la nube confirma `status` y `result`; mientras tanto se reintenta sin volver a aplicar.
 * `result` solo lleva el mensaje en español para el celular: nunca datos de la venta.
 */
export const appliedCommands = sqliteTable('applied_commands', {
  id: text().primaryKey(),
  kind: text().notNull(),
  /** Quien lo mandó (`store_users.id`, que es el `operators.id` de la caja). Sin llave foránea: puede no existir. */
  operatorId: text().notNull(),
  status: text({ enum: ['aplicado', 'rechazado'] }).notNull(),
  result: text({ mode: 'json' }).$type<CommandResult>().notNull(),
  appliedAt: text().notNull(),
  reportedAt: text(),
  reportAttempts: integer().notNull().default(0),
  reportError: text(),
});
