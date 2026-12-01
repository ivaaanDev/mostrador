// Política de actualizaciones: cuándo se puede reiniciar la caja para instalar una versión nueva.
// Nunca se reinicia a media venta; si no se puede, la actualización se instala al cerrar Mostrador.

export interface RestartContext {
  /** Tickets abiertos que ya tienen al menos un renglón. */
  readonly ticketsWithLines: number;
  /** El diálogo de cobro está abierto. */
  readonly chargeOpen: boolean;
}

/** Motivo en español por el que NO se puede reiniciar ahora, o `null` si se puede. */
export function restartBlockReason(ctx: RestartContext): string | null {
  const tail = 'La actualización se instalará al cerrar Mostrador.';
  if (ctx.chargeOpen) return `Hay un cobro abierto. Termina o cancela el cobro para reiniciar. ${tail}`;
  if (ctx.ticketsWithLines > 0) {
    const what = ctx.ticketsWithLines === 1 ? 'Hay 1 ticket con artículos' : `Hay ${ctx.ticketsWithLines} tickets con artículos`;
    return `${what}. Cóbralos o vacíalos para reiniciar. ${tail}`;
  }
  return null;
}

/** Cada cuánto se busca una versión nueva. */
export const UPDATE_CHECK_EVERY_MS = 6 * 3_600_000;
