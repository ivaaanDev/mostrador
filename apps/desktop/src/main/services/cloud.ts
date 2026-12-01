// Conexión de esta PC con la nube (Supabase), con la cuenta de la tienda.
//
// Solo activa: inicia sesión, guarda cuál es la tienda y el refresh token CIFRADO, y se puede desconectar.
// Todavía no sincroniza nada (eso es la E2). La contraseña no se guarda: se usa una vez y se descarta.
//
// El token vive en `settings.cloud_session`, cifrado con safeStorage (DPAPI en Windows). Nunca va en texto
// plano, en logs, en respuestas IPC ni en la auditoría. Si el equipo no puede cifrar, no se conecta.

import type { CloudStatus } from '@pos/contracts';
import type { Audit } from './audit';
import type { Settings } from './settings';
import type { Logger } from '../log';
import { otherDeviceMessage } from '@pos/core';
import { PosError } from '../errors';

/** Lo que se guarda (cifrado) de la sesión de la nube. */
interface StoredSession {
  readonly storeId: string;
  readonly storeName: string;
  readonly email: string;
  readonly userId: string;
  readonly refreshToken: string;
  /** Código corto de la tienda (E3). Las sesiones guardadas antes de la E3 no lo traen: se pide una vez. */
  readonly storeCode?: string;
}

/** Sesión ya iniciada con la cuenta. Las llamadas van con sus permisos (RLS), nunca con la llave secreta. */
export interface CloudSession {
  readonly userId: string;
  readonly refreshToken: string;
  /** ¿Es un usuario espejo del celular (store_users)? Esos no pueden activar una caja. */
  isMobileUser(): Promise<boolean>;
  /** Tienda de la que esta cuenta es dueña, si ya existe. */
  ownedStore(): Promise<{ id: string; name: string; code?: string } | null>;
  createStore(name: string): Promise<{ id: string; name: string; code?: string }>;
  /**
   * Registra (o reactiva) el equipo. Una tienda tiene UN equipo activo (ADR-017): si ya hay otro y no se pide
   * `replace`, responde `ok: false` con el último latido del otro (segundos, por la hora del servidor).
   * Con `replace`, la nube revoca al otro y registra este en una sola operación.
   */
  registerDevice(input: { storeId: string; deviceId: string; name: string; replace: boolean }):
    Promise<{ ok: true; replaced: number } | { ok: false; idleSeconds: number | null }>;
}

export interface CloudApi {
  signIn(email: string, password: string): Promise<CloudSession>;
}

/** Cifrado del sistema. `encrypt` devuelve base64. */
export interface Vault {
  isAvailable(): boolean;
  encrypt(text: string): string;
  decrypt(base64: string): string;
}

export interface CloudDeps {
  readonly settings: Settings;
  readonly audit: Audit;
  /** `null` si esta versión no trae la URL y la llave publicable. */
  readonly api: CloudApi | null;
  readonly vault: Vault;
  readonly log: Logger;
  readonly currentOperatorId: () => string | null;
  /** Nombre con el que se registra este equipo. */
  readonly deviceName: () => string;
  /** La sincronización pidió «Reconecta la nube»: se permite volver a entrar con la misma tienda. */
  readonly needsReconnect?: () => boolean;
  /** Se conectó, se reconectó o se desconectó: la sincronización debe arrancar o parar. */
  readonly onChange?: () => void;
  /** Dirección del celular (MAIN_VITE_MONITOR_URL). Sin ella no hay QR, solo el código de tienda. */
  readonly monitorUrl?: string | null;
  /**
   * Libera el lugar de esta caja en la nube (ADR-017). Lo da el arranque con `SyncService`, que es el único dueño del
   * token. Devuelve false si no se pudo (sin internet, tiempo agotado). Nunca lanza.
   */
  readonly releaseDevice?: () => Promise<boolean>;
}

const OTHER_STORE = 'Esta caja ya se sincronizó con otra tienda.';

export class CloudService {
  #busy = false;

  constructor(private readonly deps: CloudDeps) {}

  /** Sin red: lee la sesión guardada. Nunca devuelve el token. */
  status(): CloudStatus {
    const stored = this.#read();
    return {
      configured: this.deps.api !== null,
      connected: stored !== null,
      storeName: stored?.storeName ?? null,
      email: stored?.email ?? null,
      storeCode: stored?.storeCode ?? null,
      mobileUrl: stored?.storeCode ? mobileUrl(this.deps.monitorUrl ?? null, stored.storeCode) : null,
    };
  }

