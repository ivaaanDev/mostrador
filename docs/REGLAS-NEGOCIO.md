# Reglas del negocio

Lo confirmado guía el desarrollo. Lo pendiente se pregunta en la visita; el sistema está preparado para cualquiera de las respuestas.

## Confirmado

- **Monitoreo:** el dueño necesita ver desde el celular lo que se vende y se consume.
- **Equipos:** la tienda solo tiene escáner y hoy no entrega ticket. La impresora es opcional: cualquier térmica de 58 u 80 mm instalada en Windows.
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
- **Cobro:** solo efectivo. F12 abre el cobro si el ticket tiene renglones. Se escribe «Pagó con» (o un monto rápido: exacto, $50, $100, $200, $500) y no deja cobrar si es menor a lo que se debe. F1 cobra e imprime (ver «Impresión del ticket»), F2 cobra sin imprimir, F4 notas y Esc cancela sin tocar el ticket. Main recalcula el total desde el ticket guardado; la ventana nunca manda importes.
- **Redondeo: PENDIENTE de la clienta.** Hoy no se redondea (el cambio es exacto, en centavos). La regla vive sola en `amountDueCents` (`@pos/core`) y cada venta guarda `rounding_cents` (con signo; lo que se debe es `total + redondeo`).
- **Venta:** folio consecutivo por PC, sin huecos (se calcula dentro de la transacción del cobro; un cobro rechazado no gasta folio). Cada renglón guarda el precio y el modo de precio con que se vendió, y el **costo del catálogo al momento de cobrar** (`cost_cents`, y `cost_total_cents` con el mismo redondeo que el importe; nulos si el producto no tenía costo; en granel, costo por kilo × gramos / 1000). La D1 suma `cost_total_cents` para la ganancia.
- **Entradas y salidas de efectivo (F7 y F8):** llevan monto (mayor que cero) y motivo (obligatorio, hasta 120 letras), y quedan con usuario y hora. Solo se agregan: una corrección es un movimiento contrario, nunca una edición. Una salida **no puede ser mayor que el efectivo esperado en caja**. **Tope de salidas: PENDIENTE de la clienta** (hoy no hay tope; la regla vive sola en `withdrawalCheck`, `@pos/core`).
- **Corte (efectivo esperado):** efectivo inicial + entradas + ventas − cancelaciones y devoluciones − salidas. **Ventas** = TODAS las de esa caja (`total + redondeo`), cobradas o canceladas: el dinero entró. **Cancelaciones y devoluciones** (línea propia) = los reembolsos **registrados en esa caja**, sea de la caja que sea la venta. **Salidas** = solo las manuales (F8). Se puede consultar sin cerrar. main calcula todo (`buildCashCut`); la ventana no suma. Ver ADR-012.
- **Cerrar el corte:** se teclea el efectivo contado y se muestra la diferencia (contado − esperado: negativo es faltante). Al cerrar se guarda una **foto** del corte (`expected_cents` y `cut_summary`): un cambio posterior, como una cancelación, no altera un corte ya cerrado (el reembolso se registra en la caja abierta de ese momento). Después de cerrar no se puede vender hasta abrir otra caja con «¿Efectivo inicial en caja?». Los tickets abiertos con renglones no se pierden: se avisa cuántos son y pasan a la siguiente caja. **Fondo de caja y turnos: PENDIENTE de la clienta**; por ahora hay una caja por PC hasta que alguien la cierre.
- **Quién ve qué del corte:** con `caja.corte` se ve el efectivo (inicial, entradas, ventas en efectivo, redondeo, salidas, esperado y movimientos) y se cierra. La **ganancia, las «Ventas sin costo registrado» y las ventas por departamento** solo van con `reportes.ver`: main las manda en `null` (también al cerrar, al imprimir y en los cortes anteriores). La foto guarda todo.
- **Ganancia:** suma de (importe − `cost_total_cents`) solo de los renglones con costo. Lo vendido sin costo (productos sin costo y artículos comunes) se muestra aparte como «Ventas sin costo registrado» y no entra en la ganancia. Ventas por departamento: con el departamento **actual** del producto; los artículos comunes van en su propio renglón.
- **Costo 0 es «sin costo»:** el catálogo guarda 0 como vacío, igual que el importador, para que «con costo» siempre signifique un costo real.
- **Cortes anteriores:** solo lectura (`caja.corte`), tomados de la foto, hasta los últimos 60. Se pueden reimprimir.
- **Cancelar o devolver una venta (D2):** las dos son **reembolsos** que se registran en la **caja abierta del momento** (`sale_refunds.cash_session_id`), aunque la venta sea de otra caja; el corte ya cerrado no se toca (es foto). Esto sustituye a la nota de la D1 («si la venta es de la caja abierta, solo se excluye»). El corte cuenta la venta completa y resta el reembolso; con la ganancia, las «Ventas sin costo registrado» y los departamentos pasa igual: se resta cada renglón reembolsado, con su costo proporcional (puede quedar negativo si la venta era de una caja anterior).
  - **Devolver** (`venta.devolucion`): se eligen renglones y cantidad, hasta lo vendido menos lo ya devuelto. Pieza: cantidad × precio congelado. Granel (por kilos o por importe): proporcional, `round(importe del renglón × gramos devueltos / gramos vendidos)`. El **último** reembolso de un renglón toma el resto exacto (importe y costo), así la suma nunca pasa del renglón ni queda un centavo suelto.
  - **Cancelar** (`venta.cancelar`): reembolsa todo lo que falte de cada renglón y marca la venta `cancelada` (con quién, cuándo y por qué). Si ya había devoluciones, solo regresa lo que falta. Cancelar dos veces es `CONFLICTO`; si ya se devolvió todo, `VALIDACION` «Ya se devolvió todo.» y la venta sigue `cobrada`.
  - **Redondeo:** una devolución parcial no lo toca. El reembolso que deja la venta sin nada por reembolsar (una cancelación, o la devolución que completa el último renglón) lo regresa también, así lo reembolsado siempre llega a `total + redondeo`.
  - **Estado «Devuelta»:** no se guarda. Main lo calcula al consultar (lista y detalle) cuando lo reembolsado es igual a `total + redondeo` y la venta no está cancelada.
  - **Existencia:** cada renglón con producto regresa con un movimiento `devolucion` o `cancelacion` (+cantidad; gramos en granel). Los artículos comunes no mueven existencia.
  - **Motivo obligatorio** (1 a 120 letras). Requiere **caja abierta** y el reembolso **no puede ser mayor que el efectivo esperado** de esa caja (mensaje: «No hay tanto efectivo en caja para regresar…»). Ese límite no es el tope de salidas, que sigue pendiente de la clienta.
  - **Un reembolso no se duplica:** su id nace al abrir el diálogo y repetirlo responde el que ya existe. Todo (reembolso, renglones, existencia, cancelación, `audit_log` y `outbox`) va en una sola transacción.
