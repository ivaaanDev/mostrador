// sync-user · deja el usuario espejo del celular (Supabase Auth) como dice la fila de store_users.
//
// La llama la caja con la sesión de la cuenta de la tienda (owner). Es una CONCILIACIÓN: lee la fila y deja el espejo igual,
// así que reintentarla es seguro.
//   · activo y con acceso al celular → crea o actualiza el espejo (correo sintético, contraseña si viene), lo desbanea y lo liga;
//   · desactivado o sin acceso       → lo banea y cierra sus sesiones;
//   · cambió el nombre               → cambia el correo (en la siguiente llamada con acceso).
//
// La llave service_role vive SOLO en el entorno de esta función. La contraseña no se guarda ni se registra: nunca se
// escribe en logs, y los mensajes de error son textos fijos (jamás el mensaje de GoTrue ni el cuerpo de la petición).

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.117.2';
import { MOBILE_PASSWORD_MIN, mobileEmail, mobileUsername } from '../_shared/mobile-email.ts';

const MESSAGES = {
  METODO: 'Método no permitido.',
  PETICION: 'La petición no es válida.',
  SIN_SESION: 'Inicia sesión con la cuenta de la tienda.',
  SIN_PERMISO: 'Esta cuenta no es la dueña de esa tienda.',
  NO_ENCONTRADO: 'Ese usuario no existe en esa tienda.',
  FALTA_CONTRASENA: 'Falta la contraseña del usuario.',
  CONTRASENA_CORTA: `La contraseña debe tener al menos ${MOBILE_PASSWORD_MIN} caracteres.`,
  CONTRASENA_DEBIL: 'Esa contraseña es muy fácil de adivinar; usa otra.',
  NOMBRE_INVALIDO: 'El nombre no sirve para entrar desde el celular. Usa letras o números.',
  NOMBRE_REPETIDO: 'Otro usuario de la tienda da el mismo nombre de entrada en el celular.',
  CUENTA_DE_TIENDA: 'La cuenta de la tienda no puede ser un usuario del celular.',
  CORREO_OCUPADO: 'Ese nombre de entrada ya lo usa otra cuenta.',
  INTERNO: 'No se pudo completar. Inténtalo otra vez.',
} as const;
type Code = keyof typeof MESSAGES;

