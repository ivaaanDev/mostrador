// Importador del inventario de Abarrotes PDV. La ventana nunca da una ruta: main abre el diálogo, guarda la ruta
// y le devuelve un identificador. La vista previa es la importación de verdad dentro de una transacción que se
// deshace, así los conteos nunca difieren de lo que luego se aplica. Al aplicar se compara el hash del archivo.
//
// Reglas:
//   - Todo se aplica en UNA transacción: si algo truena, no queda nada (ni productos, ni movimientos, ni outbox).
//   - Un renglón con error (descripción vacía, precio roto, descripción repetida en la base) se salta y se reporta.
//   - Se empata por código válido; si no hay, por descripción normalizada + departamento. Si no empata, se crea.
//   - Existencia: sin movimientos previos → `inventario_inicial`; con movimientos y distinta → `ajuste` por la
//     diferencia («Reimportación»); igual → nada. Una celda vacía no toca la existencia.
//   - En reimporte, la unidad solo cambia si el producto no tiene existencia.

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { and, eq } from 'drizzle-orm';
import {
  ImportFormatError, NO_DEPARTMENT_ID, UNIT_SIGNALS, WARNING_TEXT, normalizeText, parseInventory, storedMinimum, storedStock,
  type ImportItem, type ImportRowError, type ParsedInventory,
} from '@pos/core';
import type { CurrentOperator, ImportIssue, ImportPick, ImportPreview, ImportResult } from '@pos/contracts';
import type { Db } from '../db';
import { productBarcodes, products, stockMovements } from '../db/schema';
import { PosError } from '../errors';
import type { Audit } from './audit';
import type { CatalogService, ProductInput } from './catalog';
import { recordMovement, type Tx } from './stock';

export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
export const MAX_ISSUES = 200;
const REASON_IMPORT = 'Importación';
const REASON_REIMPORT = 'Reimportación';

interface PickedFile { readonly path: string; readonly name: string; hash: string | null }

interface RunOutcome {
  created: number;
  updated: number;
  unchanged: number;
  stockChanges: number;
  errors: ImportRowError[];
  /** Avisos que solo se conocen al comparar con la base. */
  warnings: Array<{ line: number; message: string; description: string }>;
}

/** Para deshacer la transacción de la vista previa sin tratarlo como un fallo. */
class DryRun extends Error {
  constructor(readonly outcome: RunOutcome) { super('vista previa'); }
}

export class ImportService {
  readonly #files = new Map<string, PickedFile>();

  constructor(
    private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly audit: Audit,
    private readonly session: { current(): CurrentOperator | null },
    private readonly now: () => number = Date.now,
    private readonly read: (path: string) => Uint8Array = readFileSync,
  ) {}

