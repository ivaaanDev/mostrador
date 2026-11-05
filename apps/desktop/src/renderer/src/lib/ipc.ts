// Llamadas a main desde la ventana. Solo tipos de @pos/contracts: zod no viaja a la ventana.

import type { Channel, ErrorCode, EventName, EventPayload, InputArgs, Output } from '@pos/contracts';

export class PosError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.name = 'PosError';
  }
}

/** Llama a un canal y devuelve el dato, o lanza PosError con un mensaje listo para mostrar. */
export async function call<C extends Channel>(channel: C, ...args: InputArgs<C>): Promise<Output<C>> {
  const result = await window.pos.invoke(channel, ...args);
  if (!result.ok) throw new PosError(result.error.code, result.error.message);
  return result.data;
}

export const onEvent = <E extends EventName>(event: E, listener: (payload: EventPayload<E>) => void): (() => void) =>
  window.pos.on(event, listener);

export const errorMessage = (err: unknown): string =>
  err instanceof PosError ? err.message : 'Ocurrió un error inesperado.';
