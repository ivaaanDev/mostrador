-- E1 · Lo que lee cada usuario del celular, según sus permisos, y que nunca escribe.
begin;
create extension if not exists pgtap with schema extensions;
select plan(59);

-- Tienda A: cuenta de la tienda + 6 usuarios del celular + un viewer viejo. Tienda B: cuenta + un admin.
insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'tienda-a@test.local'),
  ('a0000000-0000-0000-0000-000000000002', 'admin-a@test.local'),
  ('a0000000-0000-0000-0000-000000000003', 'venta-a@test.local'),
  ('a0000000-0000-0000-0000-000000000004', 'corte-a@test.local'),
  ('a0000000-0000-0000-0000-000000000005', 'nada-a@test.local'),
  ('a0000000-0000-0000-0000-000000000006', 'apagado-a@test.local'),
  ('a0000000-0000-0000-0000-000000000007', 'sincel-a@test.local'),
  ('a0000000-0000-0000-0000-000000000008', 'viewer-a@test.local'),
  ('b0000000-0000-0000-0000-000000000001', 'tienda-b@test.local'),
  ('b0000000-0000-0000-0000-000000000002', 'admin-b@test.local');
insert into public.stores (id, name) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Tienda A'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'Tienda B');
insert into public.store_members (store_id, user_id, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'owner'),
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000008', 'viewer'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'owner');
insert into public.store_users (store_id, id, name, role, permissions, active, mobile_access, created_at, updated_at, auth_user_id) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 'Admin', 'admin', '[]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000002'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000003', 'Cajera de ventas', 'cajero', '["venta.verDelDia"]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000003'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000004', 'Cajera de corte', 'cajero', '["caja.corte"]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000004'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000005', 'Cajera sin nada', 'cajero', '[]', true, true, now(), now(), 'a0000000-0000-0000-0000-000000000005'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000006', 'Apagado', 'admin', '[]', false, true, now(), now(), 'a0000000-0000-0000-0000-000000000006'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000007', 'Sin celular', 'admin', '[]', true, false, now(), now(), 'a0000000-0000-0000-0000-000000000007'),
  ('bbbbbbbb-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000002', 'Admin B', 'admin', '[]', true, true, now(), now(), 'b0000000-0000-0000-0000-000000000002');

-- Datos de la tienda A (los escribe la PC; aquí, con privilegios totales).
insert into public.products (store_id, id, description, department_id, unit, cost_cents, price_cents, wholesale_price_cents, min_stock, active, barcodes, created_at, updated_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 'Coca 600 ml', 'e73b06d4-34e2-409b-a6a3-e593301c670c', 'pieza', 1200, 1800, null, 0, true, array['111'], now(), now());
insert into public.stock_movements (store_id, id, product_id, type, qty, cost_cents, operator_id, created_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 'entrada', 5, 1200, '11111111-0000-0000-0000-000000000002', now()),
  ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000002', 'eeeeeeee-0000-0000-0000-000000000001', 'venta', -2, null, '11111111-0000-0000-0000-000000000002', now());
insert into public.ticket_events (store_id, id, ticket_id, line_id, business_date, type, source, product_id, description, code, qty, unit_price_cents, amount_cents, operator_id, created_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000001', '1e000000-0000-0000-0000-000000000001', '2026-11-25', 'agregado', 'escaner', 'eeeeeeee-0000-0000-0000-000000000001', 'Coca 600 ml', '111', 1, 1800, 1800, '11111111-0000-0000-0000-000000000002', now());
insert into public.cash_sessions (store_id, id, business_date, opened_at, opened_by, opening_cents, closed_at, closed_by, counted_cents, expected_cents, cut_summary) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000001', '2026-11-25', now(), '11111111-0000-0000-0000-000000000002', 50000, now(), '11111111-0000-0000-0000-000000000002', 51800, 51800,
   '{"cut":{"expectedCents":51800,"openingCents":50000,"profitCents":600,"salesWithoutCostCents":0,"departments":[{"name":"Abarrotes","amountCents":1800}]},"countedCents":51800,"differenceCents":0,"openTickets":0}');
