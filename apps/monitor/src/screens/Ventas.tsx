// Ventas del día: lista y detalle. El costo de los renglones llega en null si no hay `reportes.ver` (la nube lo quita).

import { useState } from 'react';
import { businessDate } from '@pos/core';
import { Button, TextField } from '@pos/ui';
import { dateTimeLabel, money, qtyLabel, timeLabel } from '../data/format';
import { canSeeReports } from '../data/permissions';
import { loadSaleDetail, loadSales, type SaleStatusView } from '../data/sales';
import { DayPicker, Notice, Row } from '../components/Bits';
import type { ScreenCtx } from '../lib/context';
import { useLive } from '../lib/live';

const STATUS: Record<SaleStatusView, string> = { cobrada: 'Cobrada', cancelada: 'Cancelada', devuelta: 'Devuelta' };

export function Ventas({ source, profile }: ScreenCtx) {
  const today = businessDate();
  const [date, setDate] = useState(today);
  const [folioText, setFolioText] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const folio = /^\d+$/u.test(folioText.trim()) ? Number(folioText.trim()) : null;

  const list = useLive(source, () => loadSales(source, { date, folio }), { tables: ['sales'], key: `${date}|${folio ?? ''}` });
  const detail = useLive(source, () => (openId ? loadSaleDetail(source, openId) : Promise.resolve(null)), { tables: ['sales'], key: openId ?? '' });
  const sees = canSeeReports(profile);

  if (openId) {
    const d = detail.data;
    return (
      <section className="m-card">
        <Button variant="secondary" onPress={() => setOpenId(null)}>‹ Volver</Button>
        <Notice error={detail.error} />
        {d ? (
          <>
            <h2>Venta {d.sale.folio} · {STATUS[d.sale.status]}</h2>
            <p className="m-muted">{dateTimeLabel(d.sale.createdAt)} · {d.sale.operatorName}</p>
            <ul className="m-list">
              {d.lines.map((l) => (
                <li key={l.id}>
                  <div className="m-kv"><span>{l.description}</span><span>{money(l.amount_cents)}</span></div>
                  <p className="m-muted">
                    {qtyLabel(l.unit, l.qty)} × {money(l.unit_price_cents)}{l.price_mode === 'mayoreo' ? ' (mayoreo)' : ''}
                    {sees && l.cost_total_cents !== null ? ` · costo ${money(l.cost_total_cents)}` : ''}
                  </p>
                </li>
              ))}
            </ul>
            {d.roundingCents !== 0 ? <Row label="Redondeo" value={money(d.roundingCents)} /> : null}
            <Row label="Total" value={money(d.sale.totalCents)} strong />
            <Row label="Pagó con" value={money(d.paidCents)} />
            <Row label="Cambio" value={money(d.changeCents)} />
            {d.notes ? <p className="m-muted">Nota: {d.notes}</p> : null}
            {d.cancelReason ? <p className="m-error">Cancelada: {d.cancelReason}</p> : null}
            {d.refunds.map((r) => (
              <p key={r.id} className="m-muted">
                {r.kind === 'cancelacion' ? 'Cancelación' : 'Devolución'} {money(r.amountCents)} · {timeLabel(r.createdAt)} · {r.reason}
              </p>
            ))}
          </>
        ) : detail.loading ? <p className="m-muted">Cargando…</p> : null}
      </section>
    );
  }

  return (
    <section className="m-card">
      <h2>Ventas del día</h2>
      <DayPicker date={date} today={today} onChange={setDate} />
      <TextField label="Buscar por folio" value={folioText} onChange={setFolioText} inputMode="numeric" />
      <Notice error={list.error} />
      {list.data && list.data.length === 0 ? <p className="m-muted">No hay ventas.</p> : null}
      <ul className="m-list">
        {(list.data ?? []).map((s) => (
          <li key={s.id}>
            <button type="button" className="m-item" onClick={() => setOpenId(s.id)}>
              <span>#{s.folio} · {timeLabel(s.createdAt)}</span>
              <span>{money(s.totalCents)}</span>
              <span className="m-muted">{s.operatorName}</span>
              <span className={s.status === 'cobrada' ? 'm-muted' : 'm-error'}>{STATUS[s.status]}</span>
            </button>
          </li>
        ))}
      </ul>
      {list.loading ? <p className="m-muted">Cargando…</p> : null}
    </section>
  );
}
