// Pantalla de venta. La ventana solo manda intenciones (`ticket.*`); main decide renglones, precios e importes
// y avisa con `ticket.changed`. Aquí no se calcula ningún importe ni se guarda ningún precio.
//
//   - El escáner agrega aunque el foco esté en un botón; con un diálogo abierto no se escribe en sus campos.
//   - Varios (Ins): la cantidad se teclea antes de escanear o buscar y vale solo para el siguiente producto.
//   - «+» y «−» con el buscador vacío; con texto se escriben (lo resuelve `useShortcuts`).
//   - Existencia 0 o negativa se marca en rojo y se vende igual.
//   - Cobrar (F12): diálogo de cobro en efectivo; tras cobrar, «Cambio» queda en el panel sin robar el foco.
//   - Ventanas emergentes propias, nunca alert/confirm.

import { useEffect, useRef, useState } from 'react';
import { can, formatMXN, formatQty, shortcutLabel } from '@pos/core';
import type { CurrentOperator, ProductSummary, SaleResult, TicketLine, TicketState } from '@pos/contracts';
import { Button, ConfirmDialog, TextField } from '@pos/ui';
import { call, errorMessage, onEvent } from '../lib/ipc';
import { useScanHandler, useWasScanned } from '../lib/scanner';
import { useShortcuts } from '../lib/shortcuts';
import { useToast } from '../lib/toast';
import { CobroDialog } from './CobroDialog';
import { MovimientoDialog } from './MovimientoDialog';
import { BuscarDialog, ComunDialog, GranelDialog, VariosDialog, type GranelAnswer } from './VentaDialogs';

type Source = 'escaner' | 'busqueda' | 'teclado';
type Dialog =
  | { kind: 'varios' }
  | { kind: 'comun' }
  | { kind: 'movimiento'; type: 'entrada' | 'salida' }
  | { kind: 'buscar'; initial: string }
  | { kind: 'granel'; product: ProductSummary; source: Source };

const isEditable = (el: Element | null) =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
const isDialogOpen = () => document.querySelector('.pos-overlay') !== null;

const qtyText = (l: TicketLine) => (l.unit === 'granel' ? formatQty('kg', l.qty) : String(l.qty));
const stockText = (l: TicketLine) => (l.stockQty === null ? '—' : l.unit === 'granel' ? formatQty('kg', l.stockQty) : String(l.stockQty));

