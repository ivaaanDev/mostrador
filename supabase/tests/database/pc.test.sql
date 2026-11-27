-- E1 · La PC de la tienda (cuenta dueña) escribe su tienda y no otra; las tablas de solo agregar no se editan.
begin;
create extension if not exists pgtap with schema extensions;
select plan(53);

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
-- Usuario espejo del celular (lo crea la E3): solo lee.
insert into public.store_users (store_id, id, name, role, permissions, active, mobile_access, created_at, updated_at, auth_user_id) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 'Admin', 'admin', '[]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000002');

-- ---------------------------------------------------------------- departamentos fijos
select is((select count(*)::int from public.departments where store_id = 'aaaaaaaa-0000-0000-0000-000000000001'), 10,
  'la tienda nueva trae 10 departamentos');
select is((select count(*)::int from public.departments where store_id = 'aaaaaaaa-0000-0000-0000-000000000001' and id in (
  'e73b06d4-34e2-409b-a6a3-e593301c670c', '62d29d47-3195-44fb-984f-0e547b00b3e7', '6df9e9d0-eb59-4800-9cb1-cc73df870bee',
  '4edf87c1-566d-4c16-99bb-c98650280730', '148185bc-bdcf-455c-86b7-97a5ac9a369b', '0e12a75d-38e1-476d-943b-13ba8965699c',
  'f4d4107d-a6d7-4232-9751-8bbd485079ce', '5c6765d1-0f00-4b9f-a86b-e44235d6cb5d', '265590c7-da0b-46c3-a17c-8cd31f3063c6',
  '79eaec9c-0e3e-4b07-b3e3-b9820bdb2a88')), 10, 'con los mismos UUID de la migración 0002 de la caja');
select is((select name from public.departments where id = '148185bc-bdcf-455c-86b7-97a5ac9a369b' and store_id = 'bbbbbbbb-0000-0000-0000-000000000001'),
  'Cremería y lácteos', 'cada tienda tiene los suyos');
insert into public.departments (store_id, id, name, active, created_at, updated_at)
  values ('bbbbbbbb-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-00000000000b', 'De B', true, now(), now());

-- ---------------------------------------------------------------- la PC de A escribe
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;

