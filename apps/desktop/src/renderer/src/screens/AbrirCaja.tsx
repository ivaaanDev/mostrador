// «¿Efectivo inicial en caja?»: aparece al comenzar el turno si no hay caja abierta.
// La ventana convierte a centavos enteros; main vuelve a validar y decide.

import { useState, type FormEvent } from 'react';
import { can, parsePesos } from '@pos/core';
import type { CurrentOperator } from '@pos/contracts';
import { Button, TextField } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';
import { Nube } from './Nube';

const MAX_CENTS = 10_000_000;

export function AbrirCaja({ operator }: { operator: CurrentOperator }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // La admin puede entrar a «Nube» sin abrir una caja (para desconectar o reemplazar la caja).
  const [showCloud, setShowCloud] = useState(false);

  const cents = parsePesos(text);
  const fieldError = text.trim() !== '' && (cents === null || cents > MAX_CENTS)
    ? 'Escribe un monto válido, por ejemplo 500 o 500.50.'
    : undefined;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (cents === null || cents > MAX_CENTS) {
      setError('Escribe con cuánto dinero empieza la caja. Si empieza sin dinero, escribe 0.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await call('cash.open', { openingCents: cents });
      // El evento cash.changed cambia de pantalla.
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  if (showCloud && can(operator, 'admin.configuracion')) {
    return (
      <main className="center-screen">
        <div className="card">
          <Nube />
          <div className="actions">
            <Button variant="ghost" onPress={() => setShowCloud(false)}>Volver</Button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="center-screen">
      <form className="card setup" onSubmit={(e) => { void submit(e); }} noValidate>
        <header>
          <h1>¿Efectivo inicial en caja?</h1>
          <p className="muted">Hola, {operator.name}. Cuenta el dinero del cajón y escríbelo aquí.</p>
        </header>
        <TextField
          label="Efectivo inicial"
          description="En pesos. Si la caja empieza sin dinero, escribe 0."
          inputMode="decimal"
          placeholder="0.00"
          value={text}
          onChange={(v) => { setText(v); setError(null); }}
          errorMessage={fieldError}
          autoFocus
        />
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <div className="actions">
          <Button type="submit" variant="primary" size="lg" isDisabled={busy}>Abrir caja</Button>
          <Button variant="ghost" isDisabled={busy} onPress={() => { call('auth.logout').catch((err: unknown) => setError(errorMessage(err))); }}>
            Cambiar de usuario
          </Button>
          {can(operator, 'admin.configuracion') ? (
            <Button variant="ghost" isDisabled={busy} onPress={() => setShowCloud(true)}>Nube</Button>
          ) : null}
        </div>
      </form>
    </main>
  );
}
