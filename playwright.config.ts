import { defineConfig } from '@playwright/test';

// Pruebas de punta a punta de la app de caja (Electron). Corre con `npm run test:e2e`.
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  // Solo en CI: un reintento. Lo que pasa al segundo intento queda como «flaky» (el job sigue en verde, y sale en su
  // resumen con `scripts/e2e-summary.mjs`). En tu máquina no se reintenta: una falla se ve a la primera.
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['json', { outputFile: 'playwright-report/results.json' }]] : [['list']],
  use: {
    trace: 'retain-on-failure',
  },
});
