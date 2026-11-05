// Contrato IPC. Cada canal declara su entrada (validada con zod en main) y su salida (tipo de TS).
// Regla: la ventana manda intenciones e identificadores; los precios, permisos y totales
// siempre los decide main con la base de datos.

import { z } from 'zod';
import type { Role } from '@pos/core';
import type { Channel, EventName } from './channels';

const channel = <Output>() => <Input extends z.ZodType>(input: Input) => ({ input, output: null as unknown as Output });

const Empty = z.undefined();
const Id = z.uuid();
const Pin = z.string().regex(/^\d{4,6}$/, 'El PIN es de 4 a 6 dígitos.');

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
    adminPin: Pin,
  })),

  'auth.operators': channel<OperatorSummary[]>()(Empty),
  'auth.login': channel<CurrentOperator>()(z.object({ operatorId: Id, pin: Pin })),
  'auth.current': channel<CurrentOperator | null>()(Empty),
  'auth.logout': channel<null>()(Empty),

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
