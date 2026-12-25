// Opciones que se mandan a Electron para imprimir y para guardar el PDF de prueba. Funciones puras.
//
// Los drivers térmicos y el de PDF ignoran el tamaño de página personalizado (ver ADR-020), así que en modo «auto»
// NUNCA se manda `pageSize`: el tamaño lo decide el driver con sus Preferencias de impresión. El ticket ya va pegado
// arriba a la izquierda y dentro del ancho del rollo (`layout.ts`).

import type { PrintToPDFOptions, WebContentsPrintOptions } from 'electron';
import type { RenderedTicket } from './layout';

const MICRONS_PER_MM = 1000;
const MM_PER_INCH = 25.4;

/** `webContents.print`. En «auto»: márgenes del driver (`printableArea`) o ninguno, y nunca `pageSize`. */
export function webPrintOptions(ticket: RenderedTicket, deviceName: string): WebContentsPrintOptions {
  if (ticket.mode === 'exact') {
    return {
      silent: true, deviceName, margins: { marginType: 'none' },
      pageSize: { width: ticket.widthMm * MICRONS_PER_MM, height: Math.ceil(ticket.heightMm * MICRONS_PER_MM) },
    };
  }
  return { silent: true, deviceName, margins: { marginType: ticket.margins === 'none' ? 'none' : 'printableArea' } };
}

/**
 * `printToPDF`. Un PDF no tiene «área imprimible del driver»: en «auto» y márgenes «del driver» se dejan los de Chromium
 * (1 cm), que es lo que haría «Microsoft Print to PDF»; con «ninguno», cero. Nunca `pageSize` en «auto».
 */
export function pdfOptions(ticket: RenderedTicket): PrintToPDFOptions {
  if (ticket.mode === 'exact') {
    return {
      printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 },
      pageSize: { width: ticket.widthMm / MM_PER_INCH, height: ticket.heightMm / MM_PER_INCH },
    };
  }
  return ticket.margins === 'none'
    ? { printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } }
    : { printBackground: true };
}