  /** Guarda la ruta que eligió la persona y devuelve el identificador que usará la ventana. */
  register(path: string): ImportPick {
    const fileId = randomUUID();
    const name = basename(path);
    if (this.#files.size >= 5) this.#files.delete(this.#files.keys().next().value as string);
    this.#files.set(fileId, { path, name, hash: null });
    return { fileId, fileName: name };
  }

  preview(fileId: string): ImportPreview {
    const actor = this.#actor();
    const file = this.#file(fileId);
    const { bytes, hash } = this.#load(file);
    const parsed = this.#parse(bytes);
    const at = new Date(this.now()).toISOString();

    let outcome: RunOutcome;
    try {
      outcome = this.db.transaction((tx) => { throw new DryRun(this.#run(tx, parsed, actor.id, at)); });
    } catch (err) {
      if (!(err instanceof DryRun)) throw err;
      outcome = err.outcome;
    }
    file.hash = hash;
    return this.#summary(file.name, parsed, outcome);
  }

  apply(fileId: string): ImportResult {
    const actor = this.#actor();
    const file = this.#file(fileId);
    const { bytes, hash } = this.#load(file);
    if (file.hash === null) throw new PosError('CONFLICTO', 'Revisa primero la vista previa.');
    if (file.hash !== hash) {
      file.hash = null;
      throw new PosError('CONFLICTO', 'El archivo cambió. Repite la vista previa.');
    }
    const parsed = this.#parse(bytes);
    const at = new Date(this.now()).toISOString();
    const outcome = this.db.transaction((tx) => this.#run(tx, parsed, actor.id, at));
    file.hash = null;

    const result: ImportResult = {
      created: outcome.created, updated: outcome.updated, unchanged: outcome.unchanged,
      skipped: parsed.errors.length + outcome.errors.length, stockChanges: outcome.stockChanges,
    };
    this.audit({ action: 'inventario.importado', operatorId: actor.id, data: { archivo: file.name, ...result } });
    return result;
  }

  // ---------------------------------------------------------------- privados

  #actor(): CurrentOperator {
    const operator = this.session.current();
    if (!operator) throw new PosError('SIN_SESION', 'Inicia sesión para continuar.');
    return operator;
  }

  #file(fileId: string): PickedFile {
    const file = this.#files.get(fileId);
    if (!file) throw new PosError('NO_ENCONTRADO', 'Elige el archivo otra vez.');
    return file;
  }

  #load(file: PickedFile): { bytes: Uint8Array; hash: string } {
    let bytes: Uint8Array;
    try {
      if (statSync(file.path).size > MAX_IMPORT_BYTES) throw new PosError('VALIDACION', 'El archivo es demasiado grande (más de 25 MB).');
      bytes = this.read(file.path);
    } catch (err) {
      if (err instanceof PosError) throw err;
      throw new PosError('NO_ENCONTRADO', 'No se pudo leer el archivo. Elígelo otra vez.');
    }
    return { bytes, hash: createHash('sha256').update(bytes).digest('hex') };
  }

  #parse(bytes: Uint8Array): ParsedInventory {
    try {
      return parseInventory(bytes);
    } catch (err) {
      if (err instanceof ImportFormatError) throw new PosError('VALIDACION', err.message);
      throw err;
    }
  }

  /** La importación completa dentro de `tx`. Cualquier excepción deshace todo. */
  #run(tx: Tx, parsed: ParsedInventory, operatorId: string, at: string): RunOutcome {
    const out: RunOutcome = { created: 0, updated: 0, unchanged: 0, stockChanges: 0, errors: [], warnings: [] };

    for (const item of parsed.items) {
      const found = this.#match(tx, item);
      if (found === 'ambiguo') {
        out.errors.push({ line: item.line, description: item.description, message: 'Hay varios productos con esa descripción y departamento; no se sabe cuál actualizar.' });
        continue;
      }

      if (found === null) {
        const unit = item.unit;
        const created = this.catalog.createIn(tx, this.#input(item, unit, item.code ? [item.code] : []), at);
        const stock = storedStock(item, unit);
        if (stock !== null && stock !== 0) {
          recordMovement(tx, { productId: created.id, type: 'inventario_inicial', qty: stock, costCents: item.costCents, operatorId, reason: REASON_IMPORT, at });
          out.stockChanges += 1;
        }
        out.created += 1;
        continue;
      }

      const current = found;
      const unit = current.stockQty !== 0 ? current.unit : item.unit;
      if (unit !== item.unit) {
        out.warnings.push({ line: item.line, description: item.description, message: WARNING_TEXT.unidadDistinta });
      }
      const codes = tx.select({ code: productBarcodes.code }).from(productBarcodes).where(eq(productBarcodes.productId, current.id)).all().map((r) => r.code);
      const nextCodes = item.code !== null && !codes.includes(item.code) ? [...codes, item.code] : codes;
      const input = this.#input(item, unit, nextCodes);

      const fieldsChanged = current.description !== input.description || current.departmentId !== input.departmentId
        || current.unit !== input.unit || current.costCents !== input.costCents || current.priceCents !== input.priceCents
        || current.wholesalePriceCents !== input.wholesalePriceCents || current.minStock !== input.minStock
        || nextCodes.length !== codes.length;
      if (fieldsChanged) this.catalog.updateIn(tx, { ...input, id: current.id }, at);

      let stockMoved = false;
      const fileStock = storedStock(item, unit);
      if (fileStock !== null) {
        const hasMovements = tx.select({ id: stockMovements.id }).from(stockMovements).where(eq(stockMovements.productId, current.id)).limit(1).get() !== undefined;
        // Se relee: otro renglón del mismo archivo pudo mover la existencia de este producto.
        const stockNow = tx.select({ qty: products.stockQty }).from(products).where(eq(products.id, current.id)).get()?.qty ?? 0;
        if (!hasMovements && fileStock !== 0) {
          recordMovement(tx, { productId: current.id, type: 'inventario_inicial', qty: fileStock, costCents: item.costCents, operatorId, reason: REASON_IMPORT, at });
          stockMoved = true;
        } else if (hasMovements && fileStock !== stockNow) {
          recordMovement(tx, { productId: current.id, type: 'ajuste', qty: fileStock - stockNow, costCents: item.costCents, operatorId, reason: REASON_REIMPORT, at });
          stockMoved = true;
        }
      }
      if (stockMoved) out.stockChanges += 1;
      if (fieldsChanged || stockMoved) out.updated += 1; else out.unchanged += 1;
    }
    return out;
  }

  /**
   * Por código válido. Sin código válido, por descripción + departamento (entre todos los productos). Con código que no
   * existe, también por descripción + departamento pero solo con un producto que aún no tiene ningún código (el mismo
   * producto que antes llegó con el código dañado). `null` = no existe; 'ambiguo' = varios.
   */
  #match(tx: Tx, item: ImportItem): typeof products.$inferSelect | null | 'ambiguo' {
    if (item.code !== null) {
      const byCode = tx.select({ p: products }).from(productBarcodes)
        .innerJoin(products, eq(products.id, productBarcodes.productId))
        .where(eq(productBarcodes.code, item.code)).get();
      if (byCode) return byCode.p;
    }
    const sameName = tx.select().from(products)
      .where(and(eq(products.searchText, normalizeText(item.description)), eq(products.departmentId, item.departmentId)))
      .all();
    const rows = item.code === null
      ? sameName
      : sameName.filter((p) => tx.select({ id: productBarcodes.id }).from(productBarcodes).where(eq(productBarcodes.productId, p.id)).limit(1).get() === undefined);
    if (rows.length > 1) return 'ambiguo';
    return rows[0] ?? null;
  }

