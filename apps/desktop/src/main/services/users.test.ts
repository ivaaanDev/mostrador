import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CurrentOperator } from '@pos/contracts';
import { operators, outbox } from '../db/schema';
import { AuthService, toCurrentOperator } from './auth';
import { verifyPassword } from './password';
import { openTestDb, seedOperator, type TestDb } from './test-db';
import { UsersService, type SessionView } from './users';

let t: TestDb;
let events: Array<CurrentOperator | null>;
const row = (id: string) => t.db.select().from(operators).where(eq(operators.id, id)).get()!;

/** Sesión de mentira: el servicio solo necesita saber quién actúa. */
const actingAs = (id: string): SessionView => ({
  current: () => toCurrentOperator(row(id)),
  refresh: () => events.push(toCurrentOperator(row(id))),
});

beforeEach(() => {
  t = openTestDb();
  events = [];
});
afterEach(() => t.cleanup());

describe('alta', () => {
  it('crea un cajero con los permisos por omisión, contraseña temporal y sin celular', async () => {
    const admin = await seedOperator(t.db, { role: 'admin' });
    const users = new UsersService(t.db, t.audit, actingAs(admin.id));
    const rosa = await users.create({ name: '  Rosa  ', role: 'cajero', password: 'clave-de-rosa' });

    expect(rosa).toMatchObject({ name: 'Rosa', role: 'cajero', active: true, mobileAccess: false, mustChangePassword: true, lockedUntil: null });
    expect(rosa.permissions).toEqual(expect.arrayContaining(['venta.mayoreo', 'caja.corte']));
    expect(rosa.permissions).not.toContain('caja.salida');
    expect(await verifyPassword('clave-de-rosa', row(rosa.id).passwordHash)).toBe(true);
  });

  it('un cajero nunca recibe permisos de inventario ni de administración, aunque se los pidan', async () => {
    const admin = await seedOperator(t.db, { role: 'admin' });
    const users = new UsersService(t.db, t.audit, actingAs(admin.id));
    const rosa = await users.create({
      name: 'Rosa', role: 'cajero', password: 'clave-de-rosa',
      permissions: ['inventario.ver', 'inventario.editar', 'admin.usuarios', 'reportes.bitacora', 'caja.salida', 'inventada'],
    });
    expect(rosa.permissions).toEqual(['caja.salida']);
    expect(row(rosa.id).permissions).toEqual(['caja.salida']);
  });

  it('no deja repetir el nombre, sin importar mayúsculas ni espacios, ni siquiera el de un usuario dado de baja', async () => {
    const admin = await seedOperator(t.db, { role: 'admin', name: 'Dueña' });
    await seedOperator(t.db, { name: 'Rosa', active: false });
    const users = new UsersService(t.db, t.audit, actingAs(admin.id));
    await expect(users.create({ name: ' rosa ', role: 'cajero', password: 'clave-larga' })).rejects.toMatchObject({ code: 'CONFLICTO' });
    await expect(users.create({ name: 'DUEÑA', role: 'cajero', password: 'clave-larga' })).rejects.toMatchObject({ code: 'CONFLICTO' });
  });

  it('el alta nunca da acceso desde el celular: eso pasa por setMobileAccess (con contraseña y nube)', async () => {
    const admin = await seedOperator(t.db, { role: 'admin' });
    const users = new UsersService(t.db, t.audit, actingAs(admin.id));
    const rosa = await users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    expect(rosa).toMatchObject({ mobileAccess: false, mobileLinked: false, mobilePending: false });
    expect(row(rosa.id).mobileAccess).toBe(false);
    // Sin el servicio del celular (versión sin nube) no hay forma de activarlo.
    await expect(users.setMobileAccess(rosa.id, true, 'clave-larga-123')).rejects.toMatchObject({ code: 'VALIDACION' });
    expect(row(rosa.id).mobileAccess).toBe(false);
  });

  it('sin sesión no se puede crear nada', async () => {
    const users = new UsersService(t.db, t.audit, { current: () => null, refresh: () => undefined });
    await expect(users.create({ name: 'Rosa', role: 'cajero', password: 'clave-larga' })).rejects.toMatchObject({ code: 'SIN_SESION' });
  });
});

