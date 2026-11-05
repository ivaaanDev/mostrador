import type { ErrorCode } from '@pos/contracts';

/** Error esperado del negocio. Su mensaje se muestra tal cual al cajero. */
export class PosError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.name = 'PosError';
  }
}
