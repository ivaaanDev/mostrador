import { useEffect, useState } from 'react';
import { can } from '@pos/core';
import type { CurrentOperator, DeviceState, UpdateState } from '@pos/contracts';
import { Button, Kbd, StatusBar, StatusItem, StatusSpacer } from '@pos/ui';
import { useAppState } from '../lib/app-state';
import { call, errorMessage } from '../lib/ipc';
import { useToast } from '../lib/toast';
import { Caja } from './Caja';
import { Diagnostico } from './Diagnostico';
import { Inventario } from './Inventario';
import { Venta } from './Venta';

type View = 'venta' | 'inventario' | 'caja' | 'diagnostico';

const isDialogOpen = () => document.querySelector('.pos-overlay') !== null;

export function Shell({ operator }: { operator: CurrentOperator }) {
  const { info, setup, devices, updates } = useAppState();
  const toast = useToast();
  const [view, setView] = useState<View>('venta');

  const tabs: Array<{ id: View; label: string; key: string; visible: boolean }> = [
    { id: 'venta', label: 'Venta', key: 'F1', visible: true },
    { id: 'inventario', label: 'Inventario', key: 'F3', visible: can(operator, 'inventario.ver') },
    { id: 'caja', label: 'Caja y corte', key: 'F4', visible: true },
    { id: 'diagnostico', label: 'Diagnóstico', key: 'F8', visible: info.diagnostics },
  ];

  // Atajos de sección, como en los POS de mostrador. No actúan con una ventana emergente abierta.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isDialogOpen()) return;
      const tab = tabs.find((t) => t.visible && t.key === e.key);
      if (tab) {
        e.preventDefault();
        setView(tab.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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
              {t.label} <Kbd>{t.key}</Kbd>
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
        {view === 'inventario' ? <Inventario operator={operator} /> : null}
        {view === 'caja' ? <Caja /> : null}
        {view === 'diagnostico' ? <Diagnostico operator={operator} /> : null}
      </main>

      <StatusBar>
        <StatusItem tone="ok"><strong>{operator.name}</strong>{operator.role === 'admin' ? ' (administrador)' : ' (cajero)'}</StatusItem>
        <StatusItem tone="neutral">Caja: <strong>sin abrir</strong></StatusItem>
        {devices.devices.map((d) => (
          <StatusItem key={d.kind} tone={deviceTone(d.state)}>{d.label}: <strong>{deviceLabel(d.state)}</strong></StatusItem>
        ))}
        <StatusItem tone="neutral">Nube: <strong>{setup.mode === 'nube' ? 'conectada' : 'modo local'}</strong></StatusItem>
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
  return (
    <Button variant="primary" onPress={install}>Actualización disponible: reiniciar</Button>
  );
}
