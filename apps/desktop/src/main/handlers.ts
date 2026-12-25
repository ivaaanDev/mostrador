// Implementación de cada canal del contrato. Aquí no hay lógica de negocio pesada:
// se delega en los servicios. Si agregas un canal a @pos/contracts, TypeScript te obliga a implementarlo aquí.

import { app, type BrowserWindow } from 'electron';
import type { HandlerMap } from './ipc';
import type { AppServices } from './services';
import { showMessage, showOpenFile, showOpenFolder, showSavePdf } from './dialogs';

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

    'cash.entrada': { permission: 'caja.entrada', run: (input) => s.corte.entrada(input) },
    'cash.salida': { permission: 'caja.salida', run: (input) => s.corte.salida(input) },
    // El servicio redacta ganancia, departamentos y ventas sin costo si falta `reportes.ver`.
    'cash.cut': { permission: 'caja.corte', run: ({ countedCents }) => s.corte.cut(countedCents) },
    'cash.close': { permission: 'caja.corte', run: ({ countedCents, print }) => s.corte.close(countedCents, print) },
    'cash.printCut': { permission: 'caja.corte', run: () => s.corte.printCut() },
    'cash.history': { permission: 'caja.corte', run: ({ limit }) => s.corte.history(limit) },
    'cash.historyDetail': { permission: 'caja.corte', run: ({ sessionId }) => s.corte.historyDetail(sessionId) },
    'cash.reprint': { permission: 'caja.corte', run: ({ sessionId }) => s.corte.reprint(sessionId) },

    'users.list': { permission: 'admin.usuarios', run: () => s.users.list() },
    'users.create': { permission: 'admin.usuarios', run: (input) => s.users.create(input) },
    'users.update': { permission: 'admin.usuarios', run: (input) => s.users.update(input) },
    'users.setMobileAccess': { permission: 'admin.usuarios', run: ({ id, enabled, password }) => s.users.setMobileAccess(id, enabled, password) },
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

    // Inventario (D3). No exige caja abierta. El servicio revisa sesión y permiso por su cuenta.
    'inventory.add': { permission: 'inventario.ajustar', run: (input) => s.inventory.addStock(input) },
    'inventory.count': { permission: 'inventario.ajustar', run: (input) => s.inventory.countAdjust(input) },
    'inventory.low': { permission: 'inventario.ver', run: ({ departmentId }) => s.inventory.lowStock({ departmentId }) },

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

    // El servicio de tickets revisa permiso y caja abierta por su cuenta; el permiso del canal es la primera barrera.
    'ticket.get': {
      run: async () => {
        // Solo en pruebas (con POS_DATA_DIR): las e2e retrasan la respuesta para probar la pantalla «Cargando la venta…».
        const delay = process.env['POS_DATA_DIR'] ? (globalThis as { __posTicketGetDelayMs?: number }).__posTicketGetDelayMs : undefined;
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        return s.ticket.get();
      },
    },
    'ticket.addBarcode': { permission: 'venta.cobrar', run: ({ code, source, qty }) => s.ticket.addBarcode(code, source, qty) },
    'ticket.addProduct': { permission: 'venta.cobrar', run: (input) => s.ticket.addProduct(input) },
    'ticket.addCommon': { permission: 'venta.articuloComun', run: (input) => s.ticket.addCommon(input) },
    // Sumar es de venta; restar (delta −1) exige `venta.borrarRenglon`, y lo revisa el servicio.
    'ticket.setQuantity': { permission: 'venta.cobrar', run: ({ lineId, delta }) => s.ticket.setQuantity(lineId, delta) },
    'ticket.removeLine': { permission: 'venta.borrarRenglon', run: ({ lineId }) => s.ticket.removeLine(lineId) },
    'ticket.toggleWholesale': { permission: 'venta.mayoreo', run: ({ lineId }) => s.ticket.toggleWholesale(lineId) },
    'ticket.park': { permission: 'venta.cobrar', run: () => s.ticket.park() },
    'ticket.switch': { permission: 'venta.cobrar', run: ({ ticketId }) => s.ticket.switchTo(ticketId) },
    // Eliminar un ticket con renglones exige `venta.eliminarTicket`; uno vacío se descarta sin permiso (lo revisa el servicio).
    'ticket.delete': { permission: 'venta.cobrar', run: () => s.ticket.deleteActive() },

    // El servicio revisa sesión, permiso y caja abierta por su cuenta; main recalcula el total desde el ticket guardado.
    'sales.charge': { permission: 'venta.cobrar', run: (input) => s.sales.charge(input) },
    // Ventas del día (D2). El servicio revisa sesión y permiso por su cuenta; main calcula todos los importes del reembolso.
    'sales.list': { permission: 'venta.verDelDia', run: (input) => s.ventas.list(input) },
    'sales.detail': { permission: 'venta.verDelDia', run: ({ saleId }) => s.ventas.detail(saleId) },
    'sales.reprint': { permission: 'venta.verDelDia', run: ({ saleId }) => s.ventas.reprint(saleId) },
    'sales.reprintLast': { permission: 'venta.verDelDia', run: () => s.ventas.reprintLast() },
    'sales.return': { permission: 'venta.devolucion', run: (input) => s.ventas.devolver(input) },
    'sales.cancel': { permission: 'venta.cancelar', run: (input) => s.ventas.cancelar(input) },
    'bitacora.report': { permission: 'reportes.bitacora', run: ({ date, operatorId }) => s.bitacora.report(date, operatorId) },

    'devices.status': { auth: 'publico', run: () => s.devices.status() },
    'devices.reportTestScan': { run: ({ code, avgGapMs }) => s.devices.reportTestScan(code, avgGapMs) },

    'updates.status': { auth: 'publico', run: () => s.updater.state() },
    'updates.installNow': { run: () => { s.updater.installNow(); return null; } },
    'updates.chargeOpen': { run: ({ open }) => { s.updater.setChargeOpen(open); return null; } },

    'backup.status': { permission: 'admin.configuracion', run: () => s.backup.status() },
    'backup.now': { permission: 'admin.configuracion', run: async () => { await s.backup.now('manual'); return s.backup.status(); } },
    'backup.pickFolder': {
      permission: 'admin.configuracion',
      run: async () => {
        const folder = await showOpenFolder(getWindow(), { title: 'Elegir la carpeta de respaldos' });
        return folder ? s.backup.setFolder(folder) : s.backup.status();
      },
    },
    'backup.useDefaultFolder': { permission: 'admin.configuracion', run: () => s.backup.useDefaultFolder() },

    // Impresora (F1). La ventana manda la configuración y la intención de probar; nunca el contenido de un ticket.
    'printing.settings': { permission: 'admin.configuracion', run: () => s.printing.config() },
    'printing.printers': { permission: 'admin.configuracion', run: () => s.printing.printers() },
    'printing.save': { permission: 'admin.configuracion', run: (input) => s.printing.save(input) },
    'printing.preview': { permission: 'admin.configuracion', run: (input) => s.printing.preview(input) },
    'printing.test': { permission: 'admin.configuracion', run: () => s.printing.test() },
    'printing.savePdf': {
      permission: 'admin.configuracion',
      run: (input) => s.printing.savePdf(input, () => showSavePdf(getWindow(), { title: 'Guardar prueba como PDF', defaultPath: 'ticket-de-prueba.pdf' })),
    },

    // Las sesiones guardadas antes de la E3 no traen el código de tienda: se pide una vez al abrir la pestaña.
    'cloud.status': { permission: 'admin.configuracion', run: async () => { await s.mobile.ensureStoreCode(); return s.cloud.status(); } },
    'cloud.connect': { permission: 'admin.configuracion', run: ({ email, password, replace }) => s.cloud.connect(email, password, { replace: replace === true }) },
    'cloud.disconnect': { permission: 'admin.configuracion', run: () => s.cloud.disconnect() },
    // Solo conteos, sin datos de las ventas: la barra de estado la ve cualquier usuario con sesión.
    'cloud.sync': { run: () => s.sync.status() },
    'cloud.stuck': { permission: 'admin.configuracion', run: () => s.sync.stuck() },
    'cloud.mobilePending': { permission: 'admin.configuracion', run: () => s.mobile.pendingList() },
    'cloud.retryStuck': { permission: 'admin.configuracion', run: ({ ids }) => s.sync.retryStuck(ids) },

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
