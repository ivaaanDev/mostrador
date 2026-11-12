// Configuración inicial de la tienda en esta PC.
// Modo 'local': sin nube (desarrollo, o mientras se activa). La activación con la cuenta
// del dueño (modo 'nube') es el siguiente paso del plan: docs/PLAN.md, paso 2.

import { randomUUID } from 'node:crypto';
import type { SetupStatus } from '@pos/contracts';
import type { Db } from '../db';
import { operators, settings as settingsTable } from '../db/schema';
import { PosError } from '../errors';
import type { Audit } from './audit';
import { hashPassword } from './password';
import type { Settings } from './settings';
import { queueOperator } from './users';

export function setupStatus(settings: Settings): SetupStatus {
  const mode = settings.get('mode');
  return {
    configured: mode !== null,
    mode: mode === 'local' || mode === 'nube' ? mode : null,
    storeName: settings.get('store_name'),
  };
}

export async function createLocalStore(
  deps: { db: Db; settings: Settings; audit: Audit },
  input: { storeName: string; adminName: string; adminPassword: string },
): Promise<SetupStatus> {
  if (setupStatus(deps.settings).configured) throw new PosError('CONFLICTO', 'Esta PC ya tiene una tienda configurada.');

  const passwordHash = await hashPassword(input.adminPassword); // fuera de la transacción: es asíncrono
  const now = new Date().toISOString();
  const adminId = randomUUID();

  // Todo o nada: si algo falla, la PC queda sin configurar y se puede reintentar.
  deps.db.transaction((tx) => {
    const admin = tx.insert(operators).values({
      id: adminId, name: input.adminName, role: 'admin', passwordHash, permissions: [], createdAt: now, updatedAt: now,
    }).returning().get();
    queueOperator(tx, admin);
    const rows: Array<[string, string]> = [
      ['store_id', randomUUID()],
      ['device_id', randomUUID()],
      ['store_name', input.storeName],
      ['mode', 'local'],
    ];
    for (const [key, value] of rows) tx.insert(settingsTable).values({ key, value, updatedAt: now }).run();
  });
  deps.audit({ action: 'tienda.configurada', operatorId: adminId, data: { modo: 'local' } });

  return setupStatus(deps.settings);
}
