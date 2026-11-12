// ¿Lo que cayó en el campo de contraseña fue un lector de código de barras?
// Pura (sin DOM). Es solo una comodidad de la pantalla: la seguridad real es el bloqueo por intentos en main.
//
// Es lectura solo si se cumplen las tres:
//   - trae 8 caracteres o más (una contraseña de 6 tecleada rápido NO es escaneo y sí se envía);
//   - todos los intervalos entre teclas, incluido el del Enter, caben en `maxGapMs`;
//   - termina en Enter.

export const PASSWORD_SCAN_MIN_LENGTH = 8;

export interface PasswordKey {
  /** `event.key`: un carácter o 'Enter'. */
  readonly key: string;
  /** Marca de tiempo en ms (`event.timeStamp`). */
  readonly at: number;
}

export function isPasswordScan(keys: readonly PasswordKey[], maxGapMs: number): boolean {
  const last = keys.at(-1);
  if (last?.key !== 'Enter') return false;
  if (keys.length - 1 < PASSWORD_SCAN_MIN_LENGTH) return false;
  return keys.every((k, i) => i === 0 || k.at - (keys[i - 1] as PasswordKey).at <= maxGapMs);
}
