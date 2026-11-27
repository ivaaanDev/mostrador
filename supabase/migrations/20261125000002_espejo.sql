-- E1 · Tablas espejo de lo que la caja escribe en `outbox`.
-- Cada tabla acepta el payload de la caja tal cual (claves camelCase → columnas snake_case, ver
-- toMirrorRow en @pos/core) más `store_id`, con upsert por (store_id, id).
-- Sin llaves foráneas entre tablas espejo: la caja ya garantiza la integridad y un padre que llegue
-- tarde no debe atorar la cola. Los CHECK repiten los de SQLite.
--
-- Identidades:
--   · La cuenta de la tienda (store_members.role = 'owner') es la ÚNICA que escribe, solo en su tienda.
--   · Los usuarios del celular (store_users.auth_user_id, E3) solo leen, según permiso (migración 03).
--   · Nadie borra. Las tablas de solo agregar tampoco admiten UPDATE (ni la PC ni la llave secreta).

-- ------------------------------------------------------------------ departamentos
create table public.departments (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  name text not null,
  active boolean not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  received_at timestamptz not null default now(),
  primary key (store_id, id)
);

-- ------------------------------------------------------------------ productos
create table public.products (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  description text not null,
  department_id uuid not null,
  unit text not null check (unit in ('pieza', 'granel')),
  cost_cents bigint check (cost_cents is null or cost_cents >= 0),
  price_cents bigint not null check (price_cents >= 0),
  wholesale_price_cents bigint check (wholesale_price_cents is null or wholesale_price_cents >= 0),
  min_stock bigint not null check (min_stock >= 0),
  active boolean not null,
  -- Los códigos viajan dentro del producto. El trigger de abajo llena product_barcodes.
  barcodes text[] not null default '{}',
  created_at timestamptz not null,
  updated_at timestamptz not null,
  received_at timestamptz not null default now(),
  primary key (store_id, id)
);
create index products_department_idx on public.products (store_id, department_id);

create table public.product_barcodes (
  store_id uuid not null references public.stores (id) on delete cascade,
  product_id uuid not null,
  code text not null,
  primary key (store_id, product_id, code)
);
create index product_barcodes_code_idx on public.product_barcodes (store_id, code);

-- ------------------------------------------------------------------ inventario
create table public.stock_movements (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  product_id uuid not null,
  type text not null check (type in ('inventario_inicial', 'entrada', 'ajuste', 'venta', 'cancelacion', 'devolucion')),
  qty bigint not null check (qty <> 0),
  cost_cents bigint,
  operator_id uuid not null,
  reason text,
  reference text,
  created_at timestamptz not null,
  received_at timestamptz not null default now(),
  primary key (store_id, id)
);
create index stock_movements_product_idx on public.stock_movements (store_id, product_id);

-- ------------------------------------------------------------------ bitácora del ticket
create table public.ticket_events (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  ticket_id uuid not null,
  line_id uuid,
  business_date date not null,
  type text not null check (type in ('agregado', 'cantidad', 'mayoreo', 'borrado', 'ticket_eliminado', 'no_encontrado', 'cobrado')),
  source text not null check (source in ('escaner', 'busqueda', 'comun', 'teclado')),
  product_id uuid,
  description text not null,
  code text,
  qty bigint not null,
  unit_price_cents bigint not null,
  previous_unit_price_cents bigint,
  amount_cents bigint not null,
  operator_id uuid not null,
  created_at timestamptz not null,
  received_at timestamptz not null default now(),
  primary key (store_id, id)
);
create index ticket_events_day_idx on public.ticket_events (store_id, business_date, operator_id);
create index ticket_events_ticket_idx on public.ticket_events (store_id, ticket_id, created_at);

-- ------------------------------------------------------------------ caja
create table public.cash_sessions (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  business_date date not null,
  opened_at timestamptz not null,
  opened_by uuid not null,
  opening_cents bigint not null,
  closed_at timestamptz,
  closed_by uuid,
  counted_cents bigint,
  expected_cents bigint,
  -- { cut, countedCents, differenceCents, openTickets }. El celular lo lee sin ganancia ni departamentos
  -- si no tiene reportes.ver (vista mobile_cash_sessions).
  cut_summary jsonb,
  received_at timestamptz not null default now(),
  primary key (store_id, id)
);
create index cash_sessions_day_idx on public.cash_sessions (store_id, business_date);

create table public.cash_movements (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  cash_session_id uuid not null,
  type text not null check (type in ('entrada', 'salida')),
  amount_cents bigint not null check (amount_cents > 0),
  reason text not null check (char_length(reason) between 1 and 120),
  operator_id uuid not null,
  business_date date not null,
  created_at timestamptz not null,
  received_at timestamptz not null default now(),
  primary key (store_id, id)
);
create index cash_movements_session_idx on public.cash_movements (store_id, cash_session_id);

