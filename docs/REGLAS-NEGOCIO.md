# Reglas del negocio

Lo confirmado guía el desarrollo. Lo pendiente se pregunta en la visita; el sistema está preparado para cualquiera de las respuestas.

## Confirmado

- **Monitoreo:** el dueño necesita ver desde el celular lo que se vende y se consume.
- **Equipos:** la tienda solo tiene escáner. No entrega ticket hoy; la impresora queda opcional para después.
- **Facturación:** no se factura ni se pide RFC.
- **Impuestos:** los precios son finales, sin desglose de impuestos por ahora.
- **Inicio de sesión:** usuario y contraseña, para el admin y para los cajeros (ya no hay PIN). «Comenzar nuevo turno» pide usuario y contraseña; si no hay caja abierta, sigue «¿Efectivo inicial en caja?».
- **Bloqueo:** 5 contraseñas incorrectas seguidas bloquean al usuario 5 minutos. El admin puede desbloquearlo. Un usuario nunca se borra: se desactiva, y la tienda no puede quedarse sin un admin activo.
- **Cajeros:** el admin crea los que quiera y elige caja por cajero o caja compartida.
- **Permisos de cajero:** configurables, del catálogo de `@pos/core`. Tocar inventario (cantidades, nombres, precios) está prohibido siempre.
- **Buscar y ver existencia no es inventario:** buscar un producto con F10 y ver su existencia en el ticket NO requieren `inventario.ver`. Ese permiso es solo para la pantalla de Productos e Inventario; un cajero sin él busca y vende normal.
- **Productos:** se cuentan en piezas o a granel (en gramos; el precio es por kilo). Todo es entero: dinero en centavos y granel en gramos. Un producto nunca se borra: se desactiva y deja de salir al vender.
- **Unidad:** no se cambia entre pieza y granel mientras la existencia sea distinta de cero (pieza cuenta piezas; granel, gramos). Lo decide main; con existencia en cero sí se puede.
- **Precio y costo:** el precio no puede ser negativo. Un producto sin costo, o con precio menor que el costo, se guarda igual; la pantalla avisa y no bloquea.
- **Códigos de barras:** un producto puede tener varios. Son texto (conservan los ceros) y no se repiten en toda la tienda: si ya existe, el aviso dice a qué producto pertenece.
- **Buscar:** por las primeras letras de la descripción; con `%` al inicio se busca en cualquier parte. No distingue acentos ni mayúsculas («cafe» encuentra «Café»). Un código exacto aparece primero. Máximo 50 resultados. El cajero no ve el costo.
- **Departamentos:** los 9 del catálogo de la clienta más «Sin departamento», que no se puede desactivar. El nombre no se repite (sin distinguir acentos ni mayúsculas). Solo el admin los crea y edita.
- **Existencia:** se calcula de los movimientos (inventario inicial, entrada, ajuste, venta, cancelación, devolución); un movimiento no se edita ni se borra. En Productos se ve, pero se ajusta desde Inventario.
- **Gastos desde la caja:** el cajero autorizado puede pagar desde la caja (al de la Coca, a la de las gorditas).
- **Retiros parciales:** existen.
- **Mayoreo:** es por producto, no por ticket: F11 alterna el precio de mayoreo en el renglón seleccionado. Si el producto no tiene precio de mayoreo, se avisa. La cantidad mínima está pendiente de la clienta.
- **Se vende sin existencia:** con existencia 0 o negativa se vende igual; el ticket la marca en rojo y no bloquea.
- **Corte:** lo cierra la admin o el cajero.
- **«+» en el ticket:** con el buscador vacío suma 1 al renglón seleccionado.
- **Productos sin código:** existen y se buscan por nombre en caja.
- **Cobro:** solo efectivo. F12 abre el cobro si el ticket tiene renglones. Se escribe «Pagó con» (o un monto rápido: exacto, $50, $100, $200, $500) y no deja cobrar si es menor a lo que se debe. F1 cobra e imprime, F2 cobra sin imprimir, F4 notas y Esc cancela sin tocar el ticket. Main recalcula el total desde el ticket guardado; la ventana nunca manda importes.
- **Redondeo: PENDIENTE de la clienta.** Hoy no se redondea (el cambio es exacto, en centavos). La regla vive sola en `amountDueCents` (`@pos/core`) y cada venta guarda `rounding_cents` (con signo; lo que se debe es `total + redondeo`).
- **Venta:** folio consecutivo por PC, sin huecos (se calcula dentro de la transacción del cobro; un cobro rechazado no gasta folio). Cada renglón guarda el precio y el modo de precio con que se vendió, y el **costo del catálogo al momento de cobrar** (`cost_cents`, y `cost_total_cents` con el mismo redondeo que el importe; nulos si el producto no tenía costo; en granel, costo por kilo × gramos / 1000). La D1 suma `cost_total_cents` para la ganancia.
- **Cobrar baja la existencia** con un movimiento `venta` por cada renglón con producto (gramos en granel). Los artículos comunes no mueven inventario. Se cobra aunque la existencia sea 0 (queda negativa).
- **Un cobro no se duplica:** el id de la venta nace al abrir el cobro y repetirlo responde la venta que ya existe.
- **Bitácora del ticket al cobrar:** un evento `cobrado` por renglón, con cantidad e importe en negativo, de modo que todo ticket cerrado (cobrado o eliminado) suma 0 en sus eventos. En esos eventos la fuente es `teclado` **por convención y no significa nada**: la pantalla «Escaneado y no cobrado» (C2) agrupa por tipo, nunca por fuente.
- **«Escaneado y no cobrado» (admin, `reportes.bitacora`):** por día de negocio y usuario, cuenta los eventos `borrado`, `cantidad` con cantidad negativa y `ticket_eliminado`; lo cobrado no aparece. Los tickets abiertos (solo al consultar hoy, aunque hayan empezado ayer; total actual = suma de todos sus eventos), los cambios a mayoreo y los códigos no encontrados van en secciones aparte y no suman a ese total. El «aviso de bitácora» sigue pendiente de la clienta.
- **Sin impresora todavía:** F1 cobra igual y avisa «Impresora no configurada».
- **Granel:** hay una sola báscula, en salchichonería. Quien despacha anota los gramos y en caja se teclean. No es parte del sistema, pero se le puede sugerir algo al cliente (ver abajo).
- **Una orden con varias personas:** a veces se cobra a varias personas en una sola orden. Es válido y no se cuestiona.
- **Bitácora de auditoría:** se implementa; los detalles salen de la plática con el cliente.
- **Catálogo:** se importa de Excel si el sistema anterior permite exportar.
- **Actualizaciones:** el cliente ve "Actualización disponible".
- **Fuera del alcance** salvo que el cliente lo pida: notas de cocina, puntos de lealtad, factura global y ticket por WhatsApp.

