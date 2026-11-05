// Inicio de sesión del dueño (o de quien él invite) con correo y contraseña.
// La sesión queda guardada en el celular: no se vuelve a pedir hasta cerrar sesión.

import { useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Button, TextField } from '@pos/ui';

export function Login({ client }: { client: SupabaseClient }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const { error } = await client.auth.signInWithPassword({ email: email.trim(), password });
    if (error) setMessage({ tone: 'error', text: 'Correo o contraseña incorrectos.' });
    setBusy(false);
  };

  const reset = async () => {
    if (!email.trim()) {
      setMessage({ tone: 'error', text: 'Escribe tu correo para enviarte el enlace.' });
      return;
    }
    const { error } = await client.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin });
    setMessage(error
      ? { tone: 'error', text: 'No se pudo enviar el correo. Intenta más tarde.' }
      : { tone: 'info', text: 'Te enviamos un enlace para cambiar tu contraseña.' });
  };

  return (
    <main className="m-center">
      <form className="m-card" onSubmit={submit} noValidate>
        <header>
          <h1>Mostrador</h1>
          <p className="m-muted">Entra con la cuenta que te dio de alta el administrador.</p>
        </header>
        <TextField label="Correo" type="email" value={email} onChange={setEmail} autoFocus />
        <TextField label="Contraseña" type="password" value={password} onChange={setPassword} />
        {message ? <p className={message.tone === 'error' ? 'm-error' : 'm-muted'} role="status">{message.text}</p> : null}
        <Button type="submit" variant="primary" size="lg" isDisabled={busy || !email || !password}>Entrar</Button>
        <Button variant="ghost" onPress={() => { void reset(); }}>Olvidé mi contraseña</Button>
      </form>
    </main>
  );
}
