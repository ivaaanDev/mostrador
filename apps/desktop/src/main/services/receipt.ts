// El ticket de una venta, leído de la base. Un solo camino para cobrar y para reimprimir: fecha, folio y cajero son
// los de la venta, no los de quien imprime. Se eligen las columnas a mano para que el costo nunca llegue al ticket.

import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { operators, saleLines, sales } from '../db/schema';
import type { SaleReceipt } from '../devices/printer';

export function loadSaleReceipt(db: Db, saleId: string, print: { printedAt: string; reprint: boolean }): SaleReceipt | null {
  const sale = db
    .select({
      saleId: sales.id, folio: sales.folio, createdAt: sales.createdAt, operatorName: operators.name,
      totalCents: sales.totalCents, roundingCents: sales.roundingCents, paidCents: sales.paidCents, changeCents: sales.changeCents,
    })
    .from(sales)
    .innerJoin(operators, eq(operators.id, sales.operatorId))
    .where(eq(sales.id, saleId))
    .get();
  if (!sale) return null;
  const lines = db
    .select({
      description: saleLines.description, qty: saleLines.qty, unit: saleLines.unit,
      unitPriceCents: saleLines.unitPriceCents, amountCents: saleLines.amountCents,
    })
    .from(saleLines)
    .where(eq(saleLines.saleId, saleId))
    .orderBy(saleLines.position)
    .all();
  return { ...sale, lines, ...print };
}
