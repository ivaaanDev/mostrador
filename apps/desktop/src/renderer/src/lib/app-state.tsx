// Estado global de la ventana. Todo sale de main: si la ventana se recarga, se vuelve a pedir y queda igual.

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AppInfo, CurrentOperator, DevicesStatus, SetupStatus, UpdateState } from '@pos/contracts';
import { call, errorMessage, onEvent } from './ipc';

export interface AppState {
  readonly info: AppInfo;
  readonly setup: SetupStatus;
  readonly operator: CurrentOperator | null;
  readonly devices: DevicesStatus;
  readonly updates: UpdateState;
  setSetup(status: SetupStatus): void;
}

type Loading = { readonly kind: 'cargando' } | { readonly kind: 'error'; readonly message: string } | { readonly kind: 'listo'; readonly state: Omit<AppState, 'setSetup'> };

const AppStateContext = createContext<AppState | null>(null);

export function AppStateProvider({ children }: { children: (state: AppState) => ReactNode }) {
  const [loading, setLoading] = useState<Loading>({ kind: 'cargando' });

  useEffect(() => {
    let alive = true;
    Promise.all([call('app.info'), call('setup.status'), call('auth.current'), call('devices.status'), call('updates.status')])
      .then(([info, setup, operator, devices, updates]) => {
        if (alive) setLoading({ kind: 'listo', state: { info, setup, operator, devices, updates } });
      })
      .catch((err: unknown) => { if (alive) setLoading({ kind: 'error', message: errorMessage(err) }); });

    const patch = (partial: Partial<Omit<AppState, 'setSetup'>>) =>
      setLoading((prev) => (prev.kind === 'listo' ? { kind: 'listo', state: { ...prev.state, ...partial } } : prev));
    const offs = [
      onEvent('session.changed', (operator) => patch({ operator })),
      onEvent('devices.changed', (devices) => patch({ devices })),
      onEvent('updates.changed', (updates) => patch({ updates })),
    ];
    return () => {
      alive = false;
      for (const off of offs) off();
    };
  }, []);

  if (loading.kind === 'cargando') return <div className="splash">Abriendo la caja…</div>;
  if (loading.kind === 'error') return <div className="splash splash-error">{loading.message}</div>;

  const value: AppState = {
    ...loading.state,
    setSetup: (setup) => setLoading((prev) => (prev.kind === 'listo' ? { kind: 'listo', state: { ...prev.state, setup } } : prev)),
  };
  return <AppStateContext.Provider value={value}>{children(value)}</AppStateContext.Provider>;
}

export function useAppState(): AppState {
  const state = useContext(AppStateContext);
  if (!state) throw new Error('useAppState fuera de AppStateProvider');
  return state;
}
