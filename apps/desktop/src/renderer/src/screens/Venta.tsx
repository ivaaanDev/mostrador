// Pantalla de venta. ETAPA 1 DE LA C1: ya habla con `ticket.*` (main decide renglones, precios e importes),
// pero la pantalla completa (columnas, granel, Varios, F5/F6, F11 por renglón) llega en la etapa 2.

import { useEffect, useRef, useState } from 'react';
import { SHORTCUTS, formatMXN, shortcutLabel } from '@pos/core';
import type { CurrentOperator, TicketState } from '@pos/contracts';
import { AppDialog, Button, ConfirmDialog, TextField } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';
import { useScanHandler } from '../lib/scanner';
import { onEvent } from '../lib/ipc';
import { useShortcuts } from '../lib/shortcuts';
import { useToast } from '../lib/toast';

const isEditable = (el: Element | null) =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
const isDialogOpen = () => document.querySelector('.pos-overlay') !== null;

export function Venta({ operator: _operator }: { operator: CurrentOperator }) {
  const toast = useToast();
  const [state, setState] = useState<TicketState | null>(null);
  const [query, setQuery] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    call('ticket.get').then(setState).catch((err: unknown) => toast.show(errorMessage(err), 'error'));
    return onEvent('ticket.changed', setState);
  }, [toast]);

  const addCode = (code: string, source: 'escaner' | 'teclado') => {
    call('ticket.addBarcode', { code, source })
      .then((r) => {
        if (r.outcome === 'no_encontrado') toast.show(r.reason === 'desactivado' ? 'Ese producto está desactivado.' : 'Ese código no está en el catálogo.', 'error');
        if (r.outcome === 'pide_granel') toast.show('Granel: todavía no está disponible.');
      })
      .catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  };

  // Lecturas con el foco fuera del buscador (botones, nada enfocado).
  useScanHandler((code) => addCode(code, 'escaner'));

  // Atajos de la venta (mapa de @pos/core). Enter no pasa por aquí: lo maneja el buscador o el escáner.
  const soon = (label: string) => () => toast.show(`${label}: todavía no está disponible.`);
  const v = SHORTCUTS.venta;
  useShortcuts('venta', {
    buscar: () => searchRef.current?.focus(),
    mayoreo: soon(v.mayoreo.label),
    cobrar: () => { if (state?.active.lines.length) setPayOpen(true); },
    varios: soon(v.varios.label),
    articuloComun: soon(v.articuloComun.label),
    entradas: soon(v.entradas.label),
    salidas: soon(v.salidas.label),
    borrarRenglon: soon(v.borrarRenglon.label),
    cambiarTicket: soon(v.cambiarTicket.label),
    pendiente: soon(v.pendiente.label),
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

  if (!state) return <div className="placeholder">Cargando la venta…</div>;

  const lines = state.active.lines;

  return (
    <div className="venta">
      <section className="venta-left">
        <div
          className="search-row"
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !query.trim()) return;
            e.preventDefault();
            addCode(query.trim(), 'teclado');
            setQuery('');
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
        </div>
        <div className="placeholder">
          <p className="muted">Escanea con el foco en un botón o en ningún lado: el código igual llega a la venta.</p>
        </div>
      </section>

      <aside className="ticket" aria-label="Venta actual">
        <header className="ticket-head">
          <h2>Venta actual</h2>
        </header>
        <ol className="lines">
          {lines.length === 0 ? <li className="empty">Escanea o busca un producto para empezar.</li> : null}
          {lines.map((l) => (
            <li key={l.id} className="line">
              <span className="code">{l.code ?? l.description}</span>
              <span className="qty-controls"><span>{l.unit === 'granel' ? `${l.qty} g` : l.qty}</span></span>
              <span>{formatMXN(l.amountCents)}</span>
            </li>
          ))}
        </ol>
        <footer className="ticket-foot">
          <p className="pieces">{formatMXN(state.active.totalCents)}</p>
          <Button variant="primary" size="lg" shortcut={shortcutLabel('venta', 'cobrar')} isDisabled={!lines.length} onPress={() => setPayOpen(true)}>Cobrar</Button>
          <Button variant="ghost" isDisabled={!lines.length} onPress={() => setConfirmClear(true)}>Vaciar venta</Button>
        </footer>
      </aside>

      <ConfirmDialog
        isOpen={confirmClear}
        title="¿Vaciar la venta?"
        message="Se quitan todos los productos de la venta actual."
        confirmLabel="Vaciar venta"
        tone="danger"
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => {
          setConfirmClear(false);
          call('ticket.delete').catch((err: unknown) => toast.show(errorMessage(err), 'error'));
          searchRef.current?.focus();
        }}
      />

      <AppDialog
        title="Cobrar"
        isOpen={payOpen}
        onOpenChange={setPayOpen}
        actions={<Button variant="primary" onPress={() => setPayOpen(false)} autoFocus>Entendido</Button>}
      >
        <p>El cobro (efectivo con cambio, tarjeta y transferencia) es el paso 4 del plan.</p>
        <p className="muted">Esta ventana existe para probar que el foco regresa al buscador al cerrarla.</p>
      </AppDialog>
    </div>
  );
}