export function Venta({ operator }: { operator: CurrentOperator }) {
  const toast = useToast();
  const wasScanned = useWasScanned();
  const [state, setState] = useState<TicketState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [pendingQty, setPendingQty] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  /** El cambio de la última venta, a la vista hasta que se empiece otra. */
  const [lastSale, setLastSale] = useState<{ folio: number; changeCents: number } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** La cantidad de Varios se gasta una sola vez, aunque lleguen dos lecturas seguidas antes de repintar. */
  const pendingRef = useRef<number | null>(null);

  const fail = (err: unknown) => toast.show(errorMessage(err), 'error');
  const focusSearch = () => searchRef.current?.focus();

  /** Pinta el estado que manda main y selecciona el renglón que cambió (o conserva la selección). */
  const apply = (next: TicketState) => {
    setState(next);
    if (next.active.lines.length > 0) setLastSale(null); // empezó otra venta
    setSelectedId((prev) => next.lastLineId
      ?? (prev && next.active.lines.some((l) => l.id === prev) ? prev : next.active.lines.at(-1)?.id ?? null));
  };

  useEffect(() => {
    call('ticket.get').then(apply).catch(fail);
    return onEvent('ticket.changed', apply);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- apply y fail solo usan setters estables
  }, []);

  const setPending = (qty: number | null) => { pendingRef.current = qty; setPendingQty(qty); };
  const takePending = (): number | undefined => {
    const qty = pendingRef.current;
    if (qty !== null) setPending(null);
    return qty ?? undefined;
  };

  // ---------------------------------------------------------------- intenciones

  const run = (promise: Promise<TicketState>) => promise.then(apply).catch(fail);

  /** Escáner o código tecleado. */
  const addCode = (code: string, source: 'escaner' | 'teclado') => {
    const qty = pendingRef.current ?? undefined;
    call('ticket.addBarcode', qty === undefined ? { code, source } : { code, source, qty })
      .then((r) => {
        if (r.outcome === 'agregado') { setPending(null); apply(r.state); return; }
        if (r.outcome === 'pide_granel') {
          if (qty !== undefined) { setPending(null); toast.show('Varios no aplica al granel: se pide el peso o el importe.'); }
          setDialog({ kind: 'granel', product: r.product, source });
          return;
        }
        // No se encontró (o está desactivado): aviso sin robar el foco. La cantidad de Varios se conserva.
        toast.show(r.reason === 'desactivado' ? 'Ese producto está desactivado y no se puede vender.' : `El código ${code} no está en el catálogo.`, 'error');
      })
      .catch(fail);
  };

  const addProduct = (product: ProductSummary, source: Source, answer: GranelAnswer = {}) => {
    const qty = product.unit === 'pieza' ? takePending() : undefined;
    const input = { productId: product.id, source, ...answer, ...(qty === undefined ? {} : { qty }) };
    run(call('ticket.addProduct', input)).finally(focusSearch);
  };

  const selected = state?.active.lines.find((l) => l.id === selectedId) ?? null;
  const withSelected = (action: (lineId: string) => Promise<TicketState>) => {
    if (!selected) { toast.show('Selecciona un renglón del ticket.'); return; }
    run(action(selected.id));
  };

  const incrementSelected = () => withSelected((lineId) => call('ticket.setQuantity', { lineId, delta: 1 }));
  /** «−» es una propuesta: la clienta aún no dice cómo resta cantidad. Todo lo de esta tecla vive aquí y en `restarUno`. */
  const decrementSelected = () => withSelected((lineId) => call('ticket.setQuantity', { lineId, delta: -1 }));

  const moveSelection = (step: 1 | -1) => {
    const lines = state?.active.lines ?? [];
    if (lines.length === 0) return;
    const at = lines.findIndex((l) => l.id === selectedId);
    const next = Math.min(Math.max((at < 0 ? lines.length - 1 : at) + step, 0), lines.length - 1);
    setSelectedId(lines[next]?.id ?? null);
  };

  // Lecturas con el foco fuera del buscador (botones, nada enfocado, o dentro de un diálogo).
  // Con un diálogo abierto la lectura nunca se escribe en sus campos (el enrutador ya la deshizo): se ignora.
  useScanHandler((code) => {
    if (isDialogOpen()) { toast.show('Termina o cancela el diálogo antes de escanear.', 'error'); return; }
    addCode(code, 'escaner');
  });

  // Atajos de la venta (mapa de @pos/core). Enter no pasa por aquí: lo maneja el buscador o el escáner.
  const startPayment = () => {
    if (!state?.active.lines.length) { toast.show('El ticket está vacío: no hay nada que cobrar.'); return; }
    setPayOpen(true);
  };
  const paid = (result: SaleResult) => {
    setPayOpen(false);
    apply(result.state);
    setLastSale({ folio: result.folio, changeCents: result.changeCents });
    focusSearch();
  };
  /** F9. El ticket de un cobro que falla al imprimir avisa aparte (`print.failed`, en Shell). */
  const reprintLast = () => {
    if (!can(operator, 'venta.verDelDia')) { toast.show('Tu usuario no tiene permiso para reimprimir tickets.', 'error'); return; }
    call('sales.reprintLast')
      .then((r) => toast.show(r.printWarning ?? 'Ticket enviado a la impresora.', r.printWarning ? 'error' : undefined))
      .catch(fail);
  };
  const openCommon = () => {
    if (!can(operator, 'venta.articuloComun')) { toast.show('Tu usuario no tiene permiso para vender un artículo común.', 'error'); return; }
    setDialog({ kind: 'comun' });
  };
  const openMovement = (type: 'entrada' | 'salida') => {
    const permission = type === 'entrada' ? 'caja.entrada' : 'caja.salida';
    if (!can(operator, permission)) { toast.show(`Tu usuario no tiene permiso para registrar ${type === 'entrada' ? 'entradas' : 'salidas'} de efectivo.`, 'error'); return; }
    setDialog({ kind: 'movimiento', type });
  };
  useShortcuts('venta', {
    buscar: focusSearch,
    mayoreo: () => withSelected((lineId) => call('ticket.toggleWholesale', { lineId })),
    cobrar: startPayment,
    reimprimirUltimo: reprintLast,
    varios: () => setDialog({ kind: 'varios' }),
    articuloComun: openCommon,
    borrarRenglon: () => withSelected((lineId) => call('ticket.removeLine', { lineId })),
    sumarUno: incrementSelected,
    restarUno: decrementSelected,
    renglonAnterior: () => moveSelection(-1),
    renglonSiguiente: () => moveSelection(1),
    cambiarTicket: () => run(call('ticket.switch', {})),
    pendiente: () => run(call('ticket.park')),
    entradas: () => openMovement('entrada'),
    salidas: () => openMovement('salida'),
  });

  // Teclear con el foco en un botón regresa al buscador.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isDialogOpen()) return;
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !isEditable(document.activeElement)) searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // El renglón seleccionado siempre a la vista.
  useEffect(() => {
    if (selectedId) document.querySelector(`[data-line="${selectedId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedId, state]);

  if (!state) return <div className="placeholder">Cargando la venta…</div>;

  const { active, tickets } = state;
  const lines = active.lines;
  const closeDialog = () => { setDialog(null); focusSearch(); };

  return (
    <div className="venta">
      <section className="venta-left">
        <div
          className="search-row"
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !query.trim()) return;
            e.preventDefault();
            const text = query.trim();
            setQuery('');
            // Una lectura del escáner entra al campo y llega aquí con su Enter; solo dígitos tecleados a mano son un código.
            // Cualquier otra cosa se busca por nombre.
            if (wasScanned(text)) addCode(text, 'escaner');
            else if (/^\d{4,}$/.test(text)) addCode(text, 'teclado');
            else setDialog({ kind: 'buscar', initial: text });
          }}
        >
          <TextField
            label="Buscar producto o escanear código"
            value={query}
            onChange={setQuery}
            scanTarget
            inputRef={searchRef}
            autoFocus
            placeholder="Escanea o escribe el nombre"
          />
          {pendingQty !== null ? (
            <p className="varios-chip" role="status">
              Varios ×{pendingQty}
              <Button variant="ghost" onPress={() => { setPending(null); focusSearch(); }}>Quitar</Button>
            </p>
          ) : null}
        </div>

        <div className="ticket-table-wrap">
          <table className="ticket-table" aria-label="Renglones del ticket">
            <thead>
              <tr>
                <th>Código</th>
                <th>Descripción</th>
                <th className="num">Precio</th>
                <th className="num">Cantidad</th>
                <th className="num">Importe</th>
                <th className="num">Existencia</th>
                <th className="num">Descuento</th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? (
                <tr className="empty"><td colSpan={7}>Escanea o busca un producto para empezar.</td></tr>
              ) : null}
              {lines.map((l) => (
                <tr
                  key={l.id}
                  className="line"
                  data-line={l.id}
                  aria-selected={l.id === selectedId}
                  data-selected={l.id === selectedId ? '' : undefined}
                  onClick={() => setSelectedId(l.id)}
                >
                  <td className="code">{l.code ?? '—'}</td>
                  <td>
                    {l.description}
                    {l.priceMode === 'mayoreo' ? <span className="badge" data-tone="warn">Mayoreo</span> : null}
                  </td>
                  <td className="num">{formatMXN(l.unitPriceCents)}{l.unit === 'granel' ? ' /kg' : ''}</td>
                  <td className="num qty">{qtyText(l)}</td>
                  <td className="num amount">{formatMXN(l.amountCents)}</td>
                  <td className="num stock" data-low={l.stockQty !== null && l.stockQty <= 0 ? '' : undefined}>{stockText(l)}</td>
                  <td className="num">{formatMXN(l.discountCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {tickets.length > 1 ? (
          <nav className="ticket-tabs" aria-label="Tickets abiertos">
            {tickets.map((t) => (
              <Button
                key={t.id}
                variant={t.id === active.id ? 'primary' : 'secondary'}
                aria-current={t.id === active.id ? 'true' : undefined}
                onPress={() => { if (t.id !== active.id) run(call('ticket.switch', { ticketId: t.id })); }}
              >
                {`Ticket ${t.number}${t.fromMobile ? ` · ${t.fromMobile} (celular)` : ''} · ${t.lineCount} · ${formatMXN(t.totalCents)}`}
              </Button>
            ))}
          </nav>
        ) : null}
      </section>

      <aside className="ticket" aria-label="Venta actual">
        <header className="ticket-head">
          <h2>Venta actual</h2>
          <span className="muted">Ticket {active.number}</span>
        </header>
        {active.note ? <p className="notice" role="note">{`Nota: ${active.note}`}</p> : null}
        <div className="ticket-total" role="status" aria-label="Total">
          <span className="ticket-total-label">Total</span>
          <span className="ticket-total-amount">{formatMXN(active.totalCents)}</span>
        </div>
        {lastSale ? (
          <div className="sale-change" role="status" aria-label="Cambio de la última venta">
            <span className="ticket-total-label">Venta {lastSale.folio} cobrada</span>
            <span className="sale-change-amount">Cambio: {formatMXN(lastSale.changeCents)}</span>
          </div>
        ) : null}
        <div className="ticket-actions">
          <Button shortcut={shortcutLabel('venta', 'varios')} onPress={() => setDialog({ kind: 'varios' })}>Varios</Button>
          <Button shortcut={shortcutLabel('venta', 'articuloComun')} onPress={openCommon}>Artículo común</Button>
          <Button
            variant={selected?.priceMode === 'mayoreo' ? 'primary' : 'secondary'}
            shortcut={shortcutLabel('venta', 'mayoreo')}
            onPress={() => withSelected((lineId) => call('ticket.toggleWholesale', { lineId }))}
          >
            Mayoreo
          </Button>
          <Button shortcut={shortcutLabel('venta', 'pendiente')} onPress={() => run(call('ticket.park'))}>Pendiente</Button>
          <Button shortcut={shortcutLabel('venta', 'cambiarTicket')} onPress={() => run(call('ticket.switch', {}))}>Cambiar de ticket</Button>
          <Button shortcut={shortcutLabel('venta', 'borrarRenglon')} isDisabled={!selected} onPress={() => withSelected((lineId) => call('ticket.removeLine', { lineId }))}>Borrar renglón</Button>
          <Button shortcut={shortcutLabel('venta', 'reimprimirUltimo')} onPress={() => { reprintLast(); focusSearch(); }}>Reimprimir último</Button>
          <Button variant="ghost" onPress={() => (lines.length ? setConfirmDelete(true) : run(call('ticket.delete')))}>Eliminar ticket</Button>
        </div>
        <footer className="ticket-foot">
          <Button variant="primary" size="lg" shortcut={shortcutLabel('venta', 'cobrar')} isDisabled={!lines.length} onPress={startPayment}>Cobrar</Button>
        </footer>
      </aside>

      {dialog?.kind === 'movimiento' ? (
        <MovimientoDialog
          type={dialog.type}
          onClose={closeDialog}
          onDone={(r) => {
            const { type } = dialog;
            setDialog(null);
            toast.show(`${type === 'entrada' ? 'Entrada' : 'Salida'} registrada: ${formatMXN(r.movement.amountCents)}. En caja debe haber ${formatMXN(r.expectedCents)}.`);
            focusSearch();
          }}
        />
      ) : null}
      {dialog?.kind === 'varios' ? (
        <VariosDialog onClose={closeDialog} onAccept={(qty) => { setPending(qty); closeDialog(); }} />
      ) : null}
      {dialog?.kind === 'comun' ? (
        <ComunDialog
          onClose={closeDialog}
          onAccept={(input) => { setDialog(null); run(call('ticket.addCommon', input)).finally(focusSearch); }}
        />
      ) : null}
      {dialog?.kind === 'buscar' ? (
        <BuscarDialog
          initial={dialog.initial}
          onClose={closeDialog}
          onPick={(product) => {
            if (product.unit === 'granel') { setDialog({ kind: 'granel', product, source: 'busqueda' }); return; }
            setDialog(null);
            addProduct(product, 'busqueda');
          }}
        />
      ) : null}
      {dialog?.kind === 'granel' ? (
        <GranelDialog
          product={dialog.product}
          onClose={closeDialog}
          onAccept={(answer) => { const { product, source } = dialog; setDialog(null); addProduct(product, source, answer); }}
        />
      ) : null}

      <ConfirmDialog
        isOpen={confirmDelete}
        title="¿Eliminar el ticket?"
        message="Se quitan todos los productos de este ticket. Queda registrado en la bitácora."
        confirmLabel="Eliminar ticket"
        tone="danger"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => { setConfirmDelete(false); run(call('ticket.delete')).finally(focusSearch); }}
      />

      {payOpen ? (
        <CobroDialog
          ticketId={active.id}
          totalCents={active.totalCents}
          onClose={() => { setPayOpen(false); focusSearch(); }}
          onDone={paid}
        />
      ) : null}
    </div>
  );
}
