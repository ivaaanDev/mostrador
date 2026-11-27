-- E2 · Latido de la caja con la hora del SERVIDOR.
-- La caja llama `device_heartbeat(su_id)` cada 60 s. Solo la cuenta dueña de la tienda del equipo puede hacerlo.
-- Devuelve `revoked_at` (null si el equipo sigue activo). Si el equipo no existe o no es de una tienda de la
-- que quien llama es dueño, lanza P0002: así la caja no lo confunde con «no revocado».

create or replace function public.device_heartbeat(p_device uuid)
returns timestamptz
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_store uuid;
  v_revoked timestamptz;
begin
  select d.store_id into v_store from public.devices d where d.id = p_device;
  if v_store is null or not public.is_store_owner(v_store) then
    raise exception 'Equipo no encontrado' using errcode = 'P0002';
  end if;

  update public.devices set last_seen_at = now() where id = p_device
  returning revoked_at into v_revoked;
  return v_revoked;
end;
$$;

revoke execute on function public.device_heartbeat(uuid) from public, anon;
grant execute on function public.device_heartbeat(uuid) to authenticated;
