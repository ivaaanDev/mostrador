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

/**
 * Diálogo nativo para elegir un archivo de texto. Devuelve la ruta, o null si se cancela. Regresa el foco siempre.
 * En pruebas (con POS_DATA_DIR) POS_IMPORT_FILE salta el diálogo: Playwright no maneja los diálogos del sistema.
 */
export async function showOpenFile(win: BrowserWindow | null, options: { title: string; filters: Electron.FileFilter[] }): Promise<string | null> {
  const forced = process.env['POS_IMPORT_FILE'];
  if (forced && process.env['POS_DATA_DIR']) return forced;
  try {
    const picked = win
      ? await dialog.showOpenDialog(win, { ...options, properties: ['openFile'] })
      : await dialog.showOpenDialog({ ...options, properties: ['openFile'] });
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  } finally {
    if (win) restoreFocus(win);
  }
}

/**
 * Diálogo nativo para elegir una carpeta. Devuelve la ruta, o null si se cancela. Regresa el foco siempre.
 * En pruebas (con POS_DATA_DIR) POS_BACKUP_PICK salta el diálogo.
 */
export async function showOpenFolder(win: BrowserWindow | null, options: { title: string }): Promise<string | null> {
  const forced = process.env['POS_BACKUP_PICK'];
  if (forced && process.env['POS_DATA_DIR']) return forced;
  try {
    const picked = win
      ? await dialog.showOpenDialog(win, { ...options, properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog({ ...options, properties: ['openDirectory', 'createDirectory'] });
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  } finally {
    if (win) restoreFocus(win);
  }
}

/**
 * Diálogo nativo «Guardar como» para un PDF. Devuelve la ruta, o null si se cancela. Regresa el foco siempre.
 * En pruebas (con POS_DATA_DIR) POS_PDF_PATH salta el diálogo.
 */
export async function showSavePdf(win: BrowserWindow | null, options: { title: string; defaultPath: string }): Promise<string | null> {
  const forced = process.env['POS_PDF_PATH'];
  if (forced && process.env['POS_DATA_DIR']) return forced;
  const filters = [{ name: 'PDF', extensions: ['pdf'] }];
  try {
    const picked = win
      ? await dialog.showSaveDialog(win, { ...options, filters })
      : await dialog.showSaveDialog({ ...options, filters });
    return picked.canceled ? null : (picked.filePath ?? null);
  } finally {
    if (win) restoreFocus(win);
  }
}
