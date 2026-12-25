// Contrato IPC. Cada canal declara su entrada (validada con zod en main) y su salida (tipo de TS).
// Regla: la ventana manda intenciones e identificadores; los precios, permisos y totales
// siempre los decide main con la base de datos.

import { z } from 'zod';
import type { BitacoraReport, CashCut, CashCutView, CashMovementView, PriceMode, RefundKind, Role, TicketUnit } from '@pos/core';
import type { Channel, EventName } from './channels';
import { PrintConfig, type PdfSaved, type PrinterOption, type PrintFailure, type PrintPreview } from './printing';

const channel = <Output>() => <Input extends z.ZodType>(input: Input) => ({ input, output: null as unknown as Output });

const Empty = z.undefined();
const Id = z.uuid();
/** Contraseña nueva: de 6 a 64 caracteres, no solo espacios. No se recorta: se guarda tal cual se escribe. */
export const Password = z.string()
  .min(6, 'La contraseña debe tener de 6 a 64 caracteres.')
  .max(64, 'La contraseña debe tener de 6 a 64 caracteres.')
  .refine((value) => value.trim() !== '', 'La contraseña no puede ser solo espacios.');
/** Para entrar: más permisiva, así una contraseña vieja (un PIN de 4 dígitos) pasa la validación. */
const LoginPassword = z.string().min(1, 'Escribe tu contraseña.').max(128, 'La contraseña es demasiado larga.');
const UserName = z.string().trim().min(2, 'El nombre es de 2 a 40 letras.').max(40, 'El nombre es de 2 a 40 letras.');
const RoleSchema = z.enum(['admin', 'cajero']);
const PermissionList = z.array(z.string().max(64)).max(64);
/** Efectivo inicial: centavos, entero, hasta $100,000. */
const Cents = z.number().int('El monto debe ser en centavos enteros.').min(0).max(10_000_000);
const CashMovementInput = z.object({
  movementId: Id,
  amountCents: Cents.min(1, 'El monto debe ser mayor que cero.'),
  reason: z.string().trim().min(1, 'Escribe el motivo.').max(120, 'El motivo es de hasta 120 letras.'),
});

/** Precio o costo: centavos enteros, hasta $100,000. */
const Money = z.number().int('El importe debe ser en centavos enteros.').min(0, 'El importe no puede ser negativo.').max(10_000_000);
const ProductUnit = z.enum(['pieza', 'granel']);
const Barcode = z.string().trim().min(1).max(64);

/** Campos de un producto al darlo de alta o editarlo. El costo y el mayoreo pueden ir vacíos (null). */
const ProductFields = {
  description: z.string().trim().min(1, 'Escribe la descripción.').max(120, 'La descripción es de hasta 120 letras.'),
  departmentId: Id,
  unit: ProductUnit,
  costCents: Money.nullable(),
  priceCents: Money,
  wholesalePriceCents: Money.nullable(),
  /** Piezas, o gramos si es granel. */
  minStock: z.number().int().min(0).max(100_000_000),
  barcodes: z.array(Barcode).max(20, 'Un producto puede tener hasta 20 códigos.'),
};

const DepartmentName = z.string().trim().min(2, 'El nombre es de 2 a 40 letras.').max(40, 'El nombre es de 2 a 40 letras.');

// ---------------------------------------------------------------- tipos de salida

export interface AppInfo {
  readonly version: string;
  readonly isPackaged: boolean;
  /** Herramientas de diagnóstico disponibles (solo en desarrollo). */
  readonly diagnostics: boolean;
  /** La ventana se recargó sola después de una caída. */
  readonly recoveredFromCrash: boolean;
}

export interface SetupStatus {
  readonly configured: boolean;
  readonly mode: 'local' | 'nube' | null;
  readonly storeName: string | null;
}

/** Estado de la conexión con la nube. Nunca lleva el token ni la contraseña. */
export interface CloudStatus {
  /** Esta versión trae la URL y la llave publicable de la nube. */
  readonly configured: boolean;
  readonly connected: boolean;
  readonly storeName: string | null;
  readonly email: string | null;
  /** Código corto de la tienda (6 caracteres). Null si no está conectada o la nube aún no lo dio. */
  readonly storeCode: string | null;
  /** Dirección del celular con `?tienda=<codigo>` (para el QR). Null si el build no trae MAIN_VITE_MONITOR_URL. */
  readonly mobileUrl: string | null;
}

