// Comandos del celular (E4, ADR-016): lo que la caja revalida con zod antes de aplicar. La nube ya validó la forma
// (`command_payload_error` en SQL), pero la caja no se fía: vuelve a revisar todo con estas mismas reglas.
//
// Los ids son `guid` (cualquier UUID con forma válida), igual que la expresión de SQL, no `uuid` estricto de zod.
// Las llaves son exactas (`strict`): el celular no manda precios, totales ni nada que la caja decide.

import { z } from 'zod';
import { COMMAND_KINDS, type CommandKind } from '@pos/core';

const Guid = z.guid();
const Cents = z.number().int().min(0).max(100_000_000_000);

const ComandaLine = z.object({
  productId: Guid,
  qty: z.number().int().min(1).max(100_000).optional(),
  grams: z.number().int().min(1).max(10_000_000).optional(),
}).strict().refine((line) => (line.qty === undefined) !== (line.grams === undefined), 'Piezas o gramos, no los dos ni ninguno.');

const Movement = z.object({
  cashSessionId: Guid,
  amountCents: Cents.min(1),
  reason: z.string().trim().min(1).max(120),
}).strict();

export const COMMAND_SCHEMAS = {
  'comanda.crear': z.object({ lines: z.array(ComandaLine).min(1).max(500), note: z.string().max(120).optional() }).strict(),
  'comanda.cancelar': z.object({ commandId: Guid }).strict(),
  'caja.entrada': Movement,
  'caja.salida': Movement,
  'caja.cerrar': z.object({ cashSessionId: Guid, countedCents: Cents }).strict(),
} as const satisfies Record<CommandKind, z.ZodType>;

export type CommandPayload<K extends CommandKind> = z.infer<(typeof COMMAND_SCHEMAS)[K]>;

/** Un comando como lo devuelve la nube (`store_commands`). El payload se valida después, según el tipo. */
export const StoreCommandRow = z.object({
  id: Guid,
  kind: z.enum(COMMAND_KINDS as [CommandKind, ...CommandKind[]]),
  payload: z.unknown(),
  created_by: Guid,
  created_at: z.string(),
});
export type StoreCommandRow = z.infer<typeof StoreCommandRow>;

/** Lo que ve el celular al terminar un comando. El mensaje va en español y no lleva datos ajenos. */
export interface CommandResult {
  readonly message: string;
  /** `comanda.crear`: el número del ticket nuevo en la caja. */
  readonly ticketNumber?: number;
  /** `caja.cerrar`: contado menos esperado, en centavos. */
  readonly differenceCents?: number;
}
