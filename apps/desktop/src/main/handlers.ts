// Implementación de cada canal del contrato. Aquí no hay lógica de negocio pesada:
// se delega en los servicios. Si agregas un canal a @pos/contracts, TypeScript te obliga a implementarlo aquí.

import { app, type BrowserWindow } from 'electron';
import type { HandlerMap } from './ipc';
import type { AppServices } from './services';
import { showMessage, showOpenFile } from './dialogs';
import { PosError } from './errors';

export function buildHandlers(s: AppServices, getWindow: () => BrowserWindow | null): HandlerMap {
  return {
    'app.info': {
      auth: 'publico',
      run: () => ({
        version: app.getVersion(),
        isPackaged: app.isPackaged,
        diagnostics: !app.isPackaged,
        recoveredFromCrash: s.flags.recoveredFromCrash,
      }),
    },

    'setup.status': { auth: 'publico', run: () => s.setupStatus() },
    'setup.createLocal': { auth: 'publico', run: (input) => s.createLocalStore(input) },

    'auth.operators': { auth: 'publico', run: () => s.auth.listOperators() },
    'auth.login': { auth: 'publico', run: ({ operatorId, password }) => s.auth.login(operatorId, password) },
    'auth.current': { auth: 'publico', run: () => s.auth.current() },
    'auth.logout': { allowWhileMustChange: true, run: () => { s.auth.logout(); return null; } },
    'auth.changePassword': { allowWhileMustChange: true, run: ({ current, next }) => s.auth.changePassword(current, next) },

    'cash.status': { run: () => s.cash.status() },
    'cash.open': {
      permission: 'caja.abrir',
      run: ({ openingCents }) => s.cash.open(openingCents, s.auth.current()?.id ?? ''),
    },

    'users.list': { permission: 'admin.usuarios', run: () => s.users.list() },
    'users.create': { permission: 'admin.usuarios', run: (input) => s.users.create(input) },
    'users.update': { permission: 'admin.usuarios', run: (input) => s.users.update(input) },
    'users.setPassword': { permission: 'admin.usuarios', run: ({ id, password }) => s.users.setPassword(id, password) },
    'users.setActive': { permission: 'admin.usuarios', run: ({ id, active }) => s.users.setActive(id, active) },
    'users.unlock': { permission: 'admin.usuarios', run: ({ id }) => s.users.unlock(id) },

    // Buscar y escanear en la caja no requieren `inventario.ver` (REGLAS-NEGOCIO.md). Ver también los inactivos, sí.
    'products.search': {
      permission: 'venta.cobrar',
      run: ({ query, includeInactive }) => {
        if (includeInactive && !s.can('inventario.ver')) throw s.denied('inventario.ver');
        return s.catalog.search(query, { includeInactive: includeInactive ?? false });
      },
    },
    'products.byBarcode': {
      permission: 'venta.cobrar',
      run: ({ code, includeInactive }) => {
        if (includeInactive && !s.can('inventario.ver')) throw s.denied('inventario.ver');
        return s.catalog.byBarcode(code, { includeInactive: includeInactive ?? false });
      },
    },
    'products.get': { permission: 'inventario.ver', run: ({ id }) => s.catalog.get(id) },
    'products.create': { permission: 'inventario.editar', run: (input) => s.catalog.create(input) },
    'products.update': { permission: 'inventario.editar', run: (input) => s.catalog.update(input) },
    'products.setActive': { permission: 'inventario.editar', run: ({ id, active }) => s.catalog.setActive(id, active) },

    'departments.list': { permission: 'inventario.ver', run: () => s.catalog.listDepartments() },
    'departments.create': { permission: 'inventario.editar', run: ({ name }) => s.catalog.createDepartment(name) },
    'departments.update': { permission: 'inventario.editar', run: ({ id, name }) => s.catalog.renameDepartment(id, name) },
    'departments.setActive': { permission: 'inventario.editar', run: ({ id, active }) => s.catalog.setDepartmentActive(id, active) },

    'import.pick': {
      permission: 'inventario.importar',
      run: async () => {
        const path = await showOpenFile(getWindow(), {
          title: 'Elegir el inventario para importar',
          filters: [{ name: 'Texto delimitado por tabulaciones', extensions: ['txt', 'tsv', 'csv', 'xls'] }, { name: 'Todos', extensions: ['*'] }],
        });
        return path ? s.inventoryImport.register(path) : null;
      },
    },
    'import.preview': { permission: 'inventario.importar', run: ({ fileId }) => s.inventoryImport.preview(fileId) },
    'import.apply': { permission: 'inventario.importar', run: ({ fileId }) => s.inventoryImport.apply(fileId) },

    'draft.get': { run: () => s.draft.get() },
    'draft.save': {
      permission: 'venta.cobrar',
      run: (draft) => {
        if (!s.cash.isOpen()) throw new PosError('CONFLICTO', 'Abre la caja antes de vender.');
        if (draft.priceList === 'mayoreo' && !s.can('venta.mayoreo')) {
          throw s.denied('venta.mayoreo');
        }
        s.draft.save(draft, s.auth.current()?.id ?? '');
        return null;
      },
    },
    'draft.clear': { run: () => { s.draft.clear(); return null; } },

    'devices.status': { auth: 'publico', run: () => s.devices.status() },
    'devices.reportTestScan': { run: ({ code, avgGapMs }) => s.devices.reportTestScan(code, avgGapMs) },

    'updates.status': { auth: 'publico', run: () => s.updater.state() },
    'updates.installNow': { run: () => { s.updater.installNow(); return null; } },

    'backup.now': { permission: 'admin.configuracion', run: () => s.backup.now('manual') },
    'backup.list': { permission: 'admin.configuracion', run: () => s.backup.list() },

    'diag.nativeDialog': {
      auth: 'publico',
      devOnly: true,
      run: async () => {
        const win = getWindow();
        if (!win) return { response: -1 };
        const { response } = await showMessage(win, {
          type: 'info',
          title: 'Diálogo nativo de prueba',
          message: 'Diálogo nativo de prueba',
          detail: 'Al cerrarlo, el campo de texto debe aceptar escritura sin presionar Alt ni minimizar.',
          buttons: ['Cerrar'],
        });
        return { response };
      },
    },
    'diag.crashRenderer': {
      auth: 'publico',
      devOnly: true,
      run: () => {
        setTimeout(() => getWindow()?.webContents.forcefullyCrashRenderer(), 50);
        return null;
      },
    },
  };
}