insert into public.cash_movements (store_id, id, cash_session_id, type, amount_cents, reason, operator_id, business_date, created_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000001', 'entrada', 1000, 'Cambio', '11111111-0000-0000-0000-000000000002', '2026-11-25', now());
insert into public.sales (store_id, id, folio, device_id, ticket_id, business_date, cash_session_id, operator_id, total_cents, rounding_cents, paid_cents, change_cents, status, created_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '5a1e0000-0000-0000-0000-000000000001', 1, 'de000000-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000001', '2026-11-25', 'c5000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 1800, 0, 2000, 200, 'cobrada', now());
insert into public.sale_lines (store_id, id, sale_id, position, ticket_line_id, product_id, code, description, unit, price_mode, unit_price_cents, qty, discount_cents, amount_cents, cost_cents, cost_total_cents) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', '5a1e0000-0000-0000-0000-000000000001', 1, '1e000000-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', '111', 'Coca 600 ml', 'pieza', 'menudeo', 1800, 1, 0, 1800, 1200, 1200);
insert into public.sale_refunds (store_id, id, sale_id, kind, cash_session_id, operator_id, reason, amount_cents, cost_total_cents, business_date, created_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'fe000000-0000-0000-0000-000000000001', '5a1e0000-0000-0000-0000-000000000001', 'devolucion', 'c5000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 'Roto', 1800, 1200, '2026-11-25', now());
insert into public.sale_refund_lines (store_id, id, refund_id, sale_line_id, qty, amount_cents, cost_total_cents) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000001', 'fe000000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', 1, 1800, 1200);
insert into public.audit_log (store_id, id, at, operator_id, action, data) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a1000000-0000-0000-0000-000000000001', now(), '11111111-0000-0000-0000-000000000002', 'venta.devolucion', '{}');

-- ---------------------------------------------------------------- las vistas no traen columnas de costo donde no deben
select is((select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'mobile_products' and column_name like 'cost%'),
  0, 'mobile_products no tiene costo');
select is((select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'mobile_stock' and column_name like 'cost%'),
  0, 'mobile_stock no tiene costo');

-- ================================================================ admin espejo (reportes.ver: todo)
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select is((select cost_total_cents from public.mobile_sale_lines), 1200::bigint, 'admin: ve el costo del renglón');
select is((select cost_total_cents from public.mobile_sale_refund_lines), 1200::bigint, 'admin: ve el costo del reembolso');
select is((select cost_total_cents from public.mobile_sale_refunds), 1200::bigint, 'admin: ve el costo total del reembolso');
select is((select (cut_summary -> 'cut' ->> 'profitCents') from public.mobile_cash_sessions), '600', 'admin: ve la ganancia del corte');
select is((select jsonb_array_length(cut_summary -> 'cut' -> 'departments') from public.mobile_cash_sessions), 1, 'admin: ve los departamentos del corte');
select is((select count(*)::int from public.ticket_events), 1, 'admin: ve la bitácora');
select is((select count(*)::int from public.audit_log), 1, 'admin: ve la auditoría');
select is((select count(*)::int from public.stock_movements), 2, 'admin: ve los movimientos de existencia');
select is((select count(*)::int from public.cash_movements), 1, 'admin: ve los movimientos de caja');
select is((select count(*)::int from public.sales), 1, 'admin: ve las ventas');
select is((select count(*)::int from public.store_users), 6, 'admin: ve a los usuarios de su tienda (y no a los de B)');
select is((select name from public.stores), 'Tienda A', 'admin: ve solo su tienda');
select is((select count(*)::int from public.sale_lines), 0, 'admin: la tabla con costo no es para el celular (usa la vista)');
reset role;

-- ================================================================ cajero con venta.verDelDia, sin reportes.ver
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.mobile_sale_lines), 1, 'venta.verDelDia: ve los renglones de la venta');
select is((select amount_cents from public.mobile_sale_lines), 1800::bigint, 'venta.verDelDia: con su importe');
select is((select cost_cents from public.mobile_sale_lines), null, 'venta.verDelDia sin reportes.ver: el costo del renglón va en null');
select is((select cost_total_cents from public.mobile_sale_lines), null, 'venta.verDelDia sin reportes.ver: el costo total va en null');
select is((select cost_total_cents from public.mobile_sale_refunds), null, 'sin reportes.ver: el costo del reembolso va en null');
select is((select count(*)::int from public.mobile_sale_refund_lines), 1, 've los renglones del reembolso');
select is((select cost_total_cents from public.mobile_sale_refund_lines), null, 'sin reportes.ver: costo del renglón del reembolso en null');
select is((select count(*)::int from public.sales), 1, 've la venta');
select is((select count(*)::int from public.sale_lines), 0, 'no lee la tabla con costo');
select is((select count(*)::int from public.mobile_cash_sessions), 0, 'sin caja.corte: no ve cortes');
select is((select count(*)::int from public.cash_movements), 0, 'sin caja.corte: no ve movimientos de caja');
select is((select count(*)::int from public.ticket_events), 0, 'sin reportes.bitacora: no ve la bitácora');
select is((select count(*)::int from public.audit_log), 0, 'sin reportes.bitacora: no ve la auditoría');
select is((select count(*)::int from public.stock_movements), 0, 'sin inventario.ver: no ve movimientos');
select is((select count(*)::int from public.mobile_products), 1, 'cualquier usuario activo ve productos');
select is((select qty from public.mobile_stock), 3::bigint, 'y la existencia, derivada de los movimientos (5 - 2)');
reset role;

-- ================================================================ cajero con caja.corte, sin reportes.ver
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.mobile_cash_sessions), 1, 'caja.corte: ve el corte');
select is((select cut_summary -> 'cut' ->> 'expectedCents' from public.mobile_cash_sessions), '51800', 'con el efectivo esperado');
select is((select jsonb_typeof(cut_summary -> 'cut' -> 'profitCents') from public.mobile_cash_sessions), 'null', 'sin reportes.ver: ganancia en null');
select is((select jsonb_typeof(cut_summary -> 'cut' -> 'salesWithoutCostCents') from public.mobile_cash_sessions), 'null', 'sin reportes.ver: ventas sin costo en null');
select is((select jsonb_typeof(cut_summary -> 'cut' -> 'departments') from public.mobile_cash_sessions), 'null', 'sin reportes.ver: departamentos en null');
select is((select count(*)::int from public.cash_movements), 1, 'caja.corte: ve los movimientos de caja');
select is((select count(*)::int from public.sales), 1, 'caja.corte: ve las ventas');
select is((select cost_cents from public.mobile_sale_lines), null, 'caja.corte: sin costo en los renglones');
reset role;

