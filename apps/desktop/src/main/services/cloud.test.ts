// Activación con la nube: sesión cifrada, nada en texto plano, desconectar. La red y el cifrado son dobles.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CurrentOperator } from '@pos/contracts';
import { auditLog, outbox } from '../db/schema';
import { checkAccess } from '../access';
import { PosError } from '../errors';
import { buildHandlers } from '../handlers';
import type { Logger } from '../log';
import type { AppServices } from './index';
import { CloudService, mobileUrl, type CloudApi, type CloudSession, type Vault } from './cloud';
import { createSettings, type Settings } from './settings';
import { openTestDb, type TestDb } from './test-db';

const TOKEN = 'refresh-token-super-secreto-123';
const EMAIL = 'duena@tienda-ejemplo.mx';
const PASSWORD = 'la-contrasena-de-la-tienda';
const CLOUD_STORE = { id: '9d3a3b6e-0000-4000-8000-000000000001', name: 'Abarrotes La Esquina' };

/** Cifrado de mentira pero reversible y que no deja el texto a la vista (ni en base64). */
const fakeVault = (available = true): Vault => ({
  isAvailable: () => available,
  encrypt: (text) => Buffer.from([...Buffer.from(text, 'utf8')].map((b) => b ^ 0x5a)).toString('base64'),
  decrypt: (b64) => Buffer.from([...Buffer.from(b64, 'base64')].map((b) => b ^ 0x5a)).toString('utf8'),
});

interface FakeOptions {
  mobile?: boolean;
  owned?: { id: string; name: string; code?: string } | null;
  /** Ya hay otra caja activa en la tienda (ADR-017). */
  other?: { idleSeconds: number | null };
  signInError?: Error;
  delayMs?: number;
}

function fakeApi(opts: FakeOptions = {}) {
  const calls = { createStore: vi.fn(), registerDevice: vi.fn(), signIn: vi.fn() };
  const session: CloudSession = {
    userId: '5e5e5e5e-0000-4000-8000-000000000001',
    refreshToken: TOKEN,
    isMobileUser: async () => opts.mobile ?? false,
    ownedStore: async () => (opts.owned === undefined ? CLOUD_STORE : opts.owned),
    createStore: async (name) => { calls.createStore(name); return { id: CLOUD_STORE.id, name }; },
    registerDevice: async (input) => {
      calls.registerDevice(input);
      if (opts.other && !input.replace) return { ok: false, idleSeconds: opts.other.idleSeconds };
      return { ok: true, replaced: opts.other ? 1 : 0 };
    },
  };
  const api: CloudApi = {
    signIn: async (email, password) => {
      calls.signIn(email, password);
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (opts.signInError) throw opts.signInError;
      return session;
    },
  };
  return { api, calls };
}

let t: TestDb;
let settings: Settings;
let logged: unknown[][];
let log: Logger;

const service = (api: CloudApi | null, vault: Vault = fakeVault(), releaseDevice?: () => Promise<boolean>) =>
  new CloudService({
    settings, audit: t.audit, api, vault, log, currentOperatorId: () => null, deviceName: () => 'Caja test',
    ...(releaseDevice ? { releaseDevice } : {}),
  });

const allText = () => JSON.stringify([
  t.db.select().from(auditLog).all(), t.db.select().from(outbox).all(), logged,
]);

beforeEach(() => {
  t = openTestDb();
  settings = createSettings(t.db);
  settings.set('store_name', 'Mi tienda local');
  settings.set('device_id', 'de000000-0000-4000-8000-000000000001');
  settings.set('mode', 'local');
  logged = [];
  log = { error: (...a: unknown[]) => logged.push(a), warn: (...a: unknown[]) => logged.push(a), info: (...a: unknown[]) => logged.push(a) } as unknown as Logger;
});
afterEach(() => t.cleanup());

