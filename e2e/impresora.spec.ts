// Impresión de tickets (F1) con la impresora falsa (`POS_FAKE_PRINTER`): registra los trabajos en main en vez de imprimir.
// Va en su propio archivo, con su app y su base. Las pruebas son en serie: cada una sigue donde quedó la anterior.

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const APP_DIR = resolve(__dirname, '../apps/desktop');
const ADMIN_PASSWORD = 'clave-admin-1';
const ROSA_PASSWORD = 'clave-rosa-1';
const NO_DEPARTMENT_ID = '79eaec9c-0e3e-4b07-b3e3-b9820bdb2a88';
const PAPITAS = '7501055300846';

interface Job { kind: string; saleId: string | null; reprint: boolean; deviceName: string; widthMm: number; html: string }
interface Reply<T> { ok: boolean; data: T; error?: { code: string } }

test.describe.configure({ mode: 'serial' });

let dataDir: string;
let backupDir: string;
let app: ElectronApplication;
let page: Page;

const invoke = <T = unknown>(channel: string, input?: unknown): Promise<Reply<T>> =>
  page.evaluate(
    ([c, i]) => (window as unknown as { pos: { invoke: (ch: string, inp?: unknown) => Promise<unknown> } }).pos.invoke(c as string, i),
    [channel, input] as const,
  ) as Promise<Reply<T>>;

/** Los trabajos que recibió la impresora falsa. */
const jobs = (): Promise<Job[]> => app.evaluate(() => {
  const fake = (globalThis as unknown as { __posPrinter: { jobs: Array<Omit<Job, 'widthMm' | 'html'> & { ticket: { widthMm: number; html: string } }> } }).__posPrinter;
  return fake.jobs.map(({ ticket, ...job }) => ({ ...job, widthMm: ticket.widthMm, html: ticket.html }));
});
const setFail = (fail: boolean) => app.evaluate((_, value) => {
  (globalThis as unknown as { __posPrinter: { fail: boolean } }).__posPrinter.fail = value;
}, fail);
const setPrinters = (names: string[]) => app.evaluate((_, list) => {
  (globalThis as unknown as { __posPrinter: { printers: unknown } }).__posPrinter.printers = list.map((name) => ({ name, displayName: name.replace('_', ' ') }));
}, names);

const notice = () => page.getByTestId('print-notice');
const toast = () => page.locator('.toast[data-visible]');
const cobro = () => page.getByRole('dialog', { name: 'Cobrar' });
const openTab = (name: string) => page.getByRole('navigation', { name: 'Secciones' }).getByRole('button', { name, exact: true }).click();
const openSale = async () => {
  await page.keyboard.press('F1');
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
};

