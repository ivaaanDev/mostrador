-- E2 · El envío real de la caja es el upsert de PostgREST:
--   INSERT … ON CONFLICT (store_id, id) DO UPDATE SET <TODAS las columnas del payload>   (tablas que se actualizan)
--   INSERT … ON CONFLICT (store_id, id) DO NOTHING                                      (tablas de solo agregar)
-- Aquí se simula tal cual, como la cuenta de la tienda y con todas las columnas de cada tabla. Si una tabla espejo
-- nueva (o un permiso) falta, falla esta prueba en el CI y no la sincronización real.
begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'tienda-a@test.local'),
  ('b0000000-0000-0000-0000-000000000001', 'tienda-b@test.local');
insert into public.stores (id, name) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Tienda A'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'Tienda B');
insert into public.store_members (store_id, user_id, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'owner'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'owner');

-- ---------------------------------------------------------------- cobertura: toda tabla espejo está aquí
select is(
  (select array_agg(c.relname::text order by c.relname) from pg_class c
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    join pg_attribute a on a.attrelid = c.oid and a.attname = 'store_id' and not a.attisdropped
   -- store_commands (E4) no es un espejo: la caja no la sube, la resuelve. Lo cubre comandos.test.sql.
   where c.relkind = 'r' and c.relname not in ('store_members', 'devices', 'store_commands')),
  array['audit_log', 'cash_movements', 'cash_sessions', 'departments', 'product_barcodes', 'products', 'sale_lines',
        'sale_refund_lines', 'sale_refunds', 'sales', 'stock_movements', 'store_users', 'ticket_events'],
  'toda tabla con store_id está cubierta por esta prueba (si agregas una tabla espejo, agrégala aquí)');

-- ---------------------------------------------------------------- ayudas (se deshacen con el rollback)
-- Reenvía las filas de la tabla como lo haría PostgREST: con todas las columnas del payload (todas menos las que pone
-- el servidor: received_at, auth_user_id).
create function public.zz_upsert(p_table text) returns void language plpgsql as $$
declare cols text; sets text;
begin
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum),
         string_agg(quote_ident(a.attname) || ' = excluded.' || quote_ident(a.attname), ', ' order by a.attnum)
    into cols, sets
    from pg_attribute a
   where a.attrelid = ('public.' || quote_ident(p_table))::regclass and a.attnum > 0 and not a.attisdropped
     and a.attname not in ('received_at', 'auth_user_id');
  execute format('insert into public.%1$I (%2$s) select %2$s from public.%1$I on conflict (store_id, id) do update set %3$s', p_table, cols, sets);
end $$;

create function public.zz_do_nothing(p_table text) returns void language plpgsql as $$
declare cols text;
begin
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into cols
    from pg_attribute a
   where a.attrelid = ('public.' || quote_ident(p_table))::regclass and a.attnum > 0 and not a.attisdropped
     and a.attname not in ('received_at', 'auth_user_id');
  execute format('insert into public.%1$I (%2$s) select %2$s from public.%1$I on conflict (store_id, id) do nothing', p_table, cols);
end $$;

