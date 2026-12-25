// Lo único que habla con el sistema de impresión. La app usa `ElectronPrintDriver`; las e2e, `FakePrintDriver`.

import type { PrinterOption } from '@pos/contracts';
import type { RenderedTicket } from '../printing/layout';

export interface PrintJob {
  readonly kind: 'venta' | 'corte' | 'prueba';
  /** La venta del ticket; null en un corte o una prueba. */
  readonly saleId: string | null;
  readonly reprint: boolean;
  readonly deviceName: string;
  readonly ticket: RenderedTicket;
}

export interface PrintDriver {
  list(): Promise<PrinterOption[]>;
  /** Termina cuando el sistema aceptó el trabajo. Si `signal` se aborta (se acabó el tiempo), suelta todo y falla. */
  print(job: PrintJob, signal: AbortSignal): Promise<void>;
  /** El mismo HTML y las mismas opciones del modo elegido, a un PDF: para diagnosticar sin gastar papel. */
  toPdf(ticket: RenderedTicket): Promise<Buffer>;
}
