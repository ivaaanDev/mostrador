// Contraseñas con scrypt (incluido en Node, sin módulo nativo). Formato: scrypt$N$r$p$sal$hash (base64).
// Es el mismo formato que usaba el PIN, así que un hash viejo sigue verificándose.
// Lo que protege la contraseña es el bloqueo por intentos (auth.ts) y que la base no sale de la PC.
// Nunca se escribe una contraseña ni su hash en logs, respuestas IPC, bitácora ni outbox.

import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;
/** Tope de N y r que se aceptan de un hash guardado: una base dañada no debe poder agotar la memoria. */
const MAX_N = 1 << 20;
const MAX_R = 16;

const scrypt = (password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, options, (err, key) => (err ? reject(err) : resolve(key)));
  });

/** NFC: la misma contraseña escrita con otro teclado (é suelta o e + acento) debe dar el mismo hash. */
const normalize = (password: string): string => password.normalize('NFC');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(normalize(password), salt, KEYLEN, { N, r: R, p: P });
  return ['scrypt', N, R, P, salt.toString('base64'), hash.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, saltB64, hashB64] = stored.split('$');
  if (alg !== 'scrypt' || !n || !r || !p || !saltB64 || !hashB64) return false;
  const params = { N: Number(n), r: Number(r), p: Number(p) };
  const valid = Number.isInteger(params.N) && params.N >= 2 && params.N <= MAX_N && (params.N & (params.N - 1)) === 0
    && Number.isInteger(params.r) && params.r >= 1 && params.r <= MAX_R
    && Number.isInteger(params.p) && params.p >= 1 && params.p <= 4;
  if (!valid) return false;
  const expected = Buffer.from(hashB64, 'base64');
  if (expected.length === 0) return false;
  const actual = await scrypt(normalize(password), Buffer.from(saltB64, 'base64'), expected.length, params);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

let decoy: Promise<string> | null = null;

/** Hash de relleno: se verifica cuando el usuario no existe, para que tarde lo mismo que uno real. */
export const decoyHash = (): Promise<string> => (decoy ??= hashPassword(randomBytes(16).toString('hex')));