/** Un usuario del celular cuyo cambio aún no llega a la nube. Sin datos sensibles. */
export interface MobilePendingUser {
  readonly name: string;
  /** Texto fijo del rechazo; null si solo falta internet. */
  readonly error: string | null;
  readonly attempts: number;
}

/** Estado de la sincronización con la nube. Solo conteos: nunca datos de las ventas. */
export interface SyncStatus {
  /** `sin_nube`: no hay sesión de la nube (o esta versión no la trae). */
  readonly state: 'sin_nube' | 'al_dia' | 'enviando' | 'sin_internet' | 'reconectar';
  /** Cambios por enviar (sin contar los atorados). */
  readonly pending: number;
  /** Cambios que la nube rechazó y esperan al admin. */
  readonly stuck: number;
  readonly lastSyncAt: string | null;
}

/** Un cambio atorado. Sin el contenido: solo qué era, cuándo y por qué lo rechazaron. */
export interface StuckChange {
  readonly id: number;
  readonly entity: string;
  readonly createdAt: string;
  readonly error: string;
  readonly attempts: number;
}

export interface OperatorSummary {
  readonly id: string;
  readonly name: string;
  readonly role: Role;
}

export interface CurrentOperator extends OperatorSummary {
  readonly permissions: readonly string[];
  /** Mientras sea true, main solo atiende `auth.changePassword` y `auth.logout`. */
  readonly mustChangePassword: boolean;
}

/** Lo que la pantalla de usuarios ve de cada usuario. Nunca incluye el hash ni la contraseña. */
export interface UserSummary extends OperatorSummary {
  readonly permissions: readonly string[];
  readonly active: boolean;
  readonly mobileAccess: boolean;
  /** Ya existe su usuario espejo en la nube. `mobileAccess && !mobileLinked`: falta ponerle su contraseña del celular. */
  readonly mobileLinked: boolean;
  /** Hay un cambio (desactivar, activar, quitar el acceso o renombrar) que todavía no llega al espejo. */
  readonly mobilePending: boolean;
  readonly mustChangePassword: boolean;
  /** ISO en UTC si el usuario está bloqueado ahora mismo; si no, null. */
  readonly lockedUntil: string | null;
}

export interface CashSession {
  readonly id: string;
  /** YYYY-MM-DD en America/Mexico_City. */
  readonly businessDate: string;
  readonly openedAt: string;
  readonly openedByName: string;
  readonly openingCents: number;
}

export interface CashStatus {
  /** La caja abierta, o null si hay que abrirla. */
  readonly session: CashSession | null;
}

export type ProductUnitName = 'pieza' | 'granel';

/** Lo que ve la caja al buscar o escanear. Nunca incluye el costo. */
export interface ProductSummary {
  readonly id: string;
  readonly description: string;
  readonly departmentId: string;
  readonly unit: ProductUnitName;
  /** Centavos; por kilo si es granel. */
  readonly priceCents: number;
  readonly wholesalePriceCents: number | null;
  /** Caché de existencia: piezas, o gramos si es granel. */
  readonly stockQty: number;
  readonly active: boolean;
}

/** Resultado de una entrada o un ajuste de inventario. `qty` con signo; `stockQty` es la existencia después. */
export interface StockMovementResult {
  readonly id: string;
  readonly productId: string;
  readonly type: 'entrada' | 'ajuste';
  readonly qty: number;
  readonly costCents: number | null;
  readonly reason: string | null;
  readonly unit: ProductUnitName;
  readonly stockQty: number;
}

/** Producto bajo en inventario. Cantidades en piezas, o gramos si es granel. */
export interface LowStockItem {
  readonly id: string;
  readonly description: string;
  readonly departmentId: string;
  readonly departmentName: string;
  readonly unit: ProductUnitName;
  readonly stockQty: number;
  readonly minStock: number;
  readonly missingQty: number;
}

/** La ficha completa, solo para quien tiene `inventario.ver`. */
export interface ProductDetail extends ProductSummary {
  readonly costCents: number | null;
  readonly minStock: number;
  readonly barcodes: readonly string[];
}

export interface ProductSaveResult {
  readonly product: ProductDetail;
  /** Avisos que no bloquean (sin costo, precio menor al costo). */
  readonly warnings: readonly string[];
}

export interface Department {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  /** «Sin departamento»: no se puede desactivar. */
  readonly locked: boolean;
}

/** Archivo elegido para importar. La ventana nunca ve la ruta: solo este identificador. */
export interface ImportPick {
  readonly fileId: string;
  readonly fileName: string;
}

