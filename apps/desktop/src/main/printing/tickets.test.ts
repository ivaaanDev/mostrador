// El generador del ticket: lo que dice cada línea, el escapado y el alto del papel. Sin Electron.

import { describe, expect, it } from 'vitest';
import { buildCashCut, redactCashCut, type CashCut } from '@pos/core';
import { PrintConfig } from '@pos/contracts';
import type { CashCutReceipt, SaleReceipt } from '../devices/printer';
import { BOTTOM_MM, clip, FONT_MM, LINE_MM, PAPERS, ticketHeightMm, TOP_MM, wrap } from './layout';
import { cutTicketLines, renderCutTicket, renderSaleTicket, saleTicketLines, sampleReceipt } from './tickets';

const css = (html: string) => /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
const config = (patch: Partial<PrintConfig> = {}): PrintConfig => ({
  deviceName: 'x', paperWidthMm: 80, paperMode: 'auto', margins: 'driver', printOnCharge: true, footer: '',
  header: { storeName: 'Abarrotes Mary', address: '', phone: '' }, ...patch,
});
const sale = (patch: Partial<SaleReceipt> = {}): SaleReceipt => ({
  saleId: 'v1', folio: 12, createdAt: '2026-11-24T18:05:00Z', printedAt: '2026-11-24T18:05:01Z', operatorName: 'Rosa',
  lines: [{ description: 'Sabritas', qty: 2, unit: 'pieza', unitPriceCents: 1_850, amountCents: 3_700 }],
  totalCents: 3_700, roundingCents: 0, paidCents: 5_000, changeCents: 1_300, ...patch,
});
/** «etiqueta    valor» con los espacios juntos, para comparar sin contar columnas. */
const flat = (lines: string[]) => lines.map((l) => l.replace(/\s+/g, ' ').trim());
const WIDTHS = [58, 80] as const;

