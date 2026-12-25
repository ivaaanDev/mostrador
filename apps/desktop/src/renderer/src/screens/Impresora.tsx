// Impresora de tickets (solo admin): cuál, ancho del rollo, encabezado, pie y prueba.
// La vista previa es el MISMO HTML que main manda a la impresora, en un marco aislado (sandbox, sin scripts).

import { useCallback, useEffect, useState } from 'react';
import { MARGIN_MODES, PAPER_MODES, PAPER_WIDTHS_MM, PRINT_LIMITS, type MarginMode, type PaperMode } from '@pos/core';
import type { PrintConfig, PrinterOption, PrintPreview } from '@pos/contracts';
import { Button, TextField } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';
import { useToast } from '../lib/toast';

const PAPER_MODE_LABEL: Record<PaperMode, string> = { auto: 'Automático (lo decide el driver)', exact: 'Exacto (58 u 80 mm)' };
const MARGIN_LABEL: Record<MarginMode, string> = { driver: 'Del driver', none: 'Ninguno' };

/** Píxeles por milímetro en pantalla (96 por pulgada). */
const PX_PER_MM = 96 / 25.4;

export function Impresora() {
  const toast = useToast();
  const [saved, setSaved] = useState<PrintConfig | null>(null);
  const [draft, setDraft] = useState<PrintConfig | null>(null);
  const [printers, setPrinters] = useState<PrinterOption[] | null>(null);
  const [preview, setPreview] = useState<PrintPreview | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const fail = useCallback((err: unknown) => toast.show(errorMessage(err), 'error'), [toast]);
  const loadPrinters = useCallback(() => call('printing.printers').then(setPrinters).catch(fail), [fail]);

  useEffect(() => {
    call('printing.settings').then((config) => { setSaved(config); setDraft(config); }).catch(fail);
    void loadPrinters();
  }, [fail, loadPrinters]);

  // La vista previa sigue a lo que se está escribiendo. Si algo no es válido, se dice y se queda la anterior.
  useEffect(() => {
    if (!draft) return undefined;
    let alive = true;
    const timer = window.setTimeout(() => {
      call('printing.preview', draft)
        .then((p) => { if (alive) { setPreview(p); setError(undefined); } })
        .catch((err: unknown) => { if (alive) setError(errorMessage(err)); });
    }, 200);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [draft]);

  if (!saved || !draft) return <div className="page"><p className="muted">Cargando…</p></div>;

  const change = (patch: Partial<PrintConfig>) => setDraft({ ...draft, ...patch });
  const changeHeader = (patch: Partial<PrintConfig['header']>) => change({ header: { ...draft.header, ...patch } });
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const missing = (name: string | null) => name !== null && printers !== null && !printers.some((p) => p.name === name);

  const save = () => {
    setBusy(true);
    call('printing.save', draft)
      .then((config) => { setSaved(config); setDraft(config); setError(undefined); toast.show('Configuración guardada.'); })
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  const test = () => {
    setBusy(true);
    call('printing.test')
      .then((r) => toast.show(r.printWarning ?? 'Prueba enviada a la impresora.', r.printWarning ? 'error' : undefined))
      .catch(fail)
      .finally(() => setBusy(false));
  };

  const savePdf = () => {
    setBusy(true);
    call('printing.savePdf', draft)
      .then((r) => { if (r.path) toast.show('PDF guardado.'); })
      .catch(fail)
      .finally(() => setBusy(false));
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Impresora</h1>
        <p className="muted">Los tickets salen por la impresora instalada en Windows. Esta configuración es solo de esta caja.</p>
      </header>

      <div className="print-setup">
        <div className="print-form">
          <section className="card" aria-label="Impresora de tickets">
            <h2>Impresora de tickets</h2>
            <label className="pos-field">
              <span className="pos-label">Impresora</span>
              <select className="pos-input" value={draft.deviceName ?? ''} onChange={(e) => change({ deviceName: e.target.value || null })}>
                <option value="">Sin impresora</option>
                {missing(draft.deviceName) ? <option value={draft.deviceName ?? ''}>{draft.deviceName} (no encontrada)</option> : null}
                {(printers ?? []).map((p) => <option key={p.name} value={p.name}>{p.displayName}</option>)}
              </select>
            </label>
            {missing(saved.deviceName) ? (
              <p role="status" className="warn-text" data-testid="printer-missing">
                La impresora guardada ({saved.deviceName}) ya no está en Windows. Conéctala o elige otra.
              </p>
            ) : null}
            <div className="actions"><Button onPress={() => { void loadPrinters(); }}>Actualizar lista</Button></div>
            <label className="pos-field">
              <span className="pos-label">Ancho del rollo</span>
              <select
                className="pos-input" value={draft.paperWidthMm}
                onChange={(e) => { const mm = PAPER_WIDTHS_MM.find((w) => w === Number(e.target.value)); if (mm) change({ paperWidthMm: mm }); }}
              >
                {PAPER_WIDTHS_MM.map((mm) => <option key={mm} value={mm}>{mm} mm</option>)}
              </select>
            </label>
            <label className="pos-field">
              <span className="pos-label">Tamaño de papel</span>
              <select className="pos-input" value={draft.paperMode} onChange={(e) => { const mode = PAPER_MODES.find((m) => m === e.target.value); if (mode) change({ paperMode: mode }); }}>
                {PAPER_MODES.map((mode) => <option key={mode} value={mode}>{PAPER_MODE_LABEL[mode]}</option>)}
              </select>
            </label>
            <p className="muted">Automático usa el papel de las Preferencias de impresión de Windows. Exacto manda 58 u 80 mm de ancho.</p>
            <details>
              <summary>Ajuste avanzado</summary>
              <label className="pos-field">
                <span className="pos-label">Márgenes (solo en Automático)</span>
                <select className="pos-input" value={draft.margins} onChange={(e) => { const m = MARGIN_MODES.find((x) => x === e.target.value); if (m) change({ margins: m }); }}>
                  {MARGIN_MODES.map((m) => <option key={m} value={m}>{MARGIN_LABEL[m]}</option>)}
                </select>
              </label>
              <p className="muted">«Del driver» usa los márgenes que reporta la impresora. Si una térmica recorta el borde, prueba «Ninguno».</p>
            </details>
            <label className="check">
              <input type="checkbox" checked={draft.printOnCharge} onChange={(e) => change({ printOnCharge: e.target.checked })} />
              Imprimir al cobrar
            </label>
            <p className="muted">Encendido, F1 cobra e imprime y F2 cobra sin imprimir. Apagado, ninguno imprime.</p>
          </section>

          <section className="card" aria-label="Texto del ticket">
            <h2>Texto del ticket</h2>
            <TextField label="Nombre de la tienda" value={draft.header.storeName} maxLength={PRINT_LIMITS.storeName} onChange={(storeName) => changeHeader({ storeName })} />
            <TextField label="Dirección" value={draft.header.address} maxLength={PRINT_LIMITS.address} onChange={(address) => changeHeader({ address })} />
            <TextField label="Teléfono" value={draft.header.phone} maxLength={PRINT_LIMITS.phone} onChange={(phone) => changeHeader({ phone })} />
            <label className="pos-field">
              <span className="pos-label">Mensaje al pie</span>
              <textarea className="pos-input print-footer" rows={3} maxLength={PRINT_LIMITS.footer} value={draft.footer} onChange={(e) => change({ footer: e.target.value })} />
            </label>
          </section>

          {error ? <p className="notice" role="alert">{error}</p> : null}
          <div className="actions">
            <Button variant="primary" isDisabled={busy || !dirty} onPress={save}>Guardar</Button>
            <Button isDisabled={busy || dirty || saved.deviceName === null} onPress={test}>Imprimir prueba</Button>
            <Button isDisabled={busy} onPress={savePdf}>Guardar prueba como PDF</Button>
          </div>
          {dirty ? <p className="muted">Guarda los cambios para imprimir una prueba.</p> : null}
        </div>

        <section className="card" aria-label="Vista previa">
          <h2>Vista previa</h2>
          {preview ? (
            <div className="print-paper">
              <iframe
                title="Vista previa del ticket" sandbox="" srcDoc={preview.html} tabIndex={-1}
                style={{ width: preview.widthMm * PX_PER_MM, height: preview.heightMm * PX_PER_MM }}
              />
            </div>
          ) : <p className="muted">Cargando…</p>}
        </section>
      </div>
    </div>
  );
}
