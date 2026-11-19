// Productos (F3): lista con búsqueda, alta y edición. Aquí no se decide nada: main valida precios, códigos y permisos.
// Un producto nunca se borra, se desactiva. La existencia se muestra pero no se edita: los ajustes son de la D3.
// El escáner hace dos cosas: con la ventana cerrada abre la ficha del producto (aunque esté desactivado) o, si el
// código no existe, el alta con ese código; con la ventana abierta agrega el código a la lista del producto.

import { useCallback, useEffect, useEffectEvent, useRef, useState, type FormEvent } from 'react';
import { can, formatMXN, formatQty, parseKilos, parsePesos } from '@pos/core';
import type { CurrentOperator, Department, ImportPick, ImportPreview, ProductDetail, ProductSummary } from '@pos/contracts';
import { AppDialog, Button, ConfirmDialog, TextField } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';
import { useScanHandler } from '../lib/scanner';
import { useToast } from '../lib/toast';

type Editing = { kind: 'nuevo'; code?: string } | { kind: 'editar'; id: string } | null;

const stockLabel = (p: Pick<ProductSummary, 'unit' | 'stockQty'>) => formatQty(p.unit === 'granel' ? 'kg' : 'pz', p.stockQty);
const pesosText = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(2));
const minStockText = (unit: 'pieza' | 'granel', qty: number) => (unit === 'granel' ? (qty / 1000).toFixed(3) : String(qty));