const STATUS: Record<Code, number> = {
  METODO: 405, PETICION: 400, SIN_SESION: 401, SIN_PERMISO: 403, NO_ENCONTRADO: 404, FALTA_CONTRASENA: 400,
  CONTRASENA_CORTA: 400, CONTRASENA_DEBIL: 422, NOMBRE_INVALIDO: 400, NOMBRE_REPETIDO: 409, CUENTA_DE_TIENDA: 409,
  CORREO_OCUPADO: 409, INTERNO: 500,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BAN_FOREVER = '876000h';

class Stop extends Error {
  constructor(readonly code: Code) { super(code); }
}

const json = (status: number, body: Record<string, unknown>): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const failure = (code: Code): Response => json(STATUS[code], { error: code, message: MESSAGES[code] });

interface StoreUserRow {
  id: string;
  name: string;
  active: boolean;
  mobile_access: boolean;
  auth_user_id: string | null;
}

/** Solo el código de GoTrue. Nunca su mensaje. */
const authCode = (err: unknown): string | null => {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : null;
};

async function isStoreMember(admin: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await admin.from('store_members').select('user_id').eq('user_id', userId).limit(1);
  if (error) throw new Stop('INTERNO');
  return (data?.length ?? 0) > 0;
}

async function reconcile(admin: SupabaseClient, storeId: string, userId: string, password: string | undefined) {
  // La fila se busca por (store_id, id) JUNTOS: el dueño de A no toca a un usuario de B aunque conozca su id.
  const { data: row, error: rowError } = await admin
    .from('store_users').select('id, name, active, mobile_access, auth_user_id')
    .eq('store_id', storeId).eq('id', userId).maybeSingle<StoreUserRow>();
  if (rowError) throw new Stop('INTERNO');
  if (!row) throw new Stop('NO_ENCONTRADO');

  const wanted = row.active && row.mobile_access;

  // ---------------------------------------------------------------- sin acceso: banear y cerrar sesiones
  if (!wanted) {
    if (row.auth_user_id === null) return { linked: false, banned: false };
    const { error } = await admin.auth.admin.updateUserById(row.auth_user_id, { ban_duration: BAN_FOREVER });
    if (error) throw new Stop('INTERNO');
    const { error: revokeError } = await admin.rpc('revoke_mobile_sessions', { p_user: row.auth_user_id });
    if (revokeError) throw new Stop('INTERNO');
    return { linked: true, banned: true };
  }

  // ---------------------------------------------------------------- con acceso: crear o actualizar
  if (password !== undefined && [...password].length < MOBILE_PASSWORD_MIN) throw new Stop('CONTRASENA_CORTA');

  const { data: store, error: storeError } = await admin.from('stores').select('code').eq('id', storeId).maybeSingle<{ code: string }>();
  if (storeError || !store) throw new Stop('INTERNO');
  const email = mobileEmail(row.name, store.code);
  if (email === null) throw new Stop('NOMBRE_INVALIDO');

  const wantedName = mobileUsername(row.name);
  const { data: others, error: othersError } = await admin
    .from('store_users').select('id, name').eq('store_id', storeId).eq('mobile_access', true).neq('id', userId);
  if (othersError) throw new Stop('INTERNO');
  if ((others ?? []).some((o: { name: string }) => mobileUsername(o.name) === wantedName)) throw new Stop('NOMBRE_REPETIDO');

  if (row.auth_user_id !== null) {
    // Ya hay espejo: nunca se toca una cuenta de tienda (owner), aunque estuviera mal ligada.
    if (await isStoreMember(admin, row.auth_user_id)) throw new Stop('CUENTA_DE_TIENDA');
    const { error } = await admin.auth.admin.updateUserById(row.auth_user_id, {
      email,
      email_confirm: true,
      ban_duration: 'none',
      ...(password !== undefined ? { password } : {}),
    });
    if (error) {
      const code = authCode(error);
      if (code === 'weak_password') throw new Stop('CONTRASENA_DEBIL');
      if (code === 'email_exists') throw new Stop('CORREO_OCUPADO');
      throw new Stop('INTERNO');
    }
    return { linked: true, banned: false };
  }

  if (password === undefined) throw new Stop('FALTA_CONTRASENA');
  const { data: created, error: createError } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (createError || !created.user) {
    const code = authCode(createError);
    if (code === 'weak_password') throw new Stop('CONTRASENA_DEBIL');
    if (code === 'email_exists') throw new Stop('CORREO_OCUPADO');
    throw new Stop('INTERNO');
  }
  const authUserId = created.user.id;
  const { error: linkError } = await admin.from('store_users').update({ auth_user_id: authUserId }).eq('store_id', storeId).eq('id', userId);
  if (linkError) {
    // No se deja una cuenta huérfana: si no se pudo ligar, se borra la que acabamos de crear.
    await admin.auth.admin.deleteUser(authUserId);
    throw new Stop('INTERNO');
  }
  return { linked: true, banned: false };
}

Deno.serve(async (req: Request): Promise<Response> => {
  try {
    if (req.method !== 'POST') return failure('METODO');

    let body: unknown;
    try { body = await req.json(); } catch { return failure('PETICION'); }
    const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    const { storeId, userId, password } = b;
    if (typeof storeId !== 'string' || !UUID.test(storeId) || typeof userId !== 'string' || !UUID.test(userId)) return failure('PETICION');
    if (password !== undefined && (typeof password !== 'string' || password.length === 0 || password.length > 64)) return failure('PETICION');

    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
    if (token === '') return failure('SIN_SESION');

    const url = Deno.env.get('SUPABASE_URL');
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !serviceKey) {
      console.error('[sync-user] falta la configuración del entorno');
      return failure('INTERNO');
    }
    const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

    // Quién llama: se verifica el JWT contra Auth (no se confía en lo que diga el cliente).
    const { data: caller, error: callerError } = await admin.auth.getUser(token);
    if (callerError || !caller.user) return failure('SIN_SESION');

    // Debe ser el OWNER de ESA tienda.
    const { data: owner, error: ownerError } = await admin
      .from('store_members').select('user_id').eq('store_id', storeId).eq('user_id', caller.user.id).eq('role', 'owner').limit(1);
    if (ownerError) return failure('INTERNO');
    if ((owner?.length ?? 0) === 0) return failure('SIN_PERMISO');

    const result = await reconcile(admin, storeId, userId, password as string | undefined);
    return json(200, { ok: true, ...result });
  } catch (err) {
    if (err instanceof Stop) return failure(err.code);
    // Solo el tipo: el mensaje de una librería podría traer el correo o la contraseña.
    console.error('[sync-user] error inesperado', err instanceof Error ? err.name : 'error');
    return failure('INTERNO');
  }
});
