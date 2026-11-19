// Criterios de aceptación del esqueleto. Cada prueba corresponde a un problema que no debe repetirse
// o a una regla del sistema. El foco tras un diálogo nativo se prueba a mano en Windows (Diagnóstico).

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const APP_DIR = resolve(__dirname, '../apps/desktop');
// En contenedores Linux que corren como root, Chromium exige --no-sandbox. En Windows no aplica.
// El diálogo nativo de «elegir archivo» no se maneja con Playwright: main lo salta con POS_IMPORT_FILE (solo con POS_DATA_DIR).
const IMPORT_FIXTURE = resolve(__dirname, '../packages/core/test/fixtures/muestra-inventario.tsv');
const EXTRA_ARGS = process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : [];

let dataDir: string;
let app: ElectronApplication;
let page: Page;

const launch = async () => {
  app = await electron.launch({
    args: [...EXTRA_ARGS, APP_DIR],
    env: { ...process.env, POS_DATA_DIR: dataDir, POS_NO_MAXIMIZE: '1', ELECTRON_RENDERER_URL: '', POS_IMPORT_FILE: IMPORT_FIXTURE },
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

const ADMIN_PASSWORD = 'clave-admin-1';

/** Elige al usuario si hay varios y escribe su contraseña, como una persona (despacio, con Enter). */
const typePassword = async (password: string) => {
  await page.keyboard.type(password, { delay: 60 });
  await page.keyboard.press('Enter');
};
const pickUser = async (name: RegExp) => {
  await page.getByRole('button', { name }).click();
};

/** Llama a un canal desde la ventana y devuelve el sobre de resultado tal cual, sin lanzar. */
const invoke = (channel: string, input?: unknown) =>
  page.evaluate(
    ([c, i]) => (window as unknown as { pos: { invoke: (ch: string, inp?: unknown) => Promise<unknown> } }).pos.invoke(c as string, i),
    [channel, input] as const,
  );

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'pos-e2e-'));
  await launch();
});

test.afterAll(async () => {
  await app?.close();
  // Con la app ya cerrada; los reintentos son solo red de seguridad para Windows (antivirus, indexador).
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('configura la tienda con contraseña, inicia el turno y abre la caja con el efectivo inicial', async () => {
  await expect(page.getByRole('heading', { name: 'Configurar esta caja' })).toBeVisible();
  await page.getByLabel('Nombre de la tienda').fill('Abarrotes de prueba');
  await page.getByLabel('Nombre del administrador').fill('Doña Mary');
  await page.getByLabel('Contraseña del administrador').fill(ADMIN_PASSWORD);
  await page.getByLabel('Repite la contraseña').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Crear tienda' }).click();

  await expect(page.getByRole('heading', { name: 'Comenzar nuevo turno' })).toBeVisible();
  await expect(page.getByText('Hola, Doña Mary. Escribe tu contraseña.')).toBeVisible();
  await typePassword('incorrecta-1');
  await expect(page.getByRole('alert')).toContainText('Contraseña incorrecta. Te quedan 4 intentos.');

  await typePassword(ADMIN_PASSWORD);
  await expect(page.getByRole('heading', { name: '¿Efectivo inicial en caja?' })).toBeVisible();
  await page.getByLabel('Efectivo inicial').fill('500.50');
  await page.getByRole('button', { name: 'Abrir caja' }).click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();

  // Se guardó en centavos enteros.
  expect(await invoke('cash.status')).toMatchObject({ ok: true, data: { session: { openingCents: 50050, openedByName: 'Doña Mary' } } });
});

test('un código de barras en la contraseña no cuenta como intento; una contraseña corta tecleada rápido sí se envía', async () => {
  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await expect(page.getByText('Hola, Doña Mary. Escribe tu contraseña.')).toBeVisible();

  // Lector: 13 dígitos a 4 ms y Enter. No llega a main: el campo se limpia y avisa.
  await page.keyboard.type('7501055300846', { delay: 4 });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'código de barras' })).toBeVisible();
  await expect(page.getByLabel('Contraseña')).toHaveValue('');
  await expect(page.getByRole('alert')).toHaveCount(0);

  // Si el escaneo hubiera contado, aquí quedarían 3 intentos y no 4.
  await typePassword('mala-clave-1');
  await expect(page.getByRole('alert')).toContainText('Te quedan 4 intentos.');

  // Seis caracteres tecleados muy rápido son una contraseña, no un lector: sí se envía.
  await page.keyboard.type('abc123', { delay: 4 });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Te quedan 3 intentos.');

  // Con caja ya abierta, entra directo: no vuelve a preguntar el efectivo inicial.
  await typePassword(ADMIN_PASSWORD);
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '¿Efectivo inicial en caja?' })).toHaveCount(0);
});