describe('ticket de venta', () => {
  it('lleva tienda, folio, fecha, cajero, renglones, total, pagó con y cambio', () => {
    const lines = flat(saleTicketLines(sale(), config({
      header: { storeName: 'Abarrotes Mary', address: 'Av. Juárez 10', phone: '55 1234 5678' }, footer: 'Gracias\nVuelva pronto',
    })));
    expect(lines).toEqual([
      'Abarrotes Mary', 'Av. Juárez 10', 'Tel. 55 1234 5678', '-'.repeat(48),
      'Folio: 12 24/11/2026 12:05', 'Cajero: Rosa', '-'.repeat(48),
      '2 pz Sabritas $37.00', '-'.repeat(48),
      'TOTAL $37.00', 'Pagó con $50.00', 'Cambio $13.00', '', 'Gracias', 'Vuelva pronto',
    ]);
  });

  it('la hora es la de México: pasada la medianoche en UTC sigue siendo el día anterior', () => {
    expect(flat(saleTicketLines(sale({ createdAt: '2026-11-25T05:59:00Z' }), config()))).toContain('Folio: 12 24/11/2026 23:59');
    expect(flat(saleTicketLines(sale({ createdAt: '2026-11-25T06:00:00Z' }), config()))).toContain('Folio: 12 25/11/2026 00:00');
  });

  it('el redondeo y «A pagar» solo salen si hay redondeo', () => {
    expect(flat(saleTicketLines(sale(), config())).join('\n')).not.toMatch(/Redondeo|A pagar/);
    const lines = flat(saleTicketLines(sale({ totalCents: 3_710, roundingCents: -10, changeCents: 1_300 }), config()));
    expect(lines).toEqual(expect.arrayContaining(['TOTAL $37.10', 'Redondeo -$0.10', 'A pagar $37.00', 'Cambio $13.00']));
  });

  it('el granel va en kilos con 3 decimales', () => {
    const lines = (qty: number) => saleTicketLines(sale({ lines: [{ description: 'Jamón', qty, unit: 'granel', unitPriceCents: 18_000, amountCents: 4_500 }] }), config());
    expect(flat(lines(250))).toContain('0.250 kg Jamón $45.00');
    expect(flat(lines(1_005))).toContain('1.005 kg Jamón $45.00');
  });

  it('una descripción larga se recorta al ancho y el importe nunca', () => {
    const long = { description: 'Galletas surtidas con chispas de chocolate, paquete familiar', qty: 1, unit: 'pieza', unitPriceCents: 1, amountCents: 1_234_567 } as const;
    const in80 = saleTicketLines(sale({ lines: [long] }), config());
    const row80 = in80.find((l) => l.includes('Galletas'))!;
    expect(row80).toHaveLength(48);
    expect(row80).toMatch(/^1 pz {7}Galletas surtidas con.*… +\$12,345\.67$/);

    const in58 = saleTicketLines(sale({ lines: [long] }), config({ paperWidthMm: 58 }));
    const at = in58.findIndex((l) => l.includes('Galletas'));
    expect(in58[at]).toBe('Galletas surtidas con chispas d…');
    expect(in58[at + 1]).toMatch(/^ {2}1 pz +\$12,345\.67$/);
    expect(in58[at + 1]).toHaveLength(32);
  });

  it('ninguna línea pasa de las columnas del rollo, aunque todo venga largo', () => {
    for (const paperWidthMm of WIDTHS) {
      const extreme = config({ paperWidthMm, header: { storeName: 'S'.repeat(80), address: 'calle larga '.repeat(10).trim(), phone: '5'.repeat(40) }, footer: 'x'.repeat(200) });
      const lines = saleTicketLines(sale({
        folio: 2_000_000_000, operatorName: 'N'.repeat(40), totalCents: 999_999_999, paidCents: 999_999_999, roundingCents: 50,
        lines: [{ description: 'D'.repeat(120), qty: 100_000, unit: 'granel', unitPriceCents: 1, amountCents: 999_999_999 }],
      }), extreme);
      for (const line of lines) expect([...line].length, `${paperWidthMm}: ${line}`).toBeLessThanOrEqual(PAPERS[paperWidthMm].columns);
    }
  });

  it('nunca lleva el costo, ni aunque alguien lo cuele en los datos', () => {
    const sneaky = { ...sale().lines[0]!, costCents: 777_77, costTotalCents: 888_88 };
    const { html } = renderSaleTicket(sale({ lines: [sneaky] }), config());
    expect(html).not.toMatch(/777|888|costo|ganancia|utilidad/i);
  });

  it('la prueba lleva su letrero', () => {
    expect(flat(saleTicketLines(sampleReceipt('2026-11-24T18:00:00Z'), config(), 'TICKET DE PRUEBA'))).toContain('TICKET DE PRUEBA');
  });
});

describe('reimpresión', () => {
  it('la venta sale con su fecha, folio y cajero originales, más «COPIA» y cuándo se reimprimió', () => {
    const lines = flat(saleTicketLines(sale({ reprint: true, printedAt: '2026-12-18T15:30:00Z' }), config()));
    const at = lines.indexOf('COPIA');
    expect(lines.slice(at, at + 4)).toEqual(['COPIA', 'Reimpreso: 18/12/2026 09:30', 'Folio: 12 24/11/2026 12:05', 'Cajero: Rosa']);
  });

  it('la primera impresión no dice ni «COPIA» ni «Reimpreso»', () => {
    expect(renderSaleTicket(sale(), config()).html).not.toMatch(/COPIA|Reimpreso/);
    expect(renderCutTicket(cut(), config()).html).not.toMatch(/COPIA|Reimpreso/);
  });
});

