// Lista blanca de canales. El preload solo deja pasar estos nombres.
// Este archivo no importa zod para que el preload pese poco.

export const CHANNELS = [
  'app.info',
  'setup.status',
  'setup.createLocal',
  'auth.operators',
  'auth.login',
  'auth.current',
  'auth.logout',
  'auth.changePassword',
  'cash.status',
  'cash.open',
  'cash.entrada',
  'cash.salida',
  'cash.cut',
  'cash.close',
  'cash.printCut',
  'cash.history',
  'cash.historyDetail',
  'cash.reprint',
  'users.list',
  'users.create',
  'users.update',
  'users.setPassword',
  'users.setActive',
  'users.unlock',
  'products.search',
  'products.byBarcode',
  'products.get',
  'products.create',
  'products.update',
  'products.setActive',
  'departments.list',
  'departments.create',
  'departments.update',
  'departments.setActive',
  'import.pick',
  'import.preview',
  'import.apply',
  'ticket.get',
  'ticket.addBarcode',
  'ticket.addProduct',
  'ticket.addCommon',
  'ticket.setQuantity',
  'ticket.removeLine',
  'ticket.toggleWholesale',
  'ticket.park',
  'ticket.switch',
  'ticket.delete',
  'sales.charge',
  'bitacora.report',
  'devices.status',
  'devices.reportTestScan',
  'updates.status',
  'updates.installNow',
  'backup.now',
  'backup.list',
  'diag.nativeDialog',
  'diag.crashRenderer',
] as const;

export type Channel = (typeof CHANNELS)[number];

export const EVENTS = ['devices.changed', 'updates.changed', 'session.changed', 'cash.changed', 'ticket.changed', 'shortcut'] as const;

export type EventName = (typeof EVENTS)[number];

export const isChannel = (value: unknown): value is Channel => (CHANNELS as readonly unknown[]).includes(value);
export const isEventName = (value: unknown): value is EventName => (EVENTS as readonly unknown[]).includes(value);