export function Productos({ operator }: { operator: CurrentOperator }) {
  const toast = useToast();
  const canEdit = can(operator, 'inventario.editar');
  const canImport = can(operator, 'inventario.importar');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<ProductSummary[]>([]);
  const [editing, setEditing] = useState<Editing>(null);
  const [showDepartments, setShowDepartments] = useState(false);
  const [importing, setImporting] = useState<{ pick: ImportPick; preview: ImportPreview } | null>(null);
  const [picking, setPicking] = useState(false);
  const [deactivating, setDeactivating] = useState<ProductSummary | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);
  const lastRequest = useRef(0);
  const departmentNames = new Map(departments.map((d) => [d.id, d.name]));

  const search = useCallback((text: string) => {
    const mine = ++lastRequest.current;
    call('products.search', { query: text, includeInactive: true })
      .then((found) => { if (mine === lastRequest.current) setRows(found); })
      .catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, [toast]);
  useEffect(() => { search(query); }, [query, search]);

  const loadDepartments = useCallback(() => {
    call('departments.list').then(setDepartments).catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, [toast]);
  useEffect(loadDepartments, [loadDepartments]);

  // Lectura con la ventana cerrada y el foco fuera de un campo de captura.
  useScanHandler((code) => {
    call('products.byBarcode', { code, includeInactive: true })
      .then((found) => {
        if (found) setEditing({ kind: 'editar', id: found.id });
        else if (canEdit) setEditing({ kind: 'nuevo', code });
        else toast.show(`El código ${code} no está en el catálogo.`, 'error');
      })
      .catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, editing === null && !showDepartments && importing === null);

  // El diálogo nativo lo abre main; la ventana solo recibe un identificador y la vista previa.
  const startImport = () => {
    setPicking(true);
    call('import.pick')
      .then(async (pick) => {
        if (pick) setImporting({ pick, preview: await call('import.preview', { fileId: pick.fileId }) });
      })
      .catch((err: unknown) => toast.show(errorMessage(err), 'error'))
      .finally(() => setPicking(false));
  };

  const toggleActive = (p: ProductSummary, active: boolean) => {
    call('products.setActive', { id: p.id, active })
      .then(() => { toast.show(active ? `${p.description} está activo otra vez.` : `${p.description} quedó desactivado.`); search(query); })
      .catch((err: unknown) => { toast.show(errorMessage(err), 'error'); search(query); });
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Productos</h1>
        <p className="muted">
          Busca por las primeras letras, con % para buscar en cualquier parte, o escanea el código. Un producto no se borra: se desactiva.
        </p>
      </header>

      <div className="actions">
        <TextField label="Buscar producto" value={query} onChange={setQuery} scanTarget />
        {canEdit ? <Button variant="primary" onPress={() => setEditing({ kind: 'nuevo' })}>Nuevo producto</Button> : null}
        {canEdit ? <Button onPress={() => setShowDepartments(true)}>Departamentos</Button> : null}
        {canImport ? <Button isDisabled={picking} onPress={startImport}>Importar</Button> : null}
      </div>

      <table className="products-table" aria-label="Productos">
        <thead>
          <tr><th>Descripción</th><th>Departamento</th><th>Unidad</th><th className="num">Precio</th><th className="num">Existencia</th><th>Estado</th><th><span className="sr-only">Acciones</span></th></tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} data-inactive={p.active ? undefined : ''}>
              <td><strong>{p.description}</strong></td>
              <td>{departmentNames.get(p.departmentId) ?? '—'}</td>
              <td>{p.unit === 'granel' ? 'Granel (por kilo)' : 'Pieza'}</td>
              <td className="num">{formatMXN(p.priceCents)}</td>
              <td className="num">{stockLabel(p)}</td>
              <td>{p.active ? <span className="badge">Activo</span> : <span className="badge" data-tone="warn">Desactivado</span>}</td>
              <td>
                <div className="actions">
                  <Button onPress={() => setEditing({ kind: 'editar', id: p.id })}>{canEdit ? 'Editar' : 'Ver'}</Button>
                  {canEdit && p.active ? <Button variant="danger" onPress={() => setDeactivating(p)}>Desactivar</Button> : null}
                  {canEdit && !p.active ? <Button onPress={() => toggleActive(p, true)}>Activar</Button> : null}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 ? <p className="muted" role="status">No hay productos con ese texto.</p> : null}

      {editing ? (
        <ProductDialog
          key={editing.kind === 'editar' ? editing.id : `nuevo-${editing.code ?? ''}`}
          editing={editing}
          canEdit={canEdit}
          departments={departments}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); search(query); }}
        />
      ) : null}
      {showDepartments ? (
        <DepartmentsDialog departments={departments} onChanged={loadDepartments} onClose={() => setShowDepartments(false)} />
      ) : null}
      {importing ? (
        <ImportDialog
          pick={importing.pick}
          preview={importing.preview}
          onClose={() => setImporting(null)}
          onDone={() => { setImporting(null); loadDepartments(); search(query); }}
        />
      ) : null}
      <ConfirmDialog
        isOpen={deactivating !== null}
        title="Desactivar producto"
        message={<>{deactivating?.description} ya no saldrá al vender. Su historial se conserva y podrás activarlo otra vez.</>}
        confirmLabel="Desactivar"
        tone="danger"
        onCancel={() => setDeactivating(null)}
        onConfirm={() => {
          const target = deactivating;
          setDeactivating(null);
          if (target) toggleActive(target, false);
        }}
      />
    </div>
  );
}

