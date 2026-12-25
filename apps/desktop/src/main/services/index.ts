// Composición de servicios. Un solo lugar donde se arma todo lo que main necesita.

import type Database from 'better-sqlite3';
import { can as canDo, type Permission } from '@pos/core';
import type { EventName, EventPayload, SetupStatus } from '@pos/contracts';
import type { Db } from '../db';
import { DeviceManager } from '../devices/manager';
import type { PrintDriver } from '../devices/print-driver';
import { PosError } from '../errors';
import type { Logger } from '../log';
import { Updater } from '../updater';
import { createAudit, type Audit } from './audit';
import { AuthService } from './auth';
import { BackupService } from './backup';
import { BitacoraService } from './bitacora';
import { CashService } from './cash';
import { CloudService, type CloudApi, type Vault } from './cloud';
import { SyncService, type SyncTransport } from './sync';
import { CatalogService } from './catalog';
import { CommandsService, type CommandsTransport } from './commands';
import { CorteService } from './corte';
import { ImportService } from './import';
import { InventoryService } from './inventory';
import { PrintingService } from './printing';
import { SalesService } from './sales';
import { createSettings, type Settings } from './settings';
import { createLocalStore, setupStatus } from './setup';
import { TicketService } from './ticket';
import { UsersService } from './users';
import { MobileUsersService, type MobileUsersTransport } from './mobile-users';
import { VentasService } from './ventas';

export type Emit = <E extends EventName>(event: E, payload: EventPayload<E>) => void;

export interface AppServices {
  readonly db: Db;
  readonly settings: Settings;
  readonly audit: Audit;
  readonly auth: AuthService;
  readonly users: UsersService;
  readonly cash: CashService;
  readonly catalog: CatalogService;
  readonly inventoryImport: ImportService;
  readonly inventory: InventoryService;
  readonly ticket: TicketService;
  readonly sales: SalesService;
  readonly bitacora: BitacoraService;
  readonly corte: CorteService;
  readonly ventas: VentasService;
  readonly devices: DeviceManager;
  readonly printing: PrintingService;
  readonly updater: Updater;
  readonly backup: BackupService;
  readonly cloud: CloudService;
  readonly sync: SyncService;
  readonly mobile: MobileUsersService;
  readonly commands: CommandsService;
  readonly flags: { recoveredFromCrash: boolean };
  setupStatus(): SetupStatus;
  createLocalStore(input: { storeName: string; adminName: string; adminPassword: string }): Promise<SetupStatus>;
  /** ¿El usuario con sesión puede hacer esto? */
  can(permission: Permission): boolean;
  /** Registra el intento en la bitácora y devuelve el error para lanzarlo. */
  denied(permission: Permission): PosError;
}

