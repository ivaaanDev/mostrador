-- E4 · Comandos del celular (ADR-016).
--
-- El celular NO escribe en la caja ni en las tablas espejo. Pide cosas con `submit_command`, que deja una fila en
-- `store_commands`. La caja (la cuenta de la tienda) la trae, la valida OTRA VEZ con sus propios datos y permisos,
-- la aplica y marca `status`, `result` y `applied_at`. Aquí solo se valida lo que se puede validar sin la caja:
-- quién es, si tiene el permiso y la forma del payload.
--
--   comanda.crear     {lines: [{productId, qty | grams}], note?}          venta.cobrar
--   comanda.cancelar  {commandId}                                          venta.eliminarTicket
--   caja.entrada      {cashSessionId, amountCents, reason}                 caja.entrada
--   caja.salida       {cashSessionId, amountCents, reason}                 caja.salida
--   caja.cerrar       {cashSessionId, countedCents}                        caja.corte
--
-- Una prueba de Vitest (packages/core/src/commands.sql.test.ts) lee este archivo y falla si los tipos o sus permisos
-- difieren de @pos/core. Una fila por línea, con este formato exacto.

-- ------------------------------------------------------------------ tipos de comando
create table public.command_kinds (
  kind text primary key,
  permission text not null references public.permission_catalog (key)
);

insert into public.command_kinds (kind, permission) values
  ('comanda.crear', 'venta.cobrar'),
  ('comanda.cancelar', 'venta.eliminarTicket'),
  ('caja.entrada', 'caja.entrada'),
  ('caja.salida', 'caja.salida'),
  ('caja.cerrar', 'caja.corte');

alter table public.command_kinds enable row level security;
revoke all on public.command_kinds from public, anon, authenticated;

-- ------------------------------------------------------------------ comandos
create table public.store_commands (
  -- Lo genera el celular (UUID): es la llave de idempotencia de todo el camino.
  id uuid primary key,
  store_id uuid not null references public.stores (id) on delete cascade,
  kind text not null references public.command_kinds (kind),
  payload jsonb not null check (octet_length(payload::text) <= 100000),
  -- store_users.id del usuario del celular que lo mandó.
  created_by uuid not null,
  status text not null default 'pendiente' check (status in ('pendiente', 'aplicado', 'rechazado')),
  -- Lo que ve el celular: {message, …}. El mensaje va en español y sin datos de otros.
  result jsonb,
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  foreign key (store_id, created_by) references public.store_users (store_id, id),
  check ((status = 'pendiente') = (applied_at is null)),
  check (
    (status = 'pendiente' and result is null)
    or (status <> 'pendiente' and coalesce(jsonb_typeof(result) = 'object' and jsonb_typeof(result -> 'message') = 'string', false))
  )
);
create index store_commands_pending_idx on public.store_commands (store_id, status, created_at);
create index store_commands_user_idx on public.store_commands (store_id, created_by, status);

-- Solo la cuenta de la tienda cambia el estado, una vez, y nada más que el estado.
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
  return new;
end;
$$;

create trigger store_commands_guard before update on public.store_commands
  for each row execute function public.guard_command_update();
create trigger store_commands_no_truncate before truncate on public.store_commands
  for each statement execute function public.reject_change();

