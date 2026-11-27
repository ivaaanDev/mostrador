-- E2 · Permisos que faltaban para el envío real (el upsert de PostgREST).
--
-- PostgREST traduce `upsert` a `INSERT … ON CONFLICT (store_id, id) DO UPDATE SET <todas las columnas del payload>`,
-- y la llave (`store_id`, `id`) entra en ese SET. Postgres pide privilegio UPDATE sobre cada columna del SET, aunque el
-- valor no cambie. La prueba de integración de la E2 lo encontró en dos tablas:
--   · store_users: solo había UPDATE de columnas sueltas, sin la llave.
--   · sale_lines: no tenía UPDATE. Un renglón de venta nunca se edita, así que pasa a «solo agregar» como las otras
--     seis tablas y la caja lo manda con ON CONFLICT DO NOTHING.

-- ------------------------------------------------------------------ store_users
-- La llave se puede «escribir» (con el mismo valor), pero nunca cambiar: un trigger lo rechaza.
grant update (store_id, id) on public.store_users to authenticated;

create or replace function public.freeze_store_user_key()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.store_id is distinct from old.store_id or new.id is distinct from old.id then
    raise exception 'store_users: la llave (tienda, id) no se cambia' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger store_users_key_frozen before update on public.store_users
  for each row execute function public.freeze_store_user_key();

-- ------------------------------------------------------------------ sale_lines: solo agregar
do $$
declare t text;
begin
  foreach t in array array['sale_lines']
  loop
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.reject_change()', t || '_solo_agregar', t);
    execute format('create trigger %I before truncate on public.%I for each statement execute function public.reject_change()', t || '_no_truncate', t);
  end loop;
end $$;
