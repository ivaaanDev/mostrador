// Estado de la caja según su último latido (`devices.last_seen_at`, hora del servidor).

import type { DeviceRow } from './types';

/** Pasado este tiempo sin latido, la caja se considera sin conexión (la caja late cada 60 s). */
export const DEVICE_STALE_MS = 2 * 60_000;

export interface CashLink {
  readonly connected: boolean;
  /** Minutos sin latido; `null` si la caja nunca ha latido. */
  readonly minutes: number | null;
  readonly label: string;
}

/** El latido más reciente de todos los equipos. */
export function latestHeartbeat(devices: readonly DeviceRow[]): string | null {
  let best: number | null = null;
  for (const d of devices) {
    if (!d.last_seen_at) continue;
    const t = Date.parse(d.last_seen_at);
    if (Number.isFinite(t) && (best === null || t > best)) best = t;
  }
  return best === null ? null : new Date(best).toISOString();
}

export function cashLinkStatus(lastSeenAt: string | null, now: number): CashLink {
  const t = lastSeenAt === null ? NaN : Date.parse(lastSeenAt);
  if (!Number.isFinite(t)) return { connected: false, minutes: null, label: 'Caja sin conexión' };
  const elapsed = Math.max(0, now - t);
  if (elapsed <= DEVICE_STALE_MS) return { connected: true, minutes: Math.floor(elapsed / 60_000), label: 'Caja conectada' };
  const minutes = Math.floor(elapsed / 60_000);
  return { connected: false, minutes, label: `Caja sin conexión desde hace ${durationLabel(minutes)}` };
}

/** «45 min», «3 h», «2 días». */
export function durationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h`;
  const days = Math.floor(minutes / (60 * 24));
  return days === 1 ? '1 día' : `${days} días`;
}

/** ¿Hay que avisar antes de mandar un comando? Más de 2 minutos sin latido, o nunca. */
export const shouldWarnBeforeSend = (lastSeenAt: string | null, now: number): boolean => !cashLinkStatus(lastSeenAt, now).connected;

export const NO_CASH_WARNING = 'La caja no está conectada; se aplicará cuando vuelva.';
