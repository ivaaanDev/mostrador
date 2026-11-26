-- E1 · Catálogo de permisos en SQL.
-- Espejo de packages/core/src/permissions.ts (única fuente de verdad). Una prueba de Vitest
-- (packages/core/src/permissions.sql.test.ts) lee ESTE archivo y falla si difiere en una clave,
-- una regla o un valor por defecto. Una clave por línea, con este formato exacto.

create table public.permission_catalog (
  key text primary key,
  cashier_rule text not null check (cashier_rule in ('siempre', 'configurable', 'nunca')),
  default_for_cashier boolean not null default false
);

insert into public.permission_catalog (key, cashier_rule, default_for_cashier) values
  ('venta.cobrar', 'siempre', false),
  ('venta.mayoreo', 'configurable', true),
  ('venta.borrarRenglon', 'configurable', true),
  ('venta.eliminarTicket', 'configurable', false),
  ('venta.articuloComun', 'configurable', false),
  ('venta.descuento', 'configurable', false),
  ('venta.verDelDia', 'configurable', true),
  ('venta.cancelar', 'configurable', false),
  ('venta.devolucion', 'configurable', false),
  ('caja.abrir', 'siempre', false),
  ('caja.entrada', 'configurable', true),
  ('caja.salida', 'configurable', false),
  ('caja.corte', 'configurable', true),
  ('reportes.ver', 'configurable', false),
  ('reportes.bitacora', 'nunca', false),
  ('inventario.ver', 'nunca', false),
  ('inventario.editar', 'nunca', false),
  ('inventario.ajustar', 'nunca', false),
  ('inventario.importar', 'nunca', false),
  ('admin.usuarios', 'nunca', false),
  ('admin.configuracion', 'nunca', false);

alter table public.permission_catalog enable row level security;
create policy "el catálogo es de lectura" on public.permission_catalog
  for select to authenticated using (true);
revoke all on public.permission_catalog from anon, authenticated;
grant select on public.permission_catalog to authenticated;

-- Misma lógica que can() de @pos/core:
--   admin → todo; 'siempre' → sí; 'nunca' → no (aunque esté en la lista); 'configurable' → si está en la lista.
--   Una clave que no existe → no.
create or replace function public.role_has_permission(p_role text, p_permissions jsonb, p_permission text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case
    when not exists (select 1 from public.permission_catalog c where c.key = p_permission) then false
    when p_role = 'admin' then true
    when p_role <> 'cajero' then false
    else (
      select case c.cashier_rule
        when 'siempre' then true
        when 'nunca' then false
        else coalesce(p_permissions, '[]'::jsonb) ? p_permission
      end
      from public.permission_catalog c where c.key = p_permission
    )
  end;
$$;

-- Tablas de la nube para saber quién es quién (la PC las llena; ver la migración siguiente).
create table public.store_users (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  name text not null,
  role text not null check (role in ('admin', 'cajero')),
  permissions jsonb not null default '[]'::jsonb,
  active boolean not null,
  mobile_access boolean not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  -- La llena la Edge Function sync-user (E3) con la llave secreta. La PC no puede escribirla.
  auth_user_id uuid unique references auth.users (id) on delete set null,
  received_at timestamptz not null default now(),
  primary key (store_id, id)
);

-- has_permission(usuario, permiso): lo mismo que can() de core, para un usuario de Auth del celular.
-- Un usuario desactivado, sin acceso al celular o que no existe → false.
-- Solo la llave secreta (Edge Functions y RPC de E3/E4) la llama directo.
create or replace function public.has_permission(p_user uuid, p_permission text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select public.role_has_permission(u.role, u.permissions, p_permission)
    from public.store_users u
    where u.auth_user_id = p_user and u.active and u.mobile_access
  ), false);
$$;

-- Tiendas que la sesión actual puede leer:
--   · la cuenta de la tienda (owner) ve todo lo de su tienda;
--   · un usuario del celular (store_users activo y con acceso) ve la suya, y si p_permissions no está vacío,
--     solo si tiene al menos uno de esos permisos.
-- Cualquier otra cosa (viewer viejo, desactivado, otra tienda, anon) → ninguna.
create or replace function public.my_stores_with(p_permissions text[] default '{}')
returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select m.store_id from public.store_members m
  where m.user_id = (select auth.uid()) and m.role = 'owner'
  union
  select u.store_id from public.store_users u
  where u.auth_user_id = (select auth.uid()) and u.active and u.mobile_access
    and (
      coalesce(cardinality(p_permissions), 0) = 0
      or exists (
        select 1 from unnest(p_permissions) p
        where public.role_has_permission(u.role, u.permissions, p)
      )
    );
$$;

create or replace function public.can_read(p_store uuid, p_permission text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_store in (select public.my_stores_with(array[p_permission]));
$$;

-- ¿Puede ver costos y ganancia? Igual que reportes.ver en la caja.
create or replace function public.can_see_cost(p_store uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_store in (select public.my_stores_with(array['reportes.ver']));
$$;

revoke execute on function public.role_has_permission(text, jsonb, text) from public, anon;
revoke execute on function public.has_permission(uuid, text) from public, anon, authenticated;
revoke execute on function public.my_stores_with(text[]) from public, anon;
revoke execute on function public.can_read(uuid, text) from public, anon;
revoke execute on function public.can_see_cost(uuid) from public, anon;
grant execute on function public.role_has_permission(text, jsonb, text) to authenticated;
grant execute on function public.has_permission(uuid, text) to service_role;
grant execute on function public.my_stores_with(text[]) to authenticated;
grant execute on function public.can_read(uuid, text) to authenticated;
grant execute on function public.can_see_cost(uuid) to authenticated;
