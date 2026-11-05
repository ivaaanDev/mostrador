// Implementación de cada canal del contrato. Aquí no hay lógica de negocio pesada:
// se delega en los servicios. Si agregas un canal a @pos/contracts, TypeScript te obliga a implementarlo aquí.

import { app, type BrowserWindow } from 'electron';
import type { HandlerMap } from './ipc';
import type { AppServices } from './services';
import { showMessage } from './dialogs';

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
    'auth.login': { auth: 'publico', run: ({ operatorId, pin }) => s.auth.login(operatorId, pin) },
    'auth.current': { auth: 'publico', run: () => s.auth.current() },
    'auth.logout': { run: () => { s.auth.logout(); return null; } },

    'draft.get': { run: () => s.draft.get() },
    'draft.save': {
      permission: 'venta.cobrar',
      run: (draft) => {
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
