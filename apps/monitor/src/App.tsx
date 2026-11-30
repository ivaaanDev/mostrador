import { useEffect, useMemo, useState } from 'react';
import { LoginError, loadProfile } from './data/auth';
import { createSupabaseSource } from './data/source-supabase';
import type { Profile } from './data/types';
import { supabase } from './lib/supabase';
import { UpdateBanner } from './components/UpdateBanner';
import { Login } from './screens/Login';
import { Shell } from './screens/Shell';

type Phase = { readonly name: 'loading' } | { readonly name: 'login'; readonly notice: string | null } | { readonly name: 'ready'; readonly profile: Profile };

export function App() {
  const source = useMemo(() => (supabase ? createSupabaseSource(supabase) : null), []);
  const [phase, setPhase] = useState<Phase>({ name: 'loading' });

  useEffect(() => {
    if (!source || !supabase) return undefined;
    let alive = true;
    void (async () => {
      if (!(await source.currentUserId())) return alive && setPhase({ name: 'login', notice: null });
      try {
        const profile = await loadProfile(source);
        if (alive) setPhase({ name: 'ready', profile });
      } catch (e) {
        // Sin internet al abrir: no se cierra la sesión; se vuelve a intentar al recuperar la red.
        if (alive) setPhase({ name: 'login', notice: e instanceof LoginError ? e.text : null });
      }
    })();
    // Si la sesión termina (la renovación falló porque desactivaron al usuario), se vuelve al inicio.
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') setPhase((p) => (p.name === 'ready' ? { name: 'login', notice: 'Tu sesión terminó. Entra de nuevo.' } : p));
    });
    return () => { alive = false; data.subscription.unsubscribe(); };
  }, [source]);

  if (!source) {
    return (
      <main className="m-center">
        <section className="m-card">
          <h1>Falta configurar la conexión</h1>
          <p className="m-muted">
            Copia <code>apps/monitor/.env.example</code> como <code>.env.local</code> y llena la URL y la llave
            publicable del proyecto de Supabase.
          </p>
        </section>
      </main>
    );
  }
  return (
    <>
      <UpdateBanner />
      {phase.name === 'loading' ? <main className="m-center m-muted">Cargando…</main> : null}
      {phase.name === 'login' ? <Login source={source} notice={phase.notice} onSignedIn={(profile) => setPhase({ name: 'ready', profile })} /> : null}
      {phase.name === 'ready' ? (
        <Shell
          source={source} profile={phase.profile}
          onSignedOut={(notice) => { void source.signOut(); setPhase({ name: 'login', notice }); }}
        />
      ) : null}
    </>
  );
}