describe('conectar', () => {
  it('guarda la sesión cifrada y responde «Conectada» sin el token', async () => {
    const { api, calls } = fakeApi();
    const cloud = service(api);
    const status = await cloud.connect(`  ${EMAIL} `, PASSWORD);

    expect(status).toEqual({ configured: true, connected: true, storeName: CLOUD_STORE.name, email: EMAIL, storeCode: null, mobileUrl: null });
    expect(JSON.stringify(status)).not.toContain(TOKEN);
    expect(calls.signIn).toHaveBeenCalledWith(EMAIL, PASSWORD);
    expect(settings.get('mode')).toBe('nube');
    expect(cloud.status().connected).toBe(true);
    expect(cloud.session()).toMatchObject({ storeId: CLOUD_STORE.id, refreshToken: TOKEN, email: EMAIL });
  });

  it('en la base no queda nada en texto plano: ni token, ni correo, ni contraseña, ni id de la tienda', async () => {
    await service(fakeApi().api).connect(EMAIL, PASSWORD);
    const raw = settings.get('cloud_session')!;
    for (const secret of [TOKEN, EMAIL, PASSWORD, CLOUD_STORE.id, 'refreshToken']) {
      expect(raw).not.toContain(secret);
      expect(Buffer.from(raw, 'base64').toString('utf8')).not.toContain(secret);
    }
    // Ni en la tabla de ajustes completa, ni en la auditoría, el outbox o el log.
    const everywhere = allText() + JSON.stringify(t.sqlite.prepare('select * from settings').all());
    for (const secret of [TOKEN, EMAIL, PASSWORD]) expect(everywhere).not.toContain(secret);
  });

  it('si el dueño no tiene tienda en la nube, la crea con el nombre de la tienda local', async () => {
    const { api, calls } = fakeApi({ owned: null });
    const status = await service(api).connect(EMAIL, PASSWORD);
    expect(calls.createStore).toHaveBeenCalledWith('Mi tienda local');
    expect(status.storeName).toBe('Mi tienda local');
  });

  it('si ya tiene tienda, no crea otra', async () => {
    const { api, calls } = fakeApi();
    await service(api).connect(EMAIL, PASSWORD);
    expect(calls.createStore).not.toHaveBeenCalled();
  });

  it('registra este equipo con su device_id', async () => {
    const { api, calls } = fakeApi();
    await service(api).connect(EMAIL, PASSWORD);
    expect(calls.registerDevice).toHaveBeenCalledWith({
      storeId: CLOUD_STORE.id, deviceId: 'de000000-0000-4000-8000-000000000001', name: 'Caja test', replace: false,
    });
  });

  it('deja una fila en la auditoría sin secretos', async () => {
    await service(fakeApi().api).connect(EMAIL, PASSWORD);
    expect(t.db.select().from(auditLog).all().some((r) => r.action === 'nube.conectada')).toBe(true);
  });

  it('sin la nube configurada en el build, avisa y no hace nada', async () => {
    const cloud = service(null);
    await expect(cloud.connect(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'VALIDACION', message: 'Esta versión no tiene la nube configurada.' });
    expect(cloud.status()).toEqual({ configured: false, connected: false, storeName: null, email: null, storeCode: null, mobileUrl: null });
    expect(settings.get('cloud_session')).toBeNull();
  });

  it('si el sistema no puede cifrar, no se conecta ni toca la red', async () => {
    const { api, calls } = fakeApi();
    await expect(service(api, fakeVault(false)).connect(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'VALIDACION' });
    expect(calls.signIn).not.toHaveBeenCalled();
    expect(settings.get('cloud_session')).toBeNull();
    expect(settings.get('mode')).toBe('local');
  });

  it('contraseña incorrecta: el error de la nube llega tal cual y no se guarda nada', async () => {
    const { api } = fakeApi({ signInError: new PosError('CREDENCIALES', 'Correo o contraseña incorrectos.') });
    await expect(service(api).connect(EMAIL, 'mala')).rejects.toMatchObject({ code: 'CREDENCIALES', message: 'Correo o contraseña incorrectos.' });
    expect(settings.get('cloud_session')).toBeNull();
    expect(settings.get('mode')).toBe('local');
  });

  it('un error inesperado responde algo genérico y el log no lleva el mensaje (podría traer el token)', async () => {
    const { api } = fakeApi({ signInError: new Error(`fetch falló con ${TOKEN} y ${EMAIL}`) });
    await expect(service(api).connect(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'INTERNO' });
    expect(JSON.stringify(logged)).not.toContain(TOKEN);
    expect(JSON.stringify(logged)).not.toContain(EMAIL);
    expect(logged.length).toBe(1);
  });

  it('una cuenta de usuario del celular no puede activar la caja', async () => {
    const { api, calls } = fakeApi({ mobile: true, owned: null });
    await expect(service(api).connect(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'VALIDACION' });
    expect(calls.createStore).not.toHaveBeenCalled(); // ni una tienda basura
    expect(settings.get('cloud_session')).toBeNull();
  });

  it('con otra caja activa en la tienda: OTRA_CAJA con el último latido, y no se guarda nada', async () => {
    const { api, calls } = fakeApi({ other: { idleSeconds: 5 * 60 + 12 } });
    await expect(service(api).connect(EMAIL, PASSWORD)).rejects.toMatchObject({
      code: 'OTRA_CAJA', message: 'Esta tienda ya tiene otra caja conectada (último latido hace 5 min).',
    });
    expect(calls.registerDevice).toHaveBeenCalledWith(expect.objectContaining({ replace: false }));
    expect(settings.get('cloud_session')).toBeNull();
    expect(settings.get('mode')).toBe('local');
    expect(t.db.select().from(auditLog).all().some((r) => r.action.startsWith('nube.'))).toBe(false);
  });

  it('la otra caja sin latido todavía se dice así', async () => {
    const { api } = fakeApi({ other: { idleSeconds: null } });
    await expect(service(api).connect(EMAIL, PASSWORD)).rejects.toMatchObject({ message: expect.stringContaining('sin latido todavía') });
  });

  it('reemplazar: conecta, pide replace a la nube y deja auditoría', async () => {
    const { api, calls } = fakeApi({ other: { idleSeconds: 30 } });
    await expect(service(api).connect(EMAIL, PASSWORD, { replace: true })).resolves.toMatchObject({ connected: true });
    expect(calls.registerDevice).toHaveBeenCalledWith(expect.objectContaining({ replace: true }));
    expect(settings.get('cloud_session')).not.toBeNull();
    expect(t.db.select().from(auditLog).all().some((r) => r.action === 'nube.caja_reemplazada')).toBe(true);
  });

  it('con el lugar libre, conectar normal no audita un reemplazo', async () => {
    await service(fakeApi().api).connect(EMAIL, PASSWORD);
    expect(t.db.select().from(auditLog).all().map((r) => r.action)).toEqual(['nube.conectada']);
  });

  it('ya conectada: pide desconectar primero', async () => {
    const cloud = service(fakeApi().api);
    await cloud.connect(EMAIL, PASSWORD);
    await expect(cloud.connect(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'CONFLICTO' });
  });

  it('dos intentos a la vez: el segundo espera su turno (no inicia sesión dos veces)', async () => {
    const { api, calls } = fakeApi({ delayMs: 30 });
    const cloud = service(api);
    const first = cloud.connect(EMAIL, PASSWORD);
    await expect(cloud.connect(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'CONFLICTO' });
    await first;
    expect(calls.signIn).toHaveBeenCalledTimes(1);
  });
});

