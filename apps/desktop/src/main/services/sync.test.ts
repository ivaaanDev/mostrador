// Sincronización con un transporte falso, relojes falsos y una base real con las migraciones de verdad.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { SyncStatus } from '@pos/contracts';
import { outbox } from '../db/schema';
import type { Logger } from '../log';
import { CloudService, type CloudApi, type CloudSession, type Vault } from './cloud';
import { createSettings, type Settings } from './settings';
import { SyncService, TransportError, type RefreshedSession, type SendRequest, type SyncTransport } from './sync';
import { openTestDb, type TestDb } from './test-db';

const STORE = '9d3a3b6e-0000-4000-8000-000000000001';
const DEVICE = 'de000000-0000-4000-8000-000000000001';
const EMAIL = 'duena@tienda-ejemplo.mx';
const REFRESH0 = 'refresh-token-secreto-0';
const SECRET_NAME = 'Sabritas Adobadas Secretas';

const fakeVault = (): Vault => ({
  isAvailable: () => true,
  encrypt: (text) => Buffer.from([...Buffer.from(text, 'utf8')].map((b) => b ^ 0x5a)).toString('base64'),
  decrypt: (b64) => Buffer.from([...Buffer.from(b64, 'base64')].map((b) => b ^ 0x5a)).toString('utf8'),
});

interface Sent { readonly table: string; readonly rows: Record<string, unknown>[]; readonly appendOnly: boolean; readonly token: string }

/** Transporte falso: apunta qué se mandó y deja decidir qué falla. */
function fakeTransport() {
  const valid = new Set([REFRESH0]);
  const t = {
    sent: [] as Sent[],
    attempts: 0,
    refreshes: [] as string[],
    beats: 0,
    releases: 0,
    counter: 0,
    onRelease: null as null | (() => TransportError | null),
    onSend: null as null | ((req: SendRequest, token: string) => TransportError | null),
    onRefresh: null as null | (() => TransportError | null),
    onBeat: null as null | (() => TransportError | { revokedAt: string | null } | null),
    transport: null as unknown as SyncTransport,
  };
  t.transport = {
    async refresh(refreshToken): Promise<RefreshedSession> {
      t.refreshes.push(refreshToken);
      const fail = t.onRefresh?.();
      if (fail) throw fail;
      if (!valid.has(refreshToken)) throw new TransportError('sesion', 'refresh_token_not_found');
      valid.delete(refreshToken);
      t.counter += 1;
      const next = `refresh-token-secreto-${t.counter}`;
      valid.add(next);
      return { accessToken: `access-${t.counter}`, refreshToken: next, expiresAtMs: Date.now() + 3_600_000 };
    },
    async send(token, request) {
      t.attempts += 1;
      const fail = t.onSend?.(request, token);
      if (fail) throw fail;
      t.sent.push({ table: request.table, rows: request.rows, appendOnly: request.appendOnly, token });
    },
    async release() {
      t.releases += 1;
      const fail = t.onRelease?.();
      if (fail) throw fail;
    },
    async heartbeat() {
      t.beats += 1;
      const r = t.onBeat?.();
      if (r instanceof TransportError) throw r;
      return { revokedAt: r?.revokedAt ?? null };
    },
  };
  return t;
}

let db: TestDb;
let settings: Settings;
let logged: unknown[][];
let log: Logger;
let events: SyncStatus[];
const vault = fakeVault();

const makeCloud = (onChange?: () => void, needsReconnect?: () => boolean) =>
  new CloudService({
    settings, audit: db.audit, api: null, vault, log, currentOperatorId: () => null, deviceName: () => 'Caja test', onChange, needsReconnect,
  });

function connectLocally(cloud: CloudService, refreshToken = REFRESH0): void {
  // La sesión ya guardada (como la dejaría `connect`): se escribe directo, cifrada.
  settings.set('cloud_session', vault.encrypt(JSON.stringify({
    storeId: STORE, storeName: 'Tienda', email: EMAIL, userId: 'u1', refreshToken,
  })));
  expect(cloud.session()).not.toBeNull();
}

function makeSync(cloud: CloudService, transport: SyncTransport | null, extra: Partial<ConstructorParameters<typeof SyncService>[0]> = {}) {
  return new SyncService({
    db: db.db, sqlite: db.sqlite, settings, cloud, transport, audit: db.audit, log,
    emit: (s) => events.push(s), currentOperatorId: () => null, ...extra,
  });
}

