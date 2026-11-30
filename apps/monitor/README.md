# Mostrador · celular (`@pos/monitor`)

PWA para el celular: ventas del día, corte, comandas, entradas y salidas de efectivo y bitácora. Usa los **mismos usuarios y permisos que la caja** (usuario espejo de la E3). Solo habla con Supabase: nunca con la caja ni con otra IP.

## Cómo entra la gente

1. La caja (pestaña **Nube**) muestra el **código de la tienda** y, si el build la trae, un **QR**.
2. El QR abre la app con `?tienda=<código>`: el código ya viene puesto y el teléfono lo recuerda.
3. Cada persona entra con su **usuario** y **contraseña** (los de la caja; el administrador le dio acceso desde el celular en Usuarios).
4. La cuenta de la tienda **nunca** entra desde aquí: se rechaza con «Esta cuenta no tiene acceso desde el celular».

La sesión se guarda y se renueva sola. Sin internet la app lo dice y **no manda nada** (no hay cola fuera de línea).

## Desarrollo

```bash
cp apps/monitor/.env.example apps/monitor/.env.local   # llena la URL y la llave PUBLICABLE
npm run dev:monitor                                     # http://localhost:5174
npm run test -w @pos/monitor                            # unitarias (sin red)
npm run test:cloud -w @pos/monitor                      # contra la Supabase local (ver supabase/README.md)
```

Variables de build (solo estas dos; **nunca** la llave secreta / `service_role`):

| Variable | Qué es |
|---|---|
| `VITE_SUPABASE_URL` | URL del proyecto (Project Settings → API) |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Llave publicable (`sb_publishable_…`). Lo que cada quien ve lo decide RLS |

Sin ellas la app dice «Falta configurar la conexión» y no se conecta a nada.

## Publicar en Vercel (monorepo con npm workspaces)

> Esto está documentado, **no hecho**. La app se publica a mano cuando Ivan decida.

1. En Vercel: **Add New → Project** y elige el repositorio.
2. **Root Directory**: déjalo **vacío** (la raíz del repositorio). Hace falta la raíz porque `@pos/core`, `@pos/contracts` y `@pos/ui` son paquetes del workspace.
3. La configuración de Vercel vive en `vercel.json`, en la raíz del repositorio. En el panel **no hacen falta overrides**: ni Framework Preset, ni Install Command, ni Build Command, ni Output Directory. Lo que dice el archivo:

   | Campo | Valor |
   |---|---|
   | `installCommand` | `npm ci --ignore-scripts` |
   | `buildCommand` | `npm run build -w @pos/monitor` |
   | `outputDirectory` | `apps/monitor/dist` |
   | `framework` | `null` |

   **¿Por qué `--ignore-scripts`?** El `postinstall` de la raíz es de Electron (descarga e instala el binario de la caja). El celular no lo usa y en Vercel solo estorba o falla. Ningún paquete que necesita el build del celular depende de scripts de instalación.
4. En **Settings → General → Node.js Version**: `24.x` (el repo fija Node 24).
5. En **Settings → Environment Variables** (Production y Preview):

   | Nombre | Valor |
   |---|---|
   | `VITE_SUPABASE_URL` | la URL del proyecto de Supabase |
   | `VITE_SUPABASE_PUBLISHABLE_KEY` | la llave **publicable** |
   | `ELECTRON_SKIP_BINARY_DOWNLOAD` | `1` (el `npm ci` de la raíz no debe bajar el binario de Electron; el CI hace lo mismo) |

   Las variables `VITE_*` se leen al **construir**: si cambias una, hay que volver a desplegar.
6. **Deploy**. Vercel da HTTPS, que es lo que exige una PWA para instalarse.

El `vercel.json` no tiene rewrites: la app no tiene rutas del lado del cliente (la navegación es por pestañas). Vercel sirve `index.html` y `sw.js` con `max-age=0, must-revalidate`, que es lo que conviene.

### Después de publicar: que la caja muestre el QR

1. Copia la dirección que te dio Vercel (por ejemplo `https://mostrador-celular.vercel.app`).
2. **Instalador (GitHub):** repositorio → **Settings → Secrets and variables → Actions → Variables → New repository variable**: `MAIN_VITE_MONITOR_URL` = esa dirección. El trabajo de Windows la pasa al paso `dist:win` y se construye de nuevo el instalador.
3. **Desarrollo:** en `apps/desktop/.env.local` agrega `MAIN_VITE_MONITOR_URL=https://…` y reinicia `npm run dev`.
4. En la caja: **Nube → Vincular el celular**. El QR abre `<dirección>?tienda=<código>`.

## Cómo se ve una actualización

Cada vez que publicas (un deploy nuevo en Vercel) los teléfonos reciben la versión nueva **sin que nadie haga nada especial**:

1. El teléfono busca versión nueva cuando **abres la app**, cuando **vuelves a ella** y **cada hora** si se queda abierta.
2. Si hay una, abajo aparece el aviso **«Hay una versión nueva» · [Actualizar]**. No roba el foco ni recarga solo: así no se pierde una comanda a medio escribir.
3. Al tocar **Actualizar**, la app se recarga con la versión nueva.
4. Si la app se acaba de abrir (primeros 15 segundos) y no hay nada escrito, se actualiza sola, sin preguntar.
5. En iPhone, la app instalada en la pantalla de inicio a veces espera a que se **cierre del todo y se abra de nuevo** para ver el aviso.

El service worker guarda **solo los archivos de la app** (para abrirla rápido). **Nunca** guarda respuestas de Supabase (datos, sesión, Realtime ni funciones): lo que ves siempre viene de la nube. Hay una prueba (`src/pwa.test.ts`) que falla si alguien agrega `runtimeCaching`.

## Qué lee y qué manda

- **Lee** las vistas `mobile_*` y las tablas espejo que RLS le deja ver (ver `supabase/migrations/…_lectura_celular.sql` y `…_celular.sql`). Sin `reportes.ver`, el costo, la ganancia y los departamentos llegan en `null`.
- **Manda** solo comandos con la función `submit_command` (comanda, cancelar comanda, entrada, salida y cerrar corte). La caja los vuelve a validar.
- **Los cálculos son los de la caja:** el corte usa `buildCashCut` y la bitácora `buildBitacoraReport` de `@pos/core`, sobre lo que ya llegó a la nube. Si la caja tiene cambios sin enviar, el celular todavía no los ve.
- Realtime solo **despierta** a la app; los datos siempre se vuelven a pedir. Además hay consulta de respaldo cada 30 s (10 s mientras un comando sigue pendiente), al volver a la app y al recuperar internet.
