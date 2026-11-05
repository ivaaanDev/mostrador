// Único lugar donde se permite un diálogo nativo. ESLint prohíbe dialog.showMessageBox en otros archivos.
// En Windows, al cerrar un diálogo nativo la ventana puede quedar sin foco de teclado aunque se vea
// al frente (campos que se seleccionan en gris y no aceptan escritura). Aquí se devuelve el foco siempre.

import { dialog, type BrowserWindow, type MessageBoxOptions, type MessageBoxReturnValue } from 'electron';

export function restoreFocus(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  win.webContents.focus();
}

/** Sin ventana (arranque fallido) el aviso sale suelto y no hay foco que devolver. */
export async function showMessage(win: BrowserWindow | null, options: MessageBoxOptions): Promise<MessageBoxReturnValue> {
  if (!win) {
    // eslint-disable-next-line no-restricted-properties -- este es el envoltorio permitido
    return dialog.showMessageBox(options);
  }
  try {
    // eslint-disable-next-line no-restricted-properties -- este es el envoltorio permitido
    return await dialog.showMessageBox(win, options);
  } finally {
    restoreFocus(win);
  }
}
