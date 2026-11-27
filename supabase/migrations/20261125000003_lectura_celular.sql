-- E1 · Lo que lee el celular.
-- Cada pantalla del celular pide los mismos permisos que su pantalla equivalente en la caja.
-- Nunca escribe: no hay políticas de INSERT, UPDATE ni DELETE para los usuarios del celular.
--
--   Cualquier usuario activo del celular   → su tienda, usuarios, departamentos, códigos, productos y existencia (sin costo)
--   venta.verDelDia | reportes.ver | caja.corte → ventas, devoluciones y sus renglones
--   caja.corte                             → cortes y movimientos de caja
--   reportes.bitacora                      → ticket_events y audit_log
--   inventario.ver                         → stock_movements
--   reportes.ver                           → costo y ganancia (si no, van en null)
--
-- RLS no oculta columnas, y quitar el SELECT de una columna rompe el upsert de la PC. Por eso las tablas con
-- costo (products, sale_lines, sale_refunds, sale_refund_lines, cash_sessions) solo las lee la cuenta de la
-- tienda, y el celular lee vistas. Las vistas son de `postgres` (saltan RLS a propósito) y llevan su propio
-- filtro con my_stores_with(); security_barrier evita que un filtro del usuario vea filas antes que el nuestro.

-- ------------------------------------------------------------------ políticas de lectura
create policy "el celular ve su tienda" on public.stores
  for select to authenticated using (id in (select public.my_stores_with()));

create policy "lectura" on public.store_users
  for select to authenticated using (store_id in (select public.my_stores_with()));
create policy "lectura" on public.departments
  for select to authenticated using (store_id in (select public.my_stores_with()));
create policy "lectura" on public.product_barcodes
  for select to authenticated using (store_id in (select public.my_stores_with()));

create policy "lectura" on public.stock_movements
  for select to authenticated using (store_id in (select public.my_stores_with(array['inventario.ver'])));
create policy "lectura" on public.ticket_events
  for select to authenticated using (store_id in (select public.my_stores_with(array['reportes.bitacora'])));
create policy "lectura" on public.audit_log
  for select to authenticated using (store_id in (select public.my_stores_with(array['reportes.bitacora'])));
create policy "lectura" on public.cash_movements
  for select to authenticated using (store_id in (select public.my_stores_with(array['caja.corte'])));
create policy "lectura" on public.sales
  for select to authenticated
  using (store_id in (select public.my_stores_with(array['venta.verDelDia', 'reportes.ver', 'caja.corte'])));

-- Tablas con costo: solo la cuenta de la tienda (el celular usa las vistas de abajo).
create policy "lectura" on public.products
  for select to authenticated using (public.is_store_owner(store_id));
create policy "lectura" on public.sale_lines
  for select to authenticated using (public.is_store_owner(store_id));
create policy "lectura" on public.sale_refunds
  for select to authenticated using (public.is_store_owner(store_id));
create policy "lectura" on public.sale_refund_lines
  for select to authenticated using (public.is_store_owner(store_id));
create policy "lectura" on public.cash_sessions
  for select to authenticated using (public.is_store_owner(store_id));

-- ------------------------------------------------------------------ vistas del celular
create view public.mobile_products with (security_barrier = true) as
  select p.store_id, p.id, p.description, p.department_id, p.unit, p.price_cents, p.wholesale_price_cents,
         p.min_stock, p.active, p.barcodes, p.created_at, p.updated_at
  from public.products p
  where p.store_id in (select public.my_stores_with());

-- La existencia se deriva de los movimientos (ADR-011).
create view public.mobile_stock with (security_barrier = true) as
  select m.store_id, m.product_id, sum(m.qty)::bigint as qty
  from public.stock_movements m
  where m.store_id in (select public.my_stores_with())
  group by m.store_id, m.product_id;

create view public.mobile_sale_lines with (security_barrier = true) as
  select l.store_id, l.id, l.sale_id, l.position, l.ticket_line_id, l.product_id, l.code, l.description, l.unit,
         l.price_mode, l.unit_price_cents, l.qty, l.fixed_amount_cents, l.discount_cents, l.amount_cents,
         case when public.can_see_cost(l.store_id) then l.cost_cents end as cost_cents,
         case when public.can_see_cost(l.store_id) then l.cost_total_cents end as cost_total_cents
  from public.sale_lines l
  where l.store_id in (select public.my_stores_with(array['venta.verDelDia', 'reportes.ver', 'caja.corte']));

create view public.mobile_sale_refunds with (security_barrier = true) as
  select r.store_id, r.id, r.sale_id, r.kind, r.cash_session_id, r.operator_id, r.reason, r.amount_cents,
         case when public.can_see_cost(r.store_id) then r.cost_total_cents end as cost_total_cents,
         r.business_date, r.created_at
  from public.sale_refunds r
  where r.store_id in (select public.my_stores_with(array['venta.verDelDia', 'reportes.ver', 'caja.corte']));

create view public.mobile_sale_refund_lines with (security_barrier = true) as
  select r.store_id, r.id, r.refund_id, r.sale_line_id, r.qty, r.amount_cents,
         case when public.can_see_cost(r.store_id) then r.cost_total_cents end as cost_total_cents
  from public.sale_refund_lines r
  where r.store_id in (select public.my_stores_with(array['venta.verDelDia', 'reportes.ver', 'caja.corte']));

-- Igual que redactCashCut de @pos/core: sin reportes.ver, la ganancia, las ventas sin costo y los
-- departamentos del corte van en null.
create view public.mobile_cash_sessions with (security_barrier = true) as
  select s.store_id, s.id, s.business_date, s.opened_at, s.opened_by, s.opening_cents, s.closed_at, s.closed_by,
         s.counted_cents, s.expected_cents,
         case
           when s.cut_summary is null or public.can_see_cost(s.store_id) then s.cut_summary
           else jsonb_set(
             s.cut_summary, '{cut}',
             coalesce(s.cut_summary -> 'cut', '{}'::jsonb)
               || jsonb_build_object('departments', null::jsonb, 'profitCents', null::jsonb, 'salesWithoutCostCents', null::jsonb)
           )
         end as cut_summary
  from public.cash_sessions s
  where s.store_id in (select public.my_stores_with(array['caja.corte']));

revoke all on public.mobile_products, public.mobile_stock, public.mobile_sale_lines, public.mobile_sale_refunds,
  public.mobile_sale_refund_lines, public.mobile_cash_sessions from public, anon, authenticated;
grant select on public.mobile_products, public.mobile_stock, public.mobile_sale_lines, public.mobile_sale_refunds,
  public.mobile_sale_refund_lines, public.mobile_cash_sessions to authenticated;
