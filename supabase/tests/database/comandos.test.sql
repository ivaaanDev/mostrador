-- E4 · Comandos del celular: submit_command, store_commands y quién puede qué.
begin;
create extension if not exists pgtap with schema extensions;
select plan(90);

-- Tienda A: cuenta de la tienda + admin, cajera A (caja.entrada, caja.corte), cajera B (venta.eliminarTicket),
-- apagado, sin celular y «spam» (sin permisos extra). Tienda B: cuenta + admin.
insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'tienda-a@test.local'),
  ('a0000000-0000-0000-0000-000000000002', 'admin-a@test.local'),
  ('a0000000-0000-0000-0000-000000000003', 'cajera-a@test.local'),
  ('a0000000-0000-0000-0000-000000000004', 'cajera-b@test.local'),
  ('a0000000-0000-0000-0000-000000000005', 'apagado-a@test.local'),
  ('a0000000-0000-0000-0000-000000000006', 'sincel-a@test.local'),
  ('a0000000-0000-0000-0000-000000000007', 'spam-a@test.local'),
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
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000003', 'Cajera A', 'cajero', '["caja.entrada","caja.corte"]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000003'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000004', 'Cajera B', 'cajero', '["venta.eliminarTicket"]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000004'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000005', 'Apagado', 'admin', '[]', false, true, now(), now(), 'a0000000-0000-0000-0000-000000000005'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000006', 'Sin celular', 'admin', '[]', true, false, now(), now(), 'a0000000-0000-0000-0000-000000000006'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000007', 'Spam', 'cajero', '[]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000007'),
  ('bbbbbbbb-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000002', 'Admin B', 'admin', '[]', true, true, now(), now(), 'b0000000-0000-0000-0000-000000000002');
-- La caja activa de la tienda A: la que marca los comandos (una sola caja por tienda, ADR-017).
insert into public.devices (id, store_id, name) values
  ('dddddddd-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'Caja A');

-- ---------------------------------------------------------------- el catálogo de tipos
select is((select count(*)::int from public.command_kinds), 5, 'hay 5 tipos de comando');
select is((select permission from public.command_kinds where kind = 'caja.cerrar'), 'caja.corte', 'cerrar la caja pide caja.corte');
select is((select count(*)::int from public.command_kinds k where not exists (select 1 from public.permission_catalog c where c.key = k.permission)),
  0, 'cada tipo pide un permiso que existe en el catálogo');

-- ================================================================ la cajera A manda comandos
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
set local role authenticated;

select is((select status from public.submit_command('c0000000-0000-0000-0000-000000000001', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":2}],"note":"sin hielo"}')), 'pendiente', 'comanda.crear bien formada queda pendiente');
select is((select created_by from public.store_commands where id = 'c0000000-0000-0000-0000-000000000001'), '11111111-0000-0000-0000-000000000003'::uuid,
  'created_by es el store_users.id de quien la mandó');
select is((select store_id from public.store_commands where id = 'c0000000-0000-0000-0000-000000000001'), 'aaaaaaaa-0000-0000-0000-000000000001'::uuid,
  'la tienda sale del usuario, no del payload');
select is((select status from public.submit_command('c0000000-0000-0000-0000-000000000002', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","grams":500},{"productId":"eeeeeeee-0000-0000-0000-000000000002","qty":1}]}')), 'pendiente',
  'comanda.crear con granel y sin nota');
select is((select status from public.submit_command('c0000000-0000-0000-0000-000000000003', 'caja.entrada',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","amountCents":1000,"reason":"Cambio"}')), 'pendiente', 'caja.entrada bien formada');
select is((select status from public.submit_command('c0000000-0000-0000-0000-000000000004', 'caja.cerrar',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","countedCents":0}')), 'pendiente', 'caja.cerrar con 0 contado');

-- permisos
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000005', 'caja.salida',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","amountCents":100,"reason":"Gas"}')$$, 'P0001', 'SIN_PERMISO', 'sin caja.salida: SIN_PERMISO');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000006', 'comanda.cancelar',
  '{"commandId":"c0000000-0000-0000-0000-000000000001"}')$$, 'P0001', 'SIN_PERMISO', 'sin venta.eliminarTicket: SIN_PERMISO');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000007', 'reporte.todo', '{}')$$, 'P0001', 'FORMATO', 'tipo desconocido: FORMATO');
select is((select count(*)::int from public.store_commands where id in ('c0000000-0000-0000-0000-000000000005', 'c0000000-0000-0000-0000-000000000006', 'c0000000-0000-0000-0000-000000000007')),
  0, 'lo rechazado no deja fila');

-- formato
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear', '{"lines":[]}')$$, 'P0001', 'FORMATO', 'comanda sin renglones');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear', '{}')$$, 'P0001', 'FORMATO', 'comanda sin lines');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":1,"grams":5}]}')$$, 'P0001', 'FORMATO', 'qty y grams juntos');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001"}]}')$$, 'P0001', 'FORMATO', 'ni qty ni grams');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":0}]}')$$, 'P0001', 'FORMATO', 'qty 0');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":1.5}]}')$$, 'P0001', 'FORMATO', 'qty con decimales');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":"2"}]}')$$, 'P0001', 'FORMATO', 'qty como texto');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear',
  '{"lines":[{"productId":"no-es-uuid","qty":1}]}')$$, 'P0001', 'FORMATO', 'productId que no es UUID');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":1,"price":1}]}')$$, 'P0001', 'FORMATO', 'llave de más en el renglón: el celular no manda precios');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":1}],"total":5}')$$, 'P0001', 'FORMATO', 'llave de más en la comanda');
