// Devolver renglones o cancelar una venta (D2). La ventana solo manda renglones, cantidades y el motivo: main
// calcula los importes y rechaza lo que no se puede (más de lo vendido, más efectivo del que hay en la caja).
//
// El id del reembolso nace al abrir el diálogo (se monta solo mientras está abierto): si se repite Enter o el envío,
// main responde el reembolso que ya existe y no lo duplica. El error de main se ve dentro del diálogo.

import { useRef, useState } from 'react';
import { formatMXN, formatQty, parseKilos } from '@pos/core';
import type { RefundResult, SaleDetail } from '@pos/contracts';
import { AppDialog, Button, TextField } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';

const REASON_MAX = 120;

export function ReembolsoDialog({ mode, sale, onClose, onDone }: {
  mode: 'devolver' | 'cancelar';
  sale: SaleDetail;
  onClose: () => void;
  onDone: (result: RefundResult) => void;
}) {
  const refundId = useRef(crypto.randomUUID()).current;
  const busyRef = useRef(false);
  const [reason, setReason] = useState('');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const open = sale.lines.filter((l) => l.remainingQty > 0);
  // Piezas enteras; en granel, kilos con hasta tres decimales (main recibe gramos).
  const qtyOf = (line: SaleDetail['lines'][number]): number | null => {
    const text = (amounts[line.id] ?? '').trim();
    if (text === '') return 0;
    if (line.unit === 'granel') return parseKilos(text);
    return /^\d+$/.test(text) ? Number(text) : null;
  };
  const picked = open.map((l) => ({ line: l, qty: qtyOf(l) }));
  const invalid = picked.some((p) => p.qty === null);
  const chosen = picked.filter((p) => p.qty !== null && p.qty > 0).map((p) => ({ saleLineId: p.line.id, qty: p.qty as number }));
  const ready = reason.trim().length > 0 && (mode === 'cancelar' || (chosen.length > 0 && !invalid));

  const submit = () => {
    if (busyRef.current || !ready) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    const request = mode === 'cancelar'
      ? call('sales.cancel', { saleId: sale.id, refundId, reason: reason.trim() })
      : call('sales.return', { saleId: sale.id, refundId, reason: reason.trim(), lines: chosen });
    request
      .then(onDone)
      .catch((err: unknown) => { busyRef.current = false; setBusy(false); setError(errorMessage(err)); });
  };

  return (
    <AppDialog
      title={mode === 'cancelar' ? `Cancelar la venta ${sale.folio}` : `Devolver de la venta ${sale.folio}`}
      isOpen
      isKeyboardDismissDisabled={busy}
      onOpenChange={(isOpen) => { if (!isOpen && !busyRef.current) onClose(); }}
      actions={(
        <>
          <Button isDisabled={busy} onPress={onClose}>Volver</Button>
          <Button variant="primary" isDisabled={!ready || busy} onPress={submit}>
            {mode === 'cancelar' ? 'Cancelar venta' : 'Devolver'}
          </Button>
        </>
      )}
    >
      <div className="cobro" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}>
        {mode === 'cancelar' ? (
          <p>Se regresa a la caja todo lo que falte de esta venta y vuelve a la existencia. Esto no se puede deshacer.</p>
        ) : (
          <table className="products-table" aria-label="Qué devolver">
            <thead><tr><th>Producto</th><th className="num">Vendido</th><th className="num">Falta devolver</th><th>Devolver</th></tr></thead>
            <tbody>
              {open.map((l, i) => (
                <tr key={l.id}>
                  <td>{l.description}</td>
                  <td className="num">{formatQty(l.unit === 'granel' ? 'kg' : 'pz', l.qty)}</td>
                  <td className="num">{formatQty(l.unit === 'granel' ? 'kg' : 'pz', l.remainingQty)}</td>
                  <td>
                    <TextField
                      label={`Devolver de «${l.description}»${l.unit === 'granel' ? ' (kg)' : ''}`}
                      value={amounts[l.id] ?? ''}
                      onChange={(v) => { setAmounts({ ...amounts, [l.id]: v }); setError(undefined); }}
                      inputMode="decimal"
                      placeholder="0"
                      autoFocus={i === 0}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <TextField
          label="Motivo"
          description="Por ejemplo: el cliente se arrepintió."
          value={reason}
          onChange={(v) => { setReason(v); setError(undefined); }}
          maxLength={REASON_MAX}
          autoFocus={mode === 'cancelar'}
        />
        {invalid ? <p className="notice" role="alert">Escribe cantidades válidas: piezas enteras o kilos con hasta tres decimales.</p> : null}
        {sale.refundedCents > 0 ? <p className="muted">Ya se regresó {formatMXN(sale.refundedCents)} de esta venta.</p> : null}
        {error ? <p className="notice" role="alert">{error}</p> : null}
      </div>
    </AppDialog>
  );
}