export interface ImportIssue {
  readonly line: number;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly description: string;
}

export interface ImportPreview {
  readonly fileName: string;
  readonly counts: {
    /** Renglones con datos en el archivo. */
    readonly rows: number;
    /** Renglones que se importarían. */
    readonly ready: number;
    readonly errors: number;
    readonly create: number;
    readonly update: number;
    readonly unchanged: number;
    /** Productos cuya existencia cambia (inventario inicial o ajuste). */
    readonly stockChanges: number;
    readonly invalidCodes: number;
    readonly withoutDepartment: number;
    readonly granel: number;
    readonly pieza: number;
  };
  /** Cuántos productos se infirieron granel por cada señal (uno puede tener varias). */
  readonly unitSignals: {
    readonly decimales: number;
    readonly granel: number;
  };
  readonly duplicateCodes: ReadonlyArray<{ readonly code: string; readonly lines: readonly number[] }>;
  /** Como máximo 200 (los errores primero); los totales son de todos. */
  readonly issues: readonly ImportIssue[];
  readonly issueTotals: { readonly errors: number; readonly warnings: number };
  /** Cuántas veces sale cada aviso, de todos los renglones (la lista de arriba se corta en 200). */
  readonly warningCounts: ReadonlyArray<{ readonly message: string; readonly count: number }>;
}

export interface ImportResult {
  readonly created: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly skipped: number;
  readonly stockChanges: number;
}

// ---------------------------------------------------------------- ticket

/** De dónde salió el renglón. Va en la bitácora del ticket. */
export const TICKET_SOURCES = ['escaner', 'busqueda', 'comun', 'teclado', 'celular'] as const;
export type TicketSource = (typeof TICKET_SOURCES)[number];

/** Lo que se guarda de cada renglón en `drafts.data`. Los precios van congelados desde que se agrega. */
export const StoredLine = z.object({
  id: z.uuid(),
  productId: z.uuid().nullable(),
  code: z.string().max(64).nullable(),
  description: z.string().min(1).max(120),
  unit: z.enum(['pieza', 'granel']),
  priceMode: z.enum(['menudeo', 'mayoreo']),
  retailCents: z.number().int().min(0),
  wholesaleCents: z.number().int().min(0).nullable(),
  qty: z.number().int().positive(),
  fixedAmountCents: z.number().int().positive().nullable(),
  discountCents: z.number().int().min(0),
});

/** Una comanda que llegó del celular (E4). Su `id` de ticket es el del comando. Los tickets de la caja no la traen. */
export const TicketOrigin = z.object({
  commandId: z.string(),
  operatorId: z.string(),
  operatorName: z.string().max(40),
  note: z.string().max(120).nullable(),
});
export type TicketOrigin = z.infer<typeof TicketOrigin>;

/** Un ticket abierto (una fila de `drafts`; su `id` es el de la fila). */
export const StoredTicket = z.object({
  /** Número para mostrar («Ticket 2»). */
  number: z.number().int().positive(),
  createdAt: z.string(),
  lines: z.array(StoredLine).max(500),
  origin: TicketOrigin.optional(),
});
export type StoredTicket = z.infer<typeof StoredTicket>;

/** Un renglón como lo ve la ventana: ya con el importe y la existencia calculados por main. */
export interface TicketLine {
  readonly id: string;
  /** Nulo en un artículo común. */
  readonly productId: string | null;
  readonly code: string | null;
  readonly description: string;
  readonly unit: TicketUnit;
  readonly priceMode: PriceMode;
  /** Precio vigente: por kilo si es granel. */
  readonly unitPriceCents: number;
  readonly hasWholesale: boolean;
  /** Piezas, o gramos si es granel. */
  readonly qty: number;
  readonly amountCents: number;
  readonly discountCents: number;
  /** Existencia actual del producto; null en un artículo común. Puede ser 0 o negativa: se vende igual. */
  readonly stockQty: number | null;
}

export interface TicketView {
  readonly id: string;
  readonly number: number;
  readonly lines: readonly TicketLine[];
  readonly totalCents: number;
  /** Nota de la comanda del celular; null en un ticket de la caja. */
  readonly note: string | null;
}

export interface TicketSummary {
  readonly id: string;
  readonly number: number;
  readonly lineCount: number;
  readonly totalCents: number;
  /** Nombre de quien mandó la comanda desde el celular; null si el ticket es de la caja. */
  readonly fromMobile: string | null;
}