  async connect(email: string, password: string, opts: { replace?: boolean } = {}): Promise<CloudStatus> {
    const { api, vault, settings } = this.deps;
    if (!api) throw new PosError('VALIDACION', 'Esta versión no tiene la nube configurada.');
    if (!vault.isAvailable()) {
      throw new PosError('VALIDACION', 'Este equipo no puede guardar la sesión de forma segura, así que no se conecta.');
    }
    const existing = this.#read();
    const reconnecting = existing !== null && (this.deps.needsReconnect?.() ?? false);
    if (settings.get('cloud_session') !== null && !reconnecting) {
      throw new PosError('CONFLICTO', 'Esta caja ya está conectada. Desconéctala primero.');
    }
    const deviceId = settings.get('device_id');
    const storeName = settings.get('store_name');
    if (!deviceId || !storeName) throw new PosError('VALIDACION', 'La tienda no está configurada.');
    if (this.#busy) throw new PosError('CONFLICTO', 'Ya se está conectando. Espera un momento.');

    this.#busy = true;
    try {
      const session = await api.signIn(email.trim(), password);
      if (await session.isMobileUser()) {
        throw new PosError('VALIDACION', 'Esa cuenta es de un usuario del celular. Entra con la cuenta de la tienda.');
      }
      const owned = await session.ownedStore();
      // Una caja no mezcla tiendas. Se revisa ANTES de crear tienda o registrar el equipo.
      const locked = settings.get('cloud_synced_store_id');
      if (locked !== null && (owned === null || owned.id !== locked)) throw new PosError('CONFLICTO', OTHER_STORE);
      if (reconnecting && owned?.id !== existing.storeId) throw new PosError('CONFLICTO', OTHER_STORE);
      const store = owned ?? (await session.createStore(storeName));
      const registered = await session.registerDevice({
        storeId: store.id, deviceId, name: this.deps.deviceName(), replace: opts.replace === true,
      });
      // Otra caja ya está conectada: no se guarda nada y la ventana pregunta si se reemplaza.
      if (!registered.ok) throw new PosError('OTRA_CAJA', otherDeviceMessage(registered.idleSeconds));

      const stored: StoredSession = {
        storeId: store.id, storeName: store.name, email: email.trim(), userId: session.userId, refreshToken: session.refreshToken,
        ...(store.code ? { storeCode: store.code } : {}),
      };
      settings.set('cloud_session', vault.encrypt(JSON.stringify(stored)));
      settings.set('mode', 'nube');
      this.deps.audit({
        action: registered.replaced > 0 ? 'nube.caja_reemplazada' : reconnecting ? 'nube.reconectada' : 'nube.conectada', operatorId: this.deps.currentOperatorId(), data: { tiendaNube: store.id },
      });
      this.deps.onChange?.();
      return this.status();
    } catch (err) {
      if (err instanceof PosError) throw err;
      // Solo el tipo de error: el mensaje de una librería podría traer el correo o el token.
      this.deps.log.error('[nube] no se pudo conectar', err instanceof Error ? err.name : 'error');
      throw new PosError('INTERNO', 'No se pudo conectar con la nube. Revisa el internet e inténtalo otra vez.');
    } finally {
      this.#busy = false;
    }
  }

  /**
   * Borra la sesión guardada. Los datos de la caja no se tocan. Con internet, antes libera el lugar de esta caja en la
   * nube (ADR-017); sin internet solo desconecta en local y el reemplazo de otra caja lo cubre.
   */
  async disconnect(): Promise<CloudStatus> {
    const { settings } = this.deps;
    const had = settings.get('cloud_session') !== null;
    let released = false;
    if (had && this.deps.releaseDevice) {
      try { released = await this.deps.releaseDevice(); } catch { released = false; }
    }
    settings.delete('cloud_session');
    settings.set('mode', 'local');
    if (had) {
      this.deps.audit({ action: 'nube.desconectada', operatorId: this.deps.currentOperatorId(), data: { liberada: released } });
    }
    this.deps.onChange?.();
    return this.status();
  }

  /**
   * Guarda el refresh token NUEVO (cifrado, síncrono). La sincronización lo llama apenas el servidor rota el token
   * y ANTES de usar la sesión nueva: si la app muere justo después, al arrancar sigue conectada.
   * Devuelve false si ya no hay sesión (se desconectó mientras renovaba).
   */
  saveRefreshToken(refreshToken: string): boolean {
    const stored = this.#read();
    if (stored === null) return false;
    this.deps.settings.set('cloud_session', this.deps.vault.encrypt(JSON.stringify({ ...stored, refreshToken })));
    return true;
  }

  /** Guarda el código de tienda en una sesión que no lo traía (cifrado, síncrono). false si ya no hay sesión. */
  saveStoreCode(storeCode: string): boolean {
    const stored = this.#read();
    if (stored === null) return false;
    this.deps.settings.set('cloud_session', this.deps.vault.encrypt(JSON.stringify({ ...stored, storeCode })));
    return true;
  }

  /** La sesión guardada, para la sincronización (E2). Solo dentro de main. */
  session(): StoredSession | null {
    return this.#read();
  }

  #read(): StoredSession | null {
    const raw = this.deps.settings.get('cloud_session');
    if (raw === null) return null;
    try {
      const parsed: unknown = JSON.parse(this.deps.vault.decrypt(raw));
      if (typeof parsed !== 'object' || parsed === null) return null;
      const s = parsed as Record<string, unknown>;
      if (['storeId', 'storeName', 'email', 'userId', 'refreshToken'].some((k) => typeof s[k] !== 'string')) return null;
      // Una sesión anterior a la E3 no trae el código; uno que no sea texto se ignora.
      const { storeCode, ...rest } = parsed as StoredSession & { storeCode?: unknown };
      return typeof storeCode === 'string' ? { ...rest, storeCode } : rest;
    } catch {
      // No se puede descifrar (otro usuario de Windows, otra PC): se trata como no conectada.
      return null;
    }
  }
}

/** `<direccion>?tienda=<codigo>`. Solo http(s). Conserva otros parámetros de la dirección. Sin dirección válida, null. */
export function mobileUrl(base: string | null, storeCode: string): string | null {
  if (!base || base.trim() === '') return null;
  try {
    const url = new URL(base.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.searchParams.set('tienda', storeCode);
    return url.toString();
  } catch {
    return null;
  }
}
