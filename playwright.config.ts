import { defineConfig } from '@playwright/test';

// Pruebas de punta a punta de la app de caja (Electron). Corre con `npm run test:e2e`.
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
  },
});
