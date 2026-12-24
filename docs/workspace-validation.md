# Verificación local de Chat agéntico y Coding

La pantalla compartida se abre en `/agentes`. El selector cambia de modo dentro de la conversación. Esta guía cubre la revisión de una copia de trabajo con datos ficticios. No se necesitan cuentas de usuarios, claves de proveedor, servicios de cobro ni un servidor compartido.

## Comprobar la lectura de HTML y documentos

Cheerio 1.2 usa dos selectores que todavía buscan `isTag` en `domutils`. Desde la versión 4, el predicado se obtiene de `domhandler`. El [adaptador](../backend/scripts/selector-dom-adapter.cjs) comprueba la versión y las huellas de los dos selectores antes de modificar sus importaciones instaladas, tanto en CommonJS como en ESM. Una actualización incompatible detiene la preparación. La instalación estándar del proyecto lo ejecuta en la raíz y en `backend`. Una instalación con `--ignore-scripts` puede carecer del adaptador.

En un árbol preparado, estos dos comandos solo verifican las huellas. Ambos deben terminar con código cero.

```sh
node backend/scripts/selector-dom-adapter.cjs --verify
(cd backend && node scripts/selector-dom-adapter.cjs --verify)
```

[La prueba aislada](../tests/selector-dom-adapter.test.ts) reproduce la ausencia del predicado en copias temporales y rechaza una entrada alterada. [Las pruebas de bibliotecas](../tests/workspace-runtime-libraries.test.ts) usan los paquetes que cada espacio resuelve realmente para leer HTML, XML y Word. Una copia con dependencias anteriores puede pasar estas últimas sin acreditar el árbol de la nueva instalación.

## Batería ampliada e identificación de la compilación

El comando `node scripts/workspace-qa/check.cjs full` ejecuta 26 grupos en serie, incluido el control del propio ejecutor, y separa sus archivos en directorios privados. Requiere las dependencias de todos los recorridos incluidos, con PostgreSQL y pgvector compatibles con el esquema heredado, Redis, Chromium, Prisma, las herramientas de Office y los lectores independientes de documentos. [El manifiesto](../scripts/workspace-qa/suite.cjs) enumera todos los grupos. La preparación de las herramientas queda fuera del ejecutor.

Ejecuta `types` y `build` en serie si comparten la carpeta del proyecto. Durante una compilación Next.js regenera `.next/types`. Un proceso concurrente de TypeScript puede enumerar páginas que desaparecen antes de abrirlas. Si aparece TS6053 en ese directorio, termina primero la compilación y luego repite `types`. Revisa por separado los errores que persistan.

| Selección | Qué se comprueba |
| --- | --- |
| `harness` | Controles del propio ejecutor, incluida la detección de estilos incompletos, con escenarios de fallo y archivos temporales. |
| `all` | Tipos, contratos, unitarias, selección de backend, estadísticas, navegador, compilación y recorridos principales de la interfaz. Se detiene al primer fallo. |
| `full` | Añade el ejecutor, persistencia, reintentos, ráfaga, latencias, formatos y recorridos con la API. Continúa con grupos independientes tras un error. |
| `postgres-current` | Variante para comprobar solo el esquema actual de memoria. Se ejecuta por separado en las instalaciones sin los requisitos del esquema anterior. |
| `historical` | Comparación aparte con las expectativas de implementaciones anteriores. Cada fallo conserva el código de salida distinto de cero. |

En una máquina preparada para las comprobaciones opcionales, desde la raíz del proyecto se puede ejecutar

```sh
SIRA_TEST_LIBREOFFICE=1 SIRA_TEST_PDF=1 SIRA_TEST_EPUB=1 SIRA_TEST_NBFORMAT=1 \
  node scripts/workspace-qa/check.cjs full
```

El [registro local](../scripts/workspace-qa/provenance.cjs) identifica el commit disponible y calcula huellas SHA-256 de fuentes seleccionadas del cliente, del servidor y de las pruebas. Incluye los cambios locales en esos archivos. La huella del cliente incluye una lista explícita de los módulos compartidos de `backend/src` que usa la interfaz, sus declaraciones y dependencias locales. Al incorporar otro módulo, añade su ruta en `sharedSources` y comprueba que modificarlo invalide la compilación. No cubre cada activo público, binario, dependencia instalada o variable de entorno. Tras `build`, el identificador de Next y la huella del cliente quedan en `.next/sira-local-build.json`. Antes y después de Chromium se comprueba el registro. Una compilación externa sin registro se etiqueta como no verificada en los grupos sueltos.

La huella de entrada por sí sola no descarta que el compilador haya recuperado un CSS anticuado. [El comprobador](../scripts/workspace-qa/provenance.cjs) exige en la salida la regla que separa el cuadro de redacción del teclado abierto. [El control negativo](../scripts/workspace-qa/check-suite.test.cjs) elimina o altera esa regla. [El recorrido móvil](../e2e/chat-mobile-responsive.spec.ts) verifica la posición con el teclado simulado en Chromium.

`summary.json` se reemplaza de forma atómica tras cada paso. Contiene el estado general, los grupos pendientes, en curso, aprobados, fallidos u omitidos, tiempos y rutas relativas de trazas. Un corte interrumpe la ejecución y puede dejar un grupo en curso. Comprueba `finished`, `status`, `groups`, `steps` y `sourceChanges` antes de usar el informe. En `full` un fallo de compilación excluye los navegadores que dependen de ella. Un intento de conexión bloqueado por la guarda interrumpe los grupos restantes. Ningún grupo posterior puede convertir esos fallos en un resultado correcto. Si cambia una huella durante la batería ampliada, el resultado global también queda marcado como fallido.

En la misma carpeta, `report.html` permite revisar el estado de cada grupo sin conexión. Oculta los aprobados para localizar incidencias. Cada desplegable muestra los pasos, su duración y los recuentos disponibles. Recarga el archivo si la ronda sigue en marcha. Un estado en curso no demuestra que el proceso continúe activo. La página no incluye registros completos, rutas de trabajo ni cuerpos de errores. Las opciones de lectores indican qué se solicitó. Consulta el resultado de cada paso para confirmar qué llegó a ejecutarse.

El resumen final separa los grupos fallidos de los omitidos. Un cambio de fuentes invalida la ronda completa incluso cuando cada grupo terminó correctamente. Las pruebas de [planificación del ejecutor](../scripts/workspace-qa/check-suite.test.cjs) incluyen ambos casos. Antes de compilar se comprueba que los catálogos sean JSON válido y que las traducciones de referencia en español e inglés coincidan en claves y argumentos ICU. Evita ejecutar `types` al mismo tiempo que `build` sobre el mismo directorio. Next.js reemplaza los archivos de tipos mientras compila.

## Recuperación de ediciones desde el chat

Los ensayos distinguen el envío del editor de la consulta de estado. Usa los mismos módulos de Node y el navegador indicados en esta guía. Los archivos de prueba se crean a partir de texto ficticio.

| Prueba | Qué mide | Qué sustituye |
| --- | --- | --- |
| [Word por HTTP](../tests/components/word-disconnect-recovery-http.test.tsx) | Un servidor Express local recibe el archivo y ejecuta la edición. Se corta la lectura del flujo en el cliente. Se comprueban los recibos, la copia descargada, el hash del original y los contadores del motor. | Sesión, persistencia de Prisma y validación de oficina. |
| [Lecturas con límite de tiempo](../tests/lib/chat-recovery-deadlines.test.ts) | Se entregan cabeceras y una parte de un JSON. Al vencer la espera o cancelarla, la lectura termina sin iniciar otra operación. | Red y reloj. |
| [Pestañas y cola](../e2e/chat-queue-tabs.spec.ts) | Chromium abre el compositor, mantiene los borradores y comprueba la cola de la cuenta y el chat en el almacenamiento del navegador. | Los manejadores de Playwright simulan las respuestas HTTP. |

Para repetir los dos primeros grupos, ejecuta `node node_modules/vitest/vitest.mjs run --maxWorkers=1 tests/components/word-disconnect-recovery-http.test.tsx tests/components/word-fluid-view-steps.test.tsx tests/lib/chat-recovery-deadlines.test.ts`. Para el tercero, usa `node scripts/workspace-qa/check.cjs build` y después `node scripts/workspace-qa/check.cjs ui chat-queue-tabs.spec.ts`.

El primer ensayo HTTP introduce además un segundo POST explícito mientras está ocupado el motor. Se esperan dos solicitudes HTTP en total, una del editor y otra del control, un rechazo 409 y una única ejecución. En el caso desconectado antes de llegar al servidor se esperan cero ejecuciones. El arranque de cada proceso Express tiene un límite independiente del tiempo que se concede a la edición.

## Saludos y coste de preparación

Desde la raíz, con las dependencias locales disponibles, ejecuta `node scripts/workspace-qa/check.cjs backend tests/ai-generate-greetings-http.test.js tests/usage-service.test.js tests/usage-text-token-performance.test.js tests/ai-message-token-accounting.test.js`.

[El recorrido HTTP](../backend/tests/ai-generate-greetings-http.test.js) envía cuatro saludos a la ruta de generación de Chat y Coding, con búsqueda automática o seleccionada. Reconecta cada respuesta por su identificador. Exige una generación, un consumo y dos mensajes por turno, sin búsquedas, lecturas del proyecto ni herramientas. Usa la ruta y el flujo SSE reales, con sesión, base de datos y proveedor de prueba.

[El control de conteo](../backend/tests/usage-text-token-performance.test.js) compara los resultados con el tokenizador y comprueba la reutilización de un máximo de dos vocabularios por proceso. La caché no guarda mensajes ni respuestas. Para evaluar el tiempo hasta la primera palabra, mide el primer turno y los siguientes por separado desde el cliente. Un proveedor de prueba local sirve para aislar el coste de la aplicación. Sigue pendiente medir el servicio desde el navegador con el proveedor y la red de destino.

## Respuesta y desconexión en la API de planes

La ruta `POST /api/agent/run` es distinta del chat interactivo y de los trabajos de Office. El último evento cierra la respuesta. Solo un resultado con texto y estado de éxito reconocido puede indicar `completed`. Si falla un paso del plan, se conserva la síntesis disponible y se indica el fallo. El cierre normal del cuerpo de entrada permite seguir trabajando. La desconexión del cliente interrumpe la espera del servidor y solicita la cancelación al proveedor.

- Ejecuta `node scripts/workspace-qa/check.cjs backend tests/agent-run-public.test.js tests/public-stream-error.test.js tests/agent-run-abort.test.js tests/planner-executor.test.js`.
- [El recorrido HTTP](../backend/tests/agent-run-public.test.js) abre Express en bucle local y recibe SSE reales con el planificador, el ejecutor y el bucle ReAct. Verifica las llamadas tras desconectar durante la planificación, un paso, un cambio de plan y la síntesis. El proveedor simulado responde tarde. Se sustituyen la autenticación, la cuota y los servicios externos. La prueba no acredita que un tercero interrumpa una operación iniciada.
- [La clasificación de errores](../backend/tests/public-stream-error.test.js) comprueba resultados incompletos y errores anidados. Un indicio de demora en un diagnóstico no convierte una acción de resultado incierto en una operación que se pueda repetir.

### Búsqueda web durante un plan

La herramienta integrada de `POST /api/agent/run` sin `useSkills` conserva `query`, `k` de 1 a 8 y `sources`. Usa la misma búsqueda rápida que el chat y filtra las fuentes antes de enviarlas al modelo. Los extractos son datos externos. No acreditan haber leído la página completa.

- Ejecuta `node scripts/workspace-qa/check.cjs backend tests/agent-run-public.test.js tests/agent-web-fetch-security.test.js tests/web-search-fast.test.js`. Se prueban direcciones internas, consultas con caracteres de ancho completo, duplicados, recorte, identidad, ausencia de fuentes, cuota, caída del proveedor y desconexión durante la búsqueda.
- El cliente HTTP, el servidor, la selección de fuentes y el contador de búsquedas del proceso son reales. La cuenta, el modelo, los resultados y el proveedor son de prueba. El almacén externo de búsquedas queda desactivado. Esto no mide la cobertura de Internet ni la calidad de una respuesta generada en vivo.

### Consultas repetidas y lecturas de un mismo documento

[Los controles de repetición](../backend/tests/agent-runner-repeated-reads.test.js) ejecutan el bucle del agente con un modelo programado, lecturas ficticias y transportes externos simulados.

- Si se pide la misma búsqueda, el resultado que recibe el modelo conserva las fuentes o el error real de esa ejecución. La presencia de la URL en el índice local no basta para darla por leída. Cambiar filtros, fechas o el número de resultados produce otra consulta.
- En un lote que solo contiene peticiones válidas de `inspect_document` y `read_file`, cada pedido conserva su identificador. Las lecturas idénticas pueden compartir el texto dentro del lote. Una operación de edición en ese mismo grupo obliga a comprobar el contenido de nuevo. Los controles verifican cambios de archivo y consulta, fallo, cancelación y agotamiento de límites.

## Estado de las conversaciones activas

`GET /api/chats/work/summary?ids=…` recibe hasta 40 identificadores únicos de conversaciones ya cargadas. [La consulta](../backend/src/services/chat-work-summary.js) filtra por usuario autenticado y visibilidad, descarta proyectos y contrasta la reserva de documento, la tarea de agente y las señales de respuesta. Una entrada antigua o una reserva vencida se indica como pendiente de comprobación. No es un recuento de trabajadores ni garantiza la ejecución en otro nodo. La parte de transmisión en memoria solo refleja este proceso.

- [Express](../backend/tests/chat-work-summary.test.js) prueba la ruta y el contrato con identidad y consultas simuladas. [PostgreSQL](../scripts/workspace-qa/chat-work-postgres.cjs) usa el esquema y el cliente Prisma locales, registros sintéticos y consultas concurrentes. Compara el estado persistido antes y después.
- [Las pruebas de la ventana](../tests/components/chat-work-summary.test.tsx) comprueban las respuestas tardías, la pausa en segundo plano, el límite de página y el cambio de cuenta.
- Después de `build`, `node scripts/workspace-qa/check.cjs ui chat-work-summary.spec.ts` recorre [el panel con Chromium](../e2e/chat-work-summary.spec.ts) y un servidor Express local. Usa el índice temporal de tareas y dobles para los chats, la cuenta y la base de datos.

### Paginación, reintentos y aislamiento de chats

- [ChatProvider](../tests/lib/chat-turn-single-retry-path.test.tsx) cubre dos peticiones inmediatas, respuestas desordenadas, cambio de cuenta con retorno, sesión invalidada y errores de continuación. Cada página del historial identifica al propietario antes de descartar duplicados. La prueba entrega primero una fila sin propietario con el mismo identificador que una fila válida. La lista antigua sin paginación se admite como primera página completa, sin inventar un propietario para el buscador ni para el visor de tareas. El [cambio de cuenta en Chromium](../e2e/workspace-modes.spec.ts) comprueba la lista lateral y la búsqueda ante filas con el propietario anterior, sin propietario y con el nuevo.
- [Chromium con respuestas simuladas](../e2e/chat-work-pages.spec.ts) carga 101 chats propios a 1366 y 320 píxeles. Devuelve una página equivocada con HTTP 200, conserva el filtro y el borrador y exige una nueva consulta de esa misma página. Cuenta los identificadores que pasan por el visor y verifica que cada petición sea de lectura y contenga como máximo 40. Al buscar por título, el filtro compara las palabras en el cliente sobre los chats cargados y envía solo identificadores. Elimina la búsqueda y comprueba la página de partida, el filtro y el borrador.
- [PostgreSQL privado](../scripts/workspace-qa/chat-work-postgres.cjs) prueba el listado de Express en dos aplicaciones con clientes independientes de Prisma, identidades ficticias y 101 marcas de tiempo idénticas. Comprueba el orden por fecha e identificador, la exclusión de proyectos, borrados, archivados y otras cuentas, el límite de 40 y los identificadores de transacción antes y después. La paginación sigue usando desplazamientos. El orden estable resuelve empates en una lista sin cambios. Si otra pestaña mueve o elimina elementos entre consultas, hace falta actualizar el listado para volver a comprobarlo.
- [Búsqueda de chats](../tests/components/chat-search-owner.test.tsx) usa los componentes de autenticación en jsdom con datos simulados. Al cambiar de perfil retira resultados, proyectos, temporizadores y consultas de la cuenta anterior. Comprueba también la renovación del mismo perfil.

### Publicaciones concurrentes y recuperación del índice

[El índice de tareas](../backend/src/services/agents/task-index.js) conserva el formato compacto anterior. La instantánea de cada tarea es el origen de su estado. Una escritura registra una marca en el directorio de trabajo antes de publicar. Durante la contención o tras un cierre abrupto, el lector combina las marcas aplicables con las instantáneas actuales de la cuenta. Las consultas que no pueden verificar el estado deben indicar indisponibilidad. Leer el visor no repara el índice ni ejecuta trabajo pendiente.

Las escrituras pueden consolidar dos grupos de hasta 32 marcas. Un escritor que exceda 30 segundos puede perder la publicación en favor de un sucesor. Las consultas aún enumeran las entradas pendientes y leen el índice general. Hay más operaciones de directorio, sin garantía de menor latencia. Los productores deben compartir la misma vista coherente del volumen, con renombrado atómico, y usar el mismo protocolo. No mezclar productores antiguos que sobrescriban el índice. Los fallos persistentes o la corrupción de la base requieren revisar el almacenamiento. No se simula la pérdida física del volumen.

[Los controles del índice](../backend/tests/task-index-concurrency.test.js) incluyen dos procesos locales, interrupción en distintos momentos de la publicación, reemplazo de una tarea, excepciones de E/S, falta de espacio, limpieza frente a un reintento y una base dañada. No se programa la réplica Prisma en esas pruebas de archivos. [El control de escritura parcial](../backend/tests/task-store-branches.test.js) conserva los bytes originales del índice hasta consolidar. La vista de consulta puede mostrar una instantánea más reciente.

## Reanudación de tareas de fondo

Una tarjeta terminada puede contener una explicación y un cierre por error. El [clasificador de cierre](../backend/src/services/agents/react-run-outcome.js) interpreta el motivo del evento. La vista comprueba también las tarjetas antiguas. El identificador de la fila visible puede mantenerse estable mientras `activeStepId` relaciona los resultados tardíos con la acción que los produjo.

1. Consultar `GET /api/agent/task/:taskId/events` en la sesión del dueño. Revisar la coincidencia de chat y tarea. El campo `retry` indica si hay un intento elegible para continuar desde un punto comprobado o volver a empezar.
2. Solo una acción explícita envía `POST /api/agent/task/:taskId/retry` con el chat, el permiso actual y el identificador del intento consultado. La [política](../backend/src/services/agents/agent-task-retry.js) rechaza escrituras, entregas ya generadas, cancelaciones en curso sin constancia de retirada, consultas sin resultado final y puntos de control incompletos. El servidor vuelve a revisar el alcance de la sesión y el plan. Los clientes antiguos pueden omitir el identificador. En ese caso el servidor comprueba el intento actual, sin poder comprobar qué intento vio esa pestaña.
3. Con un acuse válido se leen los eventos nuevos desde el cursor recibido. Con respuesta perdida se vuelve a consultar por GET. Un resultado incierto puede conservar la marca `retryPending` hasta que el trabajador confirme el nuevo intento. Revisa la cola antes de intervenir en ese caso.

La deduplicación entre productores depende de la identidad del intento y de una misma cola que retenga el identificador del trabajo. La reserva del archivo local no constituye una transacción distribuida. No se comprueba la pertenencia al proyecto histórico si el registro solo conservó el chat. No hay evidencia de una cancelación remota en Temporal.

### Capacidad por cuenta y lanzamientos sin confirmación

[La reserva de capacidad](../backend/src/services/agents/task-capacity.js) supone que los productores cooperan y comparten el volumen de tareas con semántica POSIX de creación exclusiva, enlaces y renombrado atómico. Antes de entregar el trabajo se exige el identificador de la reserva actual. La preparación vence a los dos minutos. Una entrega sin confirmación retiene plaza durante la ventana de recuperación de la operación, de 24 horas para una tarea, seis horas por defecto para un flujo y siete días para un reintento. Una instantánea activa sigue ocupando plaza. Liberar una plaza por vencimiento no confirma una acción ni vuelve a lanzarla.

El grupo `turns` incluye [dos productores y un trabajador](../scripts/workspace-qa/agent-capacity-cluster.cjs) con PostgreSQL, Redis y BullMQ temporales. Interrumpe el proceso tras el acuse de la cola, antes de entregar la respuesta al navegador. Contrasta las cinco tareas con los efectos observados en SQL y el máximo simultáneo por cuenta. El detector debe rechazar una ejecución duplicada y una muestra que exceda el límite. El generador está simulado. Replicar solamente Redis entre servidores con directorios de tareas independientes no coordina esta reserva de capacidad.

### Alcance de las pruebas

| Grupo | Evidencia y límites |
| --- | --- |
| `ui agent-task-retry.spec.ts` | Chromium con historial y API simulados. Incluye doble clic, denegación, respuesta perdida, estado antiguo y cancelación sin confirmar. |
| `backend tests/agent-task-pinned-model.test.js` | Ejecutor y punto de control reales con búsqueda, modelo y base de datos ficticios. Una reanudación válida reutiliza la fuente. Los controles negativos retiran o cambian eventos. |
| `redis` | [Dos productores HTTP independientes](../backend/tests/agent-task-retry-redis.test.js) con archivos separados comparten Redis y BullMQ. Un procesador de prueba registra sus efectos sin deduplicarlos, falla una primera vez y termina en el intento siguiente. |
| `turns` | [PostgreSQL y Redis aislados](../scripts/workspace-qa/agent-task-retry-postgres.cjs) permiten alterar el alcance después de consultar y contar trabajos en la cola. Sesión y control de cuota simulados. |
| `retry-ui` | [Interfaz, ruta, cola y ejecutor](../scripts/workspace-qa/retry-browser.spec.cjs) comparten el mismo directorio privado de tarea. Prisma comprueba el chat y guarda el par de mensajes en PostgreSQL. Las rutas de lista, historial y trabajo pendiente usan Express con el mismo almacén de tareas. Una consulta SQL independiente contrasta los identificadores y el texto tras reanudar. Se simulan sesión, cuota, modelo, búsqueda y la caché de transmisiones en vivo. El segundo caso pierde el acuse de cola y recarga antes de iniciar el trabajador. |

Los tres últimos grupos requieren los servicios locales según el caso. Los comandos `ui` y `retry-ui` requieren `build` y Chromium. Usa una copia de pruebas sin servicios de producción.

### Historial tras reanudar una respuesta

La validación condicional de `GET /api/chats/:id` utiliza el cuerpo que entrega Express tras cotejar la cuenta y preparar el contenido visible. Comparar únicamente el último mensaje y la cantidad de filas dejaba obsoleta una respuesta anterior si el usuario ya había escrito algo más. Ahora una consulta condicional también lee y serializa el historial completo. El ahorro de una respuesta `304` es de transferencia. La ruta evita la lectura preliminar adicional al cargar una conversación.