let nextId = 0;
function queue(entity: string, id = `id-${++nextId}`, extra: Record<string, unknown> = {}): number {
  return db.db.insert(outbox).values({
    entity, entityId: id, op: 'upsert', payload: { id, description: SECRET_NAME, ...extra }, createdAt: new Date().toISOString(),
  }).run().lastInsertRowid as number;
}

const pendingCount = () => db.db.select().from(outbox).where(and(isNull(outbox.sentAt), isNull(outbox.lastError))).all().length;
const sentIds = () => db.db.select({ id: outbox.id }).from(outbox).where(isNotNull(outbox.sentAt)).all().map((r) => r.id);
const idsOf = (s: Sent) => s.rows.map((r) => r['id']);

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  db = openTestDb();
  settings = createSettings(db.db);
  settings.set('store_name', 'Mi tienda');
  settings.set('device_id', DEVICE);
  logged = [];
  events = [];
  nextId = 0;
  log = { error: (...a: unknown[]) => logged.push(a), warn: (...a: unknown[]) => logged.push(a), info: (...a: unknown[]) => logged.push(a) } as unknown as Logger;
});
afterEach(() => {
  vi.useRealTimers();
  db.cleanup();
});

// Pasada manual: arranca, deja correr los temporizadores un instante y devuelve el servicio.
async function started(t: ReturnType<typeof fakeTransport>, extra: Partial<ConstructorParameters<typeof SyncService>[0]> = {}) {
  const cloud = makeCloud();
  connectLocally(cloud);
  const sync = makeSync(cloud, t.transport, extra);
  sync.start();
  await tick(10);
  return { cloud, sync };
}

describe('envío en orden', () => {
  it('respeta el orden entre tramos (A, A, B, A → tres peticiones) y marca todo como enviado', async () => {
    const t = fakeTransport();
    const ids = [queue('products', 'p1'), queue('products', 'p2'), queue('stock_movements', 'm1'), queue('products', 'p3')];
    const { sync } = await started(t);

    expect(t.sent.map((s) => [s.table, idsOf(s)])).toEqual([
      ['products', ['p1', 'p2']], ['stock_movements', ['m1']], ['products', ['p3']],
    ]);
    expect(sentIds()).toEqual(ids);
    expect(sync.status()).toMatchObject({ state: 'al_dia', pending: 0, stuck: 0 });
    sync.stop();
  });

  it('cada fila lleva el store_id de la sesión y las claves en snake_case', async () => {
    const t = fakeTransport();
    queue('products', 'p1', { minStock: 3 });
    const { sync } = await started(t);
    expect(t.sent[0]!.rows[0]).toMatchObject({ store_id: STORE, id: 'p1', min_stock: 3 });
    sync.stop();
  });

  it('manda por lotes del tamaño pedido, en orden', async () => {
    const t = fakeTransport();
    for (let i = 1; i <= 5; i += 1) queue('products', `p${i}`);
    const { sync } = await started(t, { batchSize: 2 });
    expect(t.sent.map(idsOf)).toEqual([['p1', 'p2'], ['p3', 'p4'], ['p5']]);
    sync.stop();
  });

  it('solo agregar va con ignoreDuplicates y el resto no', async () => {
    const t = fakeTransport();
    queue('stock_movements', 'm1'); queue('audit_log', 'a1'); queue('sales', 's1');
    const { sync } = await started(t);
    expect(t.sent.map((s) => [s.table, s.appendOnly])).toEqual([
      ['stock_movements', true], ['audit_log', true], ['sales', false],
    ]);
    sync.stop();
  });

  it('el mismo id dos veces en un tramo viaja una vez (la última versión) y ambas filas se marcan', async () => {
    const t = fakeTransport();
    const a = queue('products', 'p1', { price: 1 });
    const b = queue('products', 'p1', { price: 2 });
    const { sync } = await started(t);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.rows).toEqual([expect.objectContaining({ id: 'p1', price: 2 })]);
    expect(sentIds()).toEqual([a, b]);
    sync.stop();
  });

  it('sin sesión de la nube no hace nada', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    const cloud = makeCloud();
    const sync = makeSync(cloud, t.transport);
    sync.start();
    await tick(60_000);
    expect(t.attempts).toBe(0);
    expect(t.refreshes).toEqual([]);
    expect(sync.status().state).toBe('sin_nube');
    expect(pendingCount()).toBe(1);
  });

  it('sin transporte (versión sin nube) tampoco', async () => {
    const cloud = makeCloud();
    connectLocally(cloud);
    queue('products', 'p1');
    const sync = makeSync(cloud, null);
    sync.start();
    await tick(60_000);
    expect(sync.status().state).toBe('sin_nube');
  });

  it('una fila nueva se envía sola, con debounce, sin esperar los 30 s', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    queue('products', 'p1');
    expect(t.attempts).toBe(0);
    await tick(1_000);
    expect(t.attempts).toBe(0);
    await tick(600);
    expect(t.sent.map(idsOf)).toEqual([['p1']]);
    sync.stop();
  });

  it('cada 30 s revisa la cola aunque nadie la avise', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    // Se agrega con el trigger apagado (como si el aviso se hubiera perdido).
    db.sqlite.exec('DROP TRIGGER temp.pos_outbox_kick_trg');
    queue('products', 'p1');
    await tick(29_000);
    expect(t.attempts).toBe(0);
    await tick(2_000);
    expect(t.sent.map(idsOf)).toEqual([['p1']]);
    sync.stop();
  });
});

