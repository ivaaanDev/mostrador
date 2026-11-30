-- E5 · Lo que le falta al celular para conectarse.
--
--   mobile_devices            → último latido de la caja (solo hora; sin nombre ni quién la activó)
--   mobile_open_cash          → la caja abierta (sin importes), para entradas y salidas con solo caja.entrada o caja.salida
--   mobile_open_ticket_events → eventos de los tickets que siguen abiertos (la bitácora, sin bajar toda la historia)
--   Realtime en `sales`       → Hoy y Ventas se enteran de una venta nueva sin esperar
--
-- Igual que las vistas de la E1: son de `postgres`, llevan su propio filtro con my_stores_with() y security_barrier.

create view public.mobile_devices with (security_barrier = true) as
  select d.store_id, d.id, d.last_seen_at
  from public.devices d
  where d.revoked_at is null
    and d.store_id in (select public.my_stores_with());

create view public.mobile_open_cash with (security_barrier = true) as
  select s.store_id, s.id, s.business_date, s.opened_at
  from public.cash_sessions s
  where s.closed_at is null
    and s.store_id in (select public.my_stores_with(array['caja.entrada', 'caja.salida', 'caja.corte']));

-- La misma regla que BitacoraService en la caja: abierto = ningún evento `cobrado` ni `ticket_eliminado`; sin `no_encontrado`.
create view public.mobile_open_ticket_events with (security_barrier = true) as
  select e.store_id, e.id, e.ticket_id, e.line_id, e.business_date, e.type, e.source, e.product_id, e.description,
         e.code, e.qty, e.unit_price_cents, e.previous_unit_price_cents, e.amount_cents, e.operator_id, e.created_at
  from public.ticket_events e
  where e.store_id in (select public.my_stores_with(array['reportes.bitacora']))
    and e.type <> 'no_encontrado'
    and not exists (
      select 1 from public.ticket_events c
      where c.store_id = e.store_id and c.ticket_id = e.ticket_id and c.type in ('cobrado', 'ticket_eliminado')
    );

revoke all on public.mobile_devices, public.mobile_open_cash, public.mobile_open_ticket_events from public, anon, authenticated;
grant select on public.mobile_devices, public.mobile_open_cash, public.mobile_open_ticket_events to authenticated;

-- Realtime respeta la política de lectura de `sales`: solo le llega a quien puede leerla.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sales'
     ) then
    alter publication supabase_realtime add table public.sales;
  end if;
end $$;
