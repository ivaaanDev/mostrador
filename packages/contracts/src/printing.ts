// Configuración de la impresora de tickets (F1). Se guarda solo en esta caja: nunca va a la nube.
// El mismo esquema valida lo que manda la ventana al guardar y lo que main lee de la base.

import { z } from 'zod';
import { MARGIN_MODES, PAPER_MODES, PAPER_WIDTHS_MM, PRINT_LIMITS } from '@pos/core';

/** Un dato del encabezado: una sola línea (el ticket la parte si no cabe en el rollo). */
const oneLine = (max: number, label: string) => z.string().trim()
  .max(max, `${label}: hasta ${max} letras.`)
  .refine((value) => !/[\r\n]/.test(value), `${label}: va en una sola línea.`);

export const PrintConfig = z.object({
  /** Nombre de la impresora en el sistema; null = «Sin impresora». */
  deviceName: z.string().min(1).max(256).nullable(),
  paperWidthMm: z.literal([...PAPER_WIDTHS_MM], 'El ancho del rollo es de 58 u 80 mm.'),
  /** «auto» (por omisión): el driver decide el papel. Una config guardada antes de este campo se lee como «auto». */
  paperMode: z.enum(PAPER_MODES).default('auto'),
  /** Solo en «auto»: márgenes del driver (por omisión) o ninguno. */
  margins: z.enum(MARGIN_MODES).default('driver'),
  /** Apagado: cobrar nunca imprime, ni con F1. */
  printOnCharge: z.boolean(),
  header: z.object({
    storeName: oneLine(PRINT_LIMITS.storeName, 'Nombre de la tienda').refine((value) => value !== '', 'Escribe el nombre de la tienda.'),
    address: oneLine(PRINT_LIMITS.address, 'Dirección'),
    phone: oneLine(PRINT_LIMITS.phone, 'Teléfono'),
  }),
  footer: z.string().trim()
    .max(PRINT_LIMITS.footer, `El mensaje del pie es de hasta ${PRINT_LIMITS.footer} letras.`)
    .refine((value) => value.split('\n').length <= PRINT_LIMITS.footerLines, `El mensaje del pie es de hasta ${PRINT_LIMITS.footerLines} líneas.`),
});
export type PrintConfig = z.infer<typeof PrintConfig>;

export interface PrinterOption {
  /** Como la conoce el sistema; es lo que se guarda. */
  readonly name: string;
  readonly displayName: string;
}

/** Vista previa: el mismo HTML que se manda a la impresora. */
export interface PrintPreview {
  readonly html: string;
  readonly widthMm: number;
  readonly heightMm: number;
}

/** Resultado de «Guardar prueba como PDF»: la ruta, o null si se canceló el diálogo. */
export interface PdfSaved {
  readonly path: string | null;
}

/** Un ticket de venta que no se pudo imprimir al cobrar. La venta quedó cobrada. */
export interface PrintFailure {
  readonly saleId: string;
  readonly folio: number;
  readonly message: string;
}
