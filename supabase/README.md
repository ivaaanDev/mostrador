# Supabase (proyecto del cliente)

El proyecto vive en la cuenta del cliente. A&I entra como miembro del equipo de ese proyecto.

## Crear el proyecto (primera vez)

1. El cliente crea su cuenta en supabase.com y un proyecto (región más cercana: `us-east` o `us-west`).
2. Invita a A&I al equipo del proyecto.
3. **Authentication → Sign In / Providers:** desactiva **Allow new users to sign up**. Con eso nadie puede crear cuentas por su cuenta; las crea el dueño o A&I.
4. **Authentication → Users → Add user:** crea **la cuenta de la tienda** (correo y contraseña). Es la que activa la caja en «Nube → Conectar con la nube». No se usa en el celular: ahí cada persona entra con su usuario espejo (E3).
5. **Authentication → Emails → SMTP:** configura un SMTP propio (Resend, Amazon SES, Postmark…). El correo de prueba de Supabase solo llega a miembros del equipo y manda unos cuantos correos por hora.
6. Instala la CLI (en Fedora: el binario de los releases de GitHub en `~/.local/bin`, sin sudo) y aplica las migraciones:

```bash
supabase login
supabase link --project-ref <ref-del-proyecto>   # el ref está en la URL del panel
supabase db push                                 # aplica supabase/migrations/ en orden
```

   `db push` solo agrega las migraciones que faltan; las ya aplicadas no se vuelven a correr ni se editan.
7. Configura la caja. Copia `apps/desktop/.env.example` a `apps/desktop/.env.local` y pon **solo** la URL del proyecto y la llave **publicable** (Project Settings → API):

```
MAIN_VITE_SUPABASE_URL=https://<ref>.supabase.co
MAIN_VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

   **Nunca** la llave secreta (`service_role`): ni aquí, ni en el repo, ni en el celular. Solo vive en el entorno de las Edge Functions. `.env.local` está en `.gitignore`; la caja la lee al compilar (`npm run dev` o `npm run dist:win`).
   **El instalador de Windows** (GitHub Actions) toma esos mismos dos valores de las **variables** del repositorio, no de secretos (la llave publicable no es secreta): repositorio → *Settings* → *Secrets and variables* → *Actions* → pestaña **Variables** → *New repository variable*, con los nombres `MAIN_VITE_SUPABASE_URL` y `MAIN_VITE_SUPABASE_PUBLISHABLE_KEY`. Solo el paso `dist:win` las recibe: las pruebas y las e2e se construyen sin nube. Sin las variables, el instalador sale sin nube («Esta versión no tiene la nube configurada.»). **El instalador del piloto debe construirse con el proyecto de la clienta**: las filas ya enviadas no se reenvían a otro proyecto.
8. El celular lee la URL y la llave publicable de `apps/monitor/.env.local` (`VITE_SUPABASE_URL` y `VITE_SUPABASE_PUBLISHABLE_KEY`).

## Usuarios del celular: la función `sync-user` (E3)

La caja crea y mantiene el usuario espejo de cada persona con acceso desde el celular llamando a la Edge Function `sync-user` (`supabase/functions/sync-user/`) con la sesión de la cuenta de la tienda. La función usa la llave `service_role`, que **solo existe en su entorno**: nunca en el repo, la caja ni el celular.

**Una vez por proyecto (lo haces tú):**

```bash
supabase db push                          # incluye 20261128000001_codigo_tienda (código de tienda)
supabase functions deploy sync-user       # toma verify_jwt = false de config.toml: la función verifica el JWT ella misma
```

1. **Llave de la función.** Supabase inyecta `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` en las Edge Functions. Revisa en el panel (*Edge Functions → sync-user → Secrets*) que `SUPABASE_SERVICE_ROLE_KEY` exista. Si tu proyecto solo tiene llaves nuevas y falta, ponla desde tu terminal: `supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<sb_secret_…>`. Si falta, la función responde `INTERNO` y en su log dice «falta la configuración del entorno».
2. **Auth → Sign In / Providers → Email:** activo. **Allow new users to sign up** sigue **desactivado** (la función crea los usuarios con la llave secreta, no por registro).
3. **Auth → Providers → Email → «Minimum password length» = 8** y deja **activada** la protección de contraseñas filtradas (*Prevent use of leaked passwords*). Si Auth rechaza una contraseña por débil o filtrada, la caja muestra «Esa contraseña es muy fácil de adivinar; usa otra» y no cambia nada.
4. **Dirección del celular para el QR (opcional):** `MAIN_VITE_MONITOR_URL` en `apps/desktop/.env.local` y, para el instalador, como variable del repositorio en GitHub (igual que las de Supabase). Sin ella, la pestaña Nube muestra solo el código de la tienda en grande.

Qué hace la función (concilia con lo que dice `store_users`; reintentarla es seguro):

| La fila dice | La función |
|---|---|
| activo y con acceso al celular | crea o actualiza el espejo (correo `<usuario>.<codigo>@pos.invalid`, contraseña si viene), quita el baneo y liga `auth_user_id` |
| desactivado o sin acceso | banea al espejo y cierra sus sesiones |
| otro nombre | cambia el correo |

Responde 401 sin sesión, **403 si quien llama no es `owner` de esa tienda**, 404 si el usuario no existe **en esa tienda** (se busca por tienda e id juntos), 409 si el nombre de entrada choca o la cuenta es de la tienda, 422 `CONTRASENA_DEBIL`. Nunca guarda ni registra la contraseña.

**Probarla en tu máquina** (Fedora con podman; sirve al `supabase start` de más abajo, pero con el edge runtime activo):

```bash
systemctl --user enable --now podman.socket
export DOCKER_HOST=unix://$XDG_RUNTIME_DIR/podman/podman.sock

