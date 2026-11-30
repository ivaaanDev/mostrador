// «Hay una versión nueva». Busca versión al abrir, al volver a la app y cada hora. Si la app se acaba de abrir
// y no hay nada escrito, se actualiza sola; si no, avisa sin robar el foco.

import { useRegisterSW } from 'virtual:pwa-register/react';
import { Button } from '@pos/ui';
import { UPDATE_CHECK_MS } from '../pwa.config';

const COLD_START_MS = 15_000;
const loadedAt = Date.now();
const isColdStart = (): boolean => Date.now() - loadedAt < COLD_START_MS;

function typing(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

export function UpdateBanner() {
  const { needRefresh: [needRefresh], updateServiceWorker } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => { if (navigator.onLine) void registration.update().catch(() => undefined); };
      setInterval(check, UPDATE_CHECK_MS);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    },
    onNeedRefresh() {
      if (isColdStart() && !typing()) void updateServiceWorker(true);
    },
  });
  if (!needRefresh) return null;
  return (
    <div className="m-update" role="status">
      <span>Hay una versión nueva.</span>
      <Button variant="primary" onPress={() => { void updateServiceWorker(true); }}>Actualizar</Button>
    </div>
  );
}
