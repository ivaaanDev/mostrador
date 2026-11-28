-- E3 · Código de tienda y cierre de sesiones del celular.
--
-- stores.code: 6 caracteres sin ambiguos (sin 0, O, 1, I, L). Entra en el correo sintético de los usuarios del
-- celular (<usuario>.<codigo>@pos.invalid) y en el QR que vincula el celular. Se genera solo al crear la tienda y
-- NUNCA cambia: cambiarlo rompería el correo de todos los usuarios.

create or replace function public.generate_store_code()
returns text
language plpgsql set search_path = ''
as $$
declare
  v_alphabet constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  v_code text;
  v_try int := 0;
begin
  loop
    v_code := '';
    for i in 1..6 loop
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.stores s where s.code = v_code);
    v_try := v_try + 1;
    if v_try > 50 then
      raise exception 'No se pudo generar un código de tienda único';
    end if;
  end loop;
  return v_code;
end;
$$;

revoke execute on function public.generate_store_code() from public, anon, authenticated;

alter table public.stores add column code text;
update public.stores set code = public.generate_store_code() where code is null;
alter table public.stores
  alter column code set not null,
  alter column code set default public.generate_store_code(),
  add constraint stores_code_format check (code ~ '^[2-9A-HJKMNP-Z]{6}$'),
  add constraint stores_code_unique unique (code);

-- El dueño puede hacer UPDATE en su tienda (nombre, zona horaria), pero el código queda congelado.
create or replace function public.freeze_store_code()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.code is distinct from old.code then
    raise exception 'stores: el código de la tienda no se cambia' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger stores_code_frozen before update on public.stores
  for each row execute function public.freeze_store_code();

-- ------------------------------------------------------------------ cerrar las sesiones de un usuario del celular
-- La llama la Edge Function sync-user (llave service_role) al desactivar a alguien o quitarle el acceso.
-- El baneo impide renovar; esto borra las sesiones y los refresh tokens que ya existían.
create or replace function public.revoke_mobile_sessions(p_user uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  delete from auth.refresh_tokens where user_id::text = p_user::text;
  delete from auth.sessions where user_id = p_user;
end;
$$;

revoke execute on function public.revoke_mobile_sessions(uuid) from public, anon, authenticated;
grant execute on function public.revoke_mobile_sessions(uuid) to service_role;