[La regresión sobre PostgreSQL](../scripts/workspace-qa/agent-task-retry-postgres.cjs) cambia una respuesta intermedia, modifica su actividad, oculta el primer mensaje, renombra el chat y comprueba la pérdida de acceso. El contenido intacto debe devolver `304` al enviar su etiqueta. Los cambios visibles deben devolver el cuerpo actualizado. [El recorrido de Chromium](../scripts/workspace-qa/retry-browser.spec.cjs) entrega la vista previa de la lista antes y después del historial de la conversación en dos escenarios. La prueba de la caché HTTP usa peticiones condicionales explícitas a Express. El puente de Playwright intercambia JSON y no comprueba la caché nativa del navegador.

### Continuación de un flujo de chat

- [El caso de respuesta en vivo](../e2e/chat-direct-receipt.spec.ts) combina Chromium y Express locales con respuesta del modelo, sesión y almacenamiento de prueba. Mantiene pendientes la consulta del historial y la escritura del mensaje del asistente. Antes de liberar ambas exige que el texto ya esté visible. Al acabar comprueba un solo POST, una única ejecución simulada y dos mensajes. Esta prueba no mide facturación ni usa cuentas reales.
- Las pruebas de [señales de espera](../tests/lib/ai-stream-heartbeat.test.ts) y [posición de lectura](../tests/lib/ai-stream-cursor.test.ts) usan transporte simulado. Una señal puede comprobar el recibo una vez sin impedir la lectura de los siguientes datos. La aplicación agrupa escrituras de posición para texto consecutivo procesado sin pausa y conserva el último identificador al interrumpirse la lectura. Si cada evento llega por separado, no cabe esperar esa reducción de escrituras.
- Los controles de [historial y tareas](../tests/lib/chat-recovery-deadlines.test.ts), [lector y memoria](../tests/lib/reader-memory-timeout.test.ts) y [versiones](../tests/lib/file-version-transport.test.ts) usan un reloj simulado y una respuesta incompleta. Distinguen recibir cabeceras de poder leer el cuerpo de la respuesta. El vencimiento de un plazo tras enviar un cambio deja su estado por comprobar.

Una respuesta SSE que anuncia `X-Stream-Replay: get` ofrece [recuperación por lectura](../lib/generate-replay.ts) para ese flujo. El cliente construye `GET /api/ai/generate/replay?chatId=…` y lleva el cursor en `Last-Event-ID`. No envía el mensaje, los adjuntos ni la clave de idempotencia en esa lectura. [El servidor](../backend/src/routes/ai.js) vuelve a comprobar la identidad, el permiso, la firma, la propiedad, el acceso actual al chat personal y la correspondencia del registro. La lectura consume capacidad general de la API. Un cursor caducado, un registro ausente o un contexto incompatible no autorizan a lanzar otro modelo.

- [Las pruebas del cliente](../tests/lib/api-ai-stream-retry-policy.test.ts) simulan las respuestas HTTP. Hay que distinguir la lectura negociada de los servidores o contextos que no ofrecen esa modalidad. La reanudación anterior puede usar POST.
- [Dos procesos Express con Redis](../scripts/workspace-qa/resume-redis.cjs) comparan ambas vías ante estados pendientes, completados, vencidos y degradados. El productor registra tres llamadas de modelo, tres consumos de cuota y seis filas en la simulación. El segundo proceso no registra ninguno. Las conexiones y Redis son locales. Identidad, datos de cuenta, inferencia y contabilidad son dobles.
- [El recorrido de búsqueda y DOCX](../e2e/generate-http.spec.ts) sirve la API por HTTP a Chromium. En el caso de dos cortes, primero se interrumpe la respuesta y después su corrección. El control exige un POST y dos lecturas de continuación. Compara el resultado recibido y el documento descargado. Los proveedores y el almacenamiento remoto se sustituyen por datos de prueba.

[Los dos controles de entrega directa](../e2e/chat-direct-receipt.spec.ts) interrumpen la navegación en momentos distintos. En uno, el servidor local recibe el POST pero no lo entrega al generador. En el otro, la API lo acepta y se retiene la primera palabra del modelo. El reloj del navegador adelanta la fecha más allá de la reserva de 150 segundos y del plazo de reintento, y se simula la recuperación de la conexión. Se cuentan las solicitudes de transporte por separado de las llamadas al modelo. Autenticación, modelo y base de esta prueba son ficticios.

[La prueba de dos procesos con almacenamiento compartido](../scripts/workspace-qa/queued-launch-postgres.cjs) contrasta la cola con PostgreSQL. [La de Redis](../scripts/workspace-qa/agent-task-worker-redis.cjs) comprueba por un socket privado la admisión entre dos directorios de tareas. El identificador, el recibo del intento y su inicio se contrastan sin volver a adquirir el trabajo. Se ejercitan las identidades de los adaptadores de BullMQ y Temporal, sin ejecutar un clúster de Temporal. Una caída durante la comprobación exige revisar la entrega antes de repetirla.

### Permiso del cuadro de mensaje y almacenamiento de la pestaña

[La sesión del cuadro de mensaje](../lib/chat/composer-session.ts) usa una clave por cuenta en el almacenamiento de la pestaña y una revisión por cambio. [Las pruebas del módulo](../tests/lib/composer-session.test.ts) y [el menú en un DOM simulado](../tests/components/composer-permission-storage.test.tsx) comprueban la lectura dañada, el cambio de cuenta, las acciones explícitas y el cierre de sesión. Incluyen un registro v2 cuyo texto apenas cabe antes de pasar de acceso completo a protegido.

Si falla la escritura convencional, una representación breve permite cambiar una preferencia ocupando menos espacio. Si tampoco cabe, se intenta eliminar o invalidar el dato anterior. Una lectura ilegible o denegada activa **Solo lectura**. Mientras no se pueda borrar ni escribir, la decisión solo reside en memoria. Si se recarga durante el bloqueo puede permanecer un dato antiguo. Cuando únicamente se permite borrar, se puede perder la nueva selección y volver al valor predeterminado. Estas pruebas de preferencias son locales y no auditan la autorización del servidor.

### Cuando se pierde la respuesta al enviar

Las pruebas separan la entrega de un trabajo de la entrega de su respuesta al navegador. Antes del POST, el cliente registra la clave del turno o el recibo específico de la tarea o edición. Al recuperar una entrada en pausa, **Comprobar entrega** solo usa lecturas. Una respuesta con el mismo texto y otra clave no confirma el mensaje.

| Comando tras `node scripts/workspace-qa/check.cjs` | Qué permite observar |
| --- | --- |
| `unit` | [Propiedad de la cola](../tests/lib/composer-queue-session.test.ts), lecturas bloqueadas, sustitución mientras se obtiene el bloqueo, recepción tardía y limpieza por cuenta. Vitest simula los bloqueos. |
| `ui chat-queue-tabs.spec.ts` | [Pestañas independientes](../e2e/chat-queue-tabs.spec.ts) con Web Locks de Chromium y una pestaña sin esa API, cambios de almacenamiento y API simulada que acepta duplicados. Se verifica la última línea de una instrucción larga. |
| `turns` | [Clientes de procesos distintos](../scripts/workspace-qa/queued-launch-postgres.cjs), transporte real del cliente, rutas de tarea y edición con PostgreSQL temporal. Se comparan claves, filas, versiones, permisos y el archivo anterior. Las respuestas del modelo y los servicios de cuenta son ficticios. |
| `queue-ui` | [Interfaz compilada y API locales](../scripts/workspace-qa/queue-browser.spec.cjs). Una entrada inicial preparada en el navegador da lugar a un POST. PostgreSQL registra el par y el servidor retiene la respuesta hasta que se cierra la pestaña. La otra pestaña conserva su borrador y verifica la entrega. |

El recorrido integrado de PDF descarga la copia y comprueba la segunda aparición, el comentario y los bytes del original. Una primera lectura fallida deja la entrega en pausa. El de tarea incluye dos preguntas iguales con claves diferentes. La primera vista del historial está atrasada a propósito. El segundo ciclo de lecturas recupera ambas respuestas sin cambiar las filas ni invocar de nuevo al ejecutor. Estos dos recorridos usan autenticación de prueba y el ejecutor local. Las pruebas de Redis son independientes.

### Propiedad de los borradores y cancelación al borrar

- [Los turnos pendientes](../lib/chat/pending-storage.ts) mantienen lecturas compatibles con la lista anterior. Los envíos nuevos usan una clave por cuenta, chat y turno. El almacenamiento local carece de transacciones entre pestañas. El aislamiento de claves complementa la idempotencia del servidor.
- [El proveedor de chat](../tests/lib/chat-turn-single-retry-path.test.tsx) se monta en jsdom con historial y generación de prueba. Retiene una lectura, provoca un fallo en el almacenamiento, solicita eliminar y libera la respuesta después. El recuento de generaciones para el chat eliminado debe permanecer en cero. El respaldo temporal en memoria de la pestaña dura como máximo 15 minutos y admite hasta 512 identificadores de conversación cuando falla la retirada local. No sobrevive a una recarga completa.
- Tras compilar, `node scripts/workspace-qa/check.cjs ui workspace-draft-boundary.spec.ts workspace-draft-handoff.spec.ts chat-skills-menu.spec.ts` comprueba la interfaz en Chromium. La autenticación, las conversaciones y el transporte de generación usan datos ficticios. [La selección de habilidades](../tests/components/skills-owner.test.tsx) también simula dos cargas del catálogo que terminan en orden inverso.

La [prueba del primer turno](../e2e/workspace-draft-handoff.spec.ts) retiene la respuesta de creación y cambia de chat mientras espera. Cuenta las creaciones y las generaciones del mensaje inicial. Verifica también el borrador previo del destinatario y las habilidades y adjuntos del siguiente turno. Los controles de [selección](../tests/components/skills-owner.test.tsx) cubren el cambio de cuenta y volver a elegir la misma habilidad con la solicitud anterior en curso.

### Reenvío y cambio de destino

[El reenvío de imágenes](../e2e/workspace-image-forward.spec.ts) acciona los dos menús del producto en Chromium. Se interceptan las escrituras de chat, incluido el borrado de mensajes, y se verifica el regreso al origen con el borrador. Los otros dos casos mantienen pendiente la lectura del destino y comprueban quitar la referencia o cambiar de conversación antes del acuse. Son recorridos del cliente con API simulada. [Los controles de componente](../tests/components/chat-image-forwarding.test.tsx) observan la carga que llegaría al envío explícito.

[La visita de los adjuntos](../e2e/workspace-attachment-boundary.spec.ts) mantiene pendiente la lectura de un archivo local y verifica el mismo chat en otro modo, un destino distinto, el retorno al origen y la navegación con el historial pendiente. La cancelación de la petición del cliente no demuestra que un servidor haya descartado bytes recibidos con anterioridad.

### Guardar una conversación compartida con la base ocupada

[El servicio](../backend/src/services/shared-transcript.js) permite un único intento adicional para obtener una transacción si Prisma devuelve P2024 o P2028 antes de entrar en su función. Una vez iniciada la ejecución deja de aplicar ese reintento. Si el fallo se produjo al insertar, una segunda operación consulta la copia según la cuenta y la versión sin crear otra fila. Si se agota la espera antes de entrar, el cliente recibe 503 y debe comprobar la entrega.

- [Las pruebas HTTP con Prisma simulado](../backend/tests/shared-transcript.test.js) distinguen el fallo al obtener una conexión, la revocación mientras se espera y la expiración después de iniciar el trabajo.
- [La prueba con PostgreSQL](../scripts/workspace-qa/share-postgres.cjs) compara dos rutas HTTP y doce solicitudes concurrentes por intención. Comprueba los estados HTTP y las filas que existen después de todas las respuestas. Un chat y sus dos mensajes deben proceder de la misma transacción. También se comprueban la reversión y la pérdida de confirmación. La identidad es ficticia.

### Planes y recuperación de Coding

- [`apps-ui`](../scripts/workspace-qa/apps-project-browser.spec.cjs) prueba la superficie existente de proyectos con Chromium, Next, rutas de la aplicación, dos procesos, PostgreSQL y Redis. Interrumpe la confirmación de un plan, una construcción, una denegación y una detención. Comprueba las escrituras, el orden de eventos y el aislamiento al cambiar de proyecto y cuenta. Usa identidad, modelo, almacenamiento de archivos y memoria de prueba.
- [`coding-recovery`](../scripts/workspace-qa/codex-recovery.cjs) levanta dos procesos que compiten al recuperar la cola de BullMQ. Verifica que se mantengan el trabajo vivo y el permiso pendiente, que vuelvan dos trabajos interrumpidos y que una entrega vieja no inicie de nuevo el trabajo. Cuenta inicios en un ejecutor instrumentado, sin ejecutar código del usuario.

Una prueba adicional de `apps-ui` envía solo un archivo UTF-8 con saltos de línea CRLF, espacios finales y texto parecido a los delimitadores de la herramienta. Comprueba el cuerpo recibido, el plan recuperado, la fila de PostgreSQL y la presencia del texto íntegro en la petición al modelo programado. Debe haber un trabajo en espera de aprobación y ninguna construcción. Un cliente anterior que intente incluir la cabecera reservada como instrucción de su solicitud recibe 400. [Los controles del editor](../e2e/apps-project-lifecycle.spec.ts) cubren el límite combinado, un lote que excede el tamaño y el intercambio de borradores. En estos últimos la API está simulada.

### Continuar la actividad en Apps

El panel de `/apps` recupera una ejecución por eventos SSE. El chat en modo Coding dentro de `/agentes` usa la generación de chat y su propio protocolo. Cuenta por separado los POST de transporte y las ejecuciones efectivas.

- [La ruta de eventos](../backend/src/services/codex/run-event-stream.js) avanza solo sobre secuencias consecutivas, lee hasta 1.000 eventos por página y consulta el almacén cada dos segundos si Redis no está disponible. Cuando el socket señala que su búfer está lleno, espera la señal de drenaje hasta cinco segundos antes de cerrar. El cliente puede volver a leer desde el último evento recibido.
- [El control de PostgreSQL](../scripts/workspace-qa/codex-permission-postgres.cjs) usa una segunda conexión para confirmar la terminación o cambiar de propietario después del primer evento enviado. Comprueba también una secuencia de 1.002 eventos sin Redis. [El transporte](../backend/tests/codex-stream-route.test.js) tiene controles con un escritor pausado y una respuesta HTTP mayor que el búfer.
- [Cliente y servidor por HTTP local](../tests/lib/codex-stream-loopback.test.ts) pasan por el lector de eventos y la ruta de Express. Simulan la identidad, las filas y la ausencia de Redis. Incluyen una espera por 503, un evento incompleto, la pérdida de la notificación terminal y el acceso revocado. La recuperación usa GET. [El panel](../tests/components/codex-apps-panel.test.tsx) distingue una ejecución que terminó, una inaccesible y una que no se pudo confirmar.
- [El reductor](../tests/lib/codex/timeline-reducer.test.ts) mantiene inmutable el conjunto de secuencias de cada versión ya publicada. [La agrupación](../tests/lib/codex/use-codex-run.test.ts) cubre fragmentos contiguos en lotes de hasta 128 y la entrega inmediata de estados y permisos.

### Carga local con entradas controladas

- [`greetings`](../scripts/workspace-qa/greetings.cjs) toma diez muestras HTTP por cada uno de cinco procesos nuevos y repite las dos primeras de cada serie. El archivo `greetings.json` separa preparación, primer texto y percentiles de los turnos siguientes. El proveedor está programado.
- [`burst`](../scripts/workspace-qa/agent-burst.cjs) superpone 128 tareas de Sira repartidas entre 64 usuarios ficticios y 128 chats. Los dos chats por cuenta caben dentro del límite predeterminado de tres tareas. La fase inicial llama al ejecutor directamente. Tras una lectura y un fallo programado, dos productores con directorios de tareas separados envían solicitudes HTTP de reintento en competencia. Comparten la misma cola de Redis. La prueba compara identidades, invocaciones de lectura, respuestas, trabajos y filas en una base PostgreSQL y una cola Redis temporales. Los controles negativos introducen una ejecución extra y reemplazan una identidad por otra manteniendo el total.
- [Presión de conexiones](../scripts/workspace-qa/agent-messages-postgres.cjs) ocupa las conexiones de un grupo de prueba. Mide dos intentos de apertura, una sola ejecución de la función transaccional y dos mensajes confirmados. Solo se vuelve a pedir una conexión si la transacción no empezó. Un acuse de escritura perdido se trata mediante lectura. También se simula la pérdida del acuse después de confirmar cambios reales en PostgreSQL.
- [Eventos consecutivos](../backend/tests/task-store-active-pairs.test.js) comprueba que se mantienen dos números y dos eventos aunque compartan escritura. Se inyectan cancelación, relevo de intento, cambio de punto de recuperación y fallos de sincronización de disco. La comparación de metadatos del archivo antes del reemplazo reduce la ventana de carrera. No garantiza exclusión mutua entre réplicas.
- Para interpretar tiempos y pausas, ejecuta los grupos de carga por separado de la compilación y de Chromium. Las cifras dependen de los recursos locales. No miden la capacidad del proveedor, la latencia de internet ni la concurrencia disponible para asistentes de desarrollo.

## Confirmación de acciones

- Ejecuta `node scripts/workspace-qa/check.cjs backend tests/react-agent-unconfirmed-action.test.js tests/agent-run-public.test.js tests/agentic-chat-stream.test.js tests/chat-generated-artifact-followup.test.js tests/react-run-outcome.test.js tests/agent-trace-integrity.test.js`. La herramienta ficticia inicia una escritura y libera el comprobante después de caducar el tiempo de espera real. Debe haber una ejecución, ninguna sustitución, ningún segundo paso y un cierre sin éxito. Un permiso que vence antes de empezar debe producir cero escrituras.
- La prueba HTTP envía dos escrituras y una finalización en una respuesta de modelo simulada. Comprueba el contador, el aviso sin detalles privados y el indicador de reintento desactivado, tanto en ejecución directa como con planificación. Las pruebas de chat usan una respuesta en memoria y verifican por separado la protección frente a una segunda respuesta de texto y al reemplazo del aviso tras comprobar documentos.
- Comprueba con `node scripts/workspace-qa/check.cjs unit` que el historial conserva los cierres incompletos aunque una versión anterior indicara éxito. Esta cobertura usa errores estructurados. Para saber si un servicio externo llegó a guardar el cambio haría falta su comprobante o consultar el destino. No cubre una interrupción de proceso entre el envío y el registro del fallo.

[Los controles del ejecutor](../backend/tests/agent-runner-execution-limits.test.js) distinguen un vencimiento durante la lectura previa de la pérdida de la respuesta después de comenzar una escritura. El segundo caso tiene resultado desconocido y debe impedir repetir la escritura. Las barreras de prueba fijan el instante de la expiración, junto a un caso con reloj real. [El control de finalización](../backend/tests/agent-runner-stop-boundaries.test.js) exige que el agotamiento de una herramienta no reactive la generación. Los proveedores están simulados.

## Concurrencia de herramientas en un turno

[La prueba del ejecutor](../backend/tests/react-agent-prefetch-window.test.js) incluye un proveedor programado, búsquedas ficticias y una lectura con el registro real del agente, DNS y HTTP sustituidos. Se repite con `node scripts/workspace-qa/check.cjs backend tests/react-agent-prefetch-window.test.js`.

El máximo de lecturas simultáneas es por paso, cuatro por defecto. Una espera de resultados parciales de ocho segundos no libera el cupo de la lectura pendiente. Las alternativas se someten al mismo límite. Las solicitudes que exigen confirmación y las escrituras esperan su turno. Un rechazo de permisos, esquema o presupuesto no activa una búsqueda alternativa. Si el plan ya pidió esa operación en la misma serie de lecturas, se conserva la observación de cada petición.

Al cancelar, el ejecutor descarta la espera y comunica la interrupción a las herramientas compatibles. Un proveedor externo que ignore la cancelación podría seguir trabajando. Este límite no controla el total de llamadas entre procesos, los recursos físicos de terceros ni el gasto conjunto de una cuenta.

## Detener un turno con el servidor ocupado

[El middleware](../backend/src/middleware/api-admission.js) reserva un contador independiente para los POST de detención de ejecuciones reconocidos en [la política](../backend/src/middleware/rate-limit-policy.js). Usa la misma ventana, clave de usuario o IP y máximo configurado para operaciones costosas. Una solicitud solo consume un contador de esta familia. Se mantienen los controles específicos de cada ruta y de cada plan.

Los POST de edición directa, generación y envío de documentos usan el límite de operaciones costosas. Buscar el recibo, seguir un trabajo, leer eventos o descargar la copia consume el límite de lecturas generales. Cada solicitud de una redirección cuenta por separado. El POST de cancelación de un trabajo consume el límite de control. Cada límite sigue acotado y los comprobantes siguen vinculados al usuario y al chat. Esta separación no modifica los precios ni los cupos de producto.

- [Recuperación HTTP con límites](../backend/tests/document-chat-http.test.js). El último envío admitido guarda dos mensajes ficticios. Después de agotar el límite y vaciar la caché de la prueba, el recibo devuelve el mismo identificador. El caso contrasta un chat ajeno, una consulta anónima y el agotamiento del propio límite de lectura. El manejador de documentos es real. La ejecución, la identidad y el almacenamiento están simulados.
- [Pruebas del servidor](../backend/tests/agent-read-rate-limit.test.js) con Express y contadores en memoria. Se incluyen las lecturas, los nombres de ruta parecidos, límites de sesión, métodos y acciones ajenas a la cancelación. Tras consumir la última generación, el dueño consulta `GET /api/agent/task-launch` y los eventos, agota la cuota general, recibe 429 al reintentar y conserva el control de cancelación. Se cuenta un lanzamiento. Otra cuenta recibe 404 al consultar el mismo recibo y conserva su propia cuota de generación. Se ejercitan el router, la admisión y el almacenamiento de recibos en disco con autenticación, consulta de la cuenta y trabajador ficticios.
- [Cancelación HTTP](../backend/tests/admission-cancel-http.test.js) emplea las rutas reales de tareas y chat, una respuesta programada, identidad ficticia y persistencia local de tareas. Agota los contadores, prueba dos cancelaciones simultáneas y verifica el evento de la tarea. La señal de interrupción de un modelo local no garantiza que un proveedor remoto haya cesado la ejecución.
- [Concurrencia con Redis](../scripts/workspace-qa/admission-redis.cjs) se ejecuta con `node scripts/workspace-qa/check.cjs redis`. Usa dos instancias de la aplicación de prueba, identidades de prueba y un Redis nuevo accesible únicamente por socket local. Comprueba admisión, HTTP 429 y contadores físicos. El manejador final de este caso es sintético.

### Texto y estado de una respuesta detenida

- El [servidor HTTP de prueba](../backend/tests/ai-generate-workspace-http.test.js) usa la ruta de generación de Express, un lector y un modelo programados, identidad de prueba y almacenamiento ficticio. Cubre cancelación durante la lectura, corrección de un borrador antes de detenerse, devolución tardía o rechazo del proveedor, cierre sin texto, suscriptor activo y recuperación por cursor y por identidad. Un fallo remoto debe conservar su condición de error aunque el proveedor lo llame `AbortError`.
- Los [casos de transporte](../tests/lib/api-ai-stream-retry-policy.test.ts) inyectan flujos SSE con y sin `[DONE]`. Tras recibir `turn_stopped` con `stoppedByUser: true`, el cliente entrega el texto acumulado, muestra el estado y cierra una sola vez aunque se corte la conexión.
- Los [casos en Chromium](../e2e/stopped-reply.spec.ts) usan el frontend compilado y respuestas de red simuladas. Comprueban el estado antes y después de reabrir, la traducción del marcador antiguo, el texto de la copia y el número de lanzamientos. Las filas antiguas que carecen de `stoppedEmpty` no permiten distinguir una cita idéntica al marcador de un turno vacío.
- [Detención en dos procesos](../scripts/workspace-qa/chat-stop-redis.cjs) forma parte de `node scripts/workspace-qa/check.cjs redis`. Dos procesos Express separados comparten Redis por un socket Unix privado. El lector, el modelo, las cuentas, la persistencia de mensajes y los contadores de uso son de prueba. La orden se dirige al chat correcto aunque el identificador de transmisión se repita. Se comprueban las escrituras, el texto posterior al corte, reintentos simultáneos y una orden retenida entre la consulta y la entrega.