const fullCut: CashCut = buildCashCut({
  openingCents: 50_000,
  movements: [
    { id: 'm1', type: 'entrada', amountCents: 10_000, reason: 'Cambio', operatorName: 'Mary', createdAt: '2026-11-24T18:00:00Z' },
    { id: 'm2', type: 'salida', amountCents: 5_000, reason: 'Pago a\nproveedor', operatorName: 'Mary', createdAt: '2026-11-24T18:10:00Z' },
  ],
  sales: [{ id: 's1', status: 'cobrada', totalCents: 3_350, roundingCents: 0 }],
  lines: [
    { saleId: 's1', departmentId: 'd1', departmentName: 'Abarrotes', amountCents: 1_850, costTotalCents: 1_000 },
    { saleId: 's1', departmentId: null, departmentName: null, amountCents: 1_500, costTotalCents: null },
  ],
});
const cut = (patch: Partial<CashCutReceipt> = {}): CashCutReceipt => ({
  businessDate: '2026-11-24', openedByName: 'Mary', closedByName: 'Pepe', closedAt: '2026-11-25T03:15:00Z',
  cut: fullCut, countedCents: 58_000, differenceCents: -350, printedAt: '2026-11-25T03:15:01Z', ...patch,
});

describe('ticket del corte', () => {
  it('lleva el efectivo, la diferencia, los movimientos y, con reportes.ver, departamentos, ganancia y ventas sin costo', () => {
    for (const paperWidthMm of WIDTHS) {
      const lines = flat(cutTicketLines(cut(), config({ paperWidthMm })));
      expect(lines).toEqual(expect.arrayContaining([
        'CORTE DE CAJA', 'Día 24/11/2026', 'Abrió: Mary', 'Cerró: Pepe', 'Cierre: 24/11/2026 21:15',
        'Efectivo inicial $500.00', 'Entradas $100.00', 'Ventas en efectivo (1) $33.50', 'Salidas -$50.00',
        'ESPERADO EN CAJA $583.50', 'Contado $580.00', 'Faltan $3.50', 'Cambio $100.00', 'Pago a proveedor -$50.00',
        'Abarrotes $18.50', 'Artículos comunes $15.00', 'Ganancia $8.50',
      ]));
      expect(lines.join(' ')).toContain('Ventas sin costo registrado $15.00');
      for (const line of cutTicketLines(cut(), config({ paperWidthMm }))) expect([...line].length).toBeLessThanOrEqual(PAPERS[paperWidthMm].columns);
    }
  });

  it('redactado, esos renglones se omiten por completo: no salen en ceros', () => {
    const { html } = renderCutTicket(cut({ cut: redactCashCut(fullCut, false) }), config());
    expect(html).not.toMatch(/Ganancia|departamento|Abarrotes \$|Abarrotes {2}|sin costo|Artículos comunes/i);
    expect(html).toContain('ESPERADO EN CAJA');
  });

  it('reimpreso conserva su día, quién abrió, quién cerró y a qué hora', () => {
    const lines = flat(cutTicketLines(cut({ reprint: true, printedAt: '2026-12-18T15:30:00Z' }), config()));
    const at = lines.indexOf('COPIA');
    expect(lines.slice(at, at + 6)).toEqual(['COPIA', 'Reimpreso: 18/12/2026 09:30', 'Día 24/11/2026', 'Abrió: Mary', 'Cerró: Pepe', 'Cierre: 24/11/2026 21:15']);
  });

  it('con la caja abierta lo dice y pone a qué hora se imprimió; sin salidas no sale «-$0.00»', () => {
    const open = buildCashCut({ openingCents: 0, movements: [], sales: [], lines: [] });
    const lines = flat(cutTicketLines(cut({ cut: open, closedAt: null, closedByName: null, countedCents: null, differenceCents: null }), config()));
    expect(lines).toEqual(expect.arrayContaining(['Caja abierta (sin cerrar)', 'Impreso: 24/11/2026 21:15', 'Salidas $0.00']));
    expect(lines.join('\n')).not.toMatch(/Cerró|Contado|Diferencia|-\$0\.00/);
  });
});

