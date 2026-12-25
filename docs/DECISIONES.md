# Decisiones

Cada decisión tiene contexto, lo que se decidió y lo que implica. Si una cambia, se marca como reemplazada y se agrega una nueva; no se borra.

---

## ADR-001 · Stack

**Contexto.** Caja de escritorio con periféricos, monitoreo desde el celular, experiencia previa con React, TypeScript, Electron y Supabase (Koko's POS). Desarrollo en Windows.

**Decisión.**

| Capa | Elección |
|---|---|
| Escritorio | Electron 44 + electron-vite 5 + React 19 + TypeScript 6 |
| Base local | better-sqlite3 13 (WAL, `synchronous=FULL`) + Drizzle ORM y drizzle-kit para migraciones |
| Validación | zod 4 en main |
| Componentes | React Aria Components + tokens propios (`@pos/ui`) |
| Monitor | Vite 7 + React + vite-plugin-pwa + supabase-js |
| Nube | Supabase del cliente (Auth, Postgres con RLS, Realtime) |
| Empaque | electron-builder (NSIS por usuario) + electron-updater + electron-log |
| Pruebas | Vitest (reglas) y Playwright con Electron (punta a punta) |
| Repo | Monorepo con npm workspaces |

**Consecuencias.** Un solo lenguaje en todo el sistema. Se requiere Node 22.12+ con npm 11+ (recomendado: Node 24 LTS, que ya trae npm 11). TypeScript se queda en 6.0 porque typescript-eslint aún no soporta 7.

---

## ADR-002 · Blindaje de Electron contra los problemas de Koko's

| Problema en Koko's | Causa | Regla en este proyecto | Dónde |
|---|---|---|---|
| Campos que se seleccionan en gris y no aceptan escritura hasta presionar Alt o minimizar | La ventana pierde el foco del sistema (diálogos nativos, `alert`/`confirm`, ventanas ocultas de impresión) aunque se vea al frente | Sin menú (Alt ya no mueve el foco). Al recuperar el foco, la ventana se lo da al contenido. Diálogos nativos solo por `showMessage()`, que devuelve el foco. ESLint prohíbe `alert`, `confirm`, `prompt` y `dialog.showMessageBox` directo | `main/window.ts`, `main/dialogs.ts`, `eslint.config.mjs` |
| Ctrl+R "des-selecciona" periféricos | El estado vivía en la ventana | Recarga y zoom bloqueados. Sesión, venta en curso y periféricos viven en main y SQLite | `main/window.ts`, `main/services/*` |
| Periféricos que "se desconectan" hasta reiniciar | Puerto abierto una sola vez, sin reconexión | Escáner en modo teclado (no hay conexión). La impresora va por el driver de Windows, con una ventana oculta por trabajo que se destruye siempre (ADR-020) | `main/devices/manager.ts`, `main/devices/electron-print-driver.ts` |
| (prevención) Dos instancias abiertas | Pelean por la base y los puertos | Candado de instancia única | `main/index.ts` |
| (prevención) La ventana se cae | Pierde lo que había en pantalla | Se recarga sola y recupera sesión y venta. Si se cae en bucle, avisa y se cierra | `main/window.ts` |

Pruebas automáticas en `e2e/caja.spec.ts`. El foco tras un diálogo nativo se prueba a mano en Windows desde **Diagnóstico** (F8, solo en desarrollo).

---

## ADR-003 · Sesiones y permisos

> **Parcialmente reemplazado por ADR-010:** en la PC el inicio de sesión es con usuario y contraseña, no con PIN. Donde abajo dice «PIN», léase contraseña.
>
> **Parcialmente reemplazado por ADR-013:** en el celular ya no entra el dueño con su correo ni se invita a `viewer`; cada persona entra con su usuario espejo. Los cajeros SÍ tienen usuario espejo en Supabase Auth (creado por `sync-user`, E3).

### En la PC

1. **Activación (una sola vez, con internet).** El dueño entra con su correo y contraseña de Supabase. La PC queda ligada a su tienda y guarda la sesión de la nube cifrada con `safeStorage` (protección de Windows). Hoy el esqueleto tiene un modo local sin nube para desarrollar; la activación es el paso 2 del plan.
2. **Todos los días.** Pantalla con los nombres de los usuarios → PIN → apertura de caja si no está abierta. No necesita internet.
3. **Cambio de turno.** "Cambiar usuario" y otro PIN. Si la caja es por cajero, primero se hace su corte; si es compartida, el turno sigue.
4. **Bloqueo por inactividad** (configurable). Pide PIN otra vez sin perder la venta en curso.
5. **Admin con correo en la PC.** Para cuando olvida su PIN (requiere internet) y para restablecer PINs de cajeros.

Los cajeros no son usuarios de Supabase; existen solo en la caja y se replican a la nube sin credenciales.

### En el celular

1. El dueño abre la dirección del monitor y elige "Agregar a pantalla de inicio".
2. Entra una vez con correo y contraseña; la sesión se queda en el teléfono.
3. Para que otra persona vea el monitor, el dueño la invita por correo. Entra con su propio correo como `viewer` (solo ver).
4. Quitar a alguien: el dueño lo elimina y deja de ver datos en la siguiente consulta, porque RLS lo revisa en cada una.
5. "Olvidé mi contraseña" manda un enlace por correo.

Requisitos en Supabase: SMTP propio (el de prueba solo manda a miembros del equipo, 2 correos por hora) y registro público desactivado.

### Permisos

- El admin puede todo. Cada cajero tiene interruptores por permiso (`packages/core/src/permissions.ts`).
- **Inventario (cantidades, nombres, precios, importación) está prohibido para cajeros** y no se puede activar: lo bloquea `can()` aunque alguien edite la base.
- Lo que el cajero no tiene permitido, no lo hace. Lo que sí tiene permitido queda en la bitácora y, si el dueño quiere, le llega una alerta al celular.
- **Descartado:** autorizar tecleando el PIN del admin en la caja. El cajero lo vería y quedaría expuesto.
- Si más adelante hace falta autorizar en el momento, hay dos opciones:
  - **Aprobación desde el celular del admin.** Necesita internet en los dos lados.
  - **Código de un solo uso** generado en el celular del admin (tipo TOTP). Funciona sin internet y caduca en un minuto.

**Consecuencias.**
- Pagarle al de la Coca desde la caja es una salida de efectivo que puede registrar el cajero autorizado. La entrada de mercancía la confirma el admin.
- Un código desconocido en caja no se puede dar de alta como cajero. Si tiene permiso, el cajero lo vende como "artículo común" con precio manual (como Ctrl+P en eleventa). Queda en la bitácora para que el admin lo registre.

---

## ADR-004 · Un escáner, distinto uso por pantalla

**Contexto.** El escáner en modo teclado no sabe en qué pantalla está: "teclea" el código y Enter. En los POS tradicionales el foco vive en el campo de código y ese campo decide qué hacer. En caja el escáner agrega a la venta; en inventario busca o da de alta.

**Decisión.** Enrutador global (`renderer/src/lib/scanner.tsx`) con detector por tiempo entre teclas (`@pos/core`):

- **Foco en un campo marcado como del escáner** (`scanTarget`): el código entra ahí y ese campo maneja su Enter. Ejemplos: buscador de caja, "código de barras" en inventario.
- **Foco en cualquier otro lado:** se deshace lo que alcanzó a escribirse, se bloquea el Enter (no "presiona" el botón enfocado) y la lectura va a la pantalla activa (`useScanHandler`). Una ventana emergente abierta tiene prioridad.
- **Calibración:** en la apertura de caja se escanea un producto de prueba y se ajusta el umbral para ese escáner.

**Consecuencias.**
- No hay que configurar el escáner por pantalla.
- Hay que configurarlo con la misma distribución de teclado que Windows (Español Latinoamérica). Si no, los guiones y las letras de códigos internos salen mal.
- Con un escáner inalámbrico lento, la calibración lo resuelve. Si no basta, se le programa un prefijo con los códigos de su manual y la detección se vuelve exacta.

---

## ADR-005 · Importación del catálogo desde Excel

**Decisión.** Importación en main, solo admin, en cuatro pasos:
1. Elegir archivo.
2. Relacionar columnas. El perfil se guarda para la próxima.
3. Vista previa con errores por renglón.
4. Confirmar. Todo se aplica en una transacción y se genera un reporte.

Reimportar actualiza por código; no duplica.

Qué cuidar:
1. **Pedir primero un archivo de muestra** del sistema anterior. Si es eleventa, su plantilla trae: código, descripción, precio de costo, precio de venta, mayoreo, departamento, inventario, mínimo, máximo y tipo de venta (unidad o granel).
2. **Códigos como texto.** Excel convierte códigos largos a notación científica (`7.50105E+12`) y quita los ceros a la izquierda de los UPC. Se leen como texto; si llegan como número se reconstruyen sin pérdida. Se valida el dígito verificador EAN-13, UPC-A o EAN-8, y se permiten códigos internos ("TOM").
3. **Duplicados** dentro del archivo y contra la base. Un producto puede tener varios códigos, así que el modelo usa una tabla de códigos (1 a muchos).
4. **Granel o pieza**, precios con `$` y comas, mayoreo y departamentos se convierten en categorías.
5. **Existencias** entran como movimiento de "inventario inicial" auditable, no como sobrescritura.
6. **Codificación.** Los CSV de sistemas viejos suelen venir en Windows-1252 (acentos rotos como `Ã±`). Se prefiere `.xlsx`.
7. **Librería.** SheetJS desde su CDN (`npm i https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`). La versión del registro de npm está desactualizada y tiene vulnerabilidades conocidas.
8. **Diálogo de abrir archivo:** usar el envoltorio que devuelve el foco (ADR-002).

---

## ADR-006 · Continuidad

| Riesgo | Medida | Estado |
|---|---|---|
| Apagón a media venta | WAL + `synchronous=FULL`: lo confirmado sobrevive; la venta en curso se guarda en cada cambio | Hecho |
| Base dañada | `quick_check` al abrir y registro en log; restauración desde respaldo | Revisión hecha; pantalla de restaurar pendiente |
| Actualización que rompe datos | Respaldo automático antes de aplicar migraciones | Hecho |
| Disco de la PC muere | Respaldo cada 6 h y manual (se conservan 30) + copia a una segunda carpeta (otro disco o USB) + réplica en la nube | Respaldos hechos; segunda carpeta configurable; réplica en paso 7 |
| PC robada o reemplazada | Instalar en la nueva PC, activar con la cuenta del dueño y bajar catálogo, usuarios y existencias de la nube | Paso 7 |
| Sin internet | La caja no depende de internet; la barra de estado muestra pendientes por enviar | Diseño; indicador en paso 7 |
| Supabase gratis | Sin respaldos automáticos y pausa tras 1 semana sin actividad. La sincronización diaria lo mantiene activo. Para respaldo de la nube: plan Pro (25 USD al mes, respaldos diarios por 7 días) o `pg_dump` semanal | Decidir con el cliente |

Instalación en la tienda:
- No-break.
- Horas activas de Windows Update.
- Sin suspensión de pantalla ni de USB (suspensión selectiva de USB desactivada).
- Hora automática de Windows: la fecha de negocio sale del reloj de la PC.

---

## ADR-007 · Actualizaciones

**Decisión.**
- **Descarga:** electron-updater busca al arrancar y cada 6 horas, y descarga en segundo plano. La caja muestra «Actualización disponible: se instalará al cerrar Mostrador».
- **Instalación:** al cerrar la app (`autoInstallOnAppQuit`). «Reiniciar y actualizar» solo aparece si no hay tickets con renglones ni un cobro abierto (`restartBlockReason` en `@pos/core`); main lo decide y vuelve a revisarlo al instalar. Nunca se reinicia sola.
- **Tipo de instalación:** por usuario, así no pide permisos de administrador.
- **Servidor:** un repositorio público de GitHub solo con las versiones (ver ADR-018). Se descartó el bucket de Supabase y Cloudflare R2.
- **No** usar un repositorio privado con token dentro de la app. La documentación de electron-updater lo reserva para casos especiales: el token queda expuesto y hay límite de peticiones.

**Consecuencias.**
- Sin firma de código, Windows SmartScreen advierte en la primera instalación (A&I instala en persona). Si se firma, electron-updater también valida la firma de cada actualización.
- Las migraciones de la base corren al abrir la versión nueva, con respaldo previo y restauración si fallan (A2).

---

## ADR-008 · SQLite nativo sin recompilar, y npm

**Contexto.** En Koko's, compilar módulos nativos para Electron en Windows (node-gyp, VS Build Tools) costó tiempo.

**Decisión.**
- **SQLite:** better-sqlite3 13 usa Node-API y trae binarios precompilados para Windows. Funciona igual en Node y en Electron sin recompilar (verificado con Electron 44): `npmRebuild: false` y no se necesitan herramientas de compilación.
- **npm 11 o más nuevo:** npm 10 (el de Node 22) truena con este árbol de dependencias. Por eso `engines` lo exige y `engine-strict` da un error claro.
- **Scripts de instalación:** npm 12 ya no corre scripts de instalación de dependencias sin aprobación (`allowScripts`). Se aprueba `esbuild` y se niega la compilación de better-sqlite3.
- **Binario de Electron:** Electron 44 ya no lo descarga al instalar, y electron-vite 5 lo busca sin descargarlo (`Error: Electron uninstall`). Por eso el `postinstall` de la raíz y los scripts `dev` y `test:e2e` corren `install-electron`, que no hace nada si ya está. Va dentro del script y no en un `predev`, porque npm omite los scripts pre y post cuando `ignore-scripts` está activo (una configuración común por seguridad).

---

## ADR-009 · Dirección de diseño

Ver `investigacion-ui-pos.md`. Resumen:
- **Distribución:** ticket a la derecha, búsqueda y catálogo a la izquierda, total y "Cobrar" fijos abajo a la derecha.
- **Teclado y táctil:** atajos visibles en los botones, compatibles con eleventa donde no choquen (F1 venta, F3 inventario, F11 mayoreo, F12 cobrar), y botones de al menos 44 px.
- **Referencia Windows:** controles con borde definido, foco siempre visible y barra de estado abajo con cajero, caja, equipos y nube.
- **Color:** superficies cálidas y color con intención (verde = cobrar, amarillo = precio de anaquel), sin quedarse en gris.
- **Estabilidad:** la distribución se decide antes de capacitar y no se mueve entre versiones.

---

## ADR-010 · Contraseña en la caja, con bloqueo persistido y contado antes de verificar

**Contexto.** Un PIN de 4 a 6 dígitos casi no tiene secreto; lo único que lo protege es limitar los intentos. El bloqueo anterior vivía en memoria (reiniciar la app lo borraba) y se contaba después de verificar (varios intentos en paralelo pasaban antes de que se pusiera el bloqueo). La clienta ya usa usuario y contraseña.

**Decisión.**
- **Contraseña** de 6 a 64 caracteres con scrypt (`node:crypto`), comparación en tiempo constante. Se guarda en `operators.password_hash`; el formato es el mismo del PIN, así que un hash viejo sigue sirviendo.
- **Los contadores viven en SQLite** (`failed_attempts`, `locked_until`), no en memoria. Reiniciar la app no quita el bloqueo.
- **El intento se cuenta antes de verificar**, en un solo paso síncrono que lee el estado y escribe el contador. El 5.º intento deja puesto el bloqueo (5 minutos) antes de verificar. Si acierta, se quitan el bloqueo y el contador; si falla, ya está bloqueado.
- Con el bloqueo vigente no se verifica ni se cuenta. Al vencer, el siguiente intento empieza en 0.
- Si el usuario no existe o está desactivado, se verifica contra un hash de relleno para que tarde lo mismo.
- El admin puede desbloquear a un cajero. Un lector de código de barras en el campo no es un intento (la ventana lo descarta con 8 caracteres o más, todos rápidos y Enter), pero esto es solo comodidad: la seguridad es el bloqueo de main.
- Rol, permisos y si el usuario está activo se leen de la base en cada llamada, sin caché. Mientras `must_change_password` sea 1, main solo atiende cambiar la contraseña y cerrar sesión.

**Consecuencias.**
- Una ráfaga de intentos en paralelo no logra más de 5 pruebas por ventana de bloqueo, ni siquiera con la correcta al final.
- Cuatro fallos y un acierto en el 5.º intento entran y dejan el contador en 0 (hay prueba).
- Quien teclea mal 5 veces queda fuera 5 minutos aunque después acierte; es el costo de no dar pistas. El admin lo resuelve con «Desbloquear».
- Un atacante con acceso al archivo de la base podría borrar los contadores, pero ya tendría la base entera; el bloqueo protege la pantalla, no el archivo.
- La bitácora registra intentos fallidos y bloqueos sin la contraseña ni el hash.

## ADR-011 · La existencia no viaja en el producto; la nube la deriva de los movimientos

**Contexto.** `products.stock_qty` es una caché que main mueve en la misma transacción que cada fila de `stock_movements`. Si el producto también mandara `stock_qty` a la nube, un reenvío tardío de un producto viejo podría pisar una existencia más nueva, y habría dos fuentes para el mismo número.

**Decisión.**
- El payload de `products` en `outbox` lleva los datos del producto y sus códigos, **sin `stock_qty`** (ni `search_text`, que se recalcula).
- Cada movimiento viaja como su propia fila (`stock_movements`, UUID, solo se agrega). La nube calcula la existencia sumando los movimientos.
- En la caja, `stock_qty` = suma de los movimientos del producto; hay prueba. Los triggers de la migración 0002 impiden editar o borrar un movimiento.

**Consecuencias.**
- Reenviar no duplica ni pisa: los movimientos tienen UUID y el producto no trae existencia.
- La vista de existencias del celular depende de sumar movimientos en Supabase (semana E).
- Los 10 departamentos sembrados por la migración 0002 tienen UUID fijos y no pasan por `outbox`: la migración de Supabase debe sembrar los mismos.

## ADR-012 · Cancelaciones y devoluciones son reembolsos en la caja abierta

**Contexto.** En la D1 se anotó que cancelar una venta de una caja ya cerrada generaría una salida en la caja abierta, y que cancelar una de la caja abierta solo la excluiría del corte (`status 'cancelada'`). Eran dos mecanismos distintos para lo mismo, y una devolución parcial no encajaba en ninguno.

**Decisión.**
- Cancelar y devolver son la misma cosa: un **reembolso** (`sale_refunds` y `sale_refund_lines`, solo se agregan) registrado en la caja **abierta** del momento, sin importar de qué caja era la venta.
- El corte cuenta **todas** las ventas de su caja (cobradas y canceladas) y resta en una línea propia, «Cancelaciones y devoluciones», los reembolsos registrados en ella. `esperado = inicial + entradas + ventas − reembolsos − salidas`. Las salidas siguen siendo solo las manuales (F8).
- La ganancia, las ventas sin costo y los departamentos hacen lo mismo: suman por las ventas de la caja y restan por los renglones reembolsados en ella (con el costo proporcional).
- Los cortes ya cerrados no cambian (son foto). Una foto de antes de la D2 no trae reembolsos y se lee con cero (`normalizeCashCut`).
- «Devuelta» es un estado que se calcula al consultar, no se guarda.

**Consecuencias.**
- Una venta nunca «desaparece» del corte de su caja: el estado `cancelada` ya no cambia ninguna cuenta; lo que cambia el efectivo es el reembolso.
- Un departamento o la ganancia de la caja abierta pueden quedar en negativo si se reembolsa una venta de una caja anterior. Es correcto: esa venta se contó en la otra caja.
- El reembolso no puede ser mayor que el efectivo esperado de la caja abierta.
- La nube recibe los reembolsos por `outbox` como filas propias (`sale_refunds`, `sale_refund_lines`) y la venta cancelada como un `upsert` más de `sales`.

## ADR-013 · La nube: la caja escribe con la cuenta de la tienda y el celular solo lee con los permisos de la caja

**Contexto.** ADR-003 decía que los cajeros no eran usuarios de Supabase y que el dueño invitaba `viewer`s por correo. Eso no encaja con «el celular usa los mismos usuarios y permisos que la caja» (`AGENTS.md`). Además, RLS no oculta columnas: el costo y la ganancia no pueden dejarse en una tabla que el celular lee.

**Decisión.**
- **La cuenta de la tienda** es un usuario de Supabase Auth con `store_members.role = 'owner'`. Activa la caja («Nube → Conectar con la nube») y es la **única** identidad que escribe en las tablas espejo de su tienda. Nunca borra.
- **Los usuarios del celular** son espejos en Supabase Auth ligados a `store_users.auth_user_id` (los crea `sync-user`, E3). Solo **leen**, y solo si el usuario está activo y con «Acceso desde el celular». Lo que cambian va por `store_commands` (E4).
- **La cuenta de la tienda nunca entra desde el celular.** Requisito de la E5: el celular rechaza cualquier cuenta que no esté ligada a un `store_users`. La clienta usa en el celular su usuario admin espejo. La caja, a su vez, rechaza activarse con una cuenta que sea un usuario del celular.
- **Los permisos viven en un solo catálogo** (`@pos/core`) y en `permission_catalog` (SQL); una prueba de Vitest compara las dos y falla si difieren en una clave, regla o valor por defecto. `has_permission()` en SQL equivale a `can()`.
- **El celular lee lo que lee su pantalla equivalente en la caja:** ventas y devoluciones con `venta.verDelDia`, `reportes.ver` o `caja.corte`; cortes y movimientos con `caja.corte`; bitácora y auditoría con `reportes.bitacora`; movimientos de existencia con `inventario.ver`; productos y existencia, cualquier usuario activo, sin costo.
- **Costo y ganancia solo con `reportes.ver`.** Las tablas con costo solo las lee la cuenta de la tienda; el celular lee vistas `mobile_*` que ponen el costo en `null` y, en el corte, la ganancia, las ventas sin costo y los departamentos (igual que `redactCashCut`). Las vistas son de `postgres` (saltan RLS a propósito), con su propio filtro por tienda y permiso y `security_barrier`.
- **Las tablas espejo aceptan el payload de `outbox` tal cual** (`toMirrorRow` en `@pos/core` solo cambia camelCase a snake_case y agrega `store_id`), con upsert por `(store_id, id)`. Sin llaves foráneas entre ellas: la caja garantiza la integridad y un padre que llegue tarde no debe atorar la cola.
- **Solo agregar** (`stock_movements`, `ticket_events`, `cash_movements`, `sale_refunds`, `sale_refund_lines`, `audit_log`): sin UPDATE ni DELETE para nadie, con trigger que aborta incluso a la llave secreta. Un reenvío se manda con `ON CONFLICT DO NOTHING`.
- **Un reenvío viejo no pisa lo nuevo:** `updated_at` menor se ignora en usuarios, departamentos y productos; una venta cancelada no vuelve a cobrada y una caja cerrada no se reabre.
- **El refresh token de la cuenta de la tienda se guarda cifrado con `safeStorage`** (`settings.cloud_session`). Si el sistema no puede cifrar (Linux sin llavero), la caja no se conecta. La contraseña no se guarda. La URL y la llave publicable salen de la configuración de build (`MAIN_VITE_SUPABASE_URL` y `MAIN_VITE_SUPABASE_PUBLISHABLE_KEY`).

**Consecuencias.**
- `store_members` con rol `viewer` (de la migración base) ya no ve datos espejo. La tabla y su política se quedan; no se usan.
- Borrar una tienda con `on delete cascade` falla por los triggers de solo agregar; habría que desactivarlos a mano.
- El refresh token rota en cada uso: la E2 debe guardar el nuevo, cifrado. Si la caja pasa mucho tiempo sin conectarse hay que volver a conectarla.
- El `store_id` local (`settings.store_id`, un UUID propio) no es el de la nube; la caja usa el de `cloud_session`.

## ADR-014 · Sincronización: `outbox` en orden, confirmación por petición, filas atoradas y candado de tienda

**Contexto.** La E1 dejó las tablas espejo y la activación de la caja. La E2 vacía `outbox` hacia ellas sin bloquear nunca la venta y sin perder ni reordenar nada.

**Decisión.**
- **`SyncService` (main)** solo corre con sesión de la nube y transporte configurado. Arranca al abrir la app, cada 30 s y al escribirse una fila en `outbox` (debounce de 1.5 s). El aviso es un **trigger temporal** de la conexión (no es migración, no está en el archivo de la base) cuya función solo agenda el debounce: no toca la base ni lanza errores, porque corre dentro de la transacción de la venta. Una pasada a la vez.
- **Orden y lotes.** Se lee `outbox` por `id` (orden de inserción), lotes de 200. Cada fila pasa por `toMirrorRow`. `planOutboxRequests` junta solo tramos **consecutivos** de la misma tabla y el mismo conjunto de claves (PostgREST rellena con NULL las que faltan); un mismo id dos veces en una petición se reduce a una (upsert: gana la última; solo agregar: la primera). Upsert por `(store_id, id)`; las tablas de solo agregar con `ignoreDuplicates`.
- **Confirmación por petición, no por lote.** Una petición que falla no marca ninguna de sus filas; los tramos anteriores ya confirmados sí quedan con `sent_at`. Reenviar es inofensivo (upsert, `DO NOTHING`, `updated_at`), pero así no se manda de más. Las enviadas se purgan a los 30 días.
- **Errores.** Red, 5xx, 408 y 429: se detiene la pasada, espera 5 s → 10 s → … hasta 5 min, nada se pierde ni se reordena (vuelve a 0 con el primer éxito). 401: renueva el token una vez y reintenta. Rechazo permanente de la nube (validación, RLS, columna): la petición se reenvía fila por fila; las buenas pasan y la mala queda **atorada** (`last_error` con código y mensaje sin valores, `attempts`) sin frenar a las demás. El admin ve la lista (qué era, cuándo, error; nunca el contenido) y la reintenta. Refresh inválido o caja revocada: se detiene y la barra dice «Reconecta la nube»; reconectar con la misma tienda reanuda.
- **Token.** El refresh token rota en cada uso. `SyncService` renueva de una en una y guarda el token **nuevo**, cifrado y de forma síncrona (`CloudService.saveRefreshToken`), **antes** de usar la sesión nueva: si la app muere justo después, al arrancar sigue conectada. El access token se reutiliza hasta 2 minutos antes de vencer.
- **Latido.** Cada 60 s, `device_heartbeat(p_device)` (migración `20261127000001_latido.sql`): hora del **servidor** en `devices.last_seen_at`, solo para la cuenta dueña de la tienda del equipo; devuelve `revoked_at`. Un equipo inexistente o ajeno da `P0002`, que la caja trata como «Reconecta la nube». Un fallo del latido (red, o la función aún no aplicada) no detiene el envío de datos.
- **Una caja no mezcla tiendas.** `settings.cloud_synced_store_id` se escribe en la **primera petición confirmada** y no se borra al desconectar. `connect` lo revisa antes de crear tienda, registrar el equipo o guardar sesión: otra tienda → «Esta caja ya se sincronizó con otra tienda.». Las filas ya enviadas no se reenvían a otro proyecto de Supabase, y las de más de 30 días se purgan.
- **Permisos del upsert.** PostgREST hace `ON CONFLICT (store_id, id) DO UPDATE SET <todas las columnas del payload>`, y la llave entra en el SET: Postgres exige UPDATE sobre cada columna aunque no cambie. La prueba de integración lo encontró en `store_users` y `sale_lines`. Migración `20261127000002_sync_permisos.sql`: UPDATE de `(store_id, id)` en `store_users` (con trigger que impide cambiarla) y `sale_lines` pasa a **solo agregar** (un renglón de venta nunca se edita). `APPEND_ONLY_TABLES` en `@pos/core` incluye `sale_lines` y una prueba exige que coincida con los triggers `*_solo_agregar` de las migraciones. pgTAP (`upsert.test.sql`) simula el upsert de PostgREST con todas las columnas para cada tabla espejo.
- **Nunca en logs:** token, correo, contraseña ni contenido de las filas.

**Consecuencias.**
- Con la nube configurada, una caja con ventas guardadas sube todo el historial al conectarse (lotes de 200, sin bloquear).
- El instalador final debe construirse con la URL y la llave del proyecto definitivo (la de la clienta), antes del piloto.
- Una tabla espejo nueva se agrega a `MIRROR_TABLES`, a `APPEND_ONLY_TABLES` si no se edita, y a `upsert.test.sql`; si falta algo, falla el CI y no la sincronización real.


## ADR-015 · Usuarios espejo del celular: correo sintético, `sync-user` como conciliación y token único

**Contexto.** El celular entra con los mismos usuarios y permisos de la caja, pero los usuarios y las contraseñas viven en la caja (SQLite, scrypt). Supabase Auth necesita una cuenta por persona para que RLS sepa quién lee. La cuenta de la tienda (`owner`) nunca puede ser uno de esos usuarios (ADR-013).

**Decisión.**
- **Código de tienda.** `stores.code`: 6 caracteres sin ambiguos (`23456789ABCDEFGHJKMNPQRSTUVWXYZ`), único, generado al crear la tienda y rellenado en las existentes (migración `20261128000001_codigo_tienda.sql`). Un trigger lo congela: cambiarlo rompería todos los correos. La caja lo guarda al conectar (cifrado, dentro de `cloud_session`) y lo muestra en la pestaña Nube; las sesiones anteriores lo piden una vez.
- **Correo sintético** `<usuario>.<codigo>@pos.invalid`. `<usuario>` es el nombre normalizado (minúsculas, sin acentos, espacios → puntos, solo `[a-z0-9.]`, máximo 40). La función pura vive en `@pos/core` (`mobileUsername`, `mobileEmail`, `findMobileUsernameClash`); la Edge Function lleva una copia en `supabase/functions/_shared/mobile-email.ts` (Deno no importa fuera de `functions/`) y una prueba exige que las dos den lo mismo. La caja nunca manda el correo: lo calcula la función. Dos usuarios que dan el mismo `<usuario>` no pueden tener acceso al celular a la vez (error claro en la caja y también en la función).
- **`sync-user` (Edge Function, Deno).** La llama la caja con la sesión de la cuenta de la tienda. Verifica el JWT con `auth.getUser`, exige ser `owner` de ESA tienda (403) y busca el usuario por `(store_id, id)` juntos (404). Con la llave `service_role`, que solo vive en el entorno de la función, **concilia**: activo y con acceso → crea o actualiza el espejo (correo, contraseña si viene), lo desbanea y liga `store_users.auth_user_id`; si no → lo banea y cierra sus sesiones (`revoke_mobile_sessions`). Rechaza ligar una cuenta de `store_members`. Responde códigos fijos; nunca guarda ni registra la contraseña ni el mensaje de GoTrue.
- **Con contraseña, en línea o no es.** Dar acceso, cambiar la contraseña de un usuario con acceso y el cambio voluntario en Login llaman primero a `sync-user` y, solo si responde bien, escriben en SQLite. Sin internet: «Se necesita internet para cambiar la contraseña de un usuario con acceso desde el celular» y no cambia nada. Para que la función vea el estado nuevo, la caja sube antes la fila del usuario con el mismo `updated_at` de la caja (no pisa nada más nuevo, se puede deshacer con el mismo sello); si la función falla, la deshace, y si ni eso puede, sella la fila local con hora nueva y la manda por `outbox`.
- **Sin contraseña, pendiente.** Desactivar, activar, quitar el acceso y renombrar se aplican en la caja siempre y quedan marcados en `mobile_user_sync` (solo si el espejo ya existe). `MobileUsersService.retryPending` los concilia al instante y tras cada pasada de `SyncService` con internet. Un rechazo permanente (nombre repetido, etc.) se guarda con su texto fijo y no se reintenta solo hasta que el admin cambie algo. La pestaña Nube lista los pendientes.
- **Un solo dueño del refresh token.** El refresh token rota en cada uso, así que ningún otro servicio renueva por su cuenta: todo habla con la nube por `SyncService.withAccessToken`, que reutiliza el access token, renueva de una en una, guarda el token nuevo antes de usarlo y reintenta una vez tras un 401.
- **Contraseña del celular: mínimo 8** (`mobilePasswordCheck` en `@pos/core`, aplicado en main; la función y Auth también). Los usuarios solo de caja siguen con 6. Si Auth la rechaza por débil o filtrada (`weak_password`): «Esa contraseña es muy fácil de adivinar; usa otra», sin cambios.
- **Sin «debe cambiarla».** Una contraseña que el admin pone a un usuario del celular no se marca temporal: cambiarla pide internet y nadie debe quedarse sin vender por eso.
- **QR.** En la pestaña Nube, la dirección del celular (`MAIN_VITE_MONITOR_URL`) con `?tienda=<codigo>`. Nada de tokens ni secretos. Sin esa dirección se muestra el código grande. Librería: `qrcode-generator` 2.0.4 (MIT, JS puro, sin dependencias; solo da la matriz y el SVG se dibuja con los tokens de `@pos/ui`).

**Consecuencias.**
- El proyecto de Supabase necesita la función desplegada (`supabase functions deploy sync-user`), `SUPABASE_SERVICE_ROLE_KEY` en el entorno de la función, «Minimum password length» = 8 y la protección de contraseñas filtradas activa (ver `supabase/README.md`).
- `users.create` y `users.update` ya no aceptan `mobileAccess`: dar o quitar el acceso pasa por `users.setMobileAccess`. Los usuarios con acceso guardado desde la B1 (sin espejo) aparecen como «Falta la contraseña del celular»; se crea el espejo al ponerles contraseña.
- La caja sigue siendo la fuente de verdad: el espejo nunca tiene más acceso que ella (la función solo concilia con lo que dice `store_users`).

## ADR-016 · Comandos del celular: `store_commands`, `submit_command` y una caja que revalida y aplica

**Contexto.** El celular debe poder crear una comanda, cancelarla, registrar entradas y salidas de efectivo y cerrar el corte. No habla con la caja (ADR-013): la nube es el buzón y la caja sigue siendo la fuente de verdad.

**Decisión.**
- **Tabla `store_commands`** (migración `20261129000001_comandos.sql`): `id` UUID que genera el celular, `store_id`, `kind`, `payload` jsonb, `created_by` (`store_users.id`), `status` (`pendiente`, `aplicado`, `rechazado`), `result` (`{message, …}` en español), `created_at`, `applied_at`. Los tipos y su permiso viven en `command_kinds` (SQL) y en `COMMAND_PERMISSION` (`@pos/core`); `commands.sql.test.ts` falla si difieren.
- **El celular solo entra por `submit_command(id, kind, payload)`** (`security definer`): exige un usuario activo y con acceso al celular, `role_has_permission` del tipo, el formato exacto del payload (llaves exactas, sin precios ni totales) y, para cancelar, que el `commandId` sea una `comanda.crear` de su tienda. Idempotente por id (mismo id y mismos datos devuelve la fila; otros datos u otro usuario, `ID_OCUPADO`). **Máximo 30 comandos pendientes por usuario** (`DEMASIADOS_PENDIENTES`; reenviar uno que ya existe no cuenta). Errores con código fijo en el mensaje.
- **RLS.** Sin INSERT ni DELETE para nadie. SELECT: la cuenta de la tienda lee los de su tienda, el usuario del celular los suyos y su admin los de su tienda. UPDATE solo de la cuenta de la tienda y solo de `status`, `result` y `applied_at` (privilegio por columna); un trigger exige `pendiente → aplicado | rechazado`, con `applied_at`, y congela lo demás, hasta para `postgres`. Un UPDATE del celular no da error: actualiza 0 filas (ver `TRAMPAS.md`).
- **La caja revalida TODO** (`CommandsService`, `services/commands.ts`). zod otra vez (`COMMAND_SCHEMAS`, `@pos/contracts`) y los permisos del operador LOCAL cuyo `id` es el `created_by` (debe existir, estar activo y tener `mobileAccess`): si la caja le quitó el permiso, se rechaza aunque la nube lo haya aceptado. No importa quién tenga la sesión en la caja.
- **El id del comando es la llave de idempotencia.** Es el id del ticket de una comanda y el `movementId` de una entrada o salida. La tabla local `applied_commands` (migración `0008_comandos`) guarda cada comando resuelto; aplicar el cambio y anotarlo es UNA transacción. Después se avisa a la nube (`status`, `result`); si falla, se reintenta sin volver a aplicar.
- **Realtime solo despierta.** La caja escucha los INSERT de su tienda, pero nunca aplica lo que trae el evento: consulta los pendientes en orden de llegada. También consulta al arrancar, en cada (re)conexión de Realtime y cada 30 s. El token de Realtime se renueva con `SyncService.onAccessToken`; todo lo demás sigue pasando por `withAccessToken` (un solo dueño del refresh token, ADR-015).
- **Qué hace cada tipo**, con los mismos servicios y reglas de la ventana:
  - `comanda.crear` (`venta.cobrar`): un ticket PENDIENTE nuevo, sin volverlo el activo, con origen celular (`StoredTicket.origin`) y los eventos `agregado` con fuente `celular` y el usuario del celular. Precio y existencia salen de la caja. Todo o nada. Máximo 10 tickets abiertos. Con la caja cerrada se rechaza.
  - `comanda.cancelar` (`venta.eliminarTicket`): elimina el ticket abierto con sus eventos `ticket_eliminado`; si ya se cobró, se rechaza.
  - `caja.entrada` y `caja.salida`: `CorteService.moveIn`, con las reglas de la D1.
  - `caja.cerrar` (`caja.corte`): `CorteService.closeIn`, con la foto de la D1. Los tickets abiertos se conservan.
  - Los comandos de caja llevan `cashSessionId` y se comparan con la caja abierta DENTRO de la transacción: si no es, «La caja ya cambió.».
- **Un error inesperado no rechaza al instante.** Un `PosError` se rechaza con su mensaje; cualquier otra excepción (un bug) se registra sin datos y se reintenta, y al tercer intento se rechaza con «La caja no pudo aplicar este comando.» para no atorar la cola.
- **Cobrar con la caja cerrada.** El cobro responde «La caja se cerró desde el celular. Abre la caja y vuelve a cobrar este ticket.» (si el último cierre fue un comando) o «La caja está cerrada. Abre la caja y vuelve a cobrar este ticket.». Mientras el diálogo de cobro está abierto, la ventana no cambia a «¿Efectivo inicial?» (`cashHeld`): el diálogo explica y el ticket queda intacto.
- **`ticket_events.source` acepta `celular`.** SQLite no tiene CHECK en esa columna; en la nube se cambió el CHECK (`drop` y `add constraint`), sin reconstruir la tabla.

**Consecuencias.**
- Hay que aplicar `supabase db push` y el proyecto necesita Realtime activo (lo está por omisión).
- `applied_commands` no se purga: es chica (una fila por comando) y su `id` debe seguir existiendo mientras la nube pudiera volver a entregarlo.
- Un comando que llega justo al suscribirse puede no despertar a la caja; la consulta cada 30 s lo cubre (ver `TRAMPAS.md`).

## ADR-017 · Una sola caja conectada por tienda: reemplazo explícito, liberar al desconectar y caja revocada sin comandos

**Contexto.** Todas las cajas de una tienda entran a la nube con la MISMA cuenta (ADR-013), así que el token no las distingue; solo las distingue su `device_id`. Con dos cajas conectadas, cada una traía TODOS los comandos del celular: una comanda creaba un ticket en cada PC y la PC equivocada podía marcar un comando de caja como rechazado («La caja ya cambió.»).

**Decisión.**
- **Una tienda tiene como máximo UN equipo activo** (`devices` sin `revoked_at`). Lo garantiza un índice único parcial (`devices_one_active_uq`) en la migración `20261201000001_una_caja.sql`, que antes deja activo solo al equipo con el latido más reciente de cada tienda.
- **`register_device(equipo, tienda, nombre, reemplazar)`** (`security definer`, solo la cuenta dueña de la tienda) reemplaza al select + insert de la caja. Bloquea la fila de la tienda, así dos registros a la vez no se cruzan. Si ya hay otro equipo activo y no se pide reemplazar, responde `{ok:false, reason:'otra_caja', idle_seconds}` (los segundos son de la hora del SERVIDOR) y no cambia nada. Con reemplazo, revoca al otro y registra este en una sola operación. Un equipo revocado puede volver a registrarse con las mismas reglas: el bloqueo permanente de «Esta caja fue desactivada desde la nube» desapareció, porque desconectar ahora revoca.
- **`release_device(equipo)`:** la caja libera su propio lugar. Idempotente.
- **La caja, al conectar:** `OTRA_CAJA` con «Esta tienda ya tiene otra caja conectada (último latido hace N min)». La pestaña Nube ofrece «Cancelar» o «Reemplazar por esta caja», y el reemplazo pide una segunda confirmación. La contraseña no se guarda en main: la ventana la conserva solo mientras el aviso está abierto. El candado de tienda de la E2 no cambia.
- **Al desconectar con internet,** la caja libera su lugar (tope de 5 s, por `SyncService.withAccessToken`, el único dueño del token). Sin internet solo desconecta en local; el reemplazo lo cubre.
- **Una caja que no es la activa no hace nada.** `SyncService.checkDevice()` usa el latido: «revocado» pasa a «Reconecta la nube» y deja de enviar. `CommandsService` no consulta, no aplica y no marca mientras `blocked()`, y antes de cada pasada pregunta `checkDevice()`; si no puede comprobar que es la activa (sin internet), tampoco procesa.
- **Candado en la nube:** `store_commands.resolved_by_device`. Para pasar a `aplicado` o `rechazado`, el trigger exige que sea un equipo activo de esa tienda; si no, `CAJA_REVOCADA`, que la caja clasifica como `sesion` (reconectar, sin contar como rechazo permanente).
- **La admin llega a «Nube» sin caja abierta:** botón «Nube» en «¿Efectivo inicial en caja?», solo con `admin.configuracion`.

**Consecuencias.**
- Hay que aplicar `supabase db push` y actualizar la caja juntas: una caja con el build anterior no manda `resolved_by_device` y la nube ya no la deja marcar comandos.
- La limpieza de la migración revoca equipos donde hoy hay más de uno activo: la caja revocada pasa a «Reconecta la nube».
- Queda una carrera mínima (ver `TRAMPAS.md`): la caja vieja pasa la revisión, otra la reemplaza y aplica en local justo entonces. La nube no deja que la vieja marque el comando, así que la nueva lo aplica también.
- **Fuera de esta decisión:** `cash_sessions` no tiene `device_id`; si la caja reemplazada dejó una caja abierta, el celular puede seguir viéndola como la caja abierta hasta que la nueva abra la suya.

---

## ADR-018 · Instalador (F2): fuses, versiones en un repo público, entornos de GitHub y respaldos externos

**Contexto.** Antes del piloto, la caja se instala en la PC de la clienta, se actualiza sin interrumpir una venta y no debe perder datos si falla el disco.

**Decisión.**
- **Fuses de Electron**, aplicados al empaquetar con `electronFuses` de electron-builder (que usa `@electron/fuses`): `RunAsNode`, `NODE_OPTIONS` e inspección por línea de comandos apagados; `OnlyLoadAppFromAsar`, validación de integridad del asar y cifrado de cookies encendidos. `scripts/check-fuses.mjs` lo comprueba sobre el `.exe` real en el CI de Windows: lee los 6 fuses, exige que con `ELECTRON_RUN_AS_NODE=1` el `.exe` no ejecute código (y que la app arranque normal), y que arranque y cree su base (better-sqlite3 se carga desde `app.asar.unpacked` con los fuses puestos). Los demás fuses (`LoadBrowserProcessSpecificV8Snapshot`, `GrantFileProtocolExtraPrivileges`) no se tocan: la ventana carga desde `file://`.
- **Dónde se publican las actualizaciones:** repositorio público `ivaaanDev/mostrador-versiones`, proveedor `github` de electron-updater, un Release por versión con el `.exe`, el `.blockmap` y `latest.yml`. Se eligió sobre un bucket público de Supabase porque no depende del proyecto de Supabase (que pasa de Ivan a la clienta, y una caja instalada no puede cambiar la URL sin una versión puente), es gratis, va por la CDN de GitHub y guarda el historial (sirve para volver a una versión anterior). **Riesgos asumidos:** cualquiera con el enlace descarga el instalador; este trae la URL y la llave publicable de Supabase (no son secretas, las protege RLS) y su código se puede leer del asar. Quien SUBE es el CI, con un token fine-grained que solo escribe en ese repo (secreto del entorno `produccion`); en la caja no hay ningún token.
- **Release:** `release.yml` se dispara con el tag `vX.Y.Z`, falla si no es igual a la versión de `apps/desktop/package.json` o si falta una variable, corre `check` y las e2e SIN nube, arma sin publicar, revisa los fuses y SOLO ENTONCES arma otra vez con `--publish always`.
- **Entornos de GitHub:** `dev` (PR y `main`, `windows.yml`) y `produccion` (`release.yml`), cada uno con sus `MAIN_VITE_SUPABASE_URL`, `MAIN_VITE_SUPABASE_PUBLISHABLE_KEY` y `MAIN_VITE_MONITOR_URL`. Alternativa documentada en el README si el repo privado no admite entornos: variables con prefijo `PROD_`.
- **Respaldos:** automáticos al cerrar el corte (ventana y celular) y una vez por día de negocio (`backupDue`). Siempre con `better-sqlite3 .backup()` a un archivo temporal, verificado con `integrity_check` y renombrado; la copia queda en modo `delete` (un solo archivo). Se copia a una **carpeta fuera de los datos de la app**: la que elija la admin o, por omisión, `Documentos\Mostrador\Respaldos`. Si la elegida no está disponible (no se recrea su ruta), se respalda en la de por omisión y se avisa. Se conservan los últimos 30 por carpeta (`BACKUP_KEEP`) y solo se borran archivos `respaldo-*.db`. Restaurar no va en la app: procedimiento manual en el README (la A2 revisa la base al abrir).

**Consecuencias.**
- Con los fuses, el `.exe` instalado ya no acepta `--inspect`, `NODE_OPTIONS` ni `ELECTRON_RUN_AS_NODE`. Las e2e usan el Electron de `node_modules`, no el empaquetado, así que no cambian.
- Sin firma de código, SmartScreen advierte al instalar (README).
- Las versiones solo se publican con el CI; no hay `latest.yml` hasta el primer tag.
- El primer instalador con la nube de la clienta debe armarse con el entorno `produccion` (ver «Pendientes de la semana F» en `ESTADO.md`).

---

## ADR-019 · Parches de seguridad de diciembre de 2026

**Contexto.** `npm audit` pasó de 8 a 30 avisos (1 crítico, 4 altos). Solo se suben versiones de **parche o menor dentro del mismo rango**; `AGENTS.md` exige un ADR para cambiar versiones.

**Decisión.**

| Paquete | ¿Llega a la caja o al celular? | Qué se hizo |
|---|---|---|
| `electron` 44.5.1 → 44.11.6 (alto) | **Sí, a la caja** | Parche |
| `zod` 4.6.5 → 4.6.7 (alto) | **Sí, caja y celular** | Parche (`contracts` y `desktop`) |
| `vite` 7.3.6 → 7.3.8 (alto) | No: es el servidor de desarrollo; el build no lo incluye | Parche |
| `vitest` 4.1.11 → 4.1.12, `eslint` 10.12 → 10.16, `typescript-eslint` 8.71 → 8.74 | No: desarrollo | Parche (sigue Vitest 4.1, no 5) |
| `cross-spawn` (crítico), `undici`, `fast-uri`, `serialize-javascript`, `@eslint/config-array`, `@vitest/mocker` | No: transitivas de herramientas | `npm audit fix` sin `--force` |
| `@electron/fuses` 1.8.0 | No (solo `check-fuses.mjs`) | Dependencia de desarrollo explícita; ya estaba en el lock |

**Quedan 13 avisos moderados**, todos de herramientas que no llegan a la caja ni al celular, y su arreglo exige **bajar** de versión mayor (se descartan):
- `electron-builder` (`app-builder-lib`, `dmg-builder`, `@electron/universal`, `minimatch`, squirrel): solo al empaquetar; el arreglo es electron-builder 25.
- `drizzle-kit` (`@esbuild-kit/*`, `esbuild`): solo al generar migraciones; el arreglo es drizzle-kit 0.18.
- `vite-plugin-pwa` (`workbox-build`, `glob`): solo al armar el service worker del celular; el service worker generado no los incluye. El arreglo es vite-plugin-pwa 1.1.

## ADR-020 · Impresión de tickets por el driver de Windows (F1)

**Contexto.** `docs/PLAN.md` proponía ESC/POS en crudo. Sin el modelo de la impresora, eso obliga a adivinar comandos, página de códigos y puerto. La clienta puede instalar cualquier térmica con su driver, y el cajón es manual: no hay nada que abrir.

**Decisión.**
- **Driver de Windows, no ESC/POS.** main arma el ticket en HTML y lo imprime con `webContents.print({ silent, deviceName, margins: none, pageSize })` desde una ventana oculta: sin JavaScript, con sandbox, sin preload, con CSP `default-src 'none'` y en una partición aparte. Una ventana por trabajo, que se destruye siempre. Sin dependencias nuevas.
- **La ventana de la caja solo manda intenciones** (`sales.charge`, `sales.reprint`, `sales.reprintLast`, `cash.printCut`…). main lee la venta de la base con columnas explícitas, sin costo.
- **Generador puro** (`main/printing/`): líneas de ancho fijo, 32 columnas en 58 mm (48 mm imprimibles) y 48 en 80 mm (72 mm). Nada se envuelve en CSS, así que el alto del papel es exacto: líneas × 3.5 mm + márgenes. El alto nunca es menor que el ancho, para que el driver no gire la hoja. Todo texto se escapa.
- **Nunca frena ni deshace una venta.** Se imprime después del commit y sin esperar. Si falla, queda en la bitácora y sale `print.failed`: un aviso fijo, que no roba el foco, con «Reimprimir».
- **Cola de uno en uno**, con 15 s de límite por trabajo. Una falla no detiene al siguiente.
- **Configuración local** (`settings.print_config`, validada con zod al guardar y al leer). No pasa por `outbox` ni por `audit_log`, porque los dos suben a la nube.
- **Reimpresión:** datos originales (fecha, folio, cajero; en el corte, quién abrió y cerró), más «COPIA» y «Reimpreso: fecha y hora». El corte se redacta según quien lo **imprime**, no quien lo cerró.
- **Impresora falsa** para las pruebas (`POS_FAKE_PRINTER` con `POS_DATA_DIR`): en la app empaquetada ni se lee la variable ni se puede construir.

**Corrección tras la prueba con una térmica de 80 mm real** (la prueba salía en blanco). Los drivers térmicos y el de «Microsoft Print to PDF» **ignoran el `pageSize` personalizado**: usan el papel de sus Preferencias de impresión. Con el ticket centrado en una página de 80 mm, el contenido caía fuera del rollo. Por eso:
- **El ticket va siempre arriba a la izquierda** y nunca más ancho que el rollo (contenedor fijo de 72 mm en 80 y 48 mm en 58, sin centrado horizontal ni vertical del bloque). Si el driver usa una página mayor, el contenido sigue cayendo dentro del rollo.
- **Tamaño de papel** en la configuración: «Automático» (por omisión; no se manda `pageSize`, el HTML no lleva `@page` y el tamaño lo decide el driver) o «Exacto» (58/80 mm: `@page size`, `pageSize` y márgenes en `none`, como antes).
- **Márgenes (ajuste avanzado, solo en Automático):** «del driver» (por omisión, `marginType: 'printableArea'`, para no heredar el ~1 cm de Chromium, que con 72 mm de contenido rebasaría el rollo) o «ninguno» (`none`), por si una térmica recorta el borde. En Automático nunca se manda `pageSize`.
- **«Guardar prueba como PDF»** (`printing.savePdf`): el mismo HTML y las mismas opciones del modo elegido, sin gastar papel. Un PDF no tiene área imprimible del driver, así que «del driver» deja los márgenes de Chromium.
- Las opciones salen de funciones puras (`printing/print-options.ts`) con prueba.

**Consecuencias.**
- «Enviado» significa que Windows aceptó el trabajo, no que haya papel (ver `TRAMPAS.md`).
- El nombre del cajero sale de su usuario: si lo renombran, una reimpresión trae el nombre nuevo.
- El driver real no se prueba en el CI: hay que probar cada modelo a mano con «Imprimir prueba».
