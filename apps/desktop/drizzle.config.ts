import { defineConfig } from 'drizzle-kit';

// `npm run db:generate -w @pos/desktop` compara schema.ts con las migraciones existentes
// y escribe una nueva en ./drizzle. Las migraciones se aplican solas al abrir la app.
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/main/db/schema.ts',
  out: './drizzle',
  casing: 'snake_case',
});
