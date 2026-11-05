# Mostrador

@AGENTS.md
@docs/ESTADO.md

`docs/PLAN.md` no se importa, para no cargarlo en cada sesión. Cuando una tarea lo pida («ejecuta la A2»), lee solo la fila de esa tarea.

## Comandos

| Comando | Qué hace |
|---|---|
| `npm install` | Instala dependencias. Requiere Node 24 y npm 11 |
| `npm run dev` | Abre la caja en desarrollo |
| `npm run dev:monitor` | Abre el celular en desarrollo |
| `npm run check` | Lint, tipos y pruebas unitarias |
| `npx playwright test --reporter=line` | Pruebas de punta a punta, con salida corta. En Fedora sin pantalla, antepón `xvfb-run -a` |
| `npm run dist:win` | Instalador de Windows. Solo en CI (`windows-latest`) |

## Forma de trabajar

- Una tarea del plan por sesión, en su propia rama (`feat/<id>-<nombre>`, por ejemplo `feat/a2-migraciones`).
- Primero el plan en modo plan; espera el OK.
- Lee solo los archivos que la tarea necesita; no explores el repo completo.
- Antes de decir que terminaste, corre `npm run check` y las e2e. Pega solo el resumen y las fallas.
- Al terminar: commit convencional, actualiza la sección de la tarea en `docs/ESTADO.md` y entrega el resumen de `AGENTS.md`.
- No hagas `git push` ni mezcles a `main` sin el OK de Ivan.

## Compact instructions

Al compactar, conserva: la tarea en curso, los archivos cambiados, las decisiones tomadas y las pruebas que fallan. Descarta las salidas completas de comandos.