test('la ventana no tiene Node y solo habla por canales permitidos', async () => {
  const result = await page.evaluate(async () => {
    const w = window as unknown as {
      require?: unknown;
      process?: unknown;
      pos: { invoke: (channel: string, input?: unknown) => Promise<unknown> };
    };
    const invalid = await w.pos.invoke('auth.login', { operatorId: 'no-es-uuid', password: '1' });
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

test('en Productos, escanear en "Descripción" no ensucia el campo y el código se agrega a la lista', async () => {
  await page.keyboard.press('F3');
  await page.getByRole('button', { name: 'Nuevo producto' }).click();
  const descripcion = page.getByLabel('Descripción');
  await descripcion.click();
  await page.keyboard.type('Sabritas', { delay: 90 });
  await scan('7501011123588');
  await expect(descripcion).toHaveValue('Sabritas');
  await expect(page.getByRole('list', { name: 'Códigos del producto' })).toContainText('7501011123588');
});

test('en Productos, un tropiezo a media lectura en "Descripción" tampoco ensucia el campo', async () => {
  const descripcion = page.getByLabel('Descripción');
  await descripcion.fill('');
  await descripcion.click();
  await page.keyboard.type('Sabritas', { delay: 90 });
  // El sistema se traba 60 ms después del segundo dígito (más que el umbral de 40 ms).
  await page.keyboard.type('75', { delay: 4 });
  await page.waitForTimeout(60);
  await scan('01011123599');
  await expect(descripcion).toHaveValue('Sabritas');
  await expect(page.getByRole('list', { name: 'Códigos del producto' })).toContainText('7501011123599');
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByRole('heading', { name: 'Nuevo producto' })).toHaveCount(0);
});

test('el admin crea un producto con dos códigos y lo encuentra por «cafe», por «%molido» y por cada código', async () => {
  await page.getByRole('button', { name: 'Nuevo producto' }).click();
  await page.getByLabel('Descripción').fill('Café molido 500 g');
  await page.getByLabel('Costo').fill('50');
  await page.getByLabel('Precio', { exact: true }).fill('85.50');
  const codigo = page.getByLabel('Código de barras');
  await codigo.fill('0075010111');
  await codigo.press('Enter');
  await codigo.fill('7501055300075');
  await codigo.press('Enter');
  await expect(page.getByRole('list', { name: 'Códigos del producto' })).toContainText('0075010111');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('heading', { name: 'Nuevo producto' })).toHaveCount(0);

  const buscador = page.getByLabel('Buscar producto');
  const fila = page.getByRole('row', { name: /Café molido 500 g/ });
  for (const texto of ['cafe', 'CAFÉ', '%molido', '0075010111', '7501055300075']) {
    await buscador.fill(texto);
    await expect(fila, `buscando «${texto}»`).toBeVisible();
  }
  await buscador.fill('molido');
  await expect(fila).toHaveCount(0);
  await buscador.fill('');

  // Por el canal que usa la caja para escanear, el código se lee como texto (con su cero a la izquierda).
  expect(await invoke('products.byBarcode', { code: '0075010111' })).toMatchObject({ ok: true, data: { description: 'Café molido 500 g', priceCents: 8550 } });
  expect(await invoke('products.byBarcode', { code: '7501055300075' })).toMatchObject({ ok: true, data: { description: 'Café molido 500 g' } });
  expect(await invoke('products.byBarcode', { code: '75010111' })).toMatchObject({ ok: true, data: null });
});

test('un código repetido se rechaza con el nombre del otro producto', async () => {
  await page.getByRole('button', { name: 'Nuevo producto' }).click();
  await page.getByLabel('Descripción').fill('Otro café');
  await page.getByLabel('Precio', { exact: true }).fill('10');
  const codigo = page.getByLabel('Código de barras');
  await codigo.fill('0075010111');
  await codigo.press('Enter');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('alert')).toContainText('ya es del producto «Café molido 500 g»');
  await page.getByRole('button', { name: 'Cancelar' }).click();
});

test('un código tecleado a mano, lento y con Enter, entra a la lista del producto', async () => {
  await page.getByRole('button', { name: 'Nuevo producto' }).click();
  await page.getByLabel('Descripción').fill('Tecleado a mano');
  await page.getByLabel('Precio', { exact: true }).fill('12');
  const codigo = page.getByLabel('Código de barras');
  await codigo.click();
  await page.keyboard.type('7501000999001', { delay: 120 });
  await page.keyboard.press('Enter');
  const lista = page.getByRole('list', { name: 'Códigos del producto' });
  await expect(lista).toContainText('7501000999001');
  await expect(codigo).toHaveValue('');
  // Enter en el campo agrega el código; no guarda el producto ni cierra el diálogo.
  await expect(page.getByRole('heading', { name: 'Nuevo producto' })).toBeVisible();
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('heading', { name: 'Nuevo producto' })).toHaveCount(0);
  expect(await invoke('products.byBarcode', { code: '7501000999001' })).toMatchObject({ ok: true, data: { description: 'Tecleado a mano' } });
});

