// Caja y corte (D1). La ventana solo pinta: main calcula todo con `cash.cut`, `cash.close` y `cash.history`.
//
// - Con `caja.corte` se ve el efectivo y se cierra. Ganancia, ventas sin costo y ventas por departamento llegan
//   solo si el usuario tiene `reportes.ver` (main manda `null` y aquí esas secciones no se pintan).
// - Cerrar tiene dos pasos: «Revisar» (main calcula la diferencia con lo contado, sin escribir) y «Cerrar corte».
//   Al cerrar, `cash.changed` hace que la app pida «¿Efectivo inicial en caja?».
// - Cortes anteriores: solo lectura, de la foto que se guardó al cerrar.

import { useCallback, useEffect, useState } from 'react';
import { can, formatMXN, parsePesos, type CashCut, type CashCutView } from '@pos/core';
import type { ClosedCashDetail, ClosedCashSummary, CurrentOperator } from '@pos/contracts';
import { Button, TextField } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';
import { useToast } from '../lib/toast';
import { MovimientoDialog } from './MovimientoDialog';

const time = (iso: string) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' });
const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('es-MX', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' });
const day = (businessDate: string) => businessDate.split('-').reverse().join('/');

/** «Cuadra», «Faltan $20.00» o «Sobran $5.00». La diferencia ya viene calculada por main (contado − esperado). */
const differenceText = (differenceCents: number) =>
  differenceCents === 0 ? 'Cuadra' : differenceCents < 0 ? `Faltan ${formatMXN(-differenceCents)}` : `Sobran ${formatMXN(differenceCents)}`;

function CutDetails({ cut }: { cut: CashCut }) {
  return (
    <>
      <table className="products-table" aria-label="Efectivo en caja">
        <tbody>
          <tr><th scope="row">Efectivo inicial</th><td className="num" data-testid="cut-opening">{formatMXN(cut.openingCents)}</td></tr>
          <tr><th scope="row">Entradas</th><td className="num" data-testid="cut-inflows">{formatMXN(cut.inflowsCents)}</td></tr>
          <tr>
            <th scope="row">Ventas en efectivo ({cut.salesCount})</th>
            <td className="num" data-testid="cut-sales">{formatMXN(cut.cashSalesCents)}</td>
          </tr>
          {cut.refundsCents > 0 || cut.refundsCount > 0 ? (
            <tr>
              <th scope="row">Cancelaciones y devoluciones ({cut.refundsCount})</th>
              <td className="num" data-testid="cut-refunds">−{formatMXN(cut.refundsCents)}</td>
            </tr>
          ) : null}
          {cut.roundingCents !== 0 ? <tr><th scope="row">Redondeo incluido en ventas</th><td className="num">{formatMXN(cut.roundingCents)}</td></tr> : null}
          <tr><th scope="row">Salidas</th><td className="num" data-testid="cut-outflows">{formatMXN(cut.outflowsCents)}</td></tr>
          <tr><th scope="row"><strong>Efectivo esperado en caja</strong></th><td className="num"><strong data-testid="cut-expected">{formatMXN(cut.expectedCents)}</strong></td></tr>
        </tbody>
      </table>

      <section aria-label="Entradas y salidas" className="bitacora-section">
        <h2>Entradas y salidas</h2>
        <table className="products-table" aria-label="Entradas y salidas de efectivo">
          <thead>
            <tr><th>Hora</th><th>Usuario</th><th>Tipo</th><th>Motivo</th><th className="num">Monto</th></tr>
          </thead>
          <tbody>
            {cut.movements.map((m) => (
              <tr key={m.id}>
                <td>{time(m.createdAt)}</td>
                <td>{m.operatorName}</td>
                <td>{m.type === 'entrada' ? 'Entrada' : 'Salida'}</td>
                <td>{m.reason}</td>
                <td className="num">{m.type === 'entrada' ? '' : '−'}{formatMXN(m.amountCents)}</td>
              </tr>
            ))}
            {cut.movements.length === 0 ? <tr><td colSpan={5} className="muted">No hay entradas ni salidas.</td></tr> : null}
          </tbody>
        </table>
      </section>

      {cut.departments !== null ? (
        <section aria-label="Ventas por departamento" className="bitacora-section">
          <h2>Ventas por departamento</h2>
          <table className="products-table" aria-label="Ventas por departamento">
            <thead><tr><th>Departamento</th><th className="num">Ventas</th></tr></thead>
            <tbody>
              {cut.departments.map((d) => (
                <tr key={d.departmentId ?? 'comunes'}><td>{d.name}</td><td className="num">{formatMXN(d.amountCents)}</td></tr>
              ))}
              {cut.departments.length === 0 ? <tr><td colSpan={2} className="muted">Todavía no hay ventas.</td></tr> : null}
            </tbody>
          </table>
          {cut.profitCents !== null ? (
            <p className="bitacora-total">Ganancia: <strong data-testid="cut-profit">{formatMXN(cut.profitCents)}</strong></p>
          ) : null}
          {cut.salesWithoutCostCents !== null ? (
            <p className="muted">Ventas sin costo registrado: <strong data-testid="cut-no-cost">{formatMXN(cut.salesWithoutCostCents)}</strong>. No entran en la ganancia.</p>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

export function Caja({ operator }: { operator: CurrentOperator }) {
  const toast = useToast();
  const [view, setView] = useState<CashCutView | null>(null);
  const [movement, setMovement] = useState<'entrada' | 'salida' | null>(null);
  const [countedText, setCountedText] = useState('');
  const [review, setReview] = useState<CashCutView | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<ClosedCashSummary[]>([]);
  const [detail, setDetail] = useState<ClosedCashDetail | null>(null);

  const fail = useCallback((err: unknown) => toast.show(errorMessage(err), 'error'), [toast]);
  const reload = useCallback(() => {
    call('cash.cut', {}).then(setView).catch(fail);
    call('cash.history', { limit: 60 }).then(setHistory).catch(fail);
  }, [fail]);
  useEffect(reload, [reload]);

  const counted = parsePesos(countedText);
  const countedValid = counted !== null && counted <= 10_000_000;

  const doReview = () => {
    if (!countedValid || counted === null) { toast.show('Escribe el efectivo que contaste, por ejemplo 1250.50.', 'error'); return; }
    call('cash.cut', { countedCents: counted }).then(setReview).catch(fail);
  };

  const close = (print: boolean) => {
    if (!countedValid || counted === null || busy) return;
    setBusy(true);
    call('cash.close', { countedCents: counted, print })
      .then((r) => {
        toast.show(`Caja cerrada. ${differenceText(r.differenceCents)}.`);
        if (r.printWarning) toast.show(r.printWarning, 'error');
        // El evento cash.changed ya cambió de pantalla.
      })
      .catch((err: unknown) => { setBusy(false); fail(err); });
  };

  const printCut = () => {
    call('cash.printCut').then((r) => { if (r.printWarning) toast.show(r.printWarning, 'error'); }).catch(fail);
  };
  const showDetail = (id: string) => { call('cash.historyDetail', { sessionId: id }).then(setDetail).catch(fail); };
  const reprint = (id: string) => {
    call('cash.reprint', { sessionId: id }).then((r) => { if (r.printWarning) toast.show(r.printWarning, 'error'); }).catch(fail);
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Caja y corte</h1>
        <p className="muted">Lo que debe haber en el cajón ahora. Puedes consultarlo sin cerrar la caja.</p>
      </header>

      {view ? (
        <>
          <div className="actions">
            {can(operator, 'caja.entrada') ? <Button onPress={() => setMovement('entrada')}>Entrada de efectivo</Button> : null}
            {can(operator, 'caja.salida') ? <Button onPress={() => setMovement('salida')}>Salida de efectivo</Button> : null}
            <Button onPress={printCut}>Imprimir corte</Button>
          </div>

          <CutDetails cut={view.cut} />

          <section aria-label="Cerrar corte" className="bitacora-section">
            <h2>Cerrar corte</h2>
            <TextField
              label="Efectivo contado"
              description="Cuenta el dinero del cajón y escríbelo en pesos."
              inputMode="decimal"
              placeholder="$0.00"
              value={countedText}
              onChange={(v) => { setCountedText(v); setReview(null); }}
            />
            <div className="actions">
              <Button onPress={doReview}>Revisar</Button>
            </div>
            {review ? (
              <div role="status" aria-label="Revisión del corte" className="notice">
                <p>Esperado: <strong>{formatMXN(review.cut.expectedCents)}</strong> · Contado: <strong data-testid="cut-counted">{formatMXN(review.countedCents ?? 0)}</strong></p>
                <p>Diferencia: <strong data-testid="cut-difference">{differenceText(review.differenceCents ?? 0)}</strong></p>
                {review.openTickets > 0 ? (
                  <p data-testid="cut-open-tickets">
                    Hay {review.openTickets} {review.openTickets === 1 ? 'ticket abierto' : 'tickets abiertos'}. Se quedan para la siguiente caja.
                  </p>
                ) : null}
                <div className="actions">
                  <Button variant="primary" isDisabled={busy} onPress={() => close(false)}>Cerrar corte</Button>
                  <Button isDisabled={busy} onPress={() => close(true)}>Cerrar e imprimir</Button>
                </div>
              </div>
            ) : null}
          </section>
        </>
      ) : <p className="muted">Cargando el corte…</p>}

      <section aria-label="Cortes anteriores" className="bitacora-section">
        <h2>Cortes anteriores</h2>
        <table className="products-table" aria-label="Cortes anteriores">
          <thead>
            <tr><th>Día</th><th>Abrió</th><th>Cerró</th><th className="num">Esperado</th><th className="num">Contado</th><th>Diferencia</th><th /></tr>
          </thead>
          <tbody>
            {history.map((h) => (
              <tr key={h.id}>
                <td>{day(h.businessDate)} {dateTime(h.closedAt)}</td>
                <td>{h.openedByName}</td>
                <td>{h.closedByName}</td>
                <td className="num">{formatMXN(h.expectedCents)}</td>
                <td className="num">{formatMXN(h.countedCents)}</td>
                <td>{differenceText(h.differenceCents)}</td>
                <td><Button onPress={() => showDetail(h.id)}>Ver</Button></td>
              </tr>
            ))}
            {history.length === 0 ? <tr><td colSpan={7} className="muted">Todavía no hay cortes cerrados.</td></tr> : null}
          </tbody>
        </table>

        {detail ? (
          <article aria-label="Detalle del corte" className="bitacora-open">
            <header>
              <strong>Corte del {day(detail.businessDate)}</strong> · abrió {detail.openedByName} · cerró {detail.closedByName} · {differenceText(detail.differenceCents)}
              {detail.openTickets > 0 ? ` · quedaron ${detail.openTickets} ${detail.openTickets === 1 ? 'ticket abierto' : 'tickets abiertos'}` : ''}
            </header>
            <CutDetails cut={detail.cut} />
            <div className="actions">
              <Button onPress={() => reprint(detail.id)}>Reimprimir</Button>
              <Button variant="ghost" onPress={() => setDetail(null)}>Cerrar detalle</Button>
            </div>
          </article>
        ) : null}
      </section>

      {movement ? (
        <MovimientoDialog
          type={movement}
          onClose={() => setMovement(null)}
          onDone={(r) => {
            setMovement(null);
            setReview(null);
            toast.show(`${r.movement.type === 'entrada' ? 'Entrada' : 'Salida'} registrada: ${formatMXN(r.movement.amountCents)}.`);
            reload();
          }}
        />
      ) : null}
    </div>
  );
}
