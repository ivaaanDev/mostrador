# Plan de desarrollo (reemplaza al plan del esqueleto)

**Entrega:** viernes 11 de diciembre de 2026.
**Arranque real:** miércoles 4 de noviembre. El esqueleto y el renombrado a Mostrador ya están hechos.
**Columna «Carril»:**
- **Núcleo:** toca contrato IPC, base, permisos o sincronización. Va en secuencia, una tarea a la vez.
- **Aislado:** se puede hacer en paralelo en otra rama, porque no toca los mismos archivos.

Cada tarea termina cuando `npm run check` y `npm run test:e2e` pasan, el CI está en verde, `docs/ESTADO.md` está actualizado y la rama está mezclada a `main`.

---

## Semana A · 4 al 6 de noviembre: base para trabajar rápido

| # | Tarea | Carril | Contrato |
|---|---|---|---|
| A1 | Repo y CI | Núcleo | Repo privado `mostrador` en GitHub. `.gitattributes` con `* text=auto eol=lf`. `.github/workflows/windows.yml` en `windows-latest` (push a `main` y manual): `npm ci`, `check`, `test:e2e`, `dist:win` y sube el `.exe` como artefacto. `dist:win` falla con un mensaje claro si no corre en Windows |
| A2 | Migraciones seguras | Núcleo | En `openDatabase`: `foreign_key_check` como base → `foreign_keys=OFF` fuera de la transacción → `migrate()` → `foreign_key_check`. Si hay violaciones nuevas: cerrar, restaurar el respaldo previo (borrando `-wal` y `-shm`), marcar la migración como fallida y mostrar una pantalla de soporte. Prueba de regresión con una tabla padre que se reconstruye y sus hijas. Prueba de que el journal tiene fechas crecientes |
| A3 | Atajos | Núcleo | Mapa único en `@pos/core` con las teclas del sistema de la clienta (ver `AGENTS.md`). Prueba de choques. main reenvía F5 y F10 por IPC como evento `shortcut`; nunca recargan ni activan el menú de Windows. La e2e de F5 cambia a «no recarga y cambia de ticket» |
| A4 | Prueba en Windows | Ivan | Instalar el `.exe` del CI en tu Windows. Probar: Diagnóstico (Ctrl+Shift+D) con diálogo nativo y escribir enseguida; F10 y luego escribir; F5 no recarga |

## Semana B · 9 al 13 de noviembre: usuarios y catálogo

| # | Tarea | Carril | Contrato |
|---|---|---|---|
| B1 | Usuarios | Núcleo | Usuario y contraseña (scrypt) en lugar de PIN. «Comenzar nuevo turno» (lista de usuarios + contraseña) → «¿Efectivo inicial en caja?» si no hay caja abierta. Alta, edición y baja de cajeros (solo admin). Catálogo nuevo de permisos (ver `AGENTS.md`); los de inventario son «nunca» para cajeros. Casilla «Acceso desde el celular» (solo se guarda; la nube llega en F). Bloqueo tras 5 intentos fallidos |
| B2 | Catálogo | Núcleo | Tablas: `departments`, `products` (pieza o granel, costo, precio, mayoreo, existencia mínima, activo), `product_barcodes` (varios por producto) y `stock_movements`. Búsqueda por primeras letras, o `%` para buscar en toda la descripción, sin distinguir acentos. Alta y edición solo para el admin |
| B3 | Importador del CSV | **Aislado** | Lee el TSV en Latin-1 de Abarrotes PDV. Normaliza espacios y precios con `$`. Conserva los códigos como texto; los que vienen en notación científica se marcan como inválidos y no se importan como código. Mapea departamentos (los 9 reales; el resto a «Sin departamento»). La existencia entra como movimiento `inventario_inicial`. Vista previa con errores por renglón, todo en una transacción, y reimportar no duplica. Pruebas con un CSV de muestra |

## Semana C · 19 al 25 de noviembre: venta y cobro

