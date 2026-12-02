// La ventana se cae y la app la recupera sola. Va en su propio archivo, con su app y su base: si falla, no cancela
// las pruebas de `caja.spec.ts`.
//
// Cuidado al tocarla (ver docs/TRAMPAS.md): desde que se provoca la caída ya no se puede usar `page`.
//   - Si Playwright tiene una orden pendiente en la ventana que se cae, lanza «Target crashed» fuera de la prueba.
//   - Un `executeJavaScript` mandado a la ventana que se está cayendo no responde nunca.
// Por eso todo se hace desde main y se espera a que main avise que la ventana nueva terminó de cargar.

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const APP_DIR = resolve(__dirname, '../apps/desktop');
const ADMIN_PASSWORD = 'clave-admin-1';
const NO_DEPARTMENT_ID = '79eaec9c-0e3e-4b07-b3e3-b9820bdb2a88';
const PAPITAS = '7501055300846';
const AGUA = '7501000111206';

// La traza captura la ventana en segundo plano, o sea, órdenes pendientes justo cuando se cae.
test.use({ trace: 'off' });

let dataDir: string;
let backupDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'pos-e2e-caida-'));
  backupDir = mkdtempSync(join(tmpdir(), 'pos-e2e-caida-respaldos-'));
  app = await electron.launch({
    args: [APP_DIR],
    env: { ...process.env, POS_DATA_DIR: dataDir, POS_BACKUP_DIR: backupDir, POS_NO_MAXIMIZE: '1', ELECTRON_RENDERER_URL: '' },
  });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  rmSync(backupDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const invoke = (channel: string, input?: unknown) =>
  page.evaluate(
    ([c, i]) => (window as unknown as { pos: { invoke: (ch: string, inp?: unknown) => Promise<unknown> } }).pos.invoke(c as string, i),
    [channel, input] as const,
  );

/** Configura la tienda, abre la caja y deja una venta en curso con dos renglones. */
const prepareSale = async () => {
  await page.getByLabel('Nombre de la tienda').fill('Abarrotes de prueba');
  await page.getByLabel('Nombre del administrador').fill('Doña Mary');
  await page.getByLabel('Contraseña del administrador').fill(ADMIN_PASSWORD);
  await page.getByLabel('Repite la contraseña').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Crear tienda' }).click();
  await expect(page.getByRole('heading', { name: 'Comenzar nuevo turno' })).toBeVisible();
  await expect(page.getByLabel('Contraseña')).toBeFocused();
  await page.keyboard.type(ADMIN_PASSWORD, { delay: 60 });
  await page.keyboard.press('Enter');
  await page.getByLabel('Efectivo inicial').fill('500');
  await page.getByRole('button', { name: 'Abrir caja' }).click();
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();

  for (const [description, code, priceCents] of [['Papitas fritas', PAPITAS, 1850], ['Agua mineral 600 ml', AGUA, 1200]] as const) {
    expect(await invoke('products.create', {
      description, departmentId: NO_DEPARTMENT_ID, unit: 'pieza', costCents: null, priceCents,
      wholesalePriceCents: null, minStock: 0, barcodes: [code],
    })).toMatchObject({ ok: true });
  }
  for (const code of [PAPITAS, PAPITAS, AGUA]) {
    expect(await invoke('ticket.addBarcode', { code, source: 'teclado' })).toMatchObject({ ok: true });
  }
  await expect(page.locator('.ticket-table .line .code')).toHaveText([PAPITAS, AGUA]);
  await expect(page.locator('.ticket-table .line .qty')).toHaveText(['2', '1']);
};

/** Lo que se ve en la ventana, leído desde main. Solo se llama cuando no se está cayendo ni recargando. */
const screen = () => app.evaluate(async ({ BrowserWindow }) => {
  const wc = BrowserWindow.getAllWindows()[0]!.webContents;
  return (await wc.executeJavaScript(`(() => {
    const texts = (selector) => [...document.querySelectorAll(selector)].map((el) => el.textContent.trim());
    return {
      text: document.body.innerText,
      codes: texts('.ticket-table .line .code'),
      qtys: texts('.ticket-table .line .qty'),
      total: texts('.ticket-total-amount').join(),
    };
  })()`)) as { text: string; codes: string[]; qtys: string[]; total: string };
});

test('si la ventana se cae, se recupera con la sesión y la venta en curso', async () => {
  await prepareSale();
  const before = await screen();
  expect(before.total).toBe('$49.00');

  await page.keyboard.press('Control+Shift+D');
  await expect(page.getByRole('button', { name: 'Forzar caída de la ventana' })).toBeVisible();

  // A partir de aquí no se usa `page`. Main anota la caída y la carga de la ventana nueva, y presiona el botón.
  const oldPid = await app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0]!.webContents;
    const state: { reason: string | null; reloaded: boolean } = { reason: null, reloaded: false };
    (globalThis as unknown as { recovery: typeof state }).recovery = state;
    wc.once('render-process-gone', (_event, details) => {
      state.reason = details.reason;
      wc.once('did-finish-load', () => { state.reloaded = true; });
    });
    const pid = wc.getOSProcessId();
    // Sin esperar la respuesta: la ventana que contestaría está por caerse.
    void wc.executeJavaScript(
      `void [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Forzar caída de la ventana').click()`,
    );
    return pid;
  });

  // En Linux la caída tarda más de un segundo (el sistema guarda el volcado de memoria).
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { recovery: unknown }).recovery), { timeout: 30_000 })
    .toEqual({ reason: 'crashed', reloaded: true });

  // La ventana nueva ya cargó; falta que pinte la venta.
  await expect.poll(async () => (await screen()).codes, { timeout: 20_000 }).toEqual([PAPITAS, AGUA]);
  await expect.poll(async () => (await screen()).text).toContain('La pantalla se cerró y se recuperó sola');
  const after = await screen();
  expect(after.text).toContain('Venta actual'); // sesión intacta: no pidió contraseña
  expect(after).toMatchObject({ codes: before.codes, qtys: before.qtys, total: before.total }); // venta en curso intacta
  const newPid = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getOSProcessId());
  expect(newPid).not.toBe(oldPid); // es otro proceso de ventana, no la pantalla de antes
});
