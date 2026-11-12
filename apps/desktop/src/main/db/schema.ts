// Esquema local (SQLite). Fuente de verdad de la tienda; la nube es una réplica.
// Convenciones: ids UUID generados en la PC, fechas ISO-8601 en UTC, dinero en centavos (INTEGER),
// cantidades por kilo en gramos. Columnas en snake_case (casing configurado en drizzle).
//
// Para cambiar el esquema: edita este archivo y corre `npm run db:generate -w @pos/desktop`.
// Nunca edites una migración ya publicada; crea una nueva.

import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { Draft } from '@pos/contracts';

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

/** Caja abierta con su efectivo inicial. Una sola sin cerrar por PC; el corte que la cierra es de la D1. */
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
  },
  (t) => [index('cash_sessions_closed_idx').on(t.closedAt)],
);

/** Venta en curso. Se guarda en cada cambio: una caída o un cierre no la pierden. */
export const drafts = sqliteTable('drafts', {
  id: text().primaryKey(),
  operatorId: text().references(() => operators.id),
  data: text({ mode: 'json' }).$type<Draft>().notNull(),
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
