// Hoy: ventas del día de negocio, reembolsos y estado de la caja.

import { canSeeSales } from '../data/permissions';
import { cashLinkStatus } from '../data/device';
import { money } from '../data/format';
import { loadToday } from '../data/sales';
import { Notice, Row } from '../components/Bits';
import type { ScreenCtx } from '../lib/context';
import { useLive } from '../lib/live';

export function Hoy({ source, profile, lastSeenAt, now }: ScreenCtx) {
  const sees = canSeeSales(profile);
  const today = useLive(source, () => (sees ? loadToday(source, Date.now()) : Promise.resolve(null)), { tables: ['sales'], key: String(sees) });
  const link = cashLinkStatus(lastSeenAt, now);
  const t = today.data;

  return (
    <>
      <section className="m-card">
        <h2>Caja</h2>
        <p className={link.connected ? 'm-ok' : 'm-error'}>{link.label}</p>
      </section>
      {sees ? (
        <section className="m-card">
          <h2>Vendido hoy</h2>
          <Notice error={today.error} />
          {t ? (
            <>
              <p className="m-big">{money(t.netCents)}</p>
              <Row label="Ventas" value={`${t.salesCount} · ${money(t.salesCents)}`} />
              <Row label="Reembolsos" value={`${t.refundsCount} · ${money(t.refundsCents)}`} />
              <Row label="Neto" value={money(t.netCents)} strong />
            </>
          ) : today.loading ? <p className="m-muted">Cargando…</p> : null}
        </section>
      ) : (
        <section className="m-card"><p className="m-muted">Tu usuario no ve las ventas.</p></section>
      )}
    </>
  );
}
