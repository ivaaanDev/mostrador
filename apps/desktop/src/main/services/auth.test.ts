import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { can } from '@pos/core';
import type { CurrentOperator } from '@pos/contracts';
import { auditLog, operators, outbox } from '../db/schema';
import { AuthService, LOCK_MS } from './auth';
import { hashPassword } from './password';
import { MIGRATIONS, makeTestRoot, migrationsUpTo, openTestDb, seedOperator, type TestDb } from './test-db';
import { UsersService } from './users';

let t: TestDb;
let clock: number;
let events: Array<CurrentOperator | null>;
const START = Date.parse('2026-11-11T15:00:00Z');

const makeAuth = () => new AuthService(t.db, t.audit, (op) => events.push(op), () => clock);
const row = (id: string) => t.db.select().from(operators).where(eq(operators.id, id)).get()!;

beforeEach(() => {
  t = openTestDb();
  clock = START;
  events = [];
});
afterEach(() => t.cleanup());

describe('inicio de sesión', () => {
  it('entra con la contraseña correcta y la sesión queda en main', async () => {
    const rosa = await seedOperator(t.db, { name: 'Rosa', password: 'clave-segura-1' });
    const auth = makeAuth();
    const op = await auth.login(rosa.id, 'clave-segura-1');
    expect(op).toMatchObject({ id: rosa.id, name: 'Rosa', role: 'cajero', mustChangePassword: false });
    expect(auth.current()?.id).toBe(rosa.id);
    expect(events.at(-1)?.id).toBe(rosa.id);
  });

  it('un usuario que no existe o está desactivado responde NO_ENCONTRADO', async () => {
    const baja = await seedOperator(t.db, { active: false });
    const auth = makeAuth();
    await expect(auth.login(crypto.randomUUID(), 'lo-que-sea')).rejects.toMatchObject({ code: 'NO_ENCONTRADO' });
    await expect(auth.login(baja.id, 'clave-segura-1')).rejects.toMatchObject({ code: 'NO_ENCONTRADO' });
  });

  it('una contraseña incorrecta dice cuántos intentos quedan', async () => {
    const u = await seedOperator(t.db);
    const auth = makeAuth();
    await expect(auth.login(u.id, 'mal')).rejects.toMatchObject({ code: 'CREDENCIALES', message: 'Contraseña incorrecta. Te quedan 4 intentos.' });
    await expect(auth.login(u.id, 'mal')).rejects.toMatchObject({ message: 'Contraseña incorrecta. Te quedan 3 intentos.' });
    expect(row(u.id).failedAttempts).toBe(2);
  });

  it('un acierto deja el contador en cero', async () => {
    const u = await seedOperator(t.db);
    const auth = makeAuth();
    for (let i = 0; i < 4; i++) await expect(auth.login(u.id, 'mal')).rejects.toThrow();
    await auth.login(u.id, 'clave-segura-1');
    expect(row(u.id)).toMatchObject({ failedAttempts: 0, lockedUntil: null });
    await expect(auth.login(u.id, 'mal')).rejects.toMatchObject({ message: 'Contraseña incorrecta. Te quedan 4 intentos.' });
  });
});

describe('el quinto intento se verifica antes de bloquear', () => {
  it('4 contraseñas incorrectas y luego la correcta: entra, no queda bloqueado y el contador vuelve a 0', async () => {
    const u = await seedOperator(t.db);
    const auth = makeAuth();
    for (let i = 0; i < 4; i++) await expect(auth.login(u.id, 'mal')).rejects.toMatchObject({ code: 'CREDENCIALES' });
    expect(row(u.id).failedAttempts).toBe(4);

    // Es el 5.º intento: se verifica, y como acierta no hay bloqueo.
    const op = await auth.login(u.id, 'clave-segura-1');
    expect(op.id).toBe(u.id);
    expect(auth.current()?.id).toBe(u.id);
    expect(row(u.id)).toMatchObject({ failedAttempts: 0, lockedUntil: null });

    // El contador de verdad empezó de nuevo: hacen falta otros 5 fallos para bloquear.
    auth.logout();
    for (let i = 0; i < 4; i++) await expect(auth.login(u.id, 'mal')).rejects.toMatchObject({ code: 'CREDENCIALES' });
    await expect(auth.login(u.id, 'mal')).rejects.toMatchObject({ code: 'BLOQUEADO' });
  });
});

