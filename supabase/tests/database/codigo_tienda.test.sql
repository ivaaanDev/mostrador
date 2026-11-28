-- E3 · stores.code: se genera solo, es único, tiene el formato, el dueño no lo cambia; y revoke_mobile_sessions es solo de service_role.
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'tienda-a@test.local'),
  ('a0000000-0000-0000-0000-000000000002', 'espejo-a@test.local');
insert into public.stores (id, name) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Tienda A'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'Tienda B');
insert into public.store_members (store_id, user_id, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'owner');

-- ---------------------------------------------------------------- generado
select ok((select code from public.stores where id = 'aaaaaaaa-0000-0000-0000-000000000001') ~ '^[2-9A-HJKMNP-Z]{6}$',
  'la tienda nueva recibe un código de 6 caracteres sin ambiguos');
select isnt((select code from public.stores where id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  (select code from public.stores where id = 'bbbbbbbb-0000-0000-0000-000000000001'), 'dos tiendas no comparten código');
select ok(not exists (select 1 from public.stores where code is null), 'ninguna tienda queda sin código (las existentes se rellenaron)');
select col_not_null('public', 'stores', 'code', 'el código es obligatorio');

-- ---------------------------------------------------------------- único y con formato
select throws_ok(
  $$insert into public.stores (name, code) select 'Repetida', code from public.stores where id = 'aaaaaaaa-0000-0000-0000-000000000001'$$,
  '23505', null, 'un código repetido se rechaza');
select throws_ok($$insert into public.stores (name, code) values ('Mala', 'ABC0O1')$$, '23514', null,
  'los caracteres ambiguos (0, O, 1) se rechazan');
select throws_ok($$insert into public.stores (name, code) values ('Corta', 'ABC')$$, '23514', null, 'un código de otra longitud se rechaza');

-- ---------------------------------------------------------------- congelado
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$update public.stores set name = 'Tienda A nueva' where id = 'aaaaaaaa-0000-0000-0000-000000000001'$$,
  'el dueño sí cambia el nombre de su tienda');
select throws_ok($$update public.stores set code = 'ZZZZZZ' where id = 'aaaaaaaa-0000-0000-0000-000000000001'$$, 'P0001', null,
  'el dueño no puede cambiar el código');

-- ---------------------------------------------------------------- revoke_mobile_sessions
select throws_ok($$select public.revoke_mobile_sessions('a0000000-0000-0000-0000-000000000002')$$, '42501', null,
  'authenticated no cierra sesiones de otros');
reset role;
set local role anon;
select throws_ok($$select public.revoke_mobile_sessions('a0000000-0000-0000-0000-000000000002')$$, '42501', null, 'anon tampoco');
reset role;
set local role service_role;
select lives_ok($$select public.revoke_mobile_sessions('a0000000-0000-0000-0000-000000000002')$$, 'service_role sí la ejecuta');

select * from finish();
rollback;
