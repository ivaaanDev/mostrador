/// <reference types="electron-vite/node" />

// Configuración de build de main (apps/desktop/.env.local, ver .env.example). Solo la URL y la llave
// PUBLICABLE. La llave secreta no existe en esta app.
interface ImportMetaEnv {
  readonly MAIN_VITE_SUPABASE_URL?: string;
  readonly MAIN_VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