  #input(item: ImportItem, unit: 'pieza' | 'granel', barcodes: readonly string[]): ProductInput {
    return {
      description: item.description,
      departmentId: item.departmentId,
      unit,
      costCents: item.costCents,
      priceCents: item.priceCents,
      wholesalePriceCents: item.wholesalePriceCents,
      minStock: storedMinimum(item, unit),
      barcodes,
    };
  }

  #summary(fileName: string, parsed: ParsedInventory, outcome: RunOutcome): ImportPreview {
    const skipped = new Set(outcome.errors.map((e) => e.line));
    const ready = parsed.items.filter((i) => !skipped.has(i.line));
    const errorIssues: ImportIssue[] = [...parsed.errors, ...outcome.errors]
      .sort((a, b) => a.line - b.line)
      .map((e) => ({ line: e.line, severity: 'error', message: e.message, description: e.description }));

    const warningIssues: ImportIssue[] = [
      ...ready.flatMap((i) => i.warnings.map((w) => ({ line: i.line, severity: 'warning' as const, message: WARNING_TEXT[w], description: i.description }))),
      ...outcome.warnings.map((w) => ({ line: w.line, severity: 'warning' as const, message: w.message, description: w.description })),
    ].sort((a, b) => a.line - b.line);

    const byMessage = new Map<string, number>();
    for (const w of warningIssues) byMessage.set(w.message, (byMessage.get(w.message) ?? 0) + 1);

    const signalCount = (s: (typeof UNIT_SIGNALS)[number]) => ready.filter((i) => i.unitSignals.includes(s)).length;
    return {
      fileName,
      counts: {
        rows: parsed.rowCount,
        ready: ready.length,
        errors: errorIssues.length,
        create: outcome.created,
        update: outcome.updated,
        unchanged: outcome.unchanged,
        stockChanges: outcome.stockChanges,
        invalidCodes: ready.filter((i) => i.warnings.includes('codigoInvalido')).length,
        withoutDepartment: ready.filter((i) => i.departmentId === NO_DEPARTMENT_ID).length,
        granel: ready.filter((i) => i.unit === 'granel').length,
        pieza: ready.filter((i) => i.unit === 'pieza').length,
      },
      unitSignals: {
        decimales: signalCount('decimales'), granel: signalCount('granel'), kg: signalCount('kg'),
        kilo: signalCount('kilo'), porKg: signalCount('porKg'),
      },
      duplicateCodes: parsed.duplicateCodes,
      issues: [...errorIssues, ...warningIssues].slice(0, MAX_ISSUES),
      issueTotals: { errors: errorIssues.length, warnings: warningIssues.length },
      warningCounts: [...byMessage].map(([message, count]) => ({ message, count })).sort((a, b) => b.count - a.count),
    };
  }
}
