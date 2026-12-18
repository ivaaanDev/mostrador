// Límites de la configuración de la impresora (F1). El esquema que los exige está en `@pos/contracts` (`PrintConfig`).

export const PAPER_WIDTHS_MM = [58, 80] as const;
export type PaperWidthMm = (typeof PAPER_WIDTHS_MM)[number];

/** Encabezado: tres datos de una línea cada uno. Pie: un mensaje libre. */
export const PRINT_LIMITS = { storeName: 80, address: 120, phone: 40, footer: 200, footerLines: 6 } as const;
