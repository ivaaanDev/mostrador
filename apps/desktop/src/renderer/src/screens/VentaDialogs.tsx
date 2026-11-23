// Ventanas emergentes de la venta: Varios (INS), Granel, Artículo común y Buscar producto.
// Se montan solo mientras están abiertas, así cada vez arrancan limpias. Ninguna acepta lecturas del escáner:
// la pantalla de venta las descarta con un aviso mientras haya un diálogo abierto.

import { useEffect, useState } from 'react';
import { formatMXN, parseKilos, parsePesos } from '@pos/core';
import type { ProductSummary } from '@pos/contracts';
import { AppDialog, Button, TextField } from '@pos/ui';
import { call } from '../lib/ipc';

const onEnter = (action: () => void) => (e: React.KeyboardEvent) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  action();
};

// ---------------------------------------------------------------- Varios (INS)

export function VariosDialog({ onClose, onAccept }: { onClose: () => void; onAccept: (qty: number) => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>();

  const accept = () => {
    const qty = Number(text.trim());
    if (!Number.isInteger(qty) || qty < 1 || qty > 9_999) { setError('Escribe una cantidad entera, de 1 a 9,999.'); return; }
    onAccept(qty);
  };

  return (
    <AppDialog
      title="Varios"
      isOpen
      onOpenChange={(open) => { if (!open) onClose(); }}
      actions={(
        <>
          <Button onPress={onClose}>Cancelar</Button>
          <Button variant="primary" onPress={accept}>Aceptar</Button>
        </>
      )}
    >
      <p>La cantidad vale para el siguiente producto que escanees o busques.</p>
      <div onKeyDown={onEnter(accept)}>
        <TextField label="Cantidad" value={text} onChange={(v) => { setText(v); setError(undefined); }} inputMode="numeric" autoFocus errorMessage={error} />
      </div>
    </AppDialog>
  );
}

// ---------------------------------------------------------------- Granel

export interface GranelAnswer {
  readonly grams?: number;
  readonly amountCents?: number;
}

export function GranelDialog({ product, onClose, onAccept }: {
  product: ProductSummary;
  onClose: () => void;
  onAccept: (answer: GranelAnswer) => void;
}) {
  const [mode, setMode] = useState<'kilos' | 'importe'>('kilos');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>();

  const accept = () => {
    if (mode === 'kilos') {
      const grams = parseKilos(text);
      if (grams === null || grams < 1) { setError('Escribe los kilos, por ejemplo 0.750.'); return; }
      onAccept({ grams });
    } else {
      const amountCents = parsePesos(text);
      if (amountCents === null || amountCents < 1) { setError('Escribe el importe, por ejemplo $20.'); return; }
      onAccept({ amountCents });
    }
  };
  const choose = (next: 'kilos' | 'importe') => { setMode(next); setText(''); setError(undefined); };

  return (
    <AppDialog
      title={`Granel: ${product.description}`}
      isOpen
      onOpenChange={(open) => { if (!open) onClose(); }}
      actions={(
        <>
          <Button onPress={onClose}>Cancelar</Button>
          <Button variant="primary" onPress={accept}>Agregar</Button>
        </>
      )}
    >
      <p>{formatMXN(product.priceCents)} el kilo.</p>
      <div className="actions">
        <Button variant={mode === 'kilos' ? 'primary' : 'secondary'} onPress={() => choose('kilos')}>Por kilos</Button>
        <Button variant={mode === 'importe' ? 'primary' : 'secondary'} onPress={() => choose('importe')}>Por importe</Button>
      </div>
      <div onKeyDown={onEnter(accept)}>
        {mode === 'kilos'
          ? <TextField key="kilos" label="Kilos" value={text} onChange={(v) => { setText(v); setError(undefined); }} inputMode="decimal" placeholder="0.750" autoFocus errorMessage={error} />
          : <TextField key="importe" label="Importe" value={text} onChange={(v) => { setText(v); setError(undefined); }} inputMode="decimal" placeholder="$20.00" autoFocus errorMessage={error} />}
      </div>
    </AppDialog>
  );
}

// ---------------------------------------------------------------- Artículo común

export function ComunDialog({ onClose, onAccept }: {
  onClose: () => void;
  onAccept: (input: { description: string; priceCents: number; qty: number }) => void;
}) {
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('1');
  const [error, setError] = useState<string | undefined>();

  const accept = () => {
    const priceCents = parsePesos(price);
    const quantity = Number(qty.trim());
    if (description.trim() === '') { setError('Escribe la descripción.'); return; }
    if (priceCents === null) { setError('Escribe el precio, por ejemplo $25.50.'); return; }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 9_999) { setError('La cantidad es un entero de 1 a 9,999.'); return; }
    onAccept({ description: description.trim(), priceCents, qty: quantity });
  };
  const edit = (set: (v: string) => void) => (v: string) => { set(v); setError(undefined); };

  return (
    <AppDialog
      title="Artículo común"
      isOpen
      onOpenChange={(open) => { if (!open) onClose(); }}
      actions={(
        <>
          <Button onPress={onClose}>Cancelar</Button>
          <Button variant="primary" onPress={accept}>Agregar</Button>
        </>
      )}
    >
      <div className="user-form" onKeyDown={onEnter(accept)}>
        <TextField label="Descripción" value={description} onChange={edit(setDescription)} autoFocus />
        <TextField label="Precio" value={price} onChange={edit(setPrice)} inputMode="decimal" placeholder="$0.00" />
        <TextField label="Cantidad" value={qty} onChange={edit(setQty)} inputMode="numeric" />
        {error ? <p className="notice" role="alert">{error}</p> : null}
      </div>
    </AppDialog>
  );
}

// ---------------------------------------------------------------- Buscar producto

export function BuscarDialog({ initial, onClose, onPick }: {
  initial: string;
  onClose: () => void;
  onPick: (product: ProductSummary) => void;
}) {
  const [query, setQuery] = useState(initial);
  const [results, setResults] = useState<readonly ProductSummary[]>([]);
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    call('products.search', { query })
      .then((rows) => { if (current) { setResults(rows); setIndex(0); setFailed(false); } })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [query]);

  const pick = (product: ProductSummary | undefined) => { if (product) onPick(product); };

  return (
    <AppDialog
      title="Buscar producto"
      isOpen
      onOpenChange={(open) => { if (!open) onClose(); }}
      actions={<Button onPress={onClose}>Cancelar</Button>}
    >
      <div
        className="search-dialog"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(i + 1, results.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
          else if (e.key === 'Enter') { e.preventDefault(); pick(results[index]); }
        }}
      >
        <TextField label="Descripción del producto" value={query} onChange={setQuery} autoFocus />
        {failed ? <p className="notice" role="alert">No se pudo buscar. Intenta otra vez.</p> : null}
        <ul className="search-results" role="listbox" aria-label="Productos encontrados">
          {results.length === 0 ? <li className="empty">No hay productos con ese nombre.</li> : null}
          {results.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === index} data-selected={i === index ? '' : undefined} onClick={() => pick(p)}>
              <span>{p.description}</span>
              <span className="num">{formatMXN(p.priceCents)}{p.unit === 'granel' ? ' /kg' : ''}</span>
            </li>
          ))}
        </ul>
      </div>
    </AppDialog>
  );
}
