// Entradas y salidas de efectivo → comandos con el `cashSessionId` de la caja abierta.

import { useState } from 'react';
import { can, parsePesos } from '@pos/core';
import { Button, TextField } from '@pos/ui';
import { CommandLine } from '../components/CommandLine';
import { Notice } from '../components/Bits';
import { SendButton } from '../components/SendButton';
import { CommandSendError, sendCommand } from '../data/commands';
import type { CommandRow } from '../data/types';
import type { ScreenCtx } from '../lib/context';
import { useLive } from '../lib/live';

export function Caja({ source, profile, lastSeenAt, online, now }: ScreenCtx) {
  const kinds = (['caja.entrada', 'caja.salida'] as const).filter((k) => can(profile, k));
  const [kind, setKind] = useState<'caja.entrada' | 'caja.salida'>(kinds[0] ?? 'caja.entrada');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const [sentRow, setSentRow] = useState<CommandRow | null>(null);

  const open = useLive(source, () => source.openCash(), { fallbackMs: 30_000 });
  const cash = [...(open.data ?? [])].sort((a, b) => b.opened_at.localeCompare(a.opened_at))[0];
  const cmd = useLive(source, () => (sentId ? source.commandRow(sentId) : Promise.resolve(null)), { tables: ['store_commands'], fallbackMs: 10_000, key: sentId ?? '' });
  const shown = cmd.data ?? sentRow;

  const cents = parsePesos(amount);
  const valid = cents !== null && cents > 0 && reason.trim().length > 0 && reason.trim().length <= 120;

  const send = async () => {
    if (!cash || cents === null) return;
    setBusy(true);
    setError(null);
    try {
      const row = await sendCommand(source, kind, { cashSessionId: cash.id, amountCents: cents, reason: reason.trim() }, { online });
      setSentId(row.id);
      setSentRow(row);
      setAmount('');
      setReason('');
    } catch (e) {
      setError(e instanceof CommandSendError ? e.text : 'No se pudo mandar. Intenta de nuevo.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="m-card">
      <h2>Entradas y salidas</h2>
      <Notice error={open.error} />
      {!open.loading && !cash ? <p className="m-muted">No hay caja abierta.</p> : null}
      {kinds.length > 1 ? (
        <div className="m-row">
          {kinds.map((k) => (
            <Button key={k} variant={k === kind ? 'primary' : 'secondary'} onPress={() => setKind(k)}>
              {k === 'caja.entrada' ? 'Entrada' : 'Salida'}
            </Button>
          ))}
        </div>
      ) : null}
      <TextField label="Importe" value={amount} onChange={setAmount} inputMode="decimal" />
      <TextField label="Motivo" value={reason} onChange={setReason} />
      <Notice error={error} />
      <SendButton
        label={kind === 'caja.entrada' ? 'Mandar entrada' : 'Mandar salida'} busy={busy} disabled={!valid || !cash || !online}
        lastSeenAt={lastSeenAt} now={now} onSend={() => { void send(); }}
      />
      {shown ? <CommandLine command={shown} /> : null}
    </section>
  );
}
