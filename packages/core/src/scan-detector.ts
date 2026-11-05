// Detector de lecturas del escáner de código de barras en modo teclado (HID).
//
// El escáner "teclea" el código muy rápido (pocos ms entre teclas) y termina con Enter.
// Una persona tarda decenas o cientos de ms entre teclas. Con eso se distingue uno del otro
// sin importar en qué campo esté el foco. La lógica es pura (sin DOM) para poder probarla.

export interface ScanDetectorOptions {
  /** Máximo de ms entre teclas para considerarlas parte de una lectura. */
  readonly maxGapMs?: number;
  /** Largo mínimo de un código válido. */
  readonly minLength?: number;
  /** Teclas con las que el escáner termina la lectura (sufijo configurado en el escáner). */
  readonly terminators?: readonly string[];
}

export type ScanStep =
  /** Primera tecla de una posible lectura: es el momento de tomar una foto del campo enfocado. */
  | { readonly type: 'start' }
  | { readonly type: 'char' }
  /** Lectura completa. avgGapMs sirve para calibrar. */
  | { readonly type: 'scan'; readonly code: string; readonly avgGapMs: number }
  /** Enter (o terminador) de una persona: no es lectura. */
  | { readonly type: 'enter' }
  /** Tecla que no cuenta (Shift, Control, repetición por tecla sostenida...). */
  | { readonly type: 'ignore' };

export const DEFAULT_MAX_GAP_MS = 40;
export const DEFAULT_MIN_LENGTH = 4;

export class ScanDetector {
  readonly maxGapMs: number;
  readonly minLength: number;
  readonly terminators: readonly string[];

  #buffer = '';
  #lastAt = Number.NEGATIVE_INFINITY;
  #gaps: number[] = [];

  constructor(options: ScanDetectorOptions = {}) {
    this.maxGapMs = options.maxGapMs ?? DEFAULT_MAX_GAP_MS;
    this.minLength = options.minLength ?? DEFAULT_MIN_LENGTH;
    this.terminators = options.terminators ?? ['Enter'];
  }

  /**
   * Alimenta una tecla. `key` es KeyboardEvent.key, `at` el timestamp en ms
   * y `repeat` indica tecla sostenida (los escáneres nunca la mandan).
   */
  key(key: string, at: number, repeat = false): ScanStep {
    if (repeat) {
      this.reset();
      return { type: 'ignore' };
    }

    if (this.terminators.includes(key)) {
      const fast = at - this.#lastAt <= this.maxGapMs;
      const code = this.#buffer;
      const gaps = this.#gaps;
      this.reset();
      if (fast && code.length >= this.minLength) {
        const avgGapMs = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
        return { type: 'scan', code, avgGapMs };
      }
      return { type: 'enter' };
    }

    // Solo caracteres imprimibles. Los escáneres mandan Shift para las mayúsculas: se ignora sin cortar la lectura.
    if (key.length !== 1) return { type: 'ignore' };

    const gap = at - this.#lastAt;
    this.#lastAt = at;
    if (gap > this.maxGapMs) {
      this.#buffer = key;
      this.#gaps = [];
      return { type: 'start' };
    }
    this.#buffer += key;
    this.#gaps.push(gap);
    return { type: 'char' };
  }

  /** Hay una lectura a media captura: llegaron teclas hace menos de `maxGapMs`. */
  isReading(at: number): boolean {
    return this.#buffer.length > 0 && at - this.#lastAt <= this.maxGapMs;
  }

  reset(): void {
    this.#buffer = '';
    this.#gaps = [];
    this.#lastAt = Number.NEGATIVE_INFINITY;
  }
}

/**
 * Umbral recomendado a partir de una lectura de prueba (paso "Probar escáner" al abrir caja).
 * Margen de 2.5× el promedio medido, acotado entre 25 y 80 ms.
 */
export function calibrateMaxGap(avgGapMs: number): number {
  return Math.round(Math.min(80, Math.max(25, avgGapMs * 2.5)));
}