export interface TicketState {
  /** Todos los tickets abiertos, en orden de creación. */
  readonly tickets: readonly TicketSummary[];
  readonly active: TicketView;
  /** El renglón que se acaba de agregar o cambiar, para seleccionarlo. */
  readonly lastLineId: string | null;
}

export type AddBarcodeResult =
  | { readonly outcome: 'agregado'; readonly state: TicketState }
  | { readonly outcome: 'no_encontrado'; readonly reason: 'no_existe' | 'desactivado' }
  /** Es granel: la ventana pide kilos o importe y manda `ticket.addProduct`. No se escribió nada todavía. */
  | { readonly outcome: 'pide_granel'; readonly product: ProductSummary };

const Qty = z.number().int().min(1).max(9_999);

// ---------------------------------------------------------------- cobro

/**
 * Lo que devuelve un cobro. Si la venta ya existía (mismo `saleId`), es la misma respuesta y no se imprime de nuevo.
 * No dice nada de la impresión: se imprime después, sin esperar; si falla llega el evento `print.failed`.
 */
export interface SaleResult {
  readonly saleId: string;
  readonly folio: number;
  readonly totalCents: number;
  readonly roundingCents: number;
  readonly paidCents: number;
  readonly changeCents: number;
  /** Los tickets después de cobrar: el activo ya es uno nuevo y vacío. */
  readonly state: TicketState;
}

// ---------------------------------------------------------------- caja y corte

export interface CashMovementResult {
  readonly movement: CashMovementView;
  /** Efectivo esperado en caja después del movimiento. */
  readonly expectedCents: number;
}

/**
 * Estado de una venta para mostrar. `devuelta` NO se guarda: main lo calcula al consultar cuando lo reembolsado
 * (con las devoluciones) es igual a total + redondeo y la venta no está cancelada.
 */
export type SaleStatusView = 'cobrada' | 'cancelada' | 'devuelta';

export interface SaleListItem {
  readonly id: string;
  readonly folio: number;
  readonly businessDate: string;
  readonly createdAt: string;
  readonly operatorName: string;
  readonly totalCents: number;
  readonly roundingCents: number;
  readonly status: SaleStatusView;
  /** Suma de todos sus reembolsos (devoluciones y cancelación). */
  readonly refundedCents: number;
}

export interface SaleDetailLine {
  readonly id: string;
  readonly description: string;
  readonly unit: 'pieza' | 'granel';
  /** Lo vendido: piezas, o gramos si es granel. */
  readonly qty: number;
  readonly unitPriceCents: number;
  readonly amountCents: number;
  readonly returnedQty: number;
  readonly returnedCents: number;
  /** Lo que todavía se puede reembolsar. */
  readonly remainingQty: number;
}

export interface SaleRefundView {
  readonly id: string;
  readonly kind: RefundKind;
  readonly reason: string;
  readonly operatorName: string;
  readonly amountCents: number;
  readonly createdAt: string;
  /** La caja en la que se registró (puede ser distinta de la de la venta). */
  readonly cashSessionId: string;
  readonly lines: readonly { readonly saleLineId: string; readonly description: string; readonly qty: number; readonly unit: 'pieza' | 'granel'; readonly amountCents: number }[];
}

export interface SaleDetail extends SaleListItem {
  readonly paidCents: number;
  readonly changeCents: number;
  readonly notes: string | null;
  readonly cancelledAt: string | null;
  readonly cancelledByName: string | null;
  readonly cancelReason: string | null;
  readonly lines: readonly SaleDetailLine[];
  readonly refunds: readonly SaleRefundView[];
}

/** Lo que devuelve una devolución o una cancelación: la venta ya actualizada y el efectivo esperado de la caja abierta. */
export interface RefundResult {
  readonly sale: SaleDetail;
  readonly expectedCents: number;
}

export interface CashCloseResult extends CashCutView {
  readonly countedCents: number;
  readonly differenceCents: number;
  /** Aviso al intentar imprimir; null si no se pidió imprimir o salió bien. */
  readonly printWarning: string | null;
}

/** Una caja ya cerrada, tomada de la foto del corte. */
export interface ClosedCashSummary {
  readonly id: string;
  readonly businessDate: string;
  readonly openedAt: string;
  readonly closedAt: string;
  readonly openedByName: string;
  readonly closedByName: string;
  readonly expectedCents: number;
  readonly countedCents: number;
  readonly differenceCents: number;
}