El [control de turno](../backend/src/services/ai/turn-stop-relay.js) es opcional y usa el Redis de la aplicación si está configurado. La clave deriva de usuario, transmisión, conversación y ámbito. Distingue la identidad de la petición y cada instancia del productor. Solo los turnos autenticados de chat con conversación e identificador de transmisión se registran. La consulta del productor se hace cada 400 ms mientras está activo. La reserva caduca en 15 s sin renovación y cada solicitud de detención en 1,6 s. Una confirmación exige que el proceso original haya invocado la cancelación. Puede quedar trabajo externo por finalizar. No hay contenido de las respuestas en estas claves.

Con Redis ausente o inaccesible, la detención local sigue disponible. Una respuesta sin confirmación muestra un aviso. Los clientes antiguos sin ámbito explícito conservan el recorrido local. El control distribuido no recupera un proceso caído, ni sustituye a la persistencia de turnos o al control de documentos. La misma conversación aún necesita enrutamiento estable para suscribirse a la transmisión en vivo. Antes de habilitar varias instancias, medir latencia, pérdida de conexión y carga de las consultas periódicas con el Redis de pruebas del despliegue.

### Una edición ante reintentos desde otro servidor

En el [generador](../backend/src/routes/ai.js), los turnos persistentes con identidad de solicitud se arbitran antes de consultar el historial. La clave incluye usuario y chat. Con Redis configurado, el [coordinador](../backend/src/services/ai/turn-coordination.js) reserva 45 segundos renovables y registra una huella durante 24 horas antes de delegar acciones. El registro excluye el texto, la respuesta y los archivos. Si cambia la transmisión, se conserva la misma identidad solo cuando el cliente mantiene la clave de idempotencia. Una petición distinta con esa clave queda bloqueada. La respuesta terminada se recupera de la conversación autorizada.

Si la lectura del contexto privado falla antes del registro, se puede volver a intentar. Si el proceso desaparece tras el registro y falta una respuesta en la conversación, el servidor devuelve `turn_unconfirmed`. Si el Redis configurado está inaccesible al pedir la reserva, responde con HTTP 503. Sin Redis configurado, la coordinación de solicitudes en curso se limita al proceso. La pérdida o caducidad del registro y un cambio de clave pueden permitir una ejecución nueva. El mecanismo carece de atomicidad con herramientas externas. Quedan fuera la consulta web pública sin chat, otras rutas y los clientes sin identidad.

Ejecuta `node scripts/workspace-qa/check.cjs turns` con los binarios de PostgreSQL, pgvector, Redis y el cliente Prisma de prueba. La [prueba entre procesos](../scripts/workspace-qa/agent-turn-cluster.cjs) usa dos servidores Express independientes, dos copias de trabajo temporales, PostgreSQL y Redis por sockets privados. Simula la autenticación, la asociación al proyecto, la cuota y el modelo. Verifica el archivo en disco, un par de mensajes, cinco pasos y cero acciones del segundo servidor. En una segunda solicitud mata al productor tras guardar, acorta la reserva en el Redis privado y comprueba que el otro servidor devuelve HTTP 409 sin editar. La prueba no simula la pérdida de Redis.

El [control del historial](../lib/chat/turn-review.ts) compara propietario, chat, clave y pregunta. Requiere un único par consecutivo con contenido válido. El botón permanece disponible en la vista que observó el error. Se comprueban respuestas HTTP 409, 503 y errores SSE con [Chromium y respuestas simuladas](../e2e/stopped-reply.spec.ts). Una respuesta con idéntico identificador de transmisión y otra clave se descarta, y la siguiente consulta acepta el par válido. Los [casos del proveedor de chat](../tests/lib/chat-turn-single-retry-path.test.tsx) cubren el atajo de teclado, solicitudes simultáneas y mensajes posteriores. Se prueban por separado del recorrido entre procesos.

El [control de la cola documental](../scripts/workspace-qa/document-redis.cjs) conserva un objeto BullMQ activo hasta que falla el trabajador. Comprueba que la nueva lectura del motivo conserva el estado incierto y que el reemplazo deja intacto el único efecto registrado en Redis.

### Consumo observado y límites del agente

Las [pruebas de límites](../backend/tests/agent-runner-execution-limits.test.js) simulan dos ejecuciones con una señal compartida y una respuesta tardía. El evento interno de cancelación incluye `reportedUsage`. Los contadores distinguen peticiones, respuestas recibidas, informes de consumo y pares completos de entrada y salida. Las peticiones pendientes quedan sin cuantificar. El registro se congela al detenerse y abarca los reintentos del mismo documento. Para facturación sigue siendo necesaria la conciliación del proveedor.

El bucle interno devuelve una copia inmutable de esos contadores en `usage`. Cada reparación dentro del mismo turno incluye los intentos anteriores. Para obtener el total se consulta la última copia. Sumar todas las copias duplicaría el consumo. `firstContentMs` mide con reloj monotónico el tiempo hasta disponer de una respuesta con texto o una llamada a herramienta. Queda vacío si no llegó contenido. `firstTokenMs` se mantiene como nombre anterior para clientes internos. En este flujo se reciben respuestas completas y no se mide el primer byte de red. `turnEndMs` llega hasta el fin del bucle, sin incluir la entrega posterior. Esta información queda fuera de los eventos públicos de finalización.

[Los cortes del agente](../backend/tests/agent-runner-stop-boundaries.test.js) usan un modelo programado, un espacio local y persistencia ficticia. Se cuentan solicitudes, llamadas ejecutadas y escrituras. La repetición, alternancia y el límite de pasos llegan al adaptador de documentos sin abrir otra generación. Se comprueban rechazos asíncronos del visor y una señal de parada antes, durante y después de una herramienta. El control con una respuesta ordinaria sin archivo conserva las correcciones acotadas. Una copia de seguridad de un archivo no permite reanudar la ejecución del modelo.

### Dominios en búsquedas generales desde el chat

La [prueba de alcance](../backend/tests/web-search-site-scope.test.js) usa motores de búsqueda de prueba y respuestas del modelo programadas. Comprueba tanto las observaciones que recibe el modelo como las fuentes visibles, la intersección entre los filtros explícitos y los de la herramienta, la numeración al descartar un resultado y el aislamiento de caché entre ámbitos. El control sin coincidencias impide rellenar la respuesta con sitios descartados. Se puede ejecutar con `node scripts/workspace-qa/check.cjs backend tests/web-search-site-scope.test.js`. La prueba no mide la cobertura de ningún buscador público.

[La prueba HTTP](../backend/tests/agentic-web-prepared-http.test.js) exige una sola consulta del proveedor cuando las fuentes actuales ya llegaron completas al agente. Repite el caso con historial previo, confirma que se conserva el intercambio reciente y descarta bloques copiados por el usuario, incompletos o de otra conversación. Al recortar el historial hay un máximo de 24 000 caracteres. Hasta la mitad se puede reservar para las fuentes verificadas de esta consulta.

Con una compilación verificada, `node scripts/workspace-qa/check.cjs ui generate-http.spec.ts` conecta [el compositor](../e2e/generate-http.spec.ts) con Express por la interfaz local. En los casos `site filters from composer`, comprueba la transmisión, las direcciones mostradas y la recuperación del historial. En el caso de contraste el agente hace una segunda búsqueda con restricciones adicionales. Autenticación, Prisma, cuotas, búsqueda y modelo se simulan. Estas pruebas no consultan internet ni validan un proveedor.

[El registro de fuentes del turno](../backend/tests/web-search-turn-sources.test.js) verifica también la búsqueda adicional cuando la primera consulta estaba vacía. El recorrido de Chromium y Express comprueba los enlaces durante la respuesta y al volver a abrir el chat. La prueba no acredita que una afirmación se desprenda de la página enlazada.

### Revisar dos lecturas de la misma página

[La comparación local](../lib/chat/reader-changes.ts) alinea hasta 600 pasajes por lectura. [Las pruebas](../tests/lib/reader-changes.test.ts) comprueban cambios de posición, direcciones distintas, texto repetido o ausente, caracteres compuestos y cobertura parcial. Los controles de [pestañas](../e2e/reader-tabs.spec.ts) comparan las dos lecturas en Chromium y comprueban que al recuperar el cuaderno se mantiene la cita de la primera versión. La página de origen es ficticia y se cuentan las solicitudes de lectura y escritura.

### Buscar en la pestaña interactiva

Al perder la confirmación de una acción de navegación, [el panel](../components/code/agent-computer-shell.tsx) permite consultar el estado de la sesión mediante GET. [Los casos de Chromium](../e2e/chat-integrated-browser.spec.ts) con nombre `interactive browser checks` simulan la aplicación de la acción seguida de una desconexión. Cuentan los efectos en el simulador al avanzar, retroceder, recargar, abrir y cerrar pestañas. El navegador interactivo remoto y las páginas de terceros se sustituyen por datos de prueba.

La [ruta del navegador](../backend/src/routes/agent-computer.js) acepta un POST a `/api/agent-computer/browser-find` para una sesión existente. La [búsqueda](../backend/src/services/computer/find-in-page.js) compara la dirección con su huella y comprueba el foco en un contexto aislado del documento principal de Chromium. Devuelve cantidades y coordenadas. Tiene límites de 160 caracteres de consulta, 12 000 nodos, 250 000 caracteres, 500 coincidencias y 24 rectángulos para el resultado activo. El texto dibujado en lienzos, marcos y árboles de sombra queda fuera. Los cambios de diseño de la página pueden desplazar el texto antes de que caduque la indicación.

- El grupo `browser` prueba [Express y Chromium](../backend/tests/browser-live-loopback.cjs) en local, sin cambiar de página, escribir en formularios ni alterar la selección. Incluye pestañas con igual URL, cuenta y chat ajenos, entrega del control al usuario, navegación interna, acentos y límites.
- En [el recorrido del panel](../e2e/browser-loopback.spec.ts), dos procesos Chromium y la API local permiten comparar las coordenadas del resaltado con un rango del documento de prueba. Las páginas públicas, la autenticación, Docker, la pantalla remota, los modelos y la memoria usan sustitutos locales. No certifica el comportamiento de un escritorio X11 real.
- Los casos `live panel reader` de esa misma prueba conectan el lector y la vista interactiva a Express por loopback. Una búsqueda filtrada devuelve solo el sitio solicitado. Al pulsar **Interactivo**, el navegador espera una nueva consulta. Después de abrir otra página desde el lector, la prueba verifica que se pueda buscar en la pestaña nueva y que el resaltado aparezca sobre la imagen de Chromium al tamaño confirmado. Vuelve a la primera pestaña y abre de nuevo la segunda desde el lector. Se cuentan las páginas de Chromium, visitas, lecturas y solicitudes de navegación y sesión. También se comprueba que el borrador siga intacto y que no se haya iniciado una tarea ni escrito en memoria. La pantalla remota de prueba usa fotogramas capturados a petición, sin transmisión continua.

## Catálogo y selección de herramientas

[Las pruebas del catálogo](../backend/tests/agent-skill-visibility.test.js) comparan la lista, la búsqueda, las categorías, la recomendación y las herramientas disponibles en el contexto del modelo. Las rutas reciben identidades ficticias de Express, sin autenticación real. El catálogo considera `FREE` como cuenta autenticada, `PRO` y `PRO_MAX` como cuenta de pago y `ENTERPRISE` como empresa. Un plan desconocido no da permisos superiores. Los parámetros de búsqueda no determinan el plan. Este filtro de visibilidad es independiente de las cuotas, los cobros y los permisos que debe comprobar cada herramienta al ejecutarse.

## Selección de texto y orden de operaciones en Coding

Ejecuta `node scripts/workspace-qa/check.cjs backend tests/codex-scheduler-edits.test.js tests/codex-e2e-flow.test.js tests/sandbox-session-edits.test.js`.

- [El recorrido de Coding](../backend/tests/codex-e2e-flow.test.js) usa Git y archivos reales en una carpeta temporal. Simula el proveedor, Prisma y la cola. Una regla del proyecto redirige una edición, se demora la escritura y se comprueba que la lectura siguiente y el punto de control contienen la segunda línea modificada. También hay un recorrido de restauración.
- [El planificador](../backend/tests/codex-scheduler-edits.test.js) compara las rutas ya transformadas. Conserva en serie los parches, los accesos a una misma ruta y los que involucran un directorio y sus hijos. La normalización sirve para decidir el orden y conserva la ruta que recibe el ejecutor.
- [Las sesiones de texto](../backend/tests/sandbox-session-edits.test.js) usan archivos temporales del servidor y el registro real de herramientas. Comprueban recuperación tras un fallo de guardado simulado, caducidad, titular y dos lecturas de la misma versión. Las herramientas opcionales `sandbox_*` requieren que el servidor vincule la sesión al turno del titular. El editor de texto exige una lectura completa en el turno para sobrescribir o parchear, con un máximo de 512 000 bytes por lectura. El límite de 100 000 apariciones se aplica a los reemplazos literales. La comprobación de versión y el cambio de nombre local no constituyen un bloqueo distribuido entre procesos.

### Preguntas sobre una selección de código

- [Casos puros](../tests/lib/coding-quote.test.ts) para columnas de Monaco, fin de línea, apariciones, límites, exclusiones y mensajes anidados.
- Ejecuta `node scripts/workspace-qa/check.cjs ui coding-quote.spec.ts` después de `build`. [Chromium](../e2e/coding-quote.spec.ts) selecciona en Monaco, comprueba la revisión y el texto enviado, cambia de chat y vuelve a leer el archivo de Git en disco. El chat, el proveedor y la identificación del proyecto usan respuestas programadas.
- Ejecuta `node scripts/workspace-qa/check.cjs backend tests/coding-quote-http.test.js`. [La ruta Express](../backend/tests/coding-quote-http.test.js) comprueba el vínculo y rechaza entradas mixtas. El proveedor ficticio recibe una instrucción de revisión y el mensaje literal. Se excluyen historial, archivos anteriores, activación de herramientas y memoria. El almacenamiento está simulado. Los contadores de cuota y uso miden llamadas. Si se retira el vínculo después de comprobar la cuota, se corta la entrega al proveedor. La prueba no demuestra un reembolso.
- [El recorrido del navegador con permisos](../e2e/coding-permissions.spec.ts) añade el caso `review`. Abre el archivo temporal en Monaco, envía una pregunta a Express, contrasta la actividad y vuelve a cargar la conversación desde el servidor. Comprueba una generación, un par de mensajes y cero mutaciones de archivos. Las rutas de archivos, generación e historial son reales. Se simulan identidad, proveedor y base de datos.
- La prueba de preguntas de [`turns`](../scripts/workspace-qa/agent-turn-cluster.cjs) utiliza dos procesos de Express, PrismaPg, PostgreSQL y Redis privados. Mantiene la respuesta ficticia en espera, contrasta un reenvío y un cambio de contenido, termina el primer proceso y comprueba el par de mensajes, su marca y la ausencia de acciones. La cuenta, el vínculo con el proyecto y la inferencia son ficticios. Este caso no usa Chromium.

### Preguntas sobre pasajes elegidos en el lector

- Ejecuta `node scripts/workspace-qa/check.cjs unit` para [selección literal](../tests/lib/reader-excerpts.test.ts), [envíos simultáneos, navegación y cambios de sesión](../tests/lib/send-reading-question.test.ts), [referencias](../tests/lib/citation-review.test.ts) y vínculos con solicitudes de documentos. Las marcas visibles se contrastan por identificador de turno y de pasaje. El emparejamiento no verifica la veracidad de la respuesta.
- Ejecuta `node scripts/workspace-qa/check.cjs backend tests/reader-quote-http.test.js tests/coding-quote-http.test.js`. [La ruta de generación](../backend/tests/reader-quote-http.test.js) debe rechazar entradas mixtas, comprobar la propiedad del chat antes de responder, excluir las herramientas y procesar una sola vez el mismo envío. La identidad, Prisma y el proveedor se simulan en esta prueba.
- Después de `build`, ejecuta `node scripts/workspace-qa/check.cjs ui reader-excerpts.spec.ts generate-http.spec.ts`. [Chromium](../e2e/reader-excerpts.spec.ts) llama por HTTP local al lector y a la ruta Express de generación. Deben viajar solo el pasaje seleccionado y la pregunta. Revisa las advertencias por referencias ausentes o desconocidas y el historial al recargar. La autenticación, el resultado web, el almacenamiento y el modelo son ficticios. Este recorrido no mide calidad de un proveedor real.

- En `node scripts/workspace-qa/check.cjs turns`, [dos procesos de Express](../scripts/workspace-qa/agent-turn-cluster.cjs) comparten PostgreSQL y Redis aislados. Una respuesta del proveedor ficticio queda pendiente. Otro proceso rechaza el mismo turno activo y la reutilización de la clave con otro contenido o sin aislamiento. Después de completar la respuesta y cerrar al primer proceso, el segundo recupera lo guardado. Se cuentan los mensajes en la base y las llamadas al proveedor, las lecturas y los contadores de cuota simulados.

### Contenido revisado y confirmación de Coding

`GET /projects/:id/changes` puede incluir `revision` si el manifiesto completo es verificable. El servidor conserva la vista de lectura de clientes anteriores. `POST /projects/:id/github/publish-workspace` prepara el plan sin mutar y devuelve 428 si hay cambios que requieren confirmación. Con cuenta válida, el cliente debe devolver tanto la revisión como el comprobante `approval` con `confirm:true`. Faltarlos obliga a renovar el plan. Una variación de base, destino, cuenta, texto de la propuesta, contenido binario, modo o archivos invalida la revisión con 409. El plazo es diez minutos. El comprobante fija la versión y los parámetros. La autorización y la propiedad se verifican en cada petición.

`tests/codex-workspace-integrity.test.js` y `tests/codex-workspace-changes-route.test.js` comprueban los bytes de archivos, cambios de proyecto durante la preparación, diferencias truncadas y reintentos. `codex-workspace-review-postgres.cjs` usa dos clientes de PostgreSQL y dos instancias del enrutador en el mismo proceso. Con la misma confirmación exige una preparación, una creación simulada de rama y una de solicitud, respuestas 201 y 409 y rechazo del reintento. Los archivos del entorno de ejecución y el transporte remoto son dobles. No demuestra idempotencia global ante pérdida de la rama, reinicio de varios servicios ni fallos de un proveedor real.

En `e2e/coding-review.spec.ts`, Chromium usa el panel de Cambios en Next. Las peticiones de diferencias y plan se encaminan por IPC a Express con Supertest. El objetivo es comprobar la confirmación explícita, el rechazo de una revisión obsoleta y que se pueda volver a leer. Se simulan los repositorios, la sesión y los efectos externos. La prueba de PostgreSQL anterior se ejecuta por separado.

### Reemplazos revisados en Coding

[La prueba del editor](../tests/components/agentes-coding-ide-shell-refresh.test.tsx) abre la búsqueda mientras está montada la recuperación de borradores del mismo usuario, chat y proyecto. Pulsar Escape debe retirar el diálogo y devolver la interacción sin escribir. El editor de código y la API están simulados en ese caso.

[La prueba del plan](../tests/lib/editor-replace.test.ts) verifica las posiciones UTF-16 sobre la versión completa, los límites de palabras, la firma de versión, las lecturas parciales, las rutas protegidas y la recuperación de borradores. Se rechazan las posiciones duplicadas y los textos de contexto incompatibles. La aplicación y el deshacer comprueban la cuenta, el chat, el proyecto y el texto local.

[El recorrido de Chromium](../e2e/coding-replace.spec.ts) usa el editor Monaco, la ruta Express y el sistema de archivos de un proyecto Git temporal. Cuenta las escrituras y coteja los archivos antes y después de revisar, deshacer y guardar individualmente. Incluye una modificación externa entre revisión y confirmación, y una pausa en la última respuesta para poder cancelar. La identidad y la persistencia de proyectos de este recorrido son simuladas. El guardado se comprueba por archivo. Un cambio posterior en otro archivo puede exigir una nueva comparación. Los guardados de varios archivos carecen de transacción común.

[El recorrido con PostgreSQL](../scripts/workspace-qa/coding-browser.spec.cjs) cambia la propiedad del proyecto ficticio tras mostrar la comparación de dos archivos. La siguiente lectura del servidor devuelve 404, no se crean pestañas para ese grupo, se cuentan cero PUT, se verifica que el proyecto de prueba conserva los dos archivos y se cuentan cero ejecuciones en la base. Se usan dos servidores locales y una identidad de prueba.

La prueba `e2e/coding-save-return.spec.ts` retiene la escritura de un archivo local, cambia de chat y vuelve al archivo con una edición deshecha. Cuenta los intentos antes de pasar el primer PUT a Express, comprueba el contenido del disco y conserva el borrador para comparar tras el acuse. El indicador de escritura pendiente vive en memoria en la pestaña actual. Una recarga completa o dos pestañas independientes necesitan una comprobación de la versión del servidor.

### Interrupción al confirmar un proyecto de Coding

La [lectura del proyecto](../tests/lib/coding-binding-interruption.test.tsx) recibe cabeceras HTTP 200 y pierde el cuerpo durante el procesamiento de JSON. Se distingue el fallo de transporte de las respuestas sin permiso, sin proyecto o con datos contradictorios. El [panel con editor de prueba](../tests/components/coding-project-pause.test.tsx) comprueba botones, atajos, cambios de cuenta y confirmaciones tardías.

El [recorrido de Chromium](../e2e/chat-code-workspace.spec.ts) abre Monaco y hace fallar con HTTP 503 la comprobación posterior a la apertura. Comprueba que el borrador se puede editar y que ni el botón ni el atajo guardan cambios mientras falta la confirmación. Tras recuperarla, requiere una sola escritura con el contenido final. El servidor de proyectos de esta prueba es simulado.

### Borradores y parches locales de Coding

- [Las pruebas de contenido](../tests/lib/coding-draft-patch.test.ts) verifican la huella de cada original y excluyen texto protegido aunque esté fuera de los cambios visibles. [El control con Git](../tests/fixtures/verify-draft-patch.ts) ejecuta `git apply --check`, aplica, comprueba la vuelta y revierte dentro de un repositorio temporal con archivos ficticios. Compara bytes, incluidos BOM, CRLF, caracteres multibyte y salto de línea final.
- [Las pruebas de la vista](../tests/components/coding-draft-changes.test.tsx) simulan verificaciones que terminan en orden inverso, cambio de ámbito, descargas fallidas y paginación. Se pueden repetir ambos grupos con `node_modules/.bin/vitest run tests/lib/coding-draft-patch.test.ts tests/components/coding-draft-changes.test.tsx`.
- Tras `build`, `node scripts/workspace-qa/check.cjs ui coding-draft-patch.spec.ts` usa [Chromium y Monaco](../e2e/coding-draft-patch.spec.ts), Express y archivos temporales. Descarga el conjunto y un archivo elegido, los valida con Git y comprueba que los originales del proyecto sigan iguales. La sesión, la cuenta y el chat se simulan. No se publica en GitHub. Las huellas son por archivo y no acreditan la identidad de un commit remoto.