describe('desconectar y estado', () => {
  it('desconectar borra todo y vuelve a modo local; se puede volver a conectar', async () => {
    const { api } = fakeApi();
    const cloud = service(api);
    await cloud.connect(EMAIL, PASSWORD);

    const status = await cloud.disconnect();
    expect(status).toEqual({ configured: true, connected: false, storeName: null, email: null, storeCode: null, mobileUrl: null });
    expect(settings.get('cloud_session')).toBeNull();
    expect(settings.get('mode')).toBe('local');
    expect(cloud.session()).toBeNull();
    expect(t.db.select().from(auditLog).all().some((r) => r.action === 'nube.desconectada')).toBe(true);

    await expect(cloud.connect(EMAIL, PASSWORD)).resolves.toMatchObject({ connected: true });
  });

  it('desconectar con internet libera el lugar de esta caja en la nube', async () => {
    const release = vi.fn(async () => true);
    const cloud = service(fakeApi().api, fakeVault(), release);
    await cloud.connect(EMAIL, PASSWORD);
    await cloud.disconnect();
    expect(release).toHaveBeenCalledTimes(1);
    expect(cloud.session()).toBeNull();
    expect(t.db.select().from(auditLog).all().find((r) => r.action === 'nube.desconectada')?.data).toMatchObject({ liberada: true });
  });

  it('sin internet (no se pudo liberar) desconecta solo en local', async () => {
    const release = vi.fn(async () => false);
    const cloud = service(fakeApi().api, fakeVault(), release);
    await cloud.connect(EMAIL, PASSWORD);
    await expect(cloud.disconnect()).resolves.toMatchObject({ connected: false });
    expect(settings.get('cloud_session')).toBeNull();
    expect(t.db.select().from(auditLog).all().find((r) => r.action === 'nube.desconectada')?.data).toMatchObject({ liberada: false });
  });

  it('si liberar truena, igual desconecta', async () => {
    const cloud = service(fakeApi().api, fakeVault(), async () => { throw new Error('boom'); });
    await cloud.connect(EMAIL, PASSWORD);
    await expect(cloud.disconnect()).resolves.toMatchObject({ connected: false });
  });

  it('desconectar sin estar conectada no libera nada', async () => {
    const release = vi.fn(async () => true);
    await service(fakeApi().api, fakeVault(), release).disconnect();
    expect(release).not.toHaveBeenCalled();
  });

  it('desconectar sin estar conectada no truena ni audita', async () => {
    const cloud = service(fakeApi().api);
    expect((await cloud.disconnect()).connected).toBe(false);
    expect(t.db.select().from(auditLog).all().some((r) => r.action.startsWith('nube.'))).toBe(false);
  });

  it('si lo guardado no se puede descifrar (otra PC, otro usuario de Windows), cuenta como no conectada', async () => {
    await service(fakeApi().api).connect(EMAIL, PASSWORD);
    const broken: Vault = { ...fakeVault(), decrypt: () => { throw new Error('no se puede descifrar'); } };
    expect(service(fakeApi().api, broken).status().connected).toBe(false);
    settings.set('cloud_session', 'esto-no-es-una-sesion');
    expect(service(fakeApi().api).status().connected).toBe(false);
  });

  it('el estado no necesita red', async () => {
    const { api, calls } = fakeApi();
    const cloud = service(api);
    await cloud.connect(EMAIL, PASSWORD);
    calls.signIn.mockClear();
    cloud.status();
    expect(calls.signIn).not.toHaveBeenCalled();
  });
});