export interface ClosedCashDetail extends ClosedCashSummary {
  /** La foto, sin recalcular. Sin ganancia ni departamentos si el usuario no tiene `reportes.ver`. */
  readonly cut: CashCut;
  readonly openTickets: number;
}

export interface PrintResult {
  /** Por ejemplo «Impresora no configurada»; null si salió bien. */
  readonly printWarning: string | null;
}

export type DeviceState = 'sin-probar' | 'listo' | 'sin-configurar' | 'desconectado' | 'error';

export interface DeviceStatus {
  readonly kind: 'escaner' | 'impresora' | 'cajon';
  readonly label: string;
  readonly state: DeviceState;
  readonly detail: string;
}

export interface DevicesStatus {
  readonly devices: readonly DeviceStatus[];
  readonly scanner: { readonly maxGapMs: number };
  /** ¿«Cobrar e imprimir» (F1) imprime? Hay impresora elegida y «Imprimir al cobrar» está encendido. */
  readonly printer: { readonly printsOnCharge: boolean };
}

export type UpdateState =
  | { readonly kind: 'inactivo'; readonly reason: string }
  | { readonly kind: 'buscando' }
  | { readonly kind: 'al-dia' }
  | { readonly kind: 'descargando'; readonly version: string; readonly percent: number }
  /** `blockedReason`: por qué NO se puede reiniciar ahora (null = se puede). Siempre se instala al cerrar. */
  | { readonly kind: 'lista'; readonly version: string; readonly blockedReason: string | null }
  | { readonly kind: 'error'; readonly message: string };

export interface BackupInfo {
  readonly file: string;
  readonly createdAt: string;
  readonly bytes: number;
}

export interface BackupStatus {
  /** Último respaldo hecho (con su hora), o null si nunca hubo. */
  readonly last: { readonly createdAt: string; readonly bytes: number; readonly file: string; readonly reason: string } | null;
  /** Carpeta donde caen los respaldos de verdad (la elegida si está disponible; si no, la de por omisión). */
  readonly folder: string;
  readonly defaultFolder: string;
  /** La admin eligió otra carpeta. */
  readonly customFolder: string | null;
  /** Aviso del último respaldo (carpeta no disponible, etc.), o null. */
  readonly warning: string | null;
}

// ---------------------------------------------------------------- contrato

