// Pantalla de venta — ESQUELETO. Demuestra lo que la pantalla real necesita de la base:
//   - el escáner agrega aunque el foco esté en un botón;
//   - la venta en curso se guarda en cada cambio (sobrevive a caídas y cierres);
//   - mayoreo por venta (F11, como en eleventa) validado por permiso en main;
//   - ventanas emergentes propias, nunca alert/confirm.
// Mientras no exista el catálogo, cada "producto" es el código leído. La venta real es el paso 4 de docs/PLAN.md.

import { useEffect, useRef, useState } from 'react';
import { SHORTCUTS, can, shortcutLabel } from '@pos/core';
import type { CurrentOperator, Draft } from '@pos/contracts';
import { AppDialog, Button, ConfirmDialog, TextField } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';
import { useScanHandler } from '../lib/scanner';
import { useShortcuts } from '../lib/shortcuts';
import { useToast } from '../lib/toast';

const EMPTY: Draft = { priceList: 'menudeo', lines: [] };

const isEditable = (el: Element | null) =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
const isDialogOpen = () => document.querySelector('.pos-overlay') !== null;

export function Venta({ operator }: { operator: CurrentOperator }) {
  const toast = useToast();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [query, setQuery] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    call('draft.get').then((d) => setDraft(d ?? EMPTY)).catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, [toast]);

  /** Cambia la venta y la guarda. Si main la rechaza (permiso), se regresa a como estaba. */
  const update = (next: Draft) => {
    const prev = draft;
    setDraft(next);
    call('draft.save', next).catch((err: unknown) => {
      setDraft(prev);
      toast.show(errorMessage(err), 'error');
    });
  };

  const addCode = (code: string) => {
    if (!draft) return;
    const lines = [...draft.lines];
    const i = lines.findIndex((l) => l.productId === code);
    if (i >= 0) lines[i] = { productId: code, qty: (lines[i]?.qty ?? 0) + 1 };
    else lines.push({ productId: code, qty: 1 });
    update({ ...draft, lines });
  };

  // Lecturas con el foco fuera del buscador (botones, nada enfocado).
  useScanHandler((code) => addCode(code));

  // Atajos de la venta (mapa de @pos/core). Enter no pasa por aquí: lo maneja el buscador o el escáner.
  const soon = (label: string) => () => toast.show(`${label}: todavía no está disponible.`);
  const v = SHORTCUTS.venta;
  useShortcuts('venta', {
    buscar: () => searchRef.current?.focus(),
    mayoreo: () => {
      if (draft && can(operator, 'venta.mayoreo')) update({ ...draft, priceList: draft.priceList === 'mayoreo' ? 'menudeo' : 'mayoreo' });
    },
    cobrar: () => { if (draft?.lines.length) setPayOpen(true); },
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

  if (!draft) return <div className="placeholder">Cargando la venta…</div>;

  const pieces = draft.lines.reduce((a, l) => a + l.qty, 0);
  const mayoreo = draft.priceList === 'mayoreo';

  return (
    <div className="venta">
      <section className="venta-left">
        <div
          className="search-row"
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !query.trim()) return;
            e.preventDefault();
            addCode(query.trim()); // Real: código exacto → agrega; texto → muestra coincidencias.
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
          <p><strong>Esqueleto.</strong> Aquí va el catálogo: categorías, productos sin código, presentaciones y granel.</p>
          <p className="muted">Escanea con el foco en un botón o en ningún lado: el código igual llega a la venta.</p>
        </div>
      </section>

      <aside className="ticket" aria-label="Venta actual">
        <header className="ticket-head">
          <h2>Venta actual</h2>
          <Button
            variant={mayoreo ? 'primary' : 'secondary'}
            shortcut={shortcutLabel('venta', 'mayoreo')}
            isDisabled={!can(operator, 'venta.mayoreo')}
            onPress={() => update({ ...draft, priceList: mayoreo ? 'menudeo' : 'mayoreo' })}
          >
            {mayoreo ? 'Mayoreo' : 'Menudeo'}
          </Button>
        </header>
        <ol className="lines">
          {draft.lines.length === 0 ? <li className="empty">Escanea o busca un producto para empezar.</li> : null}
          {draft.lines.map((l, i) => (
            <li key={l.productId} className="line">
              <span className="code">{l.productId}</span>
              <span className="qty-controls">
                <Button aria-label="Quitar uno" onPress={() => {
                  const lines = draft.lines.flatMap((x, j) => (j === i ? (x.qty > 1 ? [{ ...x, qty: x.qty - 1 }] : []) : [x]));
                  update({ ...draft, lines });
                }}>−</Button>
                <span>{l.qty}</span>
                <Button aria-label="Agregar uno" onPress={() => {
                  const lines = draft.lines.map((x, j) => (j === i ? { ...x, qty: x.qty + 1 } : x));
                  update({ ...draft, lines });
                }}>+</Button>
              </span>
            </li>
          ))}
        </ol>
        <footer className="ticket-foot">
          <p className="pieces">{pieces} {pieces === 1 ? 'pieza' : 'piezas'}</p>
          <Button variant="primary" size="lg" shortcut={shortcutLabel('venta', 'cobrar')} isDisabled={!draft.lines.length} onPress={() => setPayOpen(true)}>Cobrar</Button>
          <Button variant="ghost" isDisabled={!draft.lines.length} onPress={() => setConfirmClear(true)}>Vaciar venta</Button>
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
          setDraft(EMPTY);
          call('draft.clear').catch((err: unknown) => toast.show(errorMessage(err), 'error'));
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
