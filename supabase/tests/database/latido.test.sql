-- E2 · device_heartbeat: la cuenta dueña actualiza la hora del servidor; nadie más.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'tienda-a@test.local'),
  ('a0000000-0000-0000-0000-000000000002', 'admin-a@test.local'),
  ('b0000000-0000-0000-0000-000000000001', 'tienda-b@test.local');
insert into public.stores (id, name) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Tienda A'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'Tienda B');
insert into public.store_members (store_id, user_id, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'owner'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'owner');
insert into public.store_users (store_id, id, name, role, permissions, active, mobile_access, created_at, updated_at, auth_user_id) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 'Admin', 'admin', '[]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000002');
insert into public.devices (id, store_id, name, last_seen_at, revoked_at) values
  ('dddddddd-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja A', '2020-01-01T00:00:00Z', null),
  ('dddddddd-0000-0000-0000-00000000000c', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja revocada', '2020-01-01T00:00:00Z', '2026-11-01T00:00:00Z'),
  ('dddddddd-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'Caja B', '2020-01-01T00:00:00Z', null);

-- ---------------------------------------------------------------- el dueño de A
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;

select is(public.device_heartbeat('dddddddd-0000-0000-0000-00000000000a'), null::timestamptz, 'el dueño late y su equipo no está revocado (null)');
select ok((select last_seen_at from public.devices where id = 'dddddddd-0000-0000-0000-00000000000a') > now() - interval '1 minute',
  'last_seen_at queda con la hora del servidor');
select isnt(public.device_heartbeat('dddddddd-0000-0000-0000-00000000000c'), null::timestamptz, 'un equipo revocado devuelve revoked_at');
select throws_ok($$select public.device_heartbeat('dddddddd-0000-0000-0000-00000000000b')$$, 'P0002', 'Equipo no encontrado',
  'el dueño de A no late por un equipo de B');
select throws_ok($$select public.device_heartbeat('dddddddd-0000-0000-0000-0000000000ff')$$, 'P0002', 'Equipo no encontrado',
  'un equipo que no existe da P0002');

-- ---------------------------------------------------------------- usuario del celular de A
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
select throws_ok($$select public.device_heartbeat('dddddddd-0000-0000-0000-00000000000a')$$, 'P0002', 'Equipo no encontrado',
  'un usuario del celular no late');

-- ---------------------------------------------------------------- dueño de B no toca a A
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
select throws_ok($$select public.device_heartbeat('dddddddd-0000-0000-0000-00000000000a')$$, 'P0002', 'Equipo no encontrado',
  'el dueño de B no late por un equipo de A');

-- ---------------------------------------------------------------- anon
reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
select throws_ok($$select public.device_heartbeat('dddddddd-0000-0000-0000-00000000000a')$$, '42501', null, 'anon no tiene permiso');

-- ---------------------------------------------------------------- nada cambió fuera de lo esperado
reset role;
select is((select last_seen_at from public.devices where id = 'dddddddd-0000-0000-0000-00000000000b'), '2020-01-01T00:00:00Z'::timestamptz,
  'el equipo de B no cambió');
select is((select count(*)::int from public.devices where last_seen_at > now() - interval '1 minute'
  and store_id in ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001')), 2,
  'solo se actualizaron los dos equipos de A que latieron');
select has_function('public', 'device_heartbeat', array['uuid'], 'la función existe');

select * from finish();
rollback;
