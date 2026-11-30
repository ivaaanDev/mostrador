// Bitácora «Escaneado y no cobrado»: `buildBitacoraReport` de @pos/core sobre `ticket_events` de la nube.

import { useState } from 'react';
import { businessDate } from '@pos/core';
import { loadBitacora } from '../data/bitacora';
import { money, qtyLabel, timeLabel } from '../data/format';
import { DayPicker, Notice, Row } from '../components/Bits';
import type { ScreenCtx } from '../lib/context';
import { useLive } from '../lib/live';

const KIND: Record<string, string> = { borrado: 'Renglón borrado', cantidad: 'Cantidad quitada', ticket_eliminado: 'Ticket eliminado' };

export function Bitacora({ source }: ScreenCtx) {
  const today = businessDate();
  const [date, setDate] = useState(today);
  const report = useLive(source, () => loadBitacora(source, date, Date.now()), { tables: [], fallbackMs: 30_000, key: date });
  const r = report.data;

  return (
    <>
      <section className="m-card">
        <h2>Escaneado y no cobrado</h2>
        <DayPicker date={date} today={today} onChange={setDate} />
        <Notice error={report.error} />
        {report.loading ? <p className="m-muted">Cargando…</p> : null}
        {r ? (
          <>
            <Row label={`Total no cobrado (${r.dayTotal.count})`} value={money(r.dayTotal.amountCents)} strong />
            {r.totalsByOperator.map((t) => <Row key={t.operatorId} label={`${t.operatorName} (${t.count})`} value={money(t.amountCents)} />)}
            {r.rows.length === 0 ? <p className="m-muted">No hay nada sin cobrar este día.</p> : null}
            <ul className="m-list">
              {r.rows.map((row) => (
                <li key={row.id}>
                  <div className="m-kv"><span>{row.description}</span><span>{money(row.amountCents)}</span></div>
                  <p className="m-muted">
                    {timeLabel(row.at)} · {row.operatorName} · {row.ticketLabel} · {qtyLabel(row.unit, row.qty)} · {KIND[row.kind] ?? row.kind}
                  </p>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>

      {r ? (
        <>
          <section className="m-card">
            <h2>Códigos no encontrados</h2>
            <Row label="Veces" value={r.notFound.count} />
            <ul className="m-list">
              {r.notFound.items.map((n) => <li key={n.id} className="m-muted">{timeLabel(n.at)} · {n.operatorName} · {n.code}</li>)}
            </ul>
          </section>
          {date === today ? (
            <section className="m-card">
              <h2>Tickets abiertos ahora</h2>
              {r.openTickets.length === 0 ? <p className="m-muted">No hay tickets abiertos.</p> : null}
              <ul className="m-list">
                {r.openTickets.map((t) => (
                  <li key={t.ticketId}>
                    <div className="m-kv"><span>{t.operatorName} · {timeLabel(t.startedAt)}</span><span>{money(t.totalCents)}</span></div>
                    <p className="m-muted">{t.lines.length} {t.lines.length === 1 ? 'renglón' : 'renglones'}</p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section className="m-card">
            <h2>Cambios a mayoreo</h2>
            <Row label={`Cambios (${r.wholesale.count})`} value={money(r.wholesale.diffCents)} strong />
            <ul className="m-list">
              {r.wholesale.changes.map((c) => (
                <li key={c.id}>
                  <div className="m-kv"><span>{c.description}</span><span>{money(c.diffCents)}</span></div>
                  <p className="m-muted">{timeLabel(c.at)} · {c.operatorName} · {c.ticketLabel} · {money(c.previousCents)} → {money(c.newCents)}</p>
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}
    </>
  );
}