describe('aviso de filas nuevas (trigger temporal)', () => {
  it('una transacción que escribe outbox y hace rollback no rompe nada y la pasada no envía esa fila', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    expect(() => db.sqlite.transaction(() => {
      db.sqlite.prepare("INSERT INTO outbox (entity, entity_id, op, payload, created_at) VALUES ('products','x','upsert','{\"id\":\"x\"}','now')").run();
      throw new Error('rollback a propósito');
    })()).toThrow('rollback a propósito');
    await tick(2_000);
    expect(t.attempts).toBe(0);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM outbox').get()).toEqual({ n: 0 });
    sync.stop();
  });

  it('la función no lanza aunque el servicio esté parado', () => {
    const cloud = makeCloud();
    const sync = makeSync(cloud, fakeTransport().transport);
    expect(() => queue('products', 'p1')).not.toThrow();
    sync.stop();
  });

  it('no es una migración: no queda en el archivo de la base', () => {
    makeSync(makeCloud(), null);
    const inMain = db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='pos_outbox_kick_trg'").all();
    const inTemp = db.sqlite.prepare("SELECT name FROM sqlite_temp_master WHERE type='trigger' AND name='pos_outbox_kick_trg'").all();
    expect(inMain).toEqual([]);
    expect(inTemp).toHaveLength(1);
  });
});

describe('errores de red', () => {
  it('una petición que falla no marca ninguna de sus filas; las anteriores confirmadas sí', async () => {
    const t = fakeTransport();
    const a = queue('products', 'p1'); queue('products', 'p2'); queue('sales', 's1'); queue('sales', 's2');
    t.onSend = (req) => (req.table === 'sales' ? new TransportError('red', '503') : null);
    const { sync } = await started(t);
    expect(sentIds()).toEqual([a, a + 1]);
    expect(pendingCount()).toBe(2);
    expect(sync.status().state).toBe('sin_internet');
    sync.stop();
  });

  it('espera 5 s, 10 s, 20 s… y vuelve a cero al primer éxito', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    t.onSend = () => new TransportError('red', null);
    const { sync } = await started(t, { flushEveryMs: 1_000_000 });
    expect(t.attempts).toBe(1);

    await tick(4_900); expect(t.attempts).toBe(1);
    await tick(200); expect(t.attempts).toBe(2); // 5 s
    await tick(9_700); expect(t.attempts).toBe(2);
    await tick(400); expect(t.attempts).toBe(3); // +10 s
    await tick(19_700); expect(t.attempts).toBe(3);
    await tick(400); expect(t.attempts).toBe(4); // +20 s

    t.onSend = null;
    await tick(40_100);
    expect(sentIds()).toHaveLength(1);
    expect(sync.status().state).toBe('al_dia');

    // Otra caída empieza de nuevo en 5 s.
    t.onSend = () => new TransportError('red', null);
    queue('products', 'p2');
    await tick(2_000);
    const before = t.attempts;
    t.onSend = null;
    await tick(5_100);
    expect(t.attempts).toBe(before + 1);
    sync.stop();
  });

  it('el tope de la espera es de 5 minutos', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    t.onSend = () => new TransportError('red', null);
    const { sync } = await started(t, { flushEveryMs: 1_000_000 });
    await tick(5_000 + 10_000 + 20_000 + 40_000 + 80_000 + 160_000 + 1_000); // 7 intentos
    const n = t.attempts;
    await tick(298_000);
    expect(t.attempts).toBe(n);
    await tick(3_000);
    expect(t.attempts).toBe(n + 1);
    sync.stop();
  });

  it('sin red no pierde nada y al volver envía todo en orden', async () => {
    const t = fakeTransport();
    for (const id of ['p1', 'p2', 'p3']) queue('products', id);
    queue('sales', 's1');
    t.onSend = () => new TransportError('red', null);
    const { sync } = await started(t);
    expect(pendingCount()).toBe(4);
    expect(t.sent).toEqual([]);

    t.onSend = null;
    await tick(5_100);
    expect(t.sent.map((s) => [s.table, idsOf(s)])).toEqual([['products', ['p1', 'p2', 'p3']], ['sales', ['s1']]]);
    expect(pendingCount()).toBe(0);
    sync.stop();
  });

  it('durante la espera, ni una fila nueva ni los 30 s disparan envíos', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    t.onSend = () => new TransportError('red', null);
    const { sync } = await started(t);
    const n = t.attempts;
    queue('products', 'p2');
    await tick(2_000);
    expect(t.attempts).toBe(n);
    sync.stop();
  });

  it('una excepción rara (no clasificada) se trata como red y no pierde la fila', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    t.transport.send = async () => { throw new TypeError('fetch failed'); };
    const { sync } = await started(t);
    expect(pendingCount()).toBe(1);
    expect(sync.status().state).toBe('sin_internet');
    sync.stop();
  });
});

