// Impresión con una base real: configuración, cola, y lo que sale impreso al cobrar, reimprimir y cortar.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CurrentOperator, DeviceStatus, PrintConfig, PrintFailure } from '@pos/contracts';
import { auditLog, cashSessions, outbox, sales } from '../db/schema';
import { FakePrintDriver } from '../devices/fake-print-driver';
import type { PrintDriver, PrintJob } from '../devices/print-driver';
import { CashService } from './cash';
import { CorteService } from './corte';
import { PrintingService } from './printing';
import { SalesService } from './sales';
import { createSettings, type Settings } from './settings';
import { openTestDb, seedOperator, seedProduct, type TestDb } from './test-db';
import { TicketService } from './ticket';
import { VentasService } from './ventas';

let t: TestDb;
let clock: number;
let who: CurrentOperator | null;
let mary: CurrentOperator;
let pepe: CurrentOperator; // cajero con corte y ventas del día, sin reportes.ver
let settings: Settings;
let driver: FakePrintDriver;
let status: { device: DeviceStatus; printsOnCharge: boolean };
let failures: PrintFailure[];
let printing: PrintingService;
let cash: CashService;
let tickets: TicketService;
let sales_: SalesService;
let corte: CorteService;
let ventas: VentasService;

const asOperator = (row: Awaited<ReturnType<typeof seedOperator>>): CurrentOperator => ({
  id: row.id, name: row.name, role: row.role, permissions: row.permissions, mustChangePassword: false,
});
const log = { info: () => undefined, warn: () => undefined };