test('al escanear en Productos el código de un producto desactivado se abre su ficha, no el alta', async () => {
  await page.getByRole('button', { name: 'Nuevo producto' }).click();
  await page.getByLabel('Descripción').fill('Galletas Marías');
  await page.getByLabel('Precio', { exact: true }).fill('18');
  const codigo = page.getByLabel('Código de barras');
  await codigo.fill('7501000111222');
  await codigo.press('Enter');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('heading', { name: 'Nuevo producto' })).toHaveCount(0);

  await page.getByRole('row', { name: /Galletas Marías/ }).getByRole('button', { name: 'Desactivar' }).click();
  await page.getByRole('button', { name: 'Desactivar', exact: true }).last().click();
  await expect(page.getByRole('row', { name: /Galletas Marías/ })).toContainText('Desactivado');
  await expect(page.getByRole('heading', { name: 'Desactivar producto' })).toHaveCount(0);

  // Con la ventana cerrada y el foco fuera de un campo, la lectura abre la ficha del producto.
  await page.locator('h1').click();
  await scan('7501000111222');
  await expect(page.getByRole('heading', { name: 'Editar producto' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Nuevo producto' })).toHaveCount(0);
  await expect(page.getByLabel('Descripción')).toHaveValue('Galletas Marías');
  await expect(page.getByRole('checkbox', { name: /Activo/ })).not.toBeChecked();
  await page.getByRole('button', { name: 'Cancelar' }).click();

  // Un código que no existe en ningún producto sí abre el alta, con ese código ya en la lista.
  await page.locator('h1').click();
  await scan('7509999000001');
  await expect(page.getByRole('heading', { name: 'Nuevo producto' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Códigos del producto' })).toContainText('7509999000001');
  await page.getByRole('button', { name: 'Cancelar' }).click();
});

test('el admin importa el CSV de muestra: ve la vista previa, aplica y encuentra un producto importado', async () => {
  await page.getByRole('button', { name: 'Importar', exact: true }).click();
  const dialogo = page.getByRole('dialog');
  await expect(dialogo.getByRole('heading', { name: 'Importar productos' })).toBeVisible();
  await expect(dialogo.getByRole('list', { name: 'Resumen de la importación' })).toContainText('22 renglones en el archivo; 19 listos.');
  await expect(dialogo).toContainText('3 errores');
  await expect(dialogo.getByRole('table', { name: 'Errores y avisos' })).toContainText('Falta la descripción.');

  await dialogo.getByRole('button', { name: 'Importar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Importar productos' })).toHaveCount(0);
  await expect(page.locator('.toast[data-visible]')).toContainText('Importación lista');

  const buscador = page.getByLabel('Buscar producto');
  await buscador.fill('jamon');
  await expect(page.getByRole('row', { name: /Jamón de pavo/ })).toContainText('Granel');
  await buscador.fill('');

  // El código dañado (notación científica) no se importó, pero el producto sí; el bueno quedó como texto.
  expect(await invoke('products.byBarcode', { code: '7501000000028' })).toMatchObject({ ok: true, data: { description: 'Aceite Nutrioli 1 l', priceCents: 120050 } });
  expect(await invoke('products.byBarcode', { code: '7.5010E+12' })).toMatchObject({ ok: true, data: null });
  expect(await invoke('products.search', { query: 'sabritas' })).toMatchObject({ ok: true, data: [{ description: 'Sabritas originales 45 g' }] });
  // El café de la prueba anterior tenía el mismo código: se actualizó, no se duplicó.
  const cafe = await invoke('products.search', { query: 'cafe molido' });
  expect(cafe).toMatchObject({ ok: true });
  expect((cafe as { data: unknown[] }).data).toHaveLength(1);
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
  expect(text).toContain('Venta actual'); // sesión intacta: no pidió contraseña
  expect(text).toContain('7501055300846'); // venta en curso intacta
});

test('la sesión y la venta siguen después de cerrar y abrir la app', async () => {
  await app.close();
  await launch();
  // Al reiniciar la app la sesión se cierra (vive en memoria), pero la venta en curso queda guardada.
  await expect(page.getByText('Hola, Doña Mary. Escribe tu contraseña.')).toBeVisible();
  await typePassword(ADMIN_PASSWORD);
  // La caja abierta también quedó guardada: entra directo a la venta.
  await expect(page.locator('.line .code')).toHaveText(['7501055300846']);
});

test('el admin da de alta a un cajero; este entra directo (la caja ya está abierta) y debe elegir su contraseña', async () => {
  await page.getByRole('button', { name: /Usuarios/ }).click();
  await page.getByRole('button', { name: 'Nuevo usuario' }).click();
  await page.getByLabel('Nombre', { exact: true }).fill('Rosa');
  await page.getByLabel('Contraseña temporal').fill('temporal-1');
  await page.getByLabel('Acceso desde el celular').check();
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('list', { name: 'Usuarios' }).getByText('Rosa')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Usuarios' }).locator('li', { hasText: 'Rosa' })).toContainText('Celular');

  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Rosa/);
  await typePassword('temporal-1');
  await expect(page.getByRole('heading', { name: 'Elige tu contraseña nueva' })).toBeVisible();

  // main rechaza todo lo demás mientras la contraseña sea temporal, aunque la ventana lo pida.
  expect(await invoke('draft.get')).toMatchObject({ ok: false, error: { code: 'DEBE_CAMBIAR_CONTRASENA' } });
  expect(await invoke('cash.status')).toMatchObject({ ok: false, error: { code: 'DEBE_CAMBIAR_CONTRASENA' } });
  expect(await invoke('users.list')).toMatchObject({ ok: false, error: { code: 'DEBE_CAMBIAR_CONTRASENA' } });

  await page.getByLabel('Contraseña actual').fill('temporal-1');
  await page.getByLabel('Contraseña nueva', { exact: true }).fill('clave-rosa-1');
  await page.getByLabel('Repite la contraseña nueva').fill('clave-rosa-1');
  await page.getByRole('button', { name: 'Guardar contraseña' }).click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '¿Efectivo inicial en caja?' })).toHaveCount(0);
});

