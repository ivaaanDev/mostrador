-- E1 · has_permission / role_has_permission / can_read / my_stores_with
begin;
create extension if not exists pgtap with schema extensions;
select plan(22);

insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'tienda-a@test.local'),
  ('a0000000-0000-0000-0000-000000000002', 'admin-a@test.local'),
  ('a0000000-0000-0000-0000-000000000003', 'cajero-a@test.local'),
  ('a0000000-0000-0000-0000-000000000004', 'apagado-a@test.local'),
  ('a0000000-0000-0000-0000-000000000005', 'sincel-a@test.local'),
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
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000003', 'Cajero', 'cajero', '["reportes.ver","inventario.ver"]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000003'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000004', 'Apagado', 'admin', '[]', false, true, now(), now(), 'a0000000-0000-0000-0000-000000000004'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000005', 'Sin celular', 'admin', '[]', true, false, now(), now(), 'a0000000-0000-0000-0000-000000000005'),
  ('bbbbbbbb-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000002', 'Admin B', 'admin', '[]', true, true, now(), now(), 'b0000000-0000-0000-0000-000000000002');

-- ---------------------------------------------------------------- catálogo
select is((select count(*)::int from public.permission_catalog), 21, 'el catálogo tiene 21 claves');

-- ---------------------------------------------------------------- role_has_permission = can() de core
select ok(public.role_has_permission('admin', '[]', 'reportes.ver'), 'admin puede todo');
select ok(public.role_has_permission('admin', '[]', 'admin.usuarios'), 'admin puede lo que es nunca para el cajero');
select ok(public.role_has_permission('cajero', '[]', 'venta.cobrar'), 'siempre: sin lista, sí');
select ok(public.role_has_permission('cajero', '[]', 'caja.abrir'), 'siempre: caja.abrir');
select ok(not public.role_has_permission('cajero', '["inventario.ver"]', 'inventario.ver'), 'nunca: aunque esté en la lista, no');
select ok(not public.role_has_permission('cajero', '["reportes.bitacora"]', 'reportes.bitacora'), 'nunca: bitácora');
select ok(not public.role_has_permission('cajero', '[]', 'reportes.ver'), 'configurable sin activar: no');
select ok(public.role_has_permission('cajero', '["reportes.ver"]', 'reportes.ver'), 'configurable activado: sí');
select ok(not public.role_has_permission('cajero', '["venta.cancelar"]', 'venta.devolucion'), 'otro permiso no cuenta');
select ok(not public.role_has_permission('admin', '[]', 'no.existe'), 'clave desconocida: no, ni para admin');
select ok(not public.role_has_permission('dueño', '["reportes.ver"]', 'reportes.ver'), 'rol desconocido: no');

-- ---------------------------------------------------------------- has_permission(usuario, permiso)
select ok(public.has_permission('a0000000-0000-0000-0000-000000000002', 'reportes.bitacora'), 'admin espejo: bitácora');
select ok(public.has_permission('a0000000-0000-0000-0000-000000000003', 'reportes.ver'), 'cajero con reportes.ver');
select ok(not public.has_permission('a0000000-0000-0000-0000-000000000003', 'inventario.ver'), 'cajero: inventario.ver es nunca');
select ok(not public.has_permission('a0000000-0000-0000-0000-000000000004', 'venta.cobrar'), 'desactivado: nada');
select ok(not public.has_permission('a0000000-0000-0000-0000-000000000005', 'venta.cobrar'), 'sin acceso al celular: nada');
select ok(not public.has_permission('a0000000-0000-0000-0000-000000000001', 'venta.cobrar'), 'la cuenta de la tienda no es un usuario del celular');

-- ---------------------------------------------------------------- can_read / my_stores_with
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
set local role authenticated;
select ok(public.can_read('aaaaaaaa-0000-0000-0000-000000000001', 'reportes.ver'), 'can_read: su tienda, con permiso');
select ok(not public.can_read('aaaaaaaa-0000-0000-0000-000000000001', 'caja.salida'), 'can_read: su tienda, sin permiso');
select ok(not public.can_read('bbbbbbbb-0000-0000-0000-000000000001', 'reportes.ver'), 'can_read: otra tienda');
reset role;

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.my_stores_with()), 0, 'desactivado: ninguna tienda');
reset role;

select * from finish();
rollback;
