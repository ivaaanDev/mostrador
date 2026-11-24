// Inventario (F4): llegada de mercancía, ajuste por conteo y productos bajos.
// No mueve efectivo: no pide caja abierta. Aquí no se calcula nada: main resta el conteo contra la existencia,
// guarda el último costo y decide los permisos. La ventana solo manda producto, cantidad o conteo, costo y motivo.
// En granel se teclean KILOS y se mandan gramos. El `movementId` nace al abrir cada diálogo: repetir Enter no duplica.

import { useCallback, useEffect, useRef, useState } from 'react';
import { can, formatQty, parseKilos, parsePesos } from '@pos/core';
import type { CurrentOperator, Department, LowStockItem, ProductSummary, StockMovementResult } from '@pos/contracts';
import { AppDialog, Button, TextField } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';
import { useScanHandler } from '../lib/scanner';
import { useToast } from '../lib/toast';

type Mode = 'agregar' | 'contar';
type Action = { mode: Mode; product: ProductSummary } | null;

const qtyLabel = (unit: 'pieza' | 'granel', qty: number) => formatQty(unit === 'granel' ? 'kg' : 'pz', qty);

/** "12" (piezas, entero) o "1.250" (kilos) → cantidad entera para main, o null si no es válida. */
function parseQty(unit: 'pieza' | 'granel', text: string): number | null {
  const clean = text.trim();
  if (unit === 'granel') return parseKilos(clean);
  return /^\d{1,9}$/.test(clean) ? Number(clean) : null;
}

