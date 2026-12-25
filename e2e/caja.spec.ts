// Criterios de aceptación del esqueleto. Cada prueba corresponde a un problema que no debe repetirse
// o a una regla del sistema. El foco tras un diálogo nativo se prueba a mano en Windows (Diagnóstico).

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const APP_DIR = resolve(__dirname, '../apps/desktop');
// En contenedores Linux que corren como root, Chromium exige --no-sandbox. En Windows no aplica.
// El diálogo nativo de «elegir archivo» no se maneja con Playwright: main lo salta con POS_IMPORT_FILE (solo con POS_DATA_DIR).
const IMPORT_FIXTURE = resolve(__dirname, '../packages/core/test/fixtures/muestra-inventario.tsv');
const EXTRA_ARGS = process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : [];

let dataDir: string;
// Carpeta de respaldos «por omisión» de las pruebas (en la vida real: Documentos\Mostrador\Respaldos). Fuera de los datos.
let backupDir: string;
let app: ElectronApplication;
let page: Page;

const launch = async () => {
  app = await electron.launch({
    args: [...EXTRA_ARGS, APP_DIR],
    env: { ...process.env, POS_DATA_DIR: dataDir, POS_BACKUP_DIR: backupDir, POS_NO_MAXIMIZE: '1', ELECTRON_RENDERER_URL: '', POS_IMPORT_FILE: IMPORT_FIXTURE },
  });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
};

/**
 * Lectura de escáner de una sola tanda: main encola todas las teclas de golpe, sin viaje de ida y vuelta por tecla.
 * El teclado de Playwright manda cada tecla por separado; si el equipo se traba justo después de la primera, esa tecla
 * parece de una persona y se cuela en el campo (visto en el CI de Windows: «0.5» + «7» = «0.57»).
 * Úsala cuando lo que importa es lo que pasa con una lectura completa; si la prueba pide tiempos entre teclas, `typeTimed`.
 */
const scanWhole = async (code: string) => {
  await app.evaluate(({ BrowserWindow }, text) => {
    const wc = BrowserWindow.getAllWindows()[0]?.webContents;
    if (!wc) return;
    for (const ch of text.split('')) {
      wc.sendInputEvent({ type: 'keyDown', keyCode: ch });
      wc.sendInputEvent({ type: 'char', keyCode: ch });
      wc.sendInputEvent({ type: 'keyUp', keyCode: ch });
    }
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  }, code);
};

/** Una tecla (un carácter o 'Enter') y los ms que deben pasar desde la anterior. En la primera no hay espera. */
interface TimedKey { key: string; waitMs: number }

/** Las teclas de `text`, separadas `waitMs` entre sí; la primera espera `firstWaitMs` desde lo que vaya antes. */
const timed = (text: string, waitMs: number, firstWaitMs = waitMs): TimedKey[] =>
  text.split('').map((key, i) => ({ key, waitMs: i === 0 ? firstWaitMs : waitMs }));
const enter = (waitMs: number): TimedKey => ({ key: 'Enter', waitMs });

/**
 * Teclea desde main una secuencia con sus tiempos. Con el teclado de Playwright cada tecla es un viaje de ida y vuelta,
 * y en un equipo lento ese retraso se suma a la pausa que la prueba quiere simular (visto en el CI de Windows: una pausa
 * de 60 ms pasó de los 300 que tolera el escáner). Toda prueba que necesite que NO pase cierto tiempo entre teclas va aquí.
 * La espera se mide desde la tecla anterior ya enviada, así nunca queda más corta, y no bloquea main: mientras tanto
 * sigue atendiendo a la ventana.
 */
const typeTimed = async (keys: TimedKey[]) => {
  await app.evaluate(async ({ BrowserWindow }, sequence) => {
    const wc = BrowserWindow.getAllWindows()[0]!.webContents;
    let sentAt = -Infinity;
    for (const { key, waitMs } of sequence) {
      const due = sentAt + waitMs;
      // El temporizador se queda corto a propósito: puede dispararse tarde. Lo que falta se vigila vuelta por vuelta.
      const coarse = due - performance.now() - 20;
      if (coarse > 0) await new Promise((r) => setTimeout(r, coarse));
      while (performance.now() < due) await new Promise((r) => setImmediate(r));
      sentAt = performance.now();
      wc.sendInputEvent({ type: 'keyDown', keyCode: key });
      // El «char» de Enter es el que envía un formulario, como con un teclado real.
      wc.sendInputEvent({ type: 'char', keyCode: key === 'Enter' ? '\r' : key });
      wc.sendInputEvent({ type: 'keyUp', keyCode: key });
    }
  }, keys);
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
  // Tras abrir la app o elegir usuario, el campo tarda un instante en tener el foco: sin él, las primeras teclas se pierden.
  await expect(page.getByLabel('Contraseña')).toBeFocused();
  await page.keyboard.type(password, { delay: 60 });
  await page.keyboard.press('Enter');
};
const pickUser = async (name: RegExp) => {
  await page.getByRole('button', { name }).click();
};

const NO_DEPARTMENT_ID = '79eaec9c-0e3e-4b07-b3e3-b9820bdb2a88';
const PAPITAS = '7501055300846';
const AGUA = '7501000111206';
const JABON = '7501000555019';
const CHICHARRON = '2000000000017';

/** Llama a un canal desde la ventana y devuelve el sobre de resultado tal cual, sin lanzar. */
const invoke = (channel: string, input?: unknown) =>
  page.evaluate(
    ([c, i]) => (window as unknown as { pos: { invoke: (ch: string, inp?: unknown) => Promise<unknown> } }).pos.invoke(c as string, i),
    [channel, input] as const,
  );

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'pos-e2e-'));
  backupDir = mkdtempSync(join(tmpdir(), 'pos-e2e-respaldos-'));
  await launch();
});

