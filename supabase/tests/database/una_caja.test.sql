-- Una sola caja por tienda (ADR-017): registrar, reemplazar, liberar y el candado en los comandos.
begin;
create extension if not exists pgtap with schema extensions;
select plan(30);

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

-- La caja de B ya está activa: no debe cambiar con nada de lo que pase en A.
insert into public.devices (id, store_id, name, last_seen_at) values
  ('dddddddd-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'Caja B', now());

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;

-- ---------------------------------------------------------------- primera caja
select is((public.register_device('dddddddd-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja 1') ->> 'ok')::boolean,
  true, 'la primera caja de la tienda se registra');
select is((select count(*)::int from public.devices where store_id = 'aaaaaaaa-0000-0000-0000-000000000001' and revoked_at is null), 1, 'queda una activa');
select is((public.register_device('dddddddd-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja 1') ->> 'ok')::boolean,
  true, 'registrar la misma caja otra vez no es problema (idempotente)');
select is((select count(*)::int from public.devices where store_id = 'aaaaaaaa-0000-0000-0000-000000000001'), 1, 'y no se duplica');

-- ---------------------------------------------------------------- segunda caja
select is(public.register_device('dddddddd-0000-0000-0000-0000000000a2', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja 2') ->> 'reason',
  'otra_caja', 'una segunda caja se rechaza con «otra_caja»');
select is((select count(*)::int from public.devices where id = 'dddddddd-0000-0000-0000-0000000000a2'), 0, 'la segunda no se registró');
select is((select revoked_at from public.devices where id = 'dddddddd-0000-0000-0000-00000000000a'), null::timestamptz, 'y la primera sigue activa');
select is((public.register_device('dddddddd-0000-0000-0000-0000000000a2', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja 2') -> 'idle_seconds'), 'null'::jsonb,
  'sin latido todavía: idle_seconds es null');

reset role;
update public.devices set last_seen_at = now() - interval '5 minutes' where id = 'dddddddd-0000-0000-0000-00000000000a';
set local role authenticated;
select ok((public.register_device('dddddddd-0000-0000-0000-0000000000a2', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja 2') ->> 'idle_seconds')::int between 299 and 330,
  'el último latido se calcula con la hora del servidor');

-- ---------------------------------------------------------------- reemplazo
select is((public.register_device('dddddddd-0000-0000-0000-0000000000a2', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja 2', true) ->> 'replaced')::int,
  1, 'reemplazar revoca a la otra y lo dice');
select isnt((select revoked_at from public.devices where id = 'dddddddd-0000-0000-0000-00000000000a'), null::timestamptz, 'la anterior queda revocada');
select is((select revoked_at from public.devices where id = 'dddddddd-0000-0000-0000-0000000000a2'), null::timestamptz, 'la nueva queda activa');
select is((select count(*)::int from public.devices where store_id = 'aaaaaaaa-0000-0000-0000-000000000001' and revoked_at is null), 1, 'siempre una sola activa');
select is((select revoked_at from public.devices where id = 'dddddddd-0000-0000-0000-00000000000b'), null::timestamptz, 'la caja de otra tienda no se toca');

-- ---------------------------------------------------------------- liberar y volver
select lives_ok($$select public.release_device('dddddddd-0000-0000-0000-0000000000a2')$$, 'la caja libera su lugar');
select isnt((select revoked_at from public.devices where id = 'dddddddd-0000-0000-0000-0000000000a2'), null::timestamptz, 'queda revocada');
select lives_ok($$select public.release_device('dddddddd-0000-0000-0000-0000000000a2')$$, 'liberar otra vez no truena');
select lives_ok($$select public.release_device('dddddddd-0000-0000-0000-0000000000ff')$$, 'liberar un equipo que no existe no truena');
select is((public.register_device('dddddddd-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja 1') ->> 'ok')::boolean, true,
  'con el lugar libre, una caja revocada vuelve a registrarse sin reemplazar a nadie');
select is((select revoked_at from public.devices where id = 'dddddddd-0000-0000-0000-00000000000a'), null::timestamptz, 'y queda activa');

-- ---------------------------------------------------------------- índice y dueños ajenos
reset role;
select throws_ok($$insert into public.devices (id, store_id, name) values
  ('dddddddd-0000-0000-0000-0000000000a3', 'aaaaaaaa-0000-0000-0000-000000000001', 'Directo')$$, '23505', null,
  'el índice impide dos activos aunque se escriba directo (hasta como postgres)');

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$select public.register_device('dddddddd-0000-0000-0000-00000000000b', 'aaaaaaaa-0000-0000-0000-000000000001', 'Robada', true)$$,
  'P0001', 'EQUIPO_DE_OTRA_TIENDA', 'un equipo de otra tienda no se registra aquí');
select throws_ok($$select public.register_device('dddddddd-0000-0000-0000-0000000000a9', 'bbbbbbbb-0000-0000-0000-000000000001', 'Ajena', true)$$,
  'P0002', null, 'el dueño de A no registra en la tienda de B');
select throws_ok($$select public.release_device('dddddddd-0000-0000-0000-00000000000b')$$, 'P0002', null, 'ni libera la caja de B');

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
select throws_ok($$select public.register_device('dddddddd-0000-0000-0000-0000000000a8', 'aaaaaaaa-0000-0000-0000-000000000001', 'Celular', true)$$,
  'P0002', null, 'un usuario del celular no registra cajas');
reset role;
set local role anon;
select throws_ok($$select public.register_device('dddddddd-0000-0000-0000-0000000000a7', 'aaaaaaaa-0000-0000-0000-000000000001', 'Anon')$$,
  '42501', null, 'anon no registra cajas');
reset role;

-- ---------------------------------------------------------------- el candado en los comandos
-- La caja 1 está activa; la 2 y la de B no sirven para marcar comandos de A.
insert into public.store_commands (id, store_id, kind, payload, created_by) values
  ('c0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'comanda.crear',
   '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":1}]}', '11111111-0000-0000-0000-000000000002');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$update public.store_commands set status = 'aplicado', result = '{"message":"x"}', applied_at = now()
  where id = 'c0000000-0000-0000-0000-000000000001'$$, 'P0001', 'CAJA_REVOCADA', 'marcar un comando sin decir con qué equipo se rechaza');
select throws_ok($$update public.store_commands set status = 'aplicado', result = '{"message":"x"}', applied_at = now(),
  resolved_by_device = 'dddddddd-0000-0000-0000-0000000000a2' where id = 'c0000000-0000-0000-0000-000000000001'$$,
  'P0001', 'CAJA_REVOCADA', 'con un equipo revocado también (esa caja ya fue reemplazada)');
select throws_ok($$update public.store_commands set status = 'aplicado', result = '{"message":"x"}', applied_at = now(),
  resolved_by_device = 'dddddddd-0000-0000-0000-00000000000b' where id = 'c0000000-0000-0000-0000-000000000001'$$,
  'P0001', 'CAJA_REVOCADA', 'y con el equipo de otra tienda');
select lives_ok($$update public.store_commands set status = 'aplicado', result = '{"message":"ok"}', applied_at = now(),
  resolved_by_device = 'dddddddd-0000-0000-0000-00000000000a' where id = 'c0000000-0000-0000-0000-000000000001'$$,
  'con el equipo activo de la tienda se marca');
reset role;

select * from finish();
rollback;
