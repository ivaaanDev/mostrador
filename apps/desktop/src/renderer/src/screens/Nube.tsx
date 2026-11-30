// Conectar esta caja con la nube y ver cómo va el envío (solo admin).
// La ventana nunca ve el token ni el contenido de las ventas: main inicia sesión, lo cifra y solo responde conteos.

import { useEffect, useState, type FormEvent } from 'react';
import type { CloudStatus, MobilePendingUser, StuckChange } from '@pos/contracts';
import { Button, ConfirmDialog, TextField } from '@pos/ui';
import { useAppState } from '../lib/app-state';
import { PosError, call, errorMessage } from '../lib/ipc';
import { QrCode } from '../lib/qr';
import { syncLabel } from '../lib/sync-label';
import { useToast } from '../lib/toast';

const ENTITY_LABEL: Record<string, string> = {
  operators: 'Usuario', departments: 'Departamento', products: 'Producto', stock_movements: 'Movimiento de existencia',
  ticket_events: 'Evento de ticket', sales: 'Venta', sale_lines: 'Renglón de venta', sale_refunds: 'Devolución o cancelación',
  sale_refund_lines: 'Renglón devuelto', cash_sessions: 'Caja', cash_movements: 'Entrada o salida de efectivo', audit_log: 'Bitácora',
};

const when = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' });
};