describe('filas atoradas', () => {
  it('una fila que la nube rechaza queda atorada con su error y no frena a las demás', async () => {
    const t = fakeTransport();
    queue('products', 'p1'); queue('products', 'p2'); queue('products', 'p3'); queue('sales', 's1');
    t.onSend = (req) => (req.rows.some((r) => r['id'] === 'p2') ? new TransportError('permanente', '23502', 'null value in column "price_cents" violates not-null') : null);
    const { sync } = await started(t);

    const stuck = sync.stuck();
    expect(stuck).toHaveLength(1);
    expect(stuck[0]).toMatchObject({ entity: 'products', attempts: 1 });
    expect(stuck[0]!.error).toContain('23502');
    expect(stuck[0]!.error).not.toContain('price_cents');
    expect(Object.keys(stuck[0]!).sort()).toEqual(['attempts', 'createdAt', 'entity', 'error', 'id']);
    // p1, p3 y s1 sí llegaron.
    const delivered = t.sent.flatMap(idsOf);
    expect(delivered).toEqual(expect.arrayContaining(['p1', 'p3', 's1']));
    expect(delivered).not.toContain('p2');
    expect(sync.status()).toMatchObject({ state: 'al_dia', pending: 0, stuck: 1 });
    sync.stop();
  });

  it('una fila atorada no se vuelve a mandar sola', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    t.onSend = () => new TransportError('permanente', '42501', 'RLS');
    const { sync } = await started(t);
    const n = t.attempts;
    await tick(120_000);
    expect(t.attempts).toBe(n);
    sync.stop();
  });

  it('el admin reintenta: vuelve a la cola, sale, y queda en la auditoría', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    t.onSend = () => new TransportError('permanente', '42501', 'RLS');
    const { sync } = await started(t);
    expect(sync.status().stuck).toBe(1);

    t.onSend = null;
    sync.retryStuck();
    await tick(10);
    // La propia auditoría del reintento también viaja (audit_log).
    expect(t.sent.filter((x) => x.table === 'products').flatMap(idsOf)).toEqual(['p1']);
    expect(t.sent.some((x) => x.table === 'audit_log')).toBe(true);
    expect(sync.status()).toMatchObject({ pending: 0, stuck: 0 });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'nube.reintento'").get()).toEqual({ n: 1 });
    sync.stop();
  });

  it('reintentar solo algunos deja los demás atorados', async () => {
    const t = fakeTransport();
    const a = queue('products', 'p1'); queue('products', 'p2');
    t.onSend = () => new TransportError('permanente', '42501', 'RLS');
    const { sync } = await started(t);
    expect(sync.stuck()).toHaveLength(2);
    t.onSend = null;
    sync.retryStuck([a]);
    await tick(10);
    expect(sync.stuck().map((s) => s.id)).toEqual([a + 1]);
    sync.stop();
  });

  it('una entidad sin tabla espejo o una operación de borrado se atoran sin tumbar el resto', async () => {
    const t = fakeTransport();
    queue('drafts', 'd1');
    db.db.insert(outbox).values({ entity: 'products', entityId: 'x', op: 'delete', payload: { id: 'x' }, createdAt: 'now' }).run();
    queue('products', 'p1');
    const { sync } = await started(t);
    expect(sync.stuck().map((s) => s.entity)).toEqual(['drafts', 'products']);
    expect(t.sent.flatMap(idsOf)).toEqual(['p1']);
    sync.stop();
  });
});

