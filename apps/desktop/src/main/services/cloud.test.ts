// Activación con la nube: sesión cifrada, nada en texto plano, desconectar. La red y el cifrado son dobles.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CurrentOperator } from '@pos/contracts';
import { auditLog, outbox } from '../db/schema';
import { checkAccess } from '../access';
import { PosError } from '../errors';
import { buildHandlers } from '../handlers';
import type { Logger } from '../log';
import type { AppServices } from './index';
import { CloudService, type CloudApi, type CloudSession, type Vault } from './cloud';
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
  owned?: { id: string; name: string } | null;
  revoked?: boolean;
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
      if (opts.revoked) throw new PosError('VALIDACION', 'Esta caja fue desactivada desde la nube.');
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

const service = (api: CloudApi | null, vault: Vault = fakeVault()) =>
  new CloudService({ settings, audit: t.audit, api, vault, log, currentOperatorId: () => null, deviceName: () => 'Caja test' });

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

    expect(status).toEqual({ configured: true, connected: true, storeName: CLOUD_STORE.name, email: EMAIL });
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
      storeId: CLOUD_STORE.id, deviceId: 'de000000-0000-4000-8000-000000000001', name: 'Caja test',
    });
  });

  it('deja una fila en la auditoría sin secretos', async () => {
    await service(fakeApi().api).connect(EMAIL, PASSWORD);
    expect(t.db.select().from(auditLog).all().some((r) => r.action === 'nube.conectada')).toBe(true);
  });

  it('sin la nube configurada en el build, avisa y no hace nada', async () => {
    const cloud = service(null);
    await expect(cloud.connect(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'VALIDACION', message: 'Esta versión no tiene la nube configurada.' });
    expect(cloud.status()).toEqual({ configured: false, connected: false, storeName: null, email: null });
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

  it('una caja revocada desde la nube no se conecta', async () => {
    const { api } = fakeApi({ revoked: true });
    await expect(service(api).connect(EMAIL, PASSWORD)).rejects.toMatchObject({ message: 'Esta caja fue desactivada desde la nube.' });
    expect(settings.get('cloud_session')).toBeNull();
    expect(settings.get('mode')).toBe('local');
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

    const status = cloud.disconnect();
    expect(status).toEqual({ configured: true, connected: false, storeName: null, email: null });
    expect(settings.get('cloud_session')).toBeNull();
    expect(settings.get('mode')).toBe('local');
    expect(cloud.session()).toBeNull();
    expect(t.db.select().from(auditLog).all().some((r) => r.action === 'nube.desconectada')).toBe(true);

    await expect(cloud.connect(EMAIL, PASSWORD)).resolves.toMatchObject({ connected: true });
  });

  it('desconectar sin estar conectada no truena ni audita', () => {
    const cloud = service(fakeApi().api);
    expect(cloud.disconnect().connected).toBe(false);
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

describe('permisos de los canales', () => {
  const handlers = buildHandlers({} as AppServices, () => null);
  const cashier: CurrentOperator = { id: 'c', name: 'Cajera', role: 'cajero', permissions: ['venta.cobrar', 'reportes.ver'], mustChangePassword: false };
  const admin: CurrentOperator = { id: 'a', name: 'Admin', role: 'admin', permissions: [], mustChangePassword: false };

  it.each(['cloud.status', 'cloud.connect', 'cloud.disconnect'] as const)('%s exige admin.configuracion', (channel) => {
    const spec = handlers[channel];
    expect(spec.permission).toBe('admin.configuracion');
    expect(checkAccess(spec, cashier)).toMatchObject({ ok: false, code: 'SIN_PERMISO' });
    expect(checkAccess(spec, null)).toMatchObject({ ok: false, code: 'SIN_SESION' });
    expect(checkAccess(spec, admin)).toMatchObject({ ok: true });
  });
});