-- ------------------------------------------------------------------ ventas
create table public.sales (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  folio bigint not null,
  device_id uuid not null,
  ticket_id uuid not null,
  business_date date not null,
  cash_session_id uuid not null,
  operator_id uuid not null,
  total_cents bigint not null check (total_cents >= 0),
  rounding_cents bigint not null default 0,
  paid_cents bigint not null,
  change_cents bigint not null,
  notes text,
  status text not null default 'cobrada' check (status in ('cobrada', 'cancelada')),
  created_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text,
  received_at timestamptz not null default now(),
  primary key (store_id, id),
  unique (store_id, device_id, folio),
  check (paid_cents >= total_cents + rounding_cents),
  check (change_cents = paid_cents - (total_cents + rounding_cents))
);
create index sales_day_idx on public.sales (store_id, business_date);
create index sales_session_idx on public.sales (store_id, cash_session_id);

create table public.sale_lines (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  sale_id uuid not null,
  position bigint not null,
  ticket_line_id uuid not null,
  product_id uuid,
  code text,
  description text not null,
  unit text not null check (unit in ('pieza', 'granel')),
  price_mode text not null check (price_mode in ('menudeo', 'mayoreo')),
  unit_price_cents bigint not null,
  qty bigint not null check (qty > 0),
  fixed_amount_cents bigint,
  discount_cents bigint not null default 0,
  amount_cents bigint not null,
  cost_cents bigint,
  cost_total_cents bigint,
  received_at timestamptz not null default now(),
  primary key (store_id, id),
  unique (store_id, sale_id, position)
);
create index sale_lines_product_idx on public.sale_lines (store_id, product_id);

create table public.sale_refunds (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  sale_id uuid not null,
  kind text not null check (kind in ('cancelacion', 'devolucion')),
  cash_session_id uuid not null,
  operator_id uuid not null,
  reason text not null check (char_length(reason) between 1 and 120),
  amount_cents bigint not null check (amount_cents >= 0),
  cost_total_cents bigint,
  business_date date not null,
  created_at timestamptz not null,
  received_at timestamptz not null default now(),
  primary key (store_id, id)
);
create index sale_refunds_sale_idx on public.sale_refunds (store_id, sale_id);
create index sale_refunds_session_idx on public.sale_refunds (store_id, cash_session_id);
create unique index sale_refunds_one_cancel_uq on public.sale_refunds (store_id, sale_id) where kind = 'cancelacion';

create table public.sale_refund_lines (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  refund_id uuid not null,
  sale_line_id uuid not null,
  qty bigint not null check (qty > 0),
  amount_cents bigint not null check (amount_cents >= 0),
  cost_total_cents bigint,
  received_at timestamptz not null default now(),
  primary key (store_id, id)
);
create index sale_refund_lines_refund_idx on public.sale_refund_lines (store_id, refund_id);

-- ------------------------------------------------------------------ auditoría
create table public.audit_log (
  store_id uuid not null references public.stores (id) on delete cascade,
  id uuid not null,
  at timestamptz not null,
  operator_id uuid,
  action text not null,
  entity text,
  entity_id text,
  data jsonb,
  received_at timestamptz not null default now(),
  primary key (store_id, id)
);
create index audit_log_at_idx on public.audit_log (store_id, at);

-- ------------------------------------------------------------------ solo agregar
-- Ni la PC ni la llave secreta pueden editar o borrar. `INSERT … ON CONFLICT DO NOTHING` (reenvío) sí pasa.
create or replace function public.reject_change()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception '% solo se agrega: no se edita ni se borra', tg_table_name using errcode = 'P0001';
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['stock_movements', 'ticket_events', 'cash_movements', 'sale_refunds', 'sale_refund_lines', 'audit_log']
  loop
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.reject_change()', t || '_solo_agregar', t);
    execute format('create trigger %I before truncate on public.%I for each statement execute function public.reject_change()', t || '_no_truncate', t);
  end loop;
end $$;

-- ------------------------------------------------------------------ un reenvío viejo no pisa lo nuevo
create or replace function public.skip_stale_update()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.updated_at < old.updated_at then
    return null;
  end if;
  return new;
end;
$$;

create trigger store_users_stale before update on public.store_users
  for each row execute function public.skip_stale_update();
create trigger departments_stale before update on public.departments
  for each row execute function public.skip_stale_update();
create trigger products_stale before update on public.products
  for each row execute function public.skip_stale_update();

