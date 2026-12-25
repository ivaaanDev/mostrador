// El ticket de venta y el del corte. Funciones puras: reciben lo que main leyó de la base y devuelven el HTML y el alto
// del papel. Nunca llevan costo; la ganancia, los departamentos y las ventas sin costo del corte solo salen si vienen
// en el recibo (main ya los quitó si quien IMPRIME no tiene `reportes.ver`): el renglón se omite, no sale en ceros.

import type { PrintConfig } from '@pos/contracts';
import { formatMXN, formatQty } from '@pos/core';
import type { CashCutReceipt, ReceiptLine, SaleReceipt } from '../devices/printer';
import { center, centered, cleanText, clip, dateTimeText, pair, PAPERS, renderLines, row, separator, type RenderedTicket } from './layout';

/** Columnas de la cantidad en el rollo de 80 («100.000 kg»). */
const QTY_COLUMNS = 10;

const headerLines = ({ header }: PrintConfig, columns: number): string[] => [
  ...centered(header.storeName, columns),
  ...centered(header.address, columns),
  ...centered(header.phone === '' ? '' : `Tel. ${header.phone}`, columns),
];

/** Una reimpresión lleva los datos ORIGINALES; lo único de ahora es esta marca. */
const copyLines = (receipt: { reprint?: boolean; printedAt: string }, columns: number): string[] =>
  receipt.reprint ? [center('COPIA', columns), center(`Reimpreso: ${dateTimeText(receipt.printedAt)}`, columns)] : [];

const footerLines = (config: PrintConfig, columns: number): string[] =>
  (config.footer === '' ? [] : ['', ...centered(config.footer, columns)]);

/** 80 mm: todo en una línea. 58 mm: la descripción arriba, y abajo la cantidad y el importe. */
function itemLines(line: ReceiptLine, columns: number): string[] {
  const qty = formatQty(line.unit === 'granel' ? 'kg' : 'pz', line.qty);
  const amount = formatMXN(line.amountCents);
  if (columns < 40) return [clip(line.description, columns), row(`  ${qty}`, amount, columns)];
  return [row(`${qty.padEnd(QTY_COLUMNS)} ${clip(line.description, columns)}`, amount, columns)];
}

export function saleTicketLines(receipt: SaleReceipt, config: PrintConfig, banner?: string): string[] {
  const { columns } = PAPERS[config.paperWidthMm];
  return [
    ...headerLines(config, columns),
    separator(columns),
    ...(banner ? [center(banner, columns)] : []),
    ...copyLines(receipt, columns),
    ...pair(`Folio: ${receipt.folio}`, dateTimeText(receipt.createdAt), columns),
    clip(`Cajero: ${receipt.operatorName}`, columns),
    separator(columns),
    ...receipt.lines.flatMap((line) => itemLines(line, columns)),
    separator(columns),
    ...pair('TOTAL', formatMXN(receipt.totalCents), columns),
    ...(receipt.roundingCents === 0 ? [] : [
      ...pair('Redondeo', formatMXN(receipt.roundingCents), columns),
      ...pair('A pagar', formatMXN(receipt.totalCents + receipt.roundingCents), columns),
    ]),
    ...pair('Pagó con', formatMXN(receipt.paidCents), columns),
    ...pair('Cambio', formatMXN(receipt.changeCents), columns),
    ...footerLines(config, columns),
  ];
}

const differenceText = (cents: number): [string, string] =>
  (cents === 0 ? ['Diferencia', 'Cuadra'] : [cents < 0 ? 'Faltan' : 'Sobran', formatMXN(Math.abs(cents))]);

