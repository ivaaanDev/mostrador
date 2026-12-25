// Impresión de tickets (F1, ADR-020): configuración, cola de trabajos, prueba y vista previa.
//
//   - La configuración vive en `settings` (`print_config`), solo en esta caja. No pasa por `outbox` ni por la bitácora,
//     que sí suben a la nube.
//   - Los trabajos salen de uno en uno. Una falla no detiene al siguiente, y a los 15 s se da por perdido.
//   - «Salió bien» significa que el sistema ACEPTÓ el trabajo, no que haya papel en la mano (ver TRAMPAS.md).

import { writeFile } from 'node:fs/promises';
import { PrintConfig, type DeviceStatus, type PrinterOption, type PrintPreview, type PrintResult } from '@pos/contracts';
import type { PrintDriver, PrintJob } from '../devices/print-driver';
import { PrinterError, printFailureText, type CashCutReceipt, type Printer, type SaleReceipt } from '../devices/printer';
import { PosError } from '../errors';
import type { Logger } from '../log';
import { renderCutTicket, renderSaleTicket, sampleReceipt } from '../printing/tickets';
import { PRINTER_NOT_CONFIGURED } from './sales';
import type { Settings } from './settings';

export const PRINT_TIMEOUT_MS = 15_000;

export interface PrintingDeps {
  readonly settings: Settings;
  readonly log: Pick<Logger, 'info' | 'warn'>;
  readonly driver: PrintDriver;
  /** El estado para la barra y la etiqueta de F1. */
  readonly onStatus: (status: DeviceStatus, printsOnCharge: boolean) => void;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

export class PrintingService implements Printer {
  #queue: Promise<unknown> = Promise.resolve();
  readonly #now: () => number;

  constructor(private readonly deps: PrintingDeps) {
    this.#now = deps.now ?? Date.now;
    this.#status('listo');
  }

  // ---------------------------------------------------------------- configuración

  /** Lo guardado, validado otra vez al leer. Si falta o no es válido, los valores por omisión (sin impresora). */
  config(): PrintConfig {
    const stored = this.deps.settings.get('print_config');
    if (stored !== null) {
      try {
        const parsed = PrintConfig.safeParse(JSON.parse(stored));
        if (parsed.success) return parsed.data;
      } catch { /* JSON dañado: igual que si no hubiera */ }
      this.deps.log.warn('[impresora] la configuración guardada no es válida; se usa la de por omisión');
    }
    return {
      deviceName: null, paperWidthMm: 80, paperMode: 'auto', margins: 'driver', printOnCharge: true, footer: '',
      header: { storeName: this.deps.settings.get('store_name') || 'Mi tienda', address: '', phone: '' },
    };
  }