describe('token', () => {
  it('guarda el refresh token NUEVO antes de usar la sesión nueva', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    const order: string[] = [];
    const cloud = makeCloud();
    connectLocally(cloud);
    const save = cloud.saveRefreshToken.bind(cloud);
    cloud.saveRefreshToken = (rt) => { order.push(`guardar:${rt}`); return save(rt); };
    const send = t.transport.send.bind(t.transport);
    t.transport.send = async (token, req) => { order.push(`usar:${token}`); return send(token, req); };
    const sync = makeSync(cloud, t.transport);
    sync.start();
    await tick(10);
    expect(order).toEqual(['guardar:refresh-token-secreto-1', 'usar:access-1']);
    expect(cloud.session()!.refreshToken).toBe('refresh-token-secreto-1');
    sync.stop();
  });

  it('si la app «muere» justo después de renovar, al arrancar sigue conectada con el token nuevo', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    const cloud1 = makeCloud();
    connectLocally(cloud1);
    // El transporte cae después de renovar: la app muere antes de enviar nada.
    const first = makeSync(cloud1, { ...t.transport, send: async () => { throw new Error('la app murió'); } } as SyncTransport);
    first.start();
    await tick(10);
    first.stop();
    expect(t.refreshes).toEqual([REFRESH0]);

    // Arranque nuevo: otro CloudService y otro SyncService sobre la misma base. El token viejo ya no sirve en la nube.
    const cloud2 = makeCloud();
    expect(cloud2.session()!.refreshToken).toBe('refresh-token-secreto-1');
    const second = makeSync(cloud2, t.transport);
    second.start();
    await tick(10);
    expect(t.refreshes).toEqual([REFRESH0, 'refresh-token-secreto-1']);
    expect(second.status().state).toBe('al_dia');
    expect(t.sent.flatMap(idsOf)).toEqual(['p1']);
    second.stop();
  });

  it('reutiliza el access token mientras sirva y lo renueva antes de que venza', async () => {
    const t = fakeTransport();
    const { sync } = await started(t, { flushEveryMs: 10 * 60_000, heartbeatEveryMs: 10 * 60_000 });
    expect(t.refreshes).toHaveLength(1); // el latido y el envío comparten la renovación
    queue('products', 'p1'); await tick(2_000);
    queue('products', 'p2'); await tick(2_000);
    expect(t.refreshes).toHaveLength(1);
    await tick(58 * 60_000); // el token dura 60 min; se renueva con 2 min de margen
    queue('products', 'p3'); await tick(2_000);
    expect(t.refreshes).toHaveLength(2);
    sync.stop();
  });

  it('un 401 renueva una vez y reintenta', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    let first = true;
    t.onSend = () => { if (first) { first = false; return new TransportError('auth', 'PGRST301'); } return null; };
    const { sync } = await started(t);
    expect(t.refreshes).toHaveLength(2);
    expect(t.sent.flatMap(idsOf)).toEqual(['p1']);
    expect(sync.status().state).toBe('al_dia');
    sync.stop();
  });

  it('dos renovaciones a la vez comparten una sola llamada', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    const { sync } = await started(t);
    expect(t.refreshes).toHaveLength(1);
    sync.stop();
  });
});

