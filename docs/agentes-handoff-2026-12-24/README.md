# Traspaso de /agentes (2026-12-24)

Para el agente que continúa. Luis pidió dejar todo en un solo PR: el que está abierto desde la rama
`claude/agentes-traspaso-179809337612539`. La rama `claude/sharp-bardeen-kk69xh` guarda una copia anterior de lo mismo: no la uses.
Empieza por el CI del PR; si algo está en rojo, es lo primero.
Lee primero `CLAUDE.md` y `AGENTS.md`: sus reglas mandan sobre esta guía. **Borra esta carpeta antes de publicar.**

## 1. Qué hay en la rama

La primera parte ya está publicada: Luis fusionó el
[PR 1166](https://github.com/infosiragpt-ops/SiraGPT-APP/pull/1166) el 24 de diciembre (imágenes solo por texto,
escritura sin demora en chats largos, Word más fiable, mensajes normales que ya no van al agente de documentos) y pidió
publicar aparte el [PR 1169](https://github.com/infosiragpt-ops/SiraGPT-APP/pull/1169) («agrega la web abajo» junto a una
imagen ya no se rechaza como programación, y preguntar por una imagen no espera a que se lea su texto). La rama ya
contiene los dos y el [PR 1167](https://github.com/infosiragpt-ops/SiraGPT-APP/pull/1167).

| Commit | Qué trae | Estado |
|---|---|---|
| `fix(agentes): responder a una imagen…` | Primera versión del arreglo del PR 1169, ya reemplazada por la publicada | Nada que hacer |
| `feat(agentes): el modo junto a la barra lateral…` | Pantalla nueva: modo junto a «Contraer barra lateral», un navegador, sin memoria en el chat | Terminado. Faltan las comprobaciones de la sección 4 |
| `test(e2e): …` | Arreglo del simulador de una prueba de navegador | Terminado |
| `feat(coding): motor de opencode…` | Proceso del motor, su enlace con el proyecto y el agente del ejecutor | **A medias y sin conectar**: ningún archivo de producción lo usa |
| `docs(agentes): guía de traspaso…` | Esta carpeta | Material de trabajo |

**Publicar.** Nada de lo que está a medias se activa al publicar: el motor no lo importa nadie, y sus cambios en el
ejecutor y en Docker están aquí como parches, sin aplicar. Hacen falta tres cosas: CI en verde, esta carpeta borrada y
el sí explícito de Luis (cada squash-merge a `production-main` se publica solo).

## 2. Pedidos de Luis y lo que falta de cada uno

1. **Imágenes por texto, «crea un excelente…», demora al escribir, Word, respuestas a una imagen**: publicado con los
   PR 1166 y 1169.
2. **«pantalla mas minimalista … solo debe haber un navegador»**: hecho, sin publicar.
3. **«absolutamente todas las tareas se deben trabajar en la nube, tanto de chat agéntico como de coding»**: estudiado,
   casi sin empezar. Sección 3.
4. **«todo el motor de código de https://github.com/anomalyco/opencode colócalo en /agentes, y que sea más
   minimalista»**: el proceso del motor funciona en pruebas; falta conectarlo. Sección 5.
5. **RAG de imágenes** («mejora el rag de cómo da las imágenes, contexto…»): el trabajo se perdió con un contenedor
   anterior. A Luis se le preguntó si quiere rehacerlo y no ha respondido.

## 3. La nube: qué se pierde hoy al cerrar la página

Un turno normal del chat, las imágenes y las transcripciones ya siguen solos. Todo lo de abajo está **probado con las
rutas reales y sin corregir**. Los guiones están en `pruebas-nube/` (quita `.txt`; llevan rutas absolutas de otro
contenedor). Ninguno necesita migración.

| Prioridad | Qué se pierde | Por dónde seguir |
|---|---|---|
| Alta | **Documento en creación**: `POST /api/doc/generate` aborta en `res.on('close')` y no guarda ni la pregunta | `nube-documentos.diff`: la mitad del servidor, probada, reutiliza la reserva del editor de Word y solo actúa si el navegador manda `streamId`. Falta el navegador: mandar `streamId` y seguir el recibo como ya hace la edición. Las rutas `/api/viz`, `/api/plan`, `/api/math` y `/api/artifact` pierden lo mismo; `run-siblings.cjs` prueba el mismo ayudante con ellas |
| Alta | **Video**: se crea y se cobra, pero el chat queda en «Render en progreso»; un reinicio lo pierde; la página lo cancela a los 8 minutos | `nube-voz-musica-video-web.md`, punto «A video finishes…». `video-message.js` es el módulo que escribe el final en el chat, **escrito y sin probar ni conectar**: llamarlo al terminar en `routes/video.js`, tras crear la fila en `routes/ai.js`, y en `/video-status` y `/video-cancel` |
| Alta | **Voz y música**: se corta el proveedor y no queda ni la pregunta | Mismo documento: tarea directa sobre `agents/task-store`, probada en `proof-design-direct-task.cjs` |
| Alta | **Página web pedida en el chat**: se pierde, gasta una consulta del plan y «Detener» no la detiene | La misma tarea directa |
| Alta | **Búsqueda académica** | Mismo documento |
| Media | **Mensajes en cola**: viven en el navegador y al volver quedan en pausa | Existe la tabla `chat_runs` con su cola y su worker, sin nadie que escriba en ella. Prototipo sin ruta nueva: `10-no-new-route.test.cjs` |
| Media | **Turno en marcha visto desde otro dispositivo**: solo se ve la pregunta, o nada | La página pregunta 4 veces en 10 s y nunca lee `pending` de `GET /api/chats/:id/pending-stream`; la pregunta y la respuesta se guardan juntas al final |
| Media | **Sira Voz**: un reinicio deja el estudio bloqueado para esa persona | `recoverInterruptedJobs()` existe y nadie lo llama al arrancar |

Otros defectos que encontró el estudio, también sin corregir:
- Un mensaje en cola escrito con Claude sale con DeepSeek Flash si la persona abre otro chat (`07-model-of-a-queued-message.ts`). Viola AGENTS.md §13.
- Abrir otro chat corta una subida en curso (`08-upload-and-another-chat.ts`).
- «Programar chat» y las tareas programadas de un proyecto (con «Requerir esta computadora») solo escriben en el
  navegador: nunca se ejecutan. Lo real es `/api/automations`.
- Un recordatorio que coincide con un reinicio salta un año (`automation-restart.cjs`).
- «Trabaja en segundo plano» termina su informe y nadie lo entrega en el chat (`goal-no-delivery.cjs`).
- Un turno normal arranca además dos ejecuciones ocultas (`routes/ai.js`, cerca de 7459 y 7500) que no hacen nada útil
  y marcan «100 %» antes de tiempo (`ghost-codex.cjs`, `ghost-progress.cjs`).
- «Detener» cierra un turno de Coding, pero el comando sigue en el ejecutor (`stop-command.cjs`). El motor nuevo ya lo resuelve.

## 4. Pantalla nueva: lo que falta comprobar

Sobre la compilación de producción pasaron `chat-code-workspace` (30) y otras 130 pruebas de la puerta de navegador.
Las 10 de `voice-reference-layout` no corrieron aquí por falta de un navegador en el contenedor: las decide el CI.
- Verla en oscuro, portátil y móvil, con y sin proyecto.
- Si el par de modos parpadea en la cabecera del chat en la primera carga.
- Un modo pedido desde otra página con carga en frío debe volver a la conversación guardada.
- Decirle a Luis que el nombre «SiraGPT» salió de la cabecera del sidebar (queda el símbolo al contraerlo) y que para
  guardar algo en la memoria basta escribirlo en el chat.

## 5. El motor de opencode

**Decisión.** opencode 2.6.7 de verdad (`@opencode/sdk`, MIT) en un proceso hijo del backend, sin claves, sin puertos y
sin ver el disco: el modelo, los permisos y el proyecto vuelven siempre al backend. Una base SQLite por proyecto.
`motor-estudio.md` tiene los contratos comprobados (en inglés).

**Hecho y probado** en `backend/engines/opencode/`: 13 pruebas con el motor real, un modelo simulado y el agente de
trabajo real. Cubren leer, editar y ejecutar; permiso negado; secretos; Plan que no puede cambiar nada; preguntas;
subagentes; Detener; saldo agotado y reintentos; cambio de modelo; conexión perdida; caída a mitad de turno.

```bash
cd backend/engines/opencode && npm ci --ignore-scripts && node build.mjs
node --test --test-force-exit test/engine.test.mjs   # el nombre del archivo es obligatorio en Node 22
```

| Archivo | Qué hace |
|---|---|
| `src/chat-engine.mjs` | Un chat: turno, detener, eventos, sesión que continúa |
| `src/main.mjs` | El proceso: varios chats, cierre por inactividad |
| `src/plugin.mjs`, `src/settings.mjs` | Permisos, herramientas de SiraGPT, lista cerrada de plugins |
| `src/workspace.mjs` | Disco y terminal del proyecto a través del ejecutor |
| `smoke.mjs` | **Vacío**: falta la prueba de humo del paquete |
| `backend/src/services/codex/engine/rpc.js` | Mensajes entre el backend y el motor |
| `backend/src/services/codex/engine/workspace-link.js` | Conexión autenticada al ejecutor |
| `scripts/code-runner-workspace-agent.js` | Agente del ejecutor: archivos y procesos de un proyecto |

**Mensajes.** El backend pide `prompt({ key, options, turn })` (el progreso son los eventos), `stop({ key })` y
`close({ key })`. El motor pide `model({ key, body })` (el progreso son los trozos del proveedor; un fallo antes del
primero lleva `error.detail = { status, headers }`), `gate({ key, call, name, input })` → `{ allow }` o
`{ allow: false, message }`, `tool({ key, call, name, input })` → `{ text }` y `link.open`, `link.data`, `link.close`.
Las formas exactas de `options` y `turn` están en `src/chat-engine.mjs` y en `test/harness.mjs`.

**Falta, en este orden:**
1. Pasar `external_directory` de `deny` a `ask` en `src/settings.mjs` (un comando que el analizador no entiende se
   rechaza hoy aunque el permiso lo aprobó) con su prueba, y escribir `smoke.mjs`.
2. `backend/src/services/codex/engine/`: el proceso (arranque con el primer turno, reinicio tras una caída, entorno sin
   secretos), la pasarela del modelo y la traducción de eventos. La pasarela usa **el cliente y el modelo exactos que
   eligió la persona**, con el mismo cuerpo que `react-agent.js` cerca de la línea 1520; sin sustitutos (AGENTS.md §13).
   Los bloques firmados de Claude (`_anthropicContent`) se pierden al copiarse a JSON: hay que guardarlos aparte por
   identificador de llamada (`pruebas-motor/anthropic-replay.js`).
3. Conectarlo en un solo punto: `agentic-chat-stream.js`, donde llama a `reactAgent.run` (~3293), solo con
   `codingWorkspace` y con la misma forma de respuesta. Si el motor no arranca, sigue el bucle de hoy; si ya tocó un
   archivo, se detiene con un error honesto.
4. Las herramientas conservan sus nombres (`project_read`, `project_edit`, `project_write`, `project_exec`): así siguen
   los permisos, las tarjetas y el control final. `pruebas-motor/native.js` lo demuestra.
5. En Coding con proyecto, cualquier mensaje debe ser un turno de Coding («arréglalo», «no funciona»). Hoy
   `prepareChatCodingWorkspace` solo reconoce algunas frases, y el control final rechaza preguntas que no necesitan archivos.
6. Aplicar `motor-runner.patch` (`git apply`: el ejecutor acepta la conexión del motor) y `motor-empaquetado.patch`
   (`patch -p2` desde la raíz: Docker, CI, licencias, auditoría). El segundo se escribió para una versión anterior de la
   carpeta: el paquete importa ahora `backend/src/services/codex/engine/rpc.js` y su `smoke.mjs` es de otra entrada.
7. Borrar los datos del motor (`<UPLOAD_DIR>/.coding-engine/<proyecto>/`) al borrar el proyecto, el chat o la cuenta.
8. `NOTICE`, `THIRD_PARTY_NOTICES.md` (repositorio, commit `325012a1`, versión 2.6.7), `docs/oss-catalog.md` y `CLAUDE.md`.

Coding lo pueden usar hoy los administradores y las cuentas de `CODEX_AGENT_ALLOWED_USER_IDS`. Abrirlo a todos es
decisión de Luis, igual que cualquier variable de entorno nueva.

## 6. Consejos de trabajo

- Pruebas: `npx tsx --test` para `tests/*.test.ts`, `npx vitest run --pool=threads` para `tests/lib` y
  `tests/components`, `node --test --test-force-exit` para el backend, siempre con `NODE_ENV=test`.
- Un archivo de interfaz tocado exige `npm run -s ui-lock:update` y subir `docs/UI_LOCK_HASHES.txt`.
- `next dev` sirve una hoja de estilos vieja hasta `rm -rf .next/cache/webpack`; valida la pantalla con `next build`.
- El PR se fusiona con squash y la rama se borra. Para seguir, se reinicia desde `production-main`.
- Antes de tocar el compositor, mira los PR abiertos de otras sesiones: a veces cambian lo mismo.