-- ================================================================ cajero sin permisos: solo catálogo
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000005","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.sales), 0, 'sin permisos: no ve ventas');
select is((select count(*)::int from public.mobile_sale_lines), 0, 'sin permisos: no ve renglones');
select is((select count(*)::int from public.mobile_cash_sessions), 0, 'sin permisos: no ve cortes');
select is((select count(*)::int from public.mobile_products), 1, 'sin permisos: sí ve productos');
select is((select count(*)::int from public.departments), 10, 'sin permisos: sí ve los departamentos');
reset role;

-- ================================================================ el celular nunca escribe
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$insert into public.departments (store_id, id, name, active, created_at, updated_at) values ('aaaaaaaa-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-0000000000cc', 'X', true, now(), now())$$, '42501', null, 'admin del celular: no inserta');
select lives_ok($$update public.sales set status = 'cancelada'$$, 'admin del celular: actualizar no truena, pero RLS no le deja ninguna fila');
select throws_ok($$delete from public.sales$$, '42501', null, 'admin del celular: no borra');
select lives_ok($$update public.store_users set active = false$$, 'admin del celular: editar usuarios tampoco cambia nada');
select throws_ok($$insert into public.audit_log (store_id, id, at, action) values ('aaaaaaaa-0000-0000-0000-000000000001', 'a1000000-0000-0000-0000-0000000000ff', now(), 'x')$$, '42501', null, 'admin del celular: no escribe en la bitácora');
reset role;
select is((select count(*)::int from public.sales where status = 'cobrada') + (select count(*)::int from public.store_users where active), 7,
  'y no cambió ni una venta ni un usuario');

-- ================================================================ desactivado, sin celular, viewer viejo, otra tienda, anon
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000006","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.stores) + (select count(*)::int from public.departments) + (select count(*)::int from public.mobile_products) + (select count(*)::int from public.sales) + (select count(*)::int from public.store_users),
  0, 'desactivado: no lee nada');
reset role;

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000007","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.stores) + (select count(*)::int from public.departments) + (select count(*)::int from public.mobile_products) + (select count(*)::int from public.sales),
  0, 'sin acceso al celular: no lee nada');
reset role;

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000008","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.departments) + (select count(*)::int from public.mobile_products) + (select count(*)::int from public.sales),
  0, 'viewer de la base vieja: no lee los datos espejo');
reset role;

select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.mobile_products) + (select count(*)::int from public.sales) + (select count(*)::int from public.mobile_sale_lines) + (select count(*)::int from public.mobile_cash_sessions)
  + (select count(*)::int from public.ticket_events) + (select count(*)::int from public.stock_movements) + (select count(*)::int from public.audit_log),
  0, 'admin de otra tienda: no ve nada de A');
select is((select name from public.stores), 'Tienda B', 'y solo ve su tienda');
reset role;

select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.products) + (select count(*)::int from public.sales) + (select count(*)::int from public.sale_lines), 0, 'la cuenta de otra tienda no ve nada de A');
reset role;

set local role anon;
select throws_ok($$select * from public.mobile_products$$, '42501', null, 'anon: sin vistas');
select throws_ok($$select * from public.sales$$, '42501', null, 'anon: sin tablas');
reset role;

-- ================================================================ la cuenta de la tienda lee todo lo suyo
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((select cost_total_cents from public.sale_lines), 1200::bigint, 'la cuenta de la tienda lee su tabla completa, con costo');
reset role;

select * from finish();
rollback;
