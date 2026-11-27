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

## Qué hay en la nube (E1)

- `20261005000000_base`: tiendas, miembros y equipos (la cuenta de la tienda es `owner`).
- `20261125000001_permisos`: `permission_catalog` (las mismas 21 claves y reglas de `@pos/core`), `has_permission()`, `my_stores_with()` y `store_users`.
- `20261125000002_espejo`: una tabla espejo por cada tipo de fila de `outbox`, con `store_id` y upsert por `(store_id, id)`. Las que en la caja solo admiten agregar, aquí también (ni la caja ni la llave secreta las editan).
- `20261125000003_lectura_celular`: qué lee cada usuario del celular según sus permisos. El costo y la ganancia solo con `reportes.ver`.
- `20261127000001_latido` (E2): `device_heartbeat(p_device)`, la hora del servidor en `devices.last_seen_at` cada 60 s y `revoked_at` de vuelta; solo la cuenta dueña de la tienda del equipo.
- `20261127000002_sync_permisos` (E2): permisos que faltaban para el upsert real (`store_users` y `sale_lines`).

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
supabase start -x studio,imgproxy,realtime,storage-api,edge-runtime,logflare,vector,supavisor,mailpit
eval "$(supabase status -o env | grep -E '^(API_URL|PUBLISHABLE_KEY)=')"
SUPABASE_IT_URL=$API_URL SUPABASE_IT_PUBLISHABLE_KEY=$PUBLISHABLE_KEY npm run test:cloud -w @pos/desktop
supabase stop
```

No uses estas variables con un proyecto remoto: la prueba crea cuentas y tiendas.

Además, `npm test` incluye pruebas de Vitest que no necesitan contenedor: el catálogo de permisos de SQL contra el de TypeScript (`packages/core/src/permissions.sql.test.ts`) y que cada fila de `outbox` quepa en su tabla espejo (`apps/desktop/src/main/services/cloud-mirror.test.ts`).

## Reglas

- Nunca uses la llave secreta (`service_role`) en la caja ni en el monitor. Se puede extraer de cualquier app instalada.
- Toda tabla nueva lleva `store_id` y RLS: la cuenta de la tienda escribe con `public.is_store_owner(store_id)` y el celular lee con `public.my_stores_with(array['permiso'])`.
- Una tabla espejo nueva se agrega a `MIRROR_TABLES` de `@pos/core` (y a `APPEND_ONLY_TABLES` si nunca se edita) y a las pruebas de `supabase/tests/database/`, en especial `upsert.test.sql`: el envío real es `INSERT … ON CONFLICT DO UPDATE SET <todas las columnas>` y exige UPDATE sobre cada una, llave incluida.
- Las migraciones publicadas no se editan: se agrega una nueva.
- Plan gratis: 500 MB, sin respaldos automáticos y el proyecto se pausa tras 1 semana sin actividad. La sincronización diaria de la caja lo mantiene activo; los respaldos de la nube son responsabilidad nuestra (ver `docs/DECISIONES.md`, ADR-006).