export function cutTicketLines(receipt: CashCutReceipt, config: PrintConfig): string[] {
  const { columns } = PAPERS[config.paperWidthMm];
  const { cut } = receipt;
  const money = (label: string, cents: number) => pair(label, formatMXN(cents), columns);
  return [
    ...headerLines(config, columns),
    separator(columns),
    center('CORTE DE CAJA', columns),
    ...copyLines(receipt, columns),
    ...pair('Día', receipt.businessDate.split('-').reverse().join('/'), columns),
    clip(`Abrió: ${receipt.openedByName}`, columns),
    ...(receipt.closedAt === null
      ? ['Caja abierta (sin cerrar)', clip(`Impreso: ${dateTimeText(receipt.printedAt)}`, columns)]
      : [clip(`Cerró: ${receipt.closedByName ?? ''}`, columns), clip(`Cierre: ${dateTimeText(receipt.closedAt)}`, columns)]),
    separator(columns),
    ...money('Efectivo inicial', cut.openingCents),
    ...money('Entradas', cut.inflowsCents),
    ...money(`Ventas en efectivo (${cut.salesCount})`, cut.cashSalesCents),
    ...(cut.roundingCents === 0 ? [] : money('Redondeo incluido en ventas', cut.roundingCents)),
    ...(cut.refundsCount === 0 && cut.refundsCents === 0 ? [] : money(`Cancelaciones y devoluciones (${cut.refundsCount})`, 0 - cut.refundsCents)),
    ...money('Salidas', 0 - cut.outflowsCents),
    ...money('ESPERADO EN CAJA', cut.expectedCents),
    ...(receipt.countedCents === null ? [] : money('Contado', receipt.countedCents)),
    ...(receipt.differenceCents === null ? [] : pair(...differenceText(receipt.differenceCents), columns)),
    ...(cut.movements.length === 0 ? [] : [
      separator(columns),
      'Entradas y salidas',
      ...cut.movements.map((m) => row(cleanText(m.reason), formatMXN(m.type === 'entrada' ? m.amountCents : -m.amountCents), columns)),
    ]),
    ...(cut.departments === null ? [] : [
      separator(columns),
      'Ventas por departamento',
      ...cut.departments.map((d) => row(cleanText(d.name), formatMXN(d.amountCents), columns)),
    ]),
    ...(cut.profitCents === null && cut.salesWithoutCostCents === null ? [] : [separator(columns)]),
    ...(cut.profitCents === null ? [] : money('Ganancia', cut.profitCents)),
    ...(cut.salesWithoutCostCents === null ? [] : money('Ventas sin costo registrado', cut.salesWithoutCostCents)),
    ...footerLines(config, columns),
  ];
}

export const renderSaleTicket = (receipt: SaleReceipt, config: PrintConfig, banner?: string): RenderedTicket =>
  renderLines(saleTicketLines(receipt, config, banner), PAPERS[config.paperWidthMm], { paperMode: config.paperMode, margins: config.margins });

export const renderCutTicket = (receipt: CashCutReceipt, config: PrintConfig): RenderedTicket =>
  renderLines(cutTicketLines(receipt, config), PAPERS[config.paperWidthMm], { paperMode: config.paperMode, margins: config.margins });

/** Datos de ejemplo de la vista previa y de «Imprimir prueba»: pieza, granel y una descripción que no cabe. */
export const sampleReceipt = (at: string): SaleReceipt => ({
  saleId: '00000000-0000-4000-8000-000000000000',
  folio: 123,
  createdAt: at,
  printedAt: at,
  operatorName: 'Cajero de ejemplo',
  lines: [
    { description: 'Refresco de cola 600 ml', qty: 2, unit: 'pieza', unitPriceCents: 1_850, amountCents: 3_700 },
    { description: 'Jamón de pierna', qty: 250, unit: 'granel', unitPriceCents: 18_000, amountCents: 4_500 },
    { description: 'Galletas surtidas con chispas de chocolate, paquete familiar', qty: 1, unit: 'pieza', unitPriceCents: 6_450, amountCents: 6_450 },
  ],
  totalCents: 14_650,
  roundingCents: 0,
  paidCents: 20_000,
  changeCents: 5_350,
});