describe('la tienda no se queda sin administrador', () => {
  it('el único admin no puede desactivarse ni cambiarse el rol a sí mismo', async () => {
    const admin = await seedOperator(t.db, { role: 'admin' });
    const users = new UsersService(t.db, t.audit, actingAs(admin.id));
    expect(() => users.setActive(admin.id, false)).toThrowError(/propio usuario/);
    expect(() => users.update({ id: admin.id, role: 'cajero' })).toThrowError(/propio rol/);
    expect(row(admin.id)).toMatchObject({ active: true, role: 'admin' });
  });

  it('aunque otro usuario lo intente, el último admin activo no se puede desactivar ni pasar a cajero', async () => {
    const admin = await seedOperator(t.db, { role: 'admin' });
    const otro = await seedOperator(t.db, { role: 'cajero' });
    const users = new UsersService(t.db, t.audit, actingAs(otro.id)); // quien actúa no es el admin
    expect(() => users.setActive(admin.id, false)).toThrowError(/sin un administrador activo/);
    expect(() => users.update({ id: admin.id, role: 'cajero' })).toThrowError(/sin un administrador activo/);
    expect(row(admin.id)).toMatchObject({ active: true, role: 'admin' });
  });

  it('un admin desactivado no cuenta: si el otro admin está de baja, el único activo queda protegido', async () => {
    const a = await seedOperator(t.db, { role: 'admin' });
    await seedOperator(t.db, { role: 'admin', active: false });
    const otro = await seedOperator(t.db, { role: 'cajero' });
    const users = new UsersService(t.db, t.audit, actingAs(otro.id));
    expect(() => users.setActive(a.id, false)).toThrowError(/sin un administrador activo/);
  });

  it('con dos admins activos, uno sí puede dar de baja o bajar de rol al otro', async () => {
    const a = await seedOperator(t.db, { role: 'admin', name: 'A' });
    const b = await seedOperator(t.db, { role: 'admin', name: 'B' });
    const c = await seedOperator(t.db, { role: 'admin', name: 'C' });
    const users = new UsersService(t.db, t.audit, actingAs(a.id));
    expect(users.setActive(b.id, false).active).toBe(false);
    expect(users.update({ id: c.id, role: 'cajero' }).role).toBe('cajero');
    // ya solo queda A activo como admin
    const nuevo = await seedOperator(t.db, { role: 'cajero', name: 'D' });
    expect(() => users.update({ id: a.id, role: 'cajero' })).toThrow();
    expect(() => new UsersService(t.db, t.audit, actingAs(nuevo.id)).setActive(a.id, false)).toThrowError(/sin un administrador activo/);
  });

  it('desactivar a un cajero y volver a activarlo funciona; nunca se borra', async () => {
    const admin = await seedOperator(t.db, { role: 'admin' });
    const rosa = await seedOperator(t.db, { name: 'Rosa' });
    const users = new UsersService(t.db, t.audit, actingAs(admin.id));
    expect(users.setActive(rosa.id, false).active).toBe(false);
    expect(users.list().map((u) => u.id)).toContain(rosa.id);
    expect(users.setActive(rosa.id, true).active).toBe(true);
  });
});

describe('edición y contraseña', () => {
  it('pasar de admin a cajero sin permisos explícitos le da los de omisión; pasar a admin los limpia', async () => {
    const a = await seedOperator(t.db, { role: 'admin', name: 'A' });
    const b = await seedOperator(t.db, { role: 'admin', name: 'B' });
    const users = new UsersService(t.db, t.audit, actingAs(a.id));
    expect(users.update({ id: b.id, role: 'cajero' }).permissions).toContain('venta.mayoreo');
    expect(users.update({ id: b.id, role: 'admin' }).permissions).toEqual([]);
  });

  it('la contraseña que el admin le pone a otro es temporal; la propia no', async () => {
    const admin = await seedOperator(t.db, { role: 'admin' });
    const rosa = await seedOperator(t.db, { name: 'Rosa' });
    const users = new UsersService(t.db, t.audit, actingAs(admin.id));
    expect((await users.setPassword(rosa.id, 'otra-clave-12')).mustChangePassword).toBe(true);
    expect(await verifyPassword('otra-clave-12', row(rosa.id).passwordHash)).toBe(true);
    expect((await users.setPassword(admin.id, 'mi-clave-nueva')).mustChangePassword).toBe(false);
    expect(events).toHaveLength(1); // avisó a la ventana porque tocó al usuario con sesión
  });

  it('desactivar al usuario con sesión abierta (por otro admin) cierra su sesión en la siguiente llamada', async () => {
    const a = await seedOperator(t.db, { role: 'admin', name: 'A' });
    const b = await seedOperator(t.db, { role: 'admin', name: 'B' });
    const auth = new AuthService(t.db, t.audit, (op) => events.push(op));
    await auth.login(b.id, 'clave-segura-1');
    new UsersService(t.db, t.audit, actingAs(a.id)).setActive(b.id, false);
    expect(auth.current()).toBeNull();
  });

  it('un usuario que no existe responde NO_ENCONTRADO', async () => {
    const admin = await seedOperator(t.db, { role: 'admin' });
    const users = new UsersService(t.db, t.audit, actingAs(admin.id));
    expect(() => users.unlock(crypto.randomUUID())).toThrowError(/no existe/);
  });
});

describe('lo que sale hacia la ventana y la nube', () => {
  it('la lista de usuarios y el outbox no llevan hash, contraseña ni contadores de bloqueo', async () => {
    const admin = await seedOperator(t.db, { role: 'admin' });
    const users = new UsersService(t.db, t.audit, actingAs(admin.id));
    const rosa = await users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    // Un usuario con acceso guardado desde la B1: su fila en `outbox` lo dice, pero sin secretos.
    t.db.update(operators).set({ mobileAccess: true }).where(eq(operators.id, rosa.id)).run();
    users.update({ id: rosa.id, role: 'cajero' });

    const listed = JSON.stringify(users.list());
    const queued = t.db.select().from(outbox).all().filter((o) => o.entity === 'operators');
    expect(queued).toHaveLength(2); // alta y edición, cada una en su transacción
    const dump = listed + JSON.stringify(queued);
    for (const secret of ['clave-de-rosa', 'scrypt$', 'passwordHash', 'password_hash', 'failedAttempts', 'failed_attempts']) {
      expect(dump).not.toContain(secret);
    }
    expect(queued.at(-1)?.payload).toMatchObject({ id: rosa.id, name: 'Rosa', mobileAccess: true });
  });
});
