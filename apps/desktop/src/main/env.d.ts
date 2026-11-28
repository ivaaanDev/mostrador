/// <reference types="electron-vite/node" />

// Configuración de build de main (apps/desktop/.env.local, ver .env.example). Solo la URL y la llave
// PUBLICABLE. La llave secreta no existe en esta app.
interface ImportMetaEnv {
  readonly MAIN_VITE_SUPABASE_URL?: string;
  readonly MAIN_VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  /** Dirección del celular (la PWA). Opcional: sin ella no hay QR, solo el código de tienda. */
  readonly MAIN_VITE_MONITOR_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
