// Textos cortos para las pantallas.

import { formatMXN } from '@pos/core';

export const money = formatMXN;

/** Piezas o gramos → «3 pz» / «1.250 kg». */
export const qtyLabel = (unit: 'pieza' | 'granel', qty: number): string => (unit === 'granel' ? `${(qty / 1000).toFixed(3)} kg` : `${qty} pz`);

const TZ = 'America/Mexico_City';
const timeFmt = new Intl.DateTimeFormat('es-MX', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const dateTimeFmt = new Intl.DateTimeFormat('es-MX', { timeZone: TZ, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

export const timeLabel = (iso: string): string => timeFmt.format(new Date(iso));
export const dateTimeLabel = (iso: string): string => dateTimeFmt.format(new Date(iso));

/** «2026-11-25» → «25 nov 2026». */
export function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  return new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** «2026-11-25» → «2026-11-24». */
export function shiftDay(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days));
  return t.toISOString().slice(0, 10);
}
