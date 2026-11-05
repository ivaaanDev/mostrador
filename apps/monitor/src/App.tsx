import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './lib/supabase';
import { Dashboard } from './screens/Dashboard';
import { Login } from './screens/Login';

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    if (!supabase) return undefined;
    supabase.auth.getSession().then(({ data }) => setSession(data.session)).catch(() => setSession(null));
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => data.subscription.unsubscribe();
  }, []);

  if (!supabase) {
    return (
      <main className="m-center">
        <section className="m-card">
          <h1>Falta configurar la conexión</h1>
          <p className="m-muted">
            Copia <code>apps/monitor/.env.example</code> como <code>.env.local</code> y llena la URL y la llave
            publicable del proyecto de Supabase del cliente.
          </p>
        </section>
      </main>
    );
  }
  if (session === undefined) return <main className="m-center m-muted">Cargando…</main>;
  if (!session) return <Login client={supabase} />;
  return <Dashboard client={supabase} session={session} />;
}
