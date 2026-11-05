// Estado de los periféricos. Main es el único dueño del hardware; la ventana solo muestra el estado.
//
// Escáner: modo teclado (HID). No hay conexión que abrir ni perder; el estado "listo" significa que
// se probó con una lectura y se calibró el umbral de tiempo entre teclas.
//
// Impresora y cajón (cuando se compren), reglas para no repetir lo de Koko's:
//   - Nunca dejar un puerto abierto. Cada ticket: abrir → escribir → cerrar, o mandarlo al spooler
//     de Windows (RAW) para que el sistema operativo sea el dueño del dispositivo.
//   - Estados: sin-configurar → listo ⇄ desconectado/error, con reintento de espera creciente
//     (1 s, 2 s, 4 s… hasta 30 s). Un fallo de impresión nunca bloquea ni deshace una venta:
//     la venta se guarda y el ticket queda para reimprimir.
//   - El cajón se abre con un comando a la impresora (ESC p). Sin impresora no hay cajón electrónico.

import { calibrateMaxGap, DEFAULT_MAX_GAP_MS } from '@pos/core';
import type { DeviceStatus, DevicesStatus } from '@pos/contracts';
import type { Settings } from '../services/settings';

export class DeviceManager {
  #scanner: DeviceStatus;
  #maxGapMs: number;
  readonly #printer: DeviceStatus = {
    kind: 'impresora', label: 'Impresora', state: 'sin-configurar', detail: 'La tienda no imprime tickets por ahora.',
  };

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
    return { devices: [this.#scanner, this.#printer], scanner: { maxGapMs: this.#maxGapMs } };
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
