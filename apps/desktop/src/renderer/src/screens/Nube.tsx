// Conectar esta caja con la nube (solo admin). Todavía no sincroniza: solo deja la caja activada.
// La ventana nunca ve el token: main inicia sesión, lo cifra y solo responde si está conectada.

import { useEffect, useState, type FormEvent } from 'react';
import type { CloudStatus } from '@pos/contracts';
import { Button, ConfirmDialog, TextField } from '@pos/ui';
import { useAppState } from '../lib/app-state';
import { call, errorMessage } from '../lib/ipc';
import { useToast } from '../lib/toast';

export function Nube() {
  const toast = useToast();
  const { setSetup } = useAppState();
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    call('cloud.status').then(setStatus).catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, [toast]);

  const refreshSetup = () => call('setup.status').then(setSetup).catch(() => undefined);

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await call('cloud.connect', { email, password }));
      toast.show('Caja conectada con la nube.');
      setEmail('');
      await refreshSetup();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPassword(''); // la contraseña no se queda en pantalla
      setBusy(false);
    }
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
        <p role="status">Esta versión no tiene la nube configurada.</p>
      ) : status.connected ? (
        <section aria-label="Estado de la nube">
          <p role="status">
            <span className="badge">Conectada</span>{' '}
            <strong>{status.storeName}</strong> ({status.email})
          </p>
          <p className="muted">Por ahora solo queda activada. El envío de datos llega en la siguiente tarea.</p>
          <div className="actions">
            <Button variant="danger" onPress={() => setLeaving(true)}>Desconectar</Button>
          </div>
        </section>
      ) : (
        <form className="user-form" onSubmit={(e) => { void connect(e); }} noValidate>
          <h2>Conectar con la nube</h2>
          <p className="muted">Usa el correo y la contraseña de la cuenta de la tienda, no los de un usuario de la caja.</p>
          <TextField label="Correo de la cuenta de la tienda" type="email" value={email} onChange={setEmail} autoFocus />
          <TextField label="Contraseña" type="password" value={password} onChange={setPassword} />
          {error ? <p role="alert" className="form-error">{error}</p> : null}
          <div className="actions">
            <Button variant="primary" type="submit" isDisabled={busy || email.trim() === '' || password === ''}>
              {busy ? 'Conectando…' : 'Conectar'}
            </Button>
          </div>
        </form>
      )}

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
