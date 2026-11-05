// Inventario — ESQUELETO. Muestra el mismo escáner haciendo otra cosa según la pantalla:
// aquí una lectura busca el producto (o abre el alta, solo admin). Pasos 3 y 6 de docs/PLAN.md.

import { useState } from 'react';
import { can } from '@pos/core';
import type { CurrentOperator } from '@pos/contracts';
import { TextField } from '@pos/ui';
import { useScanHandler } from '../lib/scanner';

export function Inventario({ operator }: { operator: CurrentOperator }) {
  const canEdit = can(operator, 'inventario.editar');
  const [lastScan, setLastScan] = useState<string | null>(null);
  const [barcode, setBarcode] = useState('');
  const [name, setName] = useState('');

  // Lectura con el foco fuera del campo "Código de barras" (por ejemplo, escribiendo el nombre).
  useScanHandler((code) => setLastScan(code));

  return (
    <div className="page">
      <header className="page-head">
        <h1>Inventario</h1>
        <p className="muted">
          {canEdit
            ? 'Esqueleto: aquí van el catálogo, las existencias, la importación desde Excel y la recepción de mercancía.'
            : 'Puedes consultar existencias. Modificar productos, precios o cantidades es solo para el administrador.'}
        </p>
      </header>

      <div className="card demo">
        <h2>Prueba del escáner en esta pantalla</h2>
        <div className="row-2">
          <TextField
            label="Código de barras"
            description="Campo del escáner: la lectura se escribe aquí."
            value={barcode}
            onChange={setBarcode}
            scanTarget
            isDisabled={!canEdit}
          />
          <TextField
            label="Nombre"
            description="Si escaneas aquí, el código no ensucia el nombre."
            value={name}
            onChange={setName}
            isDisabled={!canEdit}
          />
        </div>
        <p aria-live="polite">
          {lastScan
            ? `Código leído: ${lastScan}. ${canEdit ? 'Aquí se abre el producto o su alta.' : 'Aquí se muestran sus existencias.'}`
            : 'Escanea con el foco en "Nombre" o en ningún campo.'}
        </p>
      </div>
    </div>
  );
}
