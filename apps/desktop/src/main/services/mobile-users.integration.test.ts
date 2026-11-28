// Integración contra la Supabase LOCAL con la Edge Function `sync-user` servida (`supabase functions serve`):
// crea el espejo y el usuario entra con su correo sintético; un no-owner recibe 403; el dueño de otra tienda ni ve
// a nuestros usuarios; desactivar banea y cierra sesiones; reactivar lo deja entrar; renombrar cambia el correo; y la
// contraseña no aparece en los logs de la función. Al final, el recorrido completo con los servicios reales de la caja.
//
// Se salta sin SUPABASE_IT_URL y SUPABASE_IT_PUBLISHABLE_KEY (`npm run test:cloud` las exige). Solo usa la llave
// publicable. La llave service_role del stack LOCAL es opcional y solo sirve para fabricar un caso que la caja nunca
// produce (una cuenta de la tienda mal ligada): sin ella esa prueba se salta.
// Con SUPABASE_IT_FUNCTIONS_LOG (ruta del log de `functions serve`) también se comprueba que la contraseña no está ahí.

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { mobileEmail, toMirrorRow } from '@pos/core';
import { operators } from '../db/schema';
import type { Logger } from '../log';
import { CloudService, type Vault } from './cloud';
import { createSupabaseApi } from './cloud-supabase';
import { MobileUsersService, type MobileUsersTransport } from './mobile-users';
import { createSupabaseMobileTransport } from './mobile-users-supabase';
import { createSettings } from './settings';
import { SyncService, TransportError } from './sync';
import { createSupabaseTransport } from './sync-supabase';
import { openTestDb, seedOperator, type TestDb } from './test-db';
import { operatorOutboxPayload, queueOperator, UsersService } from './users';

const URL_ = process.env['SUPABASE_IT_URL'];
const KEY = process.env['SUPABASE_IT_PUBLISHABLE_KEY'];
const SERVICE_KEY = process.env['SUPABASE_IT_SERVICE_ROLE_KEY'];
const FUNCTIONS_LOG = process.env['SUPABASE_IT_FUNCTIONS_LOG'];
const REQUIRED = process.env['SUPABASE_IT_REQUIRED'] === '1';
if (REQUIRED && (!URL_ || !KEY)) throw new Error('Faltan SUPABASE_IT_URL y SUPABASE_IT_PUBLISHABLE_KEY (ver supabase/README.md).');

const SECRET = 'clave-unica-del-celular-9X7';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const quiet = { error: () => undefined, warn: () => undefined, info: () => undefined } as unknown as Logger;
const vault: Vault = {
  isAvailable: () => true,
  encrypt: (text) => Buffer.from([...Buffer.from(text, 'utf8')].map((b) => b ^ 0x5a)).toString('base64'),
  decrypt: (b64) => Buffer.from([...Buffer.from(b64, 'base64')].map((b) => b ^ 0x5a)).toString('utf8'),
};

interface Shop {
  readonly email: string;
  readonly password: string;
  readonly client: SupabaseClient;
  readonly token: string;
  readonly userId: string;
  readonly storeId: string;
  readonly code: string;
}

const fresh = () => createClient(URL_!, KEY!, { auth: { persistSession: false, autoRefreshToken: false } });

/** Una cuenta de tienda nueva con su tienda (create_store) y su código. */
async function newShop(label: string): Promise<Shop> {
  const email = `tienda-${label}-${randomUUID().slice(0, 8)}@prueba.local`;
  const password = 'contrasena-de-prueba-123';
  const client = fresh();
  const up = await client.auth.signUp({ email, password });
  if (up.error) throw new Error(`signUp: ${up.error.name}`);
  const session = up.data.session ?? (await client.auth.signInWithPassword({ email, password })).data.session;
  if (!session) throw new Error('sin sesión de la tienda');
  const { data: storeId, error } = await client.rpc('create_store', { p_name: `Tienda ${label}` });
  if (error || typeof storeId !== 'string') throw new Error('create_store falló');
  const { data: rows } = await client.from('stores').select('code').eq('id', storeId).limit(1);
  const code = (rows?.[0] as { code: string } | undefined)?.code;
  if (!code) throw new Error('la tienda no tiene código');
  return { email, password, client, token: session.access_token, userId: session.user.id, storeId, code };
}

const now = () => new Date().toISOString();

/** Fila de store_users como la sube la caja. */
function userRow(shop: Shop, id: string, name: string, extra: Partial<{ active: boolean; mobile_access: boolean; updated_at: string }> = {}) {
  const at = extra.updated_at ?? now();
  return {
    store_id: shop.storeId, id, name, role: 'admin', permissions: [], active: extra.active ?? true,
    mobile_access: extra.mobile_access ?? true, created_at: at, updated_at: at,
  };
}