test.afterAll(async () => {
  await app?.close();
  // Con la app ya cerrada; los reintentos son solo red de seguridad para Windows (antivirus, indexador).
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  rmSync(backupDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
  await typeTimed([...timed('7501055300846', 4), enter(4)]);
  await expect(page.getByRole('status').filter({ hasText: 'código de barras' })).toBeVisible();
  await expect(page.getByLabel('Contraseña')).toHaveValue('');
  await expect(page.getByRole('alert')).toHaveCount(0);

  // Si el escaneo hubiera contado, aquí quedarían 3 intentos y no 4.
  await typePassword('mala-clave-1');
  await expect(page.getByRole('alert')).toContainText('Te quedan 4 intentos.');

  // Seis caracteres tecleados muy rápido son una contraseña, no un lector: sí se envía.
  await typeTimed([...timed('abc123', 4), enter(4)]);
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

const lineCodes = () => page.locator('.ticket-table .line .code');
const lineQtys = () => page.locator('.ticket-table .line .qty');
const total = () => page.getByRole('status', { name: 'Total' }).locator('.ticket-total-amount');
/** Entre una tecla y otra de una persona pasan más de los 40 ms con los que el sistema reconoce a un escáner. */
const pausaHumana = () => page.waitForTimeout(150);
const aviso = () => page.locator('.toast[data-visible]');

test('el admin da de alta los productos para vender', async () => {
  const create = (description: string, code: string, priceCents: number, extra: Record<string, unknown> = {}) =>
    invoke('products.create', {
      description, departmentId: NO_DEPARTMENT_ID, unit: 'pieza', costCents: null, priceCents,
      wholesalePriceCents: null, minStock: 0, barcodes: [code], ...extra,
    });
  expect(await create('Papitas fritas', PAPITAS, 1850, { wholesalePriceCents: 1700 })).toMatchObject({ ok: true });
  expect(await create('Agua mineral 600 ml', AGUA, 1200)).toMatchObject({ ok: true });
  expect(await create('Jabón de barra', JABON, 2500)).toMatchObject({ ok: true });
  expect(await create('Chicharrón prensado', CHICHARRON, 18000, { unit: 'granel' })).toMatchObject({ ok: true });
});

test('el escáner agrega a la venta aunque el foco esté en un botón', async () => {
  await page.getByRole('button', { name: /Pendiente/ }).focus();
  await scanWhole(PAPITAS);
  await expect(lineCodes()).toHaveText([PAPITAS]);
  // El Enter del escáner no "presionó" el botón enfocado: no se dejó el ticket pendiente.
  await expect(page.getByRole('navigation', { name: 'Tickets abiertos' })).toHaveCount(0);

  // En el buscador (campo del escáner) también agrega, y vuelve a sumar la misma pieza al mismo renglón.
  await page.getByLabel('Buscar producto o escanear código').focus();
  await scanWhole(PAPITAS);
  await expect(lineQtys()).toHaveText(['2']);
  await expect(lineCodes()).toHaveCount(1);
});

test('escanear un código que termina en Enter no dispara ningún atajo', async () => {
  await page.getByRole('button', { name: /Pendiente/ }).focus();
  await scanWhole(PAPITAS);
  await expect(lineQtys()).toHaveText(['3']);
  await expect(aviso()).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Tickets abiertos' })).toHaveCount(0); // F6 no se activó
  await expect(page.getByRole('heading', { name: 'Cobrar' })).toHaveCount(0); // F12 no se activó
});

test('Ctrl+R no recarga, y F5 no recarga y llega como atajo', async () => {
  await page.evaluate(() => { (window as unknown as { marca: number }).marca = 42; });
  await osKey('R', ['control']);
  await osKey('R', ['control', 'shift']);
  await osKey('F5');
  // Con un solo ticket abierto, F5 llega a la ventana y avisa; la página no se recargó.
  await expect(page.locator('.toast[data-visible]')).toContainText('No hay otro ticket abierto');
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => (window as unknown as { marca?: number }).marca)).toBe(42);
});

test('F10 no recarga, enfoca el buscador y este sigue aceptando escritura', async () => {
  await page.evaluate(() => { (window as unknown as { marca: number }).marca = 43; });
  await page.getByRole('button', { name: /Pendiente/ }).focus();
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

test('escanear dos productos y uno dos veces: un renglón por producto, con su cantidad', async () => {
  await page.getByLabel('Buscar producto o escanear código').focus();
  await scanWhole(AGUA);
  await scanWhole(AGUA);
  await expect(lineCodes()).toHaveText([PAPITAS, AGUA]);
  await expect(lineQtys()).toHaveText(['3', '2']);
  await expect(total()).toHaveText('$79.50'); // 3 × 18.50 + 2 × 12.00
});

test('INS Varios: la cantidad se teclea antes de escanear y vale solo para el siguiente producto', async () => {
  await page.keyboard.press('Insert');
  const dialogo = page.getByRole('dialog');
  await expect(dialogo.getByRole('heading', { name: 'Varios' })).toBeVisible();
  await page.keyboard.type('3', { delay: 90 });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Varios' })).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Varios ×3' })).toBeVisible();

  await scanWhole(JABON);
  await expect(lineQtys()).toHaveText(['3', '2', '3']);
  await expect(page.getByText('Varios ×3')).toHaveCount(0);
  await scanWhole(JABON); // la cantidad ya se gastó: suma solo 1
  await expect(lineQtys()).toHaveText(['3', '2', '4']);
});

test('«+» suma 1 al renglón seleccionado; con texto en el buscador se escribe', async () => {
  const buscador = page.getByLabel('Buscar producto o escanear código');
  await buscador.focus();
  await page.keyboard.press('+'); // el último renglón agregado (jabón) está seleccionado
  await expect(lineQtys()).toHaveText(['3', '2', '5']);
  await pausaHumana(); // dos teclas a menos de 40 ms no las pulsa una persona: serían un escáner

  await page.locator('.ticket-table .line').first().click();
  await expect(page.locator('.ticket-table .line[data-selected] .code')).toHaveText(PAPITAS);
  await buscador.focus();
  await pausaHumana();
  await page.keyboard.press('+');
  await expect(lineQtys()).toHaveText(['4', '2', '5']);

  // «+» con texto es del texto: no toca el ticket.
  await page.keyboard.type('a', { delay: 90 });
  await page.keyboard.press('+');
  await expect(buscador).toHaveValue('a+');
  await expect(lineQtys()).toHaveText(['4', '2', '5']);
  await buscador.fill('');
  await pausaHumana();

  // «−» resta uno (propuesta; la clienta aún no dice cómo resta cantidad).
  await page.keyboard.press('-');
  await expect(lineQtys()).toHaveText(['3', '2', '5']);
});

test('granel por importe: el importe del renglón es exactamente lo tecleado', async () => {
  const buscador = page.getByLabel('Buscar producto o escanear código');
  await buscador.focus();
  await page.keyboard.type('chicharron', { delay: 90 });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Buscar producto' })).toBeVisible();
  await expect(page.getByRole('option', { name: /Chicharrón prensado/ })).toBeVisible();
  await page.keyboard.press('Enter');

  const dialogo = page.getByRole('dialog');
  await expect(dialogo.getByRole('heading', { name: 'Granel: Chicharrón prensado' })).toBeVisible();
  await dialogo.getByRole('button', { name: 'Por importe' }).click();
  await dialogo.getByLabel('Importe').fill('20');
  await page.keyboard.press('Enter');

  await expect(lineCodes()).toHaveText([PAPITAS, AGUA, JABON, CHICHARRON]);
  const fila = page.locator('.ticket-table .line').last();
  await expect(fila.locator('.amount')).toHaveText('$20.00');
  await expect(fila.locator('.qty')).toHaveText('0.111 kg'); // 20 / 180 kg: gramos enteros derivados
  await expect(total()).toHaveText('$224.50'); // 3 × 18.50 + 2 × 12 + 5 × 25 + 20
});

test('la existencia en 0 se ve en rojo y no impide vender', async () => {
  await expect(page.locator('.ticket-table .line .stock[data-low]')).toHaveCount(4);
});

test('la fuente de un código no se queda pegada: escanear uno y teclear otro a mano registra escaner y luego teclado', async () => {
  const input = page.getByLabel('Buscar producto o escanear código');
  await input.focus();
  await scanWhole('9999999990001'); // desconocido: no cambia el ticket, pero deja su evento no_encontrado
  await pausaHumana();
  await input.pressSequentially('9999999990002', { delay: 80 }); // a mano: lento
  await input.press('Enter');
  await expect(total()).toHaveText('$224.50');
  // Solo lectura de la bitácora; la base la tiene abierta la app (WAL permite leer).
  const db = new Database(join(dataDir, 'datos', 'tienda.db'), { readonly: true });
  try {
    const rows = db.prepare("SELECT code, source FROM ticket_events WHERE type = 'no_encontrado' AND code LIKE '99999999900%' ORDER BY created_at, rowid").all();
    expect(rows).toEqual([{ code: '9999999990001', source: 'escaner' }, { code: '9999999990002', source: 'teclado' }]);
  } finally {
    db.close();
  }
});

test('con un diálogo de la venta abierto, escanear no escribe en sus campos y avisa', async () => {
  await page.getByLabel('Buscar producto o escanear código').focus();
  await scanWhole(CHICHARRON); // granel por código: pide kilos o importe
  const dialogo = page.getByRole('dialog');
  await expect(dialogo.getByRole('heading', { name: 'Granel: Chicharrón prensado' })).toBeVisible();
  const kilos = dialogo.getByLabel('Kilos');
  await kilos.click();
  await page.keyboard.type('0.5', { delay: 90 });

  await scanWhole(AGUA);
  await expect(aviso()).toContainText('Termina o cancela el diálogo antes de escanear');
  await expect(kilos).toHaveValue('0.5');
  await expect(aviso()).toContainText('Termina o cancela el diálogo antes de escanear');
  await expect(lineQtys()).toHaveText(['3', '2', '5', '0.111 kg']); // el agua no se agregó

  await kilos.fill('0.750');
  await page.keyboard.press('Enter');
  const fila = page.locator('.ticket-table .line').last();
  await expect(fila.locator('.qty')).toHaveText('0.750 kg');
  await expect(fila.locator('.amount')).toHaveText('$135.00');
});

test('Supr con el buscador vacío borra el renglón seleccionado', async () => {
  const buscador = page.getByLabel('Buscar producto o escanear código');
  await buscador.focus();
  await page.keyboard.press('Delete'); // el granel de 0.750 kg es el seleccionado
  await expect(lineCodes()).toHaveCount(4);
  await expect(total()).toHaveText('$224.50');
});