## Para preguntar en la visita

1. **Sistema actual:** ¿qué usan hoy (eleventa, SICAR, cuaderno)? ¿Exporta a Excel? Pedir un archivo de muestra.
2. **Productos:** ¿cuántos manejan, aproximadamente?
3. **Mayoreo:** ¿tiene cantidad mínima? (Ya se sabe que es por producto.)
4. **Gastos:**
   - ¿Llevan tope por cajero?
   - ¿Usan categorías (proveedor, comida, servicios)?
   - ¿Quieren una nota o foto del comprobante?
5. **Devoluciones:** ¿se regresa efectivo o se cambia por otro producto? ¿Quién autoriza?
6. **Turnos y corte:**
   - ¿Qué horarios tienen?
   - ~~¿Quién hace el corte?~~ Respondida: la admin o el cajero.
   - ¿El fondo de caja es fijo?
7. **Monitoreo:**
   - ¿Qué quiere ver primero el dueño?
   - ¿Qué alertas le sirven (cancelaciones, gastos grandes, diferencia en el corte, faltantes)?
   - ¿Quién más debe ver el monitor?
8. **Equipo:**
   - Celular del dueño: ¿Android o iPhone?
   - PC: versión de Windows, memoria, resolución y si la pantalla es táctil.
   - Escáner: marca, modelo, con cable o inalámbrico.
   - Internet: tipo y qué tan estable es.
9. **Fiado:** ¿venden fiado? Quedó fuera del alcance, pero conviene confirmarlo.

## Sugerencia para el cliente (granel)

Una báscula que imprime etiqueta con código de barras elimina errores al teclear gramos. El código empieza con 2 y lleva el producto y el peso o el importe. En caja se escanea como cualquier producto. Es lo que usan los supermercados; se puede integrar después sin cambiar la caja.
