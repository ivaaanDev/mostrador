// Respaldos automáticos: cuándo toca uno.
import { businessDate } from './dates';

/** Cuántos respaldos se conservan en cada carpeta. */
export const BACKUP_KEEP = 30;

/**
 * Toca un respaldo automático si todavía no hay uno del día de negocio de hoy (America/Mexico_City).
 * `lastAt` es la hora ISO del último respaldo, o `null` si nunca hubo.
 */
export function backupDue(lastAt: string | null, now: Date = new Date()): boolean {
  if (!lastAt) return true;
  const last = new Date(lastAt);
  if (Number.isNaN(last.getTime())) return true;
  return businessDate(last) !== businessDate(now);
}
