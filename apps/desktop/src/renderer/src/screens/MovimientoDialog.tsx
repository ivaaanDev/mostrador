// Entrada (F7) o salida (F8) de efectivo: monto y motivo. main decide: una salida no puede ser mayor que el efectivo
// esperado y su mensaje se muestra aquí mismo.
//
// El id del movimiento nace al abrir el diálogo (se monta solo mientras está abierto): si se repite Enter o el
// envío, main responde el movimiento que ya existe y no lo duplica.

import { useRef, useState } from 'react';
import { CASH_REASON_MAX, formatMXN, parsePesos, type CashMovementType } from '@pos/core';
import type { CashMovementResult } from '@pos/contracts';
import { AppDialog, Button, TextField } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';

const TITLE: Record<CashMovementType, string> = { entrada: 'Entrada de efectivo', salida: 'Salida de efectivo' };
const MAX_CENTS = 10_000_000;

export function MovimientoDialog({ type, onClose, onDone }: {
  type: CashMovementType;
  onClose: () => void;
  onDone: (result: CashMovementResult) => void;
}) {
  const movementId = useRef(crypto.randomUUID()).current;
  const busyRef = useRef(false);
  const [amountText, setAmountText] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const cents = parsePesos(amountText);
  const amountError = amountText.trim() !== '' && (cents === null || cents <= 0 || cents > MAX_CENTS)
    ? 'Escribe un monto válido, por ejemplo 50 o 50.50.'
    : undefined;
  const ready = cents !== null && cents > 0 && cents <= MAX_CENTS && reason.trim().length > 0;

  const submit = () => {
    if (busyRef.current || !ready || cents === null) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    call(type === 'entrada' ? 'cash.entrada' : 'cash.salida', { movementId, amountCents: cents, reason: reason.trim() })
      .then(onDone)
      .catch((err: unknown) => { busyRef.current = false; setBusy(false); setError(errorMessage(err)); });
  };

  return (
    <AppDialog
      title={TITLE[type]}
      isOpen
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => { if (!open && !busyRef.current) onClose(); }}
      actions={(
        <>
          <Button isDisabled={busy} onPress={onClose}>Cancelar</Button>
          <Button variant="primary" isDisabled={!ready || busy} onPress={submit}>
            {type === 'entrada' ? 'Registrar entrada' : 'Registrar salida'}
          </Button>
        </>
      )}
    >
      <div
        className="cobro"
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
      >
        <TextField
          label="Monto"
          value={amountText}
          onChange={(v) => { setAmountText(v); setError(undefined); }}
          inputMode="decimal"
          placeholder="$0.00"
          errorMessage={amountError}
          autoFocus
        />
        <TextField
          label="Motivo"
          description={type === 'salida' ? 'Por ejemplo: pago a proveedor.' : 'Por ejemplo: cambio que trae el dueño.'}
          value={reason}
          onChange={(v) => { setReason(v); setError(undefined); }}
          maxLength={CASH_REASON_MAX}
        />
        {cents !== null && cents > 0 && !amountError ? <p className="muted">Se va a registrar {formatMXN(cents)}.</p> : null}
        {error ? <p className="notice" role="alert">{error}</p> : null}
      </div>
    </AppDialog>
  );
}
