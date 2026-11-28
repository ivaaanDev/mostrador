// COPIA de packages/core/src/mobile-user.ts (+ normalizeText de text.ts) para la Edge Function.
// Deno no importa fuera de supabase/functions/. Una prueba de Vitest (packages/core/src/mobile-user.test.ts)
// compara esta copia con la de @pos/core: si cambias una, cambia la otra.

export const MOBILE_PASSWORD_MIN = 8;
export const MOBILE_EMAIL_DOMAIN = 'pos.invalid';
const MAX_USERNAME = 40;

function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('es-MX')
    .replace(/\s+/gu, ' ')
    .trim();
}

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

export function mobileEmail(name: string, storeCode: string): string | null {
  const user = mobileUsername(name);
  return user === null ? null : `${user}.${storeCode.trim().toLowerCase()}@${MOBILE_EMAIL_DOMAIN}`;
}
