import { mobileEmail } from '@pos/core';
import { describe, expect, it } from 'vitest';
import { initialStoreCode, loadProfile, MESSAGES, signIn, LoginError } from './auth';
import { emptyData, fakeSource } from './fake-source';

const store = { id: 's1', name: 'Abarrotes Lupita', code: 'K7M4QX' };
const user = (over: Partial<{ active: boolean; mobile_access: boolean; permissions: unknown }> = {}) => ({
  id: 'u1', name: 'Rosa Pérez', role: 'cajero' as const, permissions: ['caja.corte'], active: true, mobile_access: true, ...over,
});
const withProfile = (over = {}) => {
  const d = emptyData();
  d.userId = 'auth-1';
  d.profile = { user: user(over), store };
  return d;
};
const reason = async (p: Promise<unknown>): Promise<string> => p.then(() => 'OK', (e: unknown) => (e instanceof LoginError ? e.text : 'otro error'));

describe('inicio de sesión', () => {
  it('arma el correo con mobileEmail y entra', async () => {
    const src = fakeSource(withProfile());
    const profile = await signIn(src, { code: ' k7m4qx ', user: 'Rosa Pérez', password: 'clave-larga-1' });
    expect(src.calls.signIn).toEqual([{ email: mobileEmail('Rosa Pérez', 'K7M4QX'), password: 'clave-larga-1' }]);
    expect(src.calls.signIn[0]?.email).toBe('rosa.perez.k7m4qx@pos.invalid');
    expect(profile).toMatchObject({ id: 'u1', name: 'Rosa Pérez', permissions: ['caja.corte'], store });
  });

  it('recuerda el código de tienda', async () => {
    const saved: Record<string, string> = {};
    await signIn(fakeSource(withProfile()), { code: 'K7M4QX', user: 'rosa', password: 'x' }, { storage: { setItem: (k, v) => { saved[k] = v; } } });
    expect(Object.values(saved)).toEqual(['K7M4QX']);
  });

  it.each([
    ['invalid_credentials', MESSAGES.badCredentials],
    ['banned', MESSAGES.banned],
    ['network', MESSAGES.offline],
    ['unknown', MESSAGES.unknown],
  ] as const)('error %s → mensaje en español', async (failure, text) => {
    const d = withProfile();
    d.signInFailure = failure;
    expect(await reason(signIn(fakeSource(d), { code: 'K7M4QX', user: 'rosa', password: 'x' }))).toBe(text);
  });

  it('sin internet ni siquiera llama a la nube', async () => {
    const src = fakeSource(withProfile());
    expect(await reason(signIn(src, { code: 'K7M4QX', user: 'rosa', password: 'x' }, { online: false }))).toBe(MESSAGES.offline);
    expect(src.calls.signIn).toHaveLength(0);
  });

  it('código mal escrito o usuario sin letras', async () => {
    const src = fakeSource(withProfile());
    expect(await reason(signIn(src, { code: 'ABC', user: 'rosa', password: 'x' }))).toBe(MESSAGES.badCode);
    expect(await reason(signIn(src, { code: 'K7M4QX', user: '¿¿??', password: 'x' }))).toBe(MESSAGES.badUser);
    expect(src.calls.signIn).toHaveLength(0);
  });

  it('LA CUENTA DE LA TIENDA NO ENTRA: sin store_users ligado se cierra la sesión', async () => {
    const d = emptyData();
    d.userId = 'cuenta-de-la-tienda';
    d.profile = null;
    const src = fakeSource(d);
    expect(await reason(signIn(src, { code: 'K7M4QX', user: 'tienda', password: 'x' }))).toBe(MESSAGES.noAccess);
    expect(src.calls.signOut).toBe(1);
    expect(await src.currentUserId()).toBeNull();
  });

  it.each([
    [{ active: false }, MESSAGES.inactive],
    [{ mobile_access: false }, MESSAGES.noMobile],
  ])('usuario %j se rechaza y cierra la sesión', async (over, text) => {
    const src = fakeSource(withProfile(over));
    expect(await reason(loadProfile(src))).toBe(text);
    expect(src.calls.signOut).toBe(1);
  });

  it('un usuario de otra tienda se rechaza', async () => {
    const src = fakeSource(withProfile());
    expect(await reason(loadProfile(src, 'ZZZZZZ'))).toBe(MESSAGES.otherStore);
    expect(src.calls.signOut).toBe(1);
  });

  it('permisos que no son lista se leen como vacíos', async () => {
    const profile = await loadProfile(fakeSource(withProfile({ permissions: null })));
    expect(profile.permissions).toEqual([]);
  });
});

describe('código de tienda', () => {
  const store = { getItem: (k: string) => (k === 'mostrador.tienda' ? 'MMMMMM' : null) };
  it('viene de ?tienda= del QR', () => expect(initialStoreCode('?tienda=k7m4qx', store)).toBe('K7M4QX'));
  it('si el QR trae uno inválido, usa el recordado', () => expect(initialStoreCode('?tienda=010101', store)).toBe('MMMMMM'));
  it('sin nada, vacío; y un almacenamiento roto no truena', () => {
    expect(initialStoreCode('', { getItem: () => null })).toBe('');
    expect(initialStoreCode('', { getItem: () => { throw new Error('bloqueado'); } })).toBe('');
    expect(initialStoreCode('', null)).toBe('');
  });
});
