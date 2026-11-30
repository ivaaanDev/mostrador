// Encabezado con el estado de la caja y las pestañas que el usuario puede usar (can() de @pos/core).
// Cada minuto revisa que el usuario siga activo y con acceso; si no, cierra la sesión con el motivo.

import { useEffect, useState } from 'react';
import { Button } from '@pos/ui';
import { LoginError, loadProfile } from '../data/auth';
import { cashLinkStatus, latestHeartbeat } from '../data/device';
import { SCREEN_LABELS, visibleScreens, type ScreenId } from '../data/permissions';
import type { MonitorSource } from '../data/source';
import type { Profile } from '../data/types';
import type { ScreenCtx } from '../lib/context';
import { useLive, useNow } from '../lib/live';
import { useOnline } from '../lib/online';
import { Bitacora } from './Bitacora';
import { Caja } from './Caja';
import { Comanda } from './Comanda';
import { Corte } from './Corte';
import { Hoy } from './Hoy';
import { Ventas } from './Ventas';

const SCREENS: Record<ScreenId, (ctx: ScreenCtx) => React.JSX.Element> = {
  hoy: (c) => <Hoy {...c} />, ventas: (c) => <Ventas {...c} />, corte: (c) => <Corte {...c} />,
  comanda: (c) => <Comanda {...c} />, caja: (c) => <Caja {...c} />, bitacora: (c) => <Bitacora {...c} />,
};

export function Shell({ source, profile, onSignedOut }: {
  readonly source: MonitorSource;
  readonly profile: Profile;
  readonly onSignedOut: (notice: string | null) => void;
}) {
  const screens = visibleScreens(profile);
  const [current, setCurrent] = useState<ScreenId>('hoy');
  const online = useOnline();
  const now = useNow(15_000);
  const devices = useLive(source, () => source.devices(), { fallbackMs: 30_000 });
  const lastSeenAt = devices.data ? latestHeartbeat(devices.data) : null;
  const link = cashLinkStatus(lastSeenAt, now);

  useEffect(() => {
    const check = () => {
      loadProfile(source, profile.store.code).catch((e: unknown) => { if (e instanceof LoginError) onSignedOut(e.text); });
    };
    const id = setInterval(check, 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
  }, [source, profile.store.code, onSignedOut]);

  const active: ScreenId = screens.includes(current) ? current : 'hoy';
  const ctx: ScreenCtx = { source, profile, lastSeenAt, online, now };

  return (
    <div className="m-shell">
      <header className="m-head">
        <div>
          <h1>{profile.store.name}</h1>
          <p className="m-sub">{profile.name}</p>
        </div>
        <Button variant="ghost" onPress={() => onSignedOut(null)}>Salir</Button>
      </header>
      {!online ? <p className="m-offline" role="status">Sin internet. No se puede mandar nada.</p> : null}
      {active !== 'hoy' ? <p className="m-link" data-connected={link.connected} role="status">{devices.data ? link.label : 'Revisando la caja…'}</p> : null}
      <main className="m-main">{SCREENS[active](ctx)}</main>
      <nav className="m-tabs" aria-label="Pantallas">
        {screens.map((id) => (
          <button key={id} type="button" className="m-tab" aria-current={id === active ? 'page' : undefined} onClick={() => setCurrent(id)}>
            {SCREEN_LABELS[id]}
          </button>
        ))}
      </nav>
    </div>
  );
}
