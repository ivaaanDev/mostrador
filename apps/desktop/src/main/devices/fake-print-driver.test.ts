// La impresora falsa no puede existir en la app instalada.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FakePrintDriver, shouldUseFakePrinter } from './fake-print-driver';

const MAIN_DIR = fileURLToPath(new URL('..', import.meta.url));

describe('impresora falsa', () => {
  it('empaquetada, ni siquiera se lee POS_FAKE_PRINTER (ni ninguna otra variable)', () => {
    const env = new Proxy({} as NodeJS.ProcessEnv, {
      get: (_target, key) => { throw new Error(`se leyó ${String(key)} en la app empaquetada`); },
      has: (_target, key) => { throw new Error(`se buscó ${String(key)} en la app empaquetada`); },
    });
    expect(shouldUseFakePrinter({ isPackaged: true, env })).toBe(false);
    expect(() => shouldUseFakePrinter({ isPackaged: false, env })).toThrow(/POS_FAKE_PRINTER/); // el candado de la prueba sirve
  });

  it('empaquetada, construirla falla', () => {
    expect(() => new FakePrintDriver({ isPackaged: true })).toThrow();
    expect(() => new FakePrintDriver({ isPackaged: false })).not.toThrow();
  });

  it('en desarrollo pide las dos variables', () => {
    expect(shouldUseFakePrinter({ isPackaged: false, env: { POS_FAKE_PRINTER: '1', POS_DATA_DIR: '/x' } })).toBe(true);
    expect(shouldUseFakePrinter({ isPackaged: false, env: { POS_FAKE_PRINTER: '1' } })).toBe(false);
    expect(shouldUseFakePrinter({ isPackaged: false, env: { POS_DATA_DIR: '/x' } })).toBe(false);
  });

  it('ningún otro archivo de main lee la variable', () => {
    const readers = readdirSync(MAIN_DIR, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) => readFileSync(join(MAIN_DIR, f), 'utf8').includes('POS_FAKE_PRINTER'));
    expect(readers.map((f) => f.replaceAll('\\', '/'))).toEqual(['devices/fake-print-driver.ts']);
  });
});
