import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  findMobileUsernameClash, mobileEmail, mobilePasswordCheck, mobileUsername, MOBILE_PASSWORD_MIN,
} from './mobile-user';

describe('mobileUsername', () => {
  it('quita acentos, ñ y diéresis', () => {
    expect(mobileUsername('José Pérez')).toBe('jose.perez');
    expect(mobileUsername('Muñoz Güemes')).toBe('munoz.guemes');
  });
  it('espacios (también dobles y de las orillas) pasan a un punto', () => {
    expect(mobileUsername('  Ana   María  ')).toBe('ana.maria');
  });
  it('quita símbolos y no deja puntos juntos ni en las orillas', () => {
    expect(mobileUsername('Ana-María (caja 2)')).toBe('anamaria.caja.2');
    expect(mobileUsername('.ana..luz.')).toBe('ana.luz');
  });
  it('solo símbolos no da usuario', () => {
    expect(mobileUsername('***')).toBeNull();
    expect(mobileUsername('   ')).toBeNull();
  });
  it('máximo 40 y sin punto final', () => {
    const u = mobileUsername(`${'a'.repeat(39)} b`);
    expect(u).toBe('a'.repeat(39));
    expect(u!.length).toBeLessThanOrEqual(40);
  });
});

describe('mobileEmail', () => {
  it('<usuario>.<codigo>@pos.invalid con el código en minúsculas', () => {
    expect(mobileEmail('José Pérez', 'K7M4QX')).toBe('jose.perez.k7m4qx@pos.invalid');
  });
  it('sin usuario no hay correo', () => {
    expect(mobileEmail('???', 'K7M4QX')).toBeNull();
  });
});

describe('findMobileUsernameClash', () => {
  const users = [
    { id: '1', name: 'José Pérez' },
    { id: '2', name: 'Ana' },
  ];
  it('nombres distintos que dan el mismo usuario chocan', () => {
    expect(findMobileUsernameClash(users, 'jose  perez')?.id).toBe('1');
    expect(findMobileUsernameClash(users, 'Jose Pérez!')?.id).toBe('1');
    // Un guion se quita sin dejar punto: «Jose-Pérez» da «joseperez», que no choca con «jose.perez».
    expect(findMobileUsernameClash(users, 'Jose-Pérez')).toBeNull();
  });
  it('no choca consigo mismo ni con otros', () => {
    expect(findMobileUsernameClash(users, 'José Pérez', '1')).toBeNull();
    expect(findMobileUsernameClash(users, 'Luis')).toBeNull();
  });
});

describe('mobilePasswordCheck', () => {
  it('pide al menos 8 caracteres', () => {
    expect(MOBILE_PASSWORD_MIN).toBe(8);
    expect(mobilePasswordCheck('1234567')).not.toBeNull();
    expect(mobilePasswordCheck('12345678')).toBeNull();
  });
});

describe('copia de la Edge Function = @pos/core', () => {
  it('da el mismo usuario y correo y el mismo mínimo', async () => {
    const shared = await import('../../../supabase/functions/_shared/mobile-email');
    const names = ['José Pérez', 'Muñoz Güemes', '  Ana   María ', 'Ana-María (caja 2)', '***', '.a..b.', 'X'.repeat(60), 'Çağlar Öz', 'ÁÉÍÓÚ'];
    for (const n of names) {
      expect(shared.mobileUsername(n), n).toBe(mobileUsername(n));
      expect(shared.mobileEmail(n, ' K7M4QX '), n).toBe(mobileEmail(n, ' K7M4QX '));
    }
    expect(shared.MOBILE_PASSWORD_MIN).toBe(MOBILE_PASSWORD_MIN);
    expect(shared.MOBILE_EMAIL_DOMAIN).toBe('pos.invalid');
    // La copia no debe importar nada.
    const src = readFileSync(fileURLToPath(new URL('../../../supabase/functions/_shared/mobile-email.ts', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/^\s*import\s/m);
  });
});
