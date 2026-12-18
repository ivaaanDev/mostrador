// Impresora de tickets vista por los servicios (cobro, ventas, corte). La implementación real es `PrintingService`
// (`services/printing.ts`), que arma el ticket y lo manda por un `PrintDriver` (`devices/print-driver.ts`).

import type { CashCut } from '@pos/core';

export interface ReceiptLine {
  readonly description: string;
  /** Piezas, o gramos si es granel. */
  readonly qty: number;
  readonly unit: 'pieza' | 'granel';
  readonly unitPriceCents: number;
  readonly amountCents: number;
}

/** El ticket de una venta. Fecha, folio y cajero son SIEMPRE los de la venta. Nunca lleva costo. */
export interface SaleReceipt {
  readonly saleId: string;
  readonly folio: number;
  readonly createdAt: string;
  readonly operatorName: string;
  readonly lines: readonly ReceiptLine[];
  readonly totalCents: number;
  readonly roundingCents: number;
  readonly paidCents: number;
  readonly changeCents: number;
  /** Reimpresión (D2): el ticket dice «COPIA» y «Reimpreso: <printedAt>». */
  readonly reprint?: boolean;
  /** Cuándo se manda a imprimir (ISO en UTC). */
  readonly printedAt: string;
}

/** El corte para imprimir. `cut` ya viene redactado según los permisos de quien lo IMPRIME, no de quien lo cerró. */
export interface CashCutReceipt {
  readonly businessDate: string;
  readonly openedByName: string;
  readonly closedByName: string | null;
  readonly closedAt: string | null;
  readonly cut: CashCut;
  readonly countedCents: number | null;
  readonly differenceCents: number | null;
  readonly reprint?: boolean;
  readonly printedAt: string;
}

export interface Printer {
  /** ¿Hay una impresora elegida? Si no, lo que se pide a mano avisa «Impresora no configurada»; cobrar no avisa. */
  readonly configured: boolean;
  printSale(receipt: SaleReceipt): Promise<void>;
  printCashCut(receipt: CashCutReceipt): Promise<void>;
}

/** Una falla con un mensaje listo para el cajero (sin el nombre de la impresora: la bitácora sube a la nube). */
export class PrinterError extends Error {
  override readonly name = 'PrinterError';
}

/** «No se pudo imprimir el ticket.», con el motivo si se sabe. */
export const printFailureText = (base: string, err: unknown): string => (err instanceof PrinterError ? `${base} ${err.message}` : base);

/** Sin impresora: no hace nada. */
export class NullPrinter implements Printer {
  readonly configured = false;
  async printSale(): Promise<void> {
    // Intencionalmente vacío.
  }
  async printCashCut(): Promise<void> {
    // Intencionalmente vacío.
  }
}
