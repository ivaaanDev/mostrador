// Qué pantallas se muestran. RLS es quien protege los datos; esto solo esconde lo que no se puede usar.

import { can, type Permission } from '@pos/core';
import type { Profile } from './types';

export type ScreenId = 'hoy' | 'ventas' | 'corte' | 'comanda' | 'caja' | 'bitacora';

export const SCREEN_LABELS: Record<ScreenId, string> = {
  hoy: 'Hoy', ventas: 'Ventas', corte: 'Corte', comanda: 'Comanda', caja: 'Caja', bitacora: 'Bitácora',
};

const allowed = (profile: Profile, ...perms: Permission[]): boolean => perms.some((p) => can(profile, p));

/** Quien puede leer ventas en la nube (la misma regla que la política de `sales`). */
export const canSeeSales = (profile: Profile): boolean => allowed(profile, 'venta.verDelDia', 'reportes.ver', 'caja.corte');

export function visibleScreens(profile: Profile): ScreenId[] {
  const screens: ScreenId[] = ['hoy'];
  if (allowed(profile, 'venta.verDelDia')) screens.push('ventas');
  if (allowed(profile, 'caja.corte')) screens.push('corte');
  if (allowed(profile, 'venta.cobrar')) screens.push('comanda');
  if (allowed(profile, 'caja.entrada', 'caja.salida')) screens.push('caja');
  if (allowed(profile, 'reportes.bitacora')) screens.push('bitacora');
  return screens;
}

export const canSeeReports = (profile: Profile): boolean => can(profile, 'reportes.ver');
