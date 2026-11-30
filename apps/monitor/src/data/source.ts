// Todo lo que la app pide a la nube. Las pantallas y los adaptadores solo conocen esta interfaz:
// la implementación real (`source-supabase.ts`) usa supabase-js; las pruebas ponen una falsa.
// La seguridad la da RLS; aquí no se filtra nada por permisos.

import type {
  CashMovementRow, CashSessionRow, CommandRow, DepartmentRow, DeviceRow, LiveTable, OpenCashRow, ProductRow, RefundLineRow,
  RefundRow, SaleLineRow, SaleRow, StockRow, StoreRef, StoreUserRow, TicketEventRow, UserNameRow,
} from './types';

/** Un fallo de la red o de la nube, sin datos. `network` = sin internet o sin respuesta. */
export class SourceError extends Error {
  constructor(readonly kind: 'network' | 'denied' | 'unknown', readonly code: string | null = null) {
    super(kind);
    this.name = 'SourceError';
  }
}

/** Resultado de `submit_command`: el comando, o el código de error que lanzó la función de SQL. */
export type SubmitResult =
  | { readonly ok: true; readonly command: CommandRow }
  | { readonly ok: false; readonly code: string };

export type AuthFailure = 'invalid_credentials' | 'banned' | 'network' | 'unknown';

export interface MonitorSource {
  // ---- sesión
  signIn(email: string, password: string): Promise<{ readonly userId: string | null; readonly failure: AuthFailure | null }>;
  signOut(): Promise<void>;
  /** El usuario de Auth de la sesión guardada, o `null`. */
  currentUserId(): Promise<string | null>;
  /** Fila del usuario espejo y su tienda. `null` si la cuenta no está ligada a un `store_users` (la cuenta de la tienda). */
  profileRow(authUserId: string): Promise<{ readonly user: StoreUserRow; readonly store: StoreRef } | null>;

  // ---- lecturas
  devices(): Promise<DeviceRow[]>;
  salesOfDay(date: string): Promise<SaleRow[]>;
  salesByFolio(folio: number): Promise<SaleRow[]>;
  saleById(id: string): Promise<SaleRow | null>;
  salesOfSession(sessionId: string): Promise<SaleRow[]>;
  saleLinesOfSales(saleIds: readonly string[]): Promise<SaleLineRow[]>;
  saleLinesByIds(ids: readonly string[]): Promise<SaleLineRow[]>;
  refundsOfDay(date: string): Promise<RefundRow[]>;
  refundsOfSales(saleIds: readonly string[]): Promise<RefundRow[]>;
  refundsOfSession(sessionId: string): Promise<RefundRow[]>;
  refundLinesOf(refundIds: readonly string[]): Promise<RefundLineRow[]>;
  openCash(): Promise<OpenCashRow[]>;
  /** Corte: la caja con su efectivo inicial (necesita `caja.corte`). */
  cashSession(id: string): Promise<CashSessionRow | null>;
  closedSessions(limit: number): Promise<CashSessionRow[]>;
  cashMovements(sessionId: string): Promise<CashMovementRow[]>;
  products(): Promise<ProductRow[]>;
  productsByIds(ids: readonly string[]): Promise<ProductRow[]>;
  stock(): Promise<StockRow[]>;
  departments(): Promise<DepartmentRow[]>;
  userNames(): Promise<UserNameRow[]>;
  ticketEventsOfDay(date: string): Promise<TicketEventRow[]>;
  openTicketEvents(): Promise<TicketEventRow[]>;

  // ---- comandos
  submitCommand(id: string, kind: string, payload: unknown): Promise<SubmitResult>;
  commandRow(id: string): Promise<CommandRow | null>;
  recentCommands(limit: number): Promise<CommandRow[]>;

  // ---- Realtime: solo despierta; los datos siempre se vuelven a pedir.
  subscribe(tables: readonly LiveTable[], onChange: () => void, onStatus?: (connected: boolean) => void): () => void;
}
