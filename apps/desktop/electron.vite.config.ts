import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

// Regla de empaquetado:
// - "dependencies" del package.json se quedan fuera del bundle (solo better-sqlite3, que es nativo).
// - Todo lo demás (incluidos los paquetes @pos/*, que son TypeScript sin compilar) se empaqueta.
//   Si un paquete del workspace se agrega a "dependencies", main truena al arrancar instalado.
export default defineConfig({
  main: {
    build: {
      externalizeDeps: true,
    },
  },
  preload: {
    build: {
      // Preload con sandbox: no puede hacer require() de node_modules, todo va en un solo archivo.
      externalizeDeps: false,
    },
  },
  renderer: {
    plugins: [react()],
  },
});