- [La reimportación](../tests/lib/coding-draft-import.test.ts) coteja la descarga con la versión íntegra de cada archivo y comprueba la reconstrucción exacta, también para líneas repetidas, BOM, CRLF, archivos vacíos y texto sin salto final. Comprueba 128 ejemplos reproducibles, el borde de 25.000 líneas y el límite de pestañas. [La ventana](../tests/components/coding-draft-import.test.tsx) descarta respuestas tardías al cambiar cuenta, proyecto o ámbito.
- Ejecuta `node scripts/workspace-qa/check.cjs ui coding-draft-import.spec.ts coding-draft-patch.spec.ts`. [La prueba de vuelta](../e2e/coding-draft-import.spec.ts) abre la descarga en otra pestaña de Chromium. Lee originales desde Express antes de revisar y antes de preparar, verifica los bytes de ambos archivos tras deshacer, altera un original entre ambas lecturas y cuenta los PUT. Una ruta protegida se rechaza antes de leer. El único guardado del caso con selección parcial debe afectar únicamente al archivo marcado. La identidad y el chat se simulan.

[Recuperación de borradores](../tests/components/coding-draft-recovery.test.tsx) comprueba el acceso al proyecto, el vencimiento y la lectura por páginas. En `coding-ui`, [los casos del navegador](../scripts/workspace-qa/coding-browser.spec.cjs) separan la edición manual de un archivo movido y la consulta de 66 copias preparadas en el almacenamiento local. Exigen cero escrituras al recuperar un archivo que ya no está y una nueva comprobación de permisos al consultar una ruta. Los borradores de la prueba paginada son sintéticos.

### Concurrencia del editor con PostgreSQL y Git

Ejecuta `node scripts/workspace-qa/check.cjs coding-ui` después de `build`, con Chromium y los requisitos de PostgreSQL de esta guía. [La prueba](../scripts/workspace-qa/coding-browser.spec.cjs) levanta instancias breves de PostgreSQL por socket Unix, dos servidores Express y un repositorio Git temporal. [La preparación](../scripts/workspace-qa/coding-tables.cjs) aplica la migración inicial de Codex sobre usuarios ficticios y las columnas que requieren los proyectos y las tareas. Esta cobertura deja fuera las demás migraciones y las relaciones de otras funciones del producto.

- En dos pestañas del mismo proyecto, la prueba simula `QuotaExceededError` al guardar el borrador en una de ellas. Comprueba en Monaco dos textos distintos al pasar de Coding al chat y volver. Para comprobar la advertencia de salida se emite un evento cancelable `beforeunload`. El descarte del editor usa los dos resultados del diálogo de Chromium. No hay solicitudes PUT, ejecuciones nuevas ni cambios en el archivo. Cerrar la pestaña puede perder el borrador temporal.
- Dos solicitudes con la misma revisión compiten. Una escribe y la otra recibe un conflicto. En Chromium, dos pestañas comparan cambios y confirman los bytes mediante una lectura desde el otro proceso. La búsqueda en el proyecto usa Git y el ejecutor de búsqueda.
- Se observa una espera real en `pg_locks` antes de encolar una tarea, archivar el proyecto o cambiar su propietario. El servidor comprueba de nuevo el acceso dentro de la transacción. También se cuentan las filas y los intentos de envío a una cola simulada al crear un plan.
- Dos llamadas concurrentes en un mismo proceso intentan tomar una tarea anterior a una transferencia. Se cuenta el cambio de estado en PostgreSQL y se comprueba que las herramientas simuladas permanecen inactivas.
- Se simulan la cuenta, el chat, la comunicación con el contenedor y las integraciones externas. El archivo se guarda mediante el ayudante real en disco. El bloqueo ordena las operaciones y la revisión protege el guardado. Un corte entre la escritura y la respuesta HTTP requiere volver a leer el archivo. No hay una transacción atómica común a PostgreSQL y el sistema de archivos.

### Historial de entregas y restauración binaria

- El [índice de ediciones directas](../backend/src/services/document-editing/index-delivery.js) lee las entregas de la respuesta confirmada. La versión del archivo y la copia actual del chat tienen ciclos distintos. Si falla el índice, no se vuelve a ejecutar el editor. [Word](../scripts/workspace-qa/word-review-postgres.cjs) y [PDF](../scripts/workspace-qa/editor-turn-cluster.cjs) contrastan los mensajes, los archivos y las filas de versiones con clientes locales independientes.
- [El bloqueo de versiones](../backend/src/services/document-editing/version-lock.js) ordena las lecturas del archivo, proyecto y chat dentro de la transacción que guarda el cambio. Los [guardados de texto](../scripts/workspace-qa/file-text-versions-postgres.cjs) sin chat se prueban con un proyecto activo. Si se envía un chat, debe pertenecer a la cuenta y al mismo proyecto. La comprobación con PostgreSQL incluye otro proyecto de la misma cuenta y el archivado del proyecto original.
- [La prueba de edición desde el agente](../scripts/workspace-qa/agent-edit-postgres.cjs) genera dos DOCX del mismo nombre con contenido distinto, contrasta sus identificadores y comprueba un cambio de proyecto en curso. Se guarda la respuesta de forma explícita y se lee la conversación mediante otro cliente. El modelo y la ejecución de código están simulados. El guion no ejecuta todo el controlador de generación.
- La [restauración](../backend/src/services/document-editing/binary-restore.js) comprueba el archivo, los metadatos de edición y el origen. El cliente actual envía una clave por acción y la última versión observada. La [prueba de concurrencia](../scripts/workspace-qa/file-restore-postgres.cjs) usa dos aplicaciones y PostgreSQL. Incluye claves iguales y distintas, cambios de ámbito, confirmación perdida tras la escritura y nuevas lecturas. Los clientes antiguos sin clave carecen de deduplicación entre solicitudes.
- El [recorrido en Chromium](../e2e/file-version-history.spec.ts) forma parte de `node scripts/workspace-qa/check.cjs text-ui`. Usa una conversación y una identidad ficticias. El adaptador local conecta el historial a las rutas de Express y a PostgreSQL. Corta la respuesta tras el 201 y comprueba los métodos de red, el recibo de lectura, la tercera fila, la identidad de las dos anteriores y el foco al cerrar. En escritorio, abre la primera versión en Studio y descarga la copia local. La ruta de vista previa del archivo sirve los bytes de prueba y simula un conversor no disponible. Tras comprobar el título común y el párrafo de la primera versión, modifica únicamente el párrafo. En el DOCX descargado verifica el título y contrasta el encabezado, el pie de página y la imagen con los bytes de la versión elegida. Vuelve a comprobar la base de datos.
- [Las pruebas del diálogo](../tests/components/file-version-history.test.tsx) sustituyen el cliente de API para variar las respuestas. Incluyen recibos incompletos, confirmación tardía y cambios de chat. El recuento en ese nivel corresponde a llamadas al cliente.

### Versiones de texto y recibos de guardado

- [Versiones en PostgreSQL](../scripts/workspace-qa/file-text-versions-postgres.cjs) comprueba la transacción de creación, el alcance por dueño y archivo, el recibo, carreras entre escritores, cambios de revisión y fallos parciales. Las escrituras del cliente se identifican por solicitud. En caso de confirmación incierta se consulta la versión mediante GET.
- El grupo [`text-ui`](../e2e/document-editor.spec.ts) usa Chromium, Next y un [adaptador de prueba](../e2e/helpers/text-versions.ts) con Express y PostgreSQL locales. La sesión y el adjunto inicial son ficticios. Reabre el DOCX exportado como paquete ZIP, verifica el texto y el Markdown, pierde o sustituye una confirmación y enfrenta una escritura de otra pestaña. La batería `ui` usa para esa misma prueba una API simulada e incluye el caso de un archivo local con igual nombre.
- La interfaz limita el cuerpo JSON a 1 MiB y el editor local tiene un límite propio. La operación del servidor también valida por separado el texto. El historial enumera las 30 versiones de texto recientes. La interfaz exige la revisión elegida y el contenido confirmado para dar el guardado por comprobado.

## Entregar la versión revisada

El [verificador](../backend/src/services/agent-runner/verify.js) y la lista de descargas reconstruyen la misma secuencia de versiones. Una corrección de A a B retira A, una copia idéntica se descarta y una escritura posterior en A abre otra revisión. Los archivos independientes conservan sus propias comprobaciones. Si el renderizador falta o la revisión falla tres veces, el resultado final indica que la entrega quedó pendiente.

- [Pruebas de decisiones y mensajes](../backend/tests/agent-runner-output-versions.test.js) con respuestas simuladas. Cubren revisiones fallidas, borrado y reutilización de nombres, copias repetidas, aprobaciones previas y presentaciones.
- [Pruebas con archivos temporales](../backend/tests/agent-runner-revision-local.test.js) activadas con `SIRA_TEST_LIBREOFFICE=1`. Requieren Python con python-docx, lxml y Pillow, LibreOffice y Poppler. El cliente del modelo sigue una secuencia fija. El motor edita dos párrafos iguales, rechaza el año incorrecto, vuelve a renderizar y comprueba los textos de ambas versiones y los bytes del original. Otro caso guarda el documento y luego provoca un error en Python. El agente tiene que abrir y verificar esa nueva versión antes de entregarla.
- Para evitar que se acepte una lectura antigua cuando cambian los bytes con idéntico tamaño y fecha, la [instantánea](../backend/src/services/agent-runner/tools.office.js) calcula SHA-256 hasta un presupuesto conjunto de 96 MiB por recorrido. Para archivos fuera de ese presupuesto compara identificador, tamaño, fecha de modificación y fecha de cambio de metadatos. El entorno local de estas pruebas no acredita aislamiento de contenedor, análisis por visión ni calidad de las decisiones de un modelo real.

### Recibo de archivos y cortes de conexión

El [compositor](../lib/composer/upload-receipts.ts) identifica cada lote multipart asíncrono antes de transmitirlo. La [ruta de archivos](../backend/src/routes/files.js) admite el indicador `uploadReceipt=1` y la cabecera `Idempotency-Key`. El [recibo](../backend/src/services/upload-receipt.js) vincula cuenta, sesión o identidad de API, chat persistente cuando existe, orden y contenido del lote. Se usa una reserva atómica sobre el volumen privado compartido. El lote puede contener resultados distintos por parte. Un fallo del registro de una parte conserva su posición y el nombre de la selección local en el cliente.

Ante un resultado incierto, `GET /api/files/upload/receipt` consulta el recibo con la misma clave. El servidor responde con 200 si hay resultado, 202 si sigue en curso, 404 si no hay recibo accesible, 409 si ya no se puede conciliar o 503 si falla la comprobación. El cliente consulta automáticamente una vez ante un fallo de transporte y ofrece una consulta manual. La espera activa del servidor es de 15 minutos. Un recibo pendiente demasiado antiguo deja de ofrecerse como trabajo en curso. La retención es de 24 horas con limpieza periódica. La clave del navegador solo vive durante la visita. Quitar un adjunto no borra una copia que ya haya llegado al servidor.

- [Pruebas de transporte](../tests/lib/upload-receipt-request.test.ts) y [de callbacks](../tests/components/composer-upload-visit.test.tsx) usan dobles de red. Las [pruebas de Chromium](../e2e/workspace-upload-receipt.spec.ts) con API simulada ejercitan la pérdida de confirmación, una respuesta desordenada, el cambio de chat, un rechazo parcial y quitar un archivo durante la consulta.
- [La prueba de PostgreSQL](../scripts/workspace-qa/upload-receipt-postgres.cjs) usa dos aplicaciones Express en un proceso con clientes independientes de Prisma, SQL y volumen temporal. Comprueba una consulta y un POST concurrentes, corte de conexión, error después del INSERT, rechazo parcial y cambios en la disponibilidad del archivo o del chat.
- [El grupo `receipt-ui`](../scripts/workspace-qa/upload-receipt-browser.spec.cjs) usa la interfaz compilada, Chromium, dos servidores Express locales, Multer y PostgreSQL. Interrumpe la conexión antes de insertar o después del guardado. Comprueba los métodos HTTP, una fila, los bytes y una sola solicitud de transcripción. El usuario, el resto de los servicios de la cuenta y la cola de transcripción son ficticios. La prueba no transcribe audio.
- El [pegado en Chromium](../e2e/workspace-paste-literal.spec.ts) compara un evento sintético y la parte del archivo en la solicitud. Deja fuera los cambios que pueda introducir el portapapeles del sistema operativo.

El acuerdo requiere el mismo almacenamiento privado para todos los productores. No ofrece recuperación tras perder el volumen, la visita o la sesión. Tampoco cubre la carga por fragmentos, una solicitud antigua sin recibo, la finalización del procesamiento, ni la entrega exactamente una vez por parte de un proveedor.

### Transporte de archivos grandes

La [prueba HTTP del intermediario](../scripts/workspace-qa/upload-next-contract.cjs) del grupo `harness` usa funciones de Next, el middleware y la regla de reescritura instalados, con un receptor local. Compara bytes con el camino directo. Dos controles negativos generan deliberadamente avisos al superar el tamaño de clonación de 10 MiB en Next 15.5.28. El receptor de prueba identifica los cuerpos truncados. Su estado de error no predice la respuesta de un servidor real.

El [planificador](../lib/composer/chunked-upload.ts) limita las partes nuevas a 8 MiB y el [agrupador](../lib/composer/upload-batching.ts) limita la suma de archivos de cada envío multipart a 8 MiB y 50 elementos. Deja margen para nombres, límites de partes y metadatos. Los valores públicos de umbral o tamaño pueden reducir el tamaño efectivo. La política de archivos y el editor siguen aplicando sus propios topes.

La reanudación conserva la disposición original del archivo en el [servidor](../backend/src/services/chunked-upload-store.js). Si un índice antiguo requiere una transferencia mayor, el [cliente](../lib/composer/resumable-upload.ts) comprueba `partSize` y `receivedParts` en el GET de esa sesión. Cada PUT con `?part=N` escribe un tramo dentro del mismo índice. La numeración empieza en cero. Solo un acuse de índice completo o su estado confirmado permite avanzar al cierre. Ante un recibo contradictorio o un servidor incompatible se pausa la operación. Se conservan las rutas originales para los clientes que envían el índice íntegro. Un cliente antiguo puede seguir excediendo el límite del intermediario.

El [recorrido de Chromium con la aplicación compilada](../scripts/workspace-qa/upload-proxy-browser.spec.cjs) usa el grupo `receipt-ui`. Exige la regla local predeterminada para `/api` y acceso exclusivo al puerto 5050 de la interfaz de bucle local. La prueba comprueba el destino, reserva el puerto antes de enviar archivos y no reutiliza un servicio existente. Envía grabaciones sintéticas por Next y Express, verifica sus huellas SHA-256 y cuenta las filas SQL y los despachos de transcripción simulados. Para una sesión antigua, prepara un índice completo y corta la primera respuesta de una parte del otro índice. En el control negativo cambia un único byte de ese índice ya recibido, sin cambiar el nombre, el tamaño ni la fecha. Se exige una sesión nueva, la huella del archivo seleccionado, una sola petición de procesamiento y la conservación de la sesión anterior.

La [identidad local de reanudación](../lib/composer/upload-identity.ts) v2 incluye las huellas SHA-256 de todos los bloques de 8 MiB, los datos de la selección, la ruta relativa disponible, el titular, el espacio, el proyecto y el chat. Se almacena una clave opaca junto al identificador y las dimensiones de la subida. Los recibos antiguos pueden contener el nombre. Hay espacio para 20 registros y se ignoran los de más de 47 horas. El servidor usa por defecto 48 horas para descartar sesiones inactivas y una hora para conservar metadatos del cierre. Son plazos de recuperación distintos.

En la recuperación entre visitas, el GET del titular con `?verifyContent=1` aporta las huellas de los tramos ya escritos. El cierre mediante `/complete-verified` coteja de nuevo el contenido completo bajo el bloqueo de esa sesión. Los [controles del cliente](../tests/lib/upload-identity.test.ts) rechazan pruebas incompletas, acuses sin verificar y colisiones de claves. La comprobación requiere leer el archivo. Si el servidor ya no dispone de los bytes locales, un intermediario cierra la conexión o se mezclan versiones incompatibles, el cliente puede quedar en pausa. Los escritores deben compartir proceso y volumen. El bloqueo local no arbitra entre réplicas.

Los [controles de caducidad](../scripts/workspace-qa/upload-expiry.cjs) del grupo `harness` usan reloj virtual, archivos locales, el motor del cliente y el almacén real. El transporte, el almacenamiento del navegador y las filas de la base están simulados. La confirmación de bytes nuevos prolonga la referencia local v2. Un GET sin avance no la renueva. Antes de pedir el cierre se registra que falta su confirmación. Un 404 con cierre pendiente o recibo antiguo de resultado desconocido exige una decisión expresa. Los registros ya eliminados por antigüedad, cuota o borrado local no ofrecen esta protección.

La exclusión durante la transferencia impide que dos selecciones solapadas consuman la misma referencia v2. Se solicita Web Locks sin esperar. En su ausencia solo se protegen operaciones de la misma instancia del módulo. Un recibo antiguo compartido por varios destinos requiere además su propia reserva. Perfiles distintos, navegadores diferentes e inicios posteriores a la liberación no comparten la reserva. En verificaciones largas, un servidor compatible puede emitir HTTP 102 para mantener activo el intermediario sin adelantar el resultado del cierre.

La [creación de proyectos](../scripts/workspace-qa/project-create-postgres.cjs) comprueba dos instancias HTTP y PostgreSQL. Cada nueva acción del cliente genera una clave. Si la conexión se corta y el navegador repite el mismo POST, la clave y el titular identifican una sola fila. Para devolver de nuevo el proyecto se revisan los datos de creación, la visibilidad, el acceso y las fechas. Una edición, un borrado lógico o datos incompatibles pueden dar conflicto. Los clientes sin clave siguen funcionando. Una nueva acción explícita, otra clave o la purga física del registro quedan fuera de esa protección.

Los [casos de progreso de los adjuntos](../e2e/workspace-upload-progress.spec.ts) usan Chromium y respuestas HTTP simuladas. Detienen una lectura local antes del primer envío y distinguen la comprobación del contenido anterior, la confirmación y el estado listo.

El [recorrido de Proyectos](../scripts/workspace-qa/project-upload-browser.spec.cjs) usa Chromium, un receptor Express local y PostgreSQL con archivos de prueba. Compara las huellas de tres archivos de 6, 5 y 9 MiB, registra por separado peticiones de interfaz, llegadas a Express y filas de asociación, y simula dos momentos de corte. La identidad, el resto de la cuenta y el procesamiento en cola son ficticios.

En [Proyectos](../lib/projects-service.ts), se espera la confirmación de cada asociación antes de contarla. El cambio de destino interrumpe el resto del trabajo. Las cargas de Proyectos no usan referencias locales entre visitas. En el envío multipart de Proyectos se genera una clave por grupo que acompaña la solicitud aunque el navegador repita la transmisión. Ante una respuesta perdida se consulta el recibo por GET en la sesión original. Solo se asocian resultados válidos. La recepción, la asociación y la extracción de texto son operaciones distintas. No hay una transacción que deshaga archivos recibidos si falla la asociación.

La [suite del almacén](../backend/tests/chunked-upload-store.test.js) y la [de la ruta](../backend/tests/files-chunked-upload-route.test.js) incluyen reordenación, duplicados y confirmación parcial. La exclusión mutua por sesión es local al proceso. Las escrituras de una misma subida por partes requieren el mismo servidor activo y un volumen persistente. No se comprueba coordinación simultánea entre procesos para estas escrituras. Esto es distinto de la reserva atómica del recibo multipart.

### Adjuntos listos antes del envío

El [control del cuadro de mensaje](../lib/chat/composer-files.ts) decide si faltan archivos, si hubo un error o si aún se están subiendo o leyendo. Se usa en la acción principal, el envío en cola y el teclado. La [prueba de PDF en Chromium](../e2e/document-edit-recovery.spec.ts) retiene las consultas de progreso, pulsa Enter con el documento pendiente y exige que el borrador siga ahí y que no haya ningún POST de edición. Al liberar las consultas espera un clic explícito antes de contar un único lanzamiento. El usuario, los datos y la cuota son de prueba. Los [casos de controles](../tests/components/composer-followup-action.test.tsx) comprueban que se pueda detener el trabajo anterior.

### Portadas breves y anexos escaneados

[PDF con texto breve](../backend/tests/pdf-short-text.test.js) usa Poppler y PDF.js locales. Los dos lectores deben coincidir y la página solo puede contener instrucciones simples de texto para omitir el OCR de un título corto. Una página con una imagen, nota, dibujo o texto dudoso conserva su evaluación de OCR. El lector descarta únicamente el campo vacío que añade el último salto de página de Poppler. Un anexo escaneado al final sigue contando como página.

La comprobación adicional se limita a 2 MiB, 32 páginas y ocho títulos candidatos. Hay dos plazas por proceso y un plazo de 3,2 segundos para cada comprobación. Si faltan recursos, se usa la decisión de OCR previa. En la prueba mixta la extracción de texto es real y el OCR de la foto usa un doble para comprobar qué página se solicita y cómo se integra. Esto no certifica la precisión del OCR, la presencia de datos de idiomas ni la disponibilidad de proveedores externos.

### Reemplazo por aparición en la copia local

- [El motor](../tests/lib/document-replacements.test.ts) mantiene el orden de presentación y las posiciones del texto revisado. Se comprueban Unicode, eliminación, expansión, cadenas literales, exclusiones, fuentes cambiadas, deshacer y rehacer.
- [Las pruebas de estilo](../tests/lib/document-occurrence-styles.test.ts) borran una de dos palabras iguales. Al borrar la primera debe quedar la cursiva y al borrar la segunda debe quedar la negrita. Se revisan el XML, el original, las cadenas compartidas y locales de Excel, la copia de una diapositiva, el historial y las posiciones caducadas. El caso de texto enriquecido requiere openpyxl 3.1 o posterior para la lectura independiente.
- [Las pruebas de anclaje](../tests/lib/document-replacement-anchors.test.ts) abren y guardan DOCX con un comentario, una nota nueva, una nota original o negrita entre dos sustituciones. Una edición que intersecta la referencia se bloquea. El mapa de posiciones solo se usa para la misma operación y el mismo contenido comprobado.
- [El recorrido en Chromium](../e2e/document-replacements.spec.ts) comprueba el filtro **Cambios**, cancelar, selección con teclado, paginación en móvil, archivos originales y copias, y la ausencia de envíos al chat. Con `SIRA_TEST_LIBREOFFICE=1`, [el lector independiente](../scripts/workspace-qa/check-replacements.py) usa python-docx, python-pptx y openpyxl para contrastar las tres versiones. Las comprobaciones de OOXML revisan la posición de la referencia y el tramo en negrita.

### Diseñar un PDF rellenable