select lives_ok($$insert into public.store_users (store_id, id, name, role, permissions, active, mobile_access, created_at, updated_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000009', 'Cajero', 'cajero', '["venta.mayoreo"]', true, false, now(), now())$$,
  'inserta un usuario (sin hash ni contadores)');
select lives_ok($$insert into public.departments (store_id, id, name, active, created_at, updated_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-00000000000a', 'Nuevo', true, now(), now())$$,
  'inserta un departamento');
select lives_ok($$insert into public.products (store_id, id, description, department_id, unit, cost_cents, price_cents, wholesale_price_cents, min_stock, active, barcodes, created_at, updated_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 'Coca 600 ml', 'e73b06d4-34e2-409b-a6a3-e593301c670c', 'pieza', 1200, 1800, null, 0, true, array['111', '222'], '2026-11-25T10:00:00Z', '2026-11-25T10:00:00Z')$$,
  'inserta un producto con dos códigos');
select is((select count(*)::int from public.product_barcodes where product_id = 'eeeeeeee-0000-0000-0000-000000000001'), 2,
  'el trigger llena product_barcodes');

-- upsert (como lo hará la E2): cambia el producto y quita un código
select lives_ok($$insert into public.products (store_id, id, description, department_id, unit, cost_cents, price_cents, wholesale_price_cents, min_stock, active, barcodes, created_at, updated_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 'Coca 600 ml NR', 'e73b06d4-34e2-409b-a6a3-e593301c670c', 'pieza', 1200, 1900, null, 0, true, array['111'], '2026-11-25T10:00:00Z', '2026-11-25T11:00:00Z')
  on conflict (store_id, id) do update set description = excluded.description, price_cents = excluded.price_cents, barcodes = excluded.barcodes, updated_at = excluded.updated_at$$,
  'upsert por (store_id, id)');
select is((select price_cents from public.products where id = 'eeeeeeee-0000-0000-0000-000000000001'), 1900::bigint, 'el upsert actualizó el precio');
select is((select count(*)::int from public.product_barcodes where product_id = 'eeeeeeee-0000-0000-0000-000000000001'), 1,
  'y quitó el código que ya no está');
-- reenvío viejo: no pisa
select lives_ok($$insert into public.products (store_id, id, description, department_id, unit, cost_cents, price_cents, wholesale_price_cents, min_stock, active, barcodes, created_at, updated_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 'Coca vieja', 'e73b06d4-34e2-409b-a6a3-e593301c670c', 'pieza', 1200, 1000, null, 0, true, array['111', '333'], '2026-11-25T10:00:00Z', '2026-11-25T09:00:00Z')
  on conflict (store_id, id) do update set description = excluded.description, price_cents = excluded.price_cents, barcodes = excluded.barcodes, updated_at = excluded.updated_at$$,
  'un reenvío viejo no truena');
select is((select description from public.products where id = 'eeeeeeee-0000-0000-0000-000000000001'), 'Coca 600 ml NR',
  'y no pisa lo más nuevo');
select is((select count(*)::int from public.product_barcodes where product_id = 'eeeeeeee-0000-0000-0000-000000000001' and code = '333'), 0,
  'ni los códigos');

select lives_ok($$insert into public.stock_movements (store_id, id, product_id, type, qty, cost_cents, operator_id, reason, reference, created_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 'entrada', 5, 1200, '11111111-0000-0000-0000-000000000002', null, null, now())$$,
  'inserta un movimiento de existencia');
select lives_ok($$insert into public.ticket_events (store_id, id, ticket_id, line_id, business_date, type, source, product_id, description, code, qty, unit_price_cents, previous_unit_price_cents, amount_cents, operator_id, created_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000001', '1e000000-0000-0000-0000-000000000001', '2026-11-25', 'agregado', 'escaner', 'eeeeeeee-0000-0000-0000-000000000001', 'Coca 600 ml', '111', 1, 1900, null, 1900, '11111111-0000-0000-0000-000000000002', now())$$,
  'inserta un evento del ticket');
select lives_ok($$insert into public.cash_sessions (store_id, id, business_date, opened_at, opened_by, opening_cents, closed_at, closed_by, counted_cents, expected_cents, cut_summary)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000001', '2026-11-25', now(), '11111111-0000-0000-0000-000000000002', 50000, null, null, null, null, null)$$,
  'abre una caja');
select lives_ok($$insert into public.cash_movements (store_id, id, cash_session_id, type, amount_cents, reason, operator_id, business_date, created_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000001', 'entrada', 1000, 'Cambio', '11111111-0000-0000-0000-000000000002', '2026-11-25', now())$$,
  'inserta una entrada de efectivo');
select lives_ok($$insert into public.sales (store_id, id, folio, device_id, ticket_id, business_date, cash_session_id, operator_id, total_cents, rounding_cents, paid_cents, change_cents, notes, status, created_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '5a1e0000-0000-0000-0000-000000000001', 1, 'de000000-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000001', '2026-11-25', 'c5000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 1900, 0, 2000, 100, null, 'cobrada', now())$$,
  'inserta una venta');
select lives_ok($$insert into public.sale_lines (store_id, id, sale_id, position, ticket_line_id, product_id, code, description, unit, price_mode, unit_price_cents, qty, fixed_amount_cents, discount_cents, amount_cents, cost_cents, cost_total_cents)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', '5a1e0000-0000-0000-0000-000000000001', 1, '1e000000-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', '111', 'Coca 600 ml', 'pieza', 'menudeo', 1900, 1, null, 0, 1900, 1200, 1200)$$,
  'inserta un renglón de venta');
select lives_ok($$insert into public.sale_refunds (store_id, id, sale_id, kind, cash_session_id, operator_id, reason, amount_cents, cost_total_cents, business_date, created_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'fe000000-0000-0000-0000-000000000001', '5a1e0000-0000-0000-0000-000000000001', 'devolucion', 'c5000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 'Se echó a perder', 1900, 1200, '2026-11-25', now())$$,
  'inserta un reembolso');
select lives_ok($$insert into public.sale_refund_lines (store_id, id, refund_id, sale_line_id, qty, amount_cents, cost_total_cents)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000001', 'fe000000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', 1, 1900, 1200)$$,
  'inserta un renglón de reembolso');
select lives_ok($$insert into public.audit_log (store_id, id, at, operator_id, action, entity, entity_id, data)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'a1000000-0000-0000-0000-000000000001', now(), '11111111-0000-0000-0000-000000000002', 'venta.devolucion', 'sales', '5a1e0000-0000-0000-0000-000000000001', '{"motivo":"x"}')$$,
  'inserta una fila de la bitácora');

-- reenvío idéntico de una tabla de solo agregar: no duplica ni truena
select lives_ok($$insert into public.stock_movements (store_id, id, product_id, type, qty, cost_cents, operator_id, reason, reference, created_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 'entrada', 5, 1200, '11111111-0000-0000-0000-000000000002', null, null, now())
  on conflict (store_id, id) do nothing$$, 'reenviar un movimiento (DO NOTHING) pasa');
select is((select count(*)::int from public.stock_movements), 1, 'y no se duplica');

-- ventas canceladas y cajas cerradas no vuelven atrás
select lives_ok($$update public.sales set status = 'cancelada', cancelled_at = now(), cancelled_by = '11111111-0000-0000-0000-000000000002', cancel_reason = 'Error' where id = '5a1e0000-0000-0000-0000-000000000001'$$,
  'cancela la venta');
select lives_ok($$update public.sales set status = 'cobrada', cancelled_at = null where id = '5a1e0000-0000-0000-0000-000000000001'$$, 'un reenvío de la versión vieja no truena');
select is((select status from public.sales where id = '5a1e0000-0000-0000-0000-000000000001'), 'cancelada', 'la venta sigue cancelada');
select lives_ok($$update public.cash_sessions set closed_at = now(), closed_by = '11111111-0000-0000-0000-000000000002', counted_cents = 51000, expected_cents = 51000, cut_summary = '{"cut":{"profitCents":700}}' where id = 'c5000000-0000-0000-0000-000000000001'$$,
  'cierra la caja');
select lives_ok($$update public.cash_sessions set closed_at = null, counted_cents = null where id = 'c5000000-0000-0000-0000-000000000001'$$, 'reabrirla no truena');
select isnt((select closed_at from public.cash_sessions where id = 'c5000000-0000-0000-0000-000000000001'), null, 'la caja sigue cerrada');

-- ---------------------------------------------------------------- solo agregar: ni la PC edita ni borra
select throws_ok($$update public.stock_movements set qty = 99$$, '42501', null, 'PC: UPDATE stock_movements');
select throws_ok($$delete from public.stock_movements$$, '42501', null, 'PC: DELETE stock_movements');
select throws_ok($$update public.ticket_events set qty = 99$$, '42501', null, 'PC: UPDATE ticket_events');
select throws_ok($$delete from public.ticket_events$$, '42501', null, 'PC: DELETE ticket_events');
select throws_ok($$update public.cash_movements set amount_cents = 1$$, '42501', null, 'PC: UPDATE cash_movements');
select throws_ok($$delete from public.cash_movements$$, '42501', null, 'PC: DELETE cash_movements');
select throws_ok($$update public.sale_refunds set amount_cents = 1$$, '42501', null, 'PC: UPDATE sale_refunds');
select throws_ok($$delete from public.sale_refunds$$, '42501', null, 'PC: DELETE sale_refunds');
select throws_ok($$update public.sale_refund_lines set qty = 9$$, '42501', null, 'PC: UPDATE sale_refund_lines');
select throws_ok($$delete from public.sale_refund_lines$$, '42501', null, 'PC: DELETE sale_refund_lines');
select throws_ok($$update public.audit_log set action = 'x'$$, '42501', null, 'PC: UPDATE audit_log');
select throws_ok($$delete from public.audit_log$$, '42501', null, 'PC: DELETE audit_log');

-- ---------------------------------------------------------------- la PC no escribe fuera de lo suyo
select throws_ok($$insert into public.departments (store_id, id, name, active, created_at, updated_at)
  values ('bbbbbbbb-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-0000000000ff', 'Intruso', true, now(), now())$$,
  '42501', null, 'no inserta en la tienda de otro');
select lives_ok($$update public.departments set name = 'Hackeado' where id = 'dddddddd-0000-0000-0000-00000000000b'$$, 'actualizar filas de otra tienda no truena (no las ve)');
select throws_ok($$delete from public.departments$$, '42501', null, 'nunca borra');
select throws_ok($$insert into public.store_users (store_id, id, name, role, permissions, active, mobile_access, created_at, updated_at, auth_user_id)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-0000000000aa', 'Falso', 'admin', '[]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'la PC no puede escribir auth_user_id (insert)');
select throws_ok($$update public.store_users set auth_user_id = 'a0000000-0000-0000-0000-000000000001' where id = '11111111-0000-0000-0000-000000000009'$$,
  '42501', null, 'la PC no puede escribir auth_user_id (update)');
select throws_ok($$insert into public.product_barcodes (store_id, product_id, code) values ('aaaaaaaa-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', '999')$$,
  '42501', null, 'product_barcodes solo lo llena el trigger');
reset role;

select is((select name from public.departments where id = 'dddddddd-0000-0000-0000-00000000000b'), 'De B', 'pero no cambió nada');

-- ---------------------------------------------------------------- ni siquiera con privilegios totales
select throws_ok($$update public.stock_movements set qty = 99$$, 'P0001', null, 'postgres: UPDATE stock_movements lo frena el trigger');
select throws_ok($$delete from public.audit_log$$, 'P0001', null, 'postgres: DELETE audit_log lo frena el trigger');

-- ---------------------------------------------------------------- el celular no escribe
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$insert into public.departments (store_id, id, name, active, created_at, updated_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-0000000000cc', 'Del celular', true, now(), now())$$,
  '42501', null, 'el usuario del celular no inserta');
reset role;

-- ---------------------------------------------------------------- anon no ve ni escribe nada
set local role anon;
select throws_ok($$select * from public.departments$$, '42501', null, 'anon no lee');
reset role;

select * from finish();
rollback;
