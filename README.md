# Mostrador

Punto de venta para tienda de abarrotes.

Caja de escritorio para Windows que vende sin internet, más un monitor en el celular del dueño.

| Carpeta | Qué es |
|---|---|
| `apps/desktop` | **Escritorio**: la app de la caja (Electron) |
| `apps/monitor` | **Monitor**: página instalable en el celular (PWA) |
| `packages/core` | Reglas del negocio puras, con pruebas |
| `packages/contracts` | Contrato entre el proceso main y la ventana de la caja |
| `packages/ui` | Design system (tokens y componentes) |
| `supabase` | Esquema de la nube con RLS |
| `docs` | Arquitectura, decisiones, plan, trampas, reglas del negocio e investigación de interfaces |
| `e2e` | Pruebas de punta a punta de la caja |

Empieza por `docs/ARQUITECTURA.md` y `docs/PLAN.md`.

## Requisitos

- Windows 10/11 x64.
- **Node 24 LTS** (trae npm 11). Con Node 22 instala antes `npm i -g npm@11`: npm 10 no funciona con este proyecto.
- Git.

No se necesitan Visual Studio Build Tools ni Python: SQLite viene precompilado.

## Primeros pasos

```bash
npm install
npm run dev            # abre la caja con recarga en caliente
```

`npm install` descarga el binario de Electron (unos 100 MB) al final. Si alguna vez ves `Error: Electron uninstall`, corre `npx install-electron`. La caja pide crear la tienda y el PIN del administrador. En desarrollo aparece la pestaña **Diagnóstico** (F8) para probar a mano los problemas que no deben repetirse.

Monitor:

```bash
copy apps\monitor\.env.example apps\monitor\.env.local   # y llena los valores de Supabase
npm run dev:monitor    # http://localhost:5174
```

## Scripts

| Comando | Qué hace |
|---|---|
| `npm run dev` | Caja en desarrollo |
| `npm run dev:monitor` | Monitor en desarrollo |
| `npm run check` | Lint + tipos + pruebas de reglas |
| `npm run test:e2e` | Compila la caja y corre las pruebas de punta a punta |
| `npm run build` | Compila caja y monitor |
| `npm run dist:win` | Genera el instalador `Mostrador-Setup-<versión>.exe` |
| `npm run db:generate -w @pos/desktop` | Genera una migración después de editar `schema.ts` |

## Datos en la PC

`%APPDATA%\Mostrador\`:
- `datos\tienda.db`: la base de la tienda.
- `respaldos\`: automáticos cada 6 horas y antes de cada actualización.
- `logs\main.log`: el log, para soporte.

En desarrollo los datos van a `%APPDATA%\Mostrador (desarrollo)\` para no mezclarse con la app instalada; `POS_DATA_DIR=<carpeta>` usa otra carpeta.

## Reglas del código

- La ventana no usa Node, Electron ni la base de datos: todo pasa por `call()` (lint lo impide).
- Prohibido `alert`, `confirm`, `prompt` y `dialog.showMessageBox` directo (lint lo impide). Usa `AppDialog`/`ConfirmDialog` o `showMessage()`.
- Dinero en centavos y granel en gramos, siempre enteros.
- Un canal nuevo se declara en `@pos/contracts` y TypeScript obliga a implementarlo en `main/handlers.ts`.
- Commits con Conventional Commits.