supabase stop
supabase start -x studio,imgproxy,storage-api,logflare,vector,supavisor,mailpit
supabase db reset                                  # el volumen viejo no trae las migraciones nuevas
supabase functions serve > /tmp/functions.log 2>&1 &
eval "$(supabase status -o env | grep -E '^(API_URL|PUBLISHABLE_KEY|SERVICE_ROLE_KEY)=')"
SUPABASE_IT_URL=$API_URL SUPABASE_IT_PUBLISHABLE_KEY=$PUBLISHABLE_KEY \
SUPABASE_IT_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY SUPABASE_IT_FUNCTIONS_LOG=/tmp/functions.log \
  npm run test:cloud -w @pos/desktop
```

`SUPABASE_IT_SERVICE_ROLE_KEY` es la llave del stack LOCAL y solo sirve para fabricar un caso que la caja nunca produce (una cuenta de tienda mal ligada); sin ella esa prueba se salta. `SUPABASE_IT_FUNCTIONS_LOG` hace que la prueba compruebe que la contraseña no está en el log de la función.

## Una sola caja por tienda (ADR-017)

Una tienda tiene un solo equipo activo. La migración `20261201000001_una_caja.sql` (`supabase db push`) deja un equipo activo por tienda (el del latido más reciente; los demás quedan revocados y pasan a «Reconecta la nube»), crea `register_device`, `release_device` y `store_commands.resolved_by_device`. **Aplícala junto con la caja nueva:** una caja con el build anterior ya no puede marcar comandos como aplicados.

- Para pasar la tienda a otra PC: en la PC nueva, «Nube → Conectar» y, cuando avise «Esta tienda ya tiene otra caja conectada», «Reemplazar por esta caja». O en la vieja, «Desconectar» (con internet libera el lugar).
- `npm run test:cloud -w @pos/desktop` incluye `una-caja.integration.test.ts` (dos cajas con la misma cuenta).

## Qué hay en la nube (E1)

- `20261005000000_base`: tiendas, miembros y equipos (la cuenta de la tienda es `owner`).
- `20261125000001_permisos`: `permission_catalog` (las mismas 21 claves y reglas de `@pos/core`), `has_permission()`, `my_stores_with()` y `store_users`.
- `20261125000002_espejo`: una tabla espejo por cada tipo de fila de `outbox`, con `store_id` y upsert por `(store_id, id)`. Las que en la caja solo admiten agregar, aquí también (ni la caja ni la llave secreta las editan).
- `20261125000003_lectura_celular`: qué lee cada usuario del celular según sus permisos. El costo y la ganancia solo con `reportes.ver`.
- `20261127000001_latido` (E2): `device_heartbeat(p_device)`, la hora del servidor en `devices.last_seen_at` cada 60 s y `revoked_at` de vuelta; solo la cuenta dueña de la tienda del equipo.
- `20261127000002_sync_permisos` (E2): permisos que faltaban para el upsert real (`store_users` y `sale_lines`).
- `20261128000001_codigo_tienda` (E3): `stores.code` (6 caracteres sin ambiguos, único, congelado) y `revoke_mobile_sessions()` (solo `service_role`).
- `20261130000001_celular` (E5): las vistas `mobile_devices` (solo el último latido de la caja), `mobile_open_cash` (la caja abierta, sin importes) y `mobile_open_ticket_events` (eventos de tickets abiertos, para la bitácora), y `sales` en la publicación de Realtime. Aplicar con `supabase db push`.
- `20261129000001_comandos` (E4): `command_kinds`, `store_commands`, la RPC `submit_command` (el único camino del celular; máximo 30 pendientes por usuario), su RLS y su trigger de estado, la fuente `celular` en `ticket_events` y la tabla en la publicación de Realtime. Ver ADR-016.

Quién escribe y quién lee:

| Identidad | Escribe | Lee |
|---|---|---|
| Cuenta de la tienda (`owner`) | Solo las tablas espejo de su tienda, nunca borra | Todo lo de su tienda |
| Usuario del celular (`store_users.auth_user_id`, activo y con acceso) | Nada | Según `has_permission`; costos y ganancia solo con `reportes.ver` |
| Desactivado, de otra tienda, sin acceso al celular, `anon` | Nada | Nada |

Las tablas con costo (`products`, `sale_lines`, `sale_refunds`, `sale_refund_lines`, `cash_sessions`) solo las lee la cuenta de la tienda; el celular usa las vistas `mobile_*`, que llevan el costo en `null` sin `reportes.ver`.

## Probar la base y el RLS en tu máquina

Las pruebas (pgTAP) están en `supabase/tests/database/` y corren contra un Postgres local en un contenedor. El CI las corre en cada PR (`.github/workflows/supabase.yml`).

**Fedora con podman** (sin Docker):

```bash
systemctl --user enable --now podman.socket
export DOCKER_HOST=unix://$XDG_RUNTIME_DIR/podman/podman.sock

