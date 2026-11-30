// MonitorSource con supabase-js y la llave publicable. Lo que cada quien ve lo decide RLS.
// PostgREST devuelve máximo 1000 filas por petición: se pagina. Las listas de ids se piden en tandas
// para que la dirección no pase del límite.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthFailure, MonitorSource, SubmitResult } from './source';
import { SourceError } from './source';
import type {
  CashMovementRow, CashSessionRow, CommandRow, DepartmentRow, DeviceRow, OpenCashRow, ProductRow, RefundLineRow, RefundRow,
  SaleLineRow, SaleRow, StockRow, StoreUserRow, TicketEventRow, UserNameRow,
} from './types';

const PAGE = 1000;
const CHUNK = 80;

const SALE_COLS = 'id, folio, business_date, cash_session_id, operator_id, total_cents, rounding_cents, paid_cents, change_cents, notes, status, created_at, cancelled_at, cancel_reason';
const LINE_COLS = 'id, sale_id, position, product_id, code, description, unit, price_mode, unit_price_cents, qty, amount_cents, cost_cents, cost_total_cents';
const REFUND_COLS = 'id, sale_id, kind, cash_session_id, reason, amount_cents, cost_total_cents, business_date, created_at';
const REFUND_LINE_COLS = 'id, refund_id, sale_line_id, qty, amount_cents, cost_total_cents';
const SESSION_COLS = 'id, business_date, opened_at, opening_cents, closed_at, counted_cents, expected_cents, cut_summary';
const PRODUCT_COLS = 'id, description, department_id, unit, price_cents, wholesale_price_cents, active, barcodes';
const EVENT_COLS = 'id, ticket_id, line_id, business_date, type, product_id, description, code, qty, unit_price_cents, previous_unit_price_cents, amount_cents, operator_id, created_at';
const COMMAND_COLS = 'id, kind, status, result, created_at, applied_at';

interface PgError { readonly code?: string; readonly message?: string; readonly status?: number }

/** Sin internet o sin respuesta → `network`; cualquier otra cosa de la base → `unknown`. */
export function toSourceError(error: PgError): SourceError {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const fetchFailed = !error.code && /fetch|network|load failed/iu.test(error.message ?? '');
  if (offline || fetchFailed || error.status === 0) return new SourceError('network');
  if (error.code === '42501' || error.status === 401 || error.status === 403) return new SourceError('denied', error.code ?? null);
  return new SourceError('unknown', error.code ?? null);
}

const chunks = <T>(list: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
};

