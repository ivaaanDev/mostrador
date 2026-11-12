// Estado global de la ventana. Todo sale de main: si la ventana se recarga, se vuelve a pedir y queda igual.

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AppInfo, CashStatus, CurrentOperator, DevicesStatus, SetupStatus, UpdateState } from '@pos/contracts';
import { call, errorMessage, onEvent } from './ipc';

export interface AppState {
  readonly info: AppInfo;
  readonly setup: SetupStatus;
  readonly operator: CurrentOperator | null;
  /** La caja abierta. null mientras no hay sesión, hay que cambiar la contraseña o aún no llega la respuesta. */
  readonly cash: CashStatus | null;
  readonly devices: DevicesStatus;
  readonly updates: UpdateState;
  setSetup(status: SetupStatus): void;
}

type Loading = { readonly kind: 'cargando' } | { readonly kind: 'error'; readonly message: string } | { readonly kind: 'listo'; readonly state: Omit<AppState, 'setSetup'> };

async function loadSession(): Promise<{ operator: CurrentOperator | null; cash: CashStatus | null }> {
  const operator = await call('auth.current');
  const cash = operator && !operator.mustChangePassword ? await call('cash.status') : null;
  return { operator, cash };
}

const AppStateContext = createContext<AppState | null>(null);

export function AppStateProvider({ children }: { children: (state: AppState) => ReactNode }) {
  const [loading, setLoading] = useState<Loading>({ kind: 'cargando' });

  useEffect(() => {
    let alive = true;
    Promise.all([call('app.info'), call('setup.status'), loadSession(), call('devices.status'), call('updates.status')])
      .then(([info, setup, { operator, cash }, devices, updates]) => {
        if (alive) setLoading({ kind: 'listo', state: { info, setup, operator, cash, devices, updates } });
      })
      .catch((err: unknown) => { if (alive) setLoading({ kind: 'error', message: errorMessage(err) }); });

    const patch = (partial: Partial<Omit<AppState, 'setSetup'>>) =>
      setLoading((prev) => (prev.kind === 'listo' ? { kind: 'listo', state: { ...prev.state, ...partial } } : prev));
    const offs = [
      onEvent('session.changed', (operator) => {
        patch({ operator, cash: null });
        // Con la contraseña pendiente main no atiende la caja: se pide cuando ya la cambió.
        if (operator && !operator.mustChangePassword) {
          call('cash.status').then((cash) => { if (alive) patch({ cash }); }).catch(() => undefined);
        }
      }),
      onEvent('cash.changed', (cash) => patch({ cash })),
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
