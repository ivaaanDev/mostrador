// Fecha de negocio: el instante se guarda en UTC y aparte la fecha local de la tienda.
// Los reportes de "hoy" se filtran por fecha de negocio, nunca por el día UTC.

export const DEFAULT_TZ = 'America/Mexico_City';

const formatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    formatters.set(tz, f);
  }
  return f;
}

/** 'YYYY-MM-DD' en la zona de la tienda. */
export const businessDate = (at: Date = new Date(), tz: string = DEFAULT_TZ): string => dateFormatter(tz).format(at);
