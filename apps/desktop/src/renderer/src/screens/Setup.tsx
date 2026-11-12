// Primera vez en esta PC. Por ahora en modo local; la activación con la cuenta del dueño
// (correo y contraseña de Supabase) es el paso 2 del plan y reemplaza este formulario.

import { useState, type FormEvent } from 'react';
import { Button, TextField } from '@pos/ui';
import { useAppState } from '../lib/app-state';
import { call, errorMessage } from '../lib/ipc';

export function Setup() {
  const { setSetup } = useAppState();
  const [storeName, setStoreName] = useState('');
  const [adminName, setAdminName] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const passwordError = password && (password.length < 6 || password.length > 64 || password.trim() === '')
    ? 'Debe tener de 6 a 64 caracteres.'
    : undefined;
  const password2Error = password2 && password2 !== password ? 'Las contraseñas no coinciden.' : undefined;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeName.trim() || !adminName.trim() || passwordError || password2Error || !password || password !== password2) {
      setError('Completa todos los campos.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setSetup(await call('setup.createLocal', { storeName, adminName, adminPassword: password }));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <main className="center-screen">
      <form className="card setup" onSubmit={submit} noValidate>
        <header>
          <h1>Configurar esta caja</h1>
          <p className="muted">Crea la tienda y el usuario administrador. Después podrás agregar cajeros.</p>
        </header>
        <TextField label="Nombre de la tienda" value={storeName} onChange={setStoreName} autoFocus />
        <TextField label="Nombre del administrador" value={adminName} onChange={setAdminName} />
        <div className="row-2">
          <TextField label="Contraseña del administrador" type="password" value={password} onChange={setPassword} errorMessage={passwordError} />
          <TextField label="Repite la contraseña" type="password" value={password2} onChange={setPassword2} errorMessage={password2Error} />
        </div>
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <Button type="submit" variant="primary" size="lg" isDisabled={busy}>Crear tienda</Button>
        <p className="muted small">Modo local, sin nube. La activación con la cuenta del dueño se agrega en el siguiente paso.</p>
      </form>
    </main>
  );
}