- [Las pruebas del diseñador](../tests/lib/document-studio-form.test.ts) validan orden, preguntas repetidas, paginación, campos obligatorios, límites y caracteres admitidos. Comparan el ajuste de línea con pdf-lib y vuelven a abrir respuestas con varias representaciones visuales por campo. El salto de línea automático solo se aplica a la apariencia.
- Tras `build`, ejecuta `SIRA_TEST_PDF=1 node scripts/workspace-qa/check.cjs ui document-forms.spec.ts document-choices.spec.ts`. [Chromium](../e2e/document-forms.spec.ts) crea un formulario en tres anchos, descarga la plantilla, prueba la copia, bloquea una respuesta que no cabe y vuelve al diseño. El caso de texto inicial comprueba el cambio de formato y el descarte de campos.
- Con Python, pypdf y PyMuPDF en el entorno, el [lector independiente](../scripts/workspace-qa/check-built-form.py) compara los valores de seis campos, las posiciones de las marcas y la imagen sin anotaciones. Comprueba que el principio, las 26 repeticiones y el final de una respuesta de 656 caracteres estén dentro del recuadro. Edita un campo en otra copia para volver a importarla. Sin la variable de PDF se omite esa parte externa. Los servicios de chat y almacenamiento se simulan. Esto no certifica otras aplicaciones de escritorio ni envíos de formularios.

### Campos de un formulario PDF

- [Las pruebas del formato](../tests/lib/document-studio-pdf.test.ts) verifican las etiquetas y los códigos de exportación, la selección múltiple, los cambios de página, el historial, el rechazo de estados inválidos y la protección del archivo fuente.
- Tras `build`, `SIRA_TEST_PDF=1 node scripts/workspace-qa/check.cjs ui document-choices.spec.ts` requiere Python, PyMuPDF, pypdf, ReportLab y Poppler. [Chromium](../e2e/document-choices.spec.ts) edita copias en memoria y vuelve a abrir las descargas. [Un lector independiente](../scripts/workspace-qa/check-pdf-choices.py) comprueba valores, marcas renderizadas, fondo y orden numérico. [El segundo generador](../scripts/workspace-qa/pdf-form-interop.py) diferencia las etiquetas de los códigos del formulario. Sin esa variable solo se usa pdf-lib para la lectura del formato y se omite el caso de ReportLab.

### Búsqueda local en la copia de un PDF

El [lector](../lib/documents/pdf-find-reader.ts) procesa las páginas incluidas en orden. Coteja la referencia, el recorte y el giro del PDF, y lee fragmentos de texto de PDF.js. El límite del índice es de 500.000 unidades UTF-16 y 30.000 fragmentos. Una consulta admite 160 unidades y muestra hasta 500 coincidencias sin solapamiento. Una [coincidencia parcial](../lib/documents/pdf-find.ts) requiere medidas de glifos con anchos compatibles para ofrecer el botón de resaltado. Los casos no cubiertos incluyen texto de derecha a izquierda, vertical, partido entre líneas, oculto dentro de una imagen y capas de OCR desplazadas.

Los [casos de lectura](../tests/lib/document-studio-pdf-reader.test.ts) incluyen un PDF real recortado y girado, además de dobles de flujo para los límites y la cancelación. La [prueba de Chromium](../e2e/document-pdf-find.spec.ts) compara ubicaciones en la misma línea, quita una página, gira otra y guarda una anotación. Con `SIRA_TEST_PDF=1`, [PyMuPDF](../scripts/workspace-qa/check-pdf-find.py) exige que el texto permanezca y que la segunda aparición esté marcada. Las vistas del editor se prueban con datos artificiales y sesiones simuladas.

### Resaltados de PDF con comentarios

Tras compilar, `SIRA_TEST_PDF=1 node scripts/workspace-qa/check.cjs ui document-highlights.spec.ts` requiere Python y PyMuPDF para la verificación independiente. [Chromium](../e2e/document-highlights.spec.ts) dibuja junto a la segunda frase repetida sobre una página con recorte, mediante ratón o entrada táctil simulada. Prueba la cancelación del adjunto, gira y mueve la página, elimina otra y vuelve a abrir la descarga. El recorrido de teclado crea dos marcas y edita sus comentarios. [PyMuPDF](../scripts/workspace-qa/check-pdf-marks.py) comprueba el texto, el recorte, la rotación, los vértices de la anotación y los píxeles con y sin la capa de anotaciones. El transporte del chat y la identidad son ficticios. El lector se prueba a 320, 390 y 1366 px en Chromium, sin dispositivos físicos.

[Las pruebas de escritura](../tests/lib/document-studio-highlights.test.ts) comprueban objetos nativos con pdf-lib, el flujo de contenido original, los campos de formulario, las posiciones inválidas, la exclusión de páginas y los límites. El rectángulo guarda un área de la página. No depende de reconocimiento de caracteres ni edita el texto original.

### Sustitución de texto en copias PDF devueltas por un agente

[Los controles de entrega](../backend/tests/doc-agent-pdf-output-validation.test.js) abren originales y candidatas con PDF.js. Usan un escritor simulado del agente de documentos y el colector de resultados del agente general. Cubren una aparición por página y posición, todas las apariciones cuando se pide expresamente, sustituciones independientes, texto repetido, orden interno distinto del visual, ubicación del texto restante, giro y recorte. Una selección ambigua bloquea la entrega. La comparación literal trabaja con fragmentos extraídos y normaliza espacios. No aporta OCR, comparación de imágenes ni prueba de generación del contenido por el modelo.

### Resaltados en el servicio de edición directa

[El editor de adjuntos](../backend/tests/pdf-highlights.test.js) usa un PDF sintético y un doble de la consulta de archivos. Examina con PDF.js la frase completa en un fragmento horizontal, obtiene con Poppler la posición de las palabras y admite solo coincidencias enteras con ambos lectores de acuerdo. Emite una anotación nativa y reconstruye los bytes esperados antes de aceptar la entrega. El control es deliberadamente estricto con resultados de otros escritores. Se rechazan la omisión del comentario, otra frase o color, cambios ajenos, una apariencia invisible, órdenes incompatibles, entradas activas y borradores sin un adjunto inequívoco. Las pruebas requieren `pdftotext`.

[La matriz de versiones](../backend/tests/document-edit-http-version.test.js) usa Express y los motores locales con archivos ficticios, autenticación y persistencia simuladas. [Las pruebas de turnos](../backend/tests/doc-edit-lineage-queue.test.js) separan el contenido enviado de la selección de archivo que resuelve el servidor. La comprobación de un recibo no inicia una operación. Una solicitud nueva conserva la reserva transaccional por conversación.

En PostgreSQL se simulan por separado cuatro incidencias en la segunda entrega de Word. Se retira el índice, se cambia su propietario, se sustituyen los bytes o se retira la copia. Para cada incidencia se intenta dos veces una edición distinta que coincidiría con las tres versiones del texto. Se exige HTTP 409 antes del motor y la cuota. Se consulta el recibo por GET, se repite el POST exacto por separado y se rechaza una instrucción diferente con la clave ya usada. Se verifican los doce mensajes, los dos identificadores de entrega y el original. El POST repetido es una comprobación explícita de idempotencia del servidor. El cliente recupera el turno por GET.

El grupo `documents` ejecuta también [la lectura de versiones de Word](../scripts/workspace-qa/word-review-postgres.cjs). En PostgreSQL temporal se carga la migración de análisis documental sobre tablas mínimas. Se prueba la carga multipart, el índice extraído, dos ediciones de DOCX por HTTP y cuatro lecturas del historial a través del generador del chat. Un cliente Prisma independiente comprueba los mensajes, el archivo original y las referencias entre versiones. Se rechazan cambios de usuario, chat y proyecto o la eliminación del origen. Identidad, facturación, modelo y conversión de vista previa están simulados o desactivados. La prueba verifica el contexto recibido por el modelo, sin puntuar la calidad de su respuesta. [La prueba de servicio](../backend/tests/document-review-history.test.js) usa almacenamiento simulado y cubre también el agente local y una copia alterada.

El grupo `documents` incluye la petición real a `POST /api/doc/generate`, recuperación de recibo, repetición y descarga desde otro proceso web. [El caso](../scripts/workspace-qa/document-cluster.cjs) comprueba archivos y mensajes en una base temporal, una sola admisión de cuota simulada y cero invocaciones del generador general. Una solicitud para otra cuenta solo guarda la aclaración en su chat. Identidad y carga inicial simuladas. El editor, PDF.js, Poppler, PostgreSQL y Redis se ejecutan localmente. La prueba cubre el servicio de edición directa. El chat de `/agentes` usa `useDocumentEditorChat` y `POST /api/ai/document-edit`. Verificar la edición directa por sí sola no acredita ese recorrido.

### Resaltar desde el chat activo

Adjunta un PDF de texto y pide «Resalta en azul la segunda aparición de “Meta de ventas” en la página 2 del PDF con el comentario “Revisión de julio”». Admite amarillo, verde o azul y una frase completa en la misma línea. Para coincidencias repetidas, indica la aparición o pide todas explícitamente. Si no se puede ubicar la selección, el chat solicita una aclaración. Los escaneos, las firmas y los formularios requieren otra revisión. El límite local es de 8 MiB y 150 páginas.

- [Prueba HTTP](../backend/tests/document-edit-http-pdf.test.js) de `POST /api/ai/document-edit`. Usa carga multipart, resolución de versión, edición, comprobación, recibo y descarga reales. Cuenta una sola reserva ante un reintento y confirma que una segunda versión conserva la anotación previa. Autenticación, base de datos y medición simuladas.
- [Prueba de navegador](../e2e/document-edit-recovery.spec.ts) a 1366 y 390 px. Ejecuta `node scripts/workspace-qa/check.cjs ui document-edit-recovery.spec.ts` tras compilar. En móvil se corta la conexión y se sigue con GET. Se comprueban una sola petición de edición, los tres pasos, la persistencia al recargar y la posición, el color y el comentario en la copia descargada. Utiliza el mismo servidor de prueba y el mismo límite de simulación que el caso HTTP.
- [Prueba con dos servidores](../scripts/workspace-qa/editor-turn-cluster.cjs) en `node scripts/workspace-qa/check.cjs turns`. Prisma y PostgreSQL temporales serializan las reservas del mismo chat. Dos solicitudes concurrentes, una consulta mientras se edita y un tercer proceso tras cerrar los anteriores comprueban filas, archivos, cuota simulada, rechazo de una clave reutilizada con otro contenido y aislamiento entre chats. Se rechaza un adjunto en papelera antes de reservar y también si se elimina durante la espera. La identidad es ficticia y el adjunto se inserta en la base de prueba. Este grupo requiere Poppler.

### Resaltados en el módulo de validación aislado

El adaptador separado `/api/docs/jobs` exige un entorno habilitado. Su [contrato](../backend/tests/doc-sandbox-pdf-highlight.test.ts) restringe la edición a una selección derivada del PDF original. En [las pruebas de geometría y escritura](../backend/tests/doc-sandbox-pdf-highlight.test.py) el escritor de referencia recibe datos sintéticos. La inspección de la anotación, el texto y la comparación de píxeles son reales. El transporte del proveedor se simula en Node.

Con herramientas ya disponibles, ejecutar `npm --prefix backend run test:doc-sandbox:unit` y `python3 -B backend/tests/doc-sandbox-pdf-highlight.test.py -v`. La prueba de cuatro niveles requiere `qpdf`. Las pruebas de funciones y los dobles locales por sí solos no acreditan el contenedor, el proveedor ni el servicio desplegado.

### Revisiones, correspondencia y hojas de cálculo

La siguiente matriz separa los cambios en el paquete de Office de su validación visual. Abre los originales y copias en el programa de destino cuando debas comprobar paginación, estilos heredados, recalculado o tipografías. Los recorridos automatizados de Chromium prueban el editor web de Sira.

| Ejemplo en el grupo `ui` | Evidencia buscada |
| --- | --- |
| [Dos revisiones idénticas](../e2e/document-word-changes.spec.ts) | Selección de la segunda por posición y contexto, deshacer, aviso al adjuntar y preservación de la revisión pendiente con sus ID y estilos en el XML. |
| [Correspondencia](../e2e/document-word-merge.spec.ts) | Descarga explícita de cartas separadas, rechazo de revisiones pendientes y sustitución de un archivo por otro del mismo nombre sin reutilizar el resultado anterior. |
| [Tabla dinámica](../e2e/document-pivot.spec.ts) | Reabrir un XLSX con las celdas calculadas protegidas. Una edición posterior a la vista previa invalida el resumen anterior. |
| [Gráficos vinculados](../e2e/document-linked-charts.spec.ts) | Cambios en los datos de origen y en las cachés nativas de gráficos enlazados desde otra hoja. |
| [Color](../e2e/document-condition.spec.ts) y [listas](../e2e/document-validation.spec.ts) | Vista previa, deshacer y reapertura de reglas nativas. Un pegado incompatible debe conservar el bloque anterior y las validaciones existentes. |
| [Gráficos de presentación](../e2e/presentation-charts.spec.ts) | Creación, importación y edición de datos, conservación del original y transferencia de un rango revisado de Excel. |
| [Alineación y reparto](../e2e/slide-arrange.spec.ts) | Selección de cuadros por posición, cambios de coordenadas, vista previa y descarga de una copia independiente. |

Las pruebas de `unit` en [tests/lib](../tests/lib) incluyen paquetes con estructuras no compatibles y valores ambiguos. Para reproducir solo los casos de la tabla después de una compilación se puede usar

```sh
node scripts/workspace-qa/check.cjs ui document-word-changes.spec.ts document-word-merge.spec.ts \
  document-pivot.spec.ts document-linked-charts.spec.ts document-condition.spec.ts \
  document-validation.spec.ts presentation-charts.spec.ts slide-arrange.spec.ts
```

### Revisión por lotes

[Las pruebas de importación](../tests/lib/document-review-workbook.test.ts) vuelven a abrir DOCX, XLSX, PPTX, ODT, ODS y ODP. Comprueban el lote, la huella del original, identificadores, originales y ubicaciones, celdas ocultas, fórmulas y coerción de números. Cada cambio va al índice del bloque del original, aunque se haya reordenado la plantilla. El límite de entrada del libro es de 4 000 000 bytes, con 64 partes y 8 000 000 bytes expandidos como máximo.

Tras compilar, `node scripts/workspace-qa/check.cjs ui document-review-workbook.spec.ts` ejecuta [nueve recorridos en Chromium](../e2e/document-review-workbook.spec.ts) para DOCX, XLSX y PPTX. En seis de ellos genera originales de prueba, descarga plantillas, edita la columna D mediante ExcelJS e importa las propuestas desde la página. Comprueba la vista previa, descartar una de dos apariciones, aplicar, deshacer y rehacer, bloquear conflictos y verificar el resultado descargado. En escritorio exige que una huella distinta impida aplicar. Autenticación y chat son simulados. No llama a un modelo ni necesita una cuenta de Office.

En los otros tres se abre un segundo archivo local del mismo formato. Cada caso registra `Original`, `Propuesta` y `Seleccion`. Se revisan dos apariciones iguales, posiciones excluidas, formatos originales, huellas, deshacer, rehacer y lectura de la descarga. Los controles negativos comprueban una copia idéntica, una inserción en Word y el paso de porcentaje a decimal en Excel. La comparación local no necesita adjuntar ni enviar el documento.

### Comentarios nativos y versiones de Word

[El motor](../backend/tests/docx-comment.test.js) contrasta partes OOXML y anotaciones anteriores. [La ruta HTTP](../backend/tests/document-edit-http-comment.test.js) cubre el recibo, la repetición de la clave y la pérdida de los metadatos de la última copia. [El recorrido desde el chat](../e2e/document-edit-comments.spec.ts) sube un DOCX sintético con dos párrafos iguales, interrumpe la entrega antes de recibir el resultado definitivo y comprueba la descarga. Exige un solo POST de edición, recuperación por GET, el anclaje del comentario en la segunda aparición y los bytes intactos del original. Carga, editor y descarga pasan por Express local. Usuario, registros de mensajes, cuota y proveedor son dobles de prueba.

### Apariciones y paginación en Word

[El selector](../backend/tests/docx-section-scope.test.js) distingue el orden de un encabezado del de la aparición dentro de la sección. [El recorrido HTTP](../backend/tests/document-edit-http-sections.test.js) sube originales ficticios, edita y vuelve a abrir la copia. Comprueba títulos repetidos, referencias contradictorias, ubicaciones protegidas y qué texto se conserva. La sesión, el almacenamiento y el proveedor son de prueba.

[La comprobación de páginas](../backend/tests/document-page-fidelity.test.js) requiere LibreOffice para las dos ediciones DOCX por HTTP. Contrasta 1 → 1 y 1 → 2 páginas. La frase sobre paginación debe coincidir exactamente con el renderizado verificado de la entrega actual. El texto del adjunto, una tarjeta serializada u otra entrega con los mismos números no acreditan el recuento. La coincidencia tampoco respalda importes ni fechas. Paginación y fidelidad visual completa son comprobaciones distintas.

Los recorridos HTTP de `document-edit-http-ordinal.test.js` y `document-edit-http-numbered-selection.test.js` descomprimen copias de prueba y comprueban las sustituciones. Cubren ordinal antes del texto, números literales entre comillas, secciones y diapositivas. Verifican también rechazos cuando el número es inválido o no existe la aparición solicitada.

La ruta de edición rechaza una comparación o consulta de opinión de solo lectura antes de reservar cuota. `document-review-read-only.test.js` usa dos DOCX sintéticos y comprueba que se lean sus contenidos en una llamada de chat controlada. También exige una copia al pedir por separado un cambio literal. El caso de dos adjuntos enviados juntos no cubre versiones derivadas recuperadas del historial.

### Pasajes y códigos de Word

Tras compilar, ejecuta `SIRA_TEST_LIBREOFFICE=1 node scripts/workspace-qa/check.cjs ui document-word-categories.spec.ts`. [Chromium](../e2e/document-word-categories.spec.ts) prepara un documento de entrevista con ediciones pendientes, selecciona la segunda aparición tras un emoji y recupera las asignaciones de su libro de evidencias. [El verificador independiente](../scripts/workspace-qa/check-word-categories.py) usa python-docx, openpyxl y ElementTree. El indicador de Office activa esta lectura en Python. Esta prueba no abre Word de Microsoft ni importa un proyecto nativo de ATLAS.ti.

El libro incluye el SHA-256 de la copia exacta y otro de las tablas para detectar cambios accidentales. Estas comprobaciones no certifican quién creó el libro. El [test de componente](../tests/components/studio-word-categories.test.tsx) comprueba los avisos antes de borrar, cerrar o reemplazar el trabajo en español e inglés. La selección se guarda con el número de párrafo original y los índices de UTF-16.

[La comparación de códigos](../e2e/document-word-categories.spec.ts) distingue la coincidencia entre intervalos de texto de la simple presencia en un mismo párrafo. Se reabre el informe y se comprueban posiciones, citas repetidas y exclusión de notas. [El diccionario](../tests/lib/document-studio-codebook.test.ts) comprueba los GUID declarados de los códigos REFI sin imponerlos a documentos antiguos y conserva la apertura para reparación. No valida un esquema REFI completo.

El [importador de códigos](../tests/lib/document-studio-word-codebook.test.ts) comprueba la jerarquía completa antes de mezclar dos análisis y rechaza las colisiones de nombre, identificador o propiedades. [El diálogo](../tests/components/studio-word-codebook.test.tsx) conserva la selección y permite cancelar. El recorrido de Chromium también descarga un Excel de siete columnas en la hoja de códigos y un QDC jerárquico. Con `SIRA_TEST_LIBREOFFICE=1`, el lector de Python reabre DOCX, XLSX y XML, reconstruye la segunda cita en UTF-16 y compara asignaciones, colores y relaciones. No usa ATLAS.ti ni acredita conformidad con todos los importadores.

### Añadir filas a tablas de Word existentes

`node scripts/workspace-qa/check.cjs ui document-word-rows.spec.ts` abre dos tablas de estructura idéntica y selecciona la segunda. [El escenario](../e2e/document-word-rows.spec.ts) revisa el número de columnas, los literales con ceros iniciales y aspecto de fórmula, el deshacer y la copia final a tres anchos. [Las pruebas de conservación](../tests/lib/document-studio-word-rows.test.ts) comprueban también la estructura OOXML, las tablas insertadas antes del destino y el rechazo de documentos, estilos o estructuras incompatibles.

### Cuerpos ADF en archivos de Jira y Confluence

`tests/lib/document-studio-atlassian*.test.ts` contrasta el JSON original con las posiciones editadas, incluidos identificadores grandes y cuerpos ADF serializados dentro de otra cadena. Se admiten `fields.summary` junto con `fields.description` o `fields.environment` en ADF, comentarios con `body` ADF y títulos y cuerpos de Confluence como `body.atlas_doc_format.value` en texto u objeto. La tabla exportada desde una hoja no ejecuta fórmulas ni crea una incidencia.

`e2e/document-atlassian.spec.ts` crea, descarga, edita y vuelve a abrir archivos ficticios en Chromium, con anchuras de 320 y 1366 píxeles. Comprueba menciones y enlaces, la segunda frase idéntica y la ausencia de envíos. `e2e/document-transfer-numbers.spec.ts` verifica ceros iniciales al crear una tabla. Son archivos locales. La aceptación por Jira o Confluence y los permisos de esos productos requieren comprobación independiente.

### Sistema de datos de SPSS

Tras compilar, usa `SIRA_TEST_PYREADSTAT=1 node scripts/workspace-qa/check.cjs ui document-statistical-sav.spec.ts document-sav-reader.spec.ts document-sav-study.spec.ts document-sav-compressed.spec.ts` con pyreadstat en el Python del entorno de pruebas. `full` solicita la comprobación junto a `statistics`. La [escritura](../e2e/document-statistical-sav.spec.ts) y la [reapertura](../e2e/document-sav-reader.spec.ts) se prueban con casos de ejemplo, pérdidas de sistema y etiquetas numéricas que podrían confundirse entre sí. Cada recorrido pasa los bytes descargados a un lector Python. Además, el [control de archivos de muestra](../scripts/workspace-qa/check-statistical-sav.py) del grupo `statistics` contrasta el contenido de los binarios con los datos que se usaron para generarlos. El editor también acepta [un subconjunto numérico con compresión por bytes](../lib/documents/statistical-sav-compressed.ts) de archivos `$FL2`. [El recorrido de ejemplo](../e2e/document-sav-compressed.spec.ts) contrasta una edición con pyreadstat y rechaza estructuras sin soporte. Quedan fuera, entre otros, las cadenas y ZSAV. La lectura con pyreadstat es independiente de la de Sira y no equivale a una sesión en IBM SPSS.

[La prueba del análisis de la copia editada](../e2e/document-sav-study.spec.ts) usa valores que dejan una categoría sin observaciones. El [lector de control](../scripts/workspace-qa/check-sav-study.py) compara la copia con los informes de Excel mediante pyreadstat, openpyxl y el módulo statistics de Python.