export const contract = {
  'app.info': channel<AppInfo>()(Empty),

  'setup.status': channel<SetupStatus>()(Empty),
  /** Configura la tienda sin nube (desarrollo y respaldo). La activación con correo llega después. */
  'setup.createLocal': channel<SetupStatus>()(z.object({
    storeName: z.string().trim().min(2).max(80),
    adminName: z.string().trim().min(2).max(40),
    adminPassword: Password,
  })),

  'auth.operators': channel<OperatorSummary[]>()(Empty),
  'auth.login': channel<CurrentOperator>()(z.object({ operatorId: Id, password: LoginPassword })),
  'auth.current': channel<CurrentOperator | null>()(Empty),
  'auth.logout': channel<null>()(Empty),
  'auth.changePassword': channel<CurrentOperator>()(z.object({ current: LoginPassword, next: Password })),

  'cash.status': channel<CashStatus>()(Empty),
  'cash.open': channel<CashStatus>()(z.object({ openingCents: Cents })),
  /**
   * Entrada o salida de efectivo. `movementId` nace al abrir el diálogo: repetir la llamada no duplica el movimiento.
   * Main revisa que una salida no sea mayor que el efectivo esperado.
   */
  'cash.entrada': channel<CashMovementResult>()(CashMovementInput),
  'cash.salida': channel<CashMovementResult>()(CashMovementInput),
  /** El corte de la caja abierta, sin cerrar. Con `countedCents`, main calcula la diferencia (no escribe nada). */
  'cash.cut': channel<CashCutView>()(z.object({ countedCents: Cents.optional() })),
  /** Cierra la caja con el efectivo contado. Una transacción; guarda la foto del corte. */
  'cash.close': channel<CashCloseResult>()(z.object({ countedCents: Cents, print: z.boolean() })),
  /** Imprime el corte de la caja abierta. */
  'cash.printCut': channel<PrintResult>()(Empty),
  /** Cajas cerradas, de la más reciente a la más vieja (máximo 60). */
  'cash.history': channel<ClosedCashSummary[]>()(z.object({ limit: z.number().int().min(1).max(60).optional() })),
  'cash.historyDetail': channel<ClosedCashDetail>()(z.object({ sessionId: Id })),
  'cash.reprint': channel<PrintResult>()(z.object({ sessionId: Id })),

  'users.list': channel<UserSummary[]>()(Empty),
  'users.create': channel<UserSummary>()(z.object({
    name: UserName,
    role: RoleSchema,
    password: Password,
    permissions: PermissionList.optional(),
  })),
  'users.update': channel<UserSummary>()(z.object({
    id: Id,
    name: UserName.optional(),
    role: RoleSchema.optional(),
    permissions: PermissionList.optional(),
  })),
  /** Con `enabled` la contraseña es obligatoria (main exige 8 o más): se pone en la caja y en el celular a la vez. */
  'users.setMobileAccess': channel<UserSummary>()(z.object({
    id: Id,
    enabled: z.boolean(),
    password: z.string().min(1, 'Escribe la contraseña.').max(64, 'La contraseña debe tener de 6 a 64 caracteres.').optional(),
  })),
  'users.setPassword': channel<UserSummary>()(z.object({ id: Id, password: Password })),
  'users.setActive': channel<UserSummary>()(z.object({ id: Id, active: z.boolean() })),
  'users.unlock': channel<UserSummary>()(z.object({ id: Id })),

  /** Con `includeInactive` (pantalla Productos) también exige `inventario.ver`. */
  'products.search': channel<ProductSummary[]>()(z.object({ query: z.string().max(80), includeInactive: z.boolean().optional() })),
  'products.byBarcode': channel<ProductSummary | null>()(z.object({ code: Barcode, includeInactive: z.boolean().optional() })),
  'products.get': channel<ProductDetail>()(z.object({ id: Id })),
  'products.create': channel<ProductSaveResult>()(z.object(ProductFields)),
  'products.update': channel<ProductSaveResult>()(z.object({ id: Id, ...ProductFields, active: z.boolean().optional() })),
  'products.setActive': channel<ProductDetail>()(z.object({ id: Id, active: z.boolean() })),

  /** Llegada de mercancía (`inventario.ajustar`). `qty` en piezas, o gramos si es granel. `movementId` nace al abrir el diálogo. */
  'inventory.add': channel<StockMovementResult>()(z.object({
    movementId: Id,
    productId: Id,
    qty: z.number().int('La cantidad debe ser entera.').min(1, 'La cantidad debe ser mayor que cero.').max(100_000_000),
    costCents: Cents.nullable(),
  })),
  /** Ajuste por conteo (`inventario.ajustar`): se manda la existencia CONTADA; main calcula la diferencia. */
  'inventory.count': channel<StockMovementResult>()(z.object({
    movementId: Id,
    productId: Id,
    countedQty: z.number().int('La cantidad debe ser entera.').min(0, 'El conteo no puede ser negativo.').max(100_000_000),
    reason: z.string().trim().min(1, 'Escribe el motivo.').max(120, 'El motivo es de hasta 120 letras.'),
  })),
  /** Productos bajos en inventario (`inventario.ver`). Solo lectura. */
  'inventory.low': channel<LowStockItem[]>()(z.object({ departmentId: Id.nullable() })),

  'departments.list': channel<Department[]>()(Empty),
  'departments.create': channel<Department>()(z.object({ name: DepartmentName })),
  'departments.update': channel<Department>()(z.object({ id: Id, name: DepartmentName })),
  'departments.setActive': channel<Department>()(z.object({ id: Id, active: z.boolean() })),

  /** Abre el diálogo nativo en main. Devuelve null si se cancela. */
  'import.pick': channel<ImportPick | null>()(Empty),
  'import.preview': channel<ImportPreview>()(z.object({ fileId: Id })),
  'import.apply': channel<ImportResult>()(z.object({ fileId: Id })),

  /** Los tickets abiertos y el activo. Si no hay ninguno, abre uno vacío. */
  'ticket.get': channel<TicketState>()(Empty),
  /** Escáner o código tecleado + Enter. Solo productos activos. `qty` es la cantidad de INS Varios. */
  'ticket.addBarcode': channel<AddBarcodeResult>()(z.object({
    code: Barcode,
    source: z.enum(['escaner', 'teclado']),
    qty: Qty.optional(),
  })),
  /** Un producto elegido (búsqueda, o el granel que pidió kilos o importe). Granel exige `grams` o `amountCents`. */
  'ticket.addProduct': channel<TicketState>()(z.object({
    productId: Id,
    source: z.enum(['escaner', 'busqueda', 'teclado']),
    qty: Qty.optional(),
    grams: z.number().int().min(1).max(100_000).optional(),
    amountCents: Money.min(1).optional(),
  })),
  'ticket.addCommon': channel<TicketState>()(z.object({
    description: z.string().trim().min(1, 'Escribe la descripción.').max(120, 'La descripción es de hasta 120 letras.'),
    priceCents: Money,
    qty: Qty,
  })),
  /** «+» y «−». Restar exige `venta.borrarRenglon`. */
  'ticket.setQuantity': channel<TicketState>()(z.object({ lineId: Id, delta: z.union([z.literal(1), z.literal(-1)]) })),
  'ticket.removeLine': channel<TicketState>()(z.object({ lineId: Id })),
  'ticket.toggleWholesale': channel<TicketState>()(z.object({ lineId: Id })),
  /** F6: deja el ticket pendiente y abre uno nuevo. */
  'ticket.park': channel<TicketState>()(Empty),
  /** F5: cambia al ticket indicado, o al siguiente si no se indica. */
  'ticket.switch': channel<TicketState>()(z.object({ ticketId: Id.optional() })),
  /** Elimina el ticket activo sin cobrar. */
  'ticket.delete': channel<TicketState>()(Empty),

  /**
   * Cobra el ticket en efectivo. La ventana manda solo identificadores y lo que pagó el cliente; main recalcula el total.
   * `saleId` nace al abrir el diálogo de cobro: repetir la llamada con el mismo id no duplica la venta.
   */
  'sales.charge': channel<SaleResult>()(z.object({
    ticketId: Id,
    saleId: Id,
    paidCents: Cents,
    notes: z.string().trim().max(200, 'Las notas son de hasta 200 letras.').nullable(),
    print: z.boolean(),
  })),

  /** Ventas del día (`venta.verDelDia`): por día de negocio (hoy por omisión) o, con `folio`, esa venta sea del día que sea. */
  'sales.list': channel<SaleListItem[]>()(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha no es válida.').optional(),
    folio: z.number().int().min(1).max(2_000_000_000).optional(),
  })),
  'sales.detail': channel<SaleDetail>()(z.object({ saleId: Id })),
  /** Reimprime el ticket. No escribe nada en la venta. */
  'sales.reprint': channel<PrintResult>()(z.object({ saleId: Id })),
  /** Reimprime la última venta de esta caja (F9). */
  'sales.reprintLast': channel<PrintResult>()(Empty),
  /**
   * Devuelve renglones (`venta.devolucion`). `refundId` nace al abrir el diálogo: repetir la llamada no duplica el reembolso.
   * `qty` en piezas, o gramos si es granel. Main calcula los importes; la ventana no manda ninguno.
   */
  'sales.return': channel<RefundResult>()(z.object({
    saleId: Id,
    refundId: Id,
    reason: z.string().trim().min(1, 'Escribe el motivo.').max(120, 'El motivo es de hasta 120 letras.'),
    lines: z.array(z.object({ saleLineId: Id, qty: z.number().int().min(1).max(100_000_000) })).min(1, 'Elige qué devolver.').max(200),
  })),
  /** Cancela la venta (`venta.cancelar`): reembolsa todo lo que falte. Cancelar dos veces es CONFLICTO. */
  'sales.cancel': channel<RefundResult>()(z.object({
    saleId: Id,
    refundId: Id,
    reason: z.string().trim().min(1, 'Escribe el motivo.').max(120, 'El motivo es de hasta 120 letras.'),
  })),

  /** «Escaneado y no cobrado»: solo lectura, calculado en main desde `ticket_events`. `date` es la fecha de negocio. */
  'bitacora.report': channel<BitacoraReport>()(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha no es válida.'),
    operatorId: Id.nullable(),
  })),

  'devices.status': channel<DevicesStatus>()(Empty),
  'devices.reportTestScan': channel<DevicesStatus>()(z.object({
    code: z.string().min(1).max(64),
    avgGapMs: z.number().nonnegative().max(1000),
  })),

  'updates.status': channel<UpdateState>()(Empty),
  'updates.installNow': channel<null>()(Empty),
  /** La ventana avisa si el diálogo de cobro está abierto (main no reinicia con un cobro abierto). */
  'updates.chargeOpen': channel<null>()(z.object({ open: z.boolean() })),

  'backup.status': channel<BackupStatus>()(Empty),
  'backup.now': channel<BackupStatus>()(Empty),
  /** Diálogo nativo en main. Devuelve el estado nuevo, o el mismo si se cancela. */
  'backup.pickFolder': channel<BackupStatus>()(Empty),
  'backup.useDefaultFolder': channel<BackupStatus>()(Empty),

  /** Impresora de tickets (F1), todo con `admin.configuracion`. Se guarda solo en esta caja. */
  'printing.settings': channel<PrintConfig>()(Empty),
  'printing.printers': channel<PrinterOption[]>()(Empty),
  'printing.save': channel<PrintConfig>()(PrintConfig),
  /** El ticket de ejemplo con la configuración que se está editando (sin guardar). No imprime nada. */
  'printing.preview': channel<PrintPreview>()(PrintConfig),
  /** Imprime el ticket de ejemplo con la configuración GUARDADA. */
  'printing.test': channel<PrintResult>()(Empty),
  /** Guarda el ticket de ejemplo, con la configuración que se está editando, como PDF (sin gastar papel). */
  'printing.savePdf': channel<PdfSaved>()(PrintConfig),

  'cloud.status': channel<CloudStatus>()(Empty),
  'cloud.connect': channel<CloudStatus>()(z.object({
    email: z.string().trim().min(3, 'Escribe el correo de la cuenta de la tienda.').max(254),
    password: z.string().min(1, 'Escribe la contraseña.').max(72, 'La contraseña es demasiado larga.'),
    /** Reemplaza a la otra caja conectada de la tienda (solo después de que la ventana lo confirmó). */
    replace: z.boolean().optional(),
  })),
  'cloud.disconnect': channel<CloudStatus>()(Empty),
  'cloud.sync': channel<SyncStatus>()(Empty),
  'cloud.stuck': channel<StuckChange[]>()(Empty),
  'cloud.mobilePending': channel<MobilePendingUser[]>()(Empty),
  /** Sin `ids`, reintenta todos los atorados. */
  'cloud.retryStuck': channel<SyncStatus>()(z.object({ ids: z.array(z.number().int().positive()).max(1000).optional() })),

  'diag.nativeDialog': channel<{ response: number }>()(Empty),
  'diag.crashRenderer': channel<null>()(Empty),
} satisfies Record<Channel, { input: z.ZodType; output: unknown }>;

