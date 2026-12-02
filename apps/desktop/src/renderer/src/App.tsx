import { useEffect } from 'react';
import { AppStateProvider, useAppState } from './lib/app-state';
import { onEvent } from './lib/ipc';
import { ScannerProvider } from './lib/scanner';
import { ToastProvider, useToast } from './lib/toast';
import { AbrirCaja } from './screens/AbrirCaja';
import { CambiarContrasena } from './screens/CambiarContrasena';
import { Login } from './screens/Login';
import { Setup } from './screens/Setup';
import { Shell } from './screens/Shell';

export function App() {
  return (
    <ToastProvider>
      <AppStateProvider>
        {(state) => (
          <ScannerProvider maxGapMs={state.devices.scanner.maxGapMs}>
            <Router />
          </ScannerProvider>
        )}
      </AppStateProvider>
    </ToastProvider>
  );
}

function Router() {
  const { info, setup, operator, cash, cashHeld } = useAppState();
  const toast = useToast();

  useEffect(() => {
    if (info.recoveredFromCrash) toast.show('La pantalla se cerró y se recuperó sola. Tu venta en curso sigue aquí.');
  }, [info.recoveredFromCrash, toast]);

  // Un aviso corto de la caja (por ejemplo, una comanda del celular). Es `role=status`: no roba el foco.
  useEffect(() => onEvent('commands.notice', ({ message }) => toast.show(message)), [toast]);

  // Un respaldo automático que cayó en la carpeta por omisión: aviso corto, una vez por respaldo.
  useEffect(() => {
    let seen: string | null = null;
    return onEvent('backup.changed', (status) => {
      const at = status.last?.createdAt ?? null;
      if (at !== null && at !== seen && status.warning) toast.show(status.warning, 'error');
      seen = at;
    });
  }, [toast]);

  if (!setup.configured) return <Setup />;
  if (!operator) return <Login />;
  if (operator.mustChangePassword) return <CambiarContrasena operator={operator} />;
  if (!cash) return <div className="splash">Abriendo la caja…</div>;
  if (!cash.session && !cashHeld) return <AbrirCaja operator={operator} />;
  return <Shell operator={operator} />;
}
