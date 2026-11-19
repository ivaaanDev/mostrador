// Contrato IPC. Cada canal declara su entrada (validada con zod en main) y su salida (tipo de TS).
// Regla: la ventana manda intenciones e identificadores; los precios, permisos y totales
// siempre los decide main con la base de datos.

import { z } from 'zod';
import type { Role } from '@pos/core';
import type { Channel, EventName } from './channels';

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
    readonly kg: number;
    readonly kilo: number;
    readonly porKg: number;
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

export const DraftLine = z.object({
  /** Mientras no exista el catálogo, el demo usa el código escaneado. */
  productId: z.string().min(1).max(64),
  qty: z.number().int().positive(),
});

export const Draft = z.object({
  priceList: z.enum(['menudeo', 'mayoreo']),
  lines: z.array(DraftLine).max(500),
});
export type Draft = z.infer<typeof Draft>;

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
}

export type UpdateState =
  | { readonly kind: 'inactivo'; readonly reason: string }
  | { readonly kind: 'buscando' }
  | { readonly kind: 'al-dia' }
  | { readonly kind: 'descargando'; readonly version: string; readonly percent: number }
  | { readonly kind: 'lista'; readonly version: string }
  | { readonly kind: 'error'; readonly message: string };

export interface BackupInfo {
  readonly file: string;
  readonly createdAt: string;
  readonly bytes: number;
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

  'users.list': channel<UserSummary[]>()(Empty),
  'users.create': channel<UserSummary>()(z.object({
    name: UserName,
    role: RoleSchema,
    password: Password,
    permissions: PermissionList.optional(),
    mobileAccess: z.boolean().optional(),
  })),
  'users.update': channel<UserSummary>()(z.object({
    id: Id,
    name: UserName.optional(),
    role: RoleSchema.optional(),
    permissions: PermissionList.optional(),
    mobileAccess: z.boolean().optional(),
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

  'departments.list': channel<Department[]>()(Empty),
  'departments.create': channel<Department>()(z.object({ name: DepartmentName })),
  'departments.update': channel<Department>()(z.object({ id: Id, name: DepartmentName })),
  'departments.setActive': channel<Department>()(z.object({ id: Id, active: z.boolean() })),

  /** Abre el diálogo nativo en main. Devuelve null si se cancela. */
  'import.pick': channel<ImportPick | null>()(Empty),
  'import.preview': channel<ImportPreview>()(z.object({ fileId: Id })),
  'import.apply': channel<ImportResult>()(z.object({ fileId: Id })),

  'draft.get': channel<Draft | null>()(Empty),
  'draft.save': channel<null>()(Draft),
  'draft.clear': channel<null>()(Empty),

  'devices.status': channel<DevicesStatus>()(Empty),
  'devices.reportTestScan': channel<DevicesStatus>()(z.object({
    code: z.string().min(1).max(64),
    avgGapMs: z.number().nonnegative().max(1000),
  })),

  'updates.status': channel<UpdateState>()(Empty),
  'updates.installNow': channel<null>()(Empty),

  'backup.now': channel<BackupInfo>()(Empty),
  'backup.list': channel<BackupInfo[]>()(Empty),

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
  'session.changed': CurrentOperator | null;
  'cash.changed': CashStatus;
  /** Teclas que main no deja pasar a Chromium ni al menú de Windows y reenvía a la ventana. */
  'shortcut': { key: 'F5' | 'F10' };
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
