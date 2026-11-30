// Corte de la caja abierta (calculado con buildCashCut sobre los datos de la nube) y cortes anteriores.
// «Cerrar corte» va en dos pasos y manda `caja.cerrar` con el `cashSessionId` que se está viendo:
// si la caja ya cambió, la PC lo rechaza.

import { useState } from 'react';
import { cashDifference, parsePesos, type CashCut } from '@pos/core';
import { Button, TextField } from '@pos/ui';
import { CommandLine } from '../components/CommandLine';
import { Notice, Row } from '../components/Bits';
import { SendButton } from '../components/SendButton';
import { CommandSendError, sendCommand } from '../data/commands';
import { loadHistory, loadOpenCut, type ClosedCutView } from '../data/corte';
import { dateTimeLabel, dayLabel, money, timeLabel } from '../data/format';
import { canSeeReports } from '../data/permissions';
import type { CommandRow } from '../data/types';
import type { ScreenCtx } from '../lib/context';
import { useLive } from '../lib/live';

function CutRows({ cut }: { readonly cut: CashCut }) {
  return (
    <>
      <Row label="Efectivo inicial" value={money(cut.openingCents)} />
      <Row label="Entradas" value={money(cut.inflowsCents)} />
      <Row label={`Ventas (${cut.salesCount})`} value={money(cut.cashSalesCents)} />
      <Row label={`Cancelaciones y devoluciones (${cut.refundsCount})`} value={money(-cut.refundsCents)} />
      <Row label="Salidas" value={money(-cut.outflowsCents)} />
      <Row label="Efectivo esperado" value={money(cut.expectedCents)} strong />
      {cut.profitCents !== null ? <Row label="Ganancia" value={money(cut.profitCents)} /> : null}
      {cut.salesWithoutCostCents !== null && cut.salesWithoutCostCents > 0 ? <Row label="Ventas sin costo registrado" value={money(cut.salesWithoutCostCents)} /> : null}
      {cut.departments && cut.departments.length > 0 ? (
        <>
          <h3>Por departamento</h3>
          {cut.departments.map((d) => <Row key={d.departmentId ?? 'comunes'} label={d.name} value={money(d.amountCents)} />)}
        </>
      ) : null}
      {cut.movements.length > 0 ? (
        <>
          <h3>Movimientos</h3>
          {cut.movements.map((m) => (
            <Row key={m.id} label={`${timeLabel(m.createdAt)} · ${m.type === 'entrada' ? 'Entrada' : 'Salida'} · ${m.reason}`} value={money(m.type === 'entrada' ? m.amountCents : -m.amountCents)} />
          ))}
        </>
      ) : null}
    </>
  );
}

function History({ item }: { readonly item: ClosedCutView }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button type="button" className="m-item" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{dayLabel(item.businessDate)} · cerró {dateTimeLabel(item.closedAt)}</span>
        <span>{item.countedCents === null ? '' : money(item.countedCents)}</span>
        <span className={item.differenceCents ? 'm-error' : 'm-muted'}>
          {item.differenceCents === null ? '' : item.differenceCents === 0 ? 'Sin diferencia' : `Diferencia ${money(item.differenceCents)}`}
        </span>
      </button>
      {open && item.cut ? <div className="m-detail"><CutRows cut={item.cut} /></div> : null}
    </li>
  );
}

export function Corte({ source, profile, lastSeenAt, online, now }: ScreenCtx) {
  const sees = canSeeReports(profile);
  const cut = useLive(source, () => loadOpenCut(source, sees), { tables: ['sales'], key: String(sees) });
  const history = useLive(source, () => loadHistory(source, sees), { fallbackMs: 60_000, key: String(sees) });
  const [step, setStep] = useState<'idle' | 'count' | 'review'>('idle');
  const [counted, setCounted] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const [sentRow, setSentRow] = useState<CommandRow | null>(null);
  const cmd = useLive(source, () => (sentId ? source.commandRow(sentId) : Promise.resolve(null)), { tables: ['store_commands'], fallbackMs: 10_000, key: sentId ?? '' });
  const shown = cmd.data ?? sentRow;

  const view = cut.data;
  const countedCents = parsePesos(counted);

  const close = async () => {
    if (!view || countedCents === null) return;
    setBusy(true);
    setError(null);
    try {
      const row = await sendCommand(source, 'caja.cerrar', { cashSessionId: view.cashSessionId, countedCents }, { online });
      setSentId(row.id);
      setSentRow(row);
      setStep('idle');
      setCounted('');
    } catch (e) {
      setError(e instanceof CommandSendError ? e.text : 'No se pudo mandar. Intenta de nuevo.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="m-card">
        <h2>Corte de caja</h2>
        <Notice error={cut.error} />
        {cut.loading ? <p className="m-muted">Cargando…</p> : null}
        {!cut.loading && !view && !cut.error ? <p className="m-muted">No hay caja abierta.</p> : null}
        {view ? (
          <>
            <p className="m-muted">Caja abierta el {dateTimeLabel(view.openedAt)}. Con lo que ya llegó de la caja.</p>
            <CutRows cut={view.cut} />
            {step === 'idle' ? <Button variant="primary" size="lg" onPress={() => setStep('count')}>Cerrar corte</Button> : null}
            {step !== 'idle' ? (
              <>
                <TextField label="Efectivo contado" value={counted} onChange={(v) => { setCounted(v); setStep('count'); }} inputMode="decimal" autoFocus />
                {step === 'count' ? (
                  <div className="m-row">
                    <Button variant="primary" isDisabled={countedCents === null} onPress={() => setStep('review')}>Revisar</Button>
                    <Button variant="ghost" onPress={() => { setStep('idle'); setCounted(''); }}>Cancelar</Button>
                  </div>
                ) : null}
                {step === 'review' && countedCents !== null ? (
                  <>
                    {(() => {
                      const diff = cashDifference(countedCents, view.cut.expectedCents);
                      return <p className={diff === 0 ? 'm-ok' : 'm-error'}>{diff === 0 ? 'Sin diferencia.' : diff < 0 ? `Faltan ${money(-diff)}.` : `Sobran ${money(diff)}.`}</p>;
                    })()}
                    <Notice error={error} />
                    <SendButton label="Cerrar corte" busy={busy} disabled={!online} lastSeenAt={lastSeenAt} now={now} onSend={() => { void close(); }} />
                    <Button variant="ghost" onPress={() => setStep('count')}>Cambiar</Button>
                  </>
                ) : null}
              </>
            ) : null}
          </>
        ) : null}
        {shown ? <CommandLine command={shown} /> : null}
      </section>
      <section className="m-card">
        <h2>Cortes anteriores</h2>
        <Notice error={history.error} />
        {history.data && history.data.length === 0 ? <p className="m-muted">Todavía no hay cortes.</p> : null}
        <ul className="m-list">{(history.data ?? []).map((h) => <History key={h.cashSessionId} item={h} />)}</ul>
      </section>
    </>
  );
}