const build = (printDriver: PrintDriver, timeoutMs?: number) => {
  const session = { current: () => who };
  printing = new PrintingService({
    settings, log, driver: printDriver, now: () => clock, onStatus: (device, printsOnCharge) => { status = { device, printsOnCharge }; },
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  cash = new CashService(t.db, t.audit, () => undefined, () => clock);
  tickets = new TicketService(t.db, t.audit, session, cash, () => undefined, () => clock);
  sales_ = new SalesService(t.db, t.audit, session, cash, tickets, printing, () => 'pc-1', () => undefined, () => clock);
  sales_.printOnCharge = () => printing.printsOnCharge();
  sales_.onPrintFailed = (f) => failures.push(f);
  corte = new CorteService(t.db, t.audit, session, cash, tickets, printing, () => clock);
  ventas = new VentasService(t.db, t.audit, session, cash, corte, printing, () => 'pc-1', () => clock);
};

beforeEach(async () => {
  t = openTestDb();
  clock = Date.parse('2026-11-24T18:00:00Z'); // 12:00 en México
  failures = [];
  settings = createSettings(t.db);
  settings.set('store_name', 'Abarrotes Mary');
  driver = new FakePrintDriver({ isPackaged: false });
  mary = asOperator(await seedOperator(t.db, { name: 'Mary', role: 'admin' }));
  pepe = asOperator(await seedOperator(t.db, { name: 'Pepe', permissions: ['caja.corte', 'venta.verDelDia'] }));
  who = mary;
  build(driver);
  seedProduct(t.db, { description: 'Sabritas', barcodes: ['7501'], priceCents: 1_850, costCents: 1_000 });
  cash.open(50_000, mary.id);
});
afterEach(() => t.cleanup());

const configure = (patch: Partial<PrintConfig> = {}) => printing.save({ ...printing.config(), deviceName: 'Termica_80', ...patch });
const sell = (print = true, saleId: string = randomUUID()) => {
  tickets.addBarcode('7501', 'escaner');
  return sales_.charge({ ticketId: tickets.get().active.id, saleId, paidCents: 2_000, notes: null, print });
};
const jobs = (n: number) => vi.waitFor(() => { expect(driver.jobs).toHaveLength(n); return driver.jobs; });
/** Un momento para que un trabajo que NO debía salir alcance a salir. */
const settle = () => new Promise((r) => setTimeout(r, 30));
const text = (job: PrintJob) => job.ticket.html.replace(/<style>[\s\S]*<\/style>/, '').replace(/<[^>]+>/g, '').replace(/[ ]+/g, ' ');

describe('configuración', () => {
  it('una configuración guardada antes de «Tamaño de papel» se lee como automática y con márgenes del driver', () => {
    const { paperMode: _p, margins: _m, ...old } = printing.config();
    settings.set('print_config', JSON.stringify({ ...old, deviceName: 'Termica_80' }));
    expect(printing.config()).toMatchObject({ deviceName: 'Termica_80', paperMode: 'auto', margins: 'driver' });
  });

  it('sin nada guardado: sin impresora, 80 mm, imprimir al cobrar y el nombre de la tienda', () => {
    expect(printing.config()).toEqual({
      deviceName: null, paperWidthMm: 80, paperMode: 'auto', margins: 'driver', printOnCharge: true, footer: '', header: { storeName: 'Abarrotes Mary', address: '', phone: '' },
    });
    expect(status).toMatchObject({ device: { state: 'sin-configurar' }, printsOnCharge: false });
  });

  it('se guarda en esta caja y no deja nada en outbox ni en la bitácora (las dos suben a la nube)', async () => {
    const before = [t.db.select().from(outbox).all().length, t.db.select().from(auditLog).all().length];
    const next = await configure({ paperWidthMm: 58, footer: 'Gracias' });
    expect(new PrintingService({ settings, log, driver, onStatus: () => undefined }).config()).toEqual(next);
    expect([t.db.select().from(outbox).all().length, t.db.select().from(auditLog).all().length]).toEqual(before);
    expect(status).toMatchObject({ device: { state: 'listo' }, printsOnCharge: true });
    await configure({ printOnCharge: false });
    expect(status.printsOnCharge).toBe(false);
  });

  it('lo que no es válido no se guarda; lo guardado que ya no es válido se ignora', async () => {
    await expect(configure({ paperWidthMm: 72 as 80 })).rejects.toMatchObject({ code: 'VALIDACION' });
    await expect(configure({ footer: 'x'.repeat(201) })).rejects.toMatchObject({ code: 'VALIDACION' });
    expect(settings.get('print_config')).toBeNull();
    for (const bad of ['{', '{"deviceName":"x"}', JSON.stringify({ ...printing.config(), paperWidthMm: 72 })]) {
      settings.set('print_config', bad);
      expect(printing.config()).toMatchObject({ deviceName: null, paperWidthMm: 80 });
    }
  });

  it('una impresora nueva debe existir; la que ya estaba guardada se respeta aunque no aparezca', async () => {
    await expect(configure({ deviceName: 'Fantasma' })).rejects.toMatchObject({ code: 'VALIDACION' });
    await configure();
    driver.printers = [];
    await expect(configure({ footer: 'Gracias' })).resolves.toMatchObject({ deviceName: 'Termica_80', footer: 'Gracias' });
  });
});

describe('al cobrar', () => {
  it('con F1 manda un trabajo, con el saleId de la venta y a la impresora elegida', async () => {
    await configure({ paperWidthMm: 58 });
    const saleId = randomUUID();
    await sell(true, saleId);
    const [job] = await jobs(1);
    expect(job).toMatchObject({ kind: 'venta', saleId, reprint: false, deviceName: 'Termica_80', ticket: { widthMm: 58 } });
    expect(text(job!)).toContain('Folio: 1 24/11/2026 12:00');
    expect(text(job!)).not.toMatch(/10\.00|COPIA/); // ni costo ni copia
  });

  it('no imprime con F2, con «Imprimir al cobrar» apagado ni sin impresora; y no hay error', async () => {
    await sell(true);
    await configure();
    await sell(false);
    await configure({ printOnCharge: false });
    await sell(true);
    await settle();
    expect(driver.jobs).toHaveLength(0);
    expect(failures).toHaveLength(0);
    expect(t.db.select().from(sales).all()).toHaveLength(3);
  });

  it('repetir el mismo saleId no imprime otra vez', async () => {
    await configure();
    tickets.addBarcode('7501', 'escaner');
    const input = { ticketId: tickets.get().active.id, saleId: randomUUID(), paidCents: 2_000, notes: null, print: true };
    await sales_.charge(input);
    await sales_.charge(input);
    await settle();
    expect(driver.jobs).toHaveLength(1);
  });

  it('si la impresora falla, la venta queda cobrada y sale el aviso con su folio', async () => {
    await configure();
    driver.fail = true;
    const sale = await sell();
    await vi.waitFor(() => expect(failures).toEqual([{ saleId: sale.saleId, folio: 1, message: 'No se pudo imprimir el ticket.' }]));
    expect(t.db.select().from(sales).get()).toMatchObject({ id: sale.saleId, status: 'cobrada' });
    expect(status.device.state).toBe('error');
    expect(t.db.select().from(auditLog).where(eq(auditLog.action, 'venta.impresion_fallida')).all()).toHaveLength(1);
  });

  it('si la impresora guardada ya no existe, el aviso lo dice (sin su nombre, porque la bitácora sube a la nube)', async () => {
    await configure();
    driver.printers = [];
    driver.fail = true;
    await sell();
    await vi.waitFor(() => expect(failures[0]?.message).toMatch(/ya no está en Windows/));
    expect(JSON.stringify(t.db.select().from(auditLog).all())).not.toContain('Termica_80');
  });

  it('una impresora que nunca contesta no frena el cobro; se da por perdida y la siguiente sí sale', async () => {
    const printed: PrintJob[] = [];
    let aborted = false;
    let hang = true;
    build({
      list: () => driver.list(),
      toPdf: (ticket) => driver.toPdf(ticket),
      print: (job, signal) => {
        if (!hang) { printed.push(job); return Promise.resolve(); }
        signal.addEventListener('abort', () => { aborted = true; });
        return new Promise(() => undefined);
      },
    }, 150);
    await configure();
    const started = performance.now();
    await sell();
    expect(performance.now() - started).toBeLessThan(140); // respondió antes de que venciera el tiempo
    expect(failures).toHaveLength(0);
    const second = await sell(); // se forma detrás de la colgada
    hang = false;
    await vi.waitFor(() => expect(printed.map((j) => j.saleId)).toEqual([second.saleId]));
    expect(aborted).toBe(true);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ folio: 1, message: expect.stringMatching(/no respondió/) as string });
  });
});