test('un cajero sin permiso de inventario no entra a F3, y main le niega los usuarios', async () => {
  await expect(page.getByRole('button', { name: /Productos/ })).toHaveCount(0);
  await page.keyboard.press('F3');
  await expect(page.locator('.toast[data-visible]')).toContainText('no tiene permiso para entrar a Productos');
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Usuarios/ })).toHaveCount(0);

  expect(await invoke('users.list')).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  // El cajero busca y escanea para vender, pero no ve fichas ni departamentos, no edita y no ve productos desactivados.
  expect(await invoke('products.search', { query: 'cafe' })).toMatchObject({ ok: true });
  expect(await invoke('products.byBarcode', { code: '0075010111' })).toMatchObject({ ok: true, data: { description: 'Café molido 500 g' } });
  expect(await invoke('products.search', { query: 'cafe', includeInactive: true })).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  expect(await invoke('products.get', { id: crypto.randomUUID() })).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  expect(await invoke('departments.list')).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  expect(await invoke('products.create', {
    description: 'Intruso', departmentId: crypto.randomUUID(), unit: 'pieza', costCents: null, priceCents: 100, wholesalePriceCents: null, minStock: 0, barcodes: [],
  })).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  expect(await invoke('users.create', { name: 'Otro', role: 'admin', password: 'clave-larga-1' })).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  // Importar es solo del admin: sin permiso, main ni abre el diálogo.
  expect(await invoke('import.pick')).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  expect(await invoke('import.preview', { fileId: crypto.randomUUID() })).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
});

test('cinco contraseñas incorrectas bloquean al cajero; la correcta tampoco entra, y el admin lo desbloquea', async () => {
  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Rosa/);
  for (let i = 1; i <= 4; i++) {
    await typePassword(`incorrecta-${i}`);
    await expect(page.getByRole('alert')).toContainText(`Te quedan ${5 - i} ${5 - i === 1 ? 'intento' : 'intentos'}.`);
  }
  await typePassword('incorrecta-5');
  await expect(page.getByRole('alert')).toContainText('bloqueado por 5 minutos');
  await typePassword('clave-rosa-1');
  await expect(page.getByRole('alert')).toContainText('Usuario bloqueado');
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Cambiar de usuario' }).click();
  await pickUser(/Doña Mary/);
  await typePassword(ADMIN_PASSWORD);
  await page.getByRole('button', { name: /Usuarios/ }).click();
  const rosa = page.getByRole('list', { name: 'Usuarios' }).locator('li', { hasText: 'Rosa' });
  await expect(rosa).toContainText('Bloqueado hasta');
  await rosa.getByRole('button', { name: 'Desbloquear' }).click();
  await expect(rosa).not.toContainText('Bloqueado hasta');

  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Rosa/);
  await typePassword('clave-rosa-1');
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
});