-- Una venta cancelada no vuelve a cobrada, y una caja cerrada no se reabre.
create or replace function public.keep_cancelled_sale()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.status = 'cancelada' then
    return null;
  end if;
  return new;
end;
$$;

create or replace function public.keep_closed_session()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.closed_at is not null then
    return null;
  end if;
  return new;
end;
$$;

create trigger sales_final before update on public.sales
  for each row execute function public.keep_cancelled_sale();
create trigger cash_sessions_final before update on public.cash_sessions
  for each row execute function public.keep_closed_session();

-- ------------------------------------------------------------------ códigos de barras
create or replace function public.sync_product_barcodes()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.product_barcodes where store_id = new.store_id and product_id = new.id;
  insert into public.product_barcodes (store_id, product_id, code)
  select new.store_id, new.id, c from unnest(new.barcodes) as c
  on conflict do nothing;
  return null;
end;
$$;

create trigger products_barcodes after insert or update on public.products
  for each row execute function public.sync_product_barcodes();

-- ------------------------------------------------------------------ los 10 departamentos fijos
-- Mismos UUID y nombres que apps/desktop/drizzle/0002_catalogo.sql (la caja no los manda por outbox).
create or replace function public.seed_departments(p_store uuid)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.departments (store_id, id, name, active, created_at, updated_at)
  select p_store, d.id::uuid, d.name, true, '2026-11-12T00:00:00.000Z'::timestamptz, '2026-11-12T00:00:00.000Z'::timestamptz
  from (values
    ('e73b06d4-34e2-409b-a6a3-e593301c670c', 'Abarrotes'),
    ('62d29d47-3195-44fb-984f-0e547b00b3e7', 'Botanas y dulces'),
    ('6df9e9d0-eb59-4800-9cb1-cc73df870bee', 'Limpieza e higiene'),
    ('4edf87c1-566d-4c16-99bb-c98650280730', 'Jugos y refrescos'),
    ('148185bc-bdcf-455c-86b7-97a5ac9a369b', 'Cremería y lácteos'),
    ('0e12a75d-38e1-476d-943b-13ba8965699c', 'Galletas'),
    ('f4d4107d-a6d7-4232-9751-8bbd485079ce', 'Otros'),
    ('5c6765d1-0f00-4b9f-a86b-e44235d6cb5d', 'Desechables'),
    ('265590c7-da0b-46c3-a17c-8cd31f3063c6', 'Suavizantes'),
    ('79eaec9c-0e3e-4b07-b3e3-b9820bdb2a88', 'Sin departamento')
  ) as d (id, name)
  on conflict do nothing;
$$;

create or replace function public.seed_departments_trigger()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.seed_departments(new.id);
  return new;
end;
$$;

create trigger stores_seed_departments after insert on public.stores
  for each row execute function public.seed_departments_trigger();

select public.seed_departments(id) from public.stores;

revoke execute on function public.seed_departments(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------------ privilegios y RLS
-- Supabase da privilegios por defecto a anon y authenticated: se quitan y se dan solo los necesarios.
do $$
declare t text;
begin
  foreach t in array array[
    'store_users', 'departments', 'products', 'product_barcodes', 'stock_movements', 'ticket_events',
    'cash_sessions', 'cash_movements', 'sales', 'sale_lines', 'sale_refunds', 'sale_refund_lines', 'audit_log'
  ] loop
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('alter table public.%I enable row level security', t);
    -- La cuenta de la tienda inserta en todas (menos product_barcodes, que llena el trigger).
    if t <> 'product_barcodes' then
      execute format('grant select, insert on public.%I to authenticated', t);
      execute format(
        'create policy "la cuenta de la tienda agrega" on public.%I for insert to authenticated with check (public.is_store_owner(store_id))', t);
    else
      execute format('grant select on public.%I to authenticated', t);
    end if;
  end loop;

  -- UPDATE solo donde la caja también actualiza.
  foreach t in array array['departments', 'products', 'cash_sessions', 'sales'] loop
    execute format('grant update on public.%I to authenticated', t);
    execute format(
      'create policy "la cuenta de la tienda actualiza" on public.%I for update to authenticated using (public.is_store_owner(store_id)) with check (public.is_store_owner(store_id))', t);
  end loop;
end $$;

-- store_users: la PC escribe todo menos auth_user_id (columnas explícitas).
revoke insert on public.store_users from authenticated;
grant insert (store_id, id, name, role, permissions, active, mobile_access, created_at, updated_at)
  on public.store_users to authenticated;
grant update (name, role, permissions, active, mobile_access, created_at, updated_at)
  on public.store_users to authenticated;
create policy "la cuenta de la tienda actualiza" on public.store_users
  for update to authenticated using (public.is_store_owner(store_id)) with check (public.is_store_owner(store_id));