describe('cola', () => {
  it('un trabajo a la vez y en orden; una falla no detiene a los demás', async () => {
    const order: string[] = [];
    let active = 0;
    build({
      list: () => driver.list(),
      toPdf: (ticket) => driver.toPdf(ticket),
      print: async (job) => {
        expect(++active).toBe(1);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        order.push(job.saleId!);
        if (order.length === 1) throw new Error('sin papel');
      },
    });
    await configure();
    const ids = [(await sell()).saleId, (await sell()).saleId, (await sell()).saleId];
    await vi.waitFor(() => expect(order).toEqual(ids));
    expect(failures.map((f) => f.folio)).toEqual([1]);
  });
});

describe('reimprimir', () => {
  it('otro día y con otro usuario: salen la fecha, el folio y el cajero de la venta, más «COPIA» y «Reimpreso»', async () => {
    await configure();
    const sale = await sell(false);
    clock = Date.parse('2026-12-18T15:30:00Z');
    who = pepe;
    expect(await ventas.reprint(sale.saleId)).toEqual({ printWarning: null });
    expect(driver.jobs[0]).toMatchObject({ kind: 'venta', saleId: sale.saleId, reprint: true });
    const printed = text(driver.jobs[0]!);
    expect(printed).toContain('Folio: 1 24/11/2026 12:00');
    expect(printed).toContain('Cajero: Mary');
    expect(printed).toContain('COPIA');
    expect(printed).toContain('Reimpreso: 18/12/2026 09:30');
    expect(printed).not.toContain('Pepe');
  });

  it('F9 reimprime la venta de mayor folio, aunque «Imprimir al cobrar» esté apagado', async () => {
    await configure({ printOnCharge: false });
    await sell();
    const last = await sell();
    expect(await ventas.reprintLast()).toEqual({ printWarning: null });
    expect(driver.jobs.map((j) => j.saleId)).toEqual([last.saleId]);
  });

  it('F9 sin ventas, sin permiso y sin impresora', async () => {
    await expect(ventas.reprintLast()).rejects.toMatchObject({ code: 'NO_ENCONTRADO' });
    await sell();
    expect(await ventas.reprintLast()).toEqual({ printWarning: 'Impresora no configurada' });
    who = { ...pepe, permissions: [] };
    await expect(ventas.reprintLast()).rejects.toMatchObject({ code: 'SIN_PERMISO' });
  });
});