export function Inventario({ operator }: { operator: CurrentOperator }) {
  const toast = useToast();
  const canAdjust = can(operator, 'inventario.ajustar');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<ProductSummary[]>([]);
  const [action, setAction] = useState<Action>(null);
  const [low, setLow] = useState<LowStockItem[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [departmentId, setDepartmentId] = useState('');
  const lastRequest = useRef(0);

  const search = useCallback((text: string) => {
    const mine = ++lastRequest.current;
    call('products.search', { query: text })
      .then((found) => { if (mine === lastRequest.current) setRows(found); })
      .catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, [toast]);
  useEffect(() => { search(query); }, [query, search]);

  const loadLow = useCallback(() => {
    call('inventory.low', { departmentId: departmentId || null })
      .then(setLow)
      .catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, [departmentId, toast]);
  useEffect(loadLow, [loadLow]);

  useEffect(() => {
    call('departments.list').then(setDepartments).catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, [toast]);

  // Un código leído con la ventana cerrada abre «Agregar a inventario» de ese producto.
  useScanHandler((code) => {
    call('products.byBarcode', { code })
      .then((found) => {
        if (found) setAction({ mode: 'agregar', product: found });
        else toast.show(`El código ${code} no está en el catálogo.`, 'error');
      })
      .catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, action === null && canAdjust);

  const done = (result: StockMovementResult, product: ProductSummary) => {
    setAction(null);
    toast.show(`${product.description}: existencia ${qtyLabel(result.unit, result.stockQty)}.`);
    search(query);
    loadLow();
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Inventario</h1>
        <p className="muted">
          Escanea o busca un producto para agregar mercancía, o cuenta lo que hay en el estante para ajustar la existencia.
        </p>
      </header>

      <div className="actions">
        <TextField label="Buscar producto" value={query} onChange={setQuery} scanTarget />
      </div>

      <table className="products-table" aria-label="Productos para inventario">
        <thead>
          <tr><th>Descripción</th><th>Unidad</th><th className="num">Existencia</th><th><span className="sr-only">Acciones</span></th></tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id}>
              <td><strong>{p.description}</strong></td>
              <td>{p.unit === 'granel' ? 'Granel (por kilo)' : 'Pieza'}</td>
              <td className="num">{qtyLabel(p.unit, p.stockQty)}</td>
              <td>
                <div className="actions">
                  <Button onPress={() => setAction({ mode: 'agregar', product: p })}>Agregar</Button>
                  <Button onPress={() => setAction({ mode: 'contar', product: p })}>Contar</Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 ? <p className="muted" role="status">No hay productos con ese texto.</p> : null}

      <section aria-labelledby="bajos-titulo">
        <h2 id="bajos-titulo">Productos bajos en inventario</h2>
        <label className="pos-field">
          <span className="pos-label">Departamento</span>
          <select className="pos-input" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">Todos</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <table className="products-table" aria-label="Productos bajos">
          <thead>
            <tr><th>Descripción</th><th>Departamento</th><th className="num">Existencia</th><th className="num">Mínimo</th><th className="num">Falta</th></tr>
          </thead>
          <tbody>
            {low.map((p) => (
              <tr key={p.id}>
                <td><strong>{p.description}</strong></td>
                <td>{p.departmentName}</td>
                <td className="num">{qtyLabel(p.unit, p.stockQty)}</td>
                <td className="num">{qtyLabel(p.unit, p.minStock)}</td>
                <td className="num">{qtyLabel(p.unit, p.missingQty)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {low.length === 0 ? <p className="muted" role="status">No hay productos bajos.</p> : null}
      </section>

      {action ? (
        <MovementDialog
          key={`${action.mode}-${action.product.id}`}
          mode={action.mode}
          product={action.product}
          onClose={() => setAction(null)}
          onDone={(r) => done(r, action.product)}
        />
      ) : null}
    </div>
  );
}

function MovementDialog({ mode, product, onClose, onDone }: {
  mode: Mode;
  product: ProductSummary;
  onClose: () => void;
  onDone: (result: StockMovementResult) => void;
}) {
  const movementId = useRef(crypto.randomUUID()).current;
  const busyRef = useRef(false);
  const [qtyText, setQtyText] = useState('');
  const [costText, setCostText] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const granel = product.unit === 'granel';
  const qty = parseQty(product.unit, qtyText);
  const cost = costText.trim() === '' ? null : parsePesos(costText);
  const costInvalid = costText.trim() !== '' && cost === null;
  const qtyInvalid = qtyText.trim() !== '' && qty === null;
  const ready = mode === 'agregar'
    ? qty !== null && qty > 0 && !costInvalid
    : qty !== null && reason.trim().length > 0;

  const submit = () => {
    if (busyRef.current || !ready || qty === null) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    const request = mode === 'agregar'
      ? call('inventory.add', { movementId, productId: product.id, qty, costCents: cost })
      : call('inventory.count', { movementId, productId: product.id, countedQty: qty, reason: reason.trim() });
    request.then(onDone).catch((err: unknown) => { busyRef.current = false; setBusy(false); setError(errorMessage(err)); });
  };

  return (
    <AppDialog
      title={mode === 'agregar' ? 'Agregar a inventario' : 'Ajuste por conteo'}
      isOpen
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => { if (!open && !busyRef.current) onClose(); }}
      actions={(
        <>
          <Button isDisabled={busy} onPress={onClose}>Cancelar</Button>
          <Button variant="primary" isDisabled={!ready || busy} onPress={submit}>
            {mode === 'agregar' ? 'Agregar' : 'Ajustar existencia'}
          </Button>
        </>
      )}
    >
      <div className="cobro" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}>
        <p><strong>{product.description}</strong></p>
        <p className="muted">Existencia ahora: {qtyLabel(product.unit, product.stockQty)}</p>
        <TextField
          label={mode === 'agregar' ? (granel ? 'Kilos que llegaron' : 'Piezas que llegaron') : (granel ? 'Kilos contados' : 'Piezas contadas')}
          value={qtyText}
          onChange={(v) => { setQtyText(v); setError(undefined); }}
          inputMode={granel ? 'decimal' : 'numeric'}
          errorMessage={qtyInvalid ? (granel ? 'Escribe los kilos, por ejemplo 2.500.' : 'Escribe un número entero.') : undefined}
          autoFocus
        />
        {mode === 'agregar' ? (
          <TextField
            label={granel ? 'Costo por kilo (opcional)' : 'Costo por pieza (opcional)'}
            value={costText}
            onChange={(v) => { setCostText(v); setError(undefined); }}
            inputMode="decimal"
            placeholder="$0.00"
            errorMessage={costInvalid ? 'Escribe un costo válido, por ejemplo 12.50.' : undefined}
          />
        ) : (
          <TextField
            label="Motivo"
            description="Por ejemplo: conteo del estante."
            value={reason}
            onChange={(v) => { setReason(v); setError(undefined); }}
            maxLength={120}
          />
        )}
        {error ? <p className="notice" role="alert">{error}</p> : null}
      </div>
    </AppDialog>
  );
}
