# AGENTS.md · Contrato para cualquier IA que trabaje en Mostrador

Léelo completo antes de proponer cambios. Si algo de una conversación anterior contradice este archivo, el código o `docs/`, gana el repo.

## Qué es

Mostrador: punto de venta para una tienda de abarrotes.
- **Caja:** app de escritorio para Windows (Electron) que vende sin internet.
- **Celular:** PWA con los mismos usuarios y permisos que la caja: reportes, corte, comandas, entradas y salidas de efectivo.
- **Nube:** Supabase, que replica los datos de la caja y lleva los comandos del celular a la caja.

## Fuente de verdad, en este orden

1. El código y las pruebas en `main`.
2. `docs/DECISIONES.md` (ADRs) y `docs/REGLAS-NEGOCIO.md`.
3. `docs/ESTADO.md`: qué está hecho, qué sigue, problemas conocidos.
4. `docs/ARQUITECTURA.md`, `docs/PLAN.md`, `docs/TRAMPAS.md`.
5. Conversaciones anteriores con cualquier IA: **no son fuente de verdad**.

Si encuentras una contradicción, dila y pregunta. No la resuelvas por tu cuenta.

## Stack (versiones fijadas; no las cambies sin un ADR)

| Capa | Tecnología |
|---|---|
| Runtime y paquetes | Node 24 LTS, npm 11 o más nuevo. Monorepo con npm workspaces: `apps/desktop`, `apps/monitor`, `packages/core`, `packages/contracts`, `packages/ui`, `supabase/`, `e2e/` |
| Caja | Electron 44, electron-vite 5, React 19, TypeScript 6.0 |
| Base local | better-sqlite3 13 (Node-API, **nunca se recompila**), Drizzle, zod 4 |
| Interfaz | React Aria Components con tokens propios (`@pos/ui`) |
| Celular | Vite 7, React, PWA, supabase-js |
| Pruebas | Vitest 4.1 (no 5), Playwright 1.6x |
| Entorno | Se desarrolla en Fedora. El instalador de Windows lo arma GitHub Actions en `windows-latest`. Nunca se usa Wine |

## Reglas de arquitectura

- La ventana de la caja no usa Node, Electron ni la base: todo pasa por `call()` con el contrato de `@pos/contracts`.
- main decide precios, totales y permisos. La ventana solo manda intenciones e identificadores.
- Dinero en centavos y granel en gramos, siempre enteros. Fecha de negocio en `America/Mexico_City`.
- Cada cambio que debe llegar a la nube se escribe en `outbox` en la misma transacción. Todo lleva UUID, así que reenviar no duplica.
- **Usuarios y contraseñas viven en la caja (SQLite, scrypt).** Quien usa el celular tiene además un usuario espejo en Supabase Auth, creado por la Edge Function `sync-user`. Los permisos vienen de un solo catálogo en `@pos/core`, y `has_permission()` en SQL debe coincidir con él (hay una prueba que lo verifica).
- Lo que el celular cambia en la caja (comanda, entrada, salida, cancelar comanda, cerrar corte) es un comando en `store_commands`. La caja lo valida otra vez y lo aplica.
- El celular nunca habla directo con la caja ni con la IP de otro equipo; todo pasa por Supabase.
- Atajos idénticos a los del sistema actual de la clienta. El mapa vive en `@pos/core`, con una prueba que falla si dos acciones comparten tecla.

## Prohibido siempre

- `alert`, `confirm`, `prompt` o `dialog.showMessageBox` directos: se usa `showMessage()`.
- Avisos que roben el foco (`win.focus()`, `show()`, modales mientras se escribe).
- Recargar la ventana con F5 o Ctrl+R. F5 y F10 se reenvían por IPC como atajos.
- La llave secreta de Supabase en el repo, la caja o el celular. Solo existe en el entorno de las Edge Functions.
- Leer, pegar o pedir archivos `.env` reales.
- Editar migraciones ya aplicadas. Los cambios de esquema van en una migración nueva.
- Dependencias nativas nuevas, cambiar versiones o cambiar la arquitectura sin un ADR aprobado.
- Desactivar, saltar o debilitar una prueba para que pase.
- Decir que una prueba pasó sin haberla corrido.

## Cómo trabajar una tarea

**Antes de programar, entrega:**
- qué entendiste;
- los archivos que vas a tocar;
- el plan;
- los riesgos;
- los criterios de aceptación.

Espera el OK.

**Al programar:**
- Toca solo los archivos de la tarea. No renombres ni «mejores» nada fuera de ella.
- Entrega **archivos completos** de lo que cambiaste (no fragmentos sueltos), con su ruta.
- No inventes archivos, funciones, canales IPC ni tablas. Si necesitas ver un archivo, pídelo.

**Al terminar, entrega:**
1. los archivos cambiados, con su ruta;
2. las pruebas nuevas o ajustadas;
3. qué debe correr Ivan: `npm run check`, `npm run test:e2e` y las pruebas a mano;
4. qué hay que actualizar en `docs/` (ADR, REGLAS-NEGOCIO, TRAMPAS, ESTADO);
5. el commit sugerido, en formato Conventional Commits.

## Textos y diseño

- Interfaz y documentos en español de México: frases cortas, sin tecnicismos para el cajero.
- Identificadores de código en inglés, salvo los términos de dominio que ya existen.
- Colores y tipografía solo desde los tokens de `@pos/ui`. No se inventan colores.
