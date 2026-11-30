// Inicio de sesión del celular: código de tienda + usuario + contraseña. El correo es sintético (`mobileEmail`).
// Requisito de la E1: la cuenta de la tienda NUNCA entra desde el celular. Si la cuenta no está ligada a un
// `store_users` activo, con acceso y de esa tienda, se cierra la sesión y se dice por qué.

import { mobileEmail } from '@pos/core';
import type { AuthFailure, MonitorSource } from './source';
import type { Profile } from './types';

export const STORE_CODE_RE = /^[2-9A-HJKMNP-Z]{6}$/;
const CODE_KEY = 'mostrador.tienda';

export const MESSAGES = {
  badCredentials: 'Usuario o contraseña incorrectos.',
  banned: 'Tu usuario está desactivado. Habla con el administrador.',
  offline: 'Sin internet. Revisa tu conexión.',
  unknown: 'No se pudo entrar. Intenta de nuevo.',
  badCode: 'El código de la tienda tiene 6 letras y números. Pídelo al administrador.',
  badUser: 'Escribe tu usuario como lo ves en la caja.',
  noAccess: 'Esta cuenta no tiene acceso desde el celular. Entra con tu usuario de la caja.',
  inactive: 'Tu usuario está desactivado. Habla con el administrador.',
  noMobile: 'Tu usuario ya no tiene acceso desde el celular. Habla con el administrador.',
  otherStore: 'Este usuario es de otra tienda. Revisa el código.',
} as const;

export class LoginError extends Error {
  constructor(readonly text: string) {
    super(text);
    this.name = 'LoginError';
  }
}

export const normalizeStoreCode = (raw: string): string => raw.trim().toUpperCase();

export function authFailureMessage(failure: AuthFailure, online: boolean = true): string {
  if (!online || failure === 'network') return MESSAGES.offline;
  if (failure === 'invalid_credentials') return MESSAGES.badCredentials;
  if (failure === 'banned') return MESSAGES.banned;
  return MESSAGES.unknown;
}

/** El código de `?tienda=` (QR) o, si no viene, el último que se usó. */
export function initialStoreCode(search: string, storage: Pick<Storage, 'getItem'> | null): string {
  const fromUrl = normalizeStoreCode(new URLSearchParams(search).get('tienda') ?? '');
  if (STORE_CODE_RE.test(fromUrl)) return fromUrl;
  try {
    const saved = normalizeStoreCode(storage?.getItem(CODE_KEY) ?? '');
    return STORE_CODE_RE.test(saved) ? saved : '';
  } catch {
    return '';
  }
}

export function rememberStoreCode(code: string, storage: Pick<Storage, 'setItem'> | null): void {
  try { storage?.setItem(CODE_KEY, code); } catch { /* sin almacenamiento: se pide otra vez */ }
}

/** Perfil de la sesión que ya existe; si la cuenta no sirve, cierra la sesión y lanza `LoginError`. */
export async function loadProfile(source: MonitorSource, expectedCode?: string): Promise<Profile> {
  const userId = await source.currentUserId();
  if (!userId) throw new LoginError(MESSAGES.unknown);
  const found = await source.profileRow(userId);
  const reject = async (text: string): Promise<never> => {
    await source.signOut();
    throw new LoginError(text);
  };
  if (!found) return reject(MESSAGES.noAccess);
  const { user, store } = found;
  if (!user.active) return reject(MESSAGES.inactive);
  if (!user.mobile_access) return reject(MESSAGES.noMobile);
  if (expectedCode && store.code.toUpperCase() !== expectedCode.toUpperCase()) return reject(MESSAGES.otherStore);
  const permissions = Array.isArray(user.permissions) ? user.permissions.filter((p): p is string => typeof p === 'string') : [];
  return { id: user.id, name: user.name, role: user.role, permissions, store };
}

export async function signIn(
  source: MonitorSource,
  input: { readonly code: string; readonly user: string; readonly password: string },
  deps: { readonly online?: boolean; readonly storage?: Pick<Storage, 'setItem'> | null } = {},
): Promise<Profile> {
  const code = normalizeStoreCode(input.code);
  if (!STORE_CODE_RE.test(code)) throw new LoginError(MESSAGES.badCode);
  const email = mobileEmail(input.user, code);
  if (email === null) throw new LoginError(MESSAGES.badUser);
  if (deps.online === false) throw new LoginError(MESSAGES.offline);
  const { failure } = await source.signIn(email, input.password);
  if (failure) throw new LoginError(authFailureMessage(failure, deps.online ?? true));
  const profile = await loadProfile(source, code);
  rememberStoreCode(code, deps.storage ?? null);
  return profile;
}