describe('escapado', () => {
  const evil = `<script>alert("1")</script>&'<img src=x>`;
  const escaped = /&lt;script&gt;/;
  const body = (html: string) => html.slice(html.indexOf('<main>') + 6, html.indexOf('</main>')).replaceAll(/<\/?div>/g, '');

  it.each([
    ['descripción', () => renderSaleTicket(sale({ lines: [{ ...sale().lines[0]!, description: evil }] }), config())],
    ['cajero', () => renderSaleTicket(sale({ operatorName: evil }), config())],
    ['nombre de la tienda', () => renderSaleTicket(sale(), config({ header: { storeName: evil, address: '', phone: '' } }))],
    ['dirección', () => renderSaleTicket(sale(), config({ header: { storeName: 'a', address: evil, phone: '' } }))],
    ['teléfono', () => renderSaleTicket(sale(), config({ header: { storeName: 'a', address: '', phone: evil } }))],
    ['pie', () => renderSaleTicket(sale(), config({ footer: evil }))],
    ['motivo del corte', () => renderCutTicket(cut({ cut: { ...fullCut, movements: [{ ...fullCut.movements[0]!, reason: evil }] } }), config())],
    ['quién cerró', () => renderCutTicket(cut({ closedByName: evil }), config())],
  ])('%s: ninguna etiqueta ni comilla llega viva al HTML', (_name, render) => {
    const { html } = render();
    expect(html).toMatch(escaped);
    expect(body(html)).not.toMatch(/[<>"']/);
    expect(body(html)).not.toMatch(/&(?!amp;|lt;|gt;|quot;|#39;)/);
  });

  it('el documento no permite scripts ni nada externo', () => {
    expect(renderSaleTicket(sale(), config()).html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`);
  });
});

describe('posición del ticket en la página', () => {
  it('va pegado arriba a la izquierda: sin centrado horizontal ni vertical del bloque', () => {
    for (const paperWidthMm of WIDTHS) for (const paperMode of ['auto', 'exact'] as const) {
      const style = css(renderSaleTicket(sale(), config({ paperWidthMm, paperMode })).html);
      expect(style).not.toMatch(/margin\s*:\s*[^;}]*\bauto\b/);
      expect(style).not.toMatch(/margin-(left|right|inline)[^;}]*auto/);
      expect(style).not.toMatch(/align-items|justify-content|place-items|place-content|align-content|display\s*:\s*(flex|grid)|transform|position\s*:|top\s*:\s*50|text-align/);
      expect(style).toMatch(/html, body \{ margin: 0; padding: 0;/);
      expect(style).toContain(`main { width: ${PAPERS[paperWidthMm].printableMm}mm; margin: 0;`);
      expect(style).not.toMatch(/body \{[^}]*(width|height)/); // el cuerpo no fija tamaño: sigue al de la página que use el driver
    }
  });

  it('el contenedor mide 72 mm en el rollo de 80 y 48 mm en el de 58', () => {
    expect(css(renderSaleTicket(sale(), config({ paperWidthMm: 80 })).html)).toContain('width: 72mm');
    expect(css(renderSaleTicket(sale(), config({ paperWidthMm: 58 })).html)).toContain('width: 48mm');
  });

  it('en automático no hay ninguna regla @page; en exacto sí, con el tamaño del ticket', () => {
    for (const paperWidthMm of WIDTHS) {
      const auto = renderSaleTicket(sale(), config({ paperWidthMm, paperMode: 'auto' }));
      expect(auto.html).not.toContain('@page');
      expect(auto.mode).toBe('auto');
      const exact = renderSaleTicket(sale(), config({ paperWidthMm, paperMode: 'exact' }));
      expect(exact.html).toContain(`@page { size: ${paperWidthMm}mm ${exact.heightMm}mm; margin: 0; }`);
    }
  });

  it('el corte se arma con las mismas reglas', () => {
    expect(renderCutTicket(cut(), config()).html).not.toContain('@page');
  });
});

describe('alto del papel', () => {
  it('es líneas × alto de línea + márgenes, en los dos anchos y con encabezado y pie largos', () => {
    for (const paperWidthMm of WIDTHS) {
      const long = config({ paperWidthMm, header: { storeName: 'Abarrotes y salchichonería Doña Mary de la esquina', address: 'Avenida Benito Juárez 1234, colonia Centro, Ecatepec de Morelos', phone: '' }, footer: 'Gracias por su compra. '.repeat(8) });
      const receipt = sale({ lines: Array.from({ length: 40 }, () => sale().lines[0]!) });
      const lines = saleTicketLines(receipt, long);
      const { heightMm, widthMm, html } = renderSaleTicket(receipt, long);
      expect(widthMm).toBe(paperWidthMm);
      expect(heightMm).toBe(TOP_MM + lines.length * LINE_MM + BOTTOM_MM);
      expect(html.match(/<div>/g)).toHaveLength(lines.length); // una línea de texto = una línea de papel
    }
  });

  it('cada renglón de más agrega una línea en 80 y dos en 58', () => {
    const height = (n: number, paperWidthMm: 58 | 80) => renderSaleTicket(sale({ lines: Array.from({ length: n }, () => sale().lines[0]!) }), config({ paperWidthMm })).heightMm;
    expect(height(41, 80) - height(40, 80)).toBe(LINE_MM);
    expect(height(41, 58) - height(40, 58)).toBe(2 * LINE_MM);
  });

  it('nunca es menor que el ancho: con la hoja «acostada» algunos drivers la giran', () => {
    expect(ticketHeightMm(1, PAPERS[58])).toBe(58);
    expect(ticketHeightMm(1, PAPERS[80])).toBe(80);
  });

  it('las columnas llenan justo lo imprimible: 48 mm en rollo de 58 y 72 mm en rollo de 80', () => {
    for (const paper of Object.values(PAPERS)) expect(paper.columns * FONT_MM * 0.6).toBeCloseTo(paper.printableMm, 5);
  });
});

describe('texto', () => {
  it('wrap parte por palabras, corta las que no caben y respeta los saltos', () => {
    expect(wrap('uno dos tres', 7)).toEqual(['uno dos', 'tres']);
    expect(wrap('abcdefghij kl', 4)).toEqual(['abcd', 'efgh', 'ij', 'kl']);
    expect(wrap('a\n\nb', 10)).toEqual(['a', '', 'b']);
  });

  it('clip deja una sola línea, sin saltos ni caracteres de control', () => {
    expect(clip('a\nb\tc\u0007 d', 20)).toBe('a b c d');
    expect(clip('ñandú ñandú', 6)).toBe('ñandú…');
  });
});

describe('configuración (zod)', () => {
  const ok = config();
  it('el ancho solo acepta 58 u 80', () => {
    for (const mm of WIDTHS) expect(PrintConfig.safeParse({ ...ok, paperWidthMm: mm }).success).toBe(true);
    for (const mm of [57, 72, 0, '58', null]) expect(PrintConfig.safeParse({ ...ok, paperWidthMm: mm }).success, String(mm)).toBe(false);
  });

  it('encabezado: una línea por dato, con máximo, y el nombre es obligatorio', () => {
    const header = (patch: Partial<PrintConfig['header']>) => PrintConfig.safeParse({ ...ok, header: { ...ok.header, ...patch } }).success;
    expect(header({ storeName: 'a'.repeat(80), address: 'a'.repeat(120), phone: '5'.repeat(40) })).toBe(true);
    expect(header({ storeName: 'a'.repeat(81) })).toBe(false);
    expect(header({ storeName: '   ' })).toBe(false);
    expect(header({ address: 'a'.repeat(121) })).toBe(false);
    expect(header({ phone: '5'.repeat(41) })).toBe(false);
    expect(header({ address: 'calle\nciudad' })).toBe(false);
  });

  it('pie: hasta 200 letras y 6 líneas', () => {
    const footer = (value: string) => PrintConfig.safeParse({ ...ok, footer: value }).success;
    expect(footer('a'.repeat(200))).toBe(true);
    expect(footer('a'.repeat(201))).toBe(false);
    expect(footer(['1', '2', '3', '4', '5', '6'].join('\n'))).toBe(true);
    expect(footer(['1', '2', '3', '4', '5', '6', '7'].join('\n'))).toBe(false);
  });
});
