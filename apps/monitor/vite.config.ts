import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { REGISTER_TYPE, workboxConfig } from './src/pwa.config';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: REGISTER_TYPE,
      includeAssets: ['icons/apple-touch-icon.png'],
      manifest: {
        name: 'Mostrador',
        short_name: 'Mostrador',
        description: 'Ventas, caja e inventario de la tienda en tiempo real.',
        lang: 'es-MX',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#edf0ec',
        theme_color: '#1d2b26',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: workboxConfig,
    }),
  ],
  server: { port: 5174 },
});
