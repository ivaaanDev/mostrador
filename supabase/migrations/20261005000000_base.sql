-- Base de la nube: tiendas, quién puede verlas y qué equipos (cajas) están activados.
-- Los cajeros NO son usuarios de Supabase: entran con PIN en la caja. Aquí solo existen
-- el dueño ('owner') y las personas que él invite a ver el monitor ('viewer').
--
-- Convención: toda tabla de negocio que se agregue después lleva store_id y RLS con is_store_member().

create type public.member_role as enum ('owner', 'viewer');

create table public.stores (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 80),
  timezone text not null default 'America/Mexico_City',
  created_at timestamptz not null default now()
);

create table public.store_members (
  store_id uuid not null references public.stores (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.member_role not null default 'viewer',
  created_at timestamptz not null default now(),
  primary key (store_id, user_id)
);
create index store_members_user_idx on public.store_members (user_id);

create table public.devices (
  id uuid primary key,                          -- lo genera la caja (device_id local)
  store_id uuid not null references public.stores (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  activated_by uuid references auth.users (id),
  activated_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);
create index devices_store_idx on public.devices (store_id);

-- ------------------------------------------------------------------ funciones para RLS
-- security definer + search_path vacío: evita recursión de políticas y secuestro de esquema.

create or replace function public.is_store_member(p_store uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.store_members m
    where m.store_id = p_store and m.user_id = (select auth.uid())
  );
$$;

create or replace function public.is_store_owner(p_store uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.store_members m
    where m.store_id = p_store and m.user_id = (select auth.uid()) and m.role = 'owner'
  );
$$;

revoke execute on function public.is_store_member(uuid) from public, anon;
revoke execute on function public.is_store_owner(uuid) from public, anon;
grant execute on function public.is_store_member(uuid) to authenticated;
grant execute on function public.is_store_owner(uuid) to authenticated;

-- ------------------------------------------------------------------ alta de la tienda
-- La primera vez que el dueño activa la caja: crea la tienda y lo deja como 'owner'.
-- Solo si todavía no pertenece a ninguna tienda (evita tiendas basura).

create or replace function public.create_store(p_name text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_store uuid;
begin
  if v_user is null then
    raise exception 'Se requiere sesión';
  end if;
  if exists (select 1 from public.store_members where user_id = v_user) then
    raise exception 'Esta cuenta ya tiene una tienda';
  end if;
  insert into public.stores (name) values (p_name) returning id into v_store;
  insert into public.store_members (store_id, user_id, role) values (v_store, v_user, 'owner');
  return v_store;
end;
$$;

revoke execute on function public.create_store(text) from public, anon;
grant execute on function public.create_store(text) to authenticated;

-- ------------------------------------------------------------------ RLS

alter table public.stores enable row level security;
alter table public.store_members enable row level security;
alter table public.devices enable row level security;

create policy "miembros ven su tienda" on public.stores
  for select to authenticated using (public.is_store_member(id));

create policy "el dueño edita su tienda" on public.stores
  for update to authenticated using (public.is_store_owner(id)) with check (public.is_store_owner(id));

create policy "cada quien ve su membresía y el dueño ve las de su tienda" on public.store_members
  for select to authenticated using (user_id = (select auth.uid()) or public.is_store_owner(store_id));

create policy "el dueño invita" on public.store_members
  for insert to authenticated with check (public.is_store_owner(store_id) and role = 'viewer');

create policy "el dueño quita invitados" on public.store_members
  for delete to authenticated using (public.is_store_owner(store_id) and role = 'viewer');

create policy "miembros ven los equipos" on public.devices
  for select to authenticated using (public.is_store_member(store_id));

create policy "el dueño activa equipos" on public.devices
  for insert to authenticated with check (public.is_store_owner(store_id));

create policy "el dueño revoca equipos" on public.devices
  for update to authenticated using (public.is_store_owner(store_id)) with check (public.is_store_owner(store_id));
