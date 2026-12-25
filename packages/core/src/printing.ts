// Límites de la configuración de la impresora (F1). El esquema que los exige está en `@pos/contracts` (`PrintConfig`).

export const PAPER_WIDTHS_MM = [58, 80] as const;
export type PaperWidthMm = (typeof PAPER_WIDTHS_MM)[number];

/** «auto»: el driver decide el papel (no se manda tamaño). «exact»: se manda el ancho del rollo y el alto del ticket. */
export const PAPER_MODES = ['auto', 'exact'] as const;
export type PaperMode = (typeof PAPER_MODES)[number];

/** Márgenes en modo automático: los que reporta el driver, o ninguno. */
export const MARGIN_MODES = ['driver', 'none'] as const;
export type MarginMode = (typeof MARGIN_MODES)[number];

/** Encabezado: tres datos de una línea cada uno. Pie: un mensaje libre. */
export const PRINT_LIMITS = { storeName: 80, address: 120, phone: 40, footer: 200, footerLines: 6 } as const;
