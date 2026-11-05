# Reglas del negocio

Lo confirmado guía el desarrollo. Lo pendiente se pregunta en la visita; el sistema está preparado para cualquiera de las respuestas.

## Confirmado

- **Monitoreo:** el dueño necesita ver desde el celular lo que se vende y se consume.
- **Equipos:** la tienda solo tiene escáner. No entrega ticket hoy; la impresora queda opcional para después.
- **Facturación:** no se factura ni se pide RFC.
- **Impuestos:** los precios son finales, sin desglose de impuestos por ahora.
- **Inicio de sesión:** el admin entra con correo o PIN; los cajeros, con PIN.
- **Cajeros:** el admin crea los que quiera y elige caja por cajero o caja compartida.
- **Permisos de cajero:** configurables. Tocar inventario (cantidades, nombres, precios) está prohibido siempre.
- **Gastos desde la caja:** el cajero autorizado puede pagar desde la caja (al de la Coca, a la de las gorditas).
- **Retiros parciales:** existen.
- **Mayoreo:** se elige el tipo de venta y el precio cambia solo. No depende de la cantidad.
- **Productos sin código:** existen y se buscan por nombre en caja.
- **Granel:** hay una sola báscula, en salchichonería. Quien despacha anota los gramos y en caja se teclean. No es parte del sistema, pero se le puede sugerir algo al cliente (ver abajo).
- **Una orden con varias personas:** a veces se cobra a varias personas en una sola orden. Es válido y no se cuestiona.
- **Bitácora de auditoría:** se implementa; los detalles salen de la plática con el cliente.
- **Catálogo:** se importa de Excel si el sistema anterior permite exportar.
- **Actualizaciones:** el cliente ve "Actualización disponible".
- **Fuera del alcance** salvo que el cliente lo pida: notas de cocina, puntos de lealtad, factura global y ticket por WhatsApp.

## Para preguntar en la visita

1. **Sistema actual:** ¿qué usan hoy (eleventa, SICAR, cuaderno)? ¿Exporta a Excel? Pedir un archivo de muestra.
2. **Productos:** ¿cuántos manejan, aproximadamente?
3. **Mayoreo:**
   - ¿Aplica a toda la venta o se elige por producto (como F11 en eleventa)?
   - ¿Todos los productos tienen precio de mayoreo?
4. **Gastos:**
   - ¿Llevan tope por cajero?
   - ¿Usan categorías (proveedor, comida, servicios)?
   - ¿Quieren una nota o foto del comprobante?
5. **Devoluciones:** ¿se regresa efectivo o se cambia por otro producto? ¿Quién autoriza?
6. **Turnos y corte:**
   - ¿Qué horarios tienen?
   - ¿Quién hace el corte?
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
