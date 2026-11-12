import { useEffect } from 'react';
import { AppStateProvider, useAppState } from './lib/app-state';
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
  const { info, setup, operator, cash } = useAppState();
  const toast = useToast();

  useEffect(() => {
    if (info.recoveredFromCrash) toast.show('La pantalla se cerró y se recuperó sola. Tu venta en curso sigue aquí.');
  }, [info.recoveredFromCrash, toast]);

  if (!setup.configured) return <Setup />;
  if (!operator) return <Login />;
  if (operator.mustChangePassword) return <CambiarContrasena operator={operator} />;
  if (!cash) return <div className="splash">Abriendo la caja…</div>;
  if (!cash.session) return <AbrirCaja operator={operator} />;
  return <Shell operator={operator} />;
}
