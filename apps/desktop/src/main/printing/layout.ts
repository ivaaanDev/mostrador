// Armado del ticket en columnas de ancho fijo. Funciones puras, sin Electron.
//
// El ticket va SIEMPRE pegado arriba a la izquierda y nunca más ancho que el rollo: los drivers térmicos (y el de PDF)
// ignoran el tamaño de página personalizado, así que no se puede centrar nada en una página que no sabemos cuánto mide.
//
// Cada línea del ticket es UNA línea de papel: el texto largo se parte o se recorta aquí, nunca en el CSS. Por eso el
// alto del papel se calcula contando líneas, sin medir nada en la ventana oculta (que corre sin JavaScript).
//
// La letra es Courier New en negrita (siempre está en Windows): cada carácter mide 0.6 de la letra, así que con 2.5 mm
// son 1.5 mm por columna. 32 columnas = 48 mm imprimibles (rollo de 58) y 48 columnas = 72 mm (rollo de 80).

import { DEFAULT_TZ, type MarginMode, type PaperMode, type PaperWidthMm } from '@pos/core';

export interface Paper {
  readonly widthMm: PaperWidthMm;
  readonly printableMm: number;
  readonly columns: number;
}

export const PAPERS: Readonly<Record<PaperWidthMm, Paper>> = {
  58: { widthMm: 58, printableMm: 48, columns: 32 },
  80: { widthMm: 80, printableMm: 72, columns: 48 },
};

export const FONT_MM = 2.5;
export const LINE_MM = 3.5;
export const TOP_MM = 2;
/** Papel en blanco al final, para poder cortar sin llevarse la última línea. */
export const BOTTOM_MM = 8;

/** Lo que se manda a la impresora (o a la vista previa). */
export interface RenderedTicket {
  readonly html: string;
  readonly widthMm: PaperWidthMm;
  readonly heightMm: number;
  /** «auto»: no se manda tamaño de papel (lo decide el driver). «exact»: se manda `widthMm` × `heightMm`. */
  readonly mode: PaperMode;
  /** Solo cuenta en «auto». */
  readonly margins: MarginMode;
}

export interface PaperSetup {
  readonly paperMode: PaperMode;
  readonly margins: MarginMode;
}

/** Texto de una sola línea: sin saltos, tabuladores ni caracteres de control. */
export const cleanText = (text: string): string =>
  text.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();

const size = (text: string): number => [...text].length;

/** Recorta a `columns` caracteres; lo recortado termina en «…». Conserva los espacios con que se alinean las columnas. */
function truncate(text: string, columns: number): string {
  const chars = [...text];
  return chars.length <= columns ? text : `${chars.slice(0, Math.max(0, columns - 1)).join('').trimEnd()}…`;
}

/** Un texto de la base (descripción, nombre) en una línea de hasta `columns` caracteres. */
export const clip = (text: string, columns: number): string => truncate(cleanText(text), columns);

/** Parte un texto en líneas de hasta `columns` caracteres, por palabras. Respeta los saltos de línea del texto. */
export function wrap(text: string, columns: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    let line = '';
    for (const word of cleanText(paragraph).split(' ')) {
      const chars = [...word];
      if (line !== '' && size(line) + 1 + chars.length > columns) { out.push(line); line = ''; }
      while (chars.length > columns) out.push(chars.splice(0, columns).join('')); // una palabra más larga que el rollo
      const rest = chars.join('');
      line = line === '' ? rest : `${line} ${rest}`;
    }
    out.push(line);
  }
  return out;
}

export const center = (text: string, columns: number): string => `${' '.repeat(Math.max(0, Math.floor((columns - size(text)) / 2)))}${text}`;

export const centered = (text: string, columns: number): string[] => (text.trim() === '' ? [] : wrap(text.trim(), columns).map((l) => center(l, columns)));

export const separator = (columns: number): string => '-'.repeat(columns);

/** «izquierda ….. derecha» en una línea. La izquierda (ya limpia) se recorta; la derecha (un importe) nunca. */
export function row(left: string, right: string, columns: number): string {
  const label = truncate(left, Math.max(0, columns - size(right) - 1));
  return `${label}${' '.repeat(Math.max(1, columns - size(label) - size(right)))}${right}`;
}

/** Como `row`, pero la etiqueta no se recorta: si no cabe, el importe baja a la línea siguiente. */
export function pair(label: string, value: string, columns: number): string[] {
  if (size(label) + 1 + size(value) <= columns) return [row(label, value, columns)];
  return [...wrap(label, columns), value.padStart(columns)];
}

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

/** Alto del papel: líneas × alto de línea + márgenes. Nunca menor que el ancho, o algunos drivers giran la hoja. */
export const ticketHeightMm = (lineCount: number, paper: Paper): number =>
  Math.max(paper.widthMm, TOP_MM + lineCount * LINE_MM + BOTTOM_MM);

/** El documento completo. TODO el texto se escapa aquí, en un solo lugar. Sin scripts, imágenes ni nada externo. */
export function renderLines(lines: readonly string[], paper: Paper, setup: PaperSetup): RenderedTicket {
  const heightMm = ticketHeightMm(lines.length, paper);
  const exact = setup.paperMode === 'exact';
  const body = lines.map((line) => `<div>${escapeHtml(line)}</div>`).join('\n');
  const html = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Ticket</title>
<style>
${exact ? `@page { size: ${paper.widthMm}mm ${heightMm}mm; margin: 0; }\n` : ''}html, body { margin: 0; padding: 0; background: #fff; color: #000; }
main { width: ${paper.printableMm}mm; margin: 0; padding: ${TOP_MM}mm 0 0 0; font: 700 ${FONT_MM}mm/${LINE_MM}mm 'Courier New', 'Liberation Mono', monospace; }
div { height: ${LINE_MM}mm; overflow: hidden; white-space: pre; }
</style>
</head>
<body><main>
${body}
</main></body>
</html>
`;
  return { html, widthMm: paper.widthMm, heightMm, mode: setup.paperMode, margins: setup.margins };
}

const stamp = new Intl.DateTimeFormat('es-MX', {
  timeZone: DEFAULT_TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** «24/11/2026 18:05», en la hora de la tienda. */
export function dateTimeText(iso: string): string {
  const p = Object.fromEntries(stamp.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p['day']}/${p['month']}/${p['year']} ${p['hour']}:${p['minute']}`;
}