async function signInMirror(name: string, shop: Shop, password = SECRET) {
  const email = mobileEmail(name, shop.code)!;
  return fresh().auth.signInWithPassword({ email, password });
}

describe.skipIf(!URL_ || !KEY)('sync-user contra Supabase local', () => {
  let a: Shop;
  let b: Shop;
  let transport: MobileUsersTransport;
  const upsert = (shop: Shop, row: Record<string, unknown>) => transport.upsertStoreUser(shop.token, row);
  const sync = (shop: Shop, userId: string, password?: string) =>
    transport.syncUser(shop.token, { storeId: shop.storeId, userId, ...(password !== undefined ? { password } : {}) });
  const rejected = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as TransportError | null;

  beforeAll(async () => {
    a = await newShop('a');
    b = await newShop('b');
    transport = createSupabaseMobileTransport(URL_!, KEY!);
  }, 60_000);

  it('el código de tienda tiene el formato y es distinto en cada tienda', () => {
    expect(a.code).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
    expect(a.code).not.toBe(b.code);
  });

  it('crea el espejo y el usuario entra con su correo sintético y su contraseña', async () => {
    const id = randomUUID();
    await upsert(a, userRow(a, id, 'José Pérez'));
    await sync(a, id, SECRET);

    expect(mobileEmail('José Pérez', a.code)).toBe(`jose.perez.${a.code.toLowerCase()}@pos.invalid`);
    const login = await signInMirror('José Pérez', a);
    expect(login.error).toBeNull();
    expect(login.data.session).not.toBeNull();
    // Quedó ligado en store_users, y la contraseña equivocada no entra.
    const { data } = await a.client.from('store_users').select('auth_user_id').eq('id', id).limit(1);
    expect((data?.[0] as { auth_user_id: string }).auth_user_id).toBe(login.data.user!.id);
    expect((await signInMirror('José Pérez', a, 'otra-contrasena-1')).error).not.toBeNull();
    // Y con ese usuario espejo SÍ se lee lo de su tienda.
    const mine = await createClient(URL_!, KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${login.data.session!.access_token}` } },
    }).from('store_users').select('id');
    expect(mine.data?.length).toBeGreaterThan(0);
  });

  it('sin autorización, con un cuerpo roto o sin contraseña la primera vez: errores claros', async () => {
    const id = randomUUID();
    await upsert(a, userRow(a, id, 'Sin Clave'));
    expect(await rejected(sync(a, id))).toMatchObject({ kind: 'permanente', code: 'FALTA_CONTRASENA' });
    expect(await rejected(sync(a, id, '1234567'))).toMatchObject({ kind: 'permanente', code: 'CONTRASENA_CORTA' });
    // Un token inválido es 401 → la caja lo trata como «renueva la sesión».
    const bad = await rejected(transport.syncUser('token-que-no-es', { storeId: a.storeId, userId: id, password: SECRET }));
    expect(bad).toMatchObject({ kind: 'auth', code: 'SIN_SESION' });
    // Y nada se creó.
    const { data } = await a.client.from('store_users').select('auth_user_id').eq('id', id).limit(1);
    expect((data?.[0] as { auth_user_id: string | null }).auth_user_id).toBeNull();
  });

  it('quien no es dueño de la tienda recibe 403, aunque sea un usuario espejo de ella', async () => {
    const id = randomUUID();
    await upsert(a, userRow(a, id, 'Mary Admin'));
    await sync(a, id, SECRET);
    const mirror = await signInMirror('Mary Admin', a);
    const asMirror = await rejected(transport.syncUser(mirror.data.session!.access_token, { storeId: a.storeId, userId: id, password: SECRET }));
    expect(asMirror).toMatchObject({ kind: 'permanente', code: 'SIN_PERMISO' });
  });

  it('el dueño de A no toca a un usuario de B (404) ni usa el storeId de B (403), y B no cambia', async () => {
    const idB = randomUUID();
    await upsert(b, userRow(b, idB, 'Luis de B'));
    await sync(b, idB, SECRET);
    const before = await b.client.from('store_users').select('auth_user_id, active, mobile_access, name').eq('id', idB).limit(1);

    // userId de B con el storeId de A → no existe en A.
    expect(await rejected(sync(a, idB, 'otra-clave-nueva-1'))).toMatchObject({ kind: 'permanente', code: 'NO_ENCONTRADO' });
    // storeId de B con el token de A → no es dueño de B.
    const asA = await rejected(transport.syncUser(a.token, { storeId: b.storeId, userId: idB, password: 'otra-clave-nueva-1' }));
    expect(asA).toMatchObject({ kind: 'permanente', code: 'SIN_PERMISO' });

    const after = await b.client.from('store_users').select('auth_user_id, active, mobile_access, name').eq('id', idB).limit(1);
    expect(after.data).toEqual(before.data);
    // Su contraseña sigue siendo la de siempre y la nueva no sirve.
    expect((await signInMirror('Luis de B', b)).error).toBeNull();
    expect((await signInMirror('Luis de B', b, 'otra-clave-nueva-1')).error).not.toBeNull();
  });

  it('desactivar banea y cierra las sesiones; reactivar lo deja entrar otra vez', async () => {
    const id = randomUUID();
    await upsert(a, userRow(a, id, 'Rosa Elena'));
    await sync(a, id, SECRET);
    const first = await signInMirror('Rosa Elena', a);
    expect(first.error).toBeNull();
    const refreshToken = first.data.session!.refresh_token;

    // La caja manda la fila ya inactiva (misma hora de la fila) y llama a sync-user sin contraseña.
    await upsert(a, userRow(a, id, 'Rosa Elena', { active: false }));
    await sync(a, id);
    expect((await signInMirror('Rosa Elena', a)).error).not.toBeNull(); // ya no entra
    expect((await fresh().auth.refreshSession({ refresh_token: refreshToken })).error).not.toBeNull(); // ni renueva

    await upsert(a, userRow(a, id, 'Rosa Elena', { active: true }));
    await sync(a, id);
    expect((await signInMirror('Rosa Elena', a)).error).toBeNull(); // otra vez con la MISMA contraseña
  });

  it('quitar el acceso al celular también banea', async () => {
    const id = randomUUID();
    await upsert(a, userRow(a, id, 'Sin Celular'));
    await sync(a, id, SECRET);
    expect((await signInMirror('Sin Celular', a)).error).toBeNull();
    await upsert(a, userRow(a, id, 'Sin Celular', { mobile_access: false }));
    await sync(a, id);
    expect((await signInMirror('Sin Celular', a)).error).not.toBeNull();
  });

  it('cambiar el nombre cambia el correo; el viejo ya no entra', async () => {
    const id = randomUUID();
    await upsert(a, userRow(a, id, 'Nombre Viejo'));
    await sync(a, id, SECRET);
    expect((await signInMirror('Nombre Viejo', a)).error).toBeNull();

    await upsert(a, userRow(a, id, 'Nombre Nuevo'));
    await sync(a, id); // sin contraseña: solo concilia el correo
    expect((await signInMirror('Nombre Nuevo', a)).error).toBeNull();
    expect((await signInMirror('Nombre Viejo', a)).error).not.toBeNull();
  });

  it('cambiar la contraseña con sync-user: la vieja ya no sirve', async () => {
    const id = randomUUID();
    await upsert(a, userRow(a, id, 'Cambia Clave'));
    await sync(a, id, SECRET);
    await sync(a, id, 'segunda-clave-del-celular-2');
    expect((await signInMirror('Cambia Clave', a, 'segunda-clave-del-celular-2')).error).toBeNull();
    expect((await signInMirror('Cambia Clave', a)).error).not.toBeNull();
  });

  it('dos usuarios que dan el mismo nombre de entrada: el segundo se rechaza', async () => {
    const one = randomUUID();
    const two = randomUUID();
    await upsert(a, userRow(a, one, 'Ana López'));
    await sync(a, one, SECRET);
    await upsert(a, userRow(a, two, 'ana  lopez!'));
    expect(await rejected(sync(a, two, SECRET))).toMatchObject({ kind: 'permanente', code: 'NOMBRE_REPETIDO' });
  });

  it.skipIf(!SERVICE_KEY)('la cuenta de la tienda (owner) nunca se liga como usuario del celular', async () => {
    const id = randomUUID();
    await upsert(a, userRow(a, id, 'Mal Ligado'));
    // Se fabrica a mano lo que la caja nunca hace: ligar al dueño. Solo posible con la llave secreta del stack LOCAL.
    const admin = createClient(URL_!, SERVICE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await admin.from('store_users').update({ auth_user_id: a.userId }).eq('store_id', a.storeId).eq('id', id);
    expect(error).toBeNull();
    expect(await rejected(sync(a, id, SECRET))).toMatchObject({ kind: 'permanente', code: 'CUENTA_DE_TIENDA' });
    // La cuenta de la tienda sigue entrando con su contraseña de siempre: no se le tocó el correo ni la clave.
    expect((await fresh().auth.signInWithPassword({ email: a.email, password: a.password })).error).toBeNull();
  });

  describe('recorrido con los servicios reales de la caja', () => {
    let t: TestDb;
    let users: UsersService;
    let mobile: MobileUsersService;
    let syncService: SyncService;
    let cloudRef: CloudService;
    let codeOfCaja = '';

    /** Una cuenta de tienda nueva solo para esta caja (la caja crea su propia tienda al conectar). */
    async function newOwnerForCaja() {
      const email = `caja-${randomUUID().slice(0, 8)}@prueba.local`;
      const password = 'contrasena-de-prueba-123';
      const up = await fresh().auth.signUp({ email, password });
      if (up.error) throw new Error(`signUp: ${up.error.name}`);
      return { email, password };
    }

    beforeAll(async () => {
      t = openTestDb();
      const settings = createSettings(t.db);
      settings.set('store_name', 'Tienda de integración');
      settings.set('device_id', randomUUID());
      settings.set('mode', 'local');
      const cloud = new CloudService({
        settings, audit: t.audit, api: createSupabaseApi(URL_!, KEY!), vault, log: quiet,
        currentOperatorId: () => null, deviceName: () => 'Caja de integración',
      });
      const own = await newOwnerForCaja();
      await cloud.connect(own.email, own.password);
      syncService = new SyncService({
        db: t.db, sqlite: t.sqlite, settings, cloud, transport: createSupabaseTransport(URL_!, KEY!), audit: t.audit,
        log: quiet, emit: () => undefined, currentOperatorId: () => null,
        afterPass: async () => { await mobile.retryPending(); },
      });
      mobile = new MobileUsersService({
        db: t.db, audit: t.audit, cloud, log: quiet,
        withToken: (fn) => syncService.withAccessToken(fn),
        transport: createSupabaseMobileTransport(URL_!, KEY!),
      });
      await mobile.ensureStoreCode();
      const admin = await seedOperator(t.db, { name: 'Mary', role: 'admin' });
      users = new UsersService(
        t.db, t.audit,
        { current: () => ({ id: admin.id, name: 'Mary', role: 'admin', permissions: [], mustChangePassword: false }), refresh: () => undefined },
        Date.now, mobile,
      );
      queueOperator(t.db, t.db.select().from(operators).where(eq(operators.id, admin.id)).get()!);
      codeOfCaja = cloud.session()!.storeCode ?? '';
      cloudRef = cloud;
    }, 90_000);

    afterAll(() => { syncService?.stop(); t?.cleanup(); });

    const loginAs = (name: string, password = SECRET) =>
      fresh().auth.signInWithPassword({ email: mobileEmail(name, codeOfCaja)!, password });
    const waitFor = async (check: () => Promise<boolean>) => {
      for (let i = 0; i < 40; i += 1) { if (await check()) return true; await sleep(250); }
      return false;
    };

    it('activar, desactivar, reactivar y renombrar de punta a punta', async () => {
      expect(codeOfCaja).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
      expect(cloudRef.status().storeCode).toBe(codeOfCaja);

      const rosa = await users.create({ name: 'Rosa Caja', role: 'cajero', password: 'clave-de-rosa' });
      const active = await users.setMobileAccess(rosa.id, true, SECRET);
      expect(active).toMatchObject({ mobileAccess: true, mobileLinked: true });
      expect((await loginAs('Rosa Caja')).error).toBeNull();
      // Y la misma contraseña sirve en la caja.
      expect(t.db.select().from(operators).where(eq(operators.id, rosa.id)).get()!.passwordHash).toContain('scrypt');

      users.setActive(rosa.id, false);
      expect(await waitFor(async () => (await loginAs('Rosa Caja')).error !== null)).toBe(true);
      expect(mobile.pendingList()).toEqual([]);

      users.setActive(rosa.id, true);
      expect(await waitFor(async () => (await loginAs('Rosa Caja')).error === null)).toBe(true);

      users.update({ id: rosa.id, name: 'Rosa Nueva' });
      expect(await waitFor(async () => (await loginAs('Rosa Nueva')).error === null)).toBe(true);
      expect((await loginAs('Rosa Caja')).error).not.toBeNull();

      // La fila que ve la nube coincide con la caja y no lleva secretos.
      const row = t.db.select().from(operators).where(eq(operators.id, rosa.id)).get()!;
      expect(JSON.stringify(toMirrorRow('operators', operatorOutboxPayload(row), 'x').row)).not.toMatch(/hash|password/i);
    }, 60_000);
  });

  it.skipIf(!FUNCTIONS_LOG)('la contraseña no aparece en el log de la función', () => {
    const log = FUNCTIONS_LOG && existsSync(FUNCTIONS_LOG) ? readFileSync(FUNCTIONS_LOG, 'utf8') : '';
    expect(log.length).toBeGreaterThan(0); // si el log está vacío, la prueba no probaría nada
    for (const secret of [SECRET, 'segunda-clave-del-celular-2', 'otra-clave-nueva-1']) expect(log).not.toContain(secret);
  });
});
