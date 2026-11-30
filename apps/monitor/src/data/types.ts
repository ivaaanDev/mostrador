// Filas como las devuelve la nube (snake_case, bigint como número) y el perfil del usuario del celular.

export interface StoreRef { readonly id: string; readonly name: string; readonly code: string }

export interface Profile {
  /** `store_users.id`: el mismo que en la caja. */
  readonly id: string;
  readonly name: string;
  readonly role: 'admin' | 'cajero';
  readonly permissions: readonly string[];
  readonly store: StoreRef;
}

export interface StoreUserRow {
  readonly id: string;
  readonly name: string;
  readonly role: 'admin' | 'cajero';
  readonly permissions: unknown;
  readonly active: boolean;
  readonly mobile_access: boolean;
}

export interface DeviceRow { readonly id: string; readonly last_seen_at: string | null }

export interface SaleRow {
  readonly id: string;
  readonly folio: number;
  readonly business_date: string;
  readonly cash_session_id: string;
  readonly operator_id: string;
  readonly total_cents: number;
  readonly rounding_cents: number;
  readonly paid_cents: number;
  readonly change_cents: number;
  readonly notes: string | null;
  readonly status: 'cobrada' | 'cancelada';
  readonly created_at: string;
  readonly cancelled_at: string | null;
  readonly cancel_reason: string | null;
}

export interface SaleLineRow {
  readonly id: string;
  readonly sale_id: string;
  readonly position: number;
  readonly product_id: string | null;
  readonly code: string | null;
  readonly description: string;
  readonly unit: 'pieza' | 'granel';
  readonly price_mode: 'menudeo' | 'mayoreo';
  readonly unit_price_cents: number;
  readonly qty: number;
  readonly amount_cents: number;
  /** Nulo sin `reportes.ver`, o si el producto no tenía costo. */
  readonly cost_cents: number | null;
  readonly cost_total_cents: number | null;
}

export interface RefundRow {
  readonly id: string;
  readonly sale_id: string;
  readonly kind: 'cancelacion' | 'devolucion';
  readonly cash_session_id: string;
  readonly reason: string;
  readonly amount_cents: number;
  readonly cost_total_cents: number | null;
  readonly business_date: string;
  readonly created_at: string;
}

export interface RefundLineRow {
  readonly id: string;
  readonly refund_id: string;
  readonly sale_line_id: string;
  readonly qty: number;
  readonly amount_cents: number;
  readonly cost_total_cents: number | null;
}

export interface CashSessionRow {
  readonly id: string;
  readonly business_date: string;
  readonly opened_at: string;
  readonly opening_cents: number;
  readonly closed_at: string | null;
  readonly counted_cents: number | null;
  readonly expected_cents: number | null;
  readonly cut_summary: unknown;
}

export interface OpenCashRow { readonly id: string; readonly business_date: string; readonly opened_at: string }

export interface CashMovementRow {
  readonly id: string;
  readonly type: 'entrada' | 'salida';
  readonly amount_cents: number;
  readonly reason: string;
  readonly operator_id: string;
  readonly created_at: string;
}

export interface ProductRow {
  readonly id: string;
  readonly description: string;
  readonly department_id: string;
  readonly unit: 'pieza' | 'granel';
  readonly price_cents: number;
  readonly wholesale_price_cents: number | null;
  readonly active: boolean;
  readonly barcodes: readonly string[];
}

export interface DepartmentRow { readonly id: string; readonly name: string }
export interface StockRow { readonly product_id: string; readonly qty: number }
export interface UserNameRow { readonly id: string; readonly name: string }

export interface TicketEventRow {
  readonly id: string;
  readonly ticket_id: string;
  readonly line_id: string | null;
  readonly business_date: string;
  readonly type: 'agregado' | 'cantidad' | 'mayoreo' | 'borrado' | 'ticket_eliminado' | 'no_encontrado' | 'cobrado';
  readonly product_id: string | null;
  readonly description: string;
  readonly code: string | null;
  readonly qty: number;
  readonly unit_price_cents: number;
  readonly previous_unit_price_cents: number | null;
  readonly amount_cents: number;
  readonly operator_id: string;
  readonly created_at: string;
}

export type CommandStatus = 'pendiente' | 'aplicado' | 'rechazado';

export interface CommandRow {
  readonly id: string;
  readonly kind: string;
  readonly status: CommandStatus;
  readonly result: { readonly message: string; readonly ticketNumber?: number; readonly differenceCents?: number } | null;
  readonly created_at: string;
  readonly applied_at: string | null;
}

/** Tablas por las que Realtime despierta a la app. */
export type LiveTable = 'sales' | 'store_commands';