supabase db start      # levanta Postgres y aplica todas las migraciones
supabase test db       # corre supabase/tests/database/*.test.sql
supabase db reset      # vuelve a aplicar las migraciones desde cero (tras editar una nueva)
supabase stop          # apaga el contenedor
```

La primera vez baja las imágenes (unos minutos). `supabase/config.toml` usa los puertos 544xx para no chocar con otro proyecto de Supabase en la misma máquina.

**Con Docker**, igual pero sin `DOCKER_HOST`.

### La sincronización de la caja contra la Supabase local (E2)

`apps/desktop/src/main/services/sync.integration.test.ts` conecta una caja de prueba con la cuenta de la tienda (la crea con `signUp`; el registro solo está abierto en la base local), importa la muestra de inventario, vende, cobra, devuelve, cancela y cierra el corte; vacía la cola con el `SyncService` real y compara cada tabla espejo con lo que tiene la caja; y repite con todo «sin enviar» para comprobar que no duplica nada. Solo usa la llave publicable. Se salta sin las dos variables; `npm run test:cloud` las exige. El CI lo corre en el trabajo `sync` de `.github/workflows/supabase.yml`.

```bash
systemctl --user enable --now podman.socket
export DOCKER_HOST=unix://$XDG_RUNTIME_DIR/podman/podman.sock

supabase stop                        # si antes corriste `db start`, para que levante también Auth y la API
supabase start -x studio,imgproxy,storage-api,logflare,vector,supavisor,mailpit
eval "$(supabase status -o env | grep -E '^(API_URL|PUBLISHABLE_KEY)=')"
SUPABASE_IT_URL=$API_URL SUPABASE_IT_PUBLISHABLE_KEY=$PUBLISHABLE_KEY npm run test:cloud -w @pos/desktop
supabase stop
```

Ojo: `npm run test:cloud` corre también la prueba de `sync-user` (E3) y la de los comandos del celular (E4), que además necesita **Realtime activo** (por eso ya no se excluye en el `supabase start`). Sin `functions serve` esa se queda sin función que llamar y falla: para solo la sincronización, usa `vitest run src/main/services/sync.integration.test.ts`, o sirve la función como en la sección de arriba.

La app del celular tiene la suya, contra la misma Supabase local (`apps/monitor/src/data/monitor.integration.test.ts`; la corre también `npm run test:cloud -w @pos/monitor` y el trabajo `sync` del CI): un usuario espejo inicia sesión con código, usuario y contraseña, ve una venta sincronizada, manda una comanda y ve su estado por Realtime; la cuenta de la tienda no puede entrar. Con el stack de arriba y la función servida:

```bash
SUPABASE_IT_URL=$API_URL SUPABASE_IT_PUBLISHABLE_KEY=$PUBLISHABLE_KEY npm run test:cloud -w @pos/monitor
```

No uses estas variables con un proyecto remoto: la prueba crea cuentas y tiendas.

Además, `npm test` incluye pruebas de Vitest que no necesitan contenedor: el catálogo de permisos de SQL contra el de TypeScript (`packages/core/src/permissions.sql.test.ts`) y que cada fila de `outbox` quepa en su tabla espejo (`apps/desktop/src/main/services/cloud-mirror.test.ts`).

## Reglas

- Nunca uses la llave secreta (`service_role`) en la caja ni en el monitor. Se puede extraer de cualquier app instalada.
- Toda tabla nueva lleva `store_id` y RLS: la cuenta de la tienda escribe con `public.is_store_owner(store_id)` y el celular lee con `public.my_stores_with(array['permiso'])`.
- Una tabla espejo nueva se agrega a `MIRROR_TABLES` de `@pos/core` (y a `APPEND_ONLY_TABLES` si nunca se edita) y a las pruebas de `supabase/tests/database/`, en especial `upsert.test.sql`: el envío real es `INSERT … ON CONFLICT DO UPDATE SET <todas las columnas>` y exige UPDATE sobre cada una, llave incluida.
- Las migraciones publicadas no se editan: se agrega una nueva.
- Plan gratis: 500 MB, sin respaldos automáticos y el proyecto se pausa tras 1 semana sin actividad. La sincronización diaria de la caja lo mantiene activo; los respaldos de la nube son responsabilidad nuestra (ver `docs/DECISIONES.md`, ADR-006).