test('F6 deja el ticket pendiente y abre otro; F5 cambia entre los dos', async () => {
  await page.getByLabel('Buscar producto o escanear código').focus();
  await page.keyboard.press('F6');
  const tabs = page.getByRole('navigation', { name: 'Tickets abiertos' });
  await expect(tabs.getByRole('button')).toHaveCount(2);
  await expect(lineCodes()).toHaveCount(0);

  await scanWhole(AGUA);
  await expect(lineCodes()).toHaveText([AGUA]);
  await expect(tabs.getByRole('button', { name: /Ticket 2/ })).toHaveAttribute('aria-current', 'true');

  await osKey('F5');
  await expect(lineCodes()).toHaveCount(4);
  await expect(tabs.getByRole('button', { name: /Ticket 1/ })).toHaveAttribute('aria-current', 'true');
  await osKey('F5');
  await expect(lineCodes()).toHaveText([AGUA]);
  await osKey('F5');
  await expect(lineCodes()).toHaveText([PAPITAS, AGUA, JABON, CHICHARRON]);
  await expect(total()).toHaveText('$224.50');
});

test('en Productos, escanear en "Descripción" no ensucia el campo y el código se agrega a la lista', async () => {
  await page.keyboard.press('F3');
  await page.getByRole('button', { name: 'Nuevo producto' }).click();
  const descripcion = page.getByLabel('Descripción');
  await descripcion.click();
  await page.keyboard.type('Sabritas', { delay: 90 });
  await scanWhole('7501011123588');
  await expect(descripcion).toHaveValue('Sabritas');
  await expect(page.getByRole('list', { name: 'Códigos del producto' })).toContainText('7501011123588');
});

