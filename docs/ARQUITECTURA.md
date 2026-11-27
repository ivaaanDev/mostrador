# Arquitectura

## Las tres piezas

| Pieza | Carpeta | Dónde corre | Qué hace |
|---|---|---|---|
| **Escritorio** (la caja) | `apps/desktop` | La PC del mostrador, Windows, instalada con un `.exe` | Vende, cobra, lee el escáner (y la impresora si se compra), guarda todo en su propia base SQLite, funciona sin internet y manda los cambios a la nube |
| **Monitor** | `apps/monitor` | El celular del dueño (o de quien él invite), como página instalable (PWA) | Muestra ventas, caja, bitácora e inventario. Lee de Supabase, nunca de la PC |
| **Nube** | `supabase/` | Proyecto de Supabase a nombre del cliente | Cuentas del dueño e invitados, copia de los datos de la caja y avisos en tiempo real al monitor |

```
 PC del mostrador (Windows)                     Supabase (del cliente)              Celular del dueño
┌───────────────────────────────────┐        ┌────────────────────────┐         ┌──────────────────┐
│ Electron                          │        │ Auth (dueño, invitados)│         │ Monitor (PWA)    │
│  main ── dueño de todo            │ envía  │ Postgres + RLS         │  lee    │  ventas, caja,   │
│   ├ SQLite (fuente de verdad)     │ ─────▶ │ Realtime               │ ◀────── │  bitácora,       │
│   ├ cola de envío (outbox)        │        └────────────────────────┘         │  faltantes       │
│   ├ sesión y permisos (PIN)       │                                           └──────────────────┘
│   ├ escáner / impresora           │
│   └ respaldos y actualizaciones   │        Nada se configura con la IP de otro equipo.
│  preload ── puente mínimo         │        El celular nunca habla con la PC.
│  ventana ── solo pantalla (React) │
└───────────────────────────────────┘
```

## Procesos de la app de escritorio

| Proceso | Archivo de entrada | Responsabilidad | Prohibido |
|---|---|---|---|
| main | `src/main/index.ts` | Base de datos, sesión, permisos, periféricos, respaldos, actualizaciones, sincronización | Lógica de pantallas |
| preload | `src/preload/index.ts` | Expone `window.pos.invoke` y `window.pos.on` con lista blanca de canales | Exponer `ipcRenderer`, Node o cualquier otra cosa |
| ventana | `src/renderer/` | Pantallas en React | Node, Electron, la base, decidir precios o permisos |

Por qué así: si la ventana se cae o se recarga, lo importante (sesión, venta en curso, estado de periféricos) vive en main y en SQLite, y la ventana lo vuelve a pedir al arrancar.

## Paquetes compartidos

| Paquete | Contenido | Lo usan |
|---|---|---|
| `@pos/core` | Reglas puras: dinero en centavos, cantidades y granel, permisos, cuentas de caja, fecha de negocio, detector del escáner. Con pruebas | main, ventana, monitor |
| `@pos/contracts` | Contrato IPC: canales, entradas validadas con zod, salidas tipadas, eventos | main, preload, ventana |
| `@pos/ui` | Design system: tokens y componentes sobre React Aria | ventana, monitor |

## Contrato IPC

1. La ventana llama `call('canal', entrada)`.
2. El preload solo deja pasar canales de la lista blanca.
3. main revisa, en orden: origen confiable → solo-desarrollo → validación zod → sesión → permiso → handler.
4. main siempre responde `{ ok: true, data }` o `{ ok: false, error: { code, message } }`. El mensaje está listo para mostrarse al cajero.

Agregar un canal: declararlo en `packages/contracts/src/channels.ts` y `contract.ts`. TypeScript obliga a implementarlo en `apps/desktop/src/main/handlers.ts`.

Regla de negocio: la ventana manda intenciones e identificadores (producto, cantidad). Precios, totales y permisos los decide main con la base.

## Datos

- **Local (SQLite)** es la fuente de verdad de la tienda. Esquema en `apps/desktop/src/main/db/schema.ts`, migraciones en `apps/desktop/drizzle/` (se aplican solas al abrir, con respaldo previo).
- **Nube (Postgres)** es una réplica para el monitor y para restaurar en otra PC. Esquema en `supabase/migrations/`.
- La nube tiene una tabla espejo por cada tipo de fila de `outbox` (`MIRROR_TABLES` en `@pos/core`). La cuenta de la tienda escribe; los usuarios del celular solo leen según sus permisos (ADR-013).
- Cada cambio que debe llegar a la nube se escribe en la tabla `outbox` en la misma transacción que el cambio. Un proceso en main la vacía cuando hay internet, con reintentos e ids UUID (reenviar no duplica).
- Dinero en centavos (enteros). Granel en gramos (enteros). Fechas en UTC más la fecha de negocio en hora de la tienda.

## Seguridad

- Ventana con `contextIsolation`, `sandbox` y sin Node. CSP estricta.
- Sin navegación fuera de la app, sin ventanas nuevas, sin permisos de navegador (cámara, USB desde la ventana…).
- PIN con scrypt y bloqueo de 60 s tras 5 intentos.
- Permisos revisados en main en cada canal; los de inventario nunca se pueden otorgar a un cajero.
- La llave secreta de Supabase no existe en ninguna app. El monitor usa la llave publicable y RLS decide qué ve cada quien.