describe('una caja no mezcla tiendas', () => {
  const OTHER = { id: '9d3a3b6e-0000-4000-8000-000000000002', name: 'Otra tienda' };

  it('antes de la primera sincronización se puede conectar a otra tienda', async () => {
    const cloud = service(fakeApi().api);
    await cloud.connect(EMAIL, PASSWORD);
    await cloud.disconnect();
    await expect(service(fakeApi({ owned: OTHER }).api).connect(EMAIL, PASSWORD)).resolves.toMatchObject({ storeName: OTHER.name });
  });

  it('después de sincronizar, otra tienda se rechaza ANTES de crear, registrar o guardar nada', async () => {
    await service(fakeApi().api).connect(EMAIL, PASSWORD);
    settings.set('cloud_synced_store_id', CLOUD_STORE.id); // lo escribe la primera confirmación de la sincronización
    await service(fakeApi().api).disconnect();

    const { api, calls } = fakeApi({ owned: OTHER });
    await expect(service(api).connect(EMAIL, PASSWORD)).rejects.toMatchObject({
      code: 'CONFLICTO', message: 'Esta caja ya se sincronizó con otra tienda.',
    });
    expect(calls.createStore).not.toHaveBeenCalled();
    expect(calls.registerDevice).not.toHaveBeenCalled();
    expect(settings.get('cloud_session')).toBeNull();
    expect(settings.get('mode')).toBe('local');
  });

  it('una cuenta sin tienda tampoco: habría que crear otra', async () => {
    settings.set('cloud_synced_store_id', CLOUD_STORE.id);
    const { api, calls } = fakeApi({ owned: null });
    await expect(service(api).connect(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'CONFLICTO' });
    expect(calls.createStore).not.toHaveBeenCalled();
  });

  it('la misma tienda sí, aunque se haya desconectado (el candado no se borra)', async () => {
    const cloud = service(fakeApi().api);
    await cloud.connect(EMAIL, PASSWORD);
    settings.set('cloud_synced_store_id', CLOUD_STORE.id);
    await cloud.disconnect();
    expect(settings.get('cloud_synced_store_id')).toBe(CLOUD_STORE.id);
    await expect(service(fakeApi().api).connect(EMAIL, PASSWORD)).resolves.toMatchObject({ connected: true });
  });

  it('reconectar (la nube lo pidió) con otra tienda se rechaza aunque no haya candado', async () => {
    await service(fakeApi().api).connect(EMAIL, PASSWORD);
    const again = new CloudService({
      settings, audit: t.audit, api: fakeApi({ owned: OTHER }).api, vault: fakeVault(), log,
      currentOperatorId: () => null, deviceName: () => 'Caja test', needsReconnect: () => true,
    });
    await expect(again.connect(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'CONFLICTO' });
    expect(again.session()!.storeId).toBe(CLOUD_STORE.id);
  });

  it('sin que la nube pida reconectar, conectar encima de una sesión sigue siendo conflicto', async () => {
    const cloud = service(fakeApi().api);
    await cloud.connect(EMAIL, PASSWORD);
    await expect(cloud.connect(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'CONFLICTO' });
  });
});

