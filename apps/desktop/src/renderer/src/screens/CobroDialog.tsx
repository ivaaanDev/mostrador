// Diálogo de cobro (solo efectivo). La ventana manda el ticket, el id de la venta y lo que pagó el cliente;
// main recalcula el total y decide. Aquí el cambio en vivo es solo para mostrar.
//
//   - El id de la venta se genera al abrir (el diálogo se monta solo mientras está abierto): si un cobro se repite,
//     main responde la venta que ya existe y no duplica.
//   - Teclas del contexto «cobro» del mapa de @pos/core: F1 cobra e imprime, F2 cobra sin imprimir, F4 notas,
//     Esc cancela (lo cierra el diálogo; no se maneja aquí). ← y → (forma de pago): solo hay efectivo, no hacen nada.
//   - F1 dice «Cobrar e imprimir» solo si de verdad va a imprimir (hay impresora y «Imprimir al cobrar» está encendido).
//   - Esc o Cancelar cierran sin llamar a main: el ticket queda igual.

import { useEffect, useRef, useState } from 'react';
import { amountDueCents, canPay, changeCents, eventToKey, findAction, formatMXN, parsePesos, shortcutLabel } from '@pos/core';
import type { SaleResult } from '@pos/contracts';
import { AppDialog, Button, TextField } from '@pos/ui';
import { useAppState } from '../lib/app-state';
import { call, errorMessage } from '../lib/ipc';

const QUICK_AMOUNTS = [5_000, 10_000, 20_000, 50_000] as const;
const asInput = (cents: number) => (cents / 100).toFixed(2);

export function CobroDialog({ ticketId, totalCents, onClose, onDone }: {
  ticketId: string;
  totalCents: number;
  onClose: () => void;
  onDone: (result: SaleResult) => void;
}) {
  /** Nace al abrir el diálogo y no cambia mientras siga abierto. */
  const saleId = useRef(crypto.randomUUID()).current;
  const busyRef = useRef(false);
  const paidRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLInputElement>(null);
  const [paidText, setPaidText] = useState('');
  const [notes, setNotes] = useState('');
  const [showNotes, setShowNotes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  // Si la caja se cierra con este diálogo abierto, la pantalla espera: aquí se ve por qué no se puede cobrar.
  const { holdCash, devices } = useAppState();
  useEffect(() => {
    holdCash(true);
    return () => holdCash(false);
  }, [holdCash]);

  // Main no reinicia para actualizar con un cobro abierto.
  useEffect(() => {
    call('updates.chargeOpen', { open: true }).catch(() => undefined);
    return () => { call('updates.chargeOpen', { open: false }).catch(() => undefined); };
  }, []);

  const { dueCents } = amountDueCents(totalCents);
  const paid = parsePesos(paidText);
  const enough = paid !== null && canPay(dueCents, paid);
  const change = enough ? changeCents(dueCents, paid) : null;

  const submit = (print: boolean) => {
    if (busyRef.current || !enough || paid === null) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    call('sales.charge', { ticketId, saleId, paidCents: paid, notes: notes.trim() || null, print })
      .then(onDone)
      .catch((err: unknown) => { busyRef.current = false; setBusy(false); setError(errorMessage(err)); });
  };

  const openNotes = () => {
    setShowNotes(true);
    setTimeout(() => notesRef.current?.focus(), 0);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const action = findAction('cobro', eventToKey(e.nativeEvent) ?? '');
    if (action === 'cobrarImprimir') submit(true);
    else if (action === 'cobrarSinImprimir') submit(false);
    else if (action === 'notas') openNotes();
    else return; // Esc lo cierra el diálogo; ← y → siguen moviendo el cursor del campo
    e.preventDefault();
  };

  const quick = (cents: number) => { setPaidText(asInput(cents)); setError(undefined); paidRef.current?.focus(); };

  return (
    <AppDialog
      title="Cobrar"
      isOpen
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => { if (!open && !busyRef.current) onClose(); }}
      actions={(
        <>
          <Button isDisabled={busy} shortcut={shortcutLabel('cobro', 'cancelar')} onPress={onClose}>Cancelar</Button>
          <Button isDisabled={busy} shortcut={shortcutLabel('cobro', 'notas')} onPress={openNotes}>Notas</Button>
          <Button isDisabled={!enough || busy} shortcut={shortcutLabel('cobro', 'cobrarSinImprimir')} onPress={() => submit(false)}>Cobrar sin imprimir</Button>
          <Button variant="primary" isDisabled={!enough || busy} shortcut={shortcutLabel('cobro', 'cobrarImprimir')} onPress={() => submit(true)}>
            {devices.printer.printsOnCharge ? 'Cobrar e imprimir' : 'Cobrar'}
          </Button>
        </>
      )}
    >
      <div className="cobro" onKeyDown={onKeyDown}>
        <div className="cobro-total" role="status" aria-label="Total a cobrar">
          <span className="ticket-total-label">Total</span>
          <span className="ticket-total-amount">{formatMXN(dueCents)}</span>
        </div>

        <TextField
          label="Pagó con"
          value={paidText}
          onChange={(v) => { setPaidText(v); setError(undefined); }}
          inputMode="decimal"
          placeholder="$0.00"
          inputRef={paidRef}
          autoFocus
        />

        <div className="cobro-quick" role="group" aria-label="Montos rápidos">
          <Button isDisabled={busy} onPress={() => quick(dueCents)}>Exacto</Button>
          {QUICK_AMOUNTS.map((cents) => (
            <Button key={cents} isDisabled={busy || cents < dueCents} onPress={() => quick(cents)}>{formatMXN(cents).replace('.00', '')}</Button>
          ))}
        </div>

        <p className="cobro-change" role="status" aria-label="Cambio" data-short={paid !== null && !enough ? '' : undefined}>
          {change !== null
            ? <>Cambio: <strong>{formatMXN(change)}</strong></>
            : paid !== null ? <>Falta <strong>{formatMXN(dueCents - paid)}</strong></> : 'Escribe con cuánto paga el cliente.'}
        </p>

        {showNotes ? <TextField label="Notas" value={notes} onChange={setNotes} inputRef={notesRef} maxLength={200} /> : null}
        {error ? <p className="notice" role="alert">{error}</p> : null}
      </div>
    </AppDialog>
  );
}
