// Usuarios del celular (E3) con un transporte de mentira: sin red ni Supabase.
// Lo que se vigila: sin internet la contraseña no cambia nada; desactivar queda pendiente y se reintenta; la
// contraseña solo viaja a `sync-user` y nunca a `outbox`, bitácora, logs ni `settings`.

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, mobileUserSync, operators, outbox, settings } from '../db/schema';
import type { Logger } from '../log';
import { AuthService, toCurrentOperator } from './auth';
import { MobileUsersService, OFFLINE_PASSWORD, WEAK_PASSWORD, type MobileUsersDeps, type MobileUsersTransport } from './mobile-users';
import { verifyPassword } from './password';
import { TransportError } from './sync';
import { openTestDb, seedOperator, type TestDb } from './test-db';
import { UsersService, type SessionView } from './users';

const PASSWORD = 'secreta-del-celular-1';
const TOKEN = 'token-de-prueba-123';
const STORE = { storeId: 'tienda-1', storeName: 'Tienda', email: 'tienda@prueba.local', userId: 'dueno-1', refreshToken: 'r', storeCode: 'K7M4QX' };

let t: TestDb;
const row = (id: string) => t.db.select().from(operators).where(eq(operators.id, id)).get()!;
const state = (id: string) => t.db.select().from(mobileUserSync).where(eq(mobileUserSync.operatorId, id)).get();
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

interface Calls {
  upserts: Array<{ token: string; row: Record<string, unknown> }>;
  syncs: Array<{ token: string; storeId: string; userId: string; password?: string | undefined }>;
}

/** Transporte que anota todo y falla cuando se le dice. */
function fakeTransport() {
  const calls: Calls = { upserts: [], syncs: [] };
  const mode = {
    upsert: null as TransportError | null,
    upsertAfterFirst: null as TransportError | null,
    sync: null as TransportError | null,
  };
  const transport: MobileUsersTransport = {
    async upsertStoreUser(token, r) {
      calls.upserts.push({ token, row: r });
      if (mode.upsert) throw mode.upsert;
      if (mode.upsertAfterFirst && calls.upserts.length > 1) throw mode.upsertAfterFirst;
    },
    async syncUser(token, input) {
      calls.syncs.push({ token, ...input });
      if (mode.sync) throw mode.sync;
    },
    async storeCode() { return 'K7M4QX'; },
  };
  return { transport, calls, mode };
}

const offline = () => new TransportError('red', null, 'fetch failed');

interface Rig {
  admin: Awaited<ReturnType<typeof seedOperator>>;
  users: UsersService;
  mobile: MobileUsersService;
  auth: AuthService;
  fake: ReturnType<typeof fakeTransport>;
  logs: string[];
  withToken: ReturnType<typeof vi.fn>;
}

async function rig(opts: { cloud?: boolean } = {}): Promise<Rig> {
  const admin = await seedOperator(t.db, { role: 'admin', name: 'Admin' });
  const fake = fakeTransport();
  const logs: string[] = [];
  const log = { error: (...a: unknown[]) => logs.push(a.join(' ')), warn: (...a: unknown[]) => logs.push(a.join(' ')), info: (...a: unknown[]) => logs.push(a.join(' ')) } as unknown as Logger;
  const withToken = vi.fn(async (fn: (token: string) => Promise<unknown>) => fn(TOKEN));
  const mobile = new MobileUsersService({
    db: t.db, audit: t.audit, log,
    cloud: { session: () => (opts.cloud === false ? null : STORE), saveStoreCode: vi.fn(() => true) } as unknown as MobileUsersDeps['cloud'],
    withToken: withToken as unknown as MobileUsersDeps['withToken'],
    transport: fake.transport,
  });
  const session: SessionView = { current: () => toCurrentOperator(row(admin.id)), refresh: () => undefined };
  const users = new UsersService(t.db, t.audit, session, Date.now, mobile);
  const auth = new AuthService(t.db, t.audit, () => undefined);
  auth.beforePasswordChange = (id, next) => mobile.beforePasswordChange(id, next);
  return { admin, users, mobile, auth, fake, logs, withToken };
}