-- ---------------------------------------------------------------- filas de A (como postgres, para tenerlas)
insert into public.store_users (store_id, id, name, role, permissions, active, mobile_access, created_at, updated_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 'Admin', 'admin', '[]', true, true, now(), now());
insert into public.products (store_id, id, description, department_id, unit, cost_cents, price_cents, wholesale_price_cents, min_stock, active, barcodes, created_at, updated_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 'Coca 600 ml', 'e73b06d4-34e2-409b-a6a3-e593301c670c', 'pieza', 1200, 1800, null, 0, true, array['111'], now(), now());
insert into public.cash_sessions (store_id, id, business_date, opened_at, opened_by, opening_cents, closed_at, closed_by, counted_cents, expected_cents, cut_summary)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000001', '2026-11-25', now(), '11111111-0000-0000-0000-000000000002', 50000, null, null, null, null, null);
insert into public.sales (store_id, id, folio, device_id, ticket_id, business_date, cash_session_id, operator_id, total_cents, rounding_cents, paid_cents, change_cents, notes, status, created_at, cancelled_at, cancelled_by, cancel_reason)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '5a1e0000-0000-0000-0000-000000000001', 1, 'de000000-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000001', '2026-11-25', 'c5000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 1800, 0, 2000, 200, null, 'cobrada', now(), null, null, null);
insert into public.sale_lines (store_id, id, sale_id, position, ticket_line_id, product_id, code, description, unit, price_mode, unit_price_cents, qty, fixed_amount_cents, discount_cents, amount_cents, cost_cents, cost_total_cents)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', '5a1e0000-0000-0000-0000-000000000001', 1, '1e000000-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', '111', 'Coca 600 ml', 'pieza', 'menudeo', 1800, 1, null, 0, 1800, 1200, 1200);
insert into public.stock_movements (store_id, id, product_id, type, qty, cost_cents, operator_id, reason, reference, created_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 'entrada', 5, 1200, '11111111-0000-0000-0000-000000000002', null, null, now());
insert into public.ticket_events (store_id, id, ticket_id, line_id, business_date, type, source, product_id, description, code, qty, unit_price_cents, previous_unit_price_cents, amount_cents, operator_id, created_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000001', '1e000000-0000-0000-0000-000000000001', '2026-11-25', 'agregado', 'escaner', 'eeeeeeee-0000-0000-0000-000000000001', 'Coca 600 ml', '111', 1, 1800, null, 1800, '11111111-0000-0000-0000-000000000002', now());
insert into public.cash_movements (store_id, id, cash_session_id, type, amount_cents, reason, operator_id, business_date, created_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000001', 'entrada', 1000, 'Cambio', '11111111-0000-0000-0000-000000000002', '2026-11-25', now());
insert into public.sale_refunds (store_id, id, sale_id, kind, cash_session_id, operator_id, reason, amount_cents, cost_total_cents, business_date, created_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'fe000000-0000-0000-0000-000000000001', '5a1e0000-0000-0000-0000-000000000001', 'devolucion', 'c5000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 'x', 1800, 1200, '2026-11-25', now());
insert into public.sale_refund_lines (store_id, id, refund_id, sale_line_id, qty, amount_cents, cost_total_cents)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000001', 'fe000000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', 1, 1800, 1200);
insert into public.audit_log (store_id, id, at, operator_id, action, entity, entity_id, data)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'a1000000-0000-0000-0000-000000000001', now(), '11111111-0000-0000-0000-000000000002', 'x', 'sales', 'y', '{}');

-- ---------------------------------------------------------------- como la cuenta de la tienda
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;

-- tablas que se actualizan: DO UPDATE SET con todas las columnas
select lives_ok($$select public.zz_upsert('store_users')$$, 'upsert store_users');
select lives_ok($$select public.zz_upsert('departments')$$, 'upsert departments');
select lives_ok($$select public.zz_upsert('products')$$, 'upsert products');
select lives_ok($$select public.zz_upsert('sales')$$, 'upsert sales');
select lives_ok($$select public.zz_upsert('cash_sessions')$$, 'upsert cash_sessions');

-- tablas de solo agregar: DO NOTHING pasa (reenvío)
select lives_ok($$select public.zz_do_nothing('sale_lines')$$, 'reenvío sale_lines');
select lives_ok($$select public.zz_do_nothing('stock_movements')$$, 'reenvío stock_movements');
select lives_ok($$select public.zz_do_nothing('ticket_events')$$, 'reenvío ticket_events');
select lives_ok($$select public.zz_do_nothing('cash_movements')$$, 'reenvío cash_movements');
select lives_ok($$select public.zz_do_nothing('sale_refunds')$$, 'reenvío sale_refunds');
select lives_ok($$select public.zz_do_nothing('sale_refund_lines')$$, 'reenvío sale_refund_lines');
select lives_ok($$select public.zz_do_nothing('audit_log')$$, 'reenvío audit_log');

-- y no se puede usar DO UPDATE en ellas
select throws_ok($$select public.zz_upsert('sale_lines')$$, '42501', null, 'sale_lines no admite DO UPDATE');
select throws_ok($$select public.zz_upsert('audit_log')$$, '42501', null, 'audit_log no admite DO UPDATE');

-- la llave de store_users se «escribe» pero no se cambia
select throws_ok($$update public.store_users set id = '11111111-0000-0000-0000-0000000000ff' where id = '11111111-0000-0000-0000-000000000002'$$,
  'P0001', null, 'no se cambia el id de un usuario');
select throws_ok($$update public.store_users set store_id = 'bbbbbbbb-0000-0000-0000-000000000001' where id = '11111111-0000-0000-0000-000000000002'$$,
  'P0001', null, 'no se manda un usuario a otra tienda');

-- sale_lines: tampoco el superusuario edita ni borra
reset role;
select throws_ok($$update public.sale_lines set qty = 9$$, 'P0001', null, 'sale_lines: UPDATE rechazado');
select throws_ok($$delete from public.sale_lines$$, 'P0001', null, 'sale_lines: DELETE rechazado');

select * from finish();
rollback;
