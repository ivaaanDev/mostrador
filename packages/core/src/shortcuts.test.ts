import { describe, expect, it } from 'vitest';
import { SHORTCUTS, eventToKey, findAction, keyLabel, shortcutLabel, type ShortcutDef } from './shortcuts';

const contexts = Object.entries(SHORTCUTS) as Array<[string, Record<string, ShortcutDef>]>;
const keysOf = (defs: Record<string, ShortcutDef>) =>
  Object.values(defs).flatMap((d) => (d.key ? [d.key] : []));

describe('mapa de atajos', () => {
  it('ninguna tecla se repite dentro de un contexto', () => {
    for (const [name, defs] of contexts) {
      const keys = keysOf(defs);
      expect(new Set(keys).size, `contexto ${name}`).toBe(keys.length);
    }
  });

  it('ninguna tecla global choca con una de venta', () => {
    const venta = new Set(keysOf(SHORTCUTS.venta));
    for (const key of keysOf(SHORTCUTS.global)) expect(venta.has(key), key).toBe(false);
  });

  it('cada acción tiene su etiqueta para el botón', () => {
    for (const [name, defs] of contexts) {
      for (const [action, def] of Object.entries(defs)) {
        expect(def.label.trim().length, `${name}.${action}`).toBeGreaterThan(0);
      }
    }
  });

  it('F10 y Alt solo se usan donde se indicó', () => {
    for (const [name, defs] of contexts) {
      for (const [action, def] of Object.entries(defs)) {
        if (def.key === 'F10') expect(`${name}.${action}`).toBe('venta.buscar');
        expect(def.key?.includes('Alt') ?? false, `${name}.${action}`).toBe(false);
      }
    }
  });

  it('F5 y F10 son de venta y F2 de global sigue libre', () => {
    expect(findAction('venta', 'F5')).toBe('cambiarTicket');
    expect(findAction('venta', 'F10')).toBe('buscar');
    expect(findAction('global', 'F2')).toBeNull();
  });

  it('F9 reimprime el último ticket y no se usa en ningún otro contexto', () => {
    expect(findAction('venta', 'F9')).toBe('reimprimirUltimo');
    for (const context of ['global', 'cobro', 'busqueda'] as const) expect(findAction(context, 'F9'), context).toBeNull();
  });

  it('Corte no tiene tecla por ahora', () => {
    expect(SHORTCUTS.global.corte.key).toBeNull();
    expect(shortcutLabel('global', 'corte')).toBeUndefined();
  });
});

describe('teclas', () => {
  it('convierte eventos a la forma canónica', () => {
    expect(eventToKey({ key: 'F5' })).toBe('F5');
    expect(eventToKey({ key: 'p', ctrlKey: true })).toBe('Ctrl+P');
    expect(eventToKey({ key: 'D', ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+D');
    expect(eventToKey({ key: 'Delete' })).toBe('Delete');
    expect(eventToKey({ key: 'Shift', shiftKey: true })).toBeNull();
  });

  it('«+» y «−» se reconocen con o sin Shift (teclado US, latinoamericano y numérico)', () => {
    expect(eventToKey({ key: '+', shiftKey: true })).toBe('+');
    expect(eventToKey({ key: '+' })).toBe('+');
    expect(eventToKey({ key: '-' })).toBe('-');
    expect(findAction('venta', eventToKey({ key: '+', shiftKey: true }) ?? '')).toBe('sumarUno');
    expect(findAction('venta', eventToKey({ key: '+' }) ?? '')).toBe('sumarUno');
    expect(findAction('venta', '-')).toBe('restarUno');
    expect(findAction('venta', 'ArrowUp')).toBe('renglonAnterior');
    expect(findAction('venta', 'ArrowDown')).toBe('renglonSiguiente');
    // Las letras y los espacios sí conservan Shift.
    expect(eventToKey({ key: ' ', shiftKey: true })).toBe('Shift+Space');
  });

  it('muestra etiquetas legibles', () => {
    expect(keyLabel('Delete')).toBe('Supr');
    expect(keyLabel('Insert')).toBe('Ins');
    expect(keyLabel('ArrowLeft')).toBe('←');
    expect(keyLabel('ArrowUp')).toBe('↑');
    expect(shortcutLabel('venta', 'cobrar')).toBe('F12');
  });
});