const snapshot = (id: string) => ({
  operator: row(id),
  outbox: t.db.select().from(outbox).all().length,
  audit: t.db.select().from(auditLog).all().length,
  mobile: state(id) ?? null,
});

beforeEach(() => { t = openTestDb(); });
afterEach(() => t.cleanup());

/** Un cajero con acceso desde el celular ya activado (espejo ligado). */
async function mobileCashier(r: Rig, name = 'Rosa') {
  const rosa = await r.users.create({ name, role: 'cajero', password: 'clave-de-rosa' });
  await r.users.setMobileAccess(rosa.id, true, PASSWORD);
  r.fake.calls.upserts.length = 0;
  r.fake.calls.syncs.length = 0;
  return rosa;
}

describe('dar acceso desde el celular', () => {
  it('pide contraseña, crea el espejo y la pone en la caja y en el espejo a la vez', async () => {
    const r = await rig();
    const rosa = await r.users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    const summary = await r.users.setMobileAccess(rosa.id, true, PASSWORD);

    expect(summary).toMatchObject({ mobileAccess: true, mobileLinked: true, mobilePending: false, mustChangePassword: false });
    // Primero sube la fila con el acceso (la función la lee) y después llama a sync-user con la contraseña.
    expect(r.fake.calls.upserts).toHaveLength(1);
    expect(r.fake.calls.upserts[0]!.row).toMatchObject({ id: rosa.id, name: 'Rosa', mobile_access: true, active: true, store_id: 'tienda-1' });
    expect(r.fake.calls.syncs).toEqual([{ token: TOKEN, storeId: 'tienda-1', userId: rosa.id, password: PASSWORD }]);
    // La misma contraseña sirve en la caja.
    expect(await verifyPassword(PASSWORD, row(rosa.id).passwordHash)).toBe(true);
    expect(state(rosa.id)?.linkedAt).not.toBeNull();
  });

  it('sin contraseña: VALIDACION y no toca nada', async () => {
    const r = await rig();
    const rosa = await r.users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    const before = snapshot(rosa.id);
    await expect(r.users.setMobileAccess(rosa.id, true)).rejects.toMatchObject({ code: 'VALIDACION' });
    expect(snapshot(rosa.id)).toEqual(before);
    expect(r.fake.calls.syncs).toHaveLength(0);
  });

  it('7 caracteres no sirven para el celular, pero sí para un usuario solo de caja', async () => {
    const r = await rig();
    const rosa = await r.users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    const before = snapshot(rosa.id);
    await expect(r.users.setMobileAccess(rosa.id, true, '1234567')).rejects.toMatchObject({ code: 'VALIDACION', message: expect.stringContaining('8 caracteres') });
    expect(snapshot(rosa.id)).toEqual(before);
    expect(r.fake.calls.upserts).toHaveLength(0);

    // Un usuario solo de caja sigue pudiendo usar 7 (el mínimo de la caja es 6).
    const luis = await r.users.create({ name: 'Luis', role: 'cajero', password: 'clave-de-luis' });
    await r.users.setPassword(luis.id, '1234567');
    expect(await verifyPassword('1234567', row(luis.id).passwordHash)).toBe(true);
    expect(r.fake.calls.syncs).toHaveLength(0);
  });

  it('sin internet no cambia nada (ni en la caja ni en la nube)', async () => {
    const r = await rig();
    const rosa = await r.users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    const before = snapshot(rosa.id);
    r.fake.mode.upsert = offline();
    await expect(r.users.setMobileAccess(rosa.id, true, PASSWORD)).rejects.toMatchObject({ message: expect.stringContaining('Se necesita internet') });
    expect(snapshot(rosa.id)).toEqual(before);
    expect(r.fake.calls.syncs).toHaveLength(0);
  });

  it('weak_password: avisa con el texto fijo, deshace el acceso en la nube y no cambia la caja', async () => {
    const r = await rig();
    const rosa = await r.users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    const before = snapshot(rosa.id);
    r.fake.mode.sync = new TransportError('permanente', 'CONTRASENA_DEBIL', 'función 422');
    await expect(r.users.setMobileAccess(rosa.id, true, PASSWORD)).rejects.toMatchObject({
      code: 'VALIDACION', message: `${WEAK_PASSWORD}.`,
    });
    expect(snapshot(rosa.id)).toEqual(before);
    // Subió el acceso y lo deshizo: la nube no se queda con una fila que dice «con acceso».
    expect(r.fake.calls.upserts).toHaveLength(2);
    expect(r.fake.calls.upserts[0]!.row).toMatchObject({ mobile_access: true });
    expect(r.fake.calls.upserts[1]!.row).toMatchObject({ mobile_access: false });
    expect(r.fake.calls.upserts[1]!.row['updated_at']).toBe(row(rosa.id).updatedAt);
  });

  it('si la respuesta se pierde y tampoco se pudo deshacer, la caja manda su verdad con un sello más nuevo', async () => {
    const r = await rig();
    const rosa = await r.users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    const before = snapshot(rosa.id);
    r.fake.mode.sync = offline();
    r.fake.mode.upsertAfterFirst = offline();
    await expect(r.users.setMobileAccess(rosa.id, true, PASSWORD)).rejects.toBeDefined();

    const after = row(rosa.id);
    expect(after.mobileAccess).toBe(false); // la caja no dio el acceso
    expect(after.passwordHash).toBe(before.operator.passwordHash);
    expect(after.updatedAt > before.operator.updatedAt).toBe(true); // sello nuevo para ganar en la nube
    const queued = t.db.select().from(outbox).all().filter((o) => o.entity === 'operators');
    expect(queued.at(-1)?.payload).toMatchObject({ id: rosa.id, mobileAccess: false });
  });

  it('un usuario inactivo, un nombre sin letras o un nombre repetido no reciben acceso', async () => {
    const r = await rig();
    const inactivo = await r.users.create({ name: 'Inactivo', role: 'cajero', password: 'clave-larga-1' });
    r.users.setActive(inactivo.id, false);
    await expect(r.users.setMobileAccess(inactivo.id, true, PASSWORD)).rejects.toMatchObject({ code: 'VALIDACION' });

    const raro = await r.users.create({ name: '***', role: 'cajero', password: 'clave-larga-1' });
    await expect(r.users.setMobileAccess(raro.id, true, PASSWORD)).rejects.toMatchObject({ code: 'VALIDACION' });

    await mobileCashier(r, 'José Pérez');
    const otro = await r.users.create({ name: 'Jose  Perez!', role: 'cajero', password: 'clave-larga-1' });
    await expect(r.users.setMobileAccess(otro.id, true, PASSWORD)).rejects.toMatchObject({ code: 'CONFLICTO' });
  });

  it('sin la nube conectada da un aviso claro', async () => {
    const r = await rig({ cloud: false });
    const rosa = await r.users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    await expect(r.users.setMobileAccess(rosa.id, true, PASSWORD)).rejects.toMatchObject({ message: expect.stringContaining('Conecta la caja a la nube') });
    expect(row(rosa.id).mobileAccess).toBe(false);
  });
});