- **Ventas del día (`venta.verDelDia`):** lista por día de negocio (hoy por omisión) con folio, hora, usuario, total, estado y lo reembolsado; se busca por folio (de cualquier día) y el detalle trae renglones y reembolsos. «Reimprimir» manda el ticket marcado como copia por la interfaz `Printer` (sin impresora avisa «Impresora no configurada») y no escribe nada en la venta.
- **Cobrar baja la existencia** con un movimiento `venta` por cada renglón con producto (gramos en granel). Los artículos comunes no mueven inventario. Se cobra aunque la existencia sea 0 (queda negativa).
- **Un cobro no se duplica:** el id de la venta nace al abrir el cobro y repetirlo responde la venta que ya existe.
- **Bitácora del ticket al cobrar:** un evento `cobrado` por renglón, con cantidad e importe en negativo, de modo que todo ticket cerrado (cobrado o eliminado) suma 0 en sus eventos. En esos eventos la fuente es `teclado` **por convención y no significa nada**: la pantalla «Escaneado y no cobrado» (C2) agrupa por tipo, nunca por fuente.
- **«Escaneado y no cobrado» (admin, `reportes.bitacora`):** por día de negocio y usuario, cuenta los eventos `borrado`, `cantidad` con cantidad negativa y `ticket_eliminado`; lo cobrado no aparece. Los tickets abiertos (solo al consultar hoy, aunque hayan empezado ayer; total actual = suma de todos sus eventos), los cambios a mayoreo y los códigos no encontrados van en secciones aparte y no suman a ese total. El «aviso de bitácora» sigue pendiente de la clienta.
- **Comandas desde el celular:** crean un ticket pendiente nuevo en la caja, «Ticket N · <nombre> (celular)», con su nota si trae. Nunca cambia el ticket que la cajera está atendiendo. Precios y existencias los decide la caja, no el celular. Todo o nada: un producto que no existe, está desactivado o es de otra unidad (piezas o gramos) rechaza toda la comanda. Máximo 10 tickets abiertos; con la caja cerrada se rechaza. Al llegar, la caja avisa «Comanda nueva de <nombre> (N artículos)» sin robar el foco.
- **Cancelar una comanda desde el celular** (`venta.eliminarTicket`, de cualquier usuario que lo tenga, no solo de quien la creó): elimina el ticket abierto y deja sus eventos `ticket_eliminado`. Si ya se cobró se rechaza.
- **Entradas, salidas y cierre desde el celular** (`caja.entrada`, `caja.salida`, `caja.corte`): mismas reglas de la D1 (la salida no puede ser mayor que el efectivo esperado). Se rechazan con «La caja ya cambió.» si la caja abierta no es la que el celular vio. El cierre guarda la misma foto, conserva los tickets abiertos y la caja avisa «La caja se cerró desde el celular (<nombre>)» y pide el efectivo inicial.
- **Los permisos del celular se revisan dos veces:** al mandar el comando (nube) y al aplicarlo (caja, con los permisos de la caja). Un usuario desactivado o sin acceso al celular se rechaza. Cada usuario del celular tiene como máximo 30 comandos pendientes.
- **Cobrar con la caja cerrada:** el ticket queda intacto y el diálogo dice «La caja se cerró desde el celular. Abre la caja y vuelve a cobrar este ticket.» (o «La caja está cerrada…» si no fue desde el celular).
- **Impresión del ticket:** se configura en la pestaña «Impresora» (`admin.configuracion`) y es solo de esa caja.
  - «Imprimir al cobrar» encendido: F1 cobra e imprime, F2 cobra sin imprimir. Apagado, o sin impresora: ninguno imprime y F1 dice «Cobrar».
  - Sin impresora, cobrar no avisa nada. Lo que se pide a mano (F9, «Reimprimir», imprimir el corte) sí dice «Impresora no configurada».
  - Una falla al imprimir nunca frena ni deshace la venta: sale un aviso con «Reimprimir».
  - Lleva tienda, fecha y hora de México, folio, cajero, renglones, total, redondeo (si hay), pagó con y cambio. Nunca costo, ganancia ni las notas.
  - F9 en Ventas reimprime el último ticket (`venta.verDelDia`).
  - Toda reimpresión lleva los datos originales, «COPIA» y cuándo se reimprimió.
  - El corte impreso depende de quien lo **imprime**: sin `reportes.ver` no salen ganancia, departamentos ni ventas sin costo, aunque lo haya cerrado la admin.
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
- **Acceso desde el celular (E3):** lo da el admin por usuario con «Acceso desde el celular». Pide una contraseña de **8 caracteres o más** (los usuarios solo de caja siguen con 6) que queda igual en la caja y en el celular, y necesita internet y la nube conectada. En el celular se entra con el usuario y esa contraseña; el correo interno (`<usuario>.<codigo>@pos.invalid`) no se escribe a mano. Dos usuarios cuyo nombre da el mismo nombre de entrada («José Pérez» y «jose perez») no pueden tener acceso a la vez.
- **Contraseña de un usuario con acceso desde el celular:** cambiarla (el admin o la misma persona) necesita internet; sin internet no cambia nada. No se marca como temporal. Desactivarlo, activarlo, quitarle el acceso o cambiarle el nombre se aplica en la caja siempre y llega al celular en cuanto haya internet (la pestaña Nube lo avisa mientras tanto).
- **Código de la tienda y QR:** la pestaña Nube muestra el código de 6 caracteres de la tienda y, si el build trae la dirección del celular, un QR que la abre con el código. El código no cambia nunca. La cuenta de la tienda nunca entra al celular.
