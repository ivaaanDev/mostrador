-- E5 · Vistas nuevas del celular: latido de la caja, caja abierta y tickets abiertos.
begin;
create extension if not exists pgtap with schema extensions;
select plan(23);

insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'tienda-a@test.local'),
  ('a0000000-0000-0000-0000-000000000002', 'admin-a@test.local'),
  ('a0000000-0000-0000-0000-000000000003', 'entrada-a@test.local'),
  ('a0000000-0000-0000-0000-000000000004', 'nada-a@test.local'),
  ('a0000000-0000-0000-0000-000000000005', 'apagado-a@test.local'),
  ('a0000000-0000-0000-0000-000000000006', 'sincel-a@test.local'),
  ('b0000000-0000-0000-0000-000000000001', 'tienda-b@test.local'),
  ('b0000000-0000-0000-0000-000000000002', 'admin-b@test.local');
insert into public.stores (id, name) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Tienda A'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'Tienda B');
insert into public.store_members (store_id, user_id, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'owner'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'owner');
insert into public.store_users (store_id, id, name, role, permissions, active, mobile_access, created_at, updated_at, auth_user_id) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 'Admin', 'admin', '[]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000002'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000003', 'Cajera de entradas', 'cajero', '["caja.entrada"]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000003'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000004', 'Cajera sin nada', 'cajero', '[]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000004'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000005', 'Apagado', 'admin', '[]', false, true, now(), now(), 'a0000000-0000-0000-0000-000000000005'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000006', 'Sin celular', 'admin', '[]', true, false, now(), now(), 'a0000000-0000-0000-0000-000000000006'),
  ('bbbbbbbb-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000002', 'Admin B', 'admin', '[]', true, true, now(), now(), 'b0000000-0000-0000-0000-000000000002');

insert into public.devices (id, store_id, name, last_seen_at, revoked_at) values
  ('de000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja 1', now(), null),
  ('de000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja vieja', now() - interval '1 day', now()),
  ('de000000-0000-0000-0000-000000000003', 'bbbbbbbb-0000-0000-0000-000000000001', 'Caja de B', now(), null);
insert into public.cash_sessions (store_id, id, business_date, opened_at, opened_by, opening_cents, closed_at, closed_by, counted_cents, expected_cents) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000001', '2026-11-24', now() - interval '1 day', '11111111-0000-0000-0000-000000000002', 50000, now() - interval '20 hours', '11111111-0000-0000-0000-000000000002', 50000, 50000),
  ('aaaaaaaa-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000002', '2026-11-25', now(), '11111111-0000-0000-0000-000000000002', 70000, null, null, null, null),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000003', '2026-11-25', now(), '22222222-0000-0000-0000-000000000002', 10000, null, null, null, null);

