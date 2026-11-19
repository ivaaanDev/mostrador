// Atajos de teclado de la ventana. Un solo hook que resuelve con el mapa de @pos/core,
// venga la tecla del teclado o del evento `shortcut` que main reenvía (F5 y F10 nunca llegan a la ventana).
//
// Reglas:
//   - No actúa con una ventana emergente abierta ni mientras el escáner está a media lectura.
//   - Enter nunca lo maneja: lo resuelve el enrutador del escáner o el campo enfocado.
//   - Supr, «+», «−» y las flechas ↑ ↓ con un campo enfocado que tiene texto son de ese texto, no del renglón:
//     con el buscador vacío mueven el ticket; con texto se escriben o mueven el cursor.
//   - Ctrl+P nunca abre la impresión de Chromium (un diálogo que roba el foco).

import { useEffect, useEffectEvent } from 'react';
import { eventToKey, findAction, type ShortcutAction, type ShortcutContext } from '@pos/core';
import { onEvent } from './ipc';
import { useScanBusy } from './scanner';

export type ShortcutHandlers<C extends ShortcutContext> = Partial<Record<ShortcutAction<C>, () => void>>;

const isDialogOpen = () => document.querySelector('.pos-overlay') !== null;

/** Teclas que, con texto en el campo enfocado, son de ese texto. */
const TEXT_KEYS = new Set(['Delete', '+', '-', 'ArrowUp', 'ArrowDown']);

const hasText = (el: Element | null) =>
  (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.value !== '';

export function useShortcuts<C extends ShortcutContext>(context: C, handlers: ShortcutHandlers<C>): void {
  const scanBusy = useScanBusy();

  const run = useEffectEvent((key: string, at: number): boolean => {
    if (key === 'Enter' || isDialogOpen() || scanBusy(at, key)) return false;
    if (TEXT_KEYS.has(key) && hasText(document.activeElement)) return false;
    const action = findAction(context, key);
    const handler = action ? handlers[action] : undefined;
    if (!handler) return false;
    handler();
    return true;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = eventToKey(e);
      if (!key) return;
      if (key === 'Ctrl+P') e.preventDefault();
      if (e.repeat) return;
      if (run(key, e.timeStamp)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    const off = onEvent('shortcut', ({ key }) => { run(key, performance.now()); });
    return () => {
      window.removeEventListener('keydown', onKey);
      off();
    };
  }, []);
}
