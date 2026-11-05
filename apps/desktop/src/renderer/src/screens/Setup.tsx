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
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pinError = pin && !/^\d{4,6}$/.test(pin) ? 'El PIN es de 4 a 6 dígitos.' : undefined;
  const pin2Error = pin2 && pin2 !== pin ? 'Los PIN no coinciden.' : undefined;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeName.trim() || !adminName.trim() || pinError || pin2Error || !pin || pin !== pin2) {
      setError('Completa todos los campos.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setSetup(await call('setup.createLocal', { storeName, adminName, adminPin: pin }));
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
          <TextField label="PIN del administrador" type="password" inputMode="numeric" value={pin} onChange={setPin} errorMessage={pinError} />
          <TextField label="Repite el PIN" type="password" inputMode="numeric" value={pin2} onChange={setPin2} errorMessage={pin2Error} />
        </div>
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <Button type="submit" variant="primary" size="lg" isDisabled={busy}>Crear tienda</Button>
        <p className="muted small">Modo local, sin nube. La activación con la cuenta del dueño se agrega en el siguiente paso.</p>
      </form>
    </main>
  );
}