function ProductDialog({ editing, canEdit, departments, onClose, onSaved }: {
  editing: NonNullable<Editing>;
  canEdit: boolean;
  departments: Department[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [loaded, setLoaded] = useState<ProductDetail | null>(null);
  const [description, setDescription] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [unit, setUnit] = useState<'pieza' | 'granel'>('pieza');
  const [cost, setCost] = useState('');
  const [price, setPrice] = useState('');
  const [wholesale, setWholesale] = useState('');
  const [minStock, setMinStock] = useState('0');
  const [active, setActive] = useState(true);
  const [codes, setCodes] = useState<string[]>(editing.kind === 'nuevo' && editing.code ? [editing.code] : []);
  const [codeDraft, setCodeDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const id = editing.kind === 'editar' ? editing.id : null;
  const close = useEffectEvent(onClose);
  const defaultDepartment = departments.find((d) => d.locked)?.id ?? '';

  useEffect(() => {
    if (!id) return;
    call('products.get', { id })
      .then((p) => {
        setLoaded(p);
        setDescription(p.description);
        setDepartmentId(p.departmentId);
        setUnit(p.unit);
        setCost(pesosText(p.costCents));
        setPrice(pesosText(p.priceCents));
        setWholesale(pesosText(p.wholesalePriceCents));
        setMinStock(minStockText(p.unit, p.minStock));
        setActive(p.active);
        setCodes([...p.barcodes]);
      })
      .catch((err: unknown) => { toast.show(errorMessage(err), 'error'); close(); });
  }, [id, toast]);

  const addCode = (raw: string) => {
    const code = raw.trim();
    if (code === '') return;
    setCodes((prev) => (prev.includes(code) ? prev : [...prev, code]));
    setCodeDraft('');
  };

  // Lectura con el foco fuera del campo de códigos (por ejemplo, en la descripción): se agrega a la lista.
  useScanHandler((code) => addCode(code));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    setError(null);

    const priceCents = parsePesos(price);
    const costCents = cost.trim() === '' ? null : parsePesos(cost);
    const wholesalePriceCents = wholesale.trim() === '' ? null : parsePesos(wholesale);
    const stockMin = unit === 'granel' ? parseKilos(minStock) : /^\d+$/.test(minStock.trim()) ? Number(minStock.trim()) : null;
    if (description.trim() === '') return setError('Escribe la descripción.');
    if (priceCents === null) return setError('Escribe el precio con pesos y centavos, por ejemplo 45.50.');
    if (costCents === null && cost.trim() !== '') return setError('El costo debe ser un importe, por ejemplo 30.00. Déjalo vacío si no lo sabes.');
    if (wholesalePriceCents === null && wholesale.trim() !== '') return setError('El precio de mayoreo debe ser un importe, por ejemplo 40.00.');
    if (stockMin === null) return setError(unit === 'granel' ? 'La existencia mínima va en kilos, por ejemplo 2.500.' : 'La existencia mínima va en piezas enteras.');

    // Un código escrito y sin confirmar con Enter también cuenta.
    const barcodes = codeDraft.trim() !== '' && !codes.includes(codeDraft.trim()) ? [...codes, codeDraft.trim()] : codes;
    const fields = { description, departmentId: departmentId || defaultDepartment, unit, costCents, priceCents, wholesalePriceCents, minStock: stockMin, barcodes };

    setBusy(true);
    try {
      const result = id ? await call('products.update', { id, ...fields, active }) : await call('products.create', fields);
      toast.show(result.warnings.length ? `Guardado. ${result.warnings.join(' ')}` : 'Producto guardado.', result.warnings.length ? 'error' : undefined);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const waiting = id !== null && loaded === null;
  const choices = departments.filter((d) => d.active || d.id === departmentId);
  const priceLabel = unit === 'granel' ? 'Precio por kilo' : 'Precio';

  return (
    <AppDialog
      title={id ? (canEdit ? 'Editar producto' : 'Producto') : 'Nuevo producto'}
      isOpen
      onOpenChange={(open) => { if (!open) onClose(); }}
      actions={(
        <>
          <Button onPress={onClose} isDisabled={busy}>{canEdit ? 'Cancelar' : 'Cerrar'}</Button>
          {canEdit ? <Button type="submit" form="product-form" variant="primary" isDisabled={busy || waiting}>Guardar</Button> : null}
        </>
      )}
    >
      <form id="product-form" className="user-form" onSubmit={(e) => { void submit(e); }} noValidate>
        <TextField label="Descripción" value={description} onChange={setDescription} isDisabled={!canEdit || waiting} autoFocus />
        <div className="row-2">
          <label className="pos-field">
            <span className="pos-label">Departamento</span>
            <select className="pos-input" value={departmentId || defaultDepartment} disabled={!canEdit || waiting} onChange={(e) => setDepartmentId(e.target.value)}>
              {choices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <label className="pos-field">
            <span className="pos-label">Unidad</span>
            <select
              className="pos-input"
              value={unit}
              disabled={!canEdit || waiting || (id !== null && (loaded?.stockQty ?? 0) !== 0)}
              onChange={(e) => setUnit(e.target.value === 'granel' ? 'granel' : 'pieza')}
            >
              <option value="pieza">Pieza</option>
              <option value="granel">Granel (por kilo)</option>
            </select>
          </label>
        </div>
        <div className="row-2">
          <TextField label="Costo" description="Déjalo vacío si no lo sabes." inputMode="decimal" value={cost} onChange={setCost} isDisabled={!canEdit || waiting} />
          <TextField label={priceLabel} inputMode="decimal" value={price} onChange={setPrice} isDisabled={!canEdit || waiting} />
        </div>
        <div className="row-2">
          <TextField label="Precio de mayoreo" description="Vacío si no tiene." inputMode="decimal" value={wholesale} onChange={setWholesale} isDisabled={!canEdit || waiting} />
          <TextField
            label={unit === 'granel' ? 'Existencia mínima (kg)' : 'Existencia mínima (piezas)'}
            inputMode="decimal"
            value={minStock}
            onChange={setMinStock}
            isDisabled={!canEdit || waiting}
          />
        </div>

        <div className="barcodes">
          <TextField
            label="Código de barras"
            description="Escanea o escribe y presiona Enter. Puede tener varios."
            value={codeDraft}
            onChange={setCodeDraft}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCode(codeDraft); } }}
            scanTarget
            isDisabled={!canEdit || waiting}
          />
          <ul className="chips" aria-label="Códigos del producto">
            {codes.map((code) => (
              <li key={code} className="chip">
                <span>{code}</span>
                {canEdit ? (
                  <button type="button" aria-label={`Quitar el código ${code}`} onClick={() => setCodes((prev) => prev.filter((c) => c !== code))}>×</button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>

        {id ? (
          <>
            <p>Existencia: <strong>{loaded ? stockLabel({ unit, stockQty: loaded.stockQty }) : '…'}</strong> <span className="muted small">(se ajusta desde Inventario)</span></p>
            <label className="check">
              <input type="checkbox" checked={active} disabled={!canEdit || waiting} onChange={(e) => setActive(e.target.checked)} />
              <span>Activo (sale al vender)</span>
            </label>
          </>
        ) : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
      </form>
    </AppDialog>
  );
}

function DepartmentsDialog({ departments, onChanged, onClose }: {
  departments: Department[];
  onChanged: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = (work: Promise<unknown>, reset?: () => void) => {
    setError(null);
    work.then(() => { reset?.(); onChanged(); }).catch((err: unknown) => { setError(errorMessage(err)); toast.show(errorMessage(err), 'error'); });
  };

  return (
    <AppDialog title="Departamentos" isOpen onOpenChange={(open) => { if (!open) onClose(); }} actions={<Button onPress={onClose}>Cerrar</Button>}>
      <div className="user-form">
        <form
          className="row-2 align-end"
          onSubmit={(e) => { e.preventDefault(); run(call('departments.create', { name }), () => setName('')); }}
        >
          <TextField label="Departamento nuevo" value={name} onChange={setName} />
          <Button type="submit" variant="primary">Agregar</Button>
        </form>
        <ul className="users" aria-label="Departamentos">
          {departments.map((d) => (
            <li key={d.id} className="user-row" data-inactive={d.active ? undefined : ''}>
              {renaming?.id === d.id ? (
                <form
                  className="user-main"
                  onSubmit={(e) => { e.preventDefault(); run(call('departments.update', { id: d.id, name: renaming.name }), () => setRenaming(null)); }}
                >
                  <TextField label="Nombre" value={renaming.name} onChange={(v) => setRenaming({ id: d.id, name: v })} autoFocus />
                  <Button type="submit" variant="primary">Guardar</Button>
                  <Button onPress={() => setRenaming(null)}>Cancelar</Button>
                </form>
              ) : (
                <>
                  <div className="user-main">
                    <strong>{d.name}</strong>
                    {!d.active ? <span className="badge" data-tone="warn">Desactivado</span> : null}
                  </div>
                  <div className="actions">
                    <Button onPress={() => setRenaming({ id: d.id, name: d.name })}>Renombrar</Button>
                    {d.locked ? null : (
                      <Button onPress={() => run(call('departments.setActive', { id: d.id, active: !d.active }))}>{d.active ? 'Desactivar' : 'Activar'}</Button>
                    )}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
        {error ? <p className="form-error" role="alert">{error}</p> : null}
      </div>
    </AppDialog>
  );
}

function ImportDialog({ pick, preview, onClose, onDone }: {
  pick: ImportPick;
  preview: ImportPreview;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { counts, unitSignals, issues, issueTotals } = preview;

  const apply = () => {
    setBusy(true);
    setError(null);
    call('import.apply', { fileId: pick.fileId })
      .then((r) => {
        toast.show(`Importación lista: ${r.created} nuevos, ${r.updated} actualizados, ${r.unchanged} sin cambios, ${r.skipped} saltados.`);
        onDone();
      })
      .catch((err: unknown) => { setError(errorMessage(err)); setBusy(false); });
  };

  return (
    <AppDialog
      title="Importar productos"
      isOpen
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      actions={(
        <>
          <Button onPress={onClose} isDisabled={busy}>Cancelar</Button>
          <Button variant="primary" onPress={apply} isDisabled={busy || counts.ready === 0}>Importar</Button>
        </>
      )}
    >
      <div className="user-form">
        <p className="muted">Archivo: <strong>{pick.fileName}</strong></p>
        <ul aria-label="Resumen de la importación">
          <li>{counts.rows} renglones en el archivo; {counts.ready} listos.</li>
          <li>{counts.create} productos nuevos, {counts.update} se actualizan y {counts.unchanged} quedan igual.</li>
          <li>{counts.stockChanges} productos cambian de existencia.</li>
          <li>{counts.granel} granel y {counts.pieza} pieza ({counts.withoutDepartment} sin departamento).</li>
          <li>
            Granel por: decimales {unitSignals.decimales}, «granel» {unitSignals.granel}, « kg» {unitSignals.kg},
            «kilo» {unitSignals.kilo}, «/kg» {unitSignals.porKg}.
          </li>
          <li>{counts.invalidCodes} códigos dañados (se importa el producto sin código).</li>
        </ul>
        {preview.duplicateCodes.length > 0 ? (
          <p className="muted">Códigos repetidos en el archivo: {preview.duplicateCodes.length}. Solo el primer renglón conserva el código.</p>
        ) : null}
        <p>
          <strong>{issueTotals.errors}</strong> errores (esos renglones no se importan) y <strong>{issueTotals.warnings}</strong> avisos.
          {issues.length < issueTotals.errors + issueTotals.warnings ? ` Se muestran los primeros ${issues.length}.` : ''}
        </p>
        {issues.length > 0 ? (
          <div className="import-issues" style={{ maxHeight: '16rem', overflow: 'auto' }}>
            <table className="products-table" aria-label="Errores y avisos">
              <thead><tr><th className="num">Renglón</th><th>Producto</th><th>Qué pasa</th></tr></thead>
              <tbody>
                {issues.map((i, k) => (
                  <tr key={`${i.line}-${k}`}>
                    <td className="num">{i.line}</td>
                    <td>{i.description}</td>
                    <td>{i.severity === 'error' ? <span className="badge" data-tone="warn">Error</span> : null} {i.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
      </div>
    </AppDialog>
  );
}
