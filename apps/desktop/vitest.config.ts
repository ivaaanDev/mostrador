import { defineConfig } from 'vitest/config';

// Casi todas las pruebas de la caja hacen trabajo real: base en disco con synchronous=FULL, migraciones, scrypt,
// respaldos con integrity_check. En el disco del runner de Windows, los 5 s por omisión de Vitest no alcanzan.
// Esto NO es un umbral de la app: los de rendimiento (50, 100 y 200 ms) van dentro de cada prueba.
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