select throws_ok(format($f$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear', %L)$f$,
  jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('productId', 'eeeeeeee-0000-0000-0000-000000000001', 'qty', 1)), 'note', repeat('x', 121))::text),
  'P0001', 'FORMATO', 'nota de 121 letras');
select throws_ok(format($f$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear', %L)$f$,
  (select jsonb_build_object('lines', jsonb_agg(jsonb_build_object('productId', 'eeeeeeee-0000-0000-0000-000000000001', 'qty', 1)))::text from generate_series(1, 501))),
  'P0001', 'FORMATO', 'más de 500 renglones');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'comanda.crear', '[]')$$, 'P0001', 'FORMATO', 'el payload no es un objeto');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'caja.entrada',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","amountCents":0,"reason":"Cambio"}')$$, 'P0001', 'FORMATO', 'monto 0');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'caja.entrada',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","amountCents":-5,"reason":"Cambio"}')$$, 'P0001', 'FORMATO', 'monto negativo');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'caja.entrada',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","amountCents":100,"reason":"   "}')$$, 'P0001', 'FORMATO', 'motivo en blanco');
select throws_ok(format($f$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'caja.entrada', %L)$f$,
  jsonb_build_object('cashSessionId', 'c5000000-0000-0000-0000-000000000001', 'amountCents', 100, 'reason', repeat('m', 121))::text),
  'P0001', 'FORMATO', 'motivo de 121 letras');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'caja.entrada',
  '{"cashSessionId":"caja","amountCents":100,"reason":"Cambio"}')$$, 'P0001', 'FORMATO', 'cashSessionId que no es UUID');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'caja.cerrar',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","countedCents":-1}')$$, 'P0001', 'FORMATO', 'contado negativo');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000010', 'caja.cerrar',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001"}')$$, 'P0001', 'FORMATO', 'cerrar sin contado');
select throws_ok($$select public.submit_command(null, 'caja.cerrar',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","countedCents":5}')$$, 'P0001', 'FORMATO', 'sin id');

-- idempotencia
select is((select id from public.submit_command('c0000000-0000-0000-0000-000000000001', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":2}],"note":"sin hielo"}')), 'c0000000-0000-0000-0000-000000000001'::uuid,
  'el mismo comando otra vez responde el que ya existe');
select is((select count(*)::int from public.store_commands where id = 'c0000000-0000-0000-0000-000000000001'), 1, 'y no se duplica');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000001', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":9}]}')$$, 'P0001', 'ID_OCUPADO', 'el mismo id con otro payload: ID_OCUPADO');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000004', 'caja.entrada',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","amountCents":100,"reason":"Cambio"}')$$, 'P0001', 'ID_OCUPADO', 'el mismo id con otro tipo: ID_OCUPADO');

