// Comandos del celular a la caja (E4). El id lo genera el celular y se conserva en los reintentos: reenviar no duplica.
// Sin internet no se manda nada (no hay cola fuera de línea).

import { COMMAND_SCHEMAS, type CommandPayload } from '@pos/contracts';
import type { CommandKind } from '@pos/core';
import type { MonitorSource } from './source';
import { SourceError } from './source';
import type { CommandRow } from './types';

export const COMMAND_ERRORS: Record<string, string> = {
  SIN_ACCESO: 'Tu usuario no tiene acceso desde el celular.',
  SIN_PERMISO: 'Tu usuario no tiene permiso para hacer esto.',
  FORMATO: 'Revisa los datos: algo no está bien escrito.',
  NO_EXISTE: 'Esa comanda ya no existe.',
  ID_OCUPADO: 'Este envío ya se usó. Vuelve a intentarlo.',
  DEMASIADOS_PENDIENTES: 'Tienes muchos envíos esperando a la caja. Espera a que se apliquen.',
};
export const OFFLINE_MESSAGE = 'Sin internet. No se mandó nada.';
export const GENERIC_COMMAND_ERROR = 'No se pudo mandar. Intenta de nuevo.';

export class CommandSendError extends Error {
  constructor(readonly text: string, readonly code: string | null = null) {
    super(text);
    this.name = 'CommandSendError';
  }
}

/** Espera entre intentos cuando responde SIN_ACCESO justo después de dar acceso (la fila aún no llegó a la nube). */
export const NO_ACCESS_RETRY_MS = [1_000, 2_000, 4_000] as const;

export interface SendDeps {
  readonly online?: boolean;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly newId?: () => string;
  readonly retryMs?: readonly number[];
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function sendCommand<K extends CommandKind>(
  source: MonitorSource,
  kind: K,
  payload: CommandPayload<K>,
  deps: SendDeps = {},
  id: string = (deps.newId ?? (() => crypto.randomUUID()))(),
): Promise<CommandRow> {
  if (deps.online === false) throw new CommandSendError(OFFLINE_MESSAGE, 'OFFLINE');
  const parsed = COMMAND_SCHEMAS[kind].safeParse(payload);
  if (!parsed.success) throw new CommandSendError(COMMAND_ERRORS['FORMATO'] ?? GENERIC_COMMAND_ERROR, 'FORMATO');
  const sleep = deps.sleep ?? realSleep;
  const waits = deps.retryMs ?? NO_ACCESS_RETRY_MS;

  for (let attempt = 0; ; attempt += 1) {
    let result;
    try {
      result = await source.submitCommand(id, kind, parsed.data);
    } catch (e) {
      if (e instanceof SourceError && e.kind === 'network') throw new CommandSendError(OFFLINE_MESSAGE, 'OFFLINE');
      throw new CommandSendError(GENERIC_COMMAND_ERROR);
    }
    if (result.ok) return result.command;
    const wait = waits[attempt];
    if (result.code === 'SIN_ACCESO' && wait !== undefined) {
      await sleep(wait);
      continue;
    }
    throw new CommandSendError(COMMAND_ERRORS[result.code] ?? GENERIC_COMMAND_ERROR, result.code);
  }
}

export const commandStatusLabel = (c: Pick<CommandRow, 'status' | 'result'>): string =>
  c.status === 'pendiente' ? 'Esperando a la caja…' : (c.result?.message ?? (c.status === 'aplicado' ? 'Aplicado.' : 'Rechazado.'));