describe('corte', () => {
  const SECRET = /Ganancia|departamento|sin costo/i;

  it('lo cierra la admin y lo reimprime un cajero sin reportes.ver: no ve ganancia, departamentos ni ventas sin costo; la admin sí', async () => {
    await configure();
    await sell(false);
    await corte.close(51_850, true);
    const id = t.db.select().from(cashSessions).get()!.id;
    clock = Date.parse('2026-12-18T15:30:00Z');

    who = pepe;
    await corte.reprint(id);
    who = mary;
    await corte.reprint(id);
    const [closed, byPepe, byMary] = driver.jobs.map(text);
    expect(closed).toMatch(SECRET);
    expect(closed).not.toMatch(/COPIA|Reimpreso/);
    expect(byPepe).not.toMatch(SECRET);
    expect(byMary).toMatch(/Ganancia \$8\.50/);
    for (const copy of [byPepe, byMary]) {
      expect(copy).toContain('COPIA');
      expect(copy).toContain('Reimpreso: 18/12/2026 09:30');
      expect(copy).toContain('Cerró: Mary');
      expect(copy).toContain('Cierre: 24/11/2026 12:00');
      expect(copy).toContain('ESPERADO EN CAJA $518.50');
    }
  });

  it('el cajero que imprime el corte abierto o lo cierra tampoco los ve', async () => {
    await configure();
    await sell(false);
    who = pepe;
    await corte.printCut();
    await corte.close(51_850, true);
    for (const job of driver.jobs) expect(text(job)).not.toMatch(SECRET);
    expect(driver.jobs.map((j) => j.kind)).toEqual(['corte', 'corte']);
  });
});

describe('prueba y vista previa', () => {
  it('la prueba usa lo guardado; la vista previa, lo que se está editando, y no imprime', async () => {
    expect(await printing.test()).toEqual({ printWarning: 'Impresora no configurada' });
    await configure({ paperWidthMm: 58 });
    expect(await printing.test()).toEqual({ printWarning: null });
    expect(driver.jobs[0]).toMatchObject({ kind: 'prueba', saleId: null });
    expect(text(driver.jobs[0]!)).toContain('TICKET DE PRUEBA');

    const preview = printing.preview({ ...printing.config(), paperWidthMm: 80, footer: 'Vuelva pronto' });
    expect(preview.widthMm).toBe(80);
    expect(preview.html).toContain('Vuelva pronto');
    expect(driver.jobs).toHaveLength(1);
  });
});

describe('guardar prueba como PDF', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'pos-pdf-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('escribe el PDF con el modo que se está editando, sin impresora, sin imprimir y sin tocar outbox', async () => {
    const before = t.db.select().from(outbox).all().length;
    const path = join(dir, 'prueba.pdf');
    for (const paperMode of ['auto', 'exact'] as const) {
      expect(await printing.savePdf({ ...printing.config(), paperMode }, () => Promise.resolve(path))).toEqual({ path });
    }
    expect(readFileSync(path, 'utf8').startsWith('%PDF')).toBe(true);
    expect(driver.pdfs.map((x) => x.mode)).toEqual(['auto', 'exact']);
    expect(driver.pdfs[0]!.html).not.toContain('@page');
    expect(driver.pdfs[1]!.html).toContain('@page { size: 80mm');
    expect(driver.jobs).toHaveLength(0);
    expect(t.db.select().from(outbox).all().length).toBe(before);
  });

  it('si se cancela el diálogo no escribe ni genera nada; una configuración inválida o un fallo avisan', async () => {
    expect(await printing.savePdf(printing.config(), () => Promise.resolve(null))).toEqual({ path: null });
    expect(driver.pdfs).toHaveLength(0);
    await expect(printing.savePdf({ ...printing.config(), footer: 'x'.repeat(201) }, () => Promise.resolve(join(dir, 'a.pdf')))).rejects.toMatchObject({ code: 'VALIDACION' });
    driver.fail = true;
    await expect(printing.savePdf(printing.config(), () => Promise.resolve(join(dir, 'b.pdf')))).rejects.toMatchObject({ code: 'VALIDACION' });
  });
});
