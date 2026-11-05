// Criterios de aceptación del esqueleto. Cada prueba corresponde a un problema que no debe repetirse
// o a una regla del sistema. El foco tras un diálogo nativo se prueba a mano en Windows (Diagnóstico).

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const APP_DIR = resolve(__dirname, '../apps/desktop');
// En contenedores Linux que corren como root, Chromium exige --no-sandbox. En Windows no aplica.
const EXTRA_ARGS = process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : [];

let dataDir: string;
let app: ElectronApplication;
let page: Page;

const launch = async () => {
  app = await electron.launch({
    args: [...EXTRA_ARGS, APP_DIR],
    env: { ...process.env, POS_DATA_DIR: dataDir, POS_NO_MAXIMIZE: '1', ELECTRON_RENDERER_URL: '' },
  });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
};

/** Teclea como un escáner: muy rápido y con Enter al final. */
const scan = async (code: string) => {
  await page.keyboard.type(code, { delay: 4 });
  await page.keyboard.press('Enter');
};

/** Pulsa una tecla como el sistema operativo: por main, pasando por before-input-event (el teclado de Playwright no). */
const osKey = async (keyCode: string, modifiers: string[] = []) => {
  await app.evaluate(({ BrowserWindow }, args) => {
    const wc = BrowserWindow.getAllWindows()[0]?.webContents;
    if (!wc) return;
    const mods = args.modifiers as Array<'control' | 'shift'>;
    wc.sendInputEvent({ type: 'keyDown', keyCode: args.keyCode, modifiers: mods });
    wc.sendInputEvent({ type: 'keyUp', keyCode: args.keyCode, modifiers: mods });
  }, { keyCode, modifiers });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'pos-e2e-'));
  await launch();
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('configura la tienda e inicia sesión con PIN', async () => {
  await expect(page.getByRole('heading', { name: 'Configurar esta caja' })).toBeVisible();
  await page.getByLabel('Nombre de la tienda').fill('Abarrotes de prueba');
  await page.getByLabel('Nombre del administrador').fill('Doña Mary');
  await page.getByLabel('PIN del administrador').fill('2580');
  await page.getByLabel('Repite el PIN').fill('2580');
  await page.getByRole('button', { name: 'Crear tienda' }).click();

  await expect(page.getByText('Hola, Doña Mary. Escribe tu PIN.')).toBeVisible();
  await page.keyboard.type('1111', { delay: 80 });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('PIN incorrecto');

  await page.keyboard.type('2580', { delay: 80 });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
});

