import { app, dialog, session, type BrowserWindow, type MessageBoxOptions } from 'electron';
import { buildHandlers } from './handlers';
import { MigrationFailedError, openDatabase, type OpenedDatabase } from './db';
import { ElectronPrintDriver } from './devices/electron-print-driver';
import { FakePrintDriver, shouldUseFakePrinter } from './devices/fake-print-driver';
import type { PrintDriver } from './devices/print-driver';
import { registerIpc } from './ipc';
import { initLog, log } from './log';
import { applyDataDirOverride, resolvePaths } from './paths';
import { createServices, type AppServices, type Emit } from './services';
import { cloudApi, commandsTransport, electronVault, mobileTransport, monitorUrl, syncTransport } from './cloud-config';
import { createMainWindow } from './window';
import { showMessage } from './dialogs';

function migrationFailedBox(err: MigrationFailedError, logPath: string): MessageBoxOptions {
  const rutas = [
    err.backup ? `Respaldo: ${err.backup}` : null,
    err.failedCopy ? `Base que falló: ${err.failedCopy}` : null,
    `Registro: ${logPath}`,
  ].filter((x): x is string => x !== null);
  let message: string;
  let advice: string;
  if (err.restored) {
    message = 'No se pudo actualizar la base de datos. Tus datos están a salvo: se restauró el respaldo.';
    advice = 'Reinstala la versión anterior y llama a soporte.';
  } else if (err.backup === null) {
    message = 'No se pudo preparar la base de datos. No se perdió ningún dato porque estaba vacía.';
    advice = 'Reinstala la versión anterior y llama a soporte.';
  } else {
    message = 'No se pudo actualizar la base de datos ni restaurar el respaldo automáticamente.';
    advice = 'No borres nada; llama a soporte.';
  }
  return { type: 'error', title: 'Mostrador', message, detail: [advice, ...rutas].join('\n\n'), buttons: ['Cerrar la app'] };
}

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
    services?.updater.stop();
    services?.commands.stop();
    services?.sync.stop();
  });

  app.on('child-process-gone', (_event, details) => log.warn('[app] proceso auxiliar caído', details));

  app.whenReady().then(async () => {
    const paths = resolvePaths();
    log.info(`[app] v${app.getVersion()} datos en ${paths.data}`);

    // Sin permisos de navegador (cámara, micrófono, USB/HID/serial desde la ventana…).
    // El hardware lo maneja main.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.setDevicePermissionHandler(() => false);

    let opened: OpenedDatabase;
    try {
      opened = openDatabase(paths.database, paths.migrations, paths.backups);
    } catch (err) {
      if (!(err instanceof MigrationFailedError)) throw err;
      log.error('[base] falló la migración', err);
      await showMessage(null, migrationFailedBox(err, log.transports.file.getFile().path));
      app.exit(1);
      return;
    }
    if (opened.integrity !== 'ok') log.error('[base] revisión de integridad falló', opened.integrity);
    if (opened.preMigrationBackup) log.info(`[base] respaldo antes de migrar: ${opened.preMigrationBackup}`);

    const emit: Emit = (event, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(event, payload);
    };
    const printDriver = (): PrintDriver => {
      if (!shouldUseFakePrinter({ isPackaged: app.isPackaged, env: process.env })) return new ElectronPrintDriver(() => mainWindow?.webContents ?? null);
      const fake = new FakePrintDriver({ isPackaged: app.isPackaged });
      (globalThis as { __posPrinter?: FakePrintDriver }).__posPrinter = fake; // las e2e leen aquí los trabajos
      return fake;
    };
    const s = createServices({ printDriver: printDriver(), db: opened.db, sqlite: opened.sqlite, backupsDir: paths.backups, backupExternalDir: paths.externalBackups, dataDir: paths.data, log, emit, cloud: { api: cloudApi(), vault: electronVault(), transport: syncTransport(), mobileTransport: mobileTransport(), commandsTransport: commandsTransport(), monitorUrl: monitorUrl() } });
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
    // Una ventana nueva o recargada no tiene el cobro abierto, aunque la anterior no alcanzara a avisar.
    mainWindow.webContents.on('did-start-loading', () => s.updater.setChargeOpen(false));

    s.updater.start();
    s.backup.scheduleDaily();
    s.sync.start();
    s.commands.start();
  }).catch((err: unknown) => {
    log.error('[app] no se pudo iniciar', err);
    dialog.showErrorBox(
      'Mostrador',
      'No se pudo iniciar la app. Tus datos no se modificaron. Llama a soporte y comparte el archivo de log.',
    );
    app.exit(1);
  });
}
