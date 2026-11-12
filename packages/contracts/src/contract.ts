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
