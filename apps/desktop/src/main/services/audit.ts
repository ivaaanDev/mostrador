import { randomUUID } from 'node:crypto';
import type { Db } from '../db';
import { auditLog, outbox } from '../db/schema';

export interface AuditEntry {
  readonly action: string;
  readonly operatorId?: string | null;
  readonly entity?: string;
  readonly entityId?: string;
  readonly data?: Record<string, unknown>;
}

export type Audit = (entry: AuditEntry) => void;

/**
 * Registra en la bitácora y deja el mismo registro en la cola de envío, en una sola transacción:
 * o quedan los dos o ninguno. El dueño lo verá en el celular cuando haya sincronización.
 */
export function createAudit(db: Db): Audit {
  return (entry) => {
    const row = {
      id: randomUUID(),
      at: new Date().toISOString(),
      operatorId: entry.operatorId ?? null,
      action: entry.action,
      entity: entry.entity ?? null,
      entityId: entry.entityId ?? null,
      data: entry.data ?? null,
    };
    db.transaction((tx) => {
      tx.insert(auditLog).values(row).run();
      tx.insert(outbox).values({ entity: 'audit_log', entityId: row.id, op: 'upsert', payload: row, createdAt: row.at }).run();
    });
  };
}