Para [transferencias desde Excel](../e2e/document-transfer-numbers.spec.ts), usa `SIRA_TEST_PYREADSTAT=1 node scripts/workspace-qa/check.cjs ui document-transfer-numbers.spec.ts`. Los libros de 1900 y 1904 contienen la misma fecha visible. Se comparan series numéricas, categorías ISO y fechas nativas. `statistics` incluye dos lecturas independientes por archivo con pyreadstat para comparar fechas y segundos en 5 008 casos y su copia editada. [Los controles de intervalos](../tests/lib/document-studio-sav-dates.test.ts) cubren años bisiestos, intervalos negativos, valores perdidos y exclusión de datos incompatibles. La sintaxis SPS se inspecciona como texto. [Los casos de formato](../tests/lib/document-studio-transfer-numbers.test.ts) incluyen formatos que no admiten conversión fiable. Son archivos locales, sin publicación ni validación en cuentas de Jira, Confluence, ATLAS.ti o IBM SPSS.

### Índices de Word

[Las pruebas de índice](../tests/lib/document-studio-contents.test.ts) reabren copias DOCX con títulos repetidos, campos anidados, notas, comentarios y marcadores de terceros. Un control con etiqueta, texto, estructura o destino modificado se conserva. Las filas de un campo externo entre varios párrafos quedan protegidas.

[Chromium](../e2e/document-layout.spec.ts) prueba el esquema y el índice a 320, 390 y 1440 px con autenticación y transporte simulados. Con `SIRA_TEST_LIBREOFFICE=1`, Writer exporta la copia de escritorio a PDF. [El verificador](../scripts/workspace-qa/check-word-contents.py) contrasta el cuerpo con python-docx y comprueba con PyMuPDF cinco destinos internos en tres páginas. Las dos entradas de igual texto deben conducir a páginas distintas. Queda pendiente probar la actualización del campo en Microsoft Word.

El mismo recorrido envía la copia de escritorio al [motor de Office local](../scripts/workspace-qa/check-agent-contents.py) con una operación explícita. Exige que cambien solo la segunda entrada y su título de destino, conserva todas las demás partes y rechaza referencias rotas o etiquetas y estilos alterados. Vuelve a abrir la salida del motor en el editor del navegador y cambia de nuevo ese título. El agente, el modelo y la cola remota quedan fuera de este cruce entre lectores.

En [las pruebas del motor](../backend/tests/python/test_sira_office_native.py) se comprueban campos externos de varios párrafos, celdas dentro de un campo, encabezados con texto repetido y el desplazamiento Unicode de una coincidencia al ignorar mayúsculas en Word y PowerPoint.

### Notas al pie en el editor local de Word

[Las pruebas de formato](../tests/lib/document-studio-footnotes.test.ts) cotejan el DOCX de entrada con la copia y vuelven a abrir sus partes XML. Cubren la segunda aparición de una palabra, texto a ambos lados de la cita, una posición alterada, dos notas distintas, partes ausentes, referencias duplicadas, numeración especial, notas finales y las incompatibilidades con comentarios. Si solo cambia el contenido de una nota, el único archivo interno que debe variar es `word/footnotes.xml`.

[El recorrido de Chromium](../e2e/document-footnotes.spec.ts) abre un DOCX sintético a 320, 390 y 1366 px. Comprueba búsqueda, resaltado, escape, entrada inválida, deshacer, rehacer, descarga y reapertura. La identidad y las rutas de red son ficticias. Con `SIRA_TEST_LIBREOFFICE=1`, el caso de escritorio ejecuta Writer en un perfil temporal. [Un lector independiente](../scripts/workspace-qa/check-footnotes.py) comprueba los identificadores y las posiciones en OOXML y localiza ambas notas al pie en el PDF con PyMuPDF. El control requiere Writer y PyMuPDF. Quedan fuera Microsoft Word, las conversiones del servidor y el envío a un modelo.

### Tablas de Word desde el agente de Office

La [comprobación de tablas](../backend/tests/agent-runner-office-native.test.js) cambia filas, columnas y una celda en blanco con el ejecutor local y vuelve a leer el DOCX con python-docx. Una segunda escritura con valores desactualizados tiene que fallar sin tocar la copia anterior. Con LibreOffice, el texto correcto en una celda distinta debe reprobar aunque se vea en el PDF. Los controles estructurales se aplican a tablas sencillas del cuerpo, de hasta 2000 filas, 63 columnas y 12 000 celdas en total. La consulta de una fila o columna devuelve valores completos dentro del presupuesto de la herramienta o un error explícito.

### Imágenes nuevas y citas del lector

- La [cita en un DOCX](../e2e/document-reader-citation.spec.ts) procede de una lectura pública ficticia. Se comprueba la selección exacta del segundo texto repetido, una referencia preexistente y la ausencia de escrituras o cargas al elegir el archivo. Con la opción de Office se comprueban además los párrafos y las llamadas mediante Python.
- [La prueba de intervalos de Word](../tests/lib/document-studio-note-ranges.test.ts) usa notas anteriores, marcadores ajenos, llamadas repetidas, texto con formato, control de cambios y un índice de contenido. Una selección de varias palabras puede guardarse mediante marcadores nativos. Al reabrir se contrasta la identidad de la nota, la longitud, el orden y la asociación de los extremos con la llamada. Los marcadores ajenos siguen protegidos. [El índice de notas](../tests/components/reader-note-index.test.tsx) diferencia dos frases y referencias idénticas en el mismo párrafo.
- [Las pruebas del cuaderno](../e2e/document-reader-citation.spec.ts) insertan en una misma copia dos referencias de Word, comprueban las notas del presentador después de reordenar una presentación y abren una hoja de citas nueva en Excel. Se revisan texto repetido, comentarios personales excluidos, nombre de pestaña ocupado, valores que parecen fórmulas, deshacer y confirmación antes de compartir. Los lectores Python son comprobaciones de los archivos guardados, independientes de la vista previa. Los sitios y las cuentas son ficticios.
- [Insertar una imagen en Word](../e2e/document-word-image.spec.ts) y [añadir una foto a una presentación](../e2e/slide-photo.spec.ts) mantienen el recurso dentro del paquete. El material se elige localmente. La imagen puede incluir metadatos. La comprobación de posiciones en una representación de LibreOffice complementa las de estructura y de bytes. No garantiza la misma paginación o renderizado en todas las aplicaciones.

### Navegación por el XLSX original

[La prueba de adjuntos](../e2e/document-sheet-navigation.spec.ts) abre un XLSX en la vista previa desde el chat, recorre celdas combinadas y cambia de página y de hoja. El valor guardado en una fórmula difiere a propósito del cálculo aritmético. La prueba distingue mostrar el valor almacenado de recalcularlo y verifica el original. [Los controles de la cuadrícula](../tests/components/spreadsheet-preview.test.tsx) prueban la navegación por teclado y que cambiar de archivo retire la vista previa anterior. Un fallo de análisis forzado cubre la reapertura de la copia validada con otro lector.

### Texto Unicode y tablas de Excel

`tests/lib/document-studio-unicode-table.test.ts` coteja los bytes UTF-16 en ambos órdenes, las celdas con comillas y saltos de línea y los límites del resultado completo. Se conservan las comprobaciones de entrada UTF-8 para formatos como JSON y XML. `e2e/document-add-sheet.spec.ts` abre un TSV, cambia una de dos apariciones, comprueba la descarga e importa la copia en XLSX. ExcelJS revisa los ceros y la fórmula escrita como texto sin ejecutarla.

### Códigos y resultados pendientes en la edición directa de Excel

Las [pruebas de valores de celda](../backend/tests/document-edit-http-cell-values.test.js) envían instrucciones literales por HTTP al editor local. Comprueban ceros iniciales, decimales, identificadores largos, rechazo de cantidades ambiguas, recibos y repetición del pedido. Cubren el recorrido directo del XLSX adjunto. Las respuestas de un proveedor y la recuperación de versiones anteriores siguen otros caminos.

[La edición de valores con historial](../backend/tests/document-edit-http-assigned-cells.test.js) cubre una única hoja de un XLSX adjunto y una versión posterior de la misma conversación. Usa la ruta HTTP con identidad, almacenamiento de datos y proveedor controlados. Vuelve a abrir el archivo y comprueba el tipo de `00123`, la conservación de fórmulas, el recibo y los reintentos. Los formatos y las instrucciones semánticas conservan sus propios recorridos.

La [prueba de recálculo](../backend/tests/document-edit-http-recalculation.test.js) encadena dos descargas y vuelve a abrir la copia. El [análisis de dependencias](../backend/src/services/document-editing/xlsx-recalculation.js) señala el recálculo pendiente y elimina resultados almacenados de dependencias A1 que logra demostrar en zonas editables. Conserva el modo manual, las fórmulas y las hojas protegidas u ocultas. Las referencias dinámicas, externas, los nombres definidos y los rangos que exceden los límites del análisis requieren revisión en una aplicación de cálculo. Marcar el libro para recalcular no calcula los valores.

### Fórmula vertical en el chat

[El intérprete de la instrucción](../backend/src/services/document-editor/formula-fill.js) reconoce un solo rango vertical de hasta 500 celdas vacías en un XLSX de hasta 8 MiB. [El motor](../backend/src/services/document-editor/fill_formula.py) ajusta las referencias de la misma hoja sin llamar a un modelo. Los casos locales omiten proveedores reales y la autenticación de producción.

- `node scripts/workspace-qa/check.cjs backend tests/document-edit-http-formula.test.js` prueba [la edición HTTP](../backend/tests/document-edit-http-formula.test.js), los errores de entrada y el archivo de salida. Requiere Python, lxml y openpyxl. Calc es una verificación independiente opcional.
- `node scripts/workspace-qa/check.cjs ui document-edit-recovery.spec.ts` tras la compilación prueba [el envío desde el compositor](../e2e/document-edit-recovery.spec.ts). En móvil, interrumpe la transmisión después de reservar el trabajo y consulta el estado antes de verificar el XLSX con ExcelJS. Usa un servidor Express y el motor local con datos, autenticación y persistencia simulados. Compara el original y cuenta las solicitudes de edición.

[El recorrido de agregados](../e2e/document-edit-aggregates.spec.ts) prueba funciones por fila en escritorio y móvil con corte de la entrega. Inspecciona la fórmula, la caché numérica y los pasos visibles de la copia descargada y vuelve a obtener los bytes originales. La prueba HTTP encadena dos ediciones y conserva resultados anteriores solo si se comprueban con los mismos datos visibles dentro del límite global de 32.000 lecturas. Un resultado anterior alterado, opaco o dependiente del destino permanece sin caché.

### Rangos y fórmulas de Excel

La [prueba de vistas](../e2e/document-sheet-view.spec.ts) revisa la congelación y liberación de paneles, la ampliación del autofiltro y la conservación de filtros activos. La de [formatos numéricos](../e2e/document-sheet-numbers.spec.ts) distingue los valores de su representación y comprueba ambos calendarios, estilos, porcentajes y monedas al reabrir. El recuento de cambios identifica celdas, incluye las cabeceras afectadas y evita duplicar una celda que tenga además cambios de valor.

1. Usa `inspect_document` con `sheet` y `range` para leer celdas en orden de filas. Las hojas con nombre numérico se seleccionan por su nombre exacto. Si se indica `truncated`, pide un bloque más pequeño.
2. Pasa una matriz de valores literales a `office_edit` con `set_range`. Los textos que comienzan por `=` siguen siendo texto. `null` vacía una celda. Para escribir fórmulas usa `fill_formula` con la expresión de la esquina superior izquierda. Las referencias A1 se desplazan en los dos ejes según los signos `$`.
3. Los bloques admiten hasta 5.000 celdas por operación. Si hay datos previos, incluye `expected` con la matriz completa de valores o expresiones como `{"formula":"=B2*C2"}`. Un cambio previo cancela el lote. Se protegen las hojas bloqueadas, las combinaciones, los grupos de fórmulas y los encabezados, totales y columnas calculadas de una tabla.
4. Reabre la versión final. En `verify_visual` usa `expect.formulas` para comprobar la expresión almacenada y `expect.cells` para contrastar hasta 200 valores de una copia recalculada. La selección de ambos controles usa direcciones como `Ventas!D3`. Un comprobante incompleto impide la aprobación.

El [módulo de fórmulas](../backend/src/services/agent-runner/sira_sheet.py) admite referencias A1 de este libro y un conjunto explícito de funciones de Excel en inglés. Los rangos con nombre, referencias estructuradas, vínculos a otros libros y funciones personalizadas quedan fuera del relleno. El recálculo de LibreOffice puede diferir del de Excel.

La [prueba integrada](../backend/tests/agent-runner-office-native.test.js) usa el controlador local y archivos sintéticos. Con `SIRA_TEST_LIBREOFFICE=1` también verifica el resultado de las fórmulas y exige que falle una expresión invertida que produce el mismo importe. Valida de nuevo en la imagen de destino con sus límites reales. LibreOfficeDev 26.8 alfa llegó a unos 3,2 GiB de memoria residente en esta máquina al convertir un XLSX mínimo. Un cierre forzado, un tiempo de conversión agotado o un fallo de memoria identificado detiene la verificación antes de iniciar otra edición.

## Resultados guardados y vistas previas de Excel

Las [pruebas de edición local](../tests/lib/document-studio-cache-preservation.test.ts) reabren dos copias sucesivas en cálculo manual y automático. Verifican resultados independientes y dependientes de las celdas modificadas. Las [pruebas de visualización](../tests/components/spreadsheet-falsy-results.test.tsx) comprueban en jsdom el cero numérico, falso, las fórmulas pendientes y las hojas ocultas. El evento de copia es sintético. El [recorrido HTTP](../backend/tests/document-edit-http-xlsx-drawings.test.js) comprueba la lectura de dibujos OOXML con espacio de nombres predeterminado sin reemplazar el original.

## Edición de rangos XLSX

El grupo `unit` incluye [controles de rango](../tests/lib/document-studio-range.test.ts) sobre XLSX reales de prueba. Comprueban decimales, referencias fijas y relativas, límites, texto literal, selección inversa, huecos, reglas, deshacer y una segunda hoja con datos repetidos.

Una vez compilado, ejecuta `node scripts/workspace-qa/check.cjs ui document-range.spec.ts`. El [recorrido en Chromium](../e2e/document-range.spec.ts) cubre ratón, teclado y direcciones, cancelación, revisión en páginas, datos incompatibles, series, porcentajes y fórmulas. Usa cuentas ficticias. El navegador procesa el archivo sin un servicio externo. ExcelJS abre la descarga en cada ancho.

Con `SIRA_TEST_LIBREOFFICE=1`, el caso de escritorio recalcula una segunda copia mediante Calc en un perfil temporal. La [verificación con openpyxl](../scripts/workspace-qa/check-sheet-range.py) revisa en el archivo descargado las fórmulas, los tipos, el formato decimal, el filtro y los valores de la otra hoja. En la copia de Calc lee los resultados 6,75, 15 y 42 y comprueba que `=1+2` sigue siendo texto. Esto no ejercita Microsoft Excel.

[El control de recálculo](../e2e/document-pending.spec.ts) conserva los XML de las hojas protegidas y ocultas, incluida una caché antigua, e inspecciona la marca de cálculo pendiente. Comprueba la cancelación, el bloqueo del envío y la descarga informada, junto a un caso independiente sin dependencias. No verifica que el programa externo recalcule al abrir. El usuario debe recalcular y guardar la copia antes de confiar en esos resultados.

### Ordenar registros de Excel

[Las pruebas de orden](../tests/lib/document-studio-sort.test.ts) comprueban estabilidad con dos criterios, valores negativos, blancos, códigos de texto, registros nuevos, rangos parciales por fila, deshacer y el límite de 1.000 celdas. Los controles negativos incluyen columnas incompletas, formatos incompatibles, texto enriquecido y dependencias en otra hoja.

[Chromium](../e2e/document-range.spec.ts) descarga y reabre una copia a 320, 390 y 1366 px. ExcelJS compara los valores de dos hojas. En escritorio, con `SIRA_TEST_LIBREOFFICE=1`, Calc guarda por separado el original y la descarga. [El control de openpyxl](../scripts/workspace-qa/check-sheet-sort.py) exige el tipo de dato original y los registros completos. Algunas versiones de Calc guardan valores lógicos como las fórmulas constantes `TRUE()` y `FALSE()`. El control solo acepta esa representación en los archivos convertidos si se observa también al convertir el original y el resultado calculado coincide. Excel de Microsoft queda pendiente.

## Editar una aparición en PowerPoint desde el chat

[La prueba HTTP](../backend/tests/document-edit-http-slide-text.test.js) usa el orden de las partes de la presentación. [El recorrido del compositor](../e2e/document-edit-recovery.spec.ts) repite la edición en 1366 y 390 píxeles. Genera una copia, valida la selección y vuelve a leer el PPTX con Python. La segunda aparición en la tercera diapositiva cambia incluso con dos estilos en la palabra. Las demás apariciones y las notas se conservan. El transporte local usa Express con autenticación y almacenamiento de prueba.

### Notas del presentador desde el chat

- `node scripts/workspace-qa/check.cjs backend tests/document-edit-http-slide-notes.test.js` utiliza Express por la interfaz local, el motor de Office y documentos ficticios. [Los casos](../backend/tests/document-edit-http-slide-notes.test.js) comprueban el orden de la presentación, la creación de las partes de notas que falten, límites, duplicados, relaciones alteradas y contenido protegido. El control de uso, el almacén y la cuenta son de prueba.
- Después de compilar, `node scripts/workspace-qa/check.cjs ui document-edit-notes.spec.ts document-edit-recovery.spec.ts` incluye [dos casos de notas](../e2e/document-edit-notes.spec.ts). La vista de escritorio reemplaza el contenido. En móvil se añade un párrafo y se interrumpe la respuesta. Se consulta el recibo y se comprueba un único POST de edición. El lector ZIP y Python verifican el texto, las partes intactas y las notas de otras diapositivas.

## Copiar una diapositiva de PowerPoint

El grupo `unit` incluye [la prueba del paquete PPTX](../tests/lib/document-studio-slide-duplicate.test.ts). Cubre las referencias de la presentación después de reordenarla, duplicar una segunda vez, notas, celdas repetidas, estilo y posición. Comprueba que un vínculo interno ausente o una animación impiden esa copia y permiten seguir trabajando.

Para el recorrido en Chromium, ejecuta `node scripts/workspace-qa/check.cjs ui slide-duplicate.spec.ts slide-position.spec.ts presentation-charts.spec.ts` después de `build`. El recorrido importa un PPTX local con una imagen y un enlace ficticio, modifica la segunda aparición de una frase, duplica, deshace, rehace, descarga y vuelve a abrir la copia. Las respuestas de cuenta y chat están simuladas. Con `SIRA_TEST_LIBREOFFICE=1` y las dependencias ya disponibles, [un lector separado](../scripts/workspace-qa/check-slide-duplicate.py) contrasta las relaciones de las notas, las imágenes, las series y las celdas en ambos libros mediante python-pptx y openpyxl. PyMuPDF comprueba las páginas del PDF que dibuja LibreOffice. Es una comprobación de interoperabilidad local. Quedan pendientes Microsoft PowerPoint y las plantillas que se usan en cada organización.

### Formato de una frase en PowerPoint

[La prueba desde Node](../backend/tests/agent-runner-office-native.test.js) llama a `office_edit` con una frase repetida tres veces. La segunda aparición cruza dos fragmentos del texto. Vuelve a leer la copia con `inspect_document` y `detail:true`. Con LibreOffice, exige que `verify_visual.expect.slide_styles` confirme la segunda aparición y rechace la primera en el mismo PPTX. Un adaptador anterior sin recuento de controles también debe fallar. El ejecutor es local, con instrucciones explícitas y sin modelo de visión.

[Los controles de Python](../backend/tests/python/test_sira_office_native.py) incluyen hipervínculos, cursivas, una selección que alcanza un campo automático, coincidencias en un mismo fragmento, lecturas truncadas y formato incompleto. Con `preserve_others:true` se compara el texto de la forma y los estilos directos de los fragmentos fuera de la selección con el original. Este control se limita a la forma elegida y omite estilos heredados. Para los demás componentes del archivo hay que comprobar sus partes por separado.

### Insertar formas editables

Ejecuta `node scripts/workspace-qa/check.cjs ui slide-insert.spec.ts` con la compilación de `build`. El [recorrido](../e2e/slide-insert.spec.ts) usa una presentación ficticia en Chromium a 320, 390 y 1366 px. Comprueba cancelación, longitud, conflicto con un cuadro, doble clic al guardar en escritorio, deshacer, rehacer, reapertura del PPTX y conservación de las notas y del título editado en otra diapositiva. El caso de pegado envía un evento sintético. Las llamadas de cuenta están simuladas y el editor procesa los archivos localmente.

Con `SIRA_TEST_LIBREOFFICE=1`, la prueba de escritorio convierte la descarga a PDF con un perfil temporal. [La verificación externa](../scripts/workspace-qa/check-slide-insert.py) lee los dos archivos. Comprueba el tipo de forma, identificadores, contorno de la página, color, tamaño de letra y notas mediante python-pptx. PyMuPDF comprueba ambos textos en la primera página y descarta que el indicador aparezca en la segunda. La conversión no reproduce todas las fuentes ni la maquetación de Microsoft PowerPoint.

### Notas del orador y copias hechas por el agente

La [prueba de herramientas de Office](../backend/tests/agent-runner-office-native.test.js) utiliza el ejecutor local solo con documentos sintéticos. Pasa por creación con plantilla, inspección, edición y verificación. La [relectura independiente](../backend/tests/python/test_sira_office_native.py) usa python-pptx y openpyxl. Comprueba vínculos entre diapositiva y notas, copia de cambios aún sin escribir, libros de gráficos independientes, integridad del ZIP y conservación del original. Un intento con notas desactualizadas debe dejar la versión anterior intacta.

La prueba de formas lee el PPTX y contrasta orden de capas, posición, formato, notas y nombres recuperables. Una segunda escritura inválida debe dejar intacto el resultado anterior. El agente necesita volver a inspeccionar la última versión después de insertar una forma o un cuadro, o de escribir las notas. Revisar una copia previa o un archivo ajeno deja la verificación pendiente.

Con `SIRA_TEST_LIBREOFFICE=1`, el mismo archivo se renderiza y se contrasta con notas correctas, texto que solo está visible en la página y un número de diapositiva erróneo. La prueba de notas fuerza una lectura del PPTX aunque las imágenes sean idénticas. El caso de motor antiguo simula una respuesta incompleta. Estas pruebas no ejecutan Microsoft PowerPoint ni requieren un proveedor de visión.

### Identidad en la pasarela de agentes

[Las pruebas de aislamiento](../backend/tests/gateway-account-isolation.test.js) usan dos usuarios ficticios por HTTP y en mensajes del protocolo. La identidad para esperar un resultado procede del transporte. Una solicitud sin usuario, con otra cuenta o con un usuario inventado en el cuerpo no puede recuperar el texto. También se prueba la espera directa, la suscripción y la recuperación de eventos sin actor. La pasarela local usa adaptadores de trabajo y memoria simulados.

La pasarela opcional verifica el límite de dos turnos admitidos por cuenta a través de conversaciones distintas de la misma instancia. Dos cuentas pueden trabajar a la vez. La prueba incluye rechazo HTTP 429 del tercer turno, reintento después de liberar capacidad, reserva del escritor vigente y cancelación o fallo. Otra prueba separa dos pares de identificadores que antes producían la misma clave concatenada. Este contador es local al proceso. La prueba de carga con `burst` usa la cola de trabajos de Sira por otra ruta.

### Copia de conversaciones compartidas

