// Service worker del monitor. Solo guarda los archivos de la app (para abrirla rápido e instalarla):
// NUNCA respuestas de Supabase (datos, sesión, Realtime ni funciones). Por eso no hay `runtimeCaching`.
// Una versión nueva llega sola a los teléfonos: la app la busca al abrir, al volver a ella y cada hora, y avisa
// «Hay una versión nueva» (registerType 'prompt': no recarga sola una comanda a medio escribir).

export const REGISTER_TYPE = 'prompt' as const;

/** Cada cuánto busca una versión nueva la app que sigue abierta. */
export const UPDATE_CHECK_MS = 60 * 60_000;

export const workboxConfig = {
  globPatterns: ['**/*.{js,css,html,woff2,png,svg,ico,webmanifest}'],
  navigateFallback: '/index.html',
  // Nada que no sea de la app pasa por el service worker.
  navigateFallbackDenylist: [/^\/(rest|auth|realtime|functions|storage)\//u],
  cleanupOutdatedCaches: true,
  clientsClaim: true,
};
