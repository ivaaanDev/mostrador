// Mapa único de atajos. Las teclas son las del sistema de la clienta (ver AGENTS.md).
// Cada contexto es independiente: la misma tecla puede significar otra cosa en otro contexto
// (F1 es «Ventas» en global y «Cobrar e imprimir» en el cobro), pero nunca se repite dentro de uno.
// Teclas en forma canónica: `F1`, `Ctrl+P`, `Insert`, `Delete`, `Ctrl+Shift+D`, `ArrowLeft`, `Enter`, `Escape`.
// `key: null` es una acción sin tecla por ahora.

export interface ShortcutDef {
  readonly key: string | null;
  /** Texto para mostrar en el botón o la pestaña. */
  readonly label: string;
  /** Solo existe en desarrollo (Diagnóstico). */
  readonly devOnly?: boolean;
}

export const SHORTCUTS = {
  global: {
    ventas: { key: 'F1', label: 'Ventas' },
    productos: { key: 'F3', label: 'Productos' },
    inventario: { key: 'F4', label: 'Inventario' },
    corte: { key: null, label: 'Corte' },
    ventasDelDia: { key: null, label: 'Ventas del día' },
    diagnostico: { key: 'Ctrl+Shift+D', label: 'Diagnóstico', devOnly: true },
  },
  venta: {
    agregar: { key: 'Enter', label: 'Agregar' },
    varios: { key: 'Insert', label: 'Varios' },
    articuloComun: { key: 'Ctrl+P', label: 'Artículo común' },
    buscar: { key: 'F10', label: 'Buscar' },
    mayoreo: { key: 'F11', label: 'Mayoreo' },
    entradas: { key: 'F7', label: 'Entradas' },
    salidas: { key: 'F8', label: 'Salidas' },
    borrarRenglon: { key: 'Delete', label: 'Borrar renglón' },
    cambiarTicket: { key: 'F5', label: 'Cambiar de ticket' },
    pendiente: { key: 'F6', label: 'Pendiente' },
    cobrar: { key: 'F12', label: 'Cobrar' },
    reimprimirUltimo: { key: 'F9', label: 'Reimprimir último ticket' },
    // «+» lo confirmó la clienta. «−» es una propuesta mientras ella no diga cómo resta cantidad:
    // cambiar la tecla es cambiar esta línea (ver `Venta.tsx`, `decrementSelected`).
    sumarUno: { key: '+', label: 'Sumar uno' },
    restarUno: { key: '-', label: 'Restar uno' },
    renglonAnterior: { key: 'ArrowUp', label: 'Renglón anterior' },
    renglonSiguiente: { key: 'ArrowDown', label: 'Renglón siguiente' },
  },
  cobro: {
    cobrarImprimir: { key: 'F1', label: 'Cobrar e imprimir' },
    cobrarSinImprimir: { key: 'F2', label: 'Cobrar sin imprimir' },
    notas: { key: 'F4', label: 'Notas' },
    cancelar: { key: 'Escape', label: 'Cancelar' },
    formaAnterior: { key: 'ArrowLeft', label: 'Forma de pago anterior' },
    formaSiguiente: { key: 'ArrowRight', label: 'Forma de pago siguiente' },
  },
  busqueda: {
    aceptar: { key: 'Enter', label: 'Aceptar' },
    cancelar: { key: 'Escape', label: 'Cancelar' },
  },
} as const satisfies Record<string, Record<string, ShortcutDef>>;

export type ShortcutContext = keyof typeof SHORTCUTS;
export type ShortcutAction<C extends ShortcutContext> = Extract<keyof (typeof SHORTCUTS)[C], string>;

export interface KeyEventLike {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph']);

/** Convierte un evento de teclado a la forma canónica del mapa. `null` si es solo un modificador. */
export function eventToKey(e: KeyEventLike): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const name = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  // Un símbolo («+», «?») ya trae el Shift dentro: en un teclado US «+» es Shift+=, en el numérico no hay Shift.
  const isSymbol = e.key.length === 1 && e.key !== ' ' && !/[\p{L}\p{N}]/u.test(e.key);
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey && !isSymbol) parts.push('Shift');
  parts.push(name);
  return parts.join('+');
}

/** La acción que tiene esa tecla en el contexto, o `null`. */
export function findAction<C extends ShortcutContext>(context: C, key: string): ShortcutAction<C> | null {
  const defs: Record<string, ShortcutDef> = SHORTCUTS[context];
  for (const [action, def] of Object.entries(defs)) if (def.key === key) return action as ShortcutAction<C>;
  return null;
}

const KEY_LABELS: Record<string, string> = {
  Insert: 'Ins', Delete: 'Supr', Escape: 'Esc', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
};

/** Texto de la tecla para mostrar («Supr», «Ins», «←»). */
export const keyLabel = (key: string): string => KEY_LABELS[key] ?? key;

/** Texto de la tecla de una acción, o `undefined` si no tiene. */
export function shortcutLabel<C extends ShortcutContext>(context: C, action: ShortcutAction<C>): string | undefined {
  const defs: Record<string, ShortcutDef> = SHORTCUTS[context];
  const key = defs[action]?.key;
  return key ? keyLabel(key) : undefined;
}
