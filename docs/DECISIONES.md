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
| Periféricos que "se desconectan" hasta reiniciar | Puerto abierto una sola vez, sin reconexión | Escáner en modo teclado (no hay conexión). Para impresora: abrir, escribir y cerrar por trabajo, o spooler de Windows; estados con reintento | `main/devices/manager.ts` |
| (prevención) Dos instancias abiertas | Pelean por la base y los puertos | Candado de instancia única | `main/index.ts` |
| (prevención) La ventana se cae | Pierde lo que había en pantalla | Se recarga sola y recupera sesión y venta. Si se cae en bucle, avisa y se cierra | `main/window.ts` |

Pruebas automáticas en `e2e/caja.spec.ts`. El foco tras un diálogo nativo se prueba a mano en Windows desde **Diagnóstico** (F8, solo en desarrollo).

---

## ADR-003 · Sesiones y permisos

> **Parcialmente reemplazado por ADR-010:** en la PC el inicio de sesión es con usuario y contraseña, no con PIN. Donde abajo dice «PIN», léase contraseña.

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
- **Descarga:** electron-updater descarga en segundo plano y la caja muestra "Actualización disponible: reiniciar".
- **Instalación:** al cerrar la app o con ese botón. Nunca con una venta en curso: main lo bloquea.
- **Tipo de instalación:** por usuario, así no pide permisos de administrador.
- **Servidor** (proveedor `generic`), una de estas:
  - un repositorio público de GitHub solo con los instaladores (el código sigue privado);
  - un bucket público en el Supabase del cliente;
  - Cloudflare R2.
- **No** usar un repositorio privado con token dentro de la app. La documentación de electron-updater lo reserva para casos especiales: el token queda expuesto y hay límite de peticiones.

**Consecuencias.**
- Sin firma de código, Windows SmartScreen advierte en la primera instalación (A&I instala en persona). Si se firma, electron-updater también valida la firma de cada actualización.
- Las migraciones de la base corren al abrir la versión nueva, con respaldo previo.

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