-- lectura propia y escritura prohibida
select is((select count(*)::int from public.store_commands), 4, 'la cajera ve sus 4 comandos');
select throws_ok($$insert into public.store_commands (id, store_id, kind, payload, created_by) values
  ('c0000000-0000-0000-0000-0000000000f1', 'aaaaaaaa-0000-0000-0000-000000000001', 'caja.entrada',
   '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","amountCents":1,"reason":"x"}', '11111111-0000-0000-0000-000000000003')$$,
  '42501', null, 'el celular no inserta directo: solo por submit_command');
select lives_ok($$update public.store_commands set status = 'aplicado', result = '{"message":"listo"}', applied_at = now()
    where id = 'c0000000-0000-0000-0000-000000000003'$$,
  'el celular intenta marcar «aplicado»: no truena, pero RLS no le deja ninguna fila');
select is((select status from public.store_commands where id = 'c0000000-0000-0000-0000-000000000003'), 'pendiente', 'y sigue pendiente');
select throws_ok($$delete from public.store_commands$$, '42501', null, 'el celular no borra');
select throws_ok($$update public.store_commands set payload = '{}'::jsonb$$, '42501', null, 'ni cambia el payload (sin permiso de columna)');
select throws_ok($$select * from public.command_kinds$$, '42501', null, 'la tabla de tipos no es del celular');
reset role;

-- ================================================================ la cajera B cancela (venta.eliminarTicket)
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004","role":"authenticated"}', true);
set local role authenticated;
select is((select status from public.submit_command('c0000000-0000-0000-0000-000000000020', 'comanda.cancelar',
  '{"commandId":"c0000000-0000-0000-0000-000000000001"}')), 'pendiente', 'con venta.eliminarTicket cancela la comanda de otra compañera');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000021', 'comanda.cancelar',
  '{"commandId":"c0000000-0000-0000-0000-0000000000aa"}')$$, 'P0001', 'NO_EXISTE', 'cancelar una comanda que no existe: NO_EXISTE');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000021', 'comanda.cancelar',
  '{"commandId":"c0000000-0000-0000-0000-000000000003"}')$$, 'P0001', 'NO_EXISTE', 'cancelar algo que no es una comanda: NO_EXISTE');
select is((select count(*)::int from public.store_commands), 1, 'la cajera B solo ve el suyo');
reset role;

-- ================================================================ el admin del celular
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.store_commands), 5, 'el admin ve los comandos de toda su tienda');
select is((select status from public.submit_command('c0000000-0000-0000-0000-000000000030', 'caja.salida',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","amountCents":100,"reason":"Gas"}')), 'pendiente', 'el admin puede mandar una salida');
select lives_ok($$update public.store_commands set status = 'aplicado', result = '{"message":"listo"}', applied_at = now()$$,
  'el admin del celular intenta marcar «aplicado»: no truena');
select is((select count(*)::int from public.store_commands where status <> 'pendiente'), 0, 'y no cambia ninguna fila');
reset role;

-- ================================================================ otra tienda
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.store_commands), 0, 'el admin de B no ve nada de A');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000040', 'comanda.cancelar',
  '{"commandId":"c0000000-0000-0000-0000-000000000001"}')$$, 'P0001', 'NO_EXISTE', 'no cancela la comanda de otra tienda');
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000001', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":2}],"note":"sin hielo"}')$$, 'P0001', 'ID_OCUPADO', 'ni usa un id que ya es de otra tienda');
reset role;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.store_commands), 0, 'la cuenta de la tienda B no ve nada de A');
select lives_ok($$update public.store_commands set status = 'rechazado', result = '{"message":"no"}', applied_at = now()$$,
  'la cuenta de B intenta resolver comandos de A: no truena');