describe('refresh token nuevo', () => {
  it('se guarda cifrado, conserva el resto y no deja el token en texto plano', async () => {
    const cloud = service(fakeApi().api);
    await cloud.connect(EMAIL, PASSWORD);
    expect(cloud.saveRefreshToken('token-nuevo-123')).toBe(true);
    expect(cloud.session()).toMatchObject({ storeId: CLOUD_STORE.id, email: EMAIL, refreshToken: 'token-nuevo-123' });
    const raw = settings.get('cloud_session')!;
    expect(raw).not.toContain('token-nuevo-123');
    expect(Buffer.from(raw, 'base64').toString('utf8')).not.toContain('token-nuevo-123');
  });

  it('sin sesión no inventa una', () => {
    expect(service(fakeApi().api).saveRefreshToken('x')).toBe(false);
    expect(settings.get('cloud_session')).toBeNull();
  });

  it('conectar y desconectar avisan a la sincronización', async () => {
    const onChange = vi.fn();
    const cloud = new CloudService({
      settings, audit: t.audit, api: fakeApi().api, vault: fakeVault(), log, currentOperatorId: () => null, deviceName: () => 'Caja', onChange,
    });
    await cloud.connect(EMAIL, PASSWORD);
    await cloud.disconnect();
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe('permisos de los canales', () => {
  const handlers = buildHandlers({} as AppServices, () => null);
  const cashier: CurrentOperator = { id: 'c', name: 'Cajera', role: 'cajero', permissions: ['venta.cobrar', 'reportes.ver'], mustChangePassword: false };
  const admin: CurrentOperator = { id: 'a', name: 'Admin', role: 'admin', permissions: [], mustChangePassword: false };

  it('cloud.sync solo pide sesión (son conteos); atorados y reintentos exigen admin.configuracion', () => {
    expect(handlers['cloud.sync'].permission).toBeUndefined();
    expect(checkAccess(handlers['cloud.sync'], cashier)).toMatchObject({ ok: true });
    expect(checkAccess(handlers['cloud.sync'], null)).toMatchObject({ ok: false, code: 'SIN_SESION' });
    for (const channel of ['cloud.stuck', 'cloud.retryStuck'] as const) {
      expect(handlers[channel].permission).toBe('admin.configuracion');
      expect(checkAccess(handlers[channel], cashier)).toMatchObject({ ok: false, code: 'SIN_PERMISO' });
    }
  });

  it.each(['cloud.status', 'cloud.connect', 'cloud.disconnect', 'cloud.mobilePending'] as const)('%s exige admin.configuracion', (channel) => {
    const spec = handlers[channel];
    expect(spec.permission).toBe('admin.configuracion');
    expect(checkAccess(spec, cashier)).toMatchObject({ ok: false, code: 'SIN_PERMISO' });
    expect(checkAccess(spec, null)).toMatchObject({ ok: false, code: 'SIN_SESION' });
    expect(checkAccess(spec, admin)).toMatchObject({ ok: true });
  });
});

describe('código de tienda y QR del celular (E3)', () => {
  const withMonitor = (api: CloudApi, monitorUrl: string | null) =>
    new CloudService({ settings, audit: t.audit, api, vault: fakeVault(), log, currentOperatorId: () => null, deviceName: () => 'Caja test', monitorUrl });

  it('guarda el código de la tienda al conectar y lo muestra con la dirección del celular', async () => {
    const { api } = fakeApi({ owned: { ...CLOUD_STORE, code: 'K7M4QX' } });
    const cloud = withMonitor(api, 'https://celular.ejemplo.mx/app');
    const status = await cloud.connect(EMAIL, PASSWORD);
    expect(status.storeCode).toBe('K7M4QX');
    expect(status.mobileUrl).toBe('https://celular.ejemplo.mx/app?tienda=K7M4QX');
    expect(cloud.session()?.storeCode).toBe('K7M4QX');
    // Ni el token ni secretos van en la dirección del QR.
    expect(status.mobileUrl).not.toContain(TOKEN);
  });

  it('sin MAIN_VITE_MONITOR_URL no hay dirección, pero el código sí se ve', async () => {
    const { api } = fakeApi({ owned: { ...CLOUD_STORE, code: 'K7M4QX' } });
    const status = await withMonitor(api, null).connect(EMAIL, PASSWORD);
    expect(status).toMatchObject({ storeCode: 'K7M4QX', mobileUrl: null });
  });

  it('una sesión guardada antes de la E3 (sin código) sigue leyéndose y acepta el código después', async () => {
    const vault = fakeVault();
    settings.set('cloud_session', vault.encrypt(JSON.stringify({
      storeId: CLOUD_STORE.id, storeName: CLOUD_STORE.name, email: EMAIL, userId: 'u1', refreshToken: TOKEN,
    })));
    const cloud = withMonitor(fakeApi().api, 'https://celular.ejemplo.mx');
    expect(cloud.status()).toMatchObject({ connected: true, storeCode: null, mobileUrl: null });
    expect(cloud.saveStoreCode('K7M4QX')).toBe(true);
    expect(cloud.status()).toMatchObject({ storeCode: 'K7M4QX', mobileUrl: 'https://celular.ejemplo.mx/?tienda=K7M4QX' });
    expect(cloud.session()?.refreshToken).toBe(TOKEN); // el resto de la sesión no cambia
    expect(settings.get('cloud_session')).not.toContain('K7M4QX'); // sigue cifrada
  });

  it('saveStoreCode sin sesión no hace nada', () => {
    expect(service(null).saveStoreCode('K7M4QX')).toBe(false);
  });

  it('mobileUrl solo acepta http(s), conserva lo que ya trae la dirección y rechaza basura', () => {
    expect(mobileUrl('https://a.mx/m?x=1', 'K7M4QX')).toBe('https://a.mx/m?x=1&tienda=K7M4QX');
    expect(mobileUrl('https://a.mx/m?tienda=VIEJO', 'K7M4QX')).toBe('https://a.mx/m?tienda=K7M4QX');
    expect(mobileUrl('javascript:alert(1)', 'K7M4QX')).toBeNull();
    expect(mobileUrl('no es una url', 'K7M4QX')).toBeNull();
    expect(mobileUrl('', 'K7M4QX')).toBeNull();
    expect(mobileUrl(null, 'K7M4QX')).toBeNull();
  });
});
