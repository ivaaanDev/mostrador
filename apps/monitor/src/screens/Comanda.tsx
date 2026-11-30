// Comanda: buscar productos, cantidad o gramos, nota → `comanda.crear`. Muestra el estado (pendiente, aplicado o
// rechazado con su motivo) y permite cancelarla con `comanda.cancelar` si el usuario puede eliminar tickets.

import { useMemo, useState } from 'react';
import { can, parseKilos } from '@pos/core';
import { Button, TextField } from '@pos/ui';
import { CommandLine } from '../components/CommandLine';
import { Notice } from '../components/Bits';
import { SendButton } from '../components/SendButton';
import { buildCatalog, searchCatalog, type CatalogItem } from '../data/catalog';
import { CommandSendError, sendCommand } from '../data/commands';
import { money, qtyLabel } from '../data/format';
import type { ScreenCtx } from '../lib/context';
import { useLive } from '../lib/live';

interface CartLine { readonly item: CatalogItem; readonly qty: number }

export function Comanda({ source, profile, lastSeenAt, online, now }: ScreenCtx) {
  const catalog = useLive(source, async () => buildCatalog(await source.products(), await source.stock()), { fallbackMs: 300_000 });
  const commands = useLive(source, () => source.recentCommands(15), { tables: ['store_commands'], fallbackMs: 10_000 });
  const [query, setQuery] = useState('');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [cart, setCart] = useState<CartLine[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const results = useMemo(() => searchCatalog(catalog.data ?? [], query), [catalog.data, query]);
  const canCancel = can(profile, 'venta.eliminarTicket');

  const add = (item: CatalogItem) => {
    const text = (amounts[item.id] ?? (item.unit === 'granel' ? '' : '1')).trim();
    const qty = item.unit === 'granel' ? parseKilos(text) : /^\d+$/u.test(text) ? Number(text) : null;
    if (qty === null || qty < 1 || (item.unit === 'pieza' && qty > 100_000)) {
      setError(item.unit === 'granel' ? 'Escribe los kilos, por ejemplo 0.250.' : 'Escribe cuántas piezas (un número entero).');
      return;
    }
    setError(null);
    setCart((c) => (c.some((l) => l.item.id === item.id) ? c.map((l) => (l.item.id === item.id ? { item, qty: l.qty + qty } : l)) : [...c, { item, qty }]));
    setAmounts((a) => ({ ...a, [item.id]: '' }));
  };

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await sendCommand(source, 'comanda.crear', {
        lines: cart.map((l) => (l.item.unit === 'granel' ? { productId: l.item.id, grams: l.qty } : { productId: l.item.id, qty: l.qty })),
        ...(note.trim() ? { note: note.trim() } : {}),
      }, { online });
      setCart([]);
      setNote('');
      commands.reload();
    } catch (e) {
      setError(e instanceof CommandSendError ? e.text : 'No se pudo mandar. Intenta de nuevo.');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (commandId: string) => {
    setCancelError(null);
    try {
      await sendCommand(source, 'comanda.cancelar', { commandId }, { online });
      commands.reload();
    } catch (e) {
      setCancelError(e instanceof CommandSendError ? e.text : 'No se pudo mandar. Intenta de nuevo.');
    }
  };

  return (
    <>
      <section className="m-card">
        <h2>Comanda</h2>
        <TextField label="Buscar producto" value={query} onChange={setQuery} inputMode="search" description="Primeras letras, código, o % para buscar en cualquier parte." />
        <Notice error={catalog.error} />
        {catalog.loading ? <p className="m-muted">Cargando productos…</p> : null}
        <ul className="m-list">
          {results.map((p) => (
            <li key={p.id} className="m-product">
              <div className="m-kv"><span>{p.description}</span><span>{money(p.priceCents)}{p.unit === 'granel' ? ' /kg' : ''}</span></div>
              <p className={p.stockQty <= 0 ? 'm-error' : 'm-muted'}>Existencia: {qtyLabel(p.unit, p.stockQty)}</p>
              <div className="m-row">
                <TextField
                  label={p.unit === 'granel' ? 'Kilos' : 'Piezas'} value={amounts[p.id] ?? (p.unit === 'granel' ? '' : '1')}
                  onChange={(v) => setAmounts((a) => ({ ...a, [p.id]: v }))} inputMode={p.unit === 'granel' ? 'decimal' : 'numeric'}
                />
                <Button variant="secondary" onPress={() => add(p)}>Agregar</Button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="m-card">
        <h2>Para mandar a la caja</h2>
        {cart.length === 0 ? <p className="m-muted">Todavía no agregas nada.</p> : null}
        <ul className="m-list">
          {cart.map((l) => (
            <li key={l.item.id} className="m-kv">
              <span>{l.item.description} · {qtyLabel(l.item.unit, l.qty)}</span>
              <Button variant="ghost" aria-label={`Quitar ${l.item.description}`} onPress={() => setCart((c) => c.filter((x) => x.item.id !== l.item.id))}>Quitar</Button>
            </li>
          ))}
        </ul>
        <TextField label="Nota (opcional)" value={note} onChange={(v) => setNote(v.slice(0, 120))} />
        <Notice error={error} />
        <SendButton label="Enviar comanda" busy={busy} disabled={cart.length === 0 || !online} lastSeenAt={lastSeenAt} now={now} onSend={() => { void send(); }} />
      </section>

      <section className="m-card">
        <h2>Mis envíos</h2>
        <Notice error={commands.error ?? cancelError} />
        {commands.data && commands.data.length === 0 ? <p className="m-muted">Todavía no mandas nada.</p> : null}
        <ul className="m-list">
          {(commands.data ?? []).map((c) => (
            <li key={c.id}>
              <CommandLine command={c} />
              {canCancel && c.kind === 'comanda.crear' && c.status !== 'rechazado' ? (
                <Button variant="danger" onPress={() => { void cancel(c.id); }}>Cancelar comanda</Button>
              ) : null}
            </li>
          ))}
        </ul>
        {canCancel ? <p className="m-muted">Solo se puede cancelar una comanda que sigue abierta en la caja.</p> : null}
      </section>
    </>
  );
}