reset role;
select is((select count(*)::int from public.store_commands where status <> 'pendiente'), 0, 'nada de A cambió');

-- ================================================================ usuarios sin acceso
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000005","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000050', 'caja.cerrar',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","countedCents":1}')$$, 'P0001', 'SIN_ACCESO', 'usuario desactivado: SIN_ACCESO');
select is((select count(*)::int from public.store_commands), 0, 'y no lee nada');
reset role;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000006","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000051', 'caja.cerrar',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","countedCents":1}')$$, 'P0001', 'SIN_ACCESO', 'sin acceso al celular: SIN_ACCESO');
select is((select count(*)::int from public.store_commands), 0, 'y no lee nada');
reset role;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000052', 'caja.cerrar',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","countedCents":1}')$$, 'P0001', 'SIN_ACCESO', 'la cuenta de la tienda no manda comandos');
reset role;
set local role anon;
select throws_ok($$select public.submit_command('c0000000-0000-0000-0000-000000000053', 'caja.cerrar',
  '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","countedCents":1}')$$, '42501', null, 'anon no llama submit_command');
select is((select count(*)::int from information_schema.table_privileges where table_name = 'store_commands' and grantee = 'anon'), 0, 'anon no tiene ningún privilegio sobre la tabla');
reset role;

-- ================================================================ la cuenta de la tienda resuelve
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.store_commands), 6, 'la cuenta de la tienda ve los 6 comandos de su tienda');
select lives_ok($$update public.store_commands set status = 'aplicado', result = '{"message":"Comanda creada","ticketNumber":3}', applied_at = now(), resolved_by_device = 'dddddddd-0000-0000-0000-00000000000a'
    where id = 'c0000000-0000-0000-0000-000000000001'$$, 'la cuenta de la tienda marca «aplicado»');
select is((select result ->> 'ticketNumber' from public.store_commands where id = 'c0000000-0000-0000-0000-000000000001'), '3', 'con su resultado');
select lives_ok($$update public.store_commands set status = 'rechazado', result = '{"message":"La caja ya cambió."}', applied_at = now(),
      resolved_by_device = 'dddddddd-0000-0000-0000-00000000000a'
    where id = 'c0000000-0000-0000-0000-000000000004'$$, 'y marca «rechazado»');
select is((select status from public.store_commands where id = 'c0000000-0000-0000-0000-000000000004'), 'rechazado', 'con su estado');
select throws_ok($$update public.store_commands set status = 'pendiente', result = null, applied_at = null where id = 'c0000000-0000-0000-0000-000000000001'$$,
  'P0001', null, 'un comando resuelto no vuelve a pendiente');
select throws_ok($$update public.store_commands set status = 'rechazado', result = '{"message":"x"}', applied_at = now() where id = 'c0000000-0000-0000-0000-000000000001'$$,
  'P0001', null, 'ni cambia de aplicado a rechazado');
select throws_ok($$update public.store_commands set status = 'aplicado', result = '{"message":"x"}', applied_at = null where id = 'c0000000-0000-0000-0000-000000000002'$$,
  'P0001', null, 'resolver exige applied_at');
select throws_ok($$update public.store_commands set status = 'rechazado', result = '{"nota":"x"}', applied_at = now(), resolved_by_device = 'dddddddd-0000-0000-0000-00000000000a' where id = 'c0000000-0000-0000-0000-000000000002'$$,
  '23514', null, 'resolver exige un mensaje en result');
select throws_ok($$update public.store_commands set kind = 'caja.entrada' where id = 'c0000000-0000-0000-0000-000000000002'$$,
  '42501', null, 'la cuenta de la tienda no cambia el tipo');
select throws_ok($$update public.store_commands set payload = '{}'::jsonb where id = 'c0000000-0000-0000-0000-000000000002'$$,
  '42501', null, 'ni el payload');