  async save(input: PrintConfig): Promise<PrintConfig> {
    const parsed = PrintConfig.safeParse(input);
    if (!parsed.success) throw new PosError('VALIDACION', parsed.error.issues[0]?.message ?? 'Datos inválidos.');
    const next = parsed.data;
    // Elegir una impresora nueva exige que exista. La que ya estaba se respeta aunque ahora no aparezca.
    if (next.deviceName !== null && next.deviceName !== this.config().deviceName && !(await this.#exists(next.deviceName))) {
      throw new PosError('VALIDACION', 'Esa impresora ya no está en Windows. Actualiza la lista y elige otra.');
    }
    this.deps.settings.set('print_config', JSON.stringify(next));
    this.deps.log.info(`[impresora] configuración guardada (${next.deviceName === null ? 'sin impresora' : `${next.paperWidthMm} mm`})`);
    this.#status('listo');
    return next;
  }

  printers(): Promise<PrinterOption[]> {
    return this.deps.driver.list();
  }

  get configured(): boolean {
    return this.config().deviceName !== null;
  }

  printsOnCharge(): boolean {
    const { deviceName, printOnCharge } = this.config();
    return deviceName !== null && printOnCharge;
  }

  // ---------------------------------------------------------------- trabajos

  printSale(receipt: SaleReceipt): Promise<void> {
    const config = this.config();
    return this.#enqueue(config, { kind: 'venta', saleId: receipt.saleId, reprint: receipt.reprint ?? false, ticket: renderSaleTicket(receipt, config) });
  }

  printCashCut(receipt: CashCutReceipt): Promise<void> {
    const config = this.config();
    return this.#enqueue(config, { kind: 'corte', saleId: null, reprint: receipt.reprint ?? false, ticket: renderCutTicket(receipt, config) });
  }

  /** Imprime el ticket de ejemplo con la configuración guardada. */
  async test(): Promise<PrintResult> {
    const config = this.config();
    if (config.deviceName === null) return { printWarning: PRINTER_NOT_CONFIGURED };
    try {
      await this.#enqueue(config, { kind: 'prueba', saleId: null, reprint: false, ticket: renderSaleTicket(this.#sample(), config, 'TICKET DE PRUEBA') });
      return { printWarning: null };
    } catch (err) {
      return { printWarning: printFailureText('No se pudo imprimir la prueba.', err) };
    }
  }

  /** El mismo generador que imprime, con la configuración que se está editando. */
  preview(config: PrintConfig): PrintPreview {
    return renderSaleTicket(this.#sample(), config);
  }

  /** El PDF de prueba con la configuración que se está editando. `pick` pide la ruta (null = se canceló). No imprime. */
  async savePdf(config: PrintConfig, pick: () => Promise<string | null>): Promise<{ path: string | null }> {
    const parsed = PrintConfig.safeParse(config);
    if (!parsed.success) throw new PosError('VALIDACION', parsed.error.issues[0]?.message ?? 'Datos inválidos.');
    const path = await pick();
    if (path === null) return { path: null };
    try {
      await writeFile(path, await this.deps.driver.toPdf(renderSaleTicket(this.#sample(), parsed.data, 'TICKET DE PRUEBA')));
    } catch (err) {
      this.deps.log.warn('[impresora] no se pudo guardar el PDF de prueba', err);
      throw new PosError('VALIDACION', 'No se pudo guardar el PDF. Revisa la carpeta y vuelve a intentar.');
    }
    return { path };
  }

  #sample(): SaleReceipt {
    return sampleReceipt(new Date(this.#now()).toISOString());
  }

  async #enqueue(config: PrintConfig, job: Omit<PrintJob, 'deviceName'>): Promise<void> {
    const { deviceName } = config;
    if (deviceName === null) throw new PrinterError('No hay impresora elegida.');
    const done = this.#queue.then(() => this.#run({ ...job, deviceName }));
    this.#queue = done.catch(() => undefined);
    return done;
  }

  async #run(job: PrintJob): Promise<void> {
    const abort = new AbortController();
    const timeoutMs = this.deps.timeoutMs ?? PRINT_TIMEOUT_MS;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.deps.driver.print(job, abort.signal),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            const late = new PrinterError('La impresora no respondió. Revisa si el ticket salió antes de reimprimir.');
            reject(late);
            abort.abort(late);
          }, timeoutMs);
        }),
      ]);
      this.#status('listo');
    } catch (err) {
      this.deps.log.warn(`[impresora] falló un trabajo (${job.kind})`, err);
      this.#status('error');
      if (!(err instanceof PrinterError) && !(await this.#exists(job.deviceName))) {
        throw new PrinterError('La impresora guardada ya no está en Windows.', { cause: err });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------------------------------------------------------------- internos

  /** Si no se puede pedir la lista, no se afirma que falte. */
  async #exists(name: string): Promise<boolean> {
    try {
      return (await this.deps.driver.list()).some((p) => p.name === name);
    } catch {
      return true;
    }
  }

  #status(state: 'listo' | 'error'): void {
    const base = { kind: 'impresora', label: 'Impresora' } as const;
    const status: DeviceStatus = !this.configured
      ? { ...base, state: 'sin-configurar', detail: 'No hay impresora elegida.' }
      : state === 'listo'
        ? { ...base, state, detail: 'Imprime por el driver de Windows.' }
        : { ...base, state, detail: 'El último ticket no se pudo imprimir.' };
    this.deps.onStatus(status, this.printsOnCharge());
  }
}
