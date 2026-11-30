import { PERMISSIONS, defaultCashierPermissions } from '@pos/core';
import { describe, expect, it } from 'vitest';
import { canSeeReports, canSeeSales, visibleScreens } from './permissions';
import type { Profile } from './types';

const store = { id: 's', name: 'Tienda', code: 'K7M4QX' };
const cashier = (permissions: string[]): Profile => ({ id: 'u', name: 'Rosa', role: 'cajero', permissions, store });
const admin: Profile = { id: 'a', name: 'Admin', role: 'admin', permissions: [], store };

describe('pantallas por permiso', () => {
  it('el admin ve todo', () => {
    expect(visibleScreens(admin)).toEqual(['hoy', 'ventas', 'corte', 'comanda', 'caja', 'bitacora']);
  });

  it('el cajero con los permisos por defecto no ve la bitácora (nunca) ni más de lo suyo', () => {
    const screens = visibleScreens(cashier(defaultCashierPermissions()));
    expect(screens).toContain('hoy');
    expect(screens).toContain('comanda'); // venta.cobrar es «siempre»
    expect(screens).not.toContain('bitacora');
    expect(PERMISSIONS['reportes.bitacora'].cajero).toBe('nunca');
  });

  it('un cajero sin nada configurado solo ve Hoy y Comanda', () => {
    expect(visibleScreens(cashier([]))).toEqual(['hoy', 'comanda']);
  });

  it.each([
    ['venta.verDelDia', 'ventas'],
    ['caja.corte', 'corte'],
    ['caja.entrada', 'caja'],
    ['caja.salida', 'caja'],
  ] as const)('%s enciende %s', (permission, screen) => {
    expect(visibleScreens(cashier([permission]))).toContain(screen);
    expect(visibleScreens(cashier([]))).not.toContain(screen);
  });

  it('un permiso "nunca" no se enciende aunque venga en la lista', () => {
    expect(visibleScreens(cashier(['reportes.bitacora']))).not.toContain('bitacora');
  });

  it('las cifras de ventas y los reportes siguen las mismas reglas', () => {
    expect(canSeeSales(cashier([]))).toBe(false);
    expect(canSeeSales(cashier(['caja.corte']))).toBe(true);
    expect(canSeeReports(cashier([]))).toBe(false);
    expect(canSeeReports(cashier(['reportes.ver']))).toBe(true);
    expect(canSeeReports(admin)).toBe(true);
  });
});