describe('sesión revocada', () => {
  it('refresh inválido: se detiene, pide reconectar y no manda nada más', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    t.onRefresh = () => new TransportError('sesion', 'refresh_token_not_found');
    const { sync } = await started(t);
    expect(sync.status().state).toBe('reconectar');
    expect(sync.needsReconnect()).toBe(true);
    expect(pendingCount()).toBe(1);
    const n = t.refreshes.length;
    queue('products', 'p2');
    await tick(5 * 60_000);
    expect(t.refreshes.length).toBe(n);
    expect(t.attempts).toBe(0);
    sync.stop();
  });

  it('un 401 que sigue después de renovar también pide reconectar', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    t.onSend = () => new TransportError('auth', 'PGRST301');
    const { sync } = await started(t);
    expect(sync.status().state).toBe('reconectar');
    sync.stop();
  });

  it('al reconectar con la misma tienda, reanuda y sale lo pendiente', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    t.onRefresh = () => new TransportError('sesion', 'refresh_token_not_found');
    const ref: { sync?: SyncService } = {};
    const cloud = makeCloud(() => ref.sync?.start(), () => ref.sync?.needsReconnect() ?? false);
    connectLocally(cloud);
    const sync = makeSync(cloud, t.transport);
    ref.sync = sync;
    sync.start();
    await tick(10);
    expect(sync.status().state).toBe('reconectar');

    // Reconexión (CloudService.connect con la misma tienda)
    t.onRefresh = null;
    const api: CloudApi = {
      signIn: async () => ({
        userId: 'u1', refreshToken: REFRESH0,
        isMobileUser: async () => false,
        ownedStore: async () => ({ id: STORE, name: 'Tienda' }),
        createStore: async () => { throw new Error('no debe crear'); },
        registerDevice: async () => ({ ok: true, replaced: 0 }),
      } satisfies CloudSession),
    };
    const reconnecting = new CloudService({
      settings, audit: db.audit, api, vault, log, currentOperatorId: () => null, deviceName: () => 'Caja test',
      onChange: () => sync.start(), needsReconnect: () => sync.needsReconnect(),
    });
    await reconnecting.connect(EMAIL, 'la-contrasena');
    await tick(10);
    expect(sync.status().state).toBe('al_dia');
    // p1 y la auditoría de la reconexión (audit_log).
    expect(t.sent.filter((x) => x.table === 'products').flatMap(idsOf)).toEqual(['p1']);
    sync.stop();
  });
});

describe('candado de tienda', () => {
  it('se escribe con la primera confirmación, no antes, y sobrevive a desconectar', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    t.onSend = () => new TransportError('red', null);
    const { cloud, sync } = await started(t);
    expect(settings.get('cloud_synced_store_id')).toBeNull();

    t.onSend = null;
    await tick(5_100);
    expect(settings.get('cloud_synced_store_id')).toBe(STORE);
    await cloud.disconnect();
    expect(settings.get('cloud_synced_store_id')).toBe(STORE);
    sync.stop();
  });
});

describe('latido', () => {
  it('late al arrancar y cada 60 s', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    expect(t.beats).toBe(1);
    await tick(60_000); expect(t.beats).toBe(2);
    await tick(60_000); expect(t.beats).toBe(3);
    sync.stop();
    await tick(120_000);
    expect(t.beats).toBe(3);
  });

  it('un equipo revocado pide reconectar', async () => {
    const t = fakeTransport();
    t.onBeat = () => ({ revokedAt: '2026-11-01T00:00:00Z' });
    const { sync } = await started(t);
    expect(sync.status().state).toBe('reconectar');
    sync.stop();
  });

  it('un equipo que ya no es de esta cuenta (sesión) pide reconectar', async () => {
    const t = fakeTransport();
    t.onBeat = () => new TransportError('sesion', 'P0002');
    const { sync } = await started(t);
    expect(sync.status().state).toBe('reconectar');
    sync.stop();
  });

  it('si el latido falla por red o porque la función aún no existe, el envío de datos sigue', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    t.onBeat = () => new TransportError('permanente', 'PGRST202', 'function not found');
    const { sync } = await started(t);
    expect(sync.status().state).toBe('al_dia');
    expect(t.sent.flatMap(idsOf)).toEqual(['p1']);
    t.onBeat = () => new TransportError('red', null);
    await tick(60_000);
    expect(sync.status().state).toBe('al_dia');
    sync.stop();
  });
});

