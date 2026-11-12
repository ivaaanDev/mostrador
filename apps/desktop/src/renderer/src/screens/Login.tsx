// «Comenzar nuevo turno»: se elige el usuario y se escribe la contraseña. main decide todo
// (contraseña, bloqueo por intentos, si hay que cambiarla); aquí solo se muestra lo que responde.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { isPasswordScan, type PasswordKey } from '@pos/core';
import type { OperatorSummary } from '@pos/contracts';
import { Button, TextField } from '@pos/ui';
import { useAppState } from '../lib/app-state';
import { call, errorMessage } from '../lib/ipc';

export function Login() {
  const { setup, devices } = useAppState();
  const maxGapMs = devices.scanner.maxGapMs;
  const [operators, setOperators] = useState<OperatorSummary[] | null>(null);
  const [selected, setSelected] = useState<OperatorSummary | null>(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  /** Teclas de la ráfaga en curso, para distinguir un lector de código de barras de una persona. */
  const burst = useRef<PasswordKey[]>([]);

  useEffect(() => {
    call('auth.operators')
      .then((list) => {
        setOperators(list);
        if (list.length === 1) setSelected(list[0] ?? null);
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }, []);

  // El campo se deshabilita mientras main verifica; al terminar (acierte o no) el foco vuelve a él.
  useEffect(() => {
    if (!busy) field.current?.focus();
  }, [busy, selected]);

  const pick = (op: OperatorSummary | null) => {
    setSelected(op);
    setPassword('');
    setError(null);
    setNotice(null);
    burst.current = [];
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!selected || busy || password === '') return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await call('auth.login', { operatorId: selected.id, password });
      // El evento session.changed cambia de pantalla.
    } catch (err) {
      setError(errorMessage(err));
      setPassword('');
      setBusy(false);
    }
  };

  /**
   * Un lector de código de barras que cae aquí no es un intento: se limpia el campo y no se llama a main.
   * Es escaneo solo con 8 caracteres o más, todos rápidos, y Enter. Una contraseña corta tecleada rápido sí se envía.
   * La seguridad real es el bloqueo por intentos de main; esto solo evita gastar un intento por accidente.
   */
  const onKeyDown = (e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; preventDefault(): void }) => {
    const at = performance.now();
    if (e.key === 'Enter') {
      burst.current.push({ key: 'Enter', at });
      if (isPasswordScan(burst.current, maxGapMs)) {
        e.preventDefault(); // que Enter no envíe el formulario
        setPassword('');
        setError(null);
        setNotice('Eso parece un código de barras. Escribe tu contraseña.');
      }
      burst.current = [];
      return;
    }
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) {
      if (e.key === 'Backspace' || e.key === 'Delete') burst.current = [];
      return;
    }
    const last = burst.current.at(-1);
    if (last && at - last.at > maxGapMs) burst.current = []; // pausa de persona: otra ráfaga
    burst.current.push({ key: e.key, at });
  };

  return (
    <main className="center-screen">
      <section className="card login">
        <header>
          <p className="muted">{setup.storeName}</p>
          <h1>Comenzar nuevo turno</h1>
          <p className="muted">{selected ? `Hola, ${selected.name}. Escribe tu contraseña.` : '¿Quién va a usar la caja?'}</p>
        </header>

        {!selected ? (
          <div className="operator-grid">
            {(operators ?? []).map((op) => (
              <Button key={op.id} size="lg" onPress={() => pick(op)}>
                <span className="operator">
                  <strong>{op.name}</strong>
                  <small>{op.role === 'admin' ? 'Administrador' : 'Cajero'}</small>
                </span>
              </Button>
            ))}
          </div>
        ) : (
          <form className="login-form" onSubmit={(e) => { void submit(e); }} noValidate>
            <TextField
              label="Contraseña"
              type="password"
              value={password}
              onChange={(v) => { setPassword(v); setError(null); setNotice(null); }}
              onKeyDown={onKeyDown}
              inputRef={field}
              isDisabled={busy}
              autoFocus
            />
            <Button type="submit" variant="primary" size="lg" isDisabled={busy || password === ''}>Entrar</Button>
            {(operators?.length ?? 0) > 1 ? (
              <Button variant="ghost" onPress={() => pick(null)}>Cambiar de usuario</Button>
            ) : null}
          </form>
        )}
        {notice ? <p className="notice" role="status">{notice}</p> : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
      </section>
    </main>
  );
}