export function createServices(deps: {
  db: Db;
  sqlite: Database.Database;
  backupsDir: string;
  /** Carpeta externa de respaldos por omisión (Documentos\Mostrador\Respaldos) y la de datos de la app. */
  backupExternalDir: string;
  dataDir: string;
  log: Logger;
  emit: Emit;
  /** Quien habla con el sistema de impresión (en las e2e, uno falso). */
  printDriver: PrintDriver;
  /** La nube: `api` es null si esta versión no la trae configurada. Sin `vault`, no se puede conectar. */
  cloud?: {
    api: CloudApi | null;
    vault: Vault;
    transport?: SyncTransport | null;
    /** Usuarios del celular (E3): upsert de `store_users` y `sync-user`. */
    mobileTransport?: MobileUsersTransport | null;
    /** Comandos del celular (E4): consulta, resultado y Realtime. */
    commandsTransport?: CommandsTransport | null;
    /** Dirección del celular (MAIN_VITE_MONITOR_URL), para el QR. */
    monitorUrl?: string | null;
  };
}): AppServices {
  const settings = createSettings(deps.db);
  const audit = createAudit(deps.db);
  const auth = new AuthService(deps.db, audit, (op) => deps.emit('session.changed', op));
  const cash = new CashService(deps.db, audit, (status) => deps.emit('cash.changed', status));
  const catalog = new CatalogService(deps.db, audit, auth);
  const inventoryImport = new ImportService(deps.db, catalog, audit, auth);
  const inventory = new InventoryService(deps.db, audit, auth, catalog);
  const ticket = new TicketService(deps.db, audit, auth, cash, (state) => { deps.emit('ticket.changed', state); updater.refresh(); });
  const devices = new DeviceManager(settings, (status) => deps.emit('devices.changed', status));
  const printing = new PrintingService({
    settings, log: deps.log, driver: deps.printDriver, onStatus: (status, printsOnCharge) => devices.setPrinter(status, printsOnCharge),
  });
  const sales = new SalesService(
    deps.db, audit, auth, cash, ticket, printing, () => settings.get('device_id'),
    (state) => { deps.emit('ticket.changed', state); updater.refresh(); },
  );
  sales.printOnCharge = () => printing.printsOnCharge();
  sales.onPrintFailed = (failure) => deps.emit('print.failed', failure);
  const bitacora = new BitacoraService(deps.db, auth);
  const corte = new CorteService(deps.db, audit, auth, cash, ticket, printing);
  const ventas = new VentasService(deps.db, audit, auth, cash, corte, printing, () => settings.get('device_id'));
  const updater = new Updater(deps.log, (state) => deps.emit('updates.changed', state), () => ticket.openTicketCount());
  const backup = new BackupService({
    sqlite: deps.sqlite, dir: deps.backupsDir, defaultFolder: deps.backupExternalDir, dataDir: deps.dataDir,
    settings, log: deps.log, emit: (status) => deps.emit('backup.changed', status),
  });
  corte.onClosed = () => backup.fireAndForget('corte');

  // La sincronización y la nube se necesitan entre sí: `cloud` avisa cuando cambia la sesión y `sync` dice si hay que reconectar.
  let syncRef: SyncService | null = null;
  let mobileRef: MobileUsersService | null = null;
  let commandsRef: CommandsService | null = null;
  const cloud = new CloudService({
    settings, audit, log: deps.log,
    needsReconnect: () => syncRef?.needsReconnect() ?? false,
    onChange: () => { syncRef?.start(); commandsRef?.start(); },
    api: deps.cloud?.api ?? null,
    vault: deps.cloud?.vault ?? { isAvailable: () => false, encrypt: () => '', decrypt: () => '' },
    currentOperatorId: () => auth.current()?.id ?? null,
    deviceName: () => `Caja ${(settings.get('device_id') ?? '').slice(0, 8)}`.trim(),
    monitorUrl: deps.cloud?.monitorUrl ?? null,
    // Al desconectar con internet, la caja libera su lugar en la nube (ADR-017).
    releaseDevice: () => syncRef?.releaseDevice() ?? Promise.resolve(false),
  });

  const sync = new SyncService({
    db: deps.db, sqlite: deps.sqlite, settings, cloud, audit, log: deps.log,
    transport: deps.cloud?.transport ?? null,
    emit: (status) => deps.emit('cloud.sync', status),
    currentOperatorId: () => auth.current()?.id ?? null,
    // Tras cada pasada con internet se atienden los cambios pendientes de los usuarios del celular (E3).
    afterPass: async () => { await mobileRef?.retryPending(); },
    // Realtime sigue con el access token nuevo (E4).
    onAccessToken: (token) => commandsRef?.setToken(token),
  });
  syncRef = sync;

  // Usuarios del celular: hablan con la nube SOLO a través de `sync.withAccessToken` (un solo dueño del refresh token).
  const mobile = new MobileUsersService({
    db: deps.db, audit, cloud, log: deps.log,
    withToken: (fn) => sync.withAccessToken(fn),
    transport: deps.cloud?.mobileTransport ?? null,
  });
  mobileRef = mobile;
  auth.beforePasswordChange = (id, next) => mobile.beforePasswordChange(id, next);
  const users = new UsersService(deps.db, audit, auth, Date.now, mobile);

  // Comandos del celular (E4): también hablan con la nube SOLO a través de `sync.withAccessToken`.
  const commands = new CommandsService({
    db: deps.db, audit, cloud, log: deps.log,
    withToken: (fn) => sync.withAccessToken(fn),
    transport: deps.cloud?.commandsTransport ?? null,
    // Una sola caja por tienda (ADR-017): una caja revocada no procesa NINGÚN comando.
    deviceId: () => settings.get('device_id'),
    checkDevice: () => sync.checkDevice(),
    blocked: () => sync.blocked(),
    tickets: ticket, corte, cash,
    emitTickets: (state) => { deps.emit('ticket.changed', state); updater.refresh(); },
    onCashClosed: () => backup.fireAndForget('cierre'),
    notice: (message) => deps.emit('commands.notice', { message }),
  });
  commandsRef = commands;

  return {
    db: deps.db,
    settings,
    audit,
    auth,
    users,
    cash,
    catalog,
    inventoryImport,
    inventory,
    ticket,
    sales,
    bitacora,
    corte,
    ventas,
    devices,
    printing,
    updater,
    backup,
    cloud,
    sync,
    mobile,
    commands,
    flags: { recoveredFromCrash: false },
    setupStatus: () => setupStatus(settings),
    createLocalStore: (input) => createLocalStore({ db: deps.db, settings, audit }, input),
    can: (permission) => {
      const op = auth.current();
      return op !== null && canDo(op, permission);
    },
    denied: (permission) => {
      audit({ action: 'permiso.denegado', operatorId: auth.current()?.id ?? null, data: { permiso: permission } });
      return new PosError('SIN_PERMISO', 'Tu usuario no tiene permiso para hacer esto.');
    },
  };
}
