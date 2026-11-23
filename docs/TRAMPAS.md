# Trampas: estado

| Trampa | Estado | Cómo quedó |
|---|---|---|
| Compilar el instalador desde Fedora | Ya no aplica | Desarrollas en Windows |
| pnpm + electron-builder + módulos nativos | Resuelta | npm workspaces; el empaquetado encuentra las dependencias del workspace (probado) |
| Recompilar SQLite para Electron (node-gyp, VS Build Tools) | Resuelta | better-sqlite3 13 trae binarios Node-API; corre en Electron 44 sin recompilar (probado). `npmRebuild: false` |
| npm 10 truena con este árbol de dependencias | Resuelta | `engines` exige npm 11+ y `engine-strict` da un error claro. Instala Node 24 LTS |
| npm 12 bloquea scripts de instalación | Resuelta | `allowScripts` en `package.json` |
| Electron 44 ya no baja su binario al instalar y electron-vite 5 no lo encuentra (`Error: Electron uninstall`) | Resuelta | `postinstall` de la raíz y los scripts `dev` y `test:e2e` corren `install-electron` antes de arrancar. No se usa `predev`: npm omite los scripts pre y post si `ignore-scripts` está activo (probado desde cero) |
| Paquetes del workspace sin compilar en main | Resuelta | electron-vite empaqueta todo salvo `dependencies` (solo better-sqlite3) |
| Preload con sandbox que no puede hacer `require` | Resuelta | Se empaqueta en un archivo de 1 KB sin zod |
| Base junto al `.exe` (Program Files es de solo lectura) | Resuelta | `%APPDATA%\Mostrador\datos\tienda.db` |
| Apagón a media venta | Resuelta | WAL + `synchronous=FULL` + borrador guardado en cada cambio |
| Migración que rompe datos | Resuelta | Respaldo automático antes de migrar |
| PRAGMA foreign_keys no cambia dentro de una transacción y drizzle migra todo en una sola | Resuelta | openDatabase apaga las llaves fuera de la transacción, compara violaciones por (tabla, padre) y restaura el respaldo si aumentan (A2) |
| El when del journal de drizzle debe crecer, o se salta migraciones | Resuelta | Prueba en journal.test.ts |
| Dos instancias abiertas | Resuelta | Candado de instancia única (prueba e2e) |
| Ctrl+R / F5 | Resuelta | Bloqueados; el estado vive en main (prueba e2e) |
| La ventana se cae | Resuelta | Se recarga sola con sesión y venta (prueba e2e) |
| Campo que no acepta escritura tras un diálogo | Mitigada | Sin menú, foco devuelto al contenido, diálogos solo por `showMessage()`, ESLint. **Falta probar a mano en Windows** (Diagnóstico, Ctrl+Shift+D) |
| F10 y Alt activan el menú de Windows | Mitigada | Windows lo activa al **soltar** F10 o Alt sola. `window.ts` bloquea keyDown y keyUp de F10 y el keyUp de Alt sola (no toca Alt+F4); F5 y F10 llegan por el evento `shortcut`. **Falta probar a mano en Windows** |
| Ctrl+P abre la impresión de Chromium | Resuelta | `useShortcuts` hace `preventDefault` en Ctrl+P siempre (es un diálogo que roba el foco) |
| `search_text` y `name_key` guardan el texto normalizado (minúsculas, sin acentos) | Vigente | Si `normalizeText` (en `@pos/core`) cambia, lo ya guardado queda viejo y la búsqueda deja de encontrarlo. Habría que recalcular `products.search_text` y `departments.name_key` en una migración. Hay prueba de que la siembra coincide con la función |
| Los triggers de `stock_movements` (solo se agrega) no están en el snapshot de Drizzle | Vigente | Viven a mano en la migración `0002_catalogo.sql`. Si una migración futura reconstruye la tabla, hay que volver a crearlos: una prueba (`stock.test.ts`) revisa en `sqlite_master` que existan los dos |
| Los triggers de `ticket_events` (solo se agrega) no están en el snapshot de Drizzle | Vigente | Viven a mano en la migración `0003_ticket_events.sql`, igual que los de `stock_movements`. Si una migración futura reconstruye la tabla, hay que volver a crearlos: `ticket.test.ts` revisa en `sqlite_master` que existan los dos y que `UPDATE` y `DELETE` aborten |
| «+» y «−» como atajos y el escáner | Vigente | El detector toma la primera tecla de una persona por el inicio de una lectura. Para teclas de un carácter, `useScanBusy` solo las suprime si ya van dos teclas rápidas (`ScanDetector.isBurst`, menos de 40 ms entre ellas). Una persona no pulsa dos teclas tan seguidas, pero una prueba automática sí: las e2e esperan 150 ms entre «+» (`pausaHumana`). Un código de barras con «-» o «+» en medio sigue siendo una lectura |
| Fuente del evento (`escaner` o `teclado`) cuando la lectura entra al buscador | Resuelta | La lectura entra al campo y llega como Enter del campo; el enrutador recuerda la última (`wasScanned`, 2 s) y `Venta.tsx` la usa para distinguirla de un código tecleado a mano. Si el campo ya traía texto, el código no coincide y cuenta como `teclado` |
| Código de barras guardado como número (ceros a la izquierda, notación científica del Excel) | Resuelta | `product_barcodes.code` es texto, se recorta y nunca se convierte a número (prueba con `0075010111`). El `inv.xls` de prueba sigue trayendo códigos dañados: es de la importación, no de esta tabla |
| Unidad (pieza o granel) mal inferida al importar | Vigente | El archivo de Abarrotes PDV no trae la unidad: se infiere solo por decimales en la existencia o por la palabra «granel» en el nombre. «kg», «kilo» y «/kg» NO cuentan: atrapaban envases que se venden por pieza («Animalitos Gapsa 5 Kg»). Por eso un granel con existencia entera y sin la palabra «granel» sale pieza. Main no deja cambiar la unidad con existencia ≠ 0. **Si ya tiene existencia:** ajuste a 0 (D3), cambio de unidad en Productos y otro ajuste con la existencia correcta. Sin existencia se cambia directo. La vista previa cuenta cuántos se infirieron por cada señal (decimales y «granel») |
| Reimportar con nombres repetidos y sin código válido | Resuelta | Sin código no hay cómo distinguir dos renglones con el mismo nombre y departamento: solo se importa el primero (y ninguno sin código si otro renglón del mismo nombre trae código). Los demás salen como error en la vista previa. Si se juntaran, cada reimportación movería la existencia de un lado a otro (se vio con el `inv.xls` real). Prueba en `import.test.ts` |
| Importar con códigos dañados por Excel (notación científica) | Mitigada | El código se descarta con aviso y el producto se importa; se empata por nombre + departamento. Si luego llega el código bueno, actualiza al producto que aún no tiene ningún código. Un archivo con códigos buenos debería importarse antes que cualquier alta manual |
| Escaneo con el foco en otro campo o en un botón | Resuelta | Enrutador del escáner (pruebas e2e) |
| El sistema se traba a media lectura del escáner (CI lento, Windows ocupado) y el campo queda con basura (`Sabritas7501`) | Mitigada | `ScanDetector` tolera una pausa de hasta 300 ms (`maxStallMs`) dentro de la ráfaga si ya trae 3 intervalos rápidos, y la encadena con la anterior si trae al menos 1; el enrutador conserva la foto más antigua de la cadena (pruebas unitarias y e2e). **Riesgo que queda:** un tropiezo después del **primer** carácter (sin ningún intervalo rápido todavía) no se distingue de una persona y parte la lectura. Y dos letras rápidas de una persona seguidas, en menos de 300 ms, de una ráfaga de 4 o más caracteres con Enter rápido se toman como parte de la lectura y se borran. Una pausa mayor que 300 ms tampoco se tolera (1 de 30 con la CPU saturada) |
| Teclado de PIN que pierde dígitos en ráfaga o al abrirse (PC lenta) | Resuelta | `PinPad` lleva el valor en una referencia y engancha el listener con `useLayoutEffect`. El enrutador del escáner no interviene en contraseñas, `data-scan="off"` ni `PinPad` (e2e «PIN en ráfaga») |
| PIN del admin expuesto al cajero | Resuelta | Descartado del diseño (ADR-003) |
| Llave `service_role` en una app | Resuelta | No existe en el repo; el monitor usa la publicable y RLS (probado en Postgres local) |
| Correo de Supabase (solo equipo, 2 por hora) | Pendiente | Configurar SMTP propio antes de invitar o recuperar contraseñas |
| Registro público abierto en Supabase | Pendiente | Desactivar en Auth |
| Plan gratis de Supabase (pausa, sin respaldos) | Pendiente | Decidir con el cliente (ADR-006) |
| URL de actualizaciones y firma de código | Pendiente | ADR-007; el esqueleto detecta la URL de ejemplo y no busca |
| SheetJS del registro de npm (vulnerable) | Pendiente | Instalar desde su CDN cuando toque el paso 3 |
| Distribución de teclado del escáner | Pendiente | Configurarlo igual que Windows; calibrar en la apertura |
| Energía y USB en la PC de la tienda | Pendiente | No-break, suspensión desactivada, hora automática |
