// Inicio de sesión: código de tienda (del QR o tecleado; se recuerda), usuario y contraseña.
// La sesión queda guardada en el celular y se renueva sola.

import { useState, type FormEvent } from 'react';
import { Button, TextField } from '@pos/ui';
import { initialStoreCode, LoginError, MESSAGES, signIn } from '../data/auth';
import type { MonitorSource } from '../data/source';
import type { Profile } from '../data/types';
import { useOnline } from '../lib/online';

const storage = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

export function Login({ source, notice, onSignedIn }: {
  readonly source: MonitorSource;
  readonly notice?: string | null;
  readonly onSignedIn: (profile: Profile) => void;
}) {
  const [code, setCode] = useState(() => initialStoreCode(window.location.search, storage()));
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState<string | null>(notice ?? null);
  const [busy, setBusy] = useState(false);
  const online = useOnline();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      onSignedIn(await signIn(source, { code, user, password }, { online: navigator.onLine, storage: storage() }));
    } catch (err) {
      setMessage(err instanceof LoginError ? err.text : MESSAGES.unknown);
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="m-center">
      <form className="m-card" onSubmit={(e) => { void submit(e); }} noValidate>
        <header>
          <h1>Mostrador</h1>
          <p className="m-muted">Entra con tu usuario de la caja.</p>
        </header>
        <TextField label="Código de la tienda" value={code} onChange={(v) => setCode(v.toUpperCase())} />
        <TextField label="Usuario" value={user} onChange={setUser} autoFocus={code !== ''} />
        <TextField label="Contraseña" type="password" value={password} onChange={setPassword} />
        {!online ? <p className="m-error" role="status">{MESSAGES.offline}</p> : null}
        {message ? <p className="m-error" role="status">{message}</p> : null}
        <Button type="submit" variant="primary" size="lg" isDisabled={busy || !online || !code || !user || !password}>
          {busy ? 'Entrando…' : 'Entrar'}
        </Button>
      </form>
    </main>
  );
}
