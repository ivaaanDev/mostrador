import { describe, expect, it } from 'vitest';
import { REGISTER_TYPE, workboxConfig } from './pwa.config';

describe('service worker', () => {
  it('no guarda respuestas de Supabase: no hay runtimeCaching', () => {
    expect(Object.keys(workboxConfig)).not.toContain('runtimeCaching');
    expect(JSON.stringify(workboxConfig)).not.toMatch(/supabase|runtimeCaching|NetworkFirst|StaleWhileRevalidate|CacheFirst/iu);
  });

  it('solo precachea archivos de la app (estáticos), nunca datos', () => {
    for (const pattern of workboxConfig.globPatterns) {
      expect(pattern).toMatch(/^\*\*\/\*\.\{[a-z0-9,]+\}$/u);
      expect(pattern).not.toMatch(/json(?!,)|api|rest/u);
    }
  });

  it('las rutas de la API de Supabase no caen en el index.html del service worker', () => {
    const denied = (path: string) => workboxConfig.navigateFallbackDenylist.some((re) => re.test(path));
    for (const p of ['/rest/v1/sales', '/auth/v1/token', '/realtime/v1/websocket', '/functions/v1/sync-user']) expect(denied(p)).toBe(true);
    expect(denied('/')).toBe(false);
  });

  it('una versión nueva pide aviso en lugar de recargar sola, y limpia lo viejo', () => {
    expect(REGISTER_TYPE).toBe('prompt');
    expect(workboxConfig.cleanupOutdatedCaches).toBe(true);
  });
});
