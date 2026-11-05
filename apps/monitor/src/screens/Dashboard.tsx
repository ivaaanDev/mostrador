// Tablero — ESQUELETO. Comprueba sesión y membresía (RLS). Las tarjetas se llenan en el paso 8 de
// docs/PLAN.md, cuando la caja ya sincroniza ventas, caja, inventario y bitácora (paso 7).

import { useEffect, useState } from 'react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { Button } from '@pos/ui';

interface Membership {
  readonly role: 'owner' | 'viewer';
  readonly store: { readonly id: string; readonly name: string } | null;
}

export function Dashboard({ client, session }: { client: SupabaseClient; session: Session }) {
  const [memberships, setMemberships] = useState<Membership[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    client
      .from('store_members')
      .select('role, store:stores(id, name)')
      .then(({ data, error: err }) => {
        if (err) setError('No se pudo leer tu tienda. Revisa tu conexión.');
        else setMemberships((data ?? []) as unknown as Membership[]);
      });
  }, [client]);

  const store = memberships?.[0]?.store ?? null;

  return (
    <div className="m-shell">
      <header className="m-head">
        <div>
          <h1>{store?.name ?? 'Monitor'}</h1>
          <p className="m-sub">{session.user.email}</p>
        </div>
        <Button variant="ghost" onPress={() => { void client.auth.signOut(); }}>Salir</Button>
      </header>

      <main className="m-main">
        {error ? <p className="m-error">{error}</p> : null}
        {memberships && memberships.length === 0 ? (
          <section className="m-card">
            <h2>Tu cuenta no tiene tienda asignada</h2>
            <p className="m-muted">Pide al administrador que te invite desde la caja.</p>
          </section>
        ) : null}
        {store ? (
          <>
            <section className="m-card">
              <h2>Vendido hoy</h2>
              <p className="m-muted">Aparece cuando la caja empiece a sincronizar sus ventas.</p>
            </section>
            <section className="m-card">
              <h2>Bitácora</h2>
              <p className="m-muted">Cancelaciones, descuentos, gastos, retiros y cortes, con quién y a qué hora.</p>
            </section>
            <section className="m-card">
              <h2>Por surtir</h2>
              <p className="m-muted">Productos por debajo de su mínimo.</p>
            </section>
          </>
        ) : null}
      </main>
    </div>
  );
}