describe('bloqueo por intentos', () => {
  const failFive = async (auth: AuthService, id: string) => {
    for (let i = 0; i < 4; i++) await expect(auth.login(id, 'mal')).rejects.toMatchObject({ code: 'CREDENCIALES' });
    await expect(auth.login(id, 'mal')).rejects.toMatchObject({ code: 'BLOQUEADO' });
  };

  it('el quinto fallo bloquea 5 minutos; con el bloqueo ni la contraseña correcta entra y no se cuenta más', async () => {
    const u = await seedOperator(t.db);
    const auth = makeAuth();
    await failFive(auth, u.id);
    expect(Date.parse(row(u.id).lockedUntil!)).toBe(START + LOCK_MS);

    await expect(auth.login(u.id, 'clave-segura-1')).rejects.toMatchObject({ code: 'BLOQUEADO' });
    await expect(auth.login(u.id, 'mal')).rejects.toMatchObject({ code: 'BLOQUEADO' });
    expect(row(u.id).failedAttempts).toBe(5); // los intentos bloqueados no cuentan
    expect(auth.current()).toBeNull();
  });

  it('el bloqueo sobrevive a reiniciar la app (otra instancia del servicio)', async () => {
    const u = await seedOperator(t.db);
    await failFive(makeAuth(), u.id);
    await expect(makeAuth().login(u.id, 'clave-segura-1')).rejects.toMatchObject({ code: 'BLOQUEADO' });
  });

  it('el bloqueo de un usuario no afecta a otro', async () => {
    const a = await seedOperator(t.db);
    const b = await seedOperator(t.db);
    const auth = makeAuth();
    await failFive(auth, a.id);
    await expect(auth.login(b.id, 'clave-segura-1')).resolves.toMatchObject({ id: b.id });
  });

  it('al vencer, entra con la correcta', async () => {
    const u = await seedOperator(t.db);
    const auth = makeAuth();
    await failFive(auth, u.id);
    clock = START + LOCK_MS - 1;
    await expect(auth.login(u.id, 'clave-segura-1')).rejects.toMatchObject({ code: 'BLOQUEADO' });
    clock = START + LOCK_MS;
    await expect(auth.login(u.id, 'clave-segura-1')).resolves.toMatchObject({ id: u.id });
  });

  it('al vencer, el siguiente fallo cuenta como 1 (no como 6) y no vuelve a bloquear', async () => {
    const u = await seedOperator(t.db);
    const auth = makeAuth();
    await failFive(auth, u.id);
    clock = START + LOCK_MS + 1000;
    await expect(auth.login(u.id, 'mal')).rejects.toMatchObject({ code: 'CREDENCIALES', message: 'Contraseña incorrecta. Te quedan 4 intentos.' });
    expect(row(u.id)).toMatchObject({ failedAttempts: 1, lockedUntil: null });
  });

  it('el admin desbloquea y el cajero entra', async () => {
    const admin = await seedOperator(t.db, { role: 'admin', name: 'Dueña' });
    const cajero = await seedOperator(t.db, { name: 'Rosa' });
    const auth = makeAuth();
    await failFive(auth, cajero.id);

    await auth.login(admin.id, 'clave-segura-1');
    const users = new UsersService(t.db, t.audit, auth, () => clock);
    expect(users.list().find((u) => u.id === cajero.id)?.lockedUntil).not.toBeNull();
    users.unlock(cajero.id);
    expect(users.list().find((u) => u.id === cajero.id)?.lockedUntil).toBeNull();
    auth.logout();

    await expect(auth.login(cajero.id, 'clave-segura-1')).resolves.toMatchObject({ id: cajero.id });
  });

  it('una ráfaga de intentos en paralelo no logra más de 5 pruebas, ni siquiera con la correcta al final', async () => {
    const u = await seedOperator(t.db);
    const auth = makeAuth();
    const results = await Promise.allSettled([
      ...Array.from({ length: 7 }, () => auth.login(u.id, 'mal')),
      auth.login(u.id, 'clave-segura-1'),
    ]);
    const codes = results.map((r) => (r.status === 'rejected' ? (r.reason as { code: string }).code : 'OK'));
    expect(codes).not.toContain('OK');
    expect(codes.filter((c) => c === 'CREDENCIALES')).toHaveLength(4);
    expect(row(u.id).failedAttempts).toBe(5);
  });
});

describe('sesión sin caché', () => {
  it('si el admin le quita un permiso al cajero, la siguiente llamada ya no lo tiene', async () => {
    const u = await seedOperator(t.db, { permissions: ['caja.salida'] });
    const auth = makeAuth();
    await auth.login(u.id, 'clave-segura-1');
    expect(can(auth.current()!, 'caja.salida')).toBe(true);

    t.db.update(operators).set({ permissions: [] }).where(eq(operators.id, u.id)).run();
    expect(can(auth.current()!, 'caja.salida')).toBe(false);
  });

  it('un permiso de inventario puesto a mano en la base no le sirve a un cajero', async () => {
    const u = await seedOperator(t.db, { permissions: ['inventario.ver', 'inventario.editar', 'admin.usuarios'] });
    const auth = makeAuth();
    await auth.login(u.id, 'clave-segura-1');
    const op = auth.current()!;
    expect(op.permissions).toEqual([]);
    expect(can(op, 'inventario.ver')).toBe(false);
  });

  it('si desactivan al usuario con la sesión abierta, current() da null, avisa a la ventana y registra el cierre', async () => {
    const u = await seedOperator(t.db);
    const auth = makeAuth();
    await auth.login(u.id, 'clave-segura-1');
    events.length = 0;

    t.db.update(operators).set({ active: false }).where(eq(operators.id, u.id)).run();
    expect(auth.current()).toBeNull();
    expect(events).toEqual([null]);
    expect(auth.current()).toBeNull(); // ya cerrada: no avisa dos veces
    expect(events).toHaveLength(1);
    expect(t.db.select().from(auditLog).where(eq(auditLog.action, 'sesion.cerrada_por_sistema')).all()).toHaveLength(1);
  });

  it('si el admin cambia el rol del usuario con sesión, current() ya lo refleja', async () => {
    const u = await seedOperator(t.db, { role: 'admin' });
    const auth = makeAuth();
    await auth.login(u.id, 'clave-segura-1');
    expect(can(auth.current()!, 'inventario.editar')).toBe(true);
    t.db.update(operators).set({ role: 'cajero' }).where(eq(operators.id, u.id)).run();
    expect(can(auth.current()!, 'inventario.editar')).toBe(false);
  });
});