- [La ruta HTTP](../backend/tests/shared-transcript.test.js) contrasta el enlace y su contenido con la fuente actual. Usa identidades ficticias y dobles del almacén. Prueba respuestas sin actividad interna, extractos de adjuntos, datos de memoria ni identificadores de herramientas. El texto ordinario de un mensaje puede contener información personal y requiere revisión antes de compartirlo.
- [La prueba de PostgreSQL](../scripts/workspace-qa/share-postgres.cjs) ejercita concesiones, bloqueo de la fuente, doce copias concurrentes, pérdida del acuse después del commit, reversión de las dos filas ante un fallo y denegación al borrar o modificar. Se observan los efectos desde conexiones distintas en una base temporal.
- [El componente](../tests/components/shared-transcript-import.test.tsx) mantiene la identidad de la visita por encima del árbol de preferencias que se vuelve a montar al alternar entre cuentas. [Chromium con respuestas HTTP simuladas](../e2e/shared-transcript-import.spec.ts) comprueba el enlace de un mensaje y el de una conversación, un cambio de cuenta durante la lectura y otro durante el guardado. No se puede retirar desde el navegador una escritura que el servidor ya haya confirmado.
- Los clientes de importación nuevos requieren una respuesta del servidor nuevo con identificador de copia y enlace coincidente. Actualizar primero el servidor permite que los clientes anteriores sigan importando respuestas íntegras con una concesión identificable. Al revertir el servidor, los clientes nuevos deben volver a abrir el enlace cuando la versión sea compatible.

## Persistencia aislada

Los grupos opcionales `postgres`, `postgres-current`, `memory-ui`, `redis`, `turns`, `documents`, `coding-ui` y `documents-ui` quedan fuera de `all`. [Compatibilidad de memoria](memory-compatibility.md) detalla los requisitos y la diferencia entre probar el esquema actual y reproducir también las migraciones antiguas.

### Aprobaciones del agente en PostgreSQL

Los dos grupos de PostgreSQL ejecutan [las pruebas de permisos](../scripts/workspace-qa/approval-postgres.cjs) con la migración `20260726190000_add_cowork_control_plane` sobre usuarios y chats mínimos. Los lectores usan una segunda conexión Prisma. Se reemplazan el envío de avisos y la operación externa. El modelo queda fuera de este recorrido.

1. Una desconexión conserva una solicitud pendiente. Una detención explícita resuelve la aprobación de la tarea concreta, incluso durante la escritura de la tarjeta. Se verifica la decisión en la base y se cuenta cada invocación del ejecutor.
2. Una respuesta de otra cuenta no libera la acción. Una decisión tardía compite con el cierre de la tarea. Los permisos antiguos de tareas ya cerradas no pueden autorizar una nueva ejecución.
3. La reanudación explícita consume el permiso guardado una sola vez. Una repetición vuelve a pedir autorización.
4. Una excepción inyectada antes de confirmar una transacción y otra tras confirmarla prueban ambas posibilidades de una respuesta perdida. La detención se reintenta una vez. Se verifica un único asiento de uso y una única entrada de auditoría. La base y la transacción son reales. Los fallos se inducen en el cliente, sin cortar físicamente la conexión.

La prueba de progreso de [Cowork](../backend/tests/cowork-improvements.test.js) ahora llama a Express y valida eventos de inicio y fin por identificador para análisis y modelo antes del primer texto. El proveedor está programado para emitir el inicio del intento y el primer fragmento.

### Enlaces personales en la sesión interactiva

[Los marcadores entre pestañas](../tests/components/browser-bookmarks.test.tsx) mantienen un registro de hasta 100 guardados para la cuenta, el chat y la sesión activa del navegador. Una lectura completa de enlaces permite retirar un acuse y un fallo libera la dirección para otro intento. En [el recorrido con Chromium](../e2e/chat-integrated-browser.spec.ts), el primer POST se retiene mientras se cambia de pestaña y se vuelve a la dirección inicial. Si se habilita otro envío, el control lo confirma y cuenta las dos solicitudes. La API de memoria es simulada. Este control no cubre dos clientes independientes ni la persistencia después de recargar.

[El recorrido del navegador](../e2e/browser-loopback.spec.ts) usa dos procesos Chromium, Express y la ruta real de Memoria. Sustituye la identidad, la base de datos, el escritorio y las páginas externas. A 390 y 1440 px comprueba que no se muestre otra cuenta, que el filtro se resuelva localmente, que el borrador del chat se conserve y que elegir una dirección requiera confirmarla en la barra antes de navegar. [Pruebas de componentes](../tests/components/browser-bookmarks.test.tsx) descartan listas pendientes al cambiar de contexto.

El [control con PostgreSQL](../scripts/workspace-qa/memory-browser.spec.cjs) usa dos servidores y datos ficticios. Cuenta las filas al intentar guardar desde una sesión distinta, al confirmar con la cuenta correcta y al borrar. La prueba de [compatibilidad HTTP](../backend/tests/workspace-memory.test.js) conserva la respuesta previa de `GET /api/memory/links`. Con `?confirmAccount=1` también devuelve el identificador del usuario autenticado para que el navegador coteje la respuesta.

Las llamadas del panel, del lector y del indicador de memoria incluyen `X-Memory-Account` cuando conocen la cuenta esperada. El servidor coteja la cabecera con la sesión autenticada antes de consultar o cambiar recuerdos. Una discrepancia devuelve `409`. Los clientes anteriores sin cabecera siguen autenticados por la sesión y carecen de esta protección frente al cambio de cuenta en otra pestaña. Un intermediario que quite la cabecera también perdería esa comprobación. El control local cubre el acceso directo a Express.

### Pérdida del recibo al modificar Memoria

En `memory-ui`, el caso de pérdida de recibo espera la confirmación de la ruta de Express antes de interrumpir la respuesta del alta al navegador. Después entrega una respuesta JSON incompleta al borrar. El control exige un solo POST y un solo DELETE, conserva el borrador y coteja las nuevas consultas de la lista con las filas de PostgreSQL. La sesión y los datos son ficticios.

[Las pruebas de transporte](../tests/lib/reader-memory-timeout.test.ts) usan reloj virtual. Limitan la espera hasta recibir el cuerpo de la respuesta a 30 segundos para el alta, edición, borrado, borrado completo y restauración de un informe, y a 180 segundos para consolidar. Al vencer el plazo, el cliente comunica que falta la confirmación y evita repetir la operación automáticamente.

### Memoria de búsqueda e historial del agente desde el navegador

```sh
SIRA_TEST_CHROMIUM=/usr/bin/chromium node scripts/workspace-qa/check.cjs memory-ui
```

[Este recorrido](../scripts/workspace-qa/memory-browser.spec.cjs) usa el esquema de prueba de `postgres-current`, dos procesos Express sobre la misma base privada, el cliente de Prisma, una compilación local de Next y Chromium a 390 y 1366 píxeles. Requiere las dependencias locales de esos grupos. Comprueba que cancelar un marcador y guardar una copia de lectura en IndexedDB dejen la tabla vacía. Confirmar el marcador escribe solo la dirección elegida. Retomar y borrar la copia local debe mantener ese registro y el contador de consultas. Comprueba también el aislamiento entre cuentas, el rechazo de una versión desactualizada y que recargar la lista no repita una consulta web. Tras borrar el enlace desde Memoria, verifica la tabla, ambos índices y el contexto de un nuevo turno.

La ruta real `POST /api/search/reader` pasa por `fastSearch`, los adaptadores de búsqueda y la extracción del artículo de `web_fetch`. Un [simulador del transporte](../backend/tests/helpers/reader-upstream.cjs) en el proceso de prueba responde a DNS, node-fetch y undici. Comprueba las direcciones aprobadas entregadas al cliente HTTP y que se haya construido su dispatcher. Las conexiones externas, TLS y la disponibilidad o calidad de los buscadores quedan sin evaluar. La identidad, el modelo, los efectos de herramientas y las rutas de chat ajenas a la prueba son simulados.

En el mismo grupo, un chat ficticio de Coding guarda 86 pasos en PostgreSQL. El resumen incluye las dos primeras acciones visibles. La prueba verifica las ocho en la ruta real de detalle, los filtros de tipo y resultado, la ausencia de argumentos privados y el aislamiento de chat y cuenta. Se cuentan las peticiones de consulta y se rechaza cualquier envío para ejecutar una tarea. La lista y la apertura del chat se simulan a partir del mensaje guardado.

Las [pruebas HTTP del lector](../backend/tests/browser-reader-http.test.js) se ejecutan con `node scripts/workspace-qa/check.cjs backend tests/browser-reader-http.test.js`. Usan la misma ruta y el mismo transporte de prueba, con una base simulada. Comprueban caché y límite local por cuenta, dominio, duplicados, respuestas vacías, fallo de todas las fuentes, redirecciones, extracción y truncado, y rechazan una resolución DNS con direcciones privadas antes de pedir la segunda página.

[Dos pestañas a la vez](../e2e/reader-requests.spec.ts) ejercita la interfaz y el mismo transporte con la base de memoria simulada. Se detiene una respuesta en el proveedor ficticio hasta que Express observa la desconexión de una pestaña. La otra debe completar la búsqueda, abrir el artículo y dejar el borrador intacto. Esta prueba amplía los tiempos de espera solo en el servidor de QA. [Las pruebas de concurrencia](../backend/tests/web-search-flights.test.js) cubren el último cierre, la respuesta tardía y el reintento. La agrupación aprovecha la clave de caché por cuenta, consulta y opciones. Funciona en cada proceso con el buscador predeterminado, hasta 500 consultas activas y 32 esperas por consulta. No coordina réplicas ni aplica límites de pago.

El borrado se comprueba en la memoria personal. Las conversaciones previas y los archivos que el usuario haya creado con esa información tienen su propia gestión.

### Recorrido del lector con almacenamiento y conversación

[`reader-ui`](../scripts/workspace-qa/reader-browser.spec.cjs) usa Chromium, Next y una [API en loopback](../scripts/workspace-qa/reader-server.cjs) con el lector, la extracción de HTML, la generación por SSE y la recuperación del chat en una base PostgreSQL temporal. El proveedor de búsqueda, la resolución de nombres, las páginas de origen, el inicio de sesión y el modelo se sustituyen por datos controlados. Las direcciones son ficticias.

Guarda tres pestañas mediante el consentimiento explícito, cambia de chat y de cuenta, vuelve al origen y verifica la restauración sin una nueva búsqueda. Se contrastan la cantidad de consultas al proveedor por usuario, la respuesta a dos enlaces seleccionados, los índices de las fuentes al recargar, el rechazo a otro usuario y la ausencia de cambios de fila durante las lecturas.

El recorrido `find from chat` de `e2e/reader-local-search.spec.ts` localiza texto de la lectura activa desde el compositor en Chromium. Conserva el borrador al buscar y cuando falta un artículo, comprueba el contador y vigila los envíos de búsqueda, memoria, agente y generación con una web local de prueba.

### Regresar de la navegación interactiva

- [La prueba del lector](../e2e/reader-recovery.spec.ts) anota una cita, cambia a Coding y vuelve al mismo artículo. Comprueba la nota y el borrador, cuenta las dos consultas iniciales del lector y comprueba el cierre explícito. Los [controles de ámbito](../tests/components/reader-coding-handoff.test.tsx) usan el cuaderno en memoria y cambian el chat, la sesión y los identificadores de proyecto.
- [El navegador interactivo](../e2e/chat-integrated-browser.spec.ts) usa una API local simulada. El control de la barra compara el borrador con la dirección confirmada, cierra una pestaña de fondo y prueba el descarte con Escape y el cambio de pestaña. Verifica que no haya navegaciones adicionales.

[La barra interactiva](../tests/components/browser-bookmarks.test.tsx) descarta un acuse de guardado cuando el listado completo y vigente ya no contiene la URL. Una respuesta tardía, parcial o fallida no demuestra el borrado. [La visita al lector](../tests/components/workspace-browser-navigation.test.tsx) conserva el estado de una confirmación pendiente al pasar a Interactivo y regresar. Son pruebas de componentes con API simulada. No establecen exclusión entre dos clientes independientes.

`node scripts/workspace-qa/check.cjs ui chat-integrated-browser.spec.ts` prueba el regreso al lector y a las citas. [Los escenarios](../e2e/chat-integrated-browser.spec.ts) contrastan dos recorridos. **Interactivo** envía la página elegida y el globo abre el panel sin enviar la dirección del lector. Comprueban que se reutilice la sesión confirmada por el servidor durante la visita, que las pestañas y las notas sigan disponibles y que el cambio de chat o el cierre finalicen la referencia local. El panel de la aplicación es real. La máquina remota y los resultados funcionan con respuestas de prueba.

Para **Retomar búsqueda**, `e2e/sources-panel.spec.ts` presenta conversaciones ficticias en móvil y escritorio. La selección exige una pareja persistida con la misma clave de turno y la consulta completa asociada a una fuente pública usada. Los controles de componente comprueban el texto de origen y que no se sobreescriba una edición pendiente ni se inicie una consulta nueva.

### Actualización de búsquedas

La acción **Actualizar** del lector envía `refresh=1` para las consultas de búsqueda. Se evita servir un acierto anterior y se pueden reunir solicitantes concurrentes de la misma cuenta. La [prueba de dos procesos](../scripts/workspace-qa/reader-refresh-redis.cjs) conserva el resultado de la búsqueda iniciada más tarde que consiguió terminar correctamente. Las reservas y publicaciones condicionales usan Redis y un orden por clave. Un resultado vacío confirmado al actualizar retira la respuesta anterior. Una cancelación o error no la invalida.

Con una réplica que ya tenía un acierto local, este puede seguir leyéndose allí hasta su vencimiento o una actualización explícita. El orden compartido requiere que Redis esté disponible y soporte las operaciones de ordenación. No hay una garantía distribuida equivalente con solo la caché de proceso. La prueba usa la red de forma local y resultados de búsqueda ficticios.

### Cambio de memoria durante una lectura

[El recorrido de dos procesos](../scripts/workspace-qa/reader-memory-postgres.cjs) mantiene en PostgreSQL las preferencias y las entradas de memoria. Mientras una réplica espera la página ficticia, otra modifica, borra o desactiva los recuerdos por HTTP. Se comprueba la entrada al proveedor programado, la consulta del historial sin otro envío y la omisión de datos cuando falla o vence la revalidación. La autenticación y las páginas están simuladas. Los mensajes de este recorrido residen en memoria.

El mismo recorrido provoca una edición remota al comprobar el presupuesto de contexto y entre dos intentos del servicio de streaming. Con el primer intento fallido y el permiso intacto deben observarse dos llamadas al transporte ficticio. Tras una edición que invalida el índice, solo una. El turno rechazado se cierra sin una respuesta de éxito ni una segunda escritura. Las [pruebas de preparación](../backend/tests/memory-turn-permission.test.js) y de [reutilización del contexto](../backend/tests/memory-prompt-reuse.test.js) cubren también las herramientas, los cambios de proveedor, la preparación de imágenes y el paso siguiente a una observación personal. No comprueban el comportamiento de un SDK remoto en producción.

Para un índice personal no vacío se comprueba la revisión tras la lectura web y antes de la entrega. En un chat sencillo se hace una comprobación de revisión antes de la entrega. Otras etapas, una nueva llamada del agente o los reintentos pueden requerir más comprobaciones. Un bloque ya descartado no obliga a consultar otra vez esa revisión.

La comprobación abarca las revisiones de hasta doce elementos incluidos en el índice y la preferencia vigente. Una revocación posterior a la consulta final no puede retirar datos que ya recibió un proveedor. El historial explícito del chat tiene un ciclo de vida separado. Apagar y volver a encender entre consultas en otra réplica puede dejar la misma preferencia al final.

### Contador de memoria al cambiar de cuenta

Las pruebas [de aislamiento](../tests/lib/memory-isolation.test.ts) mantienen pendiente la respuesta de una cuenta mientras se muestra la de otra. Con la identidad pendiente, el contador permanece vacío y no consulta el servidor. La prueba [del cliente](../tests/lib/memory-status-request.test.ts) intercepta `fetch` y comprueba dos cabeceras `X-Memory-Account` distintas para la misma URL, sin caché. También exige cero envíos sin un propietario válido. La cabecera expresa la cuenta esperada. La autenticación y el control de acceso siguen a cargo del servidor.

### Búsqueda dentro de la memoria

- [La ruta HTTP](../backend/tests/workspace-memory.test.js) y [la herramienta del agente](../backend/tests/memory-tools.test.js) aceptan hasta 200 unidades UTF-16 de texto, o una URL completa de hasta 400. Las rutas de las URL distinguen mayúsculas. Una consulta inválida se rechaza íntegra.
- [Las pruebas de PostgreSQL](../scripts/workspace-qa/memory-postgres.cjs) cubren tildes precompuestas y combinadas, siglas, consultas en otros alfabetos, filas por encima de los primeros 300 registros, temas y aislamiento de conversaciones y cuentas. La consulta parametrizada usa la función nativa `normalize` sobre UTF-8 en PostgreSQL 16 y 17. Selecciona hasta 300 candidatos y vuelve a ordenarlos en el servicio. Las pruebas sin SQL usan un adaptador en memoria limitado a 2.000 candidatos. El nivel léxico omite filas sin coincidencia, aunque sean recientes. Las siglas sin palabras largas y las URL exactas omiten la consulta vectorial.

### Revisión antes de recordar una respuesta

- [Pruebas de componente](../tests/components/remember-answer.test.tsx) simulan el servicio. Comprueban doble clic, cambios de cuenta, chat, mensaje o estado, recibos inesperados, vigencia de enlaces y errores sin contenido en telemetría.
- [Pruebas de navegador](../e2e/remember-answer.spec.ts) usan el historial ficticio, Chromium y la ruta Express de memoria con autenticación y persistencia simuladas. Verifican el segundo pasaje repetido, los límites, cancelar, el borrador del chat, el cuerpo y la cuenta del único envío, un rechazo por identidad y un reintento. En el grupo [`memory-ui`](../scripts/workspace-qa/memory-browser.spec.cjs) se pierde el acuse de un 201 tras la escritura real en PostgreSQL. Se contrasta la fila, la revisión devuelta por otra instancia, el contador, la prioridad y la fecha antes y después del segundo envío manual. La deduplicación depende de que el recuerdo siga presente con la misma identidad y categoría. Un borrado intermedio o un cambio de categoría son operaciones distintas.

### Informe y presentación desde las fuentes

[El recorrido del lector](../e2e/reader-comparison.spec.ts) compara páginas ficticias en Chromium. Incluye un pasaje repetido, una redirección, una lectura parcial, un fallo de red con reintento y dos fuentes con el mismo destino. Descarga DOCX, PPTX, XLSX y RIS, corrige la síntesis de la copia Word y una nota del presentador de la copia PowerPoint. Exige conservar el cuaderno y el mensaje del chat, sin repetir lecturas ni subir documentos.

Con `SIRA_TEST_LIBREOFFICE=1`, el caso de escritorio convierte el DOCX y el PPTX a PDF e invoca [un verificador independiente](../scripts/workspace-qa/check-reading-slides.py). Necesita Writer, Impress, pdftotext, PyMuPDF y python-pptx. Revisa las llamadas de Word, las posiciones de las formas, la correspondencia de las notas con las diapositivas y la separación entre el guion y el contenido proyectado. [Los casos de formato](../tests/lib/reader-notebook.test.ts) también comprueban textos largos, enlaces pasivos y cortes de grafemas en la presentación. El lector de prueba recibe respuestas programadas.

### Cola de documentos

Con Redis 7 (`redis-server` y `redis-cli`), las herramientas de Office y las dependencias del backend, se puede probar la cola en Linux con un usuario sin privilegios.

```sh
node scripts/workspace-qa/check.cjs redis
```

[La prueba](../scripts/workspace-qa/document-redis.cjs) crea Redis en un directorio nuevo, sin escucha TCP ni persistencia. Simula la pérdida de una confirmación después del envío real, comprueba los resultados de BullMQ por cuenta y chat y cuenta las escrituras. Interrumpe un proceso tras una escritura ficticia y comprueba que su sustituto detecte el bloqueo abandonado sin repetir la tarea. Para ese caso acorta el plazo de bloqueo y el intervalo de comprobación. Como control negativo, dos trabajos distintos con un texto idéntico deben registrar dos escrituras.

Otra ejecución lanza un trabajador independiente que recibe instrucciones simuladas de modelo y produce un DOCX local. El proceso principal comprueba el registro de la entrega, la integridad del ZIP y el texto mediante python-docx. El transporte de progreso se desconecta deliberadamente. Un segundo recorrido lanza el servidor Express y un trabajador en procesos distintos. Envía dos POST concurrentes a `/api/doc/generate` con una sola clave. Exige una admisión, un conflicto, un único intento de BullMQ y un archivo guardado para el titular del chat. Contrasta el resultado con `GET /api/doc/receipt` y con la repetición del POST. Verifica que liberar la conexión al terminar deja Redis disponible para otras tareas.

Redis, BullMQ, las rutas de documentos y los archivos de Word se ejecutan localmente. La identidad, la cuota, el historial de mensajes y las respuestas del modelo son ficticios en este grupo. La recepción del archivo en un servidor remoto y la calidad de las decisiones de un modelo requieren pruebas aparte.

### Entrega de Word en varios procesos

Para la [prueba de servidores](../scripts/workspace-qa/document-cluster.cjs) se necesitan los requisitos de Redis, PostgreSQL con pgvector, un cliente Prisma generado y las herramientas de Office. La [prueba de interfaz](../scripts/workspace-qa/document-browser.spec.cjs) usa además Chromium y una compilación local de Next actualizada.

```sh
node scripts/workspace-qa/check.cjs documents
node scripts/workspace-qa/check.cjs build
SIRA_TEST_CHROMIUM=/usr/bin/chromium node scripts/workspace-qa/check.cjs documents-ui
```

Dos procesos Express comparten una cola, un directorio de descargas y una base temporal con los campos de `chats` y `messages` usados por el recorrido. El segundo servidor debe poder descargar el Word. Tras cerrar los procesos, otro servidor consulta el comprobante sin iniciar el trabajador. También se comprueba el rechazo de un historial modificado y de un chat que cambió de propietario.

En `documents-ui`, Chromium envía el pedido desde el chat. En escritorio se retiene la respuesta del modelo simulado tras la lectura del documento para comprobar los pasos por SSE, la ausencia de descargas prematuras y la ausencia de mensajes sin confirmar. En móvil se suprimen todas las notificaciones del trabajador, se interrumpe la respuesta HTTP tras el guardado y se exige un solo GET desde el otro servidor. La cola permite recuperar los pasos terminados de herramientas conocidas mediante su identificador, su tipo, el número de iteración y el estado. Esta proyección omite argumentos y resultados textuales. El trabajo contiene los datos de entrada necesarios para ejecutarlo. Los dos casos comprueban el registro de pasos, la copia descargada byte por byte, la integridad ZIP y el texto del Word. El inicio de sesión, el catálogo de modelos, la cuota y la lista lateral de chats son simulados. El generador local recibe llamadas de herramientas programadas. Estos casos no miden la capacidad de un modelo para entender pedidos libres.

Un control provoca el fallo de la segunda inserción en PostgreSQL tras escribir el Word. El cliente recibe la copia disponible y una advertencia. La transacción debe dejar cero mensajes y una repetición con la misma clave no debe generar una segunda copia. La protección frente a una operación sin confirmar dura hasta 24 horas si se conserva el registro de coordinación. No protege ante el borrado de ese registro, el uso de otra clave o la pérdida simultánea de ambos almacenes. Los turnos antiguos sin clave mantienen su comportamiento.

