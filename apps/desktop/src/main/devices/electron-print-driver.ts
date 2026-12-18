// Imprime por el driver del sistema (ADR-020): ventana oculta, sin JavaScript, y `webContents.print` silencioso.
// Una ventana por trabajo, que se destruye siempre. No hay puerto abierto que se pueda «desconectar».

import { BrowserWindow, type WebContents } from 'electron';
import type { PrinterOption } from '@pos/contracts';
import type { PrintDriver, PrintJob } from './print-driver';

const MICRONS_PER_MM = 1000;

export class ElectronPrintDriver implements PrintDriver {
  /** `contents`: la ventana principal, que es quien puede pedir la lista de impresoras. */
  constructor(private readonly contents: () => WebContents | null) {}

  async list(): Promise<PrinterOption[]> {
    const contents = this.contents();
    if (!contents || contents.isDestroyed()) return [];
    const printers = await contents.getPrintersAsync();
    return printers.map((p) => ({ name: p.name, displayName: p.displayName || p.name }));
  }

  async print(job: PrintJob, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const win = new BrowserWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false, devTools: false,
        partition: 'impresion', // en memoria, separada de la ventana de la caja
      },
    });
    try {
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event) => event.preventDefault());
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        win.webContents.once('render-process-gone', (_event, details) => reject(new Error(`ventana de impresión caída: ${details.reason}`)));
        win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(job.ticket.html)}`).then(() => {
          if (signal.aborted || win.isDestroyed()) return;
          win.webContents.print({
            silent: true,
            deviceName: job.deviceName,
            margins: { marginType: 'none' },
            pageSize: { width: job.ticket.widthMm * MICRONS_PER_MM, height: Math.ceil(job.ticket.heightMm * MICRONS_PER_MM) },
          }, (success, failureReason) => (success ? resolve() : reject(new Error(failureReason || 'impresión rechazada'))));
        }).catch(reject);
      });
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  }
}
