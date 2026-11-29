// Estado global de la ventana. Todo sale de main: si la ventana se recarga, se vuelve a pedir y queda igual.

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AppInfo, CashStatus, CurrentOperator, DevicesStatus, SetupStatus, SyncStatus, UpdateState } from '@pos/contracts';
import { call, errorMessage, onEvent } from './ipc';

export interface AppState {
  readonly info: AppInfo;
  readonly setup: SetupStatus;
  readonly operator: CurrentOperator | null;
  /** La caja abierta. null mientras no hay sesión, hay que cambiar la contraseña o aún no llega la respuesta. */
  readonly cash: CashStatus | null;
  readonly devices: DevicesStatus;
  readonly updates: UpdateState;
  /** Estado de la sincronización con la nube (solo conteos). */
  readonly sync: SyncStatus;
  setSetup(status: SetupStatus): void;
  /**
   * Mientras el diálogo de cobro está abierto, una caja que se cierra (por ejemplo, desde el celular) no cambia la
   * pantalla: el diálogo explica por qué no se puede cobrar y el ticket queda intacto. Al cerrarlo, se pide el efectivo inicial.
   */
  readonly cashHeld: boolean;
  holdCash(held: boolean): void;
}

type Stored = Omit<AppState, 'setSetup' | 'cashHeld' | 'holdCash'>;

type Loading = { readonly kind: 'cargando' } | { readonly kind: 'error'; readonly message: string } | { readonly kind: 'listo'; readonly state: Stored };

export const NO_SYNC: SyncStatus = { state: 'sin_nube', pending: 0, stuck: 0, lastSyncAt: null };

async function loadSession(): Promise<{ operator: CurrentOperator | null; cash: CashStatus | null; sync: SyncStatus }> {
  const operator = await call('auth.current');
  const cash = operator && !operator.mustChangePassword ? await call('cash.status') : null;
  // La barra de estado es de cualquier usuario con sesión; con la contraseña pendiente main no atiende nada más.
  const sync = operator && !operator.mustChangePassword ? await call('cloud.sync').catch(() => NO_SYNC) : NO_SYNC;
  return { operator, cash, sync };
}

const AppStateContext = createContext<AppState | null>(null);

export function AppStateProvider({ children }: { children: (state: AppState) => ReactNode }) {
  const [loading, setLoading] = useState<Loading>({ kind: 'cargando' });
  const [cashHeld, setCashHeld] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([call('app.info'), call('setup.status'), loadSession(), call('devices.status'), call('updates.status')])
      .then(([info, setup, { operator, cash, sync }, devices, updates]) => {
        if (alive) setLoading({ kind: 'listo', state: { info, setup, operator, cash, devices, updates, sync } });
      })
      .catch((err: unknown) => { if (alive) setLoading({ kind: 'error', message: errorMessage(err) }); });

    const patch = (partial: Partial<Stored>) =>
      setLoading((prev) => (prev.kind === 'listo' ? { kind: 'listo', state: { ...prev.state, ...partial } } : prev));
    const offs = [
      onEvent('session.changed', (operator) => {
        patch({ operator, cash: null });
        // Con la contraseña pendiente main no atiende la caja: se pide cuando ya la cambió.
        if (operator && !operator.mustChangePassword) {
          call('cash.status').then((cash) => { if (alive) patch({ cash }); }).catch(() => undefined);
          call('cloud.sync').then((sync) => { if (alive) patch({ sync }); }).catch(() => undefined);
        }
      }),
      onEvent('cash.changed', (cash) => patch({ cash })),
      onEvent('cloud.sync', (sync) => patch({ sync })),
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
    cashHeld,
    holdCash: setCashHeld,
    setSetup: (setup) => setLoading((prev) => (prev.kind === 'listo' ? { kind: 'listo', state: { ...prev.state, setup } } : prev)),
  };
  return <AppStateContext.Provider value={value}>{children(value)}</AppStateContext.Provider>;
}

export function useAppState(): AppState {
  const state = useContext(AppStateContext);
  if (!state) throw new Error('useAppState fuera de AppStateProvider');
  return state;
}
