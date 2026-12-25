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
| `npm run dist:win` | Genera el instalador `Mostrador-Setup-<versión>.exe` (solo Windows, sin publicar) |
| `node scripts/check-fuses.mjs` | Revisa el `.exe` empaquetado: fuses, que no corra como Node y que arranque |
| `npm run db:generate -w @pos/desktop` | Genera una migración después de editar `schema.ts` |

## Datos en la PC

`%APPDATA%\Mostrador\`:
- `datos\tienda.db`: la base de la tienda.
- `respaldos\`: copia interna de cada respaldo, y la que se hace antes de migrar la base al actualizar (`antes-de-actualizar-*.db`).
- `logs\main.log`: el log, para soporte.

Los **respaldos** se hacen solos una vez al día y cada vez que se cierra el corte (también desde el celular), con la API de respaldo de SQLite (nunca copiando el archivo con la base abierta). Cada uno se guarda dos veces: aquí y en una **carpeta fuera de los datos de la app**, por omisión `Documentos\Mostrador\Respaldos`. La admin puede elegir otra (una USB, una carpeta de OneDrive) en la pestaña **Respaldos**. Se conservan los últimos 30 de cada carpeta. Si la carpeta elegida no está disponible (USB desconectada), Mostrador respalda en la de por omisión y lo avisa; la venta nunca se detiene.

### Restaurar un respaldo

Restaurar **no** va en la app a propósito: es un paso delicado y poco frecuente.

1. Cierra Mostrador por completo (que no quede en la barra de tareas).
2. Abre `%APPDATA%\Mostrador\datos\` y **mueve** `tienda.db` a otra carpeta (no lo borres: es lo que hay que guardar si algo sale mal). Borra también `tienda.db-wal` y `tienda.db-shm` si existen.
3. Copia el respaldo que quieras (de `Documentos\Mostrador\Respaldos`, de tu USB o de `%APPDATA%\Mostrador\respaldos`) a esa carpeta `datos\` y renómbralo a `tienda.db`.
4. Abre Mostrador. Al arrancar revisa la base (y si hace falta migrarla, respalda antes y la protege, ver A2). Si algo no cuadra, avisa y no abre una base dañada.
5. Las ventas hechas después de la fecha del respaldo no están en él. Si la caja estaba conectada a la nube, esas filas ya se enviaron.

En desarrollo los datos van a `%APPDATA%\Mostrador (desarrollo)\` para no mezclarse con la app instalada; `POS_DATA_DIR=<carpeta>` usa otra carpeta.

## Reglas del código

- La ventana no usa Node, Electron ni la base de datos: todo pasa por `call()` (lint lo impide).
- Prohibido `alert`, `confirm`, `prompt` y `dialog.showMessageBox` directo (lint lo impide). Usa `AppDialog`/`ConfirmDialog` o `showMessage()`.
- Dinero en centavos y granel en gramos, siempre enteros.
- Un canal nuevo se declara en `@pos/contracts` y TypeScript obliga a implementarlo en `main/handlers.ts`.
- Commits con Conventional Commits.

## Instalar y actualizar

El instalador es `Mostrador-Setup-<versión>.exe` y se instala **por usuario**: no pide permisos de administrador, ni al instalar ni al actualizar.

**Actualizaciones.** Mostrador busca una versión nueva al abrir y cada 6 horas, y la descarga en segundo plano. Cuando está lista, la barra de arriba dice «Actualización disponible: se instalará al cerrar Mostrador». Se instala sola **al cerrar**. El botón «Reiniciar y actualizar» aparece solo si no hay tickets con artículos ni un cobro abierto; si los hay, la barra explica por qué no. **Nunca reinicia sola a media venta.** Al abrir la versión nueva, las migraciones de la base corren con respaldo previo y restauración automática si fallan (A2).

Las versiones se publican como *Releases* del repositorio público **`ivaaanDev/mostrador-versiones`** (solo instaladores; el código sigue privado). No hay ningún token dentro del instalador.

### Lo que ve la clienta: SmartScreen

El instalador **no está firmado**. La primera vez que se ejecuta, Windows muestra una pantalla azul, «Windows protegió tu PC», que dice «Editor desconocido». Para instalar:

1. Pulsa **Más información**.
2. Pulsa **Ejecutar de todas formas**.

Solo pasa al instalar (A&I lo instala en persona). Las actualizaciones que descarga la propia app no vuelven a mostrarla.

**Qué costaría firmarlo** (cifras aproximadas, verifícalas antes de decidir):
- Certificado de firma de código OV: del orden de 200 a 400 USD al año. Aun firmado, SmartScreen sigue advirtiendo hasta que el instalador gana reputación.
- Certificado EV (con llave en hardware): del orden de 300 a 700 USD al año, más el trámite de verificar a la empresa. Es el camino que reduce más la advertencia.
- Servicio de firma en la nube de Microsoft (Artifact Signing): unos 10 USD al mes, pero exige verificar la identidad de la organización y no está disponible en todos los países.
- Además hay que firmar en el CI (la llave o un servicio de firma como secreto) y, con firma, electron-updater validaría también la firma de cada actualización.

## Instalar la impresora de tickets

1. Instala la impresora en Windows con su driver y, en *Preferencias de impresión*, elige el papel de 58 u 80 mm sin márgenes.
2. En Mostrador, con la admin: pestaña **Impresora** → elige la impresora y el ancho → **Guardar** → **Imprimir prueba**.

Si sale papel de más o el texto cortado, es el driver: ver `docs/TRAMPAS.md`. Para desarrollar sin impresora, `POS_FAKE_PRINTER=1` junto con `POS_DATA_DIR` usa una falsa que solo registra los trabajos.

## Sacar una versión

Se publica desde `main`, con un tag. Cambiar la versión y crear el tag son dos pasos a propósito: el CI se niega a publicar si el tag no es igual a la versión de `apps/desktop/package.json`.

```bash
git switch main && git pull
npm version 0.2.0 -w @pos/desktop --no-git-tag-version
git add apps/desktop/package.json package-lock.json
git commit -m "chore(release): v0.2.0"
git push
git tag v0.2.0 && git push origin v0.2.0
```

(Cambia `0.2.0` por la versión que sigue. Si `main` está protegida, el commit va por un PR y el tag se crea después de mezclarlo.)

Al subir el tag corre `.github/workflows/release.yml`: pasa `check` y las e2e, arma el instalador con el entorno `produccion` (una sola vez, sin publicar), revisa que existan el `.exe`, el `.blockmap` y `latest.yml`, revisa los fuses y que el `.exe` arranque, y solo entonces lo publica con `gh release create ... --target main` en `mostrador-versiones`. La etiqueta `vX.Y.Z` se crea en el `main` de ese repo (no apunta a ningún commit de este). Para ver que quedó publicado:

```bash
gh run watch -R ivaaanDev/mostrador                 # o la pestaña Actions del repo
gh release view v0.2.0 -R ivaaanDev/mostrador-versiones
```

La lista debe traer `Mostrador-Setup-0.2.0.exe`, `Mostrador-Setup-0.2.0.exe.blockmap` y `latest.yml`. También se ve en https://github.com/ivaaanDev/mostrador-versiones/releases. Una caja instalada se actualiza sola en cuanto ve ese `latest.yml` (en 6 horas como máximo, o al abrirla).

Si el CI falla, **no se publicó nada**: la revisión de fuses va antes de publicar. Corrige, borra el tag (`git push origin :refs/tags/v0.2.0` y `git tag -d v0.2.0`) y vuelve a crearlo.

**Si ya existe un Release o borrador de esa versión en `mostrador-versiones`** (por ejemplo, de un intento a medias), el workflow se detiene con un mensaje claro y no sobrescribe nada. Bórralo a propósito y vuelve a correr el workflow:

```bash
gh release list -R ivaaanDev/mostrador-versiones
gh release delete v0.2.0 -R ivaaanDev/mostrador-versiones --cleanup-tag
```

(`--cleanup-tag` también borra la etiqueta. Si solo quedó la etiqueta: `gh api -X DELETE repos/ivaaanDev/mostrador-versiones/git/refs/tags/v0.2.0`.)

### Entornos de GitHub (dev y producción)

Los PR y `main` arman con el entorno **`dev`** (`windows.yml`); `release.yml` arma con **`produccion`**. Cada entorno tiene sus propias variables `MAIN_VITE_SUPABASE_URL`, `MAIN_VITE_SUPABASE_PUBLISHABLE_KEY` y `MAIN_VITE_MONITOR_URL`. `produccion` además lleva el secreto `RELEASES_TOKEN` (token fine-grained con `Contents: Read and write` **solo** sobre `mostrador-versiones`).

**Opción A, entornos (la que usan los workflows).** Settings → Environments → crea `dev` y `produccion` con sus variables. En `produccion` puedes exigir tu aprobación y limitar los tags a `v*`. Cuando un PR arme bien con `dev`, borra las 3 variables del repositorio, para que `produccion` nunca herede en silencio las de desarrollo.

**Opción B, si GitHub no permite entornos en este repositorio privado.** Variables y secretos del repositorio con prefijo `PROD_`: `PROD_MAIN_VITE_SUPABASE_URL`, `PROD_MAIN_VITE_SUPABASE_PUBLISHABLE_KEY`, `PROD_MAIN_VITE_MONITOR_URL` y el secreto `PROD_RELEASES_TOKEN`. Solo los usa `release.yml`; los PR y `main` siguen con las variables sin prefijo (no se borran). Para pasar de una a otra, en `release.yml` quita `environment: produccion` y en su `env` apunta cada `vars.X`/`secrets.X` al nombre con `PROD_`; en `windows.yml` quita `environment: dev`.

## Si una actualización no abre

Pasos para dictarlos por teléfono. Primero, **no se pierde nada**: antes de migrar la base, Mostrador hace un respaldo, y si la migración falla, restaura la base como estaba y avisa.

1. Si sale un aviso que dice que la actualización no pudo aplicarse y que se restauró la base, léelo y ciérralo.
2. En la PC de la tienda, abre el navegador y entra a `https://github.com/ivaaanDev/mostrador-versiones/releases`.
3. Busca la versión **anterior** a la que no abrió (la de abajo) y, en «Assets», descarga `Mostrador-Setup-<versión>.exe`.
4. Ábrelo. Si sale la pantalla azul de SmartScreen: **Más información** y luego **Ejecutar de todas formas**. Se instala **encima** de lo que hay, sin desinstalar nada.
5. Abre Mostrador. La base está como antes de migrar: las ventas y el inventario siguen ahí.
6. Avisa a soporte. Hasta que salga una versión corregida, Mostrador volverá a descargar la que falló y tratará de instalarla al cerrar; soporte te dirá cómo evitarlo.