test('en Productos, un tropiezo a media lectura en "Descripción" tampoco ensucia el campo', async () => {
  const descripcion = page.getByLabel('Descripción');
  await descripcion.fill('');
  await descripcion.click();
  // Una persona escribe y luego llega la lectura, que se traba 60 ms tras el segundo dígito (más que el umbral de 40 ms).
  await typeTimed([
    ...timed('Sabritas', 90),
    ...timed('75', 4, 90),
    ...timed('01011123599', 0, 60),
    enter(0),
  ]);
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
  await scanWhole('7501000111222');
  await expect(page.getByRole('heading', { name: 'Editar producto' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Nuevo producto' })).toHaveCount(0);
  await expect(page.getByLabel('Descripción')).toHaveValue('Galletas Marías');
  await expect(page.getByRole('checkbox', { name: /Activo/ })).not.toBeChecked();
  await page.getByRole('button', { name: 'Cancelar' }).click();

  // Un código que no existe en ningún producto sí abre el alta, con ese código ya en la lista.
  await page.locator('h1').click();
  await scanWhole('7509999000001');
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

test('la sesión y la venta siguen después de cerrar y abrir la app', async () => {
  await app.close();
  await launch();
  // Al reiniciar la app la sesión se cierra (vive en memoria), pero los tickets abiertos quedan guardados.
  await expect(page.getByText('Hola, Doña Mary. Escribe tu contraseña.')).toBeVisible();
  await typePassword(ADMIN_PASSWORD);
  // La caja abierta también quedó guardada: entra directo a la venta, con los dos tickets y el mismo activo.
  await expect(lineCodes()).toHaveText([PAPITAS, AGUA, JABON, CHICHARRON]);
  await expect(total()).toHaveText('$224.50');
  const tabs = page.getByRole('navigation', { name: 'Tickets abiertos' });
  await expect(tabs.getByRole('button')).toHaveCount(2);
  await expect(tabs.getByRole('button', { name: /Ticket 1/ })).toHaveAttribute('aria-current', 'true');
  await osKey('F5');
  await expect(lineCodes()).toHaveText([AGUA]);
  await osKey('F5');
});

// ---------------------------------------------------------------- cobro (C3)
// Van después de los reinicios: ahí el ticket 1 tiene 4 renglones y el ticket 2, uno. Cobrar los vacía.

const BUSCAR = 'Buscar producto o escanear código';
const MXN = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const money = (cents: number) => MXN.format(cents / 100);
const toCents = (text: string) => Math.round(Number(text.replace(/[^0-9.-]/g, '')) * 100);
const cobroDialog = () => page.getByRole('dialog', { name: 'Cobrar' });
const cambioVenta = () => page.getByRole('status', { name: 'Cambio de la última venta' });
const tabs = () => page.getByRole('navigation', { name: 'Tickets abiertos' });
const stockOf = async (code: string) =>
  ((await invoke('products.byBarcode', { code })) as { data: { stockQty: number } }).data.stockQty;
const activeLines = async () =>
  ((await invoke('ticket.get')) as { data: { active: { lines: Array<{ code: string | null; qty: number }> } } }).data.active.lines;

test('F12 y Esc: el ticket queda exactamente igual y no se cobra nada', async () => {
  await page.getByLabel(BUSCAR).focus();
  await expect(lineCodes()).toHaveCount(4);
  const totalBefore = await total().innerText();

  await page.keyboard.press('F12');
  await expect(cobroDialog()).toBeVisible();
  await expect(cobroDialog().getByLabel('Pagó con')).toBeFocused();
  await expect(cobroDialog().getByRole('status', { name: 'Total a cobrar' })).toContainText(totalBefore);
  await page.keyboard.press('Escape');
  await expect(cobroDialog()).toHaveCount(0);

  await expect(lineCodes()).toHaveText([PAPITAS, AGUA, JABON, CHICHARRON]);
  await expect(total()).toHaveText(totalBefore);
  await expect(cambioVenta()).toHaveCount(0);
  await expect(page.getByLabel(BUSCAR)).toBeFocused();
});

test('«Pagó con» menor al total no deja cobrar: avisa cuánto falta', async () => {
  await page.keyboard.press('F12');
  await cobroDialog().getByLabel('Pagó con').fill('1');
  await expect(cobroDialog().getByRole('status', { name: 'Cambio' })).toContainText('Falta');
  await expect(cobroDialog().getByRole('button', { name: /Cobrar sin imprimir/ })).toBeDisabled();
  await page.keyboard.press('F2'); // no hace nada
  await expect(cobroDialog()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(cobroDialog()).toHaveCount(0);
  await expect(lineCodes()).toHaveCount(4);
});

test('vender 3 productos, F12, pagar $500 y F2: cambio correcto, folio 1, ticket vacío, existencia menor y el pendiente sigue', async () => {
  await page.getByLabel(BUSCAR).focus();
  await page.keyboard.press('Delete'); // borra el último renglón (chicharrón)
  await expect(lineCodes()).toHaveText([PAPITAS, AGUA, JABON]);
  const totalCents = toCents(await total().innerText());
  expect(totalCents).toBeGreaterThan(0);
  expect(totalCents).toBeLessThan(50_000);

  const sold = await activeLines();
  const before = await Promise.all(sold.map((l) => stockOf(l.code!)));

  await page.keyboard.press('F12');
  await expect(cobroDialog()).toBeVisible();
  await cobroDialog().getByLabel('Pagó con').fill('500');
  await expect(cobroDialog().getByRole('status', { name: 'Cambio' })).toContainText(`Cambio: ${money(50_000 - totalCents)}`);
  await page.keyboard.press('F2');
  await expect(cobroDialog()).toHaveCount(0);

  await expect(cambioVenta()).toContainText('Venta 1 cobrada');
  await expect(cambioVenta()).toContainText(`Cambio: ${money(50_000 - totalCents)}`);
  await expect(lineCodes()).toHaveCount(0);
  await expect(total()).toHaveText('$0.00');
  await expect(page.getByLabel(BUSCAR)).toBeFocused();
  // El ticket pendiente sigue ahí, junto al nuevo ticket vacío.
  await expect(tabs().getByRole('button')).toHaveCount(2);
  await expect(tabs().getByRole('button', { name: /Ticket 2 · 1 · \$12\.00/ })).toBeVisible();

  const after = await Promise.all(sold.map((l) => stockOf(l.code!)));
  expect(after).toEqual(before.map((q, i) => q - sold[i]!.qty));

  // En Productos se ve la existencia nueva.
  await page.keyboard.press('F3');
  await page.getByLabel('Buscar producto').fill('papitas');
  await expect(page.getByRole('row', { name: /Papitas fritas/ })).toContainText(`${after[0]} pz`);
  await page.keyboard.press('F1');
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
});

test('F12 con el ticket vacío avisa y no abre el diálogo', async () => {
  await page.getByLabel(BUSCAR).focus();
  await page.keyboard.press('F12');
  await expect(aviso()).toContainText('El ticket está vacío: no hay nada que cobrar.');
  await expect(cobroDialog()).toHaveCount(0);
});

test('cobrar el ticket pendiente con «Exacto» y F1: folio 2, cambio $0.00 y, sin impresora, ningún aviso', async () => {
  await osKey('F5');
  await expect(lineCodes()).toHaveText([AGUA]);
  await page.keyboard.press('F12');
  await expect(cobroDialog()).toBeVisible();
  await cobroDialog().getByRole('button', { name: 'Exacto' }).click();
  await expect(cobroDialog().getByLabel('Pagó con')).toHaveValue('12.00');
  await page.keyboard.press('F1');
  await expect(cobroDialog()).toHaveCount(0);

  await expect(cambioVenta()).toContainText('Venta 2 cobrada');
  await expect(cambioVenta()).toContainText('Cambio: $0.00');
  await expect(page.getByTestId('print-notice')).toHaveCount(0);
  await expect(page.locator('.toast')).not.toContainText('mpresora');
  await expect(lineCodes()).toHaveCount(0);
  await expect(tabs()).toHaveCount(0); // ya no hay pendientes
  await expect(page.getByLabel(BUSCAR)).toBeFocused();
});

test('el admin da de alta a un cajero; este entra directo (la caja ya está abierta) y debe elegir su contraseña', async () => {
  await page.getByRole('button', { name: /Usuarios/ }).click();
  await page.getByRole('button', { name: 'Nuevo usuario' }).click();
  await page.getByLabel('Nombre', { exact: true }).fill('Rosa');
  await page.getByLabel('Contraseña temporal').fill('temporal-1');
  // El acceso desde el celular pide la nube. En esta versión (sin nube) el usuario SÍ se crea, y la ventana dice qué falta.
  await page.getByLabel('Acceso desde el celular').check();
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.locator('.toast[data-visible]')).toContainText('Se creó a Rosa, pero no se pudo dar acceso desde el celular');
  await expect(page.locator('.toast[data-visible]')).toContainText('Conecta la caja a la nube');
  await expect(page.getByRole('list', { name: 'Usuarios' }).getByText('Rosa')).toBeVisible();
  const rosaRow = page.getByRole('list', { name: 'Usuarios' }).locator('li', { hasText: 'Rosa' });
  await expect(rosaRow).not.toContainText('Celular'); // no quedó con acceso: la caja no cambió nada
  await expect(rosaRow).toContainText('Contraseña temporal'); // y su contraseña sigue siendo la temporal

  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Rosa/);
  await typePassword('temporal-1');
  await expect(page.getByRole('heading', { name: 'Elige tu contraseña nueva' })).toBeVisible();

  // main rechaza todo lo demás mientras la contraseña sea temporal, aunque la ventana lo pida.
  expect(await invoke('ticket.get')).toMatchObject({ ok: false, error: { code: 'DEBE_CAMBIAR_CONTRASENA' } });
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
  await page.keyboard.press('F4');
  await expect(page.locator('.toast[data-visible]')).toContainText('no tiene permiso para entrar a Inventario');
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

test('Bitácora: escanear, borrar un renglón y cobrar el resto → solo el renglón borrado; el cajero ni la ve ni la consulta', async () => {
  // Rosa (cajero) no ve la pestaña y main le niega el reporte.
  await expect(page.getByRole('button', { name: /Bitácora/ })).toHaveCount(0);
  expect(await invoke('bitacora.report', { date: '2026-11-24', operatorId: null })).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });

  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Doña Mary/);
  await typePassword(ADMIN_PASSWORD);
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();

  // Las pruebas de antes ya borraron cosas hoy: se mide lo que cambia con esta venta.
  await page.getByRole('button', { name: /Bitácora/ }).click();
  const table = page.getByRole('table', { name: 'No cobrado' });
  const rows = table.locator('tbody tr');
  await expect(page.getByTestId('bitacora-day-total')).toBeVisible();
  const rowsBefore = await rows.count();
  const papitasBefore = await rows.filter({ hasText: 'Papitas' }).count();
  const totalBefore = toCents((await page.getByTestId('bitacora-day-total').locator('strong').innerText()));
  await page.getByRole('button', { name: /^Ventas(?! del)/ }).click();

  await scanWhole(PAPITAS);
  await scanWhole(AGUA);
  await expect(lineCodes()).toHaveText([PAPITAS, AGUA]);
  await page.getByLabel(BUSCAR).focus();
  await page.keyboard.press('Delete'); // borra el último renglón escaneado (agua)
  await expect(lineCodes()).toHaveText([PAPITAS]);
  const aguaCents = 1200; // «Agua mineral 600 ml» se dio de alta a $12.00
  await page.keyboard.press('F12');
  await cobroDialog().getByRole('button', { name: 'Exacto' }).click();
  await page.keyboard.press('F2');
  await expect(cobroDialog()).toHaveCount(0);

  await page.getByRole('button', { name: /Bitácora/ }).click();
  await expect(page.getByRole('heading', { name: 'Escaneado y no cobrado' })).toBeVisible();
  await expect(rows).toHaveCount(rowsBefore + 1);
  const nueva = rows.filter({ hasText: 'Agua mineral' }).last();
  await expect(nueva).toContainText('Renglón borrado');
  await expect(nueva).toContainText(money(aguaCents));
  expect(toCents(await page.getByTestId('bitacora-day-total').locator('strong').innerText())).toBe(totalBefore + aguaCents);
  // Lo que se cobró (papitas) no suma ninguna fila.
  await expect(rows.filter({ hasText: 'Papitas' })).toHaveCount(papitasBefore);
});

test('una lectura justo después de volver a Venta no se pierde, aunque la pantalla aún esté cargando', async () => {
  for (let i = 1; i <= 6; i++) {
    await page.getByRole('button', { name: /Bitácora/ }).click();
    await expect(page.getByRole('heading', { name: 'Escaneado y no cobrado' })).toBeVisible();
    await page.getByRole('button', { name: /^Ventas(?! del)/ }).click();
    await typeTimed([...timed(PAPITAS, 4), enter(4)]); // sin esperar a que Venta termine de cargar ni de enfocar el buscador
    await expect.poll(async () => {
      const r = (await invoke('ticket.get')) as { data: { active: { lines: Array<{ qty: number }> } } };
      return r.data.active.lines[0]?.qty ?? 0;
    }, { message: `la lectura ${i} se perdió` }).toBe(i);
  }
  await expect(lineCodes()).toHaveCount(1);
  expect(await invoke('ticket.delete')).toMatchObject({ ok: true });
});

test('si el foco pasa al buscador a media lectura, la lectura entera se agrega y ningún campo queda con restos', async () => {
  // Pasa al volver a Venta: mientras muestra «Cargando…» no hay buscador; cuando aparece toma el foco con la ráfaga ya empezada
  // (en el CI de Windows se perdió así la primera lectura). Aquí se provoca directo: la primera mitad cae en otro campo
  // y el buscador toma el foco para la segunda mitad.
  await page.evaluate(() => {
    const other = document.createElement('input');
    other.id = 'otro-campo';
    other.setAttribute('aria-label', 'Otro campo');
    document.body.append(other);
    other.focus();
    // La propia ventana cambia el foco al soltar la sexta tecla: cae justo a la mitad sin depender de lo que tarde la prueba.
    let released = 0;
    const takeFocus = () => {
      if (++released < 6) return;
      window.removeEventListener('keyup', takeFocus);
      document.querySelector<HTMLInputElement>('input[data-scan="field"]')?.focus();
    };
    window.addEventListener('keyup', takeFocus);
  });
  await typeTimed([...timed(PAPITAS, 4), enter(4)]);
  await expect(page.getByLabel(BUSCAR)).toBeFocused(); // el cambio de foco sí ocurrió
  await expect.poll(async () => {
    const r = (await invoke('ticket.get')) as { data: { active: { lines: Array<{ code: string | null; qty: number }> } } };
    return r.data.active.lines.map((l) => `${l.code}×${l.qty}`);
  }).toEqual([`${PAPITAS}×1`]);
  await expect(page.getByLabel(BUSCAR)).toHaveValue('');
  await expect(page.locator('#otro-campo')).toHaveValue('');
  await expect(page.getByText(/no está en el catálogo/)).toHaveCount(0);
  await page.evaluate(() => document.getElementById('otro-campo')?.remove());
  expect(await invoke('ticket.delete')).toMatchObject({ ok: true });
});

test('una lectura COMPLETA mientras Venta dice «Cargando la venta…» se agrega, no se pierde', async () => {
  // main retrasa ticket.get (solo con POS_DATA_DIR): Venta se queda en «Cargando…», sin buscador.
  const setDelay = (ms: number) => app.evaluate((_, d) => { (globalThis as { __posTicketGetDelayMs?: number }).__posTicketGetDelayMs = d; }, ms);
  const ticketLines = async () => {
    const r = (await invoke('ticket.get')) as { data: { active: { lines: Array<{ code: string | null; qty: number }> } } };
    return r.data.active.lines.map((l) => `${l.code}×${l.qty}`);
  };
  try {
    await page.getByRole('button', { name: /Bitácora/ }).click();
    await expect(page.getByRole('heading', { name: 'Escaneado y no cobrado' })).toBeVisible();
    await setDelay(1500);
    await page.getByRole('button', { name: /^Ventas(?! del)/ }).click();
    await expect(page.getByText('Cargando la venta…')).toBeVisible();
    await expect(page.getByLabel(BUSCAR)).toHaveCount(0);
    await scanWhole(PAPITAS); // lectura completa, con Enter, sin buscador
    await setDelay(0);
    await expect(page.getByLabel(BUSCAR)).toBeVisible({ timeout: 10_000 });
    await expect(lineCodes()).toHaveText([PAPITAS]);
    await expect.poll(ticketLines).toEqual([`${PAPITAS}×1`]);
    await expect(page.getByLabel(BUSCAR)).toHaveValue('');
  } finally {
    await setDelay(0);
  }
  expect(await invoke('ticket.delete')).toMatchObject({ ok: true });
});

test('caja: abrir con $500, vender, entrada $100, salida $50, corte con los números exactos, cerrar con otro contado y volver a pedir el efectivo inicial', async () => {
  const closeCurrentCash = async () => {
    await page.getByRole('button', { name: /Corte/ }).click();
    await expect(page.getByRole('heading', { name: 'Caja y corte' })).toBeVisible();
    const expected = toCents(await page.getByTestId('cut-expected').first().innerText());
    await page.getByLabel('Efectivo contado').fill(String(expected / 100));
    await page.getByRole('button', { name: 'Revisar' }).click();
    await expect(page.getByTestId('cut-difference')).toHaveText('Cuadra');
    await page.getByRole('button', { name: 'Cerrar corte', exact: true }).click();
    await expect(page.getByRole('heading', { name: '¿Efectivo inicial en caja?' })).toBeVisible();
  };

  // Las pruebas de antes dejaron una caja abierta con ventas: se cierra para partir de $500 exactos.
  await closeCurrentCash();
  await page.getByLabel('Efectivo inicial').fill('500');
  await page.getByRole('button', { name: 'Abrir caja' }).click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();

  // Una venta de $18.50 (papitas, sin costo registrado en esta prueba).
  await scanWhole(PAPITAS);
  await expect(lineCodes()).toHaveText([PAPITAS]);
  await page.keyboard.press('F12');
  await cobroDialog().getByRole('button', { name: 'Exacto' }).click();
  await page.keyboard.press('F2');
  await expect(cobroDialog()).toHaveCount(0);
  await expect(cambioVenta()).toContainText('cobrada');

  // F7: entrada de $100.
  await page.getByLabel(BUSCAR).focus();
  await page.keyboard.press('F7');
  const entrada = page.getByRole('dialog', { name: 'Entrada de efectivo' });
  await expect(entrada).toBeVisible();
  await entrada.getByLabel('Monto').fill('100');
  await entrada.getByLabel('Motivo').fill('Cambio del dueño');
  await page.keyboard.press('Enter');
  await expect(entrada).toHaveCount(0);
  await expect(aviso()).toContainText('Entrada registrada: $100.00');

  // F8: una salida mayor que lo que hay se rechaza con un mensaje claro y el diálogo sigue abierto; una de $50 pasa.
  await page.getByLabel(BUSCAR).focus();
  await page.keyboard.press('F8');
  const salida = page.getByRole('dialog', { name: 'Salida de efectivo' });
  await expect(salida).toBeVisible();
  await salida.getByLabel('Monto').fill('9999');
  await salida.getByLabel('Motivo').fill('Demasiado');
  await page.keyboard.press('Enter');
  await expect(salida.getByRole('alert')).toContainText('No hay tanto efectivo en caja');
  await salida.getByLabel('Monto').fill('50');
  await salida.getByLabel('Motivo').fill('Pago a proveedor');
  await page.keyboard.press('Enter');
  await expect(salida).toHaveCount(0);
  await expect(aviso()).toContainText('Salida registrada: $50.00');

  // El corte: 500.00 + 100.00 + 18.50 − 50.00 = 568.50. Mary tiene reportes.ver, así que ve departamentos y ganancia.
  await page.getByRole('button', { name: /Corte/ }).click();
  await expect(page.getByTestId('cut-opening')).toHaveText('$500.00');
  await expect(page.getByTestId('cut-inflows')).toHaveText('$100.00');
  await expect(page.getByTestId('cut-sales')).toHaveText('$18.50');
  await expect(page.getByTestId('cut-outflows')).toHaveText('$50.00');
  await expect(page.getByTestId('cut-expected')).toHaveText('$568.50');
  const movimientos = page.getByRole('table', { name: 'Entradas y salidas de efectivo' }).locator('tbody tr');
  await expect(movimientos).toHaveCount(2);
  await expect(movimientos.nth(0)).toContainText('Cambio del dueño');
  await expect(movimientos.nth(0)).toContainText('Doña Mary');
  await expect(movimientos.nth(1)).toContainText('Pago a proveedor');
  await expect(movimientos.nth(1)).toContainText('−$50.00');
  await expect(page.getByRole('table', { name: 'Ventas por departamento' })).toContainText('Sin departamento');
  await expect(page.getByTestId('cut-profit')).toHaveText('$0.00');
  await expect(page.getByTestId('cut-no-cost')).toHaveText('$18.50');

  // Consultar no cierra nada: la caja sigue abierta.
  expect(await invoke('cash.status')).toMatchObject({ ok: true, data: { session: { openingCents: 50_000 } } });

  // Cerrar con un contado distinto ($560.00): faltan $8.50. Cambiar el contado vuelve a pedir la revisión.
  await page.getByLabel('Efectivo contado').fill('560');
  await page.getByRole('button', { name: 'Revisar' }).click();
  await expect(page.getByTestId('cut-counted')).toHaveText('$560.00');
  await expect(page.getByTestId('cut-difference')).toHaveText('Faltan $8.50');
  await page.getByLabel('Efectivo contado').fill('561');
  await expect(page.getByRole('status', { name: 'Revisión del corte' })).toHaveCount(0);
  await page.getByLabel('Efectivo contado').fill('560');
  await page.getByRole('button', { name: 'Revisar' }).click();
  await expect(page.getByTestId('cut-difference')).toHaveText('Faltan $8.50');
  await page.getByRole('button', { name: 'Cerrar corte', exact: true }).click();

  // La app vuelve a pedir el efectivo inicial y main no deja vender mientras no se abra otra caja.
  await expect(page.getByRole('heading', { name: '¿Efectivo inicial en caja?' })).toBeVisible();
  expect(await invoke('cash.status')).toMatchObject({ ok: true, data: { session: null } });
  expect(await invoke('ticket.addBarcode', { code: PAPITAS, source: 'teclado' })).toMatchObject({ ok: false, error: { code: 'CONFLICTO' } });
  expect(await invoke('cash.history', { limit: 60 })).toMatchObject({
    ok: true, data: [{ expectedCents: 56_850, countedCents: 56_000, differenceCents: -850, openedByName: 'Doña Mary', closedByName: 'Doña Mary' }, expect.anything()],
  });

  // Se abre otra caja y el corte cerrado queda en «Cortes anteriores», con su detalle de solo lectura.
  await page.getByLabel('Efectivo inicial').fill('200');
  await page.getByRole('button', { name: 'Abrir caja' }).click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  await page.getByRole('button', { name: /Corte/ }).click();
  const anteriores = page.getByRole('table', { name: 'Cortes anteriores' });
  const ultimo = anteriores.locator('tbody tr').first();
  await expect(ultimo).toContainText('Faltan $8.50');
  await expect(ultimo).toContainText('$568.50');
  await ultimo.getByRole('button', { name: 'Ver' }).click();
  const detalle = page.getByRole('article', { name: 'Detalle del corte' });
  await expect(detalle).toContainText('Faltan $8.50');
  await expect(detalle).toContainText('Pago a proveedor');
  await detalle.getByRole('button', { name: 'Reimprimir' }).click();
  await expect(aviso()).toContainText('Impresora no configurada');

  await page.getByRole('button', { name: /^Ventas(?! del)/ }).click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
});

test('ventas del día: vender 3 productos, devolver 1 (existencia y corte), cancelar el resto y buscar por folio', async () => {
  const create = (description: string, code: string, priceCents: number, costCents: number) =>
    invoke('products.create', {
      description, departmentId: NO_DEPARTMENT_ID, unit: 'pieza', costCents, priceCents,
      wholesalePriceCents: null, minStock: 0, barcodes: [code],
    });
  const UNO = '7509000000011';
  const DOS = '7509000000028';
  const TRES = '7509000000035';
  expect(await create('D2 Uno', UNO, 1_000, 500)).toMatchObject({ ok: true });
  expect(await create('D2 Dos', DOS, 2_000, 1_000)).toMatchObject({ ok: true });
  expect(await create('D2 Tres', TRES, 3_000, 1_500)).toMatchObject({ ok: true });

  // La caja que dejó la prueba anterior: $200.00. Se anota el esperado de partida del corte.
  await page.getByRole('button', { name: /Corte/ }).click();
  const startExpected = toCents(await page.getByTestId('cut-expected').first().innerText());
  await page.getByRole('button', { name: /^Ventas(?! del)/ }).click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();

  // Vender los 3 productos ($60.00) y cobrar.
  const before = { uno: await stockOf(UNO), dos: await stockOf(DOS), tres: await stockOf(TRES) };
  await page.getByLabel(BUSCAR).focus();
  await scanWhole(UNO);
  await scanWhole(DOS);
  await scanWhole(TRES);
  await expect(lineCodes()).toHaveText([UNO, DOS, TRES]);
  await page.keyboard.press('F12');
  await cobroDialog().getByLabel('Pagó con').fill('100');
  await page.keyboard.press('F2');
  await expect(cobroDialog()).toHaveCount(0);
  const folio = Number(/Venta (\d+) cobrada/.exec(await cambioVenta().innerText())?.[1]);
  expect(folio).toBeGreaterThan(0);
  expect(await stockOf(UNO)).toBe(before.uno - 1);

  // Ventas del día: la venta sale cobrada y sin reembolsos.
  await page.getByRole('button', { name: /^Ventas del día/ }).click();
  await expect(page.getByRole('heading', { name: 'Ventas del día' })).toBeVisible();
  const row = page.getByTestId('sale-row').filter({ has: page.getByTestId('sale-folio').getByText(String(folio), { exact: true }) });
  await expect(row.getByTestId('sale-status')).toHaveText('Cobrada');
  await expect(row.getByTestId('sale-refunded')).toHaveText('');

  // Buscar por folio: solo esa venta; un folio que no existe no trae nada.
  await page.getByLabel('Folio').fill('99999');
  await page.getByLabel('Folio').press('Enter');
  await expect(page.getByText('No hay ventas.')).toBeVisible();
  await page.getByLabel('Folio').fill(String(folio));
  await page.getByLabel('Folio').press('Enter');
  await expect(page.getByTestId('sale-row')).toHaveCount(1);
  await expect(page.getByTestId('sale-folio')).toHaveText(String(folio));
  await page.getByRole('button', { name: `Ver venta ${folio}` }).click();
  const detalle = page.getByRole('region', { name: 'Detalle de la venta' });
  await expect(detalle).toContainText('D2 Uno');
  await expect(detalle).toContainText('D2 Tres');
  await expect(detalle).toContainText('$60.00');

  // Devolver 1 pieza de «D2 Dos» ($20.00): sigue «Cobrada», lo reembolsado se ve y la existencia sube.
  await detalle.getByRole('button', { name: 'Devolver artículos' }).click();
  const devolver = page.getByRole('dialog', { name: `Devolver de la venta ${folio}` });
  await expect(devolver).toBeVisible();
  await devolver.getByLabel(/Devolver de «D2 Dos»/).fill('1');
  await devolver.getByLabel('Motivo').fill('Venía abierto');
  await devolver.getByRole('button', { name: 'Devolver', exact: true }).click();
  await expect(devolver).toHaveCount(0);
  await expect(page.getByTestId('sale-refunded')).toHaveText('$20.00');
  await expect(page.getByTestId('sale-status')).toHaveText('Cobrada');
  await expect(detalle).toContainText('Venía abierto');
  expect(await stockOf(DOS)).toBe(before.dos);

  // El corte muestra la línea de reembolsos y el esperado ya neto.
  await page.getByRole('button', { name: /Corte/ }).click();
  await expect(page.getByTestId('cut-refunds')).toHaveText('−$20.00');
  await expect(page.getByTestId('cut-expected')).toHaveText(money(startExpected + 6_000 - 2_000));

  // Cancelar el resto ($40.00): estado «Cancelada», todo regresa a la existencia y el esperado vuelve al de partida.
  await page.getByRole('button', { name: /^Ventas del día/ }).click();
  await page.getByLabel('Folio').fill(String(folio));
  await page.getByLabel('Folio').press('Enter');
  await page.getByRole('button', { name: `Ver venta ${folio}` }).click();
  await detalle.getByRole('button', { name: 'Cancelar venta' }).click();
  const cancelar = page.getByRole('dialog', { name: `Cancelar la venta ${folio}` });
  await expect(cancelar).toBeVisible();
  await cancelar.getByLabel('Motivo').fill('El cliente no se la llevó');
  await cancelar.getByRole('button', { name: 'Cancelar venta' }).click();
  await expect(cancelar).toHaveCount(0);
  await expect(page.getByTestId('sale-status')).toHaveText('Cancelada');
  await expect(page.getByTestId('sale-refunded')).toHaveText('$60.00');
  await expect(detalle).toContainText('El cliente no se la llevó');
  await expect(detalle.getByRole('button', { name: 'Cancelar venta' })).toHaveCount(0);
  expect({ uno: await stockOf(UNO), dos: await stockOf(DOS), tres: await stockOf(TRES) }).toEqual(before);

  await page.getByRole('button', { name: /Corte/ }).click();
  await expect(page.getByTestId('cut-sales')).toContainText('$');
  await expect(page.getByTestId('cut-refunds')).toHaveText('−$60.00');
  await expect(page.getByTestId('cut-expected')).toHaveText(money(startExpected));

  // Cancelar otra vez por el canal: CONFLICTO.
  const sale = ((await invoke('sales.list', { folio })) as { data: Array<{ id: string }> }).data[0]!;
  expect(await invoke('sales.cancel', { saleId: sale.id, refundId: crypto.randomUUID(), reason: 'otra vez' }))
    .toMatchObject({ ok: false, error: { code: 'CONFLICTO' } });
});

test('inventario (F4): agregar 10 piezas con costo, ajuste por conteo y producto bajo', async () => {
  const created = await invoke('products.create', {
    description: 'D3 Café molido', departmentId: NO_DEPARTMENT_ID, unit: 'pieza', costCents: 1000, priceCents: 3000,
    wholesalePriceCents: null, minStock: 5, barcodes: ['2000000000031'],
  });
  expect(created).toMatchObject({ ok: true });

  await osKey('F4');
  await expect(page.getByRole('heading', { name: 'Inventario', exact: true })).toBeVisible();
  await page.getByLabel('Buscar producto').fill('d3 cafe');
  const fila = page.getByRole('table', { name: 'Productos para inventario' }).getByRole('row', { name: /D3 Café molido/ });
  await expect(fila).toContainText('0 pz');

  // Agregar 10 piezas con costo $12.50.
  await fila.getByRole('button', { name: 'Agregar' }).click();
  const agregar = page.getByRole('dialog', { name: 'Agregar a inventario' });
  await agregar.getByLabel('Piezas que llegaron').fill('10');
  await agregar.getByLabel(/Costo por pieza/).fill('12.50');
  await agregar.getByRole('button', { name: 'Agregar', exact: true }).click();
  await expect(agregar).toHaveCount(0);
  await expect(fila).toContainText('10 pz');
  await expect(page.getByRole('table', { name: 'Productos bajos' })).not.toContainText('D3 Café molido');

  // En Productos se ven la existencia nueva y el último costo.
  await page.getByRole('button', { name: /^Productos/ }).click();
  await page.getByLabel('Buscar producto').fill('d3 cafe');
  const filaProductos = page.getByRole('row', { name: /D3 Café molido/ });
  await expect(filaProductos).toContainText('10 pz');
  await filaProductos.getByRole('button', { name: 'Editar' }).click();
  await expect(page.getByLabel('Costo')).toHaveValue('12.50');
  await page.getByRole('button', { name: 'Cancelar' }).click();

  // Ajuste por conteo: contar 3 deja una diferencia de −7 y el producto queda bajo (mínimo 5).
  await osKey('F4');
  await page.getByLabel('Buscar producto').fill('d3 cafe');
  await fila.getByRole('button', { name: 'Contar' }).click();
  const contar = page.getByRole('dialog', { name: 'Ajuste por conteo' });
  await contar.getByLabel('Piezas contadas').fill('10');
  await contar.getByLabel('Motivo').fill('Conteo del estante');
  await contar.getByRole('button', { name: 'Ajustar existencia' }).click();
  await expect(contar.getByRole('alert')).toContainText('La existencia ya es esa.');
  await contar.getByLabel('Piezas contadas').fill('3');
  await contar.getByRole('button', { name: 'Ajustar existencia' }).click();
  await expect(contar).toHaveCount(0);
  await expect(fila).toContainText('3 pz');
  const bajos = page.getByRole('table', { name: 'Productos bajos' });
  await expect(bajos.getByRole('row', { name: /D3 Café molido/ })).toContainText('3 pz');
  await expect(bajos.getByRole('row', { name: /D3 Café molido/ })).toContainText('5 pz');

  await page.getByRole('button', { name: /^Ventas(?! del)/ }).click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
});

test('inventario: una unidad mal inferida se corrige con ajuste a 0, cambio de unidad en Productos y ajuste a lo contado', async () => {
  const created = await invoke('products.create', {
    description: 'D3 Frijol', departmentId: NO_DEPARTMENT_ID, unit: 'pieza', costCents: null, priceCents: 3200,
    wholesalePriceCents: null, minStock: 0, barcodes: ['2000000000048'],
  });
  expect(created).toMatchObject({ ok: true });
  const id = (created as { data: { product: { id: string } } }).data.product.id;
  expect(await invoke('inventory.add', { movementId: crypto.randomUUID(), productId: id, qty: 8, costCents: null }))
    .toMatchObject({ ok: true });

  await osKey('F4');
  await page.getByLabel('Buscar producto').fill('d3 frijol');
  const fila = page.getByRole('table', { name: 'Productos para inventario' }).getByRole('row', { name: /D3 Frijol/ });
  await expect(fila).toContainText('8 pz');

  // 1. Ajuste a 0.
  await fila.getByRole('button', { name: 'Contar' }).click();
  const aCero = page.getByRole('dialog', { name: 'Ajuste por conteo' });
  await aCero.getByLabel('Piezas contadas').fill('0');
  await aCero.getByLabel('Motivo').fill('Unidad mal inferida');
  await aCero.getByRole('button', { name: 'Ajustar existencia' }).click();
  await expect(aCero).toHaveCount(0);
  await expect(fila).toContainText('0 pz');

  // 2. Cambiar la unidad en Productos (con existencia 0 ya se puede).
  await page.getByRole('button', { name: /^Productos/ }).click();
  await page.getByLabel('Buscar producto').fill('d3 frijol');
  await page.getByRole('row', { name: /D3 Frijol/ }).getByRole('button', { name: 'Editar' }).click();
  await page.getByLabel('Unidad').selectOption('granel');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('row', { name: /D3 Frijol/ })).toContainText('Granel');

  // 3. Ajuste a lo contado, ahora en kilos.
  await osKey('F4');
  await page.getByLabel('Buscar producto').fill('d3 frijol');
  await fila.getByRole('button', { name: 'Contar' }).click();
  const contado = page.getByRole('dialog', { name: 'Ajuste por conteo' });
  await contado.getByLabel('Kilos contados').fill('2.500');
  await contado.getByLabel('Motivo').fill('Conteo después de cambiar la unidad');
  await contado.getByRole('button', { name: 'Ajustar existencia' }).click();
  await expect(contado).toHaveCount(0);
  await expect(fila).toContainText('2.500 kg');

  await page.getByRole('button', { name: /^Ventas(?! del)/ }).click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
});

test('nube: el admin ve la pestaña «Nube» y el cajero ni la ve ni llama a sus canales', async () => {
  // Sin la URL y la llave publicable en el build (apps/desktop/.env.local), la pantalla lo dice y no pide nada.
  // Si el build sí las trae, se ve el formulario. En ningún caso la prueba se conecta a internet.
  await page.getByRole('button', { name: 'Nube', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nube', exact: true })).toBeVisible();
  const status = (await invoke('cloud.status')) as { ok: true; data: { configured: boolean; connected: boolean } };
  expect(status.ok).toBe(true);
  expect(status.data.connected).toBe(false);
  if (status.data.configured) {
    await expect(page.getByRole('heading', { name: 'Conectar con la nube' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Conectar' })).toBeDisabled(); // sin correo ni contraseña
  } else {
    await expect(page.getByText('Esta versión no tiene la nube configurada.')).toBeVisible();
    // El código de la tienda y el QR salen de la nube: sin ella, la pantalla lo explica y no inventa nada.
    await expect(page.getByTestId('nube-sin-codigo')).toContainText('aparecen cuando la caja se conecta con la nube');
    await expect(page.getByTestId('codigo-tienda')).toHaveCount(0);
    await expect(page.getByTestId('qr-celular')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Vincular el celular' })).toHaveCount(0);
    expect(await invoke('cloud.connect', { email: 'duena@tienda.mx', password: 'x' }))
      .toMatchObject({ ok: false, error: { code: 'VALIDACION', message: 'Esta versión no tiene la nube configurada.' } });
  }
  // Desconectar sin estar conectada no truena.
  expect(await invoke('cloud.disconnect')).toMatchObject({ ok: true, data: { connected: false } });
  expect(await invoke('cloud.status')).toMatchObject({ ok: true, data: { storeCode: null, mobileUrl: null } });
  // Sin nube no hay usuarios del celular pendientes, y dar acceso avisa en lugar de cambiar algo.
  expect(await invoke('cloud.mobilePending')).toMatchObject({ ok: true, data: [] });
  const users = (await invoke('users.list')) as { ok: true; data: Array<{ id: string; name: string }> };
  const rosa = users.data.find((u) => u.name === 'Rosa')!;
  expect(await invoke('users.setMobileAccess', { id: rosa.id, enabled: true, password: 'clave-del-celular-1' }))
    .toMatchObject({ ok: false, error: { code: 'VALIDACION', message: expect.stringContaining('Conecta la caja a la nube') } });
  expect(await invoke('users.setMobileAccess', { id: rosa.id, enabled: true, password: '1234567' }))
    .toMatchObject({ ok: false, error: { code: 'VALIDACION', message: expect.stringContaining('8 caracteres') } });

  // El cajero no ve la pestaña y main le niega los tres canales.
  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Rosa/);
  await typePassword('clave-rosa-1');
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nube', exact: true })).toHaveCount(0);
  for (const channel of ['cloud.status', 'cloud.disconnect', 'cloud.mobilePending'] as const) {
    expect(await invoke(channel)).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  }
  expect(await invoke('users.setMobileAccess', { id: rosa.id, enabled: false })).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  expect(await invoke('cloud.connect', { email: 'a@b.mx', password: 'x' })).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });

  // Se deja la sesión del admin, como la encontraron las pruebas de antes.
  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Doña Mary/);
  await typePassword(ADMIN_PASSWORD);
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
});

test('nube: en la versión de pruebas la barra dice «sin nube», sigue vendiendo y los atorados son solo del admin', async () => {
  // Sin sesión de la nube (ni la URL en el build de pruebas) la sincronización no corre: solo se ve el estado.
  await expect(page.getByText(/Nube: sin nube/)).toBeVisible();
  expect(await invoke('cloud.sync')).toMatchObject({ ok: true, data: { state: 'sin_nube', pending: 0, stuck: 0, lastSyncAt: null } });
  expect(await invoke('cloud.stuck')).toMatchObject({ ok: true, data: [] });
  expect(await invoke('cloud.retryStuck', {})).toMatchObject({ ok: true, data: { state: 'sin_nube' } });

  // Nada se rompe: el cambio de pestañas y la venta siguen funcionando.
  await page.getByRole('button', { name: 'Nube', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nube', exact: true })).toBeVisible();
  await expect(page.getByText(/Nube: sin nube/)).toBeVisible();
  await page.getByRole('button', { name: /^Venta/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();

  // El cajero ve el estado (son solo conteos) pero no la lista de atorados ni puede reintentar.
  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Rosa/);
  await typePassword('clave-rosa-1');
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  await expect(page.getByText(/Nube: sin nube/)).toBeVisible();
  expect(await invoke('cloud.sync')).toMatchObject({ ok: true, data: { state: 'sin_nube' } });
  expect(await invoke('cloud.stuck')).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  expect(await invoke('cloud.retryStuck', {})).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });

  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Doña Mary/);
  await typePassword(ADMIN_PASSWORD);
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
});

test('cobrar con la caja cerrada por otro lado: el diálogo explica por qué, el ticket queda intacto y al cerrarlo pide el efectivo inicial', async () => {
  const ticketLines = async () => JSON.stringify(((await invoke('ticket.get')) as { data: { active: { lines: unknown } } }).data.active.lines);

  await page.getByRole('button', { name: /^Venta/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  await page.getByLabel(BUSCAR).focus();
  await scanWhole(PAPITAS);
  await expect.poll(async () => (await ticketLines()).includes(PAPITAS)).toBe(true);
  const before = await ticketLines();

  await page.keyboard.press('F12');
  await expect(cobroDialog()).toBeVisible();

  // La caja se cierra con el diálogo abierto (en la vida real: un comando del celular). La pantalla NO cambia de golpe.
  expect(await invoke('cash.close', { countedCents: 0, print: false })).toMatchObject({ ok: true });
  await expect(cobroDialog()).toBeVisible();

  await cobroDialog().getByRole('button', { name: 'Exacto' }).click();
  await page.keyboard.press('F2');
  await expect(cobroDialog().getByRole('alert')).toContainText('La caja está cerrada. Abre la caja y vuelve a cobrar este ticket.');
  await expect(cobroDialog()).toBeVisible();
  expect(await ticketLines()).toBe(before);

  // Al cerrar el diálogo, ahora sí se pide el efectivo inicial.
  await page.keyboard.press('Escape');
  await expect(cobroDialog()).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '¿Efectivo inicial en caja?' })).toBeVisible();

  // El ticket sigue donde estaba y se puede cobrar en la caja nueva.
  await page.getByLabel('Efectivo inicial').fill('100');
  await page.getByRole('button', { name: 'Abrir caja' }).click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  expect(await ticketLines()).toBe(before);
  await page.keyboard.press('F12');
  await cobroDialog().getByRole('button', { name: 'Exacto' }).click();
  await page.keyboard.press('F2');
  await expect(cobroDialog()).toHaveCount(0);
  await expect(cambioVenta()).toContainText('cobrada');
});

test('una sola caja: con la caja cerrada, la admin llega a «Nube» desde «¿Efectivo inicial?» y el cajero no', async () => {
  // La caja se cierra (en la vida real: el celular o el corte). La admin sigue pudiendo desconectar o reemplazar la caja.
  expect(await invoke('cash.close', { countedCents: 0, print: false })).toMatchObject({ ok: true });
  await expect(page.getByRole('heading', { name: '¿Efectivo inicial en caja?' })).toBeVisible();

  await page.getByRole('button', { name: 'Nube', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nube', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '¿Efectivo inicial en caja?' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Volver', exact: true }).click();
  await expect(page.getByRole('heading', { name: '¿Efectivo inicial en caja?' })).toBeVisible();

  // El cajero ve la pantalla sin el botón.
  await page.getByRole('button', { name: 'Cambiar de usuario' }).click();
  await pickUser(/Rosa/);
  await typePassword('clave-rosa-1');
  await expect(page.getByRole('heading', { name: '¿Efectivo inicial en caja?' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nube', exact: true })).toHaveCount(0);

  // Se deja la caja abierta y la sesión de la admin, como la encontraron las pruebas de antes.
  await page.getByLabel('Efectivo inicial').fill('100');
  await page.getByRole('button', { name: 'Abrir caja' }).click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Doña Mary/);
  await typePassword(ADMIN_PASSWORD);
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
});

const backupFiles = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.startsWith('respaldo-') && f.endsWith('.db')) : []);

test('respaldos: la admin ve el último respaldo, «Respaldar ahora» crea el archivo, elige otra carpeta y, si desaparece, cae en la de por omisión con aviso', async () => {
  await page.getByRole('button', { name: 'Respaldos', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Respaldos', exact: true })).toBeVisible();
  await expect(page.getByTestId('backup-folder')).toContainText(backupDir);

  // «Respaldar ahora» deja un archivo más en la carpeta por omisión y la pantalla muestra la fecha.
  const before = backupFiles(backupDir).length;
  await page.getByRole('button', { name: 'Respaldar ahora' }).click();
  await expect(page.getByText('Respaldo listo.')).toBeVisible();
  expect(backupFiles(backupDir).length).toBe(before + 1);
  await expect(page.getByTestId('backup-last')).not.toContainText('Todavía no hay respaldos');
  await expect(page.getByTestId('backup-last')).toContainText('a mano');
  await expect(page.getByTestId('backup-warning')).toHaveCount(0);

  // Otra carpeta (una USB): main la elige con POS_BACKUP_PICK, porque Playwright no maneja el diálogo del sistema.
  const usb = mkdtempSync(join(tmpdir(), 'pos-e2e-usb-'));
  await app.evaluate((_, folder) => { process.env['POS_BACKUP_PICK'] = folder; }, usb);
  await page.getByRole('button', { name: 'Cambiar carpeta' }).click();
  await expect(page.getByTestId('backup-folder')).toContainText(usb);
  await page.getByRole('button', { name: 'Respaldar ahora' }).click();
  await expect.poll(() => backupFiles(usb).length).toBe(1);
  await expect(page.getByTestId('backup-warning')).toHaveCount(0);

  // La USB se desconecta: no se vuelve a crear, el respaldo cae en la carpeta por omisión y la pantalla avisa.
  const beforeDefault = backupFiles(backupDir).length;
  rmSync(usb, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  await page.getByRole('button', { name: 'Respaldar ahora' }).click();
  await expect(page.getByTestId('backup-warning')).toContainText('no está disponible');
  expect(existsSync(usb)).toBe(false);
  expect(backupFiles(backupDir).length).toBe(beforeDefault + 1);
  await expect(page.getByTestId('backup-folder')).toContainText(backupDir);

  // Volver a la carpeta por omisión.
  await page.getByRole('button', { name: 'Usar la carpeta por omisión' }).click();
  await expect(page.getByRole('button', { name: 'Usar la carpeta por omisión' })).toHaveCount(0);
});

test('respaldos: el cajero ni ve la pestaña ni llama a sus canales', async () => {
  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Rosa/);
  await typePassword('clave-rosa-1');
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Respaldos', exact: true })).toHaveCount(0);
  for (const channel of ['backup.status', 'backup.now', 'backup.pickFolder', 'backup.useDefaultFolder'] as const) {
    expect(await invoke(channel)).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  }
  // Sin actualización descargada, instalar no hace nada y no pasa por el permiso de admin.
  expect(await invoke('updates.installNow')).toMatchObject({ ok: false, error: { code: 'CONFLICTO' } });

  await page.getByRole('button', { name: 'Cambiar usuario' }).click();
  await pickUser(/Doña Mary/);
  await typePassword(ADMIN_PASSWORD);
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
});
