import { app, dialog, session, type BrowserWindow } from 'electron';
import { buildHandlers } from './handlers';
import { openDatabase } from './db';
import { registerIpc } from './ipc';
import { initLog, log } from './log';
import { applyDataDirOverride, resolvePaths } from './paths';
import { createServices, type AppServices, type Emit } from './services';
import { createMainWindow } from './window';
import { showMessage } from './dialogs';

applyDataDirOverride();
app.setAppUserModelId('mx.aisoftware.mostrador');

// Una sola instancia: dos procesos pelearían por la base y por los periféricos.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  initLog();
  let mainWindow: BrowserWindow | null = null;
  let services: AppServices | null = null;

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on('window-all-closed', () => app.quit());

  app.on('before-quit', () => {
    services?.backup.stop();
  });

  app.on('child-process-gone', (_event, details) => log.warn('[app] proceso auxiliar caído', details));

  app.whenReady().then(() => {
    const paths = resolvePaths();
    log.info(`[app] v${app.getVersion()} datos en ${paths.data}`);

    // Sin permisos de navegador (cámara, micrófono, USB/HID/serial desde la ventana…).
    // El hardware lo maneja main.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.setDevicePermissionHandler(() => false);

    const opened = openDatabase(paths.database, paths.migrations, paths.backups);
    if (opened.integrity !== 'ok') log.error('[base] revisión de integridad falló', opened.integrity);
    if (opened.preMigrationBackup) log.info(`[base] respaldo antes de migrar: ${opened.preMigrationBackup}`);

    const emit: Emit = (event, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(event, payload);
    };
    const s = createServices({ db: opened.db, sqlite: opened.sqlite, backupsDir: paths.backups, log, emit });
    services = s;

    registerIpc(buildHandlers(s, () => mainWindow), {
      log,
      isPackaged: app.isPackaged,
      isTrustedSender: (event) =>
        mainWindow !== null && event.sender === mainWindow.webContents && event.senderFrame === event.sender.mainFrame,
      currentOperator: () => s.auth.current(),
      onDenied: (channel, permission, operator) =>
        s.audit({ action: 'permiso.denegado', operatorId: operator?.id ?? null, data: { canal: channel, permiso: permission } }),
    });

    mainWindow = createMainWindow({
      log,
      onCrash: (reason) => {
        // La ventana nueva lo lee al arrancar; se apaga solo para no repetir el aviso en recargas futuras.
        s.flags.recoveredFromCrash = true;
        setTimeout(() => { s.flags.recoveredFromCrash = false; }, 15_000);
        s.audit({ action: 'app.ventana_recuperada', operatorId: s.auth.current()?.id ?? null, data: { motivo: reason } });
      },
      onCrashLoop: () => {
        s.audit({ action: 'app.ventana_caida_repetida', operatorId: s.auth.current()?.id ?? null });
        const win = mainWindow;
        if (!win) return;
        void showMessage(win, {
          type: 'error',
          title: 'Mostrador',
          message: 'La pantalla se cerró varias veces seguidas.',
          detail: 'Tus ventas están guardadas. Cierra la app y vuelve a abrirla. Si se repite, llama a soporte.',
          buttons: ['Cerrar la app'],
        }).then(() => app.quit());
      },
    });
    mainWindow.on('closed', () => { mainWindow = null; });

    s.updater.start();
    s.backup.schedule(6);
  }).catch((err: unknown) => {
    log.error('[app] no se pudo iniciar', err);
    dialog.showErrorBox(
      'Mostrador',
      'No se pudo iniciar la app. Tus datos no se modificaron. Llama a soporte y comparte el archivo de log.',
    );
    app.exit(1);
  });
}