describe('cambiar la contraseña de un usuario con acceso desde el celular', () => {
  it('sin internet no cambia nada', async () => {
    const r = await rig();
    const rosa = await mobileCashier(r);
    const before = snapshot(rosa.id);
    r.fake.mode.sync = offline();
    await expect(r.users.setPassword(rosa.id, 'otra-contrasena-9')).rejects.toMatchObject({ message: expect.stringContaining(OFFLINE_PASSWORD) });
    expect(snapshot(rosa.id)).toEqual(before);
    expect(await verifyPassword(PASSWORD, row(rosa.id).passwordHash)).toBe(true);
  });

  it('con internet cambia primero el espejo y después la caja, sin obligar a cambiarla otra vez', async () => {
    const r = await rig();
    const rosa = await mobileCashier(r);
    await r.users.setPassword(rosa.id, 'otra-contrasena-9');
    expect(r.fake.calls.syncs).toEqual([{ token: TOKEN, storeId: 'tienda-1', userId: rosa.id, password: 'otra-contrasena-9' }]);
    expect(await verifyPassword('otra-contrasena-9', row(rosa.id).passwordHash)).toBe(true);
    expect(row(rosa.id).mustChangePassword).toBe(false);

    // A un usuario solo de caja, el admin sí le pone una temporal que debe cambiar.
    const luis = await r.users.create({ name: 'Luis', role: 'cajero', password: 'clave-de-luis' });
    await r.users.setPassword(luis.id, 'temporal-1');
    expect(row(luis.id).mustChangePassword).toBe(true);
  });

  it('7 caracteres se rechazan antes de llamar a la red', async () => {
    const r = await rig();
    const rosa = await mobileCashier(r);
    await expect(r.users.setPassword(rosa.id, '1234567')).rejects.toMatchObject({ code: 'VALIDACION' });
    expect(r.fake.calls.syncs).toHaveLength(0);
    expect(await verifyPassword(PASSWORD, row(rosa.id).passwordHash)).toBe(true);
  });

  it('weak_password: texto fijo y la caja no cambia', async () => {
    const r = await rig();
    const rosa = await mobileCashier(r);
    const before = snapshot(rosa.id);
    r.fake.mode.sync = new TransportError('permanente', 'CONTRASENA_DEBIL', 'función 422');
    await expect(r.users.setPassword(rosa.id, 'password123')).rejects.toMatchObject({ message: `${WEAK_PASSWORD}.` });
    expect(snapshot(rosa.id)).toEqual(before);
  });

  it('el cambio voluntario en Login también necesita internet y 8 caracteres', async () => {
    const r = await rig();
    const rosa = await mobileCashier(r);
    await r.auth.login(rosa.id, PASSWORD);
    const before = snapshot(rosa.id);

    r.fake.mode.sync = offline();
    await expect(r.auth.changePassword(PASSWORD, 'nueva-contrasena-1')).rejects.toMatchObject({ message: expect.stringContaining('Se necesita internet') });
    expect(snapshot(rosa.id)).toEqual(before);

    r.fake.mode.sync = null;
    await expect(r.auth.changePassword(PASSWORD, '1234567')).rejects.toMatchObject({ code: 'VALIDACION' });
    expect(snapshot(rosa.id)).toEqual(before);

    await r.auth.changePassword(PASSWORD, 'nueva-contrasena-1');
    expect(await verifyPassword('nueva-contrasena-1', row(rosa.id).passwordHash)).toBe(true);
    expect(r.fake.calls.syncs.at(-1)).toMatchObject({ userId: rosa.id, password: 'nueva-contrasena-1' });
  });

  it('un usuario con acceso guardado desde la B1 (sin espejo) lo crea con su primera contraseña', async () => {
    const r = await rig();
    const rosa = await r.users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    t.db.update(operators).set({ mobileAccess: true }).where(eq(operators.id, rosa.id)).run(); // como lo dejó la B1
    expect((await r.users.list()).find((u) => u.id === rosa.id)).toMatchObject({ mobileAccess: true, mobileLinked: false });

    await r.users.setPassword(rosa.id, PASSWORD);
    expect(r.fake.calls.upserts).toHaveLength(1); // sube la fila antes de crear el espejo
    expect(r.fake.calls.syncs[0]).toMatchObject({ userId: rosa.id, password: PASSWORD });
    expect(state(rosa.id)?.linkedAt).not.toBeNull();
  });
});

