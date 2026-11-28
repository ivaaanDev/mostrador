// Comandos del celular (E4, ADR-016). El celular los pide por `submit_command` y la caja los aplica.
// Este es el único lugar donde TypeScript dice qué tipos hay y qué permiso pide cada uno; la migración de SQL
// (`command_kinds`) debe decir lo mismo, y `commands.sql.test.ts` falla si difiere.

import type { Permission } from './permissions';

export const COMMAND_PERMISSION = {
  'comanda.crear': 'venta.cobrar',
  'comanda.cancelar': 'venta.eliminarTicket',
  'caja.entrada': 'caja.entrada',
  'caja.salida': 'caja.salida',
  'caja.cerrar': 'caja.corte',
} as const satisfies Record<string, Permission>;

export type CommandKind = keyof typeof COMMAND_PERMISSION;

export const COMMAND_KINDS = Object.keys(COMMAND_PERMISSION) as CommandKind[];

export const isCommandKind = (value: string): value is CommandKind => Object.hasOwn(COMMAND_PERMISSION, value);

/** Tope de comandos pendientes por usuario del celular (lo exige `submit_command`). */
export const MAX_PENDING_COMMANDS = 30;
