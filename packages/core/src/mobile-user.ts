// Usuarios del celular: correo sintético y contraseña mínima.
// La caja y el celular usan estas funciones. La Edge Function `sync-user` trae una copia en
// `supabase/functions/_shared/mobile-email.ts`; una prueba exige que las dos den lo mismo.

import { normalizeText } from './text';

/** Contraseña mínima de quien entra desde el celular. Los usuarios solo de caja siguen con 6. */
export const MOBILE_PASSWORD_MIN = 8;
export const MOBILE_EMAIL_DOMAIN = 'pos.invalid';
const MAX_USERNAME = 40;

/** «José Pérez» → «jose.perez». Solo [a-z0-9.]. `null` si no queda nada. */
export function mobileUsername(name: string): string | null {
  const user = normalizeText(name)
    .replace(/\s+/gu, '.')
    .replace(/[^a-z0-9.]/gu, '')
    .replace(/\.{2,}/gu, '.')
    .replace(/^\./u, '')
    .slice(0, MAX_USERNAME)
    .replace(/\.$/u, '');
  return user === '' ? null : user;
}

/** `<usuario>.<codigo>@pos.invalid`, con el código de tienda en minúsculas. `null` si el nombre no da usuario. */
export function mobileEmail(name: string, storeCode: string): string | null {
  const user = mobileUsername(name);
  return user === null ? null : `${user}.${storeCode.trim().toLowerCase()}@${MOBILE_EMAIL_DOMAIN}`;
}

/** Otro usuario de la lista que da el mismo `<usuario>` que `candidate` (sin contar a `exceptId`). */
export function findMobileUsernameClash<T extends { readonly id: string; readonly name: string }>(
  users: readonly T[],
  candidate: string,
  exceptId?: string,
): T | null {
  const wanted = mobileUsername(candidate);
  if (wanted === null) return null;
  return users.find((u) => u.id !== exceptId && mobileUsername(u.name) === wanted) ?? null;
}

/** Mensaje de error si la contraseña no sirve para un usuario del celular; `null` si sirve. */
export function mobilePasswordCheck(password: string): string | null {
  return [...password].length >= MOBILE_PASSWORD_MIN
    ? null
    : `Para entrar desde el celular, la contraseña debe tener al menos ${MOBILE_PASSWORD_MIN} caracteres.`;
}