describe('desactivar, quitar el acceso y renombrar: pendientes que se reintentan', () => {
  it('desactivar sin internet se aplica en la caja, queda pendiente y se envía al volver el internet', async () => {
    const r = await rig();
    const rosa = await mobileCashier(r);
    r.fake.mode.sync = offline();
    r.users.setActive(rosa.id, false);
    await settle();

    expect(row(rosa.id).active).toBe(false); // en la caja se aplicó siempre
    expect(state(rosa.id)).toMatchObject({ pending: true, lastError: null });
    expect(state(rosa.id)!.attempts).toBeGreaterThan(0);
    expect(r.mobile.pendingList()).toEqual([{ name: 'Rosa', error: null, attempts: expect.any(Number) }]);

    // Vuelve el internet: la siguiente pasada lo envía, SIN contraseña.
    r.fake.mode.sync = null;
    r.fake.calls.syncs.length = 0;
    await r.mobile.retryPending();
    expect(r.fake.calls.syncs).toEqual([{ token: TOKEN, storeId: 'tienda-1', userId: rosa.id }]);
    expect(r.fake.calls.syncs[0]).not.toHaveProperty('password');
    expect(state(rosa.id)).toMatchObject({ pending: false, attempts: 0 });
    expect(r.mobile.pendingList()).toEqual([]);
    // La fila que vio la función ya decía «inactivo».
    expect(r.fake.calls.upserts.at(-1)!.row).toMatchObject({ id: rosa.id, active: false });
  });

  it('reactivar también concilia (para quitar el baneo)', async () => {
    const r = await rig();
    const rosa = await mobileCashier(r);
    r.users.setActive(rosa.id, false);
    await settle();
    r.users.setActive(rosa.id, true);
    await settle();
    expect(r.fake.calls.upserts.at(-1)!.row).toMatchObject({ active: true, mobile_access: true });
    expect(state(rosa.id)?.pending).toBe(false);
  });

  it('quitar el acceso sin internet: se aplica y queda pendiente, sin pedir contraseña', async () => {
    const r = await rig();
    const rosa = await mobileCashier(r);
    r.fake.mode.sync = offline();
    const summary = await r.users.setMobileAccess(rosa.id, false);
    await settle();
    expect(summary).toMatchObject({ mobileAccess: false });
    expect(row(rosa.id).mobileAccess).toBe(false);
    expect(state(rosa.id)?.pending).toBe(true);
    r.fake.mode.sync = null;
    await r.mobile.retryPending();
    expect(r.fake.calls.upserts.at(-1)!.row).toMatchObject({ mobile_access: false });
    expect(state(rosa.id)?.pending).toBe(false);
  });

  it('un usuario sin espejo no deja nada pendiente al desactivarlo o renombrarlo', async () => {
    const r = await rig();
    const luis = await r.users.create({ name: 'Luis', role: 'cajero', password: 'clave-de-luis' });
    r.users.setActive(luis.id, false);
    r.users.update({ id: luis.id, name: 'Luis Pérez' });
    await settle();
    expect(state(luis.id)).toBeUndefined();
    expect(r.fake.calls.syncs).toHaveLength(0);
  });

  it('cambiar el nombre deja pendiente el cambio de correo; un nombre que choca se rechaza', async () => {
    const r = await rig();
    const rosa = await mobileCashier(r, 'Rosa');
    await mobileCashier(r, 'Ana María');

    expect(() => r.users.update({ id: rosa.id, name: 'ana  maria' })).toThrow(/mismo nombre/);
    expect(row(rosa.id).name).toBe('Rosa');

    r.fake.mode.sync = offline();
    r.users.update({ id: rosa.id, name: 'Rosa Elena' });
    await settle();
    expect(state(rosa.id)?.pending).toBe(true);
    r.fake.mode.sync = null;
    await r.mobile.retryPending();
    expect(r.fake.calls.upserts.at(-1)!.row).toMatchObject({ id: rosa.id, name: 'Rosa Elena' });
    expect(state(rosa.id)?.pending).toBe(false);
  });

  it('un rechazo permanente no se reintenta solo, se ve en la lista y se rehace al cambiar algo', async () => {
    const r = await rig();
    const rosa = await mobileCashier(r);
    r.fake.mode.sync = new TransportError('permanente', 'NOMBRE_REPETIDO', 'función 409');
    r.users.setActive(rosa.id, false);
    await settle();
    expect(state(rosa.id)).toMatchObject({ pending: true, lastError: expect.stringContaining('mismo nombre de entrada') });
    expect(r.mobile.pendingList()[0]).toMatchObject({ name: 'Rosa', error: expect.stringContaining('mismo nombre de entrada') });

    r.fake.calls.syncs.length = 0;
    r.fake.mode.sync = null;
    await r.mobile.retryPending();
    expect(r.fake.calls.syncs).toHaveLength(0); // no insiste

    r.users.setActive(rosa.id, true); // el administrador cambia algo: se vuelve a intentar
    await settle();
    expect(state(rosa.id)).toMatchObject({ pending: false, lastError: null });
  });

  it('un 401 que no se arregla con renovar y una sesión caída no pierden el pendiente', async () => {
    const r = await rig();
    const rosa = await mobileCashier(r);
    r.fake.mode.sync = new TransportError('sesion', 'RECONECTAR', 'hay que reconectar');
    r.users.setActive(rosa.id, false);
    await settle();
    expect(state(rosa.id)).toMatchObject({ pending: true, lastError: null });
  });
});