describe('una sola caja por tienda (ADR-017)', () => {
  it('checkDevice: activo, y una revocada pasa a «Reconecta la nube» y bloquea', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    await expect(sync.checkDevice()).resolves.toBe('activo');
    expect(sync.blocked()).toBe(false);

    t.onBeat = () => ({ revokedAt: '2026-11-30T00:00:00Z' });
    await expect(sync.checkDevice()).resolves.toBe('revocado');
    expect(sync.blocked()).toBe(true);
    expect(sync.status().state).toBe('reconectar');
    await expect(sync.checkDevice()).resolves.toBe('revocado');
    sync.stop();
  });

  it('checkDevice sin internet no prueba nada (desconocido) ni bloquea', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    t.onBeat = () => new TransportError('red', null);
    await expect(sync.checkDevice()).resolves.toBe('desconocido');
    expect(sync.blocked()).toBe(false);
    sync.stop();
  });

  it('una caja revocada deja de enviar el outbox', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    t.onBeat = () => ({ revokedAt: '2026-11-30T00:00:00Z' });
    await sync.checkDevice();
    queue('products', 'p-nuevo');
    await sync.flush();
    await tick(5_000);
    expect(t.sent.flatMap(idsOf)).not.toContain('p-nuevo');
    expect(sync.status()).toMatchObject({ state: 'reconectar', pending: 1 });
    sync.stop();
  });

  it('releaseDevice libera el lugar con el access token', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    await expect(sync.releaseDevice()).resolves.toBe(true);
    expect(t.releases).toBe(1);
    sync.stop();
  });

  it('releaseDevice sin internet, o ya revocada, devuelve false sin lanzar', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    t.onRelease = () => new TransportError('red', null);
    await expect(sync.releaseDevice()).resolves.toBe(false);
    t.onRelease = null;
    t.onBeat = () => ({ revokedAt: '2026-11-30T00:00:00Z' });
    await sync.checkDevice();
    const before = t.releases;
    await expect(sync.releaseDevice()).resolves.toBe(false);
    expect(t.releases).toBe(before);
    sync.stop();
  });
});

describe('purga', () => {
  it('borra las enviadas de más de 30 días y deja lo demás', async () => {
    const t = fakeTransport();
    const old = queue('products', 'viejo'); const recent = queue('products', 'reciente'); const pending = queue('products', 'pendiente');
    const day = 24 * 3_600_000;
    db.db.update(outbox).set({ sentAt: new Date(Date.now() - 31 * day).toISOString() }).where(eq(outbox.id, old)).run();
    db.db.update(outbox).set({ sentAt: new Date(Date.now() - 29 * day).toISOString() }).where(eq(outbox.id, recent)).run();
    t.onSend = () => new TransportError('red', null); // para que la pendiente no salga y se pueda comprobar
    const { sync } = await started(t);
    const left = db.db.select({ id: outbox.id }).from(outbox).all().map((r) => r.id);
    expect(left).toContain(recent);
    expect(left).toContain(pending);
    expect(left).not.toContain(old);
    sync.stop();
  });
});

describe('estado', () => {
  it('avisa solo cuando cambia y nunca lleva datos', async () => {
    const t = fakeTransport();
    queue('products', 'p1');
    const { sync } = await started(t);
    const states = events.map((e) => e.state);
    expect(states).toContain('enviando');
    expect(states[states.length - 1]).toBe('al_dia');
    expect(new Set(events.map((e) => JSON.stringify(e))).size).toBe(events.length);
    expect(JSON.stringify(events)).not.toContain(SECRET_NAME);
    sync.stop();
  });

  it('muestra los pendientes mientras no hay internet', async () => {
    const t = fakeTransport();
    queue('products', 'p1'); queue('products', 'p2');
    t.onSend = () => new TransportError('red', null);
    const { sync } = await started(t);
    expect(sync.status()).toMatchObject({ state: 'sin_internet', pending: 2, stuck: 0 });
    sync.stop();
  });
});

describe('nada sensible en logs', () => {
  it('ni token, ni correo, ni el contenido de las filas, ni el mensaje crudo de la nube', async () => {
    const t = fakeTransport();
    queue('products', 'p1', { barcodes: ['7501055300001'] }); queue('products', 'p2'); queue('sales', 's1');
    let n = 0;
    t.onSend = (req) => {
      n += 1;
      if (n === 1) return new TransportError('red', '503', `boom ${REFRESH0} ${EMAIL}`);
      if (req.rows.some((r) => r['id'] === 'p2')) return new TransportError('permanente', '23505', `duplicate key value violates unique constraint "${SECRET_NAME}" Key (id)=(p2)`);
      return null;
    };
    const { sync } = await started(t);
    await tick(10_000);
    t.onBeat = () => new TransportError('red', null, `latido ${REFRESH0}`);
    await tick(60_000);
    t.onRefresh = () => new TransportError('sesion', 'x', `token ${REFRESH0}`);
    sync.retryStuck();
    await tick(10);

    const everything = JSON.stringify(logged) + JSON.stringify(sync.stuck()) + JSON.stringify(events);
    for (const secret of [REFRESH0, 'refresh-token-secreto', 'access-', EMAIL, SECRET_NAME, '7501055300001', 'boom']) {
      expect(everything).not.toContain(secret);
    }
    expect(logged.length).toBeGreaterThan(0);
    sync.stop();
  });
});

