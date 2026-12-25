// Estado de los periféricos. Main es el único dueño del hardware; la ventana solo muestra el estado.
//
// Escáner: modo teclado (HID). No hay conexión que abrir ni perder; el estado "listo" significa que
// se probó con una lectura y se calibró el umbral de tiempo entre teclas.
//
// Impresora (F1, ADR-020): se imprime por el driver de Windows, un trabajo a la vez y sin puerto abierto. Aquí solo se
// guarda su estado, que manda `PrintingService`. El cajón es de palanca: no se maneja.

import { calibrateMaxGap, DEFAULT_MAX_GAP_MS } from '@pos/core';
import type { DeviceStatus, DevicesStatus } from '@pos/contracts';
import type { Settings } from '../services/settings';

export class DeviceManager {
  #scanner: DeviceStatus;
  #maxGapMs: number;
  #printer: DeviceStatus = { kind: 'impresora', label: 'Impresora', state: 'sin-configurar', detail: 'No hay impresora elegida.' };
  #printsOnCharge = false;

  constructor(
    private readonly settings: Settings,
    private readonly emit: (status: DevicesStatus) => void,
  ) {
    const stored = Number(settings.get('scanner_max_gap_ms'));
    this.#maxGapMs = Number.isFinite(stored) && stored > 0 ? stored : DEFAULT_MAX_GAP_MS;
    this.#scanner = {
      kind: 'escaner', label: 'Escáner', state: 'sin-probar', detail: 'Escanea cualquier producto para probarlo.',
    };
  }

  status(): DevicesStatus {
    return { devices: [this.#scanner, this.#printer], scanner: { maxGapMs: this.#maxGapMs }, printer: { printsOnCharge: this.#printsOnCharge } };
  }

  setPrinter(printer: DeviceStatus, printsOnCharge: boolean): void {
    this.#printer = printer;
    this.#printsOnCharge = printsOnCharge;
    this.emit(this.status());
  }

  /** La ventana reporta una lectura de prueba: se calibra el umbral y se marca como listo. */
  reportTestScan(code: string, avgGapMs: number): DevicesStatus {
    this.#maxGapMs = calibrateMaxGap(avgGapMs);
    this.settings.set('scanner_max_gap_ms', String(this.#maxGapMs));
    this.#scanner = {
      kind: 'escaner',
      label: 'Escáner',
      state: 'listo',
      detail: `Probado con ${code} (${Math.round(avgGapMs)} ms entre teclas).`,
    };
    const status = this.status();
    this.emit(status);
    return status;
  }
}