describe('secretos y token', () => {
  it('la contraseña nunca llega a outbox, bitácora, logs ni settings', async () => {
    const r = await rig();
    const rosa = await r.users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    await r.users.setMobileAccess(rosa.id, true, PASSWORD);
    await r.users.setPassword(rosa.id, 'otra-contrasena-9');
    r.users.setActive(rosa.id, false);
    r.fake.mode.sync = new TransportError('permanente', 'CONTRASENA_DEBIL', 'función 422');
    await r.users.setPassword(rosa.id, 'tercera-contrasena-9').catch(() => undefined);
    await settle();

    const dump = JSON.stringify([
      t.db.select().from(outbox).all(),
      t.db.select().from(auditLog).all(),
      t.db.select().from(settings).all(),
      t.db.select().from(mobileUserSync).all(),
      r.logs,
      r.users.list(),
      r.mobile.pendingList(),
    ]);
    for (const secret of [PASSWORD, 'otra-contrasena-9', 'tercera-contrasena-9', 'clave-de-rosa', 'scrypt$']) {
      expect(dump, secret).not.toContain(secret);
    }
    // La fila que sube a la nube tampoco lleva hash ni contadores.
    for (const { row: sent } of r.fake.calls.upserts) {
      expect(JSON.stringify(sent)).not.toMatch(/password|hash|failed|locked/i);
    }
  });

  it('todas las llamadas a la nube usan el token que da withToken (un solo dueño del refresh token)', async () => {
    const r = await rig();
    const rosa = await r.users.create({ name: 'Rosa', role: 'cajero', password: 'clave-de-rosa' });
    await r.users.setMobileAccess(rosa.id, true, PASSWORD);
    r.users.setActive(rosa.id, false);
    await settle();
    expect(r.withToken).toHaveBeenCalled();
    const tokens = [...r.fake.calls.upserts.map((u) => u.token), ...r.fake.calls.syncs.map((s) => s.token)];
    expect(tokens.length).toBeGreaterThan(2);
    expect(new Set(tokens)).toEqual(new Set([TOKEN]));
  });

  it('ensureStoreCode guarda el código en una sesión anterior a la E3', async () => {
    const r = await rig();
    const saveStoreCode = vi.fn(() => true);
    const { storeCode: _omit, ...old } = STORE;
    void _omit;
    const mobile = new MobileUsersService({
      db: t.db, audit: t.audit, log: console as unknown as Logger,
      cloud: { session: () => old, saveStoreCode } as unknown as MobileUsersDeps['cloud'],
      withToken: ((fn: (token: string) => Promise<unknown>) => fn(TOKEN)) as unknown as MobileUsersDeps['withToken'],
      transport: r.fake.transport,
    });
    await mobile.ensureStoreCode();
    expect(saveStoreCode).toHaveBeenCalledWith('K7M4QX');
  });
});