describe('otros servicios con la nube (E3): withAccessToken y afterPass', () => {
  it('da el access token vigente; varias llamadas a la vez renuevan UNA sola vez y el token nuevo se guarda antes de usarlo', async () => {
    const t = fakeTransport();
    const cloud = makeCloud();
    connectLocally(cloud);
    const sync = makeSync(cloud, t.transport);
    sync.start();
    const seen: string[] = [];
    let savedBeforeUse = true;
    const use = (token: string) => {
      // En cuanto se usa el token nuevo, el refresh token nuevo ya debe estar guardado (cifrado).
      if (cloud.session()?.refreshToken === REFRESH0) savedBeforeUse = false;
      seen.push(token);
      return Promise.resolve(token);
    };
    const results = await Promise.all([sync.withAccessToken(use), sync.withAccessToken(use), sync.withAccessToken(use)]);
    expect(new Set(results).size).toBe(1);
    expect(t.refreshes).toEqual([REFRESH0]); // una sola renovación aunque se pidió varias veces (y el envío también la usa)
    expect(savedBeforeUse).toBe(true);
    expect(cloud.session()?.refreshToken).toBe('refresh-token-secreto-1');
    expect(seen).toHaveLength(3);
  });

  it('si la nube responde 401, renueva una vez y reintenta con el token nuevo', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    const tokens: string[] = [];
    const result = await sync.withAccessToken(async (token) => {
      tokens.push(token);
      if (tokens.length === 1) throw new TransportError('auth', 'bad_jwt');
      return 'listo';
    });
    expect(result).toBe('listo');
    expect(tokens).toHaveLength(2);
    expect(tokens[1]).not.toBe(tokens[0]);
    expect(sync.needsReconnect()).toBe(false);
  });

  it('un 401 que sigue después de renovar pide reconectar; una sesión caída también', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    await expect(sync.withAccessToken(async () => { throw new TransportError('auth', 'bad_jwt'); })).rejects.toMatchObject({ kind: 'sesion' });
    expect(sync.needsReconnect()).toBe(true);

    const t2 = fakeTransport();
    const second = await started(t2);
    await expect(second.sync.withAccessToken(async () => { throw new TransportError('sesion', 'user_banned'); })).rejects.toMatchObject({ kind: 'sesion' });
    expect(second.sync.needsReconnect()).toBe(true);
  });

  it('un fallo de red se propaga tal cual y no pide reconectar', async () => {
    const t = fakeTransport();
    const { sync } = await started(t);
    await expect(sync.withAccessToken(async () => { throw new TransportError('red', null, 'fetch failed'); })).rejects.toMatchObject({ kind: 'red' });
    expect(sync.needsReconnect()).toBe(false);
  });

  it('sin sesión de la nube, o con «Reconecta la nube», lanza sesion sin llamar a nada', async () => {
    const t = fakeTransport();
    const cloud = makeCloud();
    const sync = makeSync(cloud, t.transport);
    const fn = vi.fn(async () => 'x');
    await expect(sync.withAccessToken(fn)).rejects.toMatchObject({ kind: 'sesion', code: 'SIN_NUBE' });

    connectLocally(cloud);
    t.onRefresh = () => new TransportError('sesion', 'refresh_token_not_found');
    sync.start();
    await tick(10);
    expect(sync.needsReconnect()).toBe(true);
    await expect(sync.withAccessToken(fn)).rejects.toMatchObject({ kind: 'sesion', code: 'RECONECTAR' });
    expect(fn).not.toHaveBeenCalled();
  });

  it('afterPass corre tras una pasada con internet y NO tras una pasada con falla de red', async () => {
    const t = fakeTransport();
    const afterPass = vi.fn(async () => undefined);
    const { sync } = await started(t, { afterPass });
    expect(afterPass).toHaveBeenCalled();

    afterPass.mockClear();
    t.onSend = () => new TransportError('red', null, 'fetch failed');
    queue('products', 'p-offline');
    await sync.flush();
    expect(afterPass).not.toHaveBeenCalled();
  });

  it('un error dentro de afterPass no tumba el envío', async () => {
    const t = fakeTransport();
    const afterPass = vi.fn(async () => { throw new Error('boom'); });
    const { sync } = await started(t, { afterPass });
    queue('products', 'p-after');
    await sync.flush();
    expect(pendingCount()).toBe(0);
    expect(logged.flat().join(' ')).toContain('error inesperado');
  });
});
