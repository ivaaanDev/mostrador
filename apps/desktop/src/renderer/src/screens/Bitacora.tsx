// «Escaneado y no cobrado» (solo con `reportes.bitacora`). La ventana solo pinta: main calcula todo con `bitacora.report`.

import { useEffect, useState } from 'react';
import { businessDate, formatMXN, formatQty, type BitacoraReport, type UnpaidKind } from '@pos/core';
import type { UserSummary } from '@pos/contracts';
import { call, errorMessage } from '../lib/ipc';
import { useToast } from '../lib/toast';

const KIND_LABEL: Record<UnpaidKind, string> = {
  borrado: 'Renglón borrado',
  cantidad: 'Cantidad restada',
  ticket_eliminado: 'Ticket eliminado',
};

const time = (iso: string) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' });
const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('es-MX', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' });
const signed = (cents: number) => `${cents > 0 ? '+' : ''}${formatMXN(cents)}`;

export function Bitacora() {
  const toast = useToast();
  const [date, setDate] = useState(() => businessDate());
  const [operatorId, setOperatorId] = useState<string | null>(null);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [report, setReport] = useState<BitacoraReport | null>(null);

  // Quien no puede ver usuarios (users.list pide admin.usuarios) filtra con los nombres que trae el reporte.
  useEffect(() => { call('users.list').then(setUsers).catch(() => setUsers([])); }, []);

  useEffect(() => {
    let current = true;
    call('bitacora.report', { date, operatorId })
      .then((r) => { if (current) setReport(r); })
      .catch((err: unknown) => toast.show(errorMessage(err), 'error'));
    return () => { current = false; };
  }, [date, operatorId, toast]);

  const fallbackUsers = report ? report.totalsByOperator.map((t) => ({ id: t.operatorId, name: t.operatorName })) : [];
  const choices = users.length > 0 ? users.map((u) => ({ id: u.id, name: u.name })) : fallbackUsers;

  return (
    <div className="page">
      <header className="page-head">
        <h1>Escaneado y no cobrado</h1>
        <p className="muted">Lo que se agregó a un ticket y no se cobró, por día y por usuario.</p>
      </header>

      <div className="actions">
        <label className="pos-field">
          <span className="pos-label">Día</span>
          <input className="pos-input" type="date" value={date} max={businessDate()} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </label>
        <label className="pos-field">
          <span className="pos-label">Usuario</span>
          <select className="pos-input" value={operatorId ?? ''} onChange={(e) => setOperatorId(e.target.value || null)}>
            <option value="">Todos</option>
            {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      </div>

      {report ? (
        <>
          <section aria-label="No cobrado" className="bitacora-section">
            <h2>No cobrado</h2>
            <p className="bitacora-total" data-testid="bitacora-day-total">
              Total del día: <strong>{formatMXN(report.dayTotal.amountCents)}</strong> ({report.dayTotal.count} {report.dayTotal.count === 1 ? 'movimiento' : 'movimientos'})
            </p>
            {report.totalsByOperator.length > 0 ? (
              <ul className="chips" aria-label="Total por usuario">
                {report.totalsByOperator.map((t) => (
                  <li key={t.operatorId} className="badge">{t.operatorName}: {formatMXN(t.amountCents)} ({t.count})</li>
                ))}
              </ul>
            ) : null}
            <table className="products-table" aria-label="No cobrado">
              <thead>
                <tr><th>Hora</th><th>Usuario</th><th>Ticket</th><th>Producto</th><th className="num">Cantidad</th><th className="num">Importe</th><th>Tipo</th></tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.id}>
                    <td>{time(r.at)}</td>
                    <td>{r.operatorName}</td>
                    <td>{r.ticketLabel}</td>
                    <td>{r.description}</td>
                    <td className="num">{formatQty(r.unit === 'granel' ? 'kg' : 'pz', r.qty)}</td>
                    <td className="num">{formatMXN(r.amountCents)}</td>
                    <td>{KIND_LABEL[r.kind]}</td>
                  </tr>
                ))}
                {report.rows.length === 0 ? <tr><td colSpan={7} className="muted">Nada sin cobrar este día.</td></tr> : null}
              </tbody>
            </table>
          </section>

          <section aria-label="Códigos no encontrados" className="bitacora-section">
            <h2>Códigos no encontrados</h2>
            <p data-testid="bitacora-not-found">{report.notFound.count} {report.notFound.count === 1 ? 'código' : 'códigos'}</p>
            {report.notFound.items.length > 0 ? (
              <ul className="chips">
                {report.notFound.items.map((i) => <li key={i.id} className="badge">{time(i.at)} · {i.operatorName} · {i.code}</li>)}
              </ul>
            ) : null}
          </section>

          {report.date === businessDate() ? (
            <section aria-label="Tickets abiertos ahora" className="bitacora-section">
              <h2>Tickets abiertos ahora</h2>
              <p className="muted">No cuentan en el total de «No cobrado».</p>
              {report.openTickets.length === 0 ? <p className="muted">No hay tickets abiertos.</p> : null}
              {report.openTickets.map((t) => (
                <article key={t.ticketId} className="bitacora-open">
                  <header>
                    <strong>Ticket {t.shortId}</strong> · empezó {dateTime(t.startedAt)} · {t.operatorName} · total actual <strong>{formatMXN(t.totalCents)}</strong>
                  </header>
                  <ul>
                    {t.lines.map((l) => (
                      <li key={l.lineId}>{l.description} · {formatQty(l.unit === 'granel' ? 'kg' : 'pz', l.qty)} · {formatMXN(l.amountCents)}</li>
                    ))}
                  </ul>
                </article>
              ))}
            </section>
          ) : null}

          <section aria-label="Cambios a mayoreo" className="bitacora-section">
            <h2>Cambios a mayoreo</h2>
            <p className="bitacora-total" data-testid="bitacora-wholesale-total">
              Total de diferencias: <strong>{signed(report.wholesale.diffCents)}</strong> ({report.wholesale.count}). Aparte del total de «No cobrado».
            </p>
            <table className="products-table" aria-label="Cambios a mayoreo">
              <thead>
                <tr><th>Hora</th><th>Usuario</th><th>Producto</th><th className="num">Precio anterior</th><th className="num">Precio nuevo</th><th className="num">Diferencia</th></tr>
              </thead>
              <tbody>
                {report.wholesale.changes.map((c) => (
                  <tr key={c.id}>
                    <td>{time(c.at)}</td>
                    <td>{c.operatorName}</td>
                    <td>{c.description}</td>
                    <td className="num">{formatMXN(c.previousCents)}</td>
                    <td className="num">{formatMXN(c.newCents)}</td>
                    <td className="num">{signed(c.diffCents)}</td>
                  </tr>
                ))}
                {report.wholesale.changes.length === 0 ? <tr><td colSpan={6} className="muted">Sin cambios a mayoreo este día.</td></tr> : null}
              </tbody>
            </table>
          </section>
        </>
      ) : null}
    </div>
  );
}
