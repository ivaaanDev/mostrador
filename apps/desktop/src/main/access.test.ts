import { describe, expect, it } from 'vitest';
import type { CurrentOperator } from '@pos/contracts';
import { checkAccess } from './access';

const op = (patch: Partial<CurrentOperator> = {}): CurrentOperator => ({
  id: 'u1', name: 'Rosa', role: 'cajero', permissions: [], mustChangePassword: false, ...patch,
});

describe('acceso a los canales', () => {
  it('sin sesión, un canal normal responde SIN_SESION y uno público pasa', () => {
    expect(checkAccess({}, null)).toMatchObject({ ok: false, code: 'SIN_SESION' });
    expect(checkAccess({ auth: 'publico' }, null)).toEqual({ ok: true });
  });

  it('con la contraseña pendiente, main rechaza cualquier canal con sesión menos cambiar contraseña y cerrar sesión', () => {
    const must = op({ mustChangePassword: true });
    for (const spec of [{}, { permission: 'venta.cobrar' as const }, { permission: 'admin.usuarios' as const }, { auth: 'sesion' as const }]) {
      expect(checkAccess(spec, must)).toMatchObject({ ok: false, code: 'DEBE_CAMBIAR_CONTRASENA' });
    }
    expect(checkAccess({ allowWhileMustChange: true }, must)).toEqual({ ok: true });
  });

  it('los canales públicos siguen respondiendo aunque haya que cambiar la contraseña', () => {
    expect(checkAccess({ auth: 'publico' }, op({ mustChangePassword: true }))).toEqual({ ok: true });
  });

  it('con la contraseña pendiente ni un admin entra a usuarios', () => {
    const admin = op({ role: 'admin', mustChangePassword: true });
    expect(checkAccess({ permission: 'admin.usuarios' }, admin)).toMatchObject({ ok: false, code: 'DEBE_CAMBIAR_CONTRASENA' });
  });

  it('el permiso lo decide el catálogo: un cajero no entra a usuarios ni a inventario', () => {
    const cajero = op({ permissions: ['admin.usuarios', 'inventario.ver'] });
    expect(checkAccess({ permission: 'admin.usuarios' }, cajero)).toMatchObject({ ok: false, code: 'SIN_PERMISO', denied: 'admin.usuarios' });
    expect(checkAccess({ permission: 'inventario.ver' }, cajero)).toMatchObject({ ok: false, code: 'SIN_PERMISO' });
    expect(checkAccess({ permission: 'admin.usuarios' }, op({ role: 'admin' }))).toEqual({ ok: true });
  });
});

describe('catálogo: quién puede qué', () => {
  const cajero = op({ permissions: ['venta.mayoreo'] });
  const conVer = op({ permissions: [] });
  const specs = {
    buscar: { permission: 'venta.cobrar' as const },
    ver: { permission: 'inventario.ver' as const },
    editar: { permission: 'inventario.editar' as const },
  };

  it('el cajero busca y escanea, pero no ve la ficha ni la lista de departamentos ni edita', () => {
    expect(checkAccess(specs.buscar, cajero)).toEqual({ ok: true });
    expect(checkAccess(specs.ver, cajero)).toMatchObject({ ok: false, code: 'SIN_PERMISO', denied: 'inventario.ver' });
    expect(checkAccess(specs.editar, cajero)).toMatchObject({ ok: false, code: 'SIN_PERMISO', denied: 'inventario.editar' });
  });

  it('ni dándole los permisos de inventario a mano un cajero entra: son «nunca»', () => {
    const tramposo = op({ permissions: ['inventario.ver', 'inventario.editar'] });
    expect(checkAccess(specs.ver, tramposo)).toMatchObject({ ok: false, code: 'SIN_PERMISO' });
    expect(checkAccess(specs.editar, tramposo)).toMatchObject({ ok: false, code: 'SIN_PERMISO' });
    expect(checkAccess(specs.buscar, conVer)).toEqual({ ok: true });
  });

  it('el admin puede todo', () => {
    const admin = op({ role: 'admin' });
    for (const spec of Object.values(specs)) expect(checkAccess(spec, admin)).toEqual({ ok: true });
  });
});

describe('impresora', () => {
  it('configurarla pide admin.configuracion: ningún cajero entra, ni dándole el permiso a mano', () => {
    const spec = { permission: 'admin.configuracion' as const };
    expect(checkAccess(spec, op({ permissions: ['admin.configuracion'] }))).toMatchObject({ ok: false, code: 'SIN_PERMISO', denied: 'admin.configuracion' });
    expect(checkAccess(spec, op({ role: 'admin' }))).toEqual({ ok: true });
  });
});
