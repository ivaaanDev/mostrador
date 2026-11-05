// Ventana principal blindada. Cada bloque responde a un problema real de Koko's POS:
//   1. Campos que no aceptan escritura tras una operación  → la ventana recupera el foco del contenido.
//   2. Ctrl+R borra lo seleccionado                         → recarga bloqueada; el estado vive en main.
//   3. La app "se desconecta" y hay que reiniciarla         → recuperación automática si la ventana cae.

import { app, BrowserWindow, Menu, shell } from 'electron';
import { join } from 'node:path';
import type { Logger } from './log';

export interface WindowHooks {
  readonly log: Logger;
  /** Se llama cuando la ventana se cayó y se va a recargar sola. */
  readonly onCrash: (reason: string) => void;
  /** Se llama si la ventana se cae demasiadas veces seguidas: ya no se recarga. */
  readonly onCrashLoop: () => void;
}

const MAX_CRASHES = 3;
const CRASH_WINDOW_MS = 60_000;

export function createMainWindow(hooks: WindowHooks): BrowserWindow {
  const devUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined;

  const win = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#edf0ec',
    title: 'Mostrador',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });

  // Sin menú: sin aceleradores escondidos (recargar, zoom) y Alt ya no mueve el foco a una barra de menú.
  Menu.setApplicationMenu(null);
  win.setMenuBarVisibility(false);

  win.once('ready-to-show', () => {
    if (process.env['POS_NO_MAXIMIZE'] !== '1') win.maximize();
    win.show();
  });

  // (1) Cuando la ventana recupera el foco del sistema (tras un diálogo, Alt+Tab, una ventana de Windows
  // encima), el contenido también lo recupera. Sin esto el campo se ve seleccionado pero no recibe teclas.
  win.on('focus', () => {
    if (!win.webContents.isFocused()) win.webContents.focus();
  });

  // (2) Atajos del navegador que no tienen sentido en una caja.
  //   - Ctrl+R, Ctrl+Shift+R y zoom: bloqueados.
  //   - F5 y F10: nunca llegan a Chromium ni al menú de Windows; se reenvían a la ventana como evento
  //     `shortcut`, solo en keyDown y sin repetición. F10 se bloquea también en keyUp: Windows activa su
  //     menú al soltarla.
  //   - Alt sola: Windows activa el menú al soltarla, así que se bloquea el keyUp. Si Alt se usó con otra
  //     tecla (Alt+F4, Alt+Tab) no se toca.
  let altAlone = false;
  win.webContents.on('before-input-event', (event, input) => {
    const key = input.key.toLowerCase();
    const down = input.type === 'keyDown';

    if (key === 'alt') {
      if (down) altAlone = !input.isAutoRepeat || altAlone;
      else {
        if (altAlone) event.preventDefault();
        altAlone = false;
      }
      return;
    }
    if (down) altAlone = false;

    if (key === 'f5' || key === 'f10') {
      event.preventDefault();
      if (down && !input.isAutoRepeat) win.webContents.send('shortcut', { key: key === 'f5' ? 'F5' : 'F10' });
      return;
    }
    if (!down) return;

    const ctrl = input.control || input.meta;
    const reload = ctrl && key === 'r';
    const zoom = ctrl && ['+', '-', '=', '0'].includes(key);
    const devtools = ctrl && input.shift && key === 'i';
    if (reload || zoom) {
      event.preventDefault();
      return;
    }
    if (devtools) {
      event.preventDefault();
      if (!app.isPackaged) win.webContents.toggleDevTools();
    }
  });
  win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);

  // (3) Si el proceso de la ventana se cae, se recarga solo. La sesión y la venta en curso viven en main
  // y en SQLite, así que el cajero continúa donde estaba. Si se cae en bucle, se detiene y se avisa.
  const crashes: number[] = [];
  win.webContents.on('render-process-gone', (_event, details) => {
    hooks.log.error('[ventana] proceso caído', details);
    if (details.reason === 'clean-exit') return;
    const now = Date.now();
    crashes.push(now);
    while (crashes.length && now - (crashes[0] ?? now) > CRASH_WINDOW_MS) crashes.shift();
    if (crashes.length > MAX_CRASHES) {
      hooks.onCrashLoop();
      return;
    }
    hooks.onCrash(details.reason);
    setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, 300);
  });
  win.on('unresponsive', () => hooks.log.warn('[ventana] sin respuesta'));
  win.on('responsive', () => hooks.log.info('[ventana] respondió de nuevo'));

  // Navegación: la ventana solo muestra la app. Ligas externas se abren en el navegador del sistema.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url).catch(() => undefined);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const allowed = devUrl ? url.startsWith(devUrl) : url.startsWith('file://');
    if (!allowed) event.preventDefault();
  });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());

  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));

  return win;
}