test('PIN en ráfaga: cuatro dígitos a 4 ms y Enter inician sesión normalmente', async () => {
  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await expect(page.getByText('Hola, Doña Mary. Escribe tu PIN.')).toBeVisible();
  await page.keyboard.type('2580', { delay: 4 });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('la ventana no tiene Node y solo habla por canales permitidos', async () => {
  const result = await page.evaluate(async () => {
    const w = window as unknown as {
      require?: unknown;
      process?: unknown;
      pos: { invoke: (channel: string, input?: unknown) => Promise<unknown> };
    };
    const invalid = await w.pos.invoke('auth.login', { operatorId: 'no-es-uuid', pin: '1' });
    let blocked = false;
    try {
      await w.pos.invoke('fs.readFile');
    } catch {
      blocked = true;
    }
    return { require: typeof w.require, process: typeof w.process, invalid, blocked };
  });
  expect(result.require).toBe('undefined');
  expect(result.process).toBe('undefined');
  expect(result.invalid).toMatchObject({ ok: false, error: { code: 'VALIDACION' } });
  expect(result.blocked).toBe(true);
});

test('el escáner agrega a la venta aunque el foco esté en un botón', async () => {
  await page.getByRole('button', { name: /Menudeo/ }).focus();
  await scan('7501055300846');
  await expect(page.locator('.line .code')).toHaveText(['7501055300846']);
  // El Enter del escáner no "presionó" el botón enfocado.
  await expect(page.getByRole('button', { name: /Menudeo/ })).toBeVisible();

  // En el buscador (campo del escáner) también agrega, y vuelve a sumar la misma pieza.
  await page.getByLabel('Buscar producto o escanear código').focus();
  await scan('7501055300846');
  await expect(page.locator('.line .qty-controls > span')).toHaveText(['2']);
});

test('escanear un código que termina en Enter no dispara ningún atajo', async () => {
  await page.getByRole('button', { name: /Menudeo/ }).focus();
  await scan('7501055300846');
  await expect(page.locator('.line .qty-controls > span')).toHaveText(['3']);
  await expect(page.locator('.toast[data-visible]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Menudeo/ })).toBeVisible(); // F11 no se activó
  await expect(page.getByRole('heading', { name: 'Cobrar' })).toHaveCount(0); // F12 no se activó
});

test('Ctrl+R no recarga, y F5 no recarga y llega como atajo', async () => {
  await page.evaluate(() => { (window as unknown as { marca: number }).marca = 42; });
  await osKey('R', ['control']);
  await osKey('R', ['control', 'shift']);
  await osKey('F5');
  await expect(page.locator('.toast[data-visible]')).toContainText('Cambiar de ticket');
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => (window as unknown as { marca?: number }).marca)).toBe(42);
});

test('F10 no recarga, enfoca el buscador y este sigue aceptando escritura', async () => {
  await page.evaluate(() => { (window as unknown as { marca: number }).marca = 43; });
  await page.getByRole('button', { name: /Menudeo/ }).focus();
  await osKey('F10');
  const buscador = page.getByLabel('Buscar producto o escanear código');
  await expect(buscador).toBeFocused();
  await page.keyboard.type('Sabritas', { delay: 90 });
  await expect(buscador).toHaveValue('Sabritas');
  await buscador.fill('');
  expect(await page.evaluate(() => (window as unknown as { marca?: number }).marca)).toBe(43);
});

test('Supr con texto en el buscador borra texto, no el renglón', async () => {
  const buscador = page.getByLabel('Buscar producto o escanear código');
  await buscador.focus();
  await page.keyboard.type('abc', { delay: 90 });
  await page.keyboard.press('Home');
  await page.keyboard.press('Delete');
  await expect(buscador).toHaveValue('bc');
  await expect(page.locator('.toast[data-visible]')).toHaveCount(0);
  await buscador.fill('');
});

test('en inventario, escanear en "Nombre" no ensucia el campo', async () => {
  await page.keyboard.press('F3');
  const nombre = page.getByLabel('Nombre');
  await nombre.click();
  await page.keyboard.type('Sabritas', { delay: 90 });
  await scan('7501011123588');
  await expect(nombre).toHaveValue('Sabritas');
  await expect(page.getByText('Código leído: 7501011123588')).toBeVisible();
});

test('en inventario, un tropiezo a media lectura en "Nombre" tampoco ensucia el campo', async () => {
  const nombre = page.getByLabel('Nombre');
  await nombre.fill('');
  await nombre.click();
  await page.keyboard.type('Sabritas', { delay: 90 });
  // El sistema se traba 60 ms después del segundo dígito (más que el umbral de 40 ms).
  await page.keyboard.type('75', { delay: 4 });
  await page.waitForTimeout(60);
  await scan('01011123588');
  await expect(nombre).toHaveValue('Sabritas');
  await expect(page.getByText('Código leído: 7501011123588')).toBeVisible();
});

test('una segunda instancia no abre otra ventana', async () => {
  const electronPath = app.process().spawnfile;
  const second = spawn(electronPath, [...EXTRA_ARGS, APP_DIR], {
    env: { ...process.env, POS_DATA_DIR: dataDir, ELECTRON_RENDERER_URL: '' },
    stdio: 'ignore',
  });
  const code = await new Promise<number | null>((resolveExit) => {
    const timer = setTimeout(() => { second.kill(); resolveExit(-1); }, 15_000);
    second.on('exit', (c) => { clearTimeout(timer); resolveExit(c); });
  });
  expect(code).toBe(0);
  expect(app.windows()).toHaveLength(1);
});

test('si la ventana se cae, se recupera con la sesión y la venta en curso', async () => {
  await page.keyboard.press('Control+Shift+D');
  await page.getByRole('button', { name: 'Forzar caída de la ventana' }).click();
  // Playwright deja marcada como caída su referencia a la página, así que se revisa desde main.
  const bodyText = () => app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win || win.webContents.isCrashed()) return '';
    return (await win.webContents.executeJavaScript('document.body.innerText')) as string;
  });
  await expect.poll(bodyText, { timeout: 20_000 }).toContain('La pantalla se cerró y se recuperó sola');
  const text = await bodyText();
  expect(text).toContain('Venta actual'); // sesión intacta: no pidió PIN
  expect(text).toContain('7501055300846'); // venta en curso intacta
});

test('la sesión y la venta siguen después de cerrar y abrir la app', async () => {
  await app.close();
  await launch();
  // Al reiniciar la app la sesión se cierra (vive en memoria), pero la venta en curso queda guardada.
  await expect(page.getByText('Hola, Doña Mary. Escribe tu PIN.')).toBeVisible();
  await page.keyboard.type('2580', { delay: 80 });
  await page.keyboard.press('Enter');
  await expect(page.locator('.line .code')).toHaveText(['7501055300846']);
});
