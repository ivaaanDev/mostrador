import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Reglas que vuelven imposibles (o muy visibles) los errores de Koko's POS.
export default defineConfig(
  {
    ignores: ['**/node_modules/**', '**/out/**', '**/dist/**', '**/release/**', '**/drizzle/**', 'test-results/**', 'playwright-report/**'],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      // alert/confirm/prompt dejan la ventana sin foco de teclado en Windows. Usa AppDialog / ConfirmDialog.
      'no-alert': 'error',
      'no-restricted-properties': ['error',
        { object: 'dialog', property: 'showMessageBox', message: 'Usa showMessage() de main/dialogs.ts: devuelve el foco a la ventana.' },
        { object: 'dialog', property: 'showMessageBoxSync', message: 'Usa showMessage() de main/dialogs.ts: devuelve el foco a la ventana.' },
        { object: 'location', property: 'reload', message: 'La ventana no se recarga: el estado vive en main.' },
      ],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}', 'apps/monitor/src/**/*.{ts,tsx}', 'packages/ui/src/**/*.tsx'],
    extends: [reactHooks.configs.flat['recommended-latest']],
    languageOptions: { globals: globals.browser },
  },
  {
    // La ventana de la caja no toca Node, Electron ni la base de datos: todo pasa por window.pos.
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['electron', 'node:*', 'better-sqlite3', 'drizzle-orm', 'drizzle-orm/*', 'zod'],
          message: 'La ventana no usa Node ni la base: pide a main por IPC (lib/ipc.ts).',
        }],
      }],
    },
  },
  {
    files: ['apps/desktop/src/main/**/*.ts', 'apps/desktop/src/preload/**/*.ts', 'e2e/**/*.ts', '**/*.config.{ts,mjs}'],
    languageOptions: { globals: globals.node },
  },
);
