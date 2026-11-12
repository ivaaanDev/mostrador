// Se muestra cuando el admin puso o restableció la contraseña: mientras no la cambie,
// main solo atiende «cambiar contraseña» y «cerrar sesión».

import { useState, type FormEvent } from 'react';
import type { CurrentOperator } from '@pos/contracts';
import { Button, TextField } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';

export function CambiarContrasena({ operator }: { operator: CurrentOperator }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const nextError = next && (next.length < 6 || next.length > 64 || next.trim() === '')
    ? 'Debe tener de 6 a 64 caracteres.'
    : next && next === current ? 'Debe ser distinta de la actual.' : undefined;
  const againError = again && again !== next ? 'Las contraseñas no coinciden.' : undefined;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!current || !next || nextError || againError || next !== again) {
      setError('Completa todos los campos.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await call('auth.changePassword', { current, next });
      // El evento session.changed cambia de pantalla.
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <main className="center-screen">
      <form className="card setup" onSubmit={(e) => { void submit(e); }} noValidate>
        <header>
          <h1>Elige tu contraseña nueva</h1>
          <p className="muted">Hola, {operator.name}. Tu contraseña es temporal. Elige una que solo tú sepas.</p>
        </header>
        <TextField label="Contraseña actual" type="password" value={current} onChange={setCurrent} autoFocus />
        <TextField label="Contraseña nueva" type="password" value={next} onChange={setNext} errorMessage={nextError} />
        <TextField label="Repite la contraseña nueva" type="password" value={again} onChange={setAgain} errorMessage={againError} />
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <div className="actions">
          <Button type="submit" variant="primary" size="lg" isDisabled={busy}>Guardar contraseña</Button>
          <Button variant="ghost" isDisabled={busy} onPress={() => { call('auth.logout').catch((err: unknown) => setError(errorMessage(err))); }}>
            Cambiar de usuario
          </Button>
        </div>
      </form>
    </main>
  );
}
