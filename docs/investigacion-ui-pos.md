# Interfaces de POS existentes: qué tomar y qué no

Investigación para el design system. La referencia de Windows Forms es de claridad, no de apariencia: no se copia ningún producto.

## Lo que hacen otros

### eleventa (México, tiendas de abarrotes)

Es el POS más común en tiendas como la del cliente. Si el personal ya lo usó, trae estos reflejos:

| Acción | eleventa |
|---|---|
| Ir a ventas | F1 |
| Productos | F3 |
| Cobrar | F12 |
| Precio de mayoreo | F11, aplica por renglón y el precio se pinta de amarillo |
| Artículo no registrado ("artículo común") | Ctrl+P: descripción, cantidad y precio. No toca inventario y se puede restringir a cajeros |
| Descuento | Ctrl+D o doble clic en el renglón (% o importe). Clic en el total para descuento general |
| Ventas en espera | F6 "pendiente" con un nombre, F5 para cambiar entre ellas. Se guardan 4 días |
| Al cobrar | Ocho formas de pago. F1 cobra e imprime, F2 cobra sin imprimir, Esc regresa |
| Productos | Se venden por unidad, a granel o como paquete. Código de barras o código propio ("TOM") |
| Importar catálogo | Plantilla de Excel con columnas fijas; un archivo por tipo de venta |

### SICAR (México)

Venta a granel con báscula, lotes y caducidades con alertas, cortes, crédito a clientes, recargas y pago de servicios, impresión de etiquetas con código.

### Square for Retail

- Pantalla de cobro con tres pestañas que se alternan: teclado numérico, biblioteca de productos y favoritos.
- Navegación abajo, personalizable, con menos elementos para las horas pico.
- Cuadrícula de productos personalizable, con categorías y descuentos en una capa arriba de la cuadrícula.
- Búsqueda por escáner o tocando la cuadrícula, pensada también para productos sin código o por peso.

### Loyverse

- Una página por omisión con todos los productos en orden alfabético, más páginas propias con cuadrícula editable (arrastrar y soltar).
- En el teléfono, en lugar de la cuadrícula se usan favoritos.

### Lo que dicen los estudios de UX de POS

- **Velocidad y exactitud** son la prioridad: hay fila esperando y los errores pegan en la contabilidad.
- **Uso diario:** el cajero lo usa muchas horas al día y crea rutinas inconscientes. Se diseña por frecuencia de uso, no solo para el primer día.
- **No cambiar la interfaz seguido:** cada cambio obliga a desaprender y provoca errores. El enfoque de MVP que se itera sobre los cajeros funciona mal aquí.
- **Personalización con cuidado:** dejar personalizar todo choca con el control y la prevención de robo. Conviene imponer el flujo correcto.
- **Probar en el lugar real:** en el laboratorio no se reproduce la presión del mostrador.
- **En cada paso**, mostrar solo lo que sirve para ese paso, con botones grandes y respuesta inmediata.

## Qué tomamos

1. **Distribución:** ticket a la derecha, búsqueda y catálogo a la izquierda, total y "Cobrar" fijos abajo a la derecha. Es lo común en Square, Loyverse y eleventa, así que el cajero no tiene que aprender un acomodo nuevo.
2. **Teclado primero, táctil también:** los atajos van escritos en el botón ("Cobrar F12"), como en eleventa. Se usan los mismos números donde no chocan (F1, F3, F11, F12; Ctrl+P para artículo común). Los botones miden 44 px o más.
3. **Buscador siempre listo:** el foco regresa al buscador después de cada acción y cualquier tecla lo enfoca. El escáner funciona desde cualquier lugar (ADR-004).
4. **Productos sin código:** página de favoritos (dulces sueltos, granel). Las tarjetas son de texto con el color de su categoría; una tienda de abarrotes tiene cientos de productos sin foto.
5. **Mayoreo como en eleventa:** un cambio visible de precio (F11), según lo que diga el cliente sobre si aplica por venta o por renglón.
6. **Barra de estado** (de la referencia Windows): cajero, caja abierta o cerrada, escáner, impresora, nube y versión. Es la "verificación de equipos" a la vista.
7. **Claridad de formulario de Windows con calidez:**
   - controles con borde definido y foco siempre visible (azul, distinto del color de marca);
   - superficies cálidas y color con intención: verde para cobrar y confirmar, amarillo de etiqueta de anaquel para precios, rojo solo para cancelar o faltantes.
8. **Estabilidad:** la distribución se decide antes de capacitar y no se mueve entre versiones. Lo nuevo entra sin reacomodar lo que ya existe.

## Qué no tomamos

- Fotos de producto en las tarjetas: no hay fotos y estorban con cientos de productos.
- Cuadrícula totalmente personalizable por cada cajero: choca con el control. La define el admin.
- Ocho formas de pago: para esta tienda bastan efectivo, tarjeta (terminal aparte) y transferencia.

## Fuentes

- [eleventa: Descuentos y precios de mayoreo](https://eleventa.com/aprender/descuentos-precio-mayoreo)
- [eleventa: Atender a varios clientes a la vez](https://eleventa.com/aprender/atender-a-varios)
- [eleventa: Vendiendo producto común](https://eleventa.com/aprender/productos-comunes)
- [eleventa: Cobrando una venta](https://eleventa.com/aprender/cobrando-una-venta)
- [eleventa: Importando productos](https://eleventa.com/aprender/importar-productos)
- [eleventa: Crear, modificar o eliminar productos](https://eleventa.com/aprender/crear-modificar-eliminar-productos)
- [SICAR: Ficha para abarrotes](https://fichas.sicar.mx/PDFs/Ficha_Abarrotes.pdf)
- [Square: rediseño del POS](https://squareup.com/us/en/blog/square-pos-redesign)
- [Square for Retail: cuadrícula personalizable](https://squareup.com/ca/en/the-bottom-line/inside-square/visual-browse)
- [Loyverse: acomodo de la pantalla de venta](https://help.loyverse.com/help/how-arrange-sale-screen-loyverse)
- [UXmatters: Designing Point-of-Sale Systems](https://www.uxmatters.com/mt/archives/2018/04/designing-point-of-sale-systems.php)
- [snabble: Efficient UX design for modern POS systems](https://snabble.io/en/latest/efficient-ux-design-for-modern-pos-systems)