/** Vende unas papitas con la tecla dada (F1 o F2) y devuelve el id de esa venta. */
const sell = async (key: 'F1' | 'F2'): Promise<string> => {
  expect(await invoke('ticket.addBarcode', { code: PAPITAS, source: 'teclado' })).toMatchObject({ ok: true });
  await expect(page.locator('.ticket-table .line')).toHaveCount(1);
  await page.keyboard.press('F12');
  await cobro().getByRole('button', { name: 'Exacto' }).click();
  await page.keyboard.press(key);
  await expect(cobro()).toHaveCount(0);
  await expect(page.getByLabel('Cambio de la última venta')).toContainText('Cambio: $0.00');
  return (await invoke<Array<{ id: string }>>('sales.list', {})).data[0]!.id;
};
const login = async (name: string, password: string) => {
  const users = (await invoke<Array<{ id: string; name: string }>>('auth.operators')).data;
  expect(await invoke('auth.login', { operatorId: users.find((u) => u.name === name)!.id, password })).toMatchObject({ ok: true });
};

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'pos-e2e-impresora-'));
  backupDir = mkdtempSync(join(tmpdir(), 'pos-e2e-impresora-respaldos-'));
  app = await electron.launch({
    args: [APP_DIR],
    env: { ...process.env, POS_DATA_DIR: dataDir, POS_BACKUP_DIR: backupDir, POS_FAKE_PRINTER: '1', POS_PDF_PATH: join(dataDir, 'prueba.pdf'), POS_NO_MAXIMIZE: '1', ELECTRON_RENDERER_URL: '' },
  });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  // La tienda, la caja, un producto con costo y una cajera con los permisos de siempre (sin `reportes.ver`).
  await page.getByLabel('Nombre de la tienda').fill('Abarrotes de prueba');
  await page.getByLabel('Nombre del administrador').fill('Doña Mary');
  await page.getByLabel('Contraseña del administrador').fill(ADMIN_PASSWORD);
  await page.getByLabel('Repite la contraseña').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Crear tienda' }).click();
  await expect(page.getByRole('heading', { name: 'Comenzar nuevo turno' })).toBeVisible();
  await login('Doña Mary', ADMIN_PASSWORD);
  expect(await invoke('cash.open', { openingCents: 50_000 })).toMatchObject({ ok: true });
  expect(await invoke('products.create', {
    description: 'Papitas fritas', departmentId: NO_DEPARTMENT_ID, unit: 'pieza', costCents: 1_000, priceCents: 1_850,
    wholesalePriceCents: null, minStock: 0, barcodes: [PAPITAS],
  })).toMatchObject({ ok: true });
  expect(await invoke('users.create', { name: 'Rosa', role: 'cajero', password: 'temporal-1' })).toMatchObject({ ok: true });
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  rmSync(backupDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('sin impresora, F1 dice «Cobrar», cobra y no avisa nada', async () => {
  expect(await invoke('ticket.addBarcode', { code: PAPITAS, source: 'teclado' })).toMatchObject({ ok: true });
  await page.keyboard.press('F12');
  await expect(cobro().getByRole('button', { name: /^Cobrar F1$/ })).toBeVisible();
  await expect(cobro().getByRole('button', { name: /Cobrar e imprimir/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(await invoke('ticket.delete')).toMatchObject({ ok: true });

  await sell('F1');
  await expect(notice()).toHaveCount(0);
  await expect(toast()).toHaveCount(0);
  expect(await jobs()).toHaveLength(0);
});

test('la lista de impresoras se muestra, la vista previa sigue lo que se escribe y se guarda la elegida', async () => {
  await openTab('Impresora');
  const printer = page.getByRole('region', { name: 'Impresora de tickets' }).locator('select').first();
  await expect(printer.locator('option')).toHaveText(['Sin impresora', 'Térmica 58', 'Térmica 80']);
  await expect(page.getByRole('button', { name: 'Imprimir prueba' })).toBeDisabled();

  await printer.selectOption('Termica_58');
  await page.getByLabel('Ancho del rollo').selectOption('58');
  await page.getByLabel('Dirección').fill('Av. Juárez 10');
  await page.getByLabel('Mensaje al pie').fill('Gracias & <b>vuelva</b>');
  const paper = page.frameLocator('iframe[title="Vista previa del ticket"]');
  await expect(paper.locator('main')).toContainText('Av. Juárez 10');
  await expect(paper.locator('main')).toContainText('Gracias & <b>vuelva</b>'); // como texto, no como negritas
  await expect(paper.locator('b')).toHaveCount(0);
  expect(await jobs()).toHaveLength(0); // ver no imprime

  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(toast()).toContainText('Configuración guardada.');
  await page.getByRole('button', { name: 'Imprimir prueba' }).click();
  await expect(toast()).toContainText('Prueba enviada a la impresora.');
  expect(await jobs()).toMatchObject([{ kind: 'prueba', deviceName: 'Termica_58', widthMm: 58 }]);

  // Sigue ahí al volver a la pantalla.
  await openSale();
  await openTab('Impresora');
  await expect(printer).toHaveValue('Termica_58');
  await expect(page.getByLabel('Dirección')).toHaveValue('Av. Juárez 10');

  // Si Windows ya no la tiene, se avisa; al regresar, el aviso se va.
  await setPrinters(['Termica_80']);
  await page.getByRole('button', { name: 'Actualizar lista' }).click();
  await expect(page.getByTestId('printer-missing')).toContainText('Termica_58');
  await setPrinters(['Termica_58', 'Termica_80']);
  await page.getByRole('button', { name: 'Actualizar lista' }).click();
  await expect(page.getByTestId('printer-missing')).toHaveCount(0);
  await openSale();
});

test('cobrar con F1 manda un trabajo con el saleId de la venta; con F2, ninguno', async () => {
  const before = (await jobs()).length;
  const saleId = await sell('F1');
  await expect.poll(async () => (await jobs()).length).toBe(before + 1);
  const job = (await jobs()).at(-1)!;
  expect(job).toMatchObject({ kind: 'venta', saleId, reprint: false });
  expect(job.html).toContain('Papitas fritas');
  expect(job.html).not.toContain('COPIA');

  await sell('F2');
  expect(await jobs()).toHaveLength(before + 1);
});

test('F9 reimprime el último ticket, como copia', async () => {
  const last = (await invoke<Array<{ id: string }>>('sales.list', {})).data[0]!.id;
  const before = (await jobs()).length;
  await page.keyboard.press('F9');
  await expect(toast()).toContainText('Ticket enviado a la impresora.');
  const all = await jobs();
  expect(all).toHaveLength(before + 1);
  expect(all.at(-1)).toMatchObject({ kind: 'venta', saleId: last, reprint: true });
  expect(all.at(-1)!.html).toMatch(/COPIA[\s\S]*Reimpreso: /);
});

test('si la impresora falla, la venta queda cobrada, sale el aviso sin robar el foco y «Reimprimir» la manda', async () => {
  await setFail(true);
  const before = (await jobs()).length;
  const saleId = await sell('F1');
  await expect(notice()).toContainText('No se pudo imprimir el ticket.');
  await expect(page.getByLabel('Buscar producto o escanear código')).toBeFocused();
  expect((await invoke('sales.detail', { saleId })).data).toMatchObject({ status: 'cobrada' });

  // Sigue fallando: el aviso se queda. Cuando la impresora vuelve, sale y el aviso se quita.
  await notice().getByRole('button', { name: 'Reimprimir' }).click();
  await expect(notice().getByRole('button', { name: 'Reimprimir' })).toBeEnabled();
  expect(await jobs()).toHaveLength(before);
  await setFail(false);
  await notice().getByRole('button', { name: 'Reimprimir' }).click();
  await expect(notice()).toHaveCount(0);
  expect((await jobs()).slice(before)).toMatchObject([{ kind: 'venta', saleId, reprint: true }]);
});

test('con «Imprimir al cobrar» apagado, F1 cobra sin imprimir', async () => {
  await openTab('Impresora');
  await page.getByLabel('Imprimir al cobrar').uncheck();
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(toast()).toContainText('Configuración guardada.');
  await openSale();
  const before = (await jobs()).length;
  await sell('F1');
  await expect(notice()).toHaveCount(0);
  expect(await jobs()).toHaveLength(before);
});

test('el papel es automático por omisión, con márgenes del driver, y «Guardar prueba como PDF» escribe el archivo', async () => {
  await openTab('Impresora');
  await expect(page.getByLabel('Tamaño de papel')).toHaveValue('auto');
  await expect(page.getByLabel('Márgenes (solo en Automático)')).toHaveValue('driver');
  const pdf = join(dataDir, 'prueba.pdf');
  expect(existsSync(pdf)).toBe(false);
  await page.getByRole('button', { name: 'Guardar prueba como PDF' }).click();
  await expect(toast()).toContainText('PDF guardado.');
  expect(readFileSync(pdf, 'utf8').startsWith('%PDF')).toBe(true);
  const before = (await jobs()).length;
  expect(before).toBeGreaterThan(0); // el PDF no es un trabajo de impresión: no agrega ninguno
  await page.getByRole('button', { name: 'Guardar prueba como PDF' }).click();
  await expect(toast()).toContainText('PDF guardado.');
  expect(await jobs()).toHaveLength(before);
});

test('la cajera no ve la pestaña ni llama a sus canales; reimprime el corte de la admin sin ganancia ni departamentos', async () => {
  const before = (await jobs()).length;
  const expected = (await invoke<{ cut: { expectedCents: number } }>('cash.cut', {})).data.cut.expectedCents;
  expect(await invoke('cash.close', { countedCents: expected, print: true })).toMatchObject({ ok: true, data: { printWarning: null } });
  expect((await jobs()).at(-1)!.html).toMatch(/Ganancia[\s\S]*Ventas sin costo/);
  expect(await invoke('cash.open', { openingCents: 0 })).toMatchObject({ ok: true });

  await login('Rosa', 'temporal-1');
  expect(await invoke('auth.changePassword', { current: 'temporal-1', next: ROSA_PASSWORD })).toMatchObject({ ok: true });
  await expect(page.getByRole('heading', { name: 'Venta actual' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Secciones' }).getByRole('button', { name: 'Impresora' })).toHaveCount(0);
  const config = { deviceName: null, paperWidthMm: 80, printOnCharge: true, header: { storeName: 'x', address: '', phone: '' }, footer: '' };
  for (const [channel, input] of [['printing.settings'], ['printing.printers'], ['printing.save', config], ['printing.preview', config], ['printing.savePdf', config], ['printing.test']] as const) {
    expect(await invoke(channel, input), channel).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } });
  }

  await page.getByRole('button', { name: 'Corte', exact: true }).click();
  await page.getByRole('table', { name: 'Cortes anteriores' }).getByRole('button', { name: 'Ver' }).click();
  await page.getByRole('article', { name: 'Detalle del corte' }).getByRole('button', { name: 'Reimprimir' }).click();
  await expect.poll(async () => (await jobs()).length).toBe(before + 2);
  const copy = (await jobs()).at(-1)!;
  expect(copy).toMatchObject({ kind: 'corte', reprint: true });
  expect(copy.html).toMatch(/COPIA[\s\S]*Reimpreso: [\s\S]*Cerró: Doña Mary[\s\S]*ESPERADO EN CAJA/);
  expect(copy.html).not.toMatch(/Ganancia|departamento|sin costo/i);
});