export function createSupabaseSource(client: SupabaseClient): MonitorSource {
  type Page = PromiseLike<{ data: unknown; error: PgError | null }>;

  const run = async <T>(q: Page): Promise<T> => {
    let res;
    try { res = await q; } catch (e) { throw toSourceError({ message: e instanceof Error ? e.message : String(e) }); }
    if (res.error) throw toSourceError(res.error);
    return (res.data ?? []) as T;
  };
  const all = async <T>(page: (from: number, to: number) => Page): Promise<T[]> => {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE) {
      const rows = await run<T[]>(page(from, from + PAGE - 1));
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
  };
  const byIds = async <T>(ids: readonly string[], one: (part: string[]) => Page): Promise<T[]> => {
    const out: T[] = [];
    for (const part of chunks([...new Set(ids)])) out.push(...(await run<T[]>(one(part))));
    return out;
  };

  return {
    async signIn(email, password) {
      try {
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (!error) return { userId: data.user?.id ?? null, failure: null };
        const e = error as { code?: string; status?: number; name?: string };
        let failure: AuthFailure = 'unknown';
        if (e.code === 'invalid_credentials') failure = 'invalid_credentials';
        else if (e.code === 'user_banned') failure = 'banned';
        else if (e.name === 'AuthRetryableFetchError' || e.status === 0) failure = 'network';
        return { userId: null, failure };
      } catch {
        return { userId: null, failure: 'network' };
      }
    },
    // Solo este teléfono: una sesión global cerraría también la caja si alguien probara con la cuenta de la tienda.
    async signOut() { try { await client.auth.signOut({ scope: 'local' }); } catch { /* sin red: la sesión local se borra igual */ } },
    async currentUserId() {
      try { return (await client.auth.getSession()).data.session?.user.id ?? null; } catch { return null; }
    },
    async profileRow(authUserId) {
      const users = await run<(StoreUserRow & { store_id: string })[]>(
        client.from('store_users').select('id, name, role, permissions, active, mobile_access, store_id').eq('auth_user_id', authUserId).limit(1));
      const user = users[0];
      if (!user) return null;
      const stores = await run<{ id: string; name: string; code: string }[]>(
        client.from('stores').select('id, name, code').eq('id', user.store_id).limit(1));
      const store = stores[0];
      return store ? { user, store } : null;
    },

    devices: () => run<DeviceRow[]>(client.from('mobile_devices').select('id, last_seen_at')),
    salesOfDay: (date) => all<SaleRow>((a, b) => client.from('sales').select(SALE_COLS).eq('business_date', date).order('created_at').order('id').range(a, b)),
    salesByFolio: (folio) => run<SaleRow[]>(client.from('sales').select(SALE_COLS).eq('folio', folio).order('created_at', { ascending: false }).limit(20)),
    async saleById(id) { return (await run<SaleRow[]>(client.from('sales').select(SALE_COLS).eq('id', id).limit(1)))[0] ?? null; },
    salesOfSession: (sessionId) => all<SaleRow>((a, b) => client.from('sales').select(SALE_COLS).eq('cash_session_id', sessionId).order('created_at').order('id').range(a, b)),
    saleLinesOfSales: (saleIds) => byIds<SaleLineRow>(saleIds, (part) => client.from('mobile_sale_lines').select(LINE_COLS).in('sale_id', part)),
    saleLinesByIds: (ids) => byIds<SaleLineRow>(ids, (part) => client.from('mobile_sale_lines').select(LINE_COLS).in('id', part)),
    refundsOfDay: (date) => all<RefundRow>((a, b) => client.from('mobile_sale_refunds').select(REFUND_COLS).eq('business_date', date).order('created_at').order('id').range(a, b)),
    refundsOfSales: (saleIds) => byIds<RefundRow>(saleIds, (part) => client.from('mobile_sale_refunds').select(REFUND_COLS).in('sale_id', part)),
    refundsOfSession: (sessionId) => all<RefundRow>((a, b) => client.from('mobile_sale_refunds').select(REFUND_COLS).eq('cash_session_id', sessionId).order('created_at').order('id').range(a, b)),
    refundLinesOf: (refundIds) => byIds<RefundLineRow>(refundIds, (part) => client.from('mobile_sale_refund_lines').select(REFUND_LINE_COLS).in('refund_id', part)),
    openCash: () => run<OpenCashRow[]>(client.from('mobile_open_cash').select('id, business_date, opened_at')),
    async cashSession(id) { return (await run<CashSessionRow[]>(client.from('mobile_cash_sessions').select(SESSION_COLS).eq('id', id).limit(1)))[0] ?? null; },
    closedSessions: (limit) => run<CashSessionRow[]>(client.from('mobile_cash_sessions').select(SESSION_COLS).not('closed_at', 'is', null).order('closed_at', { ascending: false }).limit(limit)),
    cashMovements: (sessionId) => all<CashMovementRow>((a, b) => client.from('cash_movements').select('id, type, amount_cents, reason, operator_id, created_at').eq('cash_session_id', sessionId).order('created_at').order('id').range(a, b)),
    products: () => all<ProductRow>((a, b) => client.from('mobile_products').select(PRODUCT_COLS).order('id').range(a, b)),
    productsByIds: (ids) => byIds<ProductRow>(ids, (part) => client.from('mobile_products').select(PRODUCT_COLS).in('id', part)),
    stock: () => all<StockRow>((a, b) => client.from('mobile_stock').select('product_id, qty').order('product_id').range(a, b)),
    departments: () => run<DepartmentRow[]>(client.from('departments').select('id, name')),
    userNames: () => run<UserNameRow[]>(client.from('store_users').select('id, name')),
    ticketEventsOfDay: (date) => all<TicketEventRow>((a, b) => client.from('ticket_events').select(EVENT_COLS).eq('business_date', date).order('created_at').order('id').range(a, b)),
    openTicketEvents: () => all<TicketEventRow>((a, b) => client.from('mobile_open_ticket_events').select(EVENT_COLS).order('created_at').order('id').range(a, b)),

    async submitCommand(id, kind, payload): Promise<SubmitResult> {
      let res;
      try { res = await client.rpc('submit_command', { p_id: id, p_kind: kind, p_payload: payload }); } catch (e) { throw toSourceError({ message: e instanceof Error ? e.message : String(e) }); }
      if (res.error) {
        const code = (res.error.message ?? '').trim();
        if (/^[A-Z_]+$/u.test(code)) return { ok: false, code };
        throw toSourceError(res.error);
      }
      const row = res.data as CommandRow & Record<string, unknown>;
      return { ok: true, command: { id: row.id, kind: row.kind, status: row.status, result: row.result, created_at: row.created_at, applied_at: row.applied_at } };
    },
    async commandRow(id) { return (await run<CommandRow[]>(client.from('store_commands').select(COMMAND_COLS).eq('id', id).limit(1)))[0] ?? null; },
    recentCommands: (limit) => run<CommandRow[]>(client.from('store_commands').select(COMMAND_COLS).order('created_at', { ascending: false }).limit(limit)),

    subscribe(tables, onChange, onStatus) {
      const channel = client.channel(`monitor-${crypto.randomUUID()}`);
      for (const table of tables) channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => onChange());
      channel.subscribe((status) => onStatus?.(status === 'SUBSCRIBED'));
      return () => { void client.removeChannel(channel); };
    },
  };
}
