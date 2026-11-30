-- Una sola caja conectada por tienda (ADR-017).
--
-- Todas las cajas de una tienda entran con la MISMA cuenta, así que el token no las distingue: solo el id del equipo.
--   · Una tienda tiene como máximo UN equipo activo (devices sin revoked_at). El índice único lo garantiza.
--   · register_device registra o reactiva el equipo. Si ya hay otro activo, responde `otra_caja` (con el último latido,
--     por la hora del servidor) y no cambia nada; con p_replace revoca al otro y registra este, en una sola operación.
--   · release_device: la caja libera su propio lugar al desconectarse.
--   · store_commands.resolved_by_device: quien marca un comando dice con qué equipo lo hace, y la nube no deja marcarlo
--     si ese equipo está revocado o no es de la tienda (candado contra la carrera con un reemplazo).

-- ------------------------------------------------------------------ limpieza
-- Donde hoy hay más de un equipo activo se queda el del latido más reciente; los demás quedan revocados.
update public.devices d
   set revoked_at = now()
 where d.revoked_at is null
   and exists (
     select 1 from public.devices o
     where o.store_id = d.store_id and o.revoked_at is null and o.id <> d.id
       and (coalesce(o.last_seen_at, o.activated_at), o.id) > (coalesce(d.last_seen_at, d.activated_at), d.id)
   );

create unique index devices_one_active_uq on public.devices (store_id) where revoked_at is null;

-- ------------------------------------------------------------------ registrar y reemplazar
create or replace function public.register_device(p_device uuid, p_store uuid, p_name text, p_replace boolean default false)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_own public.devices;
  v_other public.devices;
  v_replaced int := 0;
begin
  if v_user is null or not public.is_store_owner(p_store) then
    raise exception 'Equipo no encontrado' using errcode = 'P0002';
  end if;

  -- Dos registros a la vez en la misma tienda se atienden uno tras otro.
  perform 1 from public.stores s where s.id = p_store for update;

  select * into v_own from public.devices d where d.id = p_device;
  if found and v_own.store_id <> p_store then
    raise exception 'EQUIPO_DE_OTRA_TIENDA' using errcode = 'P0001';
  end if;

  select * into v_other from public.devices d
   where d.store_id = p_store and d.revoked_at is null and d.id <> p_device
   order by coalesce(d.last_seen_at, d.activated_at) desc limit 1;
  if found and not p_replace then
    return jsonb_build_object(
      'ok', false, 'reason', 'otra_caja',
      'idle_seconds', case when v_other.last_seen_at is null then null
                           else greatest(0, floor(extract(epoch from (now() - v_other.last_seen_at)))::int) end
    );
  end if;

  update public.devices d set revoked_at = now()
   where d.store_id = p_store and d.revoked_at is null and d.id <> p_device;
  get diagnostics v_replaced = row_count;

  insert into public.devices (id, store_id, name, activated_by)
  values (p_device, p_store, p_name, v_user)
  on conflict (id) do update
    set name = excluded.name,
        activated_by = excluded.activated_by,
        activated_at = case when public.devices.revoked_at is null then public.devices.activated_at else now() end,
        revoked_at = null;

  return jsonb_build_object('ok', true, 'replaced', v_replaced);
end;
$$;

revoke execute on function public.register_device(uuid, uuid, text, boolean) from public, anon;
grant execute on function public.register_device(uuid, uuid, text, boolean) to authenticated;

-- ------------------------------------------------------------------ liberar
-- Idempotente. Un equipo que no existe no es error (la caja pudo no haberse registrado nunca).
create or replace function public.release_device(p_device uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_store uuid;
begin
  select d.store_id into v_store from public.devices d where d.id = p_device;
  if v_store is null then return; end if;
  if not public.is_store_owner(v_store) then
    raise exception 'Equipo no encontrado' using errcode = 'P0002';
  end if;
  update public.devices set revoked_at = now() where id = p_device and revoked_at is null;
end;
$$;

revoke execute on function public.release_device(uuid) from public, anon;
grant execute on function public.release_device(uuid) to authenticated;

-- ------------------------------------------------------------------ candado en los comandos
alter table public.store_commands add column resolved_by_device uuid;
grant update (resolved_by_device) on public.store_commands to authenticated;

create or replace function public.guard_command_update()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.status <> 'pendiente' then
    raise exception 'store_commands: un comando ya resuelto no cambia' using errcode = 'P0001';
  end if;
  if new.status not in ('aplicado', 'rechazado') or new.applied_at is null then
    raise exception 'store_commands: solo se pasa de pendiente a aplicado o rechazado' using errcode = 'P0001';
  end if;
  if new.id is distinct from old.id or new.store_id is distinct from old.store_id or new.kind is distinct from old.kind
     or new.payload is distinct from old.payload or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'store_commands: solo cambian status, result y applied_at' using errcode = 'P0001';
  end if;
  -- Solo el equipo ACTIVO de la tienda resuelve comandos.
  if new.resolved_by_device is null or not exists (
    select 1 from public.devices d
    where d.id = new.resolved_by_device and d.store_id = new.store_id and d.revoked_at is null
  ) then
    raise exception 'CAJA_REVOCADA' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
