// Impresora falsa para las e2e: registra los trabajos en vez de imprimir. Nunca existe en la app instalada:
// `shouldUseFakePrinter` ni siquiera lee la variable si está empaquetada, y el constructor lo vuelve a revisar.

import type { PrinterOption } from '@pos/contracts';
import type { PrintDriver, PrintJob } from './print-driver';

export function shouldUseFakePrinter({ isPackaged, env }: { isPackaged: boolean; env: NodeJS.ProcessEnv }): boolean {
  if (isPackaged) return false;
  return Boolean(env['POS_FAKE_PRINTER'] && env['POS_DATA_DIR']);
}

export class FakePrintDriver implements PrintDriver {
  readonly jobs: PrintJob[] = [];
  printers: PrinterOption[] = [
    { name: 'Termica_58', displayName: 'Térmica 58' },
    { name: 'Termica_80', displayName: 'Térmica 80' },
  ];
  /** Las pruebas lo encienden para que el siguiente trabajo falle. */
  fail = false;

  constructor({ isPackaged }: { isPackaged: boolean }) {
    if (isPackaged) throw new Error('La impresora falsa es solo para pruebas.');
  }

  async list(): Promise<PrinterOption[]> {
    return this.printers;
  }

  async print(job: PrintJob): Promise<void> {
    if (this.fail) throw new Error('falla provocada');
    this.jobs.push(job);
  }
}
