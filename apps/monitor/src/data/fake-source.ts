// Fuente falsa en memoria para las pruebas: una nube de juguete con las filas que cada prueba le ponga.

import type { AuthFailure, MonitorSource, SubmitResult } from './source';
import { SourceError } from './source';
import type {
  CashMovementRow, CashSessionRow, CommandRow, DepartmentRow, DeviceRow, OpenCashRow, ProductRow, RefundLineRow, RefundRow,
  SaleLineRow, SaleRow, StockRow, StoreRef, StoreUserRow, TicketEventRow, UserNameRow,
} from './types';

export interface FakeData {
  devices: DeviceRow[]; sales: SaleRow[]; lines: SaleLineRow[]; refunds: RefundRow[]; refundLines: RefundLineRow[];
  sessions: CashSessionRow[]; movements: (CashMovementRow & { cash_session_id: string })[]; products: ProductRow[]; stock: StockRow[];
  departments: DepartmentRow[]; users: UserNameRow[]; events: TicketEventRow[]; openEvents: TicketEventRow[];
  profile: { user: StoreUserRow; store: StoreRef } | null; userId: string | null;
  signInFailure: AuthFailure | null; commands: CommandRow[];
}

export const emptyData = (): FakeData => ({
  devices: [], sales: [], lines: [], refunds: [], refundLines: [], sessions: [], movements: [], products: [], stock: [], departments: [],
  users: [], events: [], openEvents: [], profile: null, userId: null, signInFailure: null, commands: [],
});

export interface FakeSource extends MonitorSource {
  readonly data: FakeData;
  readonly calls: { signOut: number; submit: { id: string; kind: string; payload: unknown }[]; signIn: { email: string; password: string }[] };
  /** Respuestas de `submitCommand` en orden; las que sobren dan ok. */
  submitScript: SubmitResult[];
  submitThrows: SourceError | null;
}

export function fakeSource(data: FakeData = emptyData()): FakeSource {
  const calls: FakeSource['calls'] = { signOut: 0, submit: [], signIn: [] };
  const src: FakeSource = {
    data, calls, submitScript: [], submitThrows: null,
    async signIn(email, password) {
      calls.signIn.push({ email, password });
      return data.signInFailure ? { userId: null, failure: data.signInFailure } : { userId: data.userId, failure: null };
    },
    async signOut() { calls.signOut += 1; data.userId = null; },
    async currentUserId() { return data.userId; },
    async profileRow() { return data.profile; },
    async devices() { return data.devices; },
    async salesOfDay(date) { return data.sales.filter((s) => s.business_date === date); },
    async salesByFolio(folio) { return data.sales.filter((s) => s.folio === folio); },
    async saleById(id) { return data.sales.find((s) => s.id === id) ?? null; },
    async salesOfSession(id) { return data.sales.filter((s) => s.cash_session_id === id); },
    async saleLinesOfSales(ids) { return data.lines.filter((l) => ids.includes(l.sale_id)); },
    async saleLinesByIds(ids) { return data.lines.filter((l) => ids.includes(l.id)); },
    async refundsOfDay(date) { return data.refunds.filter((r) => r.business_date === date); },
    async refundsOfSales(ids) { return data.refunds.filter((r) => ids.includes(r.sale_id)); },
    async refundsOfSession(id) { return data.refunds.filter((r) => r.cash_session_id === id); },
    async refundLinesOf(ids) { return data.refundLines.filter((l) => ids.includes(l.refund_id)); },
    async openCash(): Promise<OpenCashRow[]> { return data.sessions.filter((s) => s.closed_at === null); },
    async cashSession(id) { return data.sessions.find((s) => s.id === id) ?? null; },
    async closedSessions() { return data.sessions.filter((s) => s.closed_at !== null); },
    async cashMovements(id) { return data.movements.filter((m) => m.cash_session_id === id); },
    async products() { return data.products; },
    async productsByIds(ids) { return data.products.filter((p) => ids.includes(p.id)); },
    async stock() { return data.stock; },
    async departments() { return data.departments; },
    async userNames() { return data.users; },
    async ticketEventsOfDay(date) { return data.events.filter((e) => e.business_date === date); },
    async openTicketEvents() { return data.openEvents; },
    async submitCommand(id, kind, payload) {
      calls.submit.push({ id, kind, payload });
      if (src.submitThrows) throw src.submitThrows;
      const next = src.submitScript.shift();
      if (next) return next;
      const command: CommandRow = { id, kind, status: 'pendiente', result: null, created_at: new Date().toISOString(), applied_at: null };
      return { ok: true, command };
    },
    async commandRow(id) { return data.commands.find((c) => c.id === id) ?? null; },
    async recentCommands() { return data.commands; },
    subscribe() { return () => undefined; },
  };
  return src;
}
