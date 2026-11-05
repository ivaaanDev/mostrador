// Enrutador del escáner. Un solo escucha global decide a dónde va cada lectura:
//
//   - Si el foco está en un campo marcado como destino del escáner (data-scan="field": búsqueda en caja,
//     "código de barras" en inventario), la lectura entra a ese campo y él maneja su Enter.
//   - Donde se escribe un secreto el enrutador no interviene: campos de contraseña, lo marcado data-scan="off"
//     y el teclado de PIN (PinPad). No toma foto, no detecta lectura, no bloquea Enter y no revierte nada.
//   - Si el foco está en cualquier otro lado (un botón, el campo "nombre", nada), la lectura NO se queda ahí:
//     se deshace lo que alcanzó a escribirse, se bloquea su Enter (para que no "presione" un botón)
//     y se entrega a la pantalla activa (la última que llamó a useScanHandler).
//
// Así el mismo escáner agrega a la venta en Caja y busca o da de alta en Inventario, sin configurarlo.

import { createContext, useContext, useEffect, useEffectEvent, useMemo, useRef, type ReactNode } from 'react';
import { ScanDetector } from '@pos/core';

export interface ScanInfo {
  readonly avgGapMs: number;
}

export type ScanHandler = (code: string, info: ScanInfo) => void;

interface Registry {
  push(handler: ScanHandler): () => void;
  /** El detector está a media lectura: los atajos deben esperar. */
  isReading(at: number): boolean;
}

const ScannerContext = createContext<Registry | null>(null);

interface Snapshot {
  readonly el: HTMLInputElement | HTMLTextAreaElement;
  readonly value: string;
  readonly start: number | null;
  readonly end: number | null;
}

/** ¿El enrutador debe dejar pasar las teclas sin tocarlas? Contraseñas, data-scan="off" y el teclado de PIN. */
function isScanOff(active: Element | null): boolean {
  if (active instanceof HTMLInputElement && active.type === 'password') return true;
  if (active?.closest('[data-scan="off"]')) return true;
  // El PinPad escucha el teclado de toda la ventana: con el foco en el body o en un botón, sigue mandando él.
  const typingInField = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
  return !typingInField && document.querySelector('[data-scan="off"]') !== null;
}

function takeSnapshot(el: Element | null): Snapshot | null {
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) return null;
  return { el, value: el.value, start: el.selectionStart, end: el.selectionEnd };
}

/** Regresa el campo a como estaba antes de la lectura, avisando a React del cambio. */
function restoreSnapshot(snapshot: Snapshot | null): void {
  if (!snapshot || snapshot.el.value === snapshot.value) return;
  const proto = Object.getPrototypeOf(snapshot.el) as object;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(snapshot.el, snapshot.value);
  snapshot.el.dispatchEvent(new Event('input', { bubbles: true }));
  try {
    snapshot.el.setSelectionRange(snapshot.start, snapshot.end);
  } catch {
    // algunos tipos de input no permiten selección
  }
}

export function ScannerProvider({ maxGapMs, children }: { maxGapMs: number; children: ReactNode }) {
  const stack = useRef<ScanHandler[]>([]);
  const detector = useMemo(() => new ScanDetector({ maxGapMs }), [maxGapMs]);

  useEffect(() => {
    let snapshot: Snapshot | null = null;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
      if (isScanOff(document.activeElement)) {
        detector.reset();
        snapshot = null;
        return;
      }
      const step = detector.key(e.key, e.timeStamp, e.repeat);

      if (step.type === 'start') {
        // Foto del campo ANTES de que la primera tecla se escriba (fase de captura).
        // Si la ráfaga sigue a otra de cerca (tropiezo del sistema a media lectura), se conserva la foto más antigua
        // de la cadena, porque el código leído la incluye y todo lo que entró después de esa foto es de la lectura.
        if (step.chained && snapshot && snapshot.el === document.activeElement) return;
        snapshot = takeSnapshot(document.activeElement);
        return;
      }
      // Enter de una persona: no hubo lectura, así que la foto ya no sirve y no debe restaurarse después.
      if (step.type === 'enter') snapshot = null;
      if (step.type !== 'scan') return;

      const active = document.activeElement;
      if (active instanceof HTMLElement && active.dataset['scan'] === 'field') return;

      e.preventDefault();
      e.stopPropagation();
      restoreSnapshot(snapshot);
      snapshot = null;
      stack.current.at(-1)?.(step.code, { avgGapMs: step.avgGapMs });
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [detector]);

  const registry = useMemo<Registry>(() => ({
    push(handler) {
      stack.current.push(handler);
      return () => { stack.current = stack.current.filter((h) => h !== handler); };
    },
    isReading: (at) => detector.isReading(at),
  }), [detector]);

  return <ScannerContext.Provider value={registry}>{children}</ScannerContext.Provider>;
}

/** La pantalla o ventana emergente que lo llama recibe las lecturas mientras esté montada. */
export function useScanHandler(handler: ScanHandler, enabled = true): void {
  const registry = useContext(ScannerContext);
  const onScan = useEffectEvent(handler);
  useEffect(() => {
    if (!registry || !enabled) return undefined;
    return registry.push((code, info) => onScan(code, info));
  }, [registry, enabled]);
}

/** Para los atajos: `true` mientras el escáner está a media lectura. Sin escáner montado, siempre `false`. */
export function useScanBusy(): (at: number) => boolean {
  const registry = useContext(ScannerContext);
  return (at) => registry?.isReading(at) ?? false;
}