select throws_ok($$delete from public.store_commands where id = 'c0000000-0000-0000-0000-000000000002'$$, '42501', null, 'nadie borra');
select throws_ok($$insert into public.store_commands (id, store_id, kind, payload, created_by) values
  ('c0000000-0000-0000-0000-0000000000f2', 'aaaaaaaa-0000-0000-0000-000000000001', 'caja.entrada',
   '{"cashSessionId":"c5000000-0000-0000-0000-000000000001","amountCents":1,"reason":"x"}', '11111111-0000-0000-0000-000000000003')$$,
  '42501', null, 'la cuenta de la tienda tampoco inserta: los comandos son del celular');
reset role;
select throws_ok($$update public.store_commands set kind = 'caja.entrada' where id = 'c0000000-0000-0000-0000-000000000002'$$,
  'P0001', null, 'el trigger congela el tipo hasta para postgres');

-- ================================================================ tope de pendientes
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000007","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from (select public.submit_command(
    ('d0000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'comanda.crear',
    '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":1}]}') from generate_series(1, 30) g) s), 30, 'entran 30 comandos pendientes');
select throws_ok($$select public.submit_command('d0000000-0000-0000-0000-0000000000ff', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":1}]}')$$, 'P0001', 'DEMASIADOS_PENDIENTES', 'el 31.º se rechaza: DEMASIADOS_PENDIENTES');
select is((select id from public.submit_command('d0000000-0000-0000-0000-000000000001', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":1}]}')), 'd0000000-0000-0000-0000-000000000001'::uuid,
  'reenviar uno que ya existe no cuenta para el tope');
reset role;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$update public.store_commands set status = 'aplicado', result = '{"message":"ok"}', applied_at = now(),
      resolved_by_device = 'dddddddd-0000-0000-0000-00000000000a'
    where id = 'd0000000-0000-0000-0000-000000000001'$$, 'la caja resuelve uno');
reset role;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000007","role":"authenticated"}', true);
set local role authenticated;
select is((select status from public.submit_command('d0000000-0000-0000-0000-0000000000ff', 'comanda.crear',
  '{"lines":[{"productId":"eeeeeeee-0000-0000-0000-000000000001","qty":1}]}')), 'pendiente', 'con uno menos pendiente, entra otro');
reset role;

-- ================================================================ ticket_events acepta «celular» sin perder el solo agregar
insert into public.ticket_events (store_id, id, ticket_id, line_id, business_date, type, source, product_id, description, code, qty, unit_price_cents, amount_cents, operator_id, created_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', '1e000000-0000-0000-0000-000000000001', '2026-11-29', 'agregado', 'celular',
   'eeeeeeee-0000-0000-0000-000000000001', 'Coca 600 ml', '111', 2, 1800, 3600, '11111111-0000-0000-0000-000000000003', now());
select is((select source from public.ticket_events where id = '7e000000-0000-0000-0000-000000000001'), 'celular', 'la bitácora acepta la fuente celular');
select throws_ok($$insert into public.ticket_events (store_id, id, ticket_id, business_date, type, source, description, qty, unit_price_cents, amount_cents, operator_id, created_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000001', '2026-11-29', 'agregado', 'telepatia', 'X', 1, 1, 1, '11111111-0000-0000-0000-000000000003', now())$$,
  '23514', null, 'y sigue rechazando una fuente que no existe');
select throws_ok($$update public.ticket_events set qty = 5 where id = '7e000000-0000-0000-0000-000000000001'$$, 'P0001', null, 'ticket_events sigue siendo solo agregar');
select is((select count(*)::int from pg_trigger where tgrelid = 'public.ticket_events'::regclass and tgname in ('ticket_events_solo_agregar', 'ticket_events_no_truncate')), 2,
  'y conserva sus dos triggers');

-- ================================================================ Realtime
select ok(
  not exists (select 1 from pg_publication where pubname = 'supabase_realtime')
  or exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'store_commands'),
  'store_commands está en la publicación de Realtime (si el proyecto la tiene)');

select * from finish();
rollback;
