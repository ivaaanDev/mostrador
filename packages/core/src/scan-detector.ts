// Detector de lecturas del escáner de código de barras en modo teclado (HID).
//
// El escáner "teclea" el código muy rápido (pocos ms entre teclas) y termina con Enter.
// Una persona tarda decenas o cientos de ms entre teclas. Con eso se distingue uno del otro
// sin importar en qué campo esté el foco. La lógica es pura (sin DOM) para poder probarla.

export interface ScanDetectorOptions {
  /** Máximo de ms entre teclas para considerarlas parte de una lectura. */
  readonly maxGapMs?: number;
  /**
   * Pausa más larga que se tolera dentro de una lectura ya en marcha (el sistema se trabó un momento).
   * Solo cuenta si la ráfaga ya trae `MIN_BURST_GAPS` intervalos rápidos seguidos.
   */
  readonly maxStallMs?: number;
  /** Largo mínimo de un código válido. */
  readonly minLength?: number;
  /** Teclas con las que el escáner termina la lectura (sufijo configurado en el escáner). */
  readonly terminators?: readonly string[];
}

export type ScanStep =
  /**
   * Primera tecla de una posible lectura: es el momento de tomar una foto del campo enfocado.
   * `chained` indica que sigue de cerca (≤ `maxStallMs`) a una ráfaga previa que tuvo al menos un intervalo rápido:
   * si resulta ser una lectura, el código incluye esa ráfaga previa, así que se conserva la foto anterior.
   */
  | { readonly type: 'start'; readonly chained?: true }
  | { readonly type: 'char' }
  /** Lectura completa. avgGapMs sirve para calibrar. */
  | { readonly type: 'scan'; readonly code: string; readonly avgGapMs: number }
  /** Enter (o terminador) de una persona: no es lectura. */
  | { readonly type: 'enter' }
  /** Tecla que no cuenta (Shift, Control, repetición por tecla sostenida...). */
  | { readonly type: 'ignore' };

export const DEFAULT_MAX_GAP_MS = 40;
export const DEFAULT_MIN_LENGTH = 4;
export const DEFAULT_MAX_STALL_MS = 300;
/**
 * Intervalos rápidos seguidos (4 caracteres) que hacen falta para tolerar un tropiezo.
 * Con menos no se distingue de una persona: quien teclea rápido junta dos o tres letras en menos de 40 ms.
 */
export const MIN_BURST_GAPS = 3;

export class ScanDetector {
  readonly maxGapMs: number;
  readonly maxStallMs: number;
  readonly minLength: number;
  readonly terminators: readonly string[];

  #buffer = '';
  #lastAt = Number.NEGATIVE_INFINITY;
  /** Solo intervalos rápidos: los tropiezos no entran, para no estropear la calibración. */
  #gaps: number[] = [];
  /** Intervalos rápidos seguidos desde el inicio de la ráfaga o desde el último tropiezo. */
  #run = 0;
  /** Ráfagas encadenadas anteriores (con sus intervalos rápidos): forman parte del código si esto es una lectura. */
  #prefix = '';
  #prefixGaps: number[] = [];

  constructor(options: ScanDetectorOptions = {}) {
    this.maxGapMs = options.maxGapMs ?? DEFAULT_MAX_GAP_MS;
    this.maxStallMs = Math.max(this.maxGapMs, options.maxStallMs ?? DEFAULT_MAX_STALL_MS);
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
      const fast = this.#continues(at);
      const tail = this.#buffer;
      const code = this.#prefix + tail;
      const gaps = [...this.#prefixGaps, ...this.#gaps];
      this.reset();
      // La parte final debe valer por sí sola: dos letras rápidas de una persona no se vuelven código por encadenarse.
      if (fast && tail.length >= this.minLength) {
        const avgGapMs = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
        return { type: 'scan', code, avgGapMs };
      }
      return { type: 'enter' };
    }

    // Solo caracteres imprimibles. Los escáneres mandan Shift para las mayúsculas: se ignora sin cortar la lectura.
    if (key.length !== 1) return { type: 'ignore' };

    const gap = at - this.#lastAt;
    this.#lastAt = at;
    if (gap <= this.maxGapMs) {
      this.#buffer += key;
      this.#gaps.push(gap);
      this.#run += 1;
      return { type: 'char' };
    }
    if (this.#run >= MIN_BURST_GAPS && gap <= this.maxStallMs) {
      // Tropiezo del sistema a media lectura: la ráfaga sigue, y su pausa no cuenta como intervalo.
      this.#buffer += key;
      this.#run = 0;
      return { type: 'char' };
    }
    // Pausa que no se tolera dentro de la ráfaga. Si la anterior tuvo un intervalo rápido y esto llega pronto,
    // se encadena (tropiezo después de 2 o 3 caracteres, donde no se distingue de una persona rápida).
    const chained = this.#gaps.length >= 1 && gap <= this.maxStallMs;
    this.#prefix = chained ? this.#prefix + this.#buffer : '';
    this.#prefixGaps = chained ? [...this.#prefixGaps, ...this.#gaps] : [];
    this.#buffer = key;
    this.#gaps = [];
    this.#run = 0;
    return chained ? { type: 'start', chained: true } : { type: 'start' };
  }

  /** Hay una lectura a media captura: llegaron teclas hace menos de `maxGapMs` (o un tropiezo tolerado). */
  isReading(at: number): boolean {
    return this.#buffer.length > 0 && this.#continues(at);
  }

  /**
   * Ya van al menos dos teclas seguidas y rápidas. Una tecla suelta (la primera de una lectura, o la de una persona)
   * todavía no es una ráfaga: así «+» y «−» pueden ser atajos y aun así un código con «-» adentro sigue siendo código.
   */
  isBurst(at: number): boolean {
    return this.#buffer.length >= 2 && this.#continues(at);
  }

  /** ¿Una tecla que llega en `at` sigue la ráfaga en curso? */
  #continues(at: number): boolean {
    const gap = at - this.#lastAt;
    return gap <= this.maxGapMs || (this.#run >= MIN_BURST_GAPS && gap <= this.maxStallMs);
  }

  reset(): void {
    this.#buffer = '';
    this.#gaps = [];
    this.#run = 0;
    this.#prefix = '';
    this.#prefixGaps = [];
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
