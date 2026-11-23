// Impresora de tickets. Todavía no hay impresora (F1 de la semana F): el cobro usa `NullPrinter`.
// Cuando llegue, se escribe otra implementación de `Printer` y se cambia en `services/index.ts`.

export interface ReceiptLine {
  readonly description: string;
  /** Piezas, o gramos si es granel. */
  readonly qty: number;
  readonly unit: 'pieza' | 'granel';
  readonly unitPriceCents: number;
  readonly amountCents: number;
}

export interface SaleReceipt {
  readonly folio: number;
  readonly createdAt: string;
  readonly operatorName: string;
  readonly lines: readonly ReceiptLine[];
  readonly totalCents: number;
  readonly roundingCents: number;
  readonly paidCents: number;
  readonly changeCents: number;
  readonly notes: string | null;
}

export interface Printer {
  /** ¿Hay una impresora lista para usarse? Si no, el cobro avisa «Impresora no configurada». */
  readonly configured: boolean;
  printSale(receipt: SaleReceipt): Promise<void>;
}

/** Sin impresora: no hace nada. */
export class NullPrinter implements Printer {
  readonly configured = false;
  async printSale(): Promise<void> {
    // Intencionalmente vacío.
  }
}