export type Contract = typeof contract;
export type Input<C extends Channel> = z.input<Contract[C]['input']>;
export type Output<C extends Channel> = Contract[C]['output'];
/** Argumentos de invoke: ninguno si el canal no recibe entrada. */
export type InputArgs<C extends Channel> = Input<C> extends undefined ? [] : [input: Input<C>];

export interface EventPayloads {
  'devices.changed': DevicesStatus;
  'updates.changed': UpdateState;
  'backup.changed': BackupStatus;
  'session.changed': CurrentOperator | null;
  'cash.changed': CashStatus;
  'cloud.sync': SyncStatus;
  /** El ticket cambió (cualquier intención). La ventana pinta el estado completo que trae. */
  'ticket.changed': TicketState;
  /** Teclas que main no deja pasar a Chromium ni al menú de Windows y reenvía a la ventana. */
  'shortcut': { key: 'F5' | 'F10' };
  /** Un aviso corto (por ejemplo, una comanda del celular). La ventana lo muestra sin robar el foco. */
  'commands.notice': { message: string };
  /** No se pudo imprimir el ticket de un cobro. La venta quedó cobrada; la ventana ofrece reimprimir. */
  'print.failed': PrintFailure;
}

export type EventPayload<E extends EventName> = EventPayloads[E];

// ---------------------------------------------------------------- resultado

export type ErrorCode =
  | 'VALIDACION'
  | 'CREDENCIALES'
  | 'SIN_SESION'
  | 'SIN_PERMISO'
  | 'DEBE_CAMBIAR_CONTRASENA'
  | 'NO_ENCONTRADO'
  | 'CONFLICTO'
  | 'BLOQUEADO'
  /** La tienda ya tiene otra caja conectada (ADR-017). La ventana ofrece reemplazarla. */
  | 'OTRA_CAJA'
  | 'INTERNO';

/** Electron serializa mal las excepciones entre procesos: main siempre responde con este sobre. */
export type IpcResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly code: ErrorCode; readonly message: string } };

/** Lo que el preload expone en window.pos. Nada más. */
export interface PosBridge {
  invoke<C extends Channel>(channel: C, ...args: InputArgs<C>): Promise<IpcResult<Output<C>>>;
  on<E extends EventName>(event: E, listener: (payload: EventPayload<E>) => void): () => void;
}