-- Tres tickets: uno abierto (agregado + cantidad), uno cobrado, uno eliminado; y un código no encontrado.
insert into public.ticket_events (store_id, id, ticket_id, line_id, business_date, type, source, product_id, description, code, qty, unit_price_cents, amount_cents, operator_id, created_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000001', '1e000000-0000-0000-0000-000000000001', '2026-11-25', 'agregado', 'escaner', null, 'Abierto', '111', 1, 1800, 1800, '11111111-0000-0000-0000-000000000002', now()),
  ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000002', '77777777-0000-0000-0000-000000000001', '1e000000-0000-0000-0000-000000000001', '2026-11-25', 'cantidad', 'teclado', null, 'Abierto', '111', 1, 1800, 1800, '11111111-0000-0000-0000-000000000002', now()),
  ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000003', '77777777-0000-0000-0000-000000000002', '1e000000-0000-0000-0000-000000000002', '2026-11-25', 'agregado', 'escaner', null, 'Cobrado', '222', 1, 500, 500, '11111111-0000-0000-0000-000000000002', now()),
  ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000004', '77777777-0000-0000-0000-000000000002', '1e000000-0000-0000-0000-000000000002', '2026-11-25', 'cobrado', 'teclado', null, 'Cobrado', '222', -1, 500, -500, '11111111-0000-0000-0000-000000000002', now()),
  ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000005', '77777777-0000-0000-0000-000000000003', '1e000000-0000-0000-0000-000000000003', '2026-11-25', 'agregado', 'escaner', null, 'Eliminado', '333', 1, 700, 700, '11111111-0000-0000-0000-000000000002', now()),
  ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000006', '77777777-0000-0000-0000-000000000003', '1e000000-0000-0000-0000-000000000003', '2026-11-25', 'ticket_eliminado', 'teclado', null, 'Eliminado', '333', -1, 700, -700, '11111111-0000-0000-0000-000000000002', now()),
  ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000007', '77777777-0000-0000-0000-000000000004', null, '2026-11-25', 'no_encontrado', 'escaner', null, 'No encontrado', '999', 0, 0, 0, '11111111-0000-0000-0000-000000000002', now());

-- ---------------------------------------------------------------- columnas de más
select is((select array_agg(column_name::text order by column_name) from information_schema.columns
           where table_schema = 'public' and table_name = 'mobile_devices'),
  array['id', 'last_seen_at', 'store_id'], 'mobile_devices: solo id, latido y tienda (ni nombre ni quién la activó)');
select is((select array_agg(column_name::text order by column_name) from information_schema.columns
           where table_schema = 'public' and table_name = 'mobile_open_cash'),
  array['business_date', 'id', 'opened_at', 'store_id'], 'mobile_open_cash: sin importes');

-- ================================================================ admin espejo
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.mobile_devices), 1, 'admin: ve la caja activa de su tienda (no la revocada ni la de B)');
select ok((select last_seen_at from public.mobile_devices) is not null, 'admin: con su latido');
select is((select id from public.mobile_open_cash), 'c5000000-0000-0000-0000-000000000002'::uuid, 'admin: ve solo la caja abierta de su tienda');
select is((select count(*)::int from public.mobile_open_ticket_events), 2, 'admin: solo los eventos del ticket abierto (ni cobrado, ni eliminado, ni no encontrado)');
select is((select count(distinct ticket_id)::int from public.mobile_open_ticket_events), 1, 'admin: un solo ticket abierto');
reset role;

-- ================================================================ cajero con caja.entrada, sin caja.corte ni bitácora
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.mobile_devices), 1, 'cualquier usuario activo ve el latido de la caja');
select is((select id from public.mobile_open_cash), 'c5000000-0000-0000-0000-000000000002'::uuid, 'caja.entrada: ve la caja abierta para mandar su entrada');
select is((select count(*)::int from public.cash_sessions), 0, 'y no lee la tabla de cajas');
select is((select count(*)::int from public.mobile_cash_sessions), 0, 'ni los cortes (sin caja.corte)');
select is((select count(*)::int from public.mobile_open_ticket_events), 0, 'sin reportes.bitacora: no ve tickets abiertos');
reset role;

-- ================================================================ cajero sin permisos
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.mobile_devices), 1, 'sin permisos: el latido sí (para avisar si la caja no está)');
select is((select count(*)::int from public.mobile_open_cash), 0, 'sin permisos de caja: no ve la caja abierta');
select is((select count(*)::int from public.mobile_open_ticket_events), 0, 'sin permisos: no ve tickets abiertos');
reset role;

-- ================================================================ desactivado, sin celular, otra tienda, anon
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000005","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.mobile_devices) + (select count(*)::int from public.mobile_open_cash)
  + (select count(*)::int from public.mobile_open_ticket_events), 0, 'desactivado: no ve nada');
reset role;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000006","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.mobile_devices) + (select count(*)::int from public.mobile_open_cash)
  + (select count(*)::int from public.mobile_open_ticket_events), 0, 'sin acceso al celular: no ve nada');
reset role;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.mobile_devices), 1, 'admin de B: solo su caja');
select is((select id from public.mobile_open_cash), 'c5000000-0000-0000-0000-000000000003'::uuid, 'admin de B: solo su caja abierta');
select is((select count(*)::int from public.mobile_open_ticket_events), 0, 'admin de B: ningún ticket de A');
reset role;
set local role anon;
select throws_ok('select count(*) from public.mobile_devices', '42501', null, 'anon: sin permiso para leer mobile_devices');
select throws_ok('select count(*) from public.mobile_open_cash', '42501', null, 'anon: sin permiso para leer mobile_open_cash');
reset role;

-- ================================================================ Realtime
select ok(
  not exists (select 1 from pg_publication where pubname = 'supabase_realtime')
  or exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sales'),
  'sales está en la publicación de Realtime');

select * from finish();
rollback;