| # | Tarea | Carril | Contrato |
|---|---|---|---|
| C1 | Ticket, con el registro de la bitácora (19–23 nov) | Núcleo | Pantalla de venta con las columnas de su sistema (código, descripción, precio, cantidad, importe, existencia, descuento). Escáner con Enter. INS Varios (cantidad antes de escanear). Granel en gramos o por importe. F11 mayoreo. Ctrl+P artículo común. Supr borra renglón. F6 pendiente y F5 cambiar de ticket. Total grande. Incluye la tabla `ticket_events` de la C2 (ver abajo) |
| C2 | Bitácora del ticket (el registro va en la C1; la pantalla, el 24–25 nov con la C3) | Núcleo | `ticket_events`, que solo se agrega, nunca se borra: agregado (escáner, búsqueda, común), cantidad cambiada, mayoreo, borrado, ticket eliminado y cobrado. Cada evento guarda usuario, hora, producto, cantidad y precio. Pantalla de admin «Escaneado y no cobrado» por día y por usuario, con totales |
| C3 | Cobro (24–25 nov) | Núcleo | F12 → diálogo de cobro (solo efectivo): «Pagó con» y cambio. F1 cobra e imprime (la impresión llega en G), F2 cobra sin imprimir, F4 notas, Esc cancela. En una transacción: venta, renglones con precio y costo congelados, movimientos de inventario, `outbox` y borrar el borrador. UUID desde que se abre el cobro. Folio consecutivo |
| C4 | Pantallas del celular con datos falsos (opcional, en paralelo) | **Aislado** | En `apps/monitor`: inicio de sesión, Hoy, Tickets, Corte, Comanda, Entradas y salidas. Datos simulados detrás de una interfaz (`MonitorData`), para conectar Supabase en F sin rehacer pantallas. Tokens de `@pos/ui`, ancho de 360 px |

## Semana D · 26 de noviembre al 2 de diciembre: caja e inventario (la laptop debe llegar)

| # | Tarea | Carril | Contrato |
|---|---|---|---|
| D1 | Caja | Núcleo | F7 entradas y F8 salidas (con motivo y permiso). Corte como el de su sistema: dinero inicial, entradas, ventas en efectivo, salidas, total en caja, ventas por departamento y ganancia. Cerrar corte con efectivo contado y diferencia |
| D2 | Ventas del día | Núcleo | Buscar por folio, ver detalle, cancelar venta y devolver artículo (con permiso). Regresa existencia y saca efectivo. Todo en la bitácora |
| D3 | Inventario | Núcleo | Agregar a inventario (con costo), ajustes con motivo, productos bajos en inventario |
| D4 | Pruebas de propiedades | **Aislado** | `@fast-check/vitest` en `@pos/core`: dinero, granel, corte y bitácora |

## Semana E · 3 al 8 de diciembre: nube y celular (E1 se puede adelantar)

| # | Tarea | Carril | Contrato |
|---|---|---|---|
| E1 | Supabase | Núcleo | Migración de `store_users`, `has_permission()` y las tablas espejo con RLS. Prueba que compara el catálogo de permisos de TypeScript con el de SQL. Activación de la PC con la cuenta de la tienda |
| E2 | Sincronización | Núcleo | Vaciar `outbox` en orden, por lotes, con upsert por UUID y reintentos. Barra de estado de la nube. Latido de la PC cada 60 s |
| E3 | Usuarios en el celular | Núcleo | Edge Function `sync-user`: usuario espejo en Auth con correo sintético; bloquearlo al desactivar. Vincular el celular con un QR |
| E4 | Comandos del celular | Núcleo | `store_commands`: comanda, entrada, salida, cancelar comanda, cerrar corte. UUID, zod y permiso en la RPC y otra vez en la PC. La PC escucha con Realtime y consulta pendientes al arrancar y al reconectar. Avisos sin robar el foco |
| E5 | Conectar el celular | Núcleo | Reemplazar `MonitorData` simulado por Supabase |

## Semana F · 9 al 11 de diciembre: entrega

| # | Tarea | Carril | Contrato |
|---|---|---|---|
| F1 | Impresora | Núcleo | Solo si ya tenemos el modelo. El cajón de la clienta es manual (de palanca): no se maneja. ESC/POS en crudo: spooler de Windows con PowerShell y CUPS en Fedora. Sin ventanas ocultas |
| F2 | Instalador y actualizaciones | Núcleo | Fuses, actualizaciones con «Actualización disponible», respaldos a una segunda carpeta |
| F3 | Importación final | Ivan + Núcleo | Con el respaldo de la clienta: catálogo y existencias del día del cambio, y revisión de 20 productos al azar |
| F4 | Piloto y capacitación | Ivan | Instalación en la tienda, ventas reales y guía corta para cajero y admin |

---

## Si no alcanza el tiempo, se recorta en este orden

1. Impresora (F1), hasta tener el modelo.
2. Ganancia en el corte (D1): se deja solo dinero en caja.
3. Vincular el celular con QR (E3): se teclea el código de la tienda.

**No se recortan:** bitácora, corte, cobro, comandas y la nube.
