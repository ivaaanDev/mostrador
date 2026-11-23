// Ventas del día (D2, con `venta.verDelDia`). La ventana solo pinta: main calcula estados e importes.
// Buscar por folio, ver el detalle, reimprimir, devolver (`venta.devolucion`) y cancelar (`venta.cancelar`).

import { useCallback, useEffect, useState } from 'react';
import { businessDate, can, formatMXN, formatQty } from '@pos/core';
import type { CurrentOperator, SaleDetail, SaleListItem, SaleStatusView } from '@pos/contracts';
import { Button } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';
import { useToast } from '../lib/toast';
import { ReembolsoDialog } from './ReembolsoDialog';

const STATUS_LABEL: Record<SaleStatusView, string> = { cobrada: 'Cobrada', cancelada: 'Cancelada', devuelta: 'Devuelta' };
const time = (iso: string) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' });
const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('es-MX', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' });

export function Ventas({ operator }: { operator: CurrentOperator }) {
  const toast = useToast();
  const [date, setDate] = useState(() => businessDate());
  const [folioText, setFolioText] = useState('');
  const [folio, setFolio] = useState<number | undefined>();
  const [items, setItems] = useState<SaleListItem[] | null>(null);
  const [detail, setDetail] = useState<SaleDetail | null>(null);
  const [dialog, setDialog] = useState<'devolver' | 'cancelar' | null>(null);

  const fail = useCallback((err: unknown) => toast.show(errorMessage(err), 'error'), [toast]);
  const reload = useCallback(() => {
    call('sales.list', folio === undefined ? { date } : { folio }).then(setItems).catch(fail);
  }, [date, folio, fail]);
  useEffect(reload, [reload]);

  const open = (id: string) => { call('sales.detail', { saleId: id }).then(setDetail).catch(fail); };
  const search = () => {
    const text = folioText.trim();
    if (text === '') { setFolio(undefined); return; }
    if (!/^\d+$/.test(text) || Number(text) < 1) { toast.show('Escribe un folio válido, por ejemplo 12.', 'error'); return; }
    setFolio(Number(text));
    setDetail(null);
  };

  const reprint = (id: string) => {
    call('sales.reprint', { saleId: id })
      .then((r) => toast.show(r.printWarning ?? 'Ticket enviado a la impresora.', r.printWarning ? 'error' : undefined))
      .catch(fail);
  };

  const canReturn = detail !== null && can(operator, 'venta.devolucion') && detail.status === 'cobrada' && detail.lines.some((l) => l.remainingQty > 0);
  const canCancel = detail !== null && can(operator, 'venta.cancelar') && detail.status === 'cobrada';

  return (
    <div className="page">
      <header className="page-head">
        <h1>Ventas del día</h1>
        <p className="muted">Busca una venta por folio, mira su detalle, reimprímela, devuelve artículos o cancélala.</p>
      </header>

      <div className="actions">
        <label className="pos-field">
          <span className="pos-label">Día</span>
          <input
            className="pos-input" type="date" value={date} max={businessDate()} disabled={folio !== undefined}
            onChange={(e) => { if (e.target.value) { setDate(e.target.value); setDetail(null); } }}
          />
        </label>
        <label className="pos-field">
          <span className="pos-label">Folio</span>
          <input
            className="pos-input" inputMode="numeric" value={folioText} placeholder="Todos los del día"
            onChange={(e) => setFolioText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } }}
          />
        </label>
        <Button onPress={search}>Buscar</Button>
        {folio !== undefined ? <Button onPress={() => { setFolio(undefined); setFolioText(''); setDetail(null); }}>Ver todo el día</Button> : null}
      </div>

      <table className="products-table" aria-label="Ventas">
        <thead>
          <tr><th>Folio</th><th>Hora</th><th>Usuario</th><th className="num">Total</th><th>Estado</th><th className="num">Reembolsado</th><th /></tr>
        </thead>
        <tbody>
          {(items ?? []).map((s) => (
            <tr key={s.id} data-testid="sale-row" aria-selected={detail?.id === s.id}>
              <td data-testid="sale-folio">{s.folio}</td>
              <td>{time(s.createdAt)}</td>
              <td>{s.operatorName}</td>
              <td className="num">{formatMXN(s.totalCents + s.roundingCents)}</td>
              <td data-testid="sale-status">{STATUS_LABEL[s.status]}</td>
              <td className="num" data-testid="sale-refunded">{s.refundedCents > 0 ? formatMXN(s.refundedCents) : ''}</td>
              <td><Button onPress={() => open(s.id)}>{`Ver venta ${s.folio}`}</Button></td>
            </tr>
          ))}
          {items !== null && items.length === 0 ? <tr><td colSpan={7} className="muted">No hay ventas.</td></tr> : null}
        </tbody>
      </table>

      {detail ? (
        <section aria-label="Detalle de la venta" className="bitacora-section" data-testid="sale-detail">
          <h2>Venta {detail.folio} · {STATUS_LABEL[detail.status]}</h2>
          <p className="muted">
            {dateTime(detail.createdAt)} · {detail.operatorName} · total <strong>{formatMXN(detail.totalCents + detail.roundingCents)}</strong>
            {' '}· pagó con {formatMXN(detail.paidCents)} · cambio {formatMXN(detail.changeCents)}
            {detail.notes ? ` · Notas: ${detail.notes}` : ''}
          </p>
          {detail.status === 'cancelada' ? (
            <p className="notice">Cancelada por {detail.cancelledByName} el {detail.cancelledAt ? dateTime(detail.cancelledAt) : ''}: {detail.cancelReason}</p>
          ) : null}
          <table className="products-table" aria-label="Renglones de la venta">
            <thead>
              <tr><th>Producto</th><th className="num">Cantidad</th><th className="num">Precio</th><th className="num">Importe</th><th className="num">Devuelto</th></tr>
            </thead>
            <tbody>
              {detail.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.description}</td>
                  <td className="num">{formatQty(l.unit === 'granel' ? 'kg' : 'pz', l.qty)}</td>
                  <td className="num">{formatMXN(l.unitPriceCents)}</td>
                  <td className="num">{formatMXN(l.amountCents)}</td>
                  <td className="num">{l.returnedQty > 0 ? `${formatQty(l.unit === 'granel' ? 'kg' : 'pz', l.returnedQty)} · ${formatMXN(l.returnedCents)}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {detail.refunds.length > 0 ? (
            <>
              <h3>Reembolsos</h3>
              <table className="products-table" aria-label="Reembolsos de la venta">
                <thead><tr><th>Fecha</th><th>Usuario</th><th>Tipo</th><th>Motivo</th><th className="num">Importe</th></tr></thead>
                <tbody>
                  {detail.refunds.map((r) => (
                    <tr key={r.id}>
                      <td>{dateTime(r.createdAt)}</td>
                      <td>{r.operatorName}</td>
                      <td>{r.kind === 'cancelacion' ? 'Cancelación' : 'Devolución'}</td>
                      <td>{r.reason}</td>
                      <td className="num">{formatMXN(r.amountCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : null}

          <div className="actions">
            <Button onPress={() => reprint(detail.id)}>Reimprimir</Button>
            {canReturn ? <Button onPress={() => setDialog('devolver')}>Devolver artículos</Button> : null}
            {canCancel ? <Button variant="danger" onPress={() => setDialog('cancelar')}>Cancelar venta</Button> : null}
          </div>
        </section>
      ) : null}

      {dialog && detail ? (
        <ReembolsoDialog
          mode={dialog}
          sale={detail}
          onClose={() => setDialog(null)}
          onDone={(result) => {
            setDialog(null);
            setDetail(result.sale);
            reload();
            toast.show(dialog === 'cancelar' ? 'Venta cancelada.' : 'Devolución registrada.');
          }}
        />
      ) : null}
    </div>
  );
}