## Crear, modificar y reabrir las 48 extensiones

[El caso de espacios en OpenDocument](../tests/lib/document-opendocument-spacing.test.ts) comprueba las marcas nativas de texto, estilos, enlaces, límites, contenido oculto y una matriz con saltos dentro de una celda. [El recorrido de Studio](../e2e/document-studio.spec.ts) crea un ODT, un ODS y un ODP con espacios consecutivos y tabulaciones. Tras editar y descargar, lee `content.xml` con un analizador independiente, vuelve a abrir las dos copias y compara el texto con espacios y saltos exactos. La relectura de Studio y el análisis del paquete se distinguen de una comprobación visual en Writer, Calc o Impress.

Después de `build`, ejecuta `node scripts/workspace-qa/check.cjs formats`. Es un recorrido opcional en Chromium. Requiere Python 3.11 o posterior con python-docx, python-pptx, openpyxl, PyMuPDF y PyYAML, más Pandoc, pdftotext y un intérprete con nbformat. Este último se busca en `/usr/bin/python3` y admite la variable `SIRA_TEST_NBFORMAT_PYTHON`.

- La [prueba de interfaz](../scripts/workspace-qa/formats-browser.spec.cjs) recorre todas las opciones visibles. Para cada una crea una ficha de biblioteca ficticia, descarga el original, abre el archivo, cambia la sede y vuelve a abrir la descarga revisada. En PDF añade una página con la corrección. Comprueba por separado que se conserva el borrador y que no se invocan las rutas observadas de adjuntos, generación, chat y memoria. La sesión y esas rutas son simuladas.
- El [control independiente](../scripts/workspace-qa/check-format-pairs.py) lee las dos descargas. Compara párrafos, hojas, diapositivas, páginas, celdas de cuaderno, XML o texto según el caso. Debe detectar once alteraciones deliberadas. Incluyen una copia idéntica, un párrafo extra, una cifra distinta en otra fila, un título alterado en otra diapositiva, un número convertido en texto o una hoja adicional en XLSX, una tabla extra en DOCX, una forma desplazada en PPTX, un valor incongruente en ODS, una celda de código convertida en Markdown y un rectángulo que oculta el texto original en PDF. En este último caso compara también la primera página renderizada.
- El directorio temporal de esa ejecución contiene `examples/` y `formats.csv` con los tamaños, los lectores y ambas huellas SHA-256. No se ejecutan scripts ni celdas. La comprobación del texto y la estructura no certifica el aspecto de todas las páginas, la semántica de un programa ni la importación en aplicaciones de terceros.

## Repetir la comprobación

Usar una copia desechable de confianza, sin configuración de entorno del producto. El ejecutor depende de los paquetes fijados en ambos archivos de bloqueo, del cliente Prisma generado para las pruebas y de las herramientas locales. No instala paquetes ni descarga navegadores. Los grupos opcionales de persistencia usan servicios desechables locales. No ejecutar al mismo tiempo que Next en desarrollo o que otro proceso que genere `.next`, `.test-dist` o `public/code-editor`.

El entorno de referencia es Linux con Node 24, Git, Chromium, Python 3, python-docx, python-pptx, openpyxl, pandas 2, pyreadstat 1.3.6, narwhals 2.10.1, NumPy, SciPy, Pillow, lxml, PyMuPDF, Poppler, fuentes DejaVu y LibreOffice en la ruta de ejecución (`soffice`). Hay pruebas que convierten documentos y comparan los resultados. Conviene reservar tiempo y memoria para los procesos de Office y la compilación de Next.

Desde la raíz del repositorio, con las dependencias ya preparadas, se puede ejecutar la batería en orden.

```sh
SIRA_TEST_CHROMIUM=/usr/bin/chromium SIRA_TEST_LIBREOFFICE=1 npm run test:workspace -- all
bash scripts/verify-ui-lock.sh
git diff --check
```

Para comprobar una sola parte o reproducir un fallo, los siguientes comandos son independientes salvo la compilación previa que requieren `ui`, los grupos con sufijo `-ui` y `formats`. Las pruebas que crean bases de datos o colas necesitan los binarios locales indicados en cada sección.

```sh
node scripts/workspace-qa/check.cjs types
node scripts/workspace-qa/check.cjs contracts
node scripts/workspace-qa/check.cjs unit
node scripts/workspace-qa/check.cjs backend
node scripts/workspace-qa/check.cjs statistics
node scripts/workspace-qa/check.cjs historical
node scripts/workspace-qa/check.cjs browser
node scripts/workspace-qa/check.cjs build
SIRA_TEST_LIBREOFFICE=1 node scripts/workspace-qa/check.cjs ui
node scripts/workspace-qa/check.cjs backend tests/ai-generate-coding-http.test.js
node scripts/workspace-qa/check.cjs ui document-edit-recovery.spec.ts coding-permissions.spec.ts
node scripts/workspace-qa/check.cjs ui agent-task-retry.spec.ts
node scripts/workspace-qa/check.cjs retry-ui
node scripts/workspace-qa/check.cjs greetings
node scripts/workspace-qa/check.cjs turns
node scripts/workspace-qa/check.cjs queue-ui
node scripts/workspace-qa/check.cjs receipt-ui
node scripts/workspace-qa/check.cjs reader-ui
node scripts/workspace-qa/check.cjs text-ui
node scripts/workspace-qa/check.cjs apps-ui
node scripts/workspace-qa/check.cjs coding-recovery
node scripts/workspace-qa/check.cjs burst
```

- Cada ejecución imprime su directorio temporal al inicio. El archivo `summary.json` recoge resultados por fase, duración, código de salida y recuentos disponibles. Los registros de cada fase y las capturas de fallos se quedan allí. Un fallo queda registrado en el grupo correspondiente. La opción `full` continúa con los demás grupos independientes salvo que se detecte un intento de conexión bloqueado. Si falla la compilación, se omiten los grupos que dependen de ella. Comprueba los recuentos de pruebas omitidas y canceladas antes de interpretar los totales.
- `types` comprueba el proyecto TypeScript. `contracts` compila los contratos de Node con `tests/tsconfig.json` y selecciona los archivos de prueba a partir de los fuentes. Excluye pruebas de despliegue, secretos, pagos y otros grupos ajenos al recorrido. `unit` usa la configuración Vitest del proyecto para componentes y bibliotecas. Son conjuntos con objetivos distintos.
- `backend` y `ui` están delimitados por [backend.txt](../scripts/workspace-qa/backend.txt) y [ui.txt](../scripts/workspace-qa/ui.txt). Solo aceptan subconjuntos de sus respectivas listas. Al añadir un caso en otro archivo hay que incluirlo expresamente en la lista que corresponda.
- En `backend`, `backend-pdf-latency` ejecuta en serie los dos archivos que miden pausas de PDF antes del resto en paralelo. El umbral sigue siendo inferior a 250 ms por pausa y se mide el tiempo transcurrido. El texto de entrada simulado se monta antes de medir la separación de páginas y la selección para OCR. Después, `backend-deadlines` ejecuta en serie los archivos que comprueban el límite de tiempo del agente y la segunda lectura de títulos cortos de PDF. El resto se ejecuta con dos trabajadores. Los tres pasos conservan los plazos y las comprobaciones de las pruebas originales. Cada archivo de la lista se ejecuta una vez. El fallo de cualquiera de los pasos marca todo el grupo como fallido.
- `statistics` crea un SAV y un XLSX en almacenamiento temporal, vuelve a leer los 400 valores por la ruta de seguimiento del chat, prueba un binario dañado y coteja los cálculos locales con NumPy y SciPy. La recuperación de objetos remotos está simulada. El grupo `backend` incluye la validación de los pares de archivos al generar y editar. Se usan las [versiones de CI](../.github/workflows/ci.yml) en el Python que aparece primero en `PATH`. La lectura binaria usa pyreadstat. Para validar sintaxis en IBM SPSS hace falta una ejecución aparte.
- `browser` ejecuta el recorrido local del navegador y la apertura e impresión de un informe HTML en Chromium. `build` prepara el editor local y compila el cliente optimizado. `ui` arranca su propio Next en 127.0.0.1, puerto 3431 o el valor de `SIRA_QA_PORT`. Rechaza reutilizar un servidor en marcha. Playwright usa dos trabajadores y cero reintentos.
- `SIRA_TEST_EPUB=1` solicita comprobaciones independientes con Pandoc y PyMuPDF en `unit` y `ui`. Tras compilar, `SIRA_TEST_EPUB=1 node scripts/workspace-qa/check.cjs ui document-epub.spec.ts` añade dos libros generados por Pandoc y contrasta textos e índices. Solo usa libros sintéticos. El lector de Pandoc se ejecuta con `--sandbox`.
- `SIRA_TEST_NBFORMAT=1` activa una segunda lectura de cuadernos ficticios. Requiere Python 3 con `nbformat` en `/usr/bin/python3`. La comprobación de esquema y reapertura usa `-I -B` sin iniciar un kernel. Para repetirla tras compilar, ejecuta `SIRA_TEST_NBFORMAT=1 node scripts/workspace-qa/check.cjs ui document-notebook.spec.ts`. El mismo indicador habilita el lector independiente en `unit`. Sin él se conserva la lectura del producto y la comprobación del JSON de cada copia.
- `SIRA_TEST_LIBREOFFICE=1` solicita conversión real en las pruebas de copia desde un adjunto. Determinados tests del backend invocan las herramientas de Office por su cuenta. La variable no certifica una conversión ni sustituye la inspección de los archivos obtenidos.
- La ejecución crea un entorno de variables reducido y un directorio personal temporal. El control de conexión TCP de Node verifica los destinos locales y rechaza los demás. Una prueba previa utiliza un transporte simulado. Chromium recibe reglas de resolución local. Estas medidas no forman un aislamiento de sistema operativo ni cubren todas las llamadas nativas, resolución DNS o procesos externos. Para prohibir toda salida se necesita también aislamiento de red del entorno.

### Comprobaciones históricas

El grupo opcional [historical](../scripts/workspace-qa/historical.txt) conserva 47 archivos de pruebas de versiones anteriores. Se ejecuta por separado de `all` y devuelve un código de salida distinto de cero cuando falla. En la primera comparación con el árbol de Word `4ce7b3b7` se reprodujeron los mismos 305 nombres de prueba fallida en ambas copias. Hay comprobaciones de código fuente sobre nombres de modelos, rutas, texto literal y funciones antiguas, además de pruebas de comportamiento. Esa coincidencia permite distinguir la deuda heredada. Para resolver cada caso hay que comprobar el requisito vigente y reproducir el efecto antes de cambiarlo. Se conserva el detalle de los fallos en `historical.log` dentro del directorio temporal de la ejecución.

La batería principal del servidor incluye [un banco de 100 documentos](../backend/tests/document-pipeline-100.test.js) con datos ficticios. Guarda el resultado de cada caso en un subdirectorio `sira-document-bank-*` e invoca [lectores independientes](../scripts/workspace-qa/check-documents.py). Se pueden volver a abrir usando `python3 -B scripts/workspace-qa/check-documents.py RUTA_DEL_BANCO`. La lectura verifica estructuras, contenido de control y huellas de los archivos guardados. La generación local usa material sintético y no acredita calidad editorial, procedencia de datos de terceros ni compatibilidad universal con Office.

### Primera carga y cambio de sesión

[El transporte del historial](../tests/lib/chat-recovery-deadlines.test.ts) retiene el cuerpo después de las cabeceras y usa tiempo simulado para distinguir un segundo GET correcto del agotamiento de tres intentos de 30 segundos. El [control del proveedor del chat](../tests/lib/chat-turn-single-retry-path.test.tsx) retiene la primera página durante un cambio de cuenta y distingue una lista realmente vacía de una respuesta incoherente. En [Chromium](../e2e/chat-work-pages.spec.ts), primero falta la lista y luego llega una página equivocada. El tercer GET correcto se retiene para revisar la barra lateral, la búsqueda y el borrador. Se cuentan las peticiones con respuestas locales.

[Inicio de agentes](../e2e/workspace-startup.spec.ts) retiene la respuesta de perfil y cuenta los cuerpos de JavaScript servidos por el Next local. Comprueba que se pide el módulo del chat una vez, con la sesión aún en verificación, sin revelar datos de la cuenta. La medida no incluye cabeceras ni equivale a tráfico comprimido o a latencia en producción. [La prueba de cambio de sesión](../e2e/workspace-session-boundary.spec.ts) invalida la sesión desde otra pestaña, espera la confirmación del perfil y comprueba la separación del borrador y los turnos. Las API de cuenta son simuladas.

### Grabar y cerrar una muestra de voz

[La prueba de voz](../e2e/voice-reference-layout.spec.ts) usa el dispositivo sintético de Chromium, un `MediaRecorder` del navegador y respuestas locales. Comprueba el intervalo de 10 a 19 segundos para detener manualmente la grabación, la liberación de las pistas al cerrar el diálogo y el descarte de la toma cancelada. En otro caso suspende los avisos de animación y observa si se libera la pista al vencer el límite de 20 segundos. También simula una denegación de permiso de un diálogo anterior durante una segunda toma. No transmite audio a un servicio de voz real.

## Qué ejercita cada recorrido

| Caso | Código que se ejecuta | Límites de la evidencia |
| --- | --- | --- |
| [Reintento tras un fallo de contexto](../e2e/stopped-reply.spec.ts) | En Chromium a 320, 390 y 1366 px el único botón repite el cuerpo original, sin `DELETE`, segundo eco de la pregunta ni aviso de pago. Cambiar el permiso o enviar otra pregunta impide el reintento antiguo. | Se simula la API. Los [controles del borrador](../tests/lib/context-retry.test.ts) comprueban identidad, permisos, caducidad y cambios en los archivos o herramientas. |
| [Conflicto de identidad](../scripts/workspace-qa/agent-history-http.cjs) | Al restaurar la tabla se lanzan dos peticiones iguales al mismo proceso. Solo una edita y prueba el archivo. Prisma observa un par pregunta/respuesta y cinco acciones. Cambiar la instrucción o el permiso con la misma clave da 409 y fallar las dos lecturas de identidad da 503. Se analiza la respuesta JSON completa para detectar si el cierre escribe SSE sobre el error. | Cuenta llamadas a un modelo programado y a la función de consumo sustituida. Los dos clientes de base de datos no representan dos procesos de generación. |
| [Contexto y parada antes de generar](../scripts/workspace-qa/agent-history-http.cjs) | Un bloqueo exclusivo local en la tabla de asistentes retiene la lectura. `pg_locks` todavía muestra un lector esperando cuando se cierran el flujo y su seguidor. La repetición por `X-Stream-Cursor` y por identidad no cambia el archivo ni añade actividad o consumo. Se comprueba también la eliminación del chat antes de admitir, durante la preparación y la exclusión de archivos y asistentes retirados. Una tabla ausente provoca un error de contexto. | La lectura pendiente puede terminar tras la parada. El guardado usa otras conexiones del grupo. Queda por probar la saturación de todas las conexiones. La identidad y el modelo son ficticios. El control de cuota ya se había consultado una vez antes de detener. |
| [Respuesta y actividad de Coding](../scripts/workspace-qa/agent-history-http.cjs) | Petición HTTP al generador con edición y prueba en un proyecto temporal. Un segundo cliente Prisma observa la respuesta y el historial. Una restricción de prueba hace fallar la persistencia detallada y queda el resumen. La recuperación del flujo por cursor conserva archivo, consumo y contadores de acciones en los dos casos. | Ambas variantes de PostgreSQL. La autenticación, la vinculación del proyecto, el modelo y la cuota son dobles locales. No cubre la reinicialización del proceso, la facturación ni el navegador. |
| [Historial en PostgreSQL](../scripts/workspace-qa/agent-trace-postgres.cjs) | Dos clientes Prisma y las migraciones de `agent_steps` y `trace_id`. Dos escrituras simultáneas dejan 85 pasos, una sola proyección y 84 acciones visibles por HTTP. Comprueba que una escritura fallida deje el resumen adjunto a la respuesta. Rechaza alterar el paso 85 al reintentar y acepta completar con los datos originales una vez. Prueba propietarios distintos y la eliminación lógica de la respuesta o el chat. | Las tablas base son mínimas y el actor es ficticio. No prueba el inicio de sesión ni la base de producción. Corre con `postgres` y `postgres-current`. |
| [Transmisión de pasos](../backend/tests/stream-response-headers.test.js) | Express, compresión y cliente HTTP real. El servidor espera a que el cliente lea el primer evento antes de enviar el final. También comprueba la caché privada y gzip para JSON. | Conexión de bucle local, sin CDN ni proxy de producción. |
| [Buscar en pestañas](../e2e/reader-local-search.spec.ts) | Chromium abre tres pestañas, elige la segunda coincidencia, compara la posición DOM y retoma una copia tras desactivar la red del contexto. Cuenta las entradas a Express y las tres solicitudes de lectura iniciales. | La página inicial del cliente se carga en línea desde localhost. El actor y las fuentes son ficticios. El artículo largo con enlaces y 14 pasajes usa una respuesta interceptada. |
| [Retomar lecturas](../e2e/reader-recovery.spec.ts) | IndexedDB real en Chromium con datos ficticios. Guarda tras confirmación, recarga, recupera pestañas, filtros y la segunda cita repetida. Cuenta solicitudes. Prueba conflictos entre ventanas, aislamiento por cuenta y chat, posición y almacenamiento bloqueado. La búsqueda usa Express con proveedor simulado. Los casos solo de almacenamiento usan respuestas locales. |
| [Pestañas del lector](../e2e/reader-tabs.spec.ts) | Navegación en Chromium sobre el cliente compilado y Express local. Filtros, aislamiento, cierre, historial, posición, comparación sin recarga y límite de seis pestañas. | Respuestas web ficticias. Las pruebas que retienen o alargan una respuesta la sustituyen en Playwright. |
| [Búsqueda y memoria](../e2e/generate-http.spec.ts) | Chromium, lector, memoria, Express, generación SSE, recuperación, historial y descarga DOCX. Se cuenta cuántas veces se invoca la generación. | Sesión, base, buscador y modelo de prueba. No mide calidad de resultados públicos ni disponibilidad de los proveedores. |
| [PDF](../backend/tests/document-pipeline-pdf-readback.test.js) | Incrusta fuentes, comprueba caracteres en orden, vuelve a leer tablas de varias páginas y detiene una entrega con importe alterado. | La lectura ignora diferencias de espacio. Las fuentes locales limitan los alfabetos disponibles. Si cambia el texto, se ofrecen Word y HTML como alternativas. |
| [Informe HTML](../backend/tests/report-html-browser.cjs) | Abre los bytes generados en Chromium a 1280, 390 y 320 px. Comprueba enlaces de teclado, tabla desplazable, código inerte e impresión a PDF con relectura. | Página interceptada con datos ficticios. Sin servicios externos. |
| [Navegador](../e2e/browser-loopback.spec.ts) | Chromium para el usuario y para las páginas locales, órdenes de navegación, DOM y control del destino. | Página sintética, escritorio de prueba y servicios simulados. Sin cuentas ni navegación externa. |
| [Investigación y cola](../e2e/chat-followup-queue.spec.ts) | Turnos consecutivos, rehidratación, controles de parada y exportación de investigación. | Combina respuestas de red controladas con casos que arrancan Express. No acredita entrega distribuida en varios servidores. |
| [Edición Word](../e2e/document-edit-recovery.spec.ts) | Carga de un DOCX artificial, edición, desconexión, recuperación, parada, descarga y comprobación del XML. | Sesión y almacenamiento de prueba. Los efectos contados se refieren a ese proceso. |
| [Tablas de Word](../e2e/document-tables.spec.ts) | Selección del segundo párrafo idéntico, importación, historial en dos niveles, descarga y reapertura de un DOCX con tablas contiguas. Con LibreOffice habilitado, [python-docx y PyMuPDF](../scripts/workspace-qa/check-word-tables.py) comprueban ambas tablas y la ubicación de las celdas. | El evento de pegado se sintetiza en Chromium. La revisión de página usa LibreOffice en Linux. Falta revisar con Word de escritorio. |
| [Filas de Excel](../e2e/document-rows.spec.ts) | Vista previa, dos hojas, deshacer, fórmulas, descarga y reapertura a 320, 390 y 1440 px. Con `SIRA_TEST_LIBREOFFICE=1` se comprueban los tipos de celda y los totales recalculados por Calc con [openpyxl](../scripts/workspace-qa/check-sheet-rows.py). [Casos de rechazo y referencias](../tests/lib/document-studio-rows.test.ts). |
| [Libros EPUB](../e2e/document-epub.spec.ts) | Chromium, capítulos repetidos, copia nativa, rechazo de cifrado y etiquetas de navegación. [Casos de formato](../tests/lib/document-studio-epub.test.ts) con orden físico invertido y bytes de ilustración. | Solo libros adaptables compatibles. Las lecturas externas son opcionales. No se certifica conformidad completa con EPUBCheck. |
| [Cuadernos de Jupyter](../e2e/document-notebook.spec.ts) | Chromium, edición local de celdas, descargas, reapertura, salidas inertes y borrado opcional. [Pruebas de formato](../tests/lib/document-studio-notebook.test.ts) para 4.0 a 4.5. | El lector de Python es opcional. Sin ejecutar código de celdas, probar una interfaz de Jupyter ni usar una cuenta. |
| [Edición local](../e2e/document-studio.spec.ts) y [copia de adjuntos](../e2e/document-attachment-copy.spec.ts) | Edición en el navegador, descargas y comprobaciones de las copias. Parte de la batería usa rutas de archivos de Express. | No prueba todos los documentos reales de cada suite ni la compatibilidad de plantillas arbitrarias. |
| [Búsqueda en Coding](../e2e/coding-search.spec.ts) | Chromium, Monaco, Express, Git temporal, cliente del ejecutor y proceso de lectura. Se editan bytes UTF-8 con marca inicial y saltos de Windows, se preserva otra pestaña y se comprueba el rechazo por cambio de revisión. | Cuenta, transporte del ejecutor y bloqueo de base de datos simulados. El servicio Bun y el aislamiento de usuarios del sistema requieren su propio entorno. |
| [Coding](../e2e/coding-permissions.spec.ts) y [editor](../e2e/chat-code-workspace.spec.ts) | Permisos, revisión de diferencias, edición, Git temporal, detección de conflictos y guardado condicional. | Modelo programado, almacenamiento, autenticación y cliente del ejecutor de prueba. No abre repositorios remotos ni publica cambios. |
| [Contratos de análisis](../e2e/document-analysis-quality-contract.spec.ts) | Aserciones directas desde el ejecutor de Playwright. | Excluir del recuento de recorridos reales de interfaz. |

Los resultados locales corresponden a esta selección. El siguiente nivel requiere un entorno autorizado con PostgreSQL, Redis, dos procesos de aplicación, almacenamiento privado, trabajador de documentos, navegador aislado y un ejecutor de proyectos compatibles. Comprobar reinicios durante las entregas, dos sesiones simultáneas, permisos vencidos, reintentos de colas y cancelaciones al cambiar de dispositivo. Cualquier prueba de proveedor real requiere su propio entorno de prueba separado.
