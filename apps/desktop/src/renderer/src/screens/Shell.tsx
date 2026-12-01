import { useState } from 'react';
import { SHORTCUTS, can, formatMXN, shortcutLabel } from '@pos/core';
import type { CurrentOperator, DeviceState, UpdateState } from '@pos/contracts';
import { Button, Kbd, StatusBar, StatusItem, StatusSpacer } from '@pos/ui';
import { useAppState } from '../lib/app-state';
import { call, errorMessage } from '../lib/ipc';
import { useShortcuts } from '../lib/shortcuts';
import { syncLabel, syncTone } from '../lib/sync-label';
import { useToast } from '../lib/toast';
import { Bitacora } from './Bitacora';
import { Nube } from './Nube';
import { Caja } from './Caja';
import { Diagnostico } from './Diagnostico';
import { Inventario } from './Inventario';
import { Productos } from './Productos';
import { Respaldos } from './Respaldos';
import { Ventas } from './Ventas';
import { Usuarios } from './Usuarios';
import { Venta } from './Venta';

type View = 'venta' | 'ventas' | 'productos' | 'inventario' | 'caja' | 'usuarios' | 'bitacora' | 'nube' | 'respaldos' | 'diagnostico';

export function Shell({ operator }: { operator: CurrentOperator }) {
  const { info, setup, devices, updates, cash, sync } = useAppState();
  const toast = useToast();
  const [view, setView] = useState<View>('venta');

  const g = SHORTCUTS.global;
  const tabs: Array<{ id: View; label: string; key: string | undefined; visible: boolean }> = [
    { id: 'venta', label: g.ventas.label, key: shortcutLabel('global', 'ventas'), visible: true },
    { id: 'ventas', label: g.ventasDelDia.label, key: shortcutLabel('global', 'ventasDelDia'), visible: can(operator, 'venta.verDelDia') },
    { id: 'productos', label: g.productos.label, key: shortcutLabel('global', 'productos'), visible: can(operator, 'inventario.ver') },
    { id: 'inventario', label: g.inventario.label, key: shortcutLabel('global', 'inventario'), visible: can(operator, 'inventario.ajustar') },
    { id: 'caja', label: g.corte.label, key: shortcutLabel('global', 'corte'), visible: can(operator, 'caja.corte') },
    { id: 'usuarios', label: 'Usuarios', key: undefined, visible: can(operator, 'admin.usuarios') },
    { id: 'bitacora', label: 'Bitácora', key: undefined, visible: can(operator, 'reportes.bitacora') },
    { id: 'nube', label: 'Nube', key: undefined, visible: can(operator, 'admin.configuracion') },
    { id: 'respaldos', label: 'Respaldos', key: undefined, visible: can(operator, 'admin.configuracion') },
    { id: 'diagnostico', label: g.diagnostico.label, key: shortcutLabel('global', 'diagnostico'), visible: info.diagnostics },
  ];

  // Atajos de sección, como en los POS de mostrador. No actúan con una ventana emergente abierta.
  useShortcuts('global', {
    ventas: () => setView('venta'),
    productos: () => {
      if (can(operator, 'inventario.ver')) setView('productos');
      else toast.show('Tu usuario no tiene permiso para entrar a Productos.', 'error');
    },
    inventario: () => {
      if (can(operator, 'inventario.ajustar')) setView('inventario');
      else toast.show('Tu usuario no tiene permiso para entrar a Inventario.', 'error');
    },
    ...(info.diagnostics ? { diagnostico: () => setView('diagnostico') } : {}),
  });

  const logout = () => { call('auth.logout').catch((err: unknown) => toast.show(errorMessage(err), 'error')); };

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <strong>{setup.storeName}</strong>
        </div>
        <nav className="tabs" aria-label="Secciones">
          {tabs.filter((t) => t.visible).map((t) => (
            <button
              key={t.id}
              type="button"
              aria-current={view === t.id ? 'page' : undefined}
              onClick={() => setView(t.id)}
            >
              {t.label} {t.key ? <Kbd>{t.key}</Kbd> : null}
            </button>
          ))}
        </nav>
        <div className="topbar-end">
          <UpdateBadge state={updates} />
          <Button variant="ghost" onPress={logout}>Cambiar usuario</Button>
        </div>
      </header>

      <main className="content">
        {view === 'venta' ? <Venta operator={operator} /> : null}
        {view === 'ventas' && can(operator, 'venta.verDelDia') ? <Ventas operator={operator} /> : null}
        {view === 'productos' && can(operator, 'inventario.ver') ? <Productos operator={operator} /> : null}
        {view === 'inventario' && can(operator, 'inventario.ajustar') ? <Inventario operator={operator} /> : null}
        {view === 'caja' ? <Caja operator={operator} /> : null}
        {view === 'usuarios' && can(operator, 'admin.usuarios') ? <Usuarios operator={operator} /> : null}
        {view === 'bitacora' && can(operator, 'reportes.bitacora') ? <Bitacora /> : null}
        {view === 'nube' && can(operator, 'admin.configuracion') ? <Nube /> : null}
        {view === 'respaldos' && can(operator, 'admin.configuracion') ? <Respaldos /> : null}
        {view === 'diagnostico' ? <Diagnostico /> : null}
      </main>

      <StatusBar>
        <StatusItem tone="ok"><strong>{operator.name}</strong>{operator.role === 'admin' ? ' (administrador)' : ' (cajero)'}</StatusItem>
        <StatusItem tone={cash?.session ? 'ok' : 'warn'}>
          Caja: <strong>{cash?.session ? `abierta con ${formatMXN(cash.session.openingCents)}` : 'sin abrir'}</strong>
        </StatusItem>
        {devices.devices.map((d) => (
          <StatusItem key={d.kind} tone={deviceTone(d.state)}>{d.label}: <strong>{deviceLabel(d.state)}</strong></StatusItem>
        ))}
        <StatusItem tone={syncTone(sync)}>Nube: <strong>{syncLabel(sync)}</strong></StatusItem>
        <StatusSpacer />
        <span>v{info.version}</span>
      </StatusBar>
    </div>
  );
}

const deviceTone = (s: DeviceState): 'ok' | 'warn' | 'error' | 'neutral' =>
  s === 'listo' ? 'ok' : s === 'sin-probar' ? 'warn' : s === 'sin-configurar' ? 'neutral' : 'error';

const deviceLabel = (s: DeviceState): string => ({
  'sin-probar': 'sin probar', listo: 'listo', 'sin-configurar': 'no se usa', desconectado: 'desconectado', error: 'error',
})[s];

function UpdateBadge({ state }: { state: UpdateState }) {
  const toast = useToast();
  if (state.kind === 'descargando') return <span className="update-badge">Descargando actualización {state.percent}%</span>;
  if (state.kind !== 'lista') return null;
  const install = () => { call('updates.installNow').catch((err: unknown) => toast.show(errorMessage(err), 'error')); };
  // Es un aviso en la barra (role=status): no abre ventanas ni toma el foco. Siempre se instala al cerrar Mostrador.
  return (
    <span className="update-badge" role="status" data-testid="update-badge" title={state.blockedReason ?? undefined}>
      Actualización disponible: se instalará al cerrar Mostrador
      {state.blockedReason === null ? (
        <>{' '}<Button variant="primary" onPress={install}>Reiniciar y actualizar</Button></>
      ) : (
        <span className="muted"> · {state.blockedReason}</span>
      )}
    </span>
  );
}
