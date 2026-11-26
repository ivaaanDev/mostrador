# Estado del proyecto

> Este archivo se pega al inicio de cada chat junto con `AGENTS.md`. Actualízalo cada vez que mezcles algo a `main`.
> Lo que está entre corchetes lo confirma Ivan contra el repo.

**Último commit en main:** `0b46e0b fix/ci inestables (#13)`
**Semana del plan:** C (19 al 25 de noviembre): venta y cobro. Las semanas A y B están terminadas. C1 mezclada (#7), C3 mezclada (#8) y C2 mezclada (#9). D1 (caja) mezclada (#10). D2 (ventas del día) mezclada (#11). D3 (inventario) mezclada (#12). `fix/ci-inestables` mezclada (#13). E1 (Supabase) hecha en la rama `feat/e1-supabase`, sin mezclar.
**Entrega:** viernes 11 de diciembre de 2026.

## Hecho

- Esqueleto probado:
  - contrato IPC;
  - SQLite con migraciones y respaldos;
  - venta en curso persistida;
  - enrutador del escáner;
  - blindaje de Electron (sin menú, foco, recarga, instancia única);
  - monitor con inicio de sesión;
  - esquema base de Supabase con RLS.
- Arreglo de `Error: Electron uninstall`: `install-electron` corre dentro de los scripts `dev` y `test:e2e`.
- Renombrado a **Mostrador** (`appId: mx.aisoftware.mostrador`).
- Sistemas de referencia reunidos: capturas de Abarrotes PDV 2.12 (el que usa la clienta) y eleventa 5.50 en Bottles (solo como referencia).
- Inventario de prueba (`inv.xls`): 3,317 productos. El 81 % de los códigos viene dañado en notación científica, así que sirve para desarrollar, pero no para la importación final.

## Plan

Ver `docs/PLAN.md`. Semanas A a F, del 4 de noviembre al 11 de diciembre.

## Semana A · terminada

- **A1 · Repo y CI:** mezclada (#1). Workflow `.github/workflows/windows.yml` (check, e2e, `dist:win`, sube el `.exe`; si fallan las e2e sube `test-results/`) y candado `scripts/require-windows.mjs` en `dist:win`. `.gitattributes` ya existía.

- **A2 · Migraciones seguras:** mezclada (#2). `openDatabase` revisa `foreign_key_check` (conteo por tabla y tabla padre, sin `rowid`), migra con `foreign_keys=OFF` y, si hay violaciones nuevas o error, aparta la base como `tienda.db.fallida-<fecha>`, restaura el respaldo de forma atómica (`.tmp` y renombrado, con 3 reintentos ante EBUSY/EPERM), escribe `migracion-fallida.json` (con `restored`) y lanza `MigrationFailedError`. `main/index.ts` muestra el aviso según el caso (restaurado, base nueva, restauración fallida) con `showMessage(null, …)` y sale. Pruebas: 12 en `db/index.test.ts` y 3 del journal; `apps/desktop` ahora tiene script `test`.

- **A3 · Atajos:** mezclada a `main` (#3), con las 13 e2e en verde en Windows. Mapa único `SHORTCUTS` en `@pos/core` (`shortcuts.ts`) por contexto (global, venta, cobro, búsqueda) con `eventToKey`, `findAction`, `keyLabel`; 9 pruebas de choques y etiquetas. Evento `shortcut` (F5, F10) en `@pos/contracts`. `window.ts` bloquea Ctrl+R, Ctrl+Shift+R y zoom; F5/F10 se reenvían solo en keyDown y sin repetición; F10 y Alt sola se bloquean también al soltar (menú de Windows). Hook `useShortcuts` (`lib/shortcuts.tsx`): no actúa con diálogo abierto ni con el escáner a media lectura (`ScanDetector.isReading`), nunca maneja Enter, Supr con texto borra texto, Ctrl+P no imprime. Shell y Venta usan el mapa; Diagnóstico pasó de F8 a Ctrl+Shift+D. Acciones sin función aún (Ins, Ctrl+P, F5–F8, Supr) muestran aviso. El cobro (F1/F2/F4/←/→) solo está en el mapa. Escáner: una pausa del sistema a media lectura ya no la parte (`ScanDetector`, `maxStallMs`; fotos encadenadas en `scanner.tsx`).

- **A4 · Prueba en Windows:** aprobada el 7 de noviembre. Probados: F10, Alt sola, F5 sin recarga, Ctrl+R, Ctrl+Shift+R, Ctrl+P, zoom, F1/F3, Supr con texto, instancia única y Alt+F4.
  - **Pendiente de verificar en C1:** F5 cambia de ticket, Ctrl+P abre artículo común, Supr con el buscador vacío borra el renglón.

## Semana B

- **B1 · Usuarios:** mezclada (#4). Hecho:
  - **Contraseña en lugar del PIN** (scrypt de `node:crypto`, `timingSafeEqual`, NFC) en inicio de sesión, configuración inicial y e2e. `pin.ts` pasó a `services/password.ts`; el hash conserva el formato, así que un PIN viejo sigue sirviendo como contraseña.
  - **Migración `0001_wet_morgan_stark`:** `operators.pin_hash` → `password_hash` (renombrada, sin reconstruir la tabla); columnas `must_change_password`, `failed_attempts`, `locked_until`, `mobile_access`; tabla `cash_sessions` (`id` UUID, `business_date` en America/Mexico_City, `opening_cents`). Un `UPDATE` pone `must_change_password = 1` a los usuarios que ya existían: entran con su PIN y deben elegir una contraseña.
  - **«Comenzar nuevo turno»** (`Login`), `AbrirCaja` («¿Efectivo inicial en caja?», en centavos enteros) y `CambiarContrasena`. Si ya hay caja abierta, entra directo. `draft.save` exige caja abierta. La barra de estado muestra la caja real.
  - **Usuarios** (pestaña solo con `admin.usuarios`): alta, edición (rol, permisos, «Acceso desde el celular», que solo se guarda), contraseña, desactivar y activar (nunca se borra), desbloquear. Nombre único sin distinguir mayúsculas. La tienda no se queda sin admin activo (se revisa en la misma transacción); nadie se desactiva ni se cambia el rol a sí mismo. Cada cambio va a `outbox` sin hash ni contadores.
  - **Catálogo de permisos nuevo** en `@pos/core` (21 claves). Inventario, bitácora y administración son «nunca» para cajeros. Buscar con F10 y ver existencia en el ticket no requieren `inventario.ver` (escrito en el catálogo y en `REGLAS-NEGOCIO.md`). Claves viejas (`caja.gasto`, `caja.retiro`, `caja.verReportes`) eliminadas; `sanitizeCashierPermissions` las descarta.
  - **Bloqueo:** 5 intentos fallidos seguidos → 5 minutos, guardado en SQLite (sobrevive a reiniciar). El intento se cuenta antes de verificar, así una ráfaga en paralelo no logra más de 5 pruebas. Al vencer, el contador vuelve a 0 en el siguiente intento. El admin desbloquea.
  - **Sesión sin caché:** `AuthService` guarda solo el id y relee de la base el rol, los permisos, si está activo y si debe cambiar la contraseña en cada llamada. Si lo desactivan, la sesión se cierra y la ventana se entera.
  - **Cambio de contraseña obligatorio en main** (`access.ts`, `checkAccess`): con `must_change_password` solo se atienden `auth.changePassword` y `auth.logout` (y los canales públicos); el resto responde `DEBE_CAMBIAR_CONTRASENA`.
  - **Escáner en la contraseña:** `isPasswordScan` en `@pos/core`. Es lectura solo con 8 caracteres o más, todos con intervalos dentro de `maxGapMs` y Enter. Una lectura no llama a main ni cuenta como intento; una contraseña de 6 tecleada rápido sí se envía.
  - Ninguna contraseña ni hash llega a logs, respuestas IPC, `audit_log` ni `outbox` (hay prueba que busca el texto en las filas).
  - Pruebas: unitarias de contraseña, acceso, auth (bloqueo, vencimiento, reinicio, sesión sin caché, PIN migrado), usuarios (último admin, permisos «nunca», secretos) y caja (fecha de negocio en México); más `isPasswordScan` y el catálogo en `@pos/core`. E2e nuevas: configurar con contraseña y abrir caja con $500.50, escáner en la contraseña, alta de cajero con contraseña temporal, F3 sin permiso, 5 intentos y desbloqueo.
  - Falta: probar a mano con `npm run dev` y una base vieja con PIN. `PinPad` queda en `@pos/ui` sin usarse (se borra en otra tarea).

- **B2 · Catálogo:** mezclada (#5). Hecho:
  - **Migración `0002_catalogo`** (sin reconstruir tablas): `departments` (`name_key` único sin acentos), `products`, `product_barcodes` (código texto, único en la tienda), `stock_movements` y los índices. Siembra de los 10 departamentos con UUID fijos (sin `outbox`). Dos triggers dejan `stock_movements` solo para agregar (no están en el snapshot de Drizzle; ver `TRAMPAS.md`). `CHECK` en SQL para precio, costo, mayoreo y mínimo ≥ 0.
  - **`normalizeText`** en `@pos/core` (minúsculas y sin acentos) para `search_text` y `name_key`.
  - **`CatalogService`** (`services/catalog.ts`): búsqueda por prefijo (rango sobre el índice), con `%` en cualquier parte, código exacto primero, máximo 50, sin costo en los resultados; `byBarcode` (solo activos, o también inactivos en Productos); alta, edición y activar o desactivar con `outbox` en la misma transacción; avisos de «sin costo» y «precio menor al costo»; código repetido con el nombre del otro producto; departamentos (alta, renombrar, activar; «Sin departamento» no se desactiva).
  - **`recordMovement`** (`services/stock.ts`): movimiento y `stock_qty` en la misma transacción, con su fila en `outbox`. Todavía no lo llama ninguna pantalla (C1 y D3). ADR-011: `stock_qty` no viaja en el producto.
  - **Canales:** `products.search` y `products.byBarcode` con `venta.cobrar` (con `includeInactive`, además `inventario.ver`); `products.get` y `departments.list` con `inventario.ver`; alta, edición y activar con `inventario.editar`.
  - **Pantalla Productos (F3)** (`screens/Productos.tsx`, reemplaza al esqueleto `Inventario.tsx`): lista con búsqueda, alta, edición, códigos con chips, activar y desactivar, y diálogo de departamentos. El escáner, con la ventana cerrada, abre la ficha (aunque esté desactivado) o el alta con ese código; con la ventana abierta agrega el código a la lista. La lista muestra el departamento (`departmentId` va en `ProductSummary`, sin costo; el nombre sale de `departments.list`).
  - Pruebas: normalización; catálogo (siembra, búsqueda, `%`, acentos, código, límite de 50, duplicados, avisos, `outbox`, `byBarcode` con inactivos, migración 0002 sobre una base de B1); existencias (`stock_qty` = suma de movimientos, triggers en `sqlite_master`, solo se agrega); permisos del cajero; rendimiento con 5,000 productos (mediana < 50 ms y `EXPLAIN QUERY PLAN` con el índice de `search_text`). E2e: las dos del escáner en inventario pasaron a Productos (campo «Descripción»), alta con dos códigos y búsqueda por «cafe», «%molido» y cada código, código repetido, código tecleado a mano (lento, con Enter), escáner sobre un producto desactivado (abre la ficha, no el alta) y el cajero sin F3 ni canales de edición.
  - Main no deja cambiar la unidad (pieza o granel) si `stock_qty` ≠ 0 (`CatalogService.update`, con prueba).
  - Falta: probar a mano con `npm run dev` (alta con escáner, editar, desactivar, departamentos).

- **B3 · Importador del CSV:** mezclada (#6). Hecho:
  - **Funciones puras en `@pos/core`** (`import/`): lectura Latin-1, TSV con número de renglón, precios con `$` y comas a centavos, existencia con decimales (granel a gramos), `normalizeText` reutilizado. Columnas fijas de Abarrotes PDV; si faltan, el error lista cuáles. Excel binario o `.xlsx` (firmas `D0 CF 11 E0` y `PK`): «Este archivo es de Excel…». `NO_DEPARTMENT_ID` pasó a core (el catálogo lo reexporta).
  - **Departamentos:** los 9 por `name_key` más alias (`jugos y refresco`, `suavisantes`); «3», «0», eliminados, vacíos y desconocidos → «Sin departamento». Prueba de cada nombre y prueba en main de que los UUID de core son los de la migración.
  - **Códigos como texto;** notación científica → aviso, el producto sí se importa. Costo vacío o 0 → «sin costo». Precio 0, precio menor al costo y existencia negativa son avisos.
  - **Unidad inferida** (el archivo no la trae): decimales en la existencia o la palabra «granel» en el nombre (« kg», «kilo» y «/kg» se quitaron: atrapaban envases por pieza). La existencia y el mínimo de granel entran × 1000 (gramos). La vista previa cuenta cuántos salieron por cada señal. Ver `TRAMPAS.md`.
  - **`ImportService`** (`services/import.ts`): una sola transacción con `CatalogService.createIn/updateIn` (refactor de B2 sin cambio de comportamiento) y `recordMovement`. La vista previa es la misma importación dentro de una transacción que se deshace. Empata por código, o por nombre + departamento; sin movimientos previos → `inventario_inicial`; con movimientos y existencia distinta → `ajuste` «Reimportación»; igual o celda vacía → nada. Reimportar el mismo archivo no crea movimientos. Un renglón con nombre repetido y sin código se salta.
  - **Seguridad:** `import.pick` abre el diálogo nativo en main (`showOpenFile`, con foco devuelto) y devuelve un UUID; `preview` y `apply` solo reciben ese id. `preview` guarda el SHA-256 y `apply` lo compara. Los tres canales exigen `inventario.importar`. `POS_IMPORT_FILE` (solo con `POS_DATA_DIR`) salta el diálogo en las e2e.
  - **Pantalla Productos:** botón «Importar» (solo con el permiso), vista previa con conteos, señales de granel, errores y avisos (máximo 200, con el total) y botón «Importar».
  - Pruebas: 24 en core (parser, números, departamentos, unidad, muestra de 22 renglones en Latin-1), 18 del servicio (vista previa sin escribir, aplicar, reimportar dos veces, tres casos de existencia, rollback total, hash, Excel, columnas) y 1 e2e nueva (más el cajero sin permiso).
  - Con `inv.xls` real (solo local): 3,317 renglones, 58 saltados, 3,259 productos; reimportar deja 0 cambios y 0 movimientos nuevos.
  - Falta: probar a mano con `npm run dev` y el diálogo nativo en Windows.

## Semana C

- **C1 · Ticket, con el registro de la C2:** rama `feat/c1-ticket`. Hecho:
  - **main decide todo.** La ventana manda intenciones (`ticket.addBarcode`, `addProduct`, `addCommon`, `setQuantity`, `removeLine`, `toggleWholesale`, `park`, `switch`, `delete`, `get`) y main calcula renglones, precios e importes y avisa con `ticket.changed`. Se quitó `draft.save`, `draft.get` y `draft.clear`.
  - **`TicketService`** (`services/ticket.ts`, reemplaza a `draft.ts`): cada intención es una transacción (ticket en `drafts`, evento en `ticket_events` y su fila en `outbox`); si falla algo, no queda ninguna de las tres. Revisa sesión, permiso y caja abierta por su cuenta.
  - **Funciones puras en `@pos/core`** (`ticket.ts`): pieza, granel por kilos, granel por importe (el importe es exactamente lo tecleado y los gramos se derivan, enteros), mayoreo por renglón, común, «+»/«−», total.
  - **Precio congelado** al agregar (`retailCents` y `wholesaleCents` van en el renglón). Mayoreo es por renglón y no cambia aunque el catálogo cambie. Escanear de nuevo suma al renglón solo si es pieza, del mismo producto y con el mismo modo de precio; el granel y el común siempre son renglón nuevo.
  - **Varios tickets abiertos:** cada uno es una fila de `drafts` y el activo vive en `settings` (`ticket_activo`). F6 deja pendiente y abre otro (máximo 10), F5 pasa al siguiente (un ticket vacío que se deja se descarta). Todo sobrevive a reiniciar.
  - **Migración `0003_ticket_events`:** tabla `ticket_events` con dos triggers (solo se agrega; ver `TRAMPAS.md`) y `DELETE FROM drafts` (los borradores del esqueleto guardaban el código como producto).
  - **Eventos con signo, pensados para la C2:** `agregado` (positivo), `cantidad` (delta ±1 con su importe), `borrado` (cantidad e importe completos, negativos), `ticket_eliminado` (un evento por renglón), `mayoreo` (precio anterior y nuevo; en importe va la diferencia), `no_encontrado` (en 0). Para cada ticket, la suma de los importes de sus eventos es su total (prueba). `cobrado` lo emitirá la C3. La fuente (`escaner`, `busqueda`, `comun`, `teclado`) distingue una lectura de un código tecleado a mano.
  - **Pantalla de venta:** columnas código, descripción, precio, cantidad, importe, existencia y descuento (siempre $0.00; aplicarlo queda fuera). Total grande, pestañas de tickets, existencia ≤ 0 en rojo sin bloquear. Diálogos: Varios (Ins), Granel (por kilos o por importe), Artículo común (Ctrl+P) y Buscar producto (Enter con texto que no es un código). Supr con el buscador vacío borra el renglón; con texto borra texto. ↑ y ↓ mueven la selección.
  - **«+» y «−»** entran al mapa de atajos de `venta` (la prueba de choques pasa). «+» lo confirmó la clienta. **«−» es una propuesta** (exige `venta.borrarRenglon`, no baja de 1, avisa «Usa Supr…»): la tecla está en una línea de `shortcuts.ts`, la función en `Venta.tsx` (`decrementSelected`) y la regla en `core/ticket.ts` (`withQuantityDelta`). En granel no aplica.
  - **Escáner con un diálogo de la venta abierto:** la lectura no se escribe en sus campos y avisa «Termina o cancela el diálogo antes de escanear.»
  - **Escáner y atajos de una tecla:** el detector ya contaba la primera tecla como inicio de lectura y habría suprimido «+» y «−». `ScanDetector.isBurst` pide dos teclas rápidas; `useScanBusy` lo usa para teclas de un carácter.
  - Pruebas: 19 en core (`ticket.test.ts`) más las de atajos y de `isBurst`; 40 del servicio (suma al renglón, «+» deja su evento, precio congelado, permisos, un evento por intención, eventos con signo, falla a media transacción, triggers, varios tickets, migración 0003 y rendimiento: con 50 renglones, la mediana de escanear a `ticket.changed` es menor de 100 ms); e2e: se dan de alta productos por `products.create`, y hay pruebas nuevas de escanear dos productos y uno dos veces, Ins 3, «+» (con y sin texto), granel por importe, existencia en rojo, escáner con el diálogo de granel abierto, Supr, F6 y F5, y reinicio con dos tickets.
  - **Decisión:** `ticket.setQuantity` solo recibe delta (no cantidad absoluta), para que dos «+» rápidos no se pisen.
  - Falta: probar a mano con `npm run dev` (granel, F11, F6/F5, escáner real con el diálogo abierto); el CI de Windows; mezclar a `main`. La pantalla «Escaneado y no cobrado» (C2) y el descuento de existencia (C3) no están en esta tarea.

- **C3 · Cobro:** rama `feat/c3-cobro`. Hecho:
  - **`SalesService.charge`** (`services/sales.ts`, canal `sales.charge`, permiso `venta.cobrar`): recibe `{ticketId, saleId, paidCents, notes, print}`; main recalcula el total desde el ticket guardado (`ticketTotal`). Exige sesión y caja abierta. UNA transacción: `sales`, `sale_lines`, `recordMovement('venta', −cantidad)` por renglón con producto (los comunes no mueven), un evento `cobrado` por renglón en negativo (`TicketService.closeCharged`), `outbox` de todo y borrado del borrador; si era el ticket activo, abre uno nuevo vacío y los pendientes siguen. Si algo falla, no queda nada y el folio no se gasta.
  - **Idempotencia:** el `saleId` nace al abrir el diálogo. Repetirlo responde la venta existente (sin escribir, sin emitir, sin imprimir); con otro ticket da `CONFLICTO`. Un ticket ya cobrado con otro `saleId` da `NO_ENCONTRADO` (el borrador ya no existe; además `sales_ticket_uq`).
  - **Migración `0004_sales`:** `sales` (folio único por `device_id`, `rounding_cents`, `status` `cobrada`/`cancelada`, CHECK de pago y cambio con redondeo) y `sale_lines` (precio, modo y costo congelados; `cost_cents` y `cost_total_cents`). Los CHECK ya contemplan la cancelación (D2) y el redondeo para no reconstruir la tabla (ver `TRAMPAS.md`).
  - **`@pos/core` `sale.ts`:** `amountDueCents` (regla de redondeo aislada, hoy 0; PENDIENTE de la clienta), `canPay`, `changeCents`, `lineCostCents` (mismo redondeo que el importe).
  - **Impresión:** interfaz `Printer` y `NullPrinter` (`devices/printer.ts`). F1 cobra igual y devuelve `printWarning` «Impresora no configurada»; un fallo al imprimir nunca deshace la venta. Se conecta en la F1 de la semana F.
  - **Ventana:** `CobroDialog` (total grande, «Pagó con», cambio en vivo, Exacto/$50/$100/$200/$500, notas con F4). Usa el contexto `cobro` del mapa (F1, F2, F4; Esc lo cierra el diálogo; ←/→ no hacen nada porque solo hay efectivo); no se agregaron teclas. Tras cobrar: panel «Cambio: $X» sin robar el foco, ticket nuevo vacío y foco en el buscador. F12 con el ticket vacío avisa.
  - Pruebas: 31 en `sales.test.ts` (total recalculado con pieza, granel por kilos y por importe, mayoreo y común; doble cobro con el mismo `saleId`; existencia en piezas y gramos; costo congelado y `cost_total_cents`; CHECK con redondeo ≠ 0 y `cancelada`; folios; «pagó con» menor; falla a media transacción; invariante de eventos en ticket cobrado y eliminado; pendientes; caja cerrada; impresión; migración; 50 renglones en menos de 200 ms de mediana) y 8 en `sale.test.ts` (core). E2e nuevas: F12+Esc deja el ticket igual, «pagó con» menor no deja cobrar, vender 3 productos con $500 y F2 (cambio, folio 1, ticket vacío, existencia menor en Productos, pendiente sigue), F12 vacío avisa, y cobrar el pendiente con Exacto y F1 (folio 2, aviso de impresora).
  - **Decisión:** `venta.cobrar` es «siempre» del cajero, así que su `SIN_PERMISO` en el servicio es solo respaldo y no tiene prueba que lo fuerce (ver `TRAMPAS.md`).
  - Falta: probar a mano con `npm run dev` (F12, F1/F2/F4/Esc, foco tras cobrar, escáner con el cobro abierto); el CI de Windows; mezclar a `main`.

- **C2 · Pantalla «Escaneado y no cobrado»:** rama `feat/c2-bitacora`. Hecho:
  - **Canal `bitacora.report`** (`reportes.bitacora`, solo admin; el cajero recibe `SIN_PERMISO`). `BitacoraService` (`services/bitacora.ts`) solo lee `ticket_events` (sin migración, sin escrituras) y `buildBitacoraReport` (`@pos/core`, `bitacora.ts`, pura) agrupa y suma. La ventana (`screens/Bitacora.tsx`, pestaña «Bitácora» en Shell, sin tecla) no suma nada.
  - **No cobrado:** eventos `borrado`, `cantidad` con cantidad negativa y `ticket_eliminado`, por día de negocio (México) y usuario. Fila: hora, usuario, «Ticket N» (orden del primer evento del día), producto, cantidad, importe y tipo. Totales por usuario y del día. Lo cobrado no aparece.
  - **Aparte, sin sumar al no cobrado:** conteo de códigos no encontrados; «Tickets abiertos ahora» (solo al consultar hoy; todos los abiertos aunque hayan empezado ayer, con inicio, usuario, renglones y total actual = suma de todos sus eventos); «Cambios a mayoreo» (hora, usuario, producto, precio anterior, nuevo y diferencia en el importe del renglón, con total propio).
  - Pruebas: 9 en `bitacora.test.ts` (totales exactos con todo tipo de eventos, filtros por usuario y por día cerca de medianoche UTC, abierto de ayer sale hoy y no ayer, mayoreo ida y vuelta, `SIN_PERMISO`/`SIN_SESION`, no escribe) y 1 e2e (escanear, borrar un renglón y cobrar el resto: la pantalla suma una sola fila; el cajero ni ve la pestaña ni consulta el canal).
  - **Arreglo del escáner (visto en el CI de Windows):** si el buscador tomaba el foco a media lectura (Venta termina de cargar justo después de volver a ella), el campo solo recibía el final del código y la lectura se perdía. Ahora el enrutador (`lib/scanner.tsx`, `stripCodeTail`) detecta que el campo no termina con el código leído, deshace los restos y entrega la lectura entera a la pantalla. E2e: el foco pasa al buscador a media lectura y volver a Venta con una lectura inmediata (6 veces). No se reprodujo con la CPU saturada en Fedora; se reprodujo forzando el cambio de foco.
  - **No implementado a propósito:** el «aviso de bitácora» (alertas), pendiente de la clienta.
  - Falta: probar a mano con `npm run dev`; el CI de Windows; mezclar a `main`.

## Semana D

- **D1 · Caja:** mezclada (#10). Hecho:
  - **Migración `0005_caja`** (sin reconstruir tablas): `cash_movements` (`type` entrada/salida, `amount_cents > 0`, `reason` de 1 a 120, con CHECK en SQL, índice por caja) y dos columnas nuevas en `cash_sessions` con `ADD COLUMN`: `expected_cents` y `cut_summary` (JSON). Dos triggers dejan `cash_movements` solo para agregar (no están en el snapshot de Drizzle; ver `TRAMPAS.md`).
  - **Funciones puras en `@pos/core`** (`cash.ts`, reescrito; el `CashTotals` viejo con devoluciones, gastos y retiros no lo usaba nadie y se quitó): `buildCashCut`, `redactCashCut`, `withdrawalCheck` (aquí vive el tope de salidas, hoy `MAX_WITHDRAWAL_CENTS = null`), `cashDifference` y los tipos del corte.
  - **`CorteService`** (`services/corte.ts`): `entrada`/`salida` (idempotentes por `movementId`; la salida se valida contra lo esperado DENTRO de la transacción; `outbox` en la misma), `cut` (sin cerrar), `close`, `printCut`, `history` (máximo 60), `historyDetail` y `reprint`. Canales `cash.entrada`, `cash.salida`, `cash.cut`, `cash.close`, `cash.printCut`, `cash.history`, `cash.historyDetail`, `cash.reprint`.
  - **Cierre en UNA transacción:** `UPDATE … WHERE closed_at IS NULL` (cerrar dos veces da `CONFLICTO`), foto completa en `cut_summary`, `expected_cents`, `outbox`. Avisa cuántos tickets con renglones quedan abiertos; pasan a la siguiente caja. Tras cerrar, `cash.changed` hace que la app pida «¿Efectivo inicial en caja?» y vender da `CONFLICTO` (las reglas de C1 y C3 ya lo hacían).
  - **Permisos:** `caja.entrada`, `caja.salida` y `caja.corte`. La ganancia, las «Ventas sin costo registrado» y las ventas por departamento solo van con `reportes.ver`; main las manda en `null` (en `cash.cut`, en el cierre, en el historial y en lo que se imprime). La foto guarda todo.
  - **Impresión:** `Printer.printCashCut`; `NullPrinter` avisa «Impresora no configurada» y un fallo al imprimir nunca deshace el cierre. Se conecta en la F1 de la semana F.
  - **Costo 0 = sin costo:** `CatalogService.create/update` guardan 0 como `null` (igual que el importador) y avisan «sin costo».
  - **Ventana:** F7 y F8 en Venta (`MovimientoDialog`; el error de main se ve dentro del diálogo). La pestaña «Corte» (solo con `caja.corte`) muestra el efectivo, los movimientos y, con `reportes.ver`, departamentos, ganancia y ventas sin costo. «Cerrar corte» va en dos pasos: «Revisar» (main calcula la diferencia) y «Cerrar corte» o «Cerrar e imprimir». «Cortes anteriores» con detalle y «Reimprimir».
  - Pruebas: 9 en `core` (`cash.test.ts`: esperado con redondeo, cancelada, ganancia con y sin costo, departamentos y comunes, redacción, regla de salida), 32 en `corte.test.ts` (movimientos, permisos, corte con ventas reales, redondeo forzado en la base, foto que no cambia, cierre atómico con falla a medias, tickets abiertos, `CONFLICTO` al vender tras cerrar, redacción en cut/close/historial/impresión, límite del historial, triggers y CHECK) y 1 en `catalog.test.ts` (costo 0). E2e nueva al final de `caja.spec.ts`: cierra la caja que dejaron las pruebas, abre con $500, vende, F7 $100, F8 (una salida de $9,999 se rechaza en el diálogo; una de $50 pasa), el corte muestra $500.00 / $100.00 / $18.50 / $50.00 / $568.50, cierra con $560 (faltan $8.50) y la app vuelve a pedir el efectivo inicial; luego se ve en «Cortes anteriores».
  - **Pendientes de la clienta:** tope de salidas (`withdrawalCheck`) y fondo de caja y turnos (por ahora una caja por PC hasta que alguien la cierre).
  - **Reemplazado por la D2 (ADR-012):** la nota de la D1 «cancelar una venta de una caja cerrada genera una salida; si es de la caja abierta, solo se excluye» ya no vale. Ahora el corte cuenta todas las ventas y resta los reembolsos registrados en su caja.
  - **Nota:** las e2e usan el build de `out/`; con `npx playwright test` solo hay que correr antes `npm run build -w @pos/desktop` (o usar `npm run test:e2e`). Ver `TRAMPAS.md`.
  - Falta: probar a mano con `npm run dev` (F7, F8, la salida rechazada, el corte con un cajero sin `reportes.ver`, cerrar y abrir de nuevo); el CI de Windows; mezclar a `main`.

- **D2 · Ventas del día:** rama `feat/d2-ventas`. Hecho:
  - **Cambio de regla (ADR-012, `REGLAS-NEGOCIO.md`):** cancelar y devolver son **reembolsos** registrados en la caja abierta del momento. `esperado = inicial + entradas + ventas − reembolsos − salidas`; las ventas cuentan todas (cobradas y canceladas); la ganancia, las ventas sin costo y los departamentos restan lo reembolsado (costo proporcional). Los cortes cerrados no cambian; una foto sin reembolsos se lee con cero (`normalizeCashCut`). `buildCashCut` recibe `refunds` y `refundLines`; `CashCut` gana `refundsCents` y `refundsCount`.
  - **Migración `0006_ventas`** (sin reconstruir tablas): `sale_refunds` (kind, `cash_session_id` de la caja ABIERTA, motivo 1–120, importe y costo, índice único parcial «una cancelación por venta»), `sale_refund_lines` y tres `ADD COLUMN` en `sales` (`cancelled_at`, `cancelled_by`, `cancel_reason`). Cuatro triggers (solo se agrega) a mano al final del SQL; todo lo demás está en `schema.ts` y el snapshot coincide. drizzle-kit no preguntó nada.
  - **`refund.ts` en `@pos/core`:** `refundLineAmounts` (pieza = cantidad × precio; granel proporcional; el último reembolso de un renglón toma el resto exacto, también en el costo), `remainingQty`, `refundCheck`.
  - **`VentasService`** (`services/ventas.ts`): `list` (por día o por folio), `detail`, `reprint`, `devolver` y `cancelar`. Cada reembolso es UNA transacción: reembolso y renglones, `recordMovement('devolucion'|'cancelacion', +cantidad)` por renglón con producto (los comunes no), cancelación de la venta, `audit_log` (`writeAudit(tx)`, nuevo en `audit.ts`) y `outbox`. Idempotente por `refundId`; cancelar dos veces es `CONFLICTO`; requiere caja abierta; no puede pasar del efectivo esperado.
  - **Decisiones tomadas con Ivan:** cancelar regresa también el redondeo (la devolución parcial no lo toca; el reembolso que deja la venta sin nada lo incluye, para que se cumpla `reembolsado = total + redondeo`). Una venta ya devuelta por completo: cancelar da `VALIDACION` «Ya se devolvió todo.» y sigue `cobrada`; la lista y el detalle muestran «Devuelta» (calculado en main, no se guarda).
  - **Canales:** `sales.list`, `sales.detail`, `sales.reprint` (`venta.verDelDia`), `sales.return` (`venta.devolucion`) y `sales.cancel` (`venta.cancelar`). La ventana nunca manda importes.
  - **Ventana:** pestaña «Ventas del día» (sin tecla), con día, folio, lista, detalle, «Reimprimir» (avisa «Impresora no configurada»), «Devolver artículos» y «Cancelar venta» (`ReembolsoDialog`: el `refundId` nace al abrirlo y el error de main se ve dentro). La pestaña «Corte» muestra «Cancelaciones y devoluciones (n)». `SaleReceipt` gana `reprint?`.
  - **Pruebas que cambiaron (no se debilitaron):** «venta cancelada no cuenta» (`cash.test.ts` y `corte.test.ts`) pasó a «sigue contando como venta; lo que la quita es su reembolso». Exigen lo mismo de fondo (efectivo, ganancia y departamentos quedan como si la venta no existiera tras cancelarla) por la vía del reembolso; el cambio de estado sin reembolso ya no altera el corte. «La foto no cambia» se quedó igual. Los selectores de las e2e de la pestaña «Ventas» pasaron de `/Ventas/` a `/^Ventas(?! del)/`, porque la pestaña nueva también dice «Ventas».
  - Pruebas nuevas: 6 en `refund.test.ts` y 5 más en `cash.test.ts` (core), 33 en `ventas.test.ts` (devolución parcial de pieza y de granel con resto exacto, cancelar con devoluciones previas, vender $100 → devolver $30 → cancelar el resto deja el esperado en el inicial, caja cerrada → reembolso en la abierta sin tocar la foto, ganancia y sin costo netos, existencia en gramos, comunes sin movimiento, más de lo vendido, reembolso mayor que lo esperado, mismo `refundId`, doble cancelación, redondeo ≠ 0, «Devuelta», permisos, atomicidad con un trigger que falla, lista por día y por folio, reimpresión, triggers y CHECK) y 1 en `corte.test.ts` (foto vieja). E2e nueva al final de `caja.spec.ts`: vender 3 productos, buscar por folio, devolver 1 (existencia sube, el corte muestra −$20.00), cancelar el resto (estado «Cancelada», existencia y esperado de partida) y cancelar otra vez por el canal (`CONFLICTO`).
  - **Pendientes de la clienta:** el tope de salidas sigue aislado en `withdrawalCheck` (el reembolso solo exige no pasar del efectivo esperado); ¿se regresa efectivo o se cambia por otro producto? (hoy solo efectivo).
  - Falta: probar a mano con `npm run dev` (devolver, cancelar, reimprimir, venta de una caja cerrada); el CI de Windows; mezclar a `main`.

- **D3 · Inventario:** mezclada (#12). Hecho:
  - **Sin migración.** `recordMovement` (`services/stock.ts`) ganó `id?` opcional: el `movementId` de la ventana es el id del movimiento (PK de `stock_movements`), y de ahí sale la idempotencia. Quien no lo pasa se comporta igual que antes.
  - **`InventoryService`** (`services/inventory.ts`; canales `inventory.add`, `inventory.count`, `inventory.low`): **no exige caja abierta** (no mueve efectivo), solo sesión y permiso (`inventario.ajustar` para escribir, `inventario.ver` para los bajos).
    - `addStock`: `recordMovement('entrada', +qty, costo)` y, si hay costo > 0, actualiza `products.cost_cents` (último costo) y escribe el producto en `outbox` (`CatalogService.setLastCostIn`), todo en una transacción. Costo 0 = `null` y no pisa el costo anterior. Granel: main recibe gramos y el costo es por kilo.
    - `countAdjust`: recibe la existencia CONTADA y un motivo (1–120); main calcula la diferencia contra `stock_qty` dentro de la transacción y registra `ajuste`. Diferencia 0 → `VALIDACION` «La existencia ya es esa.»; conteo negativo → `VALIDACION`. Se revisa el `movementId` ANTES de calcular: un reintento responde el movimiento original aunque la existencia haya cambiado. Mismo id con otro producto o tipo → `CONFLICTO`.
    - `lowStock`: activos con `min_stock > 0` y `stock_qty <= min_stock`, por lo que falta, con filtro por departamento. Solo lectura.
  - **Ventana:** F4 abre «Inventario» (con `inventario.ajustar`; sin permiso, aviso). El atajo no cambió en `@pos/core`. Buscar o escanear un producto, «Agregar» (piezas o kilos, costo opcional), «Contar» (piezas o kilos contados y motivo) y la tabla «Productos bajos». `movementId` nace al abrir cada diálogo.
  - Pruebas: 20 en `inventory.test.ts` (entrada con existencia y último costo, granel, costo 0, atómico, caja cerrada, mismo `movementId`, conteo + y −, diferencia 0, conteo negativo, bajos que incluye y excluye, filtro, permisos), 1 en `stock.test.ts` (`id` explícito). E2e nuevas al final de `caja.spec.ts`: F4 → agregar 10 piezas con costo → Productos muestra existencia y costo; conteo (diferencia 0 rechazada en el diálogo) y producto bajo en la lista; recorrido de cambio de unidad (ajuste a 0 → cambiar unidad en Productos → ajuste a lo contado en kilos), que funciona sin código especial; y F4 del cajero con aviso.
  - Sin el reporte de movimientos (recortado).
  - Falta: probar a mano con `npm run dev` (escáner en Inventario, granel); el CI de Windows; mezclar a `main`.

## Semana E

- **E1 · Supabase:** rama `feat/e1-supabase`. Hecho (nada se aplicó al proyecto remoto; Ivan aplica con `supabase db push`):
  - **Tres migraciones nuevas** (la base `20261005000000_base.sql` no se tocó; no se sabe si ya se aplicó, así que se trata como aplicada): `…01_permisos`, `…02_espejo`, `…03_lectura_celular`. Probadas aplicándolas desde cero en Postgres local con la CLI de Supabase y podman.
  - **Tablas espejo** de las 12 entidades que la caja escribe en `outbox` (`operators` → `store_users`, `departments`, `products`, `stock_movements`, `ticket_events`, `sales`, `sale_lines`, `sale_refunds`, `sale_refund_lines`, `cash_sessions` con `cut_summary`, `cash_movements`, `audit_log`; `product_barcodes` se llena sola desde `products.barcodes`). Aceptan el payload tal cual: `toMirrorRow` en `@pos/core` solo pasa camelCase a snake_case y agrega `store_id`. Upsert por `(store_id, id)`. Sin llaves foráneas entre ellas. `audit_log` no estaba en la lista mínima, pero la caja lo escribe y la E2 se habría atorado.
  - **Solo agregar** también en la nube: `stock_movements`, `ticket_events`, `cash_movements`, `sale_refunds`, `sale_refund_lines`, `audit_log` (sin UPDATE ni DELETE; el trigger frena hasta a la llave secreta). Un reenvío viejo no pisa lo nuevo (`updated_at`), una venta cancelada no vuelve a cobrada y una caja cerrada no se reabre.
  - **Los 10 departamentos** se siembran con los mismos UUID de `0002_catalogo.sql` al crear cada tienda (y para las que ya existan).
  - **Permisos en SQL:** `permission_catalog` con las 21 claves, `role_has_permission()` (igual a `can()`), `has_permission(usuario, permiso)`, `my_stores_with()`, `can_read()` y `can_see_cost()`. Prueba de Vitest que lee la migración y falla si difiere de `@pos/core` en una clave, regla o valor por defecto (se comprobó cambiando una a propósito).
  - **Identidades y RLS (ADR-013):** la cuenta de la tienda (`owner`) es la única que escribe, solo en su tienda, y nunca borra. Los usuarios del celular (`store_users.auth_user_id`, que llenará la E3) solo leen, activos y con acceso al celular, según el permiso de la pantalla equivalente. El costo y la ganancia solo con `reportes.ver`: las tablas con costo solo las lee la cuenta de la tienda y el celular lee las vistas `mobile_*`.
  - **Requisito de la E5:** la cuenta de la tienda **nunca** entra desde el celular. El celular debe rechazar cualquier cuenta que no esté ligada a un `store_users`; la clienta usa en el celular su usuario admin espejo. (La caja, a su vez, rechaza activarse con una cuenta del celular.)
  - **pgTAP** (`supabase/tests/database/`, 134 pruebas): la PC escribe su tienda y no otra; el celular lee según permisos y no escribe; un cajero con `venta.verDelDia` y sin `reportes.ver` ve los renglones con el costo en `null`; con `caja.corte` y sin `reportes.ver` ve el corte con ganancia, ventas sin costo y departamentos en `null`; desactivado, sin acceso al celular, `viewer` viejo, otra tienda y `anon` no ven nada; las seis tablas de solo agregar rechazan UPDATE y DELETE, también como `postgres`.
  - **CI:** `.github/workflows/supabase.yml` (ubuntu, CLI 3.4.0, `supabase db start` y `supabase test db`). El de Windows no cambió. Cómo correrlas en Fedora con podman, en `supabase/README.md`, junto con los pasos para crear el proyecto (desactivar registro, crear la cuenta de la tienda, `link`, `db push`, `.env.local`).
  - **Activación en la caja:** pestaña «Nube» (solo `admin.configuracion`), canales `cloud.status`, `cloud.connect` y `cloud.disconnect`. `CloudService` inicia sesión con supabase-js (solo URL y llave publicable de `MAIN_VITE_SUPABASE_URL` y `MAIN_VITE_SUPABASE_PUBLISHABLE_KEY`, ver `apps/desktop/.env.example`), busca la tienda de la cuenta (o la crea con `create_store`), registra el equipo en `devices` y guarda `{storeId, storeName, email, userId, refreshToken}` cifrado con `safeStorage` en `settings.cloud_session`. La contraseña no se guarda; ni el token ni el correo llegan a logs, auditoría, `outbox` ni a la ventana (hay prueba que los busca). «Desconectar» borra todo y vuelve a modo local. Si el sistema no puede cifrar, no conecta. Sin la URL y la llave en el build, la pantalla dice «Esta versión no tiene la nube configurada.» y supabase-js ni entra al bundle. Todavía no sincroniza (E2).
  - Pruebas: 8 en `core` (`cloud.test.ts`) y 4 del catálogo SQL = TypeScript; 21 en `cloud.test.ts` de desktop (cifrado, sin texto plano, cuenta del celular rechazada, caja revocada, doble intento, desconectar, permisos de los canales); 3 en `cloud-mirror.test.ts` (recorrido real con los servicios: cada fila de `outbox` cabe en su tabla de la nube, con tipos y columnas obligatorias; se comprobó quitando una columna a propósito); 1 e2e (admin ve «Nube», cajero ni la ve ni llama los canales).
  - **Decisiones:** el `store_id` local (`settings.store_id`) no es el de la nube; la E2 usa el de `cloud_session`. `store_members` con rol `viewer` ya no ve datos espejo (la tabla se queda). El refresh token rota en cada uso: la E2 debe guardar el nuevo, cifrado.
  - Falta: probar a mano con el proyecto de Ivan (`supabase db push`, `.env.local`, conectar, reiniciar, desconectar; ver en el panel la tienda con sus 10 departamentos y el equipo en `devices`); el CI de Linux y el de Windows; mezclar a `main`. Con `safeStorage` en Fedora hace falta un llavero activo para poder conectar (ver `TRAMPAS.md`).

## Siguiente

Lo que siga en `docs/PLAN.md` (E2: sincronización). Pendientes de la clienta: el redondeo (hoy 0), el tope de salidas y el fondo de caja y turnos.

### Pendientes para E1 (hechos)

- La migración de Supabase siembra los mismos 10 departamentos, con los mismos UUID que `apps/desktop/drizzle/0002_catalogo.sql`.
- La nube deriva la existencia sumando `stock_movements` (vista `mobile_stock`); el producto no trae `stock_qty` (ADR-011).

### Pendientes para E2

- Mandar cada fila con `toMirrorRow` y `store_id` de `CloudService.session()`; las de `APPEND_ONLY_TABLES` con `ON CONFLICT DO NOTHING`; el resto con upsert por `store_id,id`.
- Guardar el refresh token nuevo (rota en cada uso), cifrado.
- `outbox` nunca manda `product_barcodes`: viajan dentro de `products.barcodes`.

### Requisito para E5

- El celular rechaza cualquier cuenta que no esté ligada a un `store_users` (la cuenta de la tienda nunca entra desde el celular).

## Decisiones vigentes que reemplazan al prompt maestro

| Tema | Decisión |
|---|---|
| Atajos | Los del sistema de la clienta: F1 Ventas, F2 Clientes, F3 Productos, F4 Inventario, INS Varios, Ctrl+P Artículo común, F10 Buscar, F11 Mayoreo, F7 Entradas, F8 Salidas, Supr Borrar, F5 Cambiar, F6 Pendiente, F12 Cobrar. Al cobrar: F1 cobra e imprime, F2 cobra sin imprimir, F4 notas, Esc cancela |
| Inicio de sesión | Usuario y contraseña, no PIN. El celular usa los mismos usuarios y permisos |
| Pagos | Solo efectivo. Sin crédito, sin kits, sin promociones (por ahora) |
| Cajeros | No se migran; se crean desde cero |
| Departamentos | Los 9 del CSV. Los «3», «0», eliminados y demás quedan como «Sin departamento» |
| Bitácora del ticket | Todo lo escaneado o agregado, aunque se borre. La ve el admin en la PC y en el celular |
| Supabase | Por ahora el proyecto de Ivan; después se pasa a la cuenta de la clienta |

## Pendientes de la clienta

- Modelo de impresora y de escáner (el cajón es manual, de palanca)
- Cómo resta cantidad en el ticket (la C1 usa «−» mientras tanto)
- Si el mayoreo tiene cantidad mínima (no está implementada)
- Fondo de caja y turnos
- Historial de ventas: migrar o no
- Respaldo de la base de Abarrotes PDV
- Laptop: Lenovo IdeaPad Slim 3 15AMN8 (Ryzen 5 7520U, 8 GB, 512 GB), en evaluación
- Redondeo (lo necesita la C3), tope de salidas (la D1) y aviso de bitácora (la C2)

## Problemas conocidos

- **CI de Windows, dos pruebas inestables (`fix/ci-inestables`, mezclada en #13; arregladas; en ambos casos fue la prueba, no la app):**
  - Rendimiento: «cobrar un ticket de 50 renglones…» falló por el timeout de 5 s de Vitest. El umbral de 200 ms no falló; la preparación (350 transacciones) era lo lento. Ahora el ticket se arma una vez, cada repetición cobra una copia sembrada en `drafts`, y las tres pruebas de rendimiento llevan timeout de 30 s. Umbrales sin cambio.
  - E2e «con un diálogo de la venta abierto…»: el helper `scan` manda una tecla por viaje de Playwright y un tropiezo tras el primer dígito lo dejaba en el campo («0.57»). Reproducido a propósito. Las e2e usan `scanWhole` (todas las teclas de golpe desde main); `scan` queda solo para la prueba que depende del foco que llega a media lectura. Ver `TRAMPAS.md`.
  - **Regla nueva:** después de mezclar a `main` se revisa también el CI de `main`, no solo el de la rama.

- La e2e «si la ventana se cae, se recupera con la sesión y la venta en curso» falla también en `main` cuando se corre sin `xvfb-run` (comprobado en A2). Confirmado en A3 con `xvfb-run -a`: también falla en `main`. En B1 sigue fallando igual con `xvfb-run -a` (no se volvió a correr en `main`); como las pruebas son en serie, las que vienen después no se ejecutan, así que en B1 se corrieron con `--grep-invert "si la ventana se cae"`: las otras 15 pasan.
- La e2e «si la ventana se cae, se recupera…» falla en Fedora como usuario normal (con o sin `xvfb-run`) y pasa en el CI de Windows. Sospecha: sandbox de Chromium. Revisar en otra tarea.
- `engines` del `package.json` raíz dice `node >=22.12`, pero `AGENTS.md` fija Node 24. El CI usa `.node-version` (24). Pendiente decidir si se sube `engines`.
- La e2e «en inventario escanear en Nombre no ensucia el campo» falló en el CI de Windows (`Sabritas7501`) y no se reproduce en Fedora, ni con la CPU saturada. Causa: el sistema se trababa más de `maxGapMs` a media lectura y el detector la partía en dos. Mitigado en A3 (detector tolera tropiezos de hasta 300 ms y encadena las fotos); otra e2e provoca el tropiezo a propósito. Con la CPU saturada aún falló 1 de 30 por una pausa mayor que 300 ms. Vigilar el CI.
- Obsoleto desde B1: el inicio de sesión ya no usa `PinPad`. El enrutador del escáner sigue sin intervenir en contraseñas ni en `data-scan="off"`; en Login, `isPasswordScan` decide si lo escrito fue un lector.
- En la e2e «la sesión y la venta siguen después de cerrar y abrir la app» se vio una vez, en Fedora con `xvfb-run -a`, que la contraseña tecleada tras reiniciar fue rechazada («Te quedan 4 intentos»). Se reprodujo el reinicio 60 veces (30 normal y 30 con la CPU saturada), tecleando en cuanto aparece «Hola, …», y el campo siempre recibió la contraseña completa: no se reproduce. Causa probable: la prueba tecleaba antes de que el campo tuviera el foco. `typePassword` ahora espera `toBeFocused()`. Si vuelve a fallar, investigar el detector en Login.
- Un turno nuevo no cierra la caja anterior: la caja la cierra el corte (D1). Mientras nadie la cierre, la caja abierta se comparte entre usuarios y sobrevive a reiniciar la app (una caja por PC; fondo de caja y turnos, pendientes de la clienta).
- La pausa mayor que 300 ms a media lectura (`maxStallMs`) sigue sin tolerarse a propósito.
- Si `quick_check` no da `ok`, igual se migra. Evaluar no migrar una base dañada.
- En Fedora, `datos/` y `respaldos/` quedan con permisos 755 y `tienda.db` con 644. Para F2: carpetas 0700 y archivos 0600.