describe('cambio de contraseña obligatorio', () => {
  it('un usuario con PIN de las pruebas no rompe la migración: entra con su PIN y debe elegir una contraseña', async () => {
    t.cleanup(); // la base que abrió beforeEach: este caso arma la suya, en una carpeta propia
    const root = makeTestRoot();

    // Base en la versión anterior (0000), con un usuario guardado con `pin_hash`.
    const pinHash = await hashPassword('2580');
    const old = openTestDb(migrationsUpTo(1, root), root);
    try {
      old.sqlite.prepare(
        `INSERT INTO operators (id, name, role, pin_hash, permissions, active, created_at, updated_at)
         VALUES ('11111111-1111-4111-8111-111111111111', 'Doña Mary', 'admin', ?, '[]', 1, 'x', 'x')`,
      ).run(pinHash);
    } catch (err) {
      old.cleanup(); // si el INSERT falla, no queda ni la conexión ni la carpeta
      throw err;
    }
    old.sqlite.close(); // Windows no deja reabrir ni borrar con la conexión vieja abierta

    // Mismo archivo, ahora con todas las migraciones. Esta es la única conexión que queda abierta
    // y la cierra afterEach (t.cleanup), que también borra la carpeta.
    t = openTestDb(MIGRATIONS, root);

    const auth = makeAuth();
    const op = await auth.login('11111111-1111-4111-8111-111111111111', '2580');
    expect(op).toMatchObject({ name: 'Doña Mary', role: 'admin', mustChangePassword: true });
    expect(row(op.id)).toMatchObject({ failedAttempts: 0, mobileAccess: false });
  });

  it('cambiar la contraseña apaga la bandera; la contraseña vieja deja de servir', async () => {
    const u = await seedOperator(t.db, { password: '2580' });
    t.db.update(operators).set({ mustChangePassword: true }).where(eq(operators.id, u.id)).run();
    const auth = makeAuth();
    await auth.login(u.id, '2580');
    expect(auth.current()?.mustChangePassword).toBe(true);

    await expect(auth.changePassword('equivocada', 'nueva-clave-9')).rejects.toMatchObject({ code: 'CREDENCIALES' });
    await expect(auth.changePassword('2580', '2580')).rejects.toMatchObject({ code: 'VALIDACION' });
    const op = await auth.changePassword('2580', 'nueva-clave-9');
    expect(op.mustChangePassword).toBe(false);
    expect(events.at(-1)?.mustChangePassword).toBe(false);

    auth.logout();
    await expect(auth.login(u.id, '2580')).rejects.toMatchObject({ code: 'CREDENCIALES' });
    await expect(auth.login(u.id, 'nueva-clave-9')).resolves.toMatchObject({ id: u.id });
  });

  it('cambiar la contraseña sin sesión responde SIN_SESION', async () => {
    await expect(makeAuth().changePassword('a', 'b')).rejects.toMatchObject({ code: 'SIN_SESION' });
  });
});

describe('secretos', () => {
  it('ninguna contraseña ni hash llega a la bitácora ni al outbox', async () => {
    const admin = await seedOperator(t.db, { role: 'admin', password: 'clave-del-admin' });
    const auth = makeAuth();
    await expect(auth.login(admin.id, 'intento-equivocado-77')).rejects.toThrow();
    await auth.login(admin.id, 'clave-del-admin');
    await auth.changePassword('clave-del-admin', 'clave-nueva-del-admin');
    const users = new UsersService(t.db, t.audit, auth, () => clock);
    await users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa-55' });

    const dump = JSON.stringify([t.db.select().from(auditLog).all(), t.db.select().from(outbox).all()]);
    for (const secret of ['clave-del-admin', 'intento-equivocado-77', 'clave-nueva-del-admin', 'clave-de-rosa-55', 'scrypt$', 'passwordHash', 'password_hash']) {
      expect(dump).not.toContain(secret);
    }
    expect(dump).toContain('usuario.creado'); // sí se registró el alta
  });
});