-- ------------------------------------------------------------------ quién lee
-- La cuenta de la tienda lee los de su tienda; el usuario del celular, los suyos; y su admin, los de la tienda.
create or replace function public.can_read_command(p_store uuid, p_created_by uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.is_store_owner(p_store) or exists (
    select 1 from public.store_users u
    where u.store_id = p_store and u.auth_user_id = (select auth.uid()) and u.active and u.mobile_access
      and (u.id = p_created_by or u.role = 'admin')
  );
$$;

revoke execute on function public.can_read_command(uuid, uuid) from public, anon;
grant execute on function public.can_read_command(uuid, uuid) to authenticated;

alter table public.store_commands enable row level security;
revoke all on public.store_commands from public, anon, authenticated;
grant select on public.store_commands to authenticated;
-- Sin INSERT ni DELETE: el celular entra solo por submit_command. UPDATE solo de estas tres columnas.
grant update (status, result, applied_at) on public.store_commands to authenticated;

create policy "lectura" on public.store_commands
  for select to authenticated using (public.can_read_command(store_id, created_by));
create policy "la cuenta de la tienda resuelve" on public.store_commands
  for update to authenticated using (public.is_store_owner(store_id)) with check (public.is_store_owner(store_id));

-- ------------------------------------------------------------------ validación del payload
create or replace function public.cmd_is_uuid(j jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select jsonb_typeof(j) = 'string'
    and (j #>> '{}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
$$;

create or replace function public.cmd_is_int(j jsonb, p_min bigint, p_max bigint)
returns boolean
language sql immutable set search_path = ''
as $$
  select jsonb_typeof(j) = 'number'
    and (j #>> '{}') ~ '^[0-9]{1,15}$'
    and (j #>> '{}')::bigint between p_min and p_max;
$$;

-- Texto de p_min a p_max letras después de quitar espacios de las orillas.
create or replace function public.cmd_is_text(j jsonb, p_min int, p_max int)
returns boolean
language sql immutable set search_path = ''
as $$
  select jsonb_typeof(j) = 'string'
    and char_length(btrim(j #>> '{}')) between p_min and p_max;
$$;

-- Las llaves del objeto son todas conocidas y están las obligatorias.
create or replace function public.cmd_keys_ok(j jsonb, p_required text[], p_optional text[] default '{}')
returns boolean
language sql immutable set search_path = ''
as $$
  select jsonb_typeof(j) = 'object'
    and not exists (
      select 1 from jsonb_object_keys(j) k where k <> all (p_required || p_optional)
    )
    and not exists (
      select 1 from unnest(p_required) r where not (j ? r)
    );
$$;

-- Devuelve null si el payload es correcto, o 'FORMATO'.
create or replace function public.command_payload_error(p_kind text, p_payload jsonb)
returns text
language plpgsql stable set search_path = ''
as $$
declare
  l jsonb;
  e jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    return 'FORMATO';
  end if;

  if p_kind = 'comanda.crear' then
    if not public.cmd_keys_ok(p_payload, array['lines'], array['note']) then return 'FORMATO'; end if;
    if p_payload ? 'note' and not (jsonb_typeof(p_payload -> 'note') = 'string' and char_length(p_payload ->> 'note') <= 120) then
      return 'FORMATO';
    end if;
    l := p_payload -> 'lines';
    if jsonb_typeof(l) <> 'array' or jsonb_array_length(l) not between 1 and 500 then return 'FORMATO'; end if;
    for e in select * from jsonb_array_elements(l) loop
      if not public.cmd_keys_ok(e, array['productId'], array['qty', 'grams']) then return 'FORMATO'; end if;
      if not public.cmd_is_uuid(e -> 'productId') then return 'FORMATO'; end if;
      -- Piezas o gramos, nunca los dos ni ninguno.
      if (e ? 'qty') = (e ? 'grams') then return 'FORMATO'; end if;
      if e ? 'qty' and not public.cmd_is_int(e -> 'qty', 1, 100000) then return 'FORMATO'; end if;
      if e ? 'grams' and not public.cmd_is_int(e -> 'grams', 1, 10000000) then return 'FORMATO'; end if;
    end loop;

  elsif p_kind = 'comanda.cancelar' then
    if not public.cmd_keys_ok(p_payload, array['commandId']) or not public.cmd_is_uuid(p_payload -> 'commandId') then
      return 'FORMATO';
    end if;

  elsif p_kind in ('caja.entrada', 'caja.salida') then
    if not public.cmd_keys_ok(p_payload, array['cashSessionId', 'amountCents', 'reason'])
       or not public.cmd_is_uuid(p_payload -> 'cashSessionId')
       or not public.cmd_is_int(p_payload -> 'amountCents', 1, 100000000000)
       or not public.cmd_is_text(p_payload -> 'reason', 1, 120) then
      return 'FORMATO';
    end if;

  elsif p_kind = 'caja.cerrar' then
    if not public.cmd_keys_ok(p_payload, array['cashSessionId', 'countedCents'])
       or not public.cmd_is_uuid(p_payload -> 'cashSessionId')
       or not public.cmd_is_int(p_payload -> 'countedCents', 0, 100000000000) then
      return 'FORMATO';
    end if;

  else
    return 'FORMATO';
  end if;

  return null;
end;
$$;

revoke execute on function public.cmd_is_uuid(jsonb), public.cmd_is_int(jsonb, bigint, bigint),
  public.cmd_is_text(jsonb, int, int), public.cmd_keys_ok(jsonb, text[], text[]),
  public.command_payload_error(text, jsonb) from public, anon, authenticated;

-- ------------------------------------------------------------------ submit_command
-- La única puerta del celular. Errores con código fijo en el mensaje (P0001):
--   SIN_ACCESO, SIN_PERMISO, FORMATO, NO_EXISTE, ID_OCUPADO, DEMASIADOS_PENDIENTES.
-- Idempotente por id: el mismo id con los mismos datos y el mismo usuario responde la fila que ya existe.
create or replace function public.submit_command(p_id uuid, p_kind text, p_payload jsonb)
returns public.store_commands
language plpgsql security definer set search_path = ''
as $$
declare
  u public.store_users;
  perm text;
  existing public.store_commands;
  saved public.store_commands;
begin
  select * into u from public.store_users s
  where s.auth_user_id = (select auth.uid()) and s.active and s.mobile_access;
  if not found then
    raise exception 'SIN_ACCESO' using errcode = 'P0001';
  end if;

  if p_id is null then
    raise exception 'FORMATO' using errcode = 'P0001';
  end if;
  select k.permission into perm from public.command_kinds k where k.kind = p_kind;
  if perm is null then
    raise exception 'FORMATO' using errcode = 'P0001';
  end if;
  if not public.role_has_permission(u.role, u.permissions, perm) then
    raise exception 'SIN_PERMISO' using errcode = 'P0001';
  end if;

  -- Reenvío: la misma fila, sin escribir. Con otros datos u otro usuario, el id ya es de otro comando.
  select * into existing from public.store_commands c where c.id = p_id;
  if found then
    if existing.store_id = u.store_id and existing.created_by = u.id and existing.kind = p_kind and existing.payload = p_payload then
      return existing;
    end if;
    raise exception 'ID_OCUPADO' using errcode = 'P0001';
  end if;

  if public.command_payload_error(p_kind, p_payload) is not null then
    raise exception 'FORMATO' using errcode = 'P0001';
  end if;

  if (select count(*) from public.store_commands c
      where c.store_id = u.store_id and c.created_by = u.id and c.status = 'pendiente') >= 30 then
    raise exception 'DEMASIADOS_PENDIENTES' using errcode = 'P0001';
  end if;

  if p_kind = 'comanda.cancelar' and not exists (
    select 1 from public.store_commands c
    where c.id = (p_payload ->> 'commandId')::uuid and c.store_id = u.store_id and c.kind = 'comanda.crear'
  ) then
    raise exception 'NO_EXISTE' using errcode = 'P0001';
  end if;

  insert into public.store_commands (id, store_id, kind, payload, created_by)
  values (p_id, u.store_id, p_kind, p_payload, u.id)
  on conflict (id) do nothing
  returning * into saved;

  if not found then
    -- Otro envío del mismo id ganó la carrera: se responde igual que arriba.
    select * into existing from public.store_commands c where c.id = p_id;
    if existing.store_id = u.store_id and existing.created_by = u.id and existing.kind = p_kind and existing.payload = p_payload then
      return existing;
    end if;
    raise exception 'ID_OCUPADO' using errcode = 'P0001';
  end if;
  return saved;
end;
$$;

revoke execute on function public.submit_command(uuid, text, jsonb) from public, anon;
grant execute on function public.submit_command(uuid, text, jsonb) to authenticated;

-- ------------------------------------------------------------------ la bitácora acepta la fuente «celular»
-- Solo cambia el CHECK: la tabla no se reconstruye y sus triggers de solo agregar siguen igual.
alter table public.ticket_events drop constraint ticket_events_source_check;
alter table public.ticket_events add constraint ticket_events_source_check
  check (source in ('escaner', 'busqueda', 'comun', 'teclado', 'celular'));

-- ------------------------------------------------------------------ Realtime
-- La caja se entera de los comandos nuevos sin esperar: Realtime respeta la política de lectura de la cuenta de la tienda.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'store_commands'
     ) then
    alter publication supabase_realtime add table public.store_commands;
  end if;
end $$;
