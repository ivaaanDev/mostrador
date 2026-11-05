import { useEffect, useState } from 'react';
import type { OperatorSummary } from '@pos/contracts';
import { Button, PinPad } from '@pos/ui';
import { useAppState } from '../lib/app-state';
import { call, errorMessage } from '../lib/ipc';
import { useScanHandler } from '../lib/scanner';

export function Login() {
  const { setup } = useAppState();
  const [operators, setOperators] = useState<OperatorSummary[] | null>(null);
  const [selected, setSelected] = useState<OperatorSummary | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    call('auth.operators')
      .then((list) => {
        setOperators(list);
        if (list.length === 1) setSelected(list[0] ?? null);
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }, []);

  // Si alguien escanea en esta pantalla, los dígitos del código no deben quedar como PIN.
  useScanHandler(() => {
    setPin('');
    setError('Se leyó un código de barras. Primero inicia sesión con tu PIN.');
  });

  const submit = async (value: string) => {
    if (!selected || busy) return;
    setBusy(true);
    setError(null);
    try {
      await call('auth.login', { operatorId: selected.id, pin: value });
      // El evento session.changed cambia de pantalla.
    } catch (err) {
      setError(errorMessage(err));
      setPin('');
      setBusy(false);
    }
  };

  return (
    <main className="center-screen">
      <section className="card login">
        <header>
          <h1>{setup.storeName}</h1>
          <p className="muted">{selected ? `Hola, ${selected.name}. Escribe tu PIN.` : '¿Quién va a usar la caja?'}</p>
        </header>

        {!selected ? (
          <div className="operator-grid">
            {(operators ?? []).map((op) => (
              <Button key={op.id} size="lg" onPress={() => { setSelected(op); setError(null); }}>
                <span className="operator">
                  <strong>{op.name}</strong>
                  <small>{op.role === 'admin' ? 'Administrador' : 'Cajero'}</small>
                </span>
              </Button>
            ))}
          </div>
        ) : (
          <>
            <PinPad label="PIN" value={pin} onChange={(v) => { setPin(v); setError(null); }} onSubmit={submit} isDisabled={busy} />
            {(operators?.length ?? 0) > 1 ? (
              <Button variant="ghost" onPress={() => { setSelected(null); setPin(''); setError(null); }}>Cambiar de usuario</Button>
            ) : null}
          </>
        )}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
      </section>
    </main>
  );
}