export function Nube() {
  const toast = useToast();
  const { setSetup, sync } = useAppState();
  const [stuck, setStuck] = useState<StuckChange[]>([]);
  const [mobilePending, setMobilePending] = useState<MobilePendingUser[]>([]);
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  // Otra caja ya está conectada (ADR-017): `step` 1 muestra el aviso; 2, la confirmación del reemplazo.
  const [otherBox, setOtherBox] = useState<{ message: string; step: 1 | 2 } | null>(null);

  useEffect(() => {
    call('cloud.status').then(setStatus).catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, [toast]);

  // La lista de atorados se vuelve a pedir cada vez que cambia su cantidad.
  useEffect(() => {
    if (sync.stuck === 0) return;
    call('cloud.stuck').then(setStuck).catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, [sync.stuck, toast]);

  // Usuarios del celular con un cambio que aún no llega a la nube: se vuelve a pedir en cada cambio del envío.
  const connected = status?.connected === true;
  useEffect(() => {
    if (!connected) return;
    call('cloud.mobilePending').then(setMobilePending).catch(() => undefined);
  }, [connected, sync.state, sync.pending, sync.lastSyncAt]);

  const retry = (ids?: number[]) => {
    call('cloud.retryStuck', ids ? { ids } : {})
      .then(() => toast.show('Listo, se vuelven a enviar.'))
      .catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  };

  const refreshSetup = () => call('setup.status').then(setSetup).catch(() => undefined);

  const connect = async (e: FormEvent | null, replace = false) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    let keepPassword = false;
    try {
      const reconnecting = sync.state === 'reconectar';
      setStatus(await call('cloud.connect', replace ? { email, password, replace: true } : { email, password }));
      toast.show(replace ? 'Esta caja reemplazó a la otra.' : reconnecting ? 'Nube reconectada.' : 'Caja conectada con la nube.');
      setOtherBox(null);
      setEmail('');
      await refreshSetup();
    } catch (err) {
      if (err instanceof PosError && err.code === 'OTRA_CAJA') {
        // La contraseña se queda solo mientras el aviso está abierto; se borra al cancelar o al terminar.
        keepPassword = true;
        setOtherBox({ message: err.message, step: 1 });
      } else {
        setOtherBox(null);
        setError(errorMessage(err));
      }
    } finally {
      if (!keepPassword) setPassword(''); // la contraseña no se queda en pantalla
      setBusy(false);
    }
  };

  const cancelReplace = () => {
    setOtherBox(null);
    setPassword('');
  };

  const disconnect = () => {
    setLeaving(false);
    call('cloud.disconnect')
      .then((next) => { setStatus(next); toast.show('Caja desconectada de la nube.'); return refreshSetup(); })
      .catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Nube</h1>
        <p className="muted">La caja sigue vendiendo sin internet. La nube guarda una copia y alimenta el celular.</p>
      </header>

      {status === null ? null : !status.configured ? (
        <>
          <p role="status">Esta versión no tiene la nube configurada.</p>
          <p className="muted" data-testid="nube-sin-codigo">
            El código de la tienda y el QR para vincular el celular aparecen cuando la caja se conecta con la nube.
          </p>
        </>
      ) : status.connected && sync.state !== 'reconectar' ? (
        <section aria-label="Estado de la nube">
          <p role="status">
            <span className="badge">Conectada</span>{' '}
            <strong>{status.storeName}</strong> ({status.email})
          </p>
          <p data-testid="nube-estado">
            Envío: <strong>{syncLabel(sync)}</strong>
            {sync.lastSyncAt ? <span className="muted"> · último envío {when(sync.lastSyncAt)}</span> : null}
          </p>
          <section aria-label="Vincular el celular" className="mobile-link">
            <h2>Vincular el celular</h2>
            {status.storeCode ? (
              <>
                <p className="muted">
                  {status.mobileUrl
                    ? 'En el celular, escanea este QR y entra con tu usuario y tu contraseña de la caja (solo si tienes acceso desde el celular).'
                    : 'En el celular, escribe este código de la tienda cuando te lo pida.'}
                </p>
                <p className="store-code" data-testid="codigo-tienda" aria-label={`Código de la tienda: ${status.storeCode.split('').join(' ')}`}>
                  {status.storeCode}
                </p>
                {status.mobileUrl ? (
                  <>
                    <div className="qr-box"><QrCode text={status.mobileUrl} label="QR para abrir el celular con el código de la tienda" /></div>
                    <p className="url">{status.mobileUrl}</p>
                  </>
                ) : null}
              </>
            ) : (
              <p className="muted" data-testid="codigo-pendiente">
                El código de la tienda todavía no está disponible. Revisa el internet y abre esta pestaña otra vez.
              </p>
            )}
          </section>
          {mobilePending.length > 0 ? (
            <section aria-label="Usuarios del celular pendientes" data-testid="celular-pendientes">
              <h2>Usuarios del celular pendientes</h2>
              <p className="muted">Estos cambios ya se aplicaron en la caja. Falta avisarle al celular; se reintenta solo en cuanto haya internet.</p>
              <ul className="users">
                {mobilePending.map((u) => (
                  <li key={u.name} className="user-row">
                    <div className="user-main">
                      <strong>{u.name}</strong>
                      <span className="badge" data-tone={u.error ? 'error' : 'warn'}>{u.error ?? 'Esperando internet'}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {sync.stuck > 0 && stuck.length > 0 ? (
            <section aria-label="Cambios atorados">
              <h2>Cambios atorados</h2>
              <p className="muted">La nube no aceptó estos cambios. Las ventas y el efectivo de la caja no se afectan. Si se repite, llama a soporte.</p>
              <table className="table">
                <thead><tr><th>Qué era</th><th>Cuándo</th><th>Error</th><th>Intentos</th><th /></tr></thead>
                <tbody>
                  {stuck.map((c) => (
                    <tr key={c.id}>
                      <td>{ENTITY_LABEL[c.entity] ?? c.entity}</td>
                      <td>{when(c.createdAt)}</td>
                      <td>{c.error}</td>
                      <td>{c.attempts}</td>
                      <td><Button onPress={() => retry([c.id])}>Reintentar</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="actions"><Button onPress={() => retry()}>Reintentar todos</Button></div>
            </section>
          ) : null}
          <div className="actions">
            <Button variant="danger" onPress={() => setLeaving(true)}>Desconectar</Button>
          </div>
        </section>
      ) : (
        <form className="user-form" onSubmit={(e) => { void connect(e); }} noValidate>
          <h2>{sync.state === 'reconectar' ? 'Reconecta la nube' : 'Conectar con la nube'}</h2>
          {sync.state === 'reconectar' ? (
            <p role="status">La sesión con la nube ya no sirve. Lo pendiente se envía al reconectar; no se pierde nada.</p>
          ) : null}
          <p className="muted">Usa el correo y la contraseña de la cuenta de la tienda, no los de un usuario de la caja.</p>
          <TextField label="Correo de la cuenta de la tienda" type="email" value={email} onChange={setEmail} autoFocus />
          <TextField label="Contraseña" type="password" value={password} onChange={setPassword} />
          {error ? <p role="alert" className="form-error">{error}</p> : null}
          <div className="actions">
            <Button variant="primary" type="submit" isDisabled={busy || email.trim() === '' || password === ''}>
              {busy ? 'Conectando…' : sync.state === 'reconectar' ? 'Reconectar' : 'Conectar'}
            </Button>
          </div>
        </form>
      )}

      <ConfirmDialog
        isOpen={otherBox?.step === 1}
        title="Hay otra caja conectada"
        message={<>{otherBox?.message} Solo una caja puede estar conectada a la tienda.</>}
        confirmLabel="Reemplazar por esta caja"
        cancelLabel="Cancelar"
        tone="danger"
        onCancel={cancelReplace}
        onConfirm={() => setOtherBox((o) => (o ? { ...o, step: 2 } : o))}
      />
      <ConfirmDialog
        isOpen={otherBox?.step === 2}
        title="¿Reemplazar la otra caja?"
        message={<>La otra caja dejará de recibir comandos del celular y de enviar a la nube. ¿Reemplazar?</>}
        confirmLabel="Sí, reemplazar"
        cancelLabel="Cancelar"
        tone="danger"
        onCancel={cancelReplace}
        onConfirm={() => { void connect(null, true); }}
      />
      <ConfirmDialog
        isOpen={leaving}
        title="Desconectar de la nube"
        message={<>La caja dejará de estar ligada a la nube. Tus datos en la caja no se borran. Para volver a conectarla necesitarás la contraseña de la cuenta de la tienda.</>}
        confirmLabel="Desconectar"
        tone="danger"
        onCancel={() => setLeaving(false)}
        onConfirm={disconnect}
      />
    </div>
  );
}
