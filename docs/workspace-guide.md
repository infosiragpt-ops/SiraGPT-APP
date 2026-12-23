# Trabajar en Sira

Abre `/agentes` y elige **Chat agéntico** o **Coding**. Puedes cambiar de modo dentro de la conversación. Un saludo o una pregunta sencilla admite una respuesta directa. Para una tarea larga, **Planificar** deja que revises el enfoque antes de pedir la ejecución.

Cuando se crea el chat, puedes preparar el mensaje siguiente o cambiar de modo. La elección se aplica al próximo envío. El que está en curso conserva su modo. Para recuperar el borrador de texto vuelve al mismo chat con la misma cuenta en este navegador. Guardar un borrador local requiere espacio disponible en el navegador. Descarga los archivos que quieras conservar antes de cerrar sesión.

Si el primer mensaje tarda en abrir un chat y ya pasaste a otro, busca la respuesta en la conversación de origen. El nuevo borrador puede tener sus propios adjuntos y habilidades. Las habilidades elegidas para un envío se retiran de ese cuadro al aceptar el mensaje. Una selección que hagas después se conserva para el próximo turno.

## Elegir qué puede hacer el agente

Revisa el permiso en el cuadro de mensaje antes de enviar. **Solo lectura** permite conversar sin ejecutar herramientas. **Protegido** pide aprobación para escribir. **Acceso completo** amplía las acciones disponibles en esta pestaña. El servidor conserva sus propios controles.

La elección corresponde a la cuenta y la pestaña. Con el almacenamiento bloqueado o ilegible, Sira puede mostrar **Solo lectura**. Si decides cambiarlo, comprueba la selección después de recargar. Cuando el navegador impide guardar y borrar, el cambio puede durar solo mientras tengas la página abierta.

## Detener una respuesta

Pulsa **Detener** en el cuadro de mensaje. Si alcanzaste a ver texto, puedes copiarlo o elegir **Más acciones → Crear documento**. El aviso **Generación detenida** queda fuera de la copia. Si la respuesta aún estaba vacía, solo verás el aviso.

Al cambiar de pestaña, vuelve al mismo chat para revisar el resultado guardado. Si ves **Vista detenida**, el dispositivo dejó de mostrar la respuesta, pero falta confirmación del servidor. Comprueba el historial antes de repetir un encargo que tenga efectos externos. Detener la generación no revierte acciones ya ejecutadas.

Si aparece **Se perdió la confirmación de la acción**, revisa el destino antes de volver a pedir el cambio. Para un trabajo en cola, abre el chat y busca la entrega. El aviso puede aparecer aunque el cambio ya se haya guardado. El agente detiene ese turno para evitar repetirlo.

Si una acción requiere tu autorización, revisa su descripción y sus argumentos antes de aceptarla. Cerrar una pestaña puede dejar una aprobación pendiente. Para cancelar la tarea activa, usa **Detener**. Una aprobación guardada para una tarea reanudada solo sirve para la acción indicada.

Si falla la carga de la conversación antes de empezar, **Reintentar** vuelve a enviar el último pedido con sus archivos y opciones originales. Funciona en la pestaña que lo envió, mientras conserves el borrador y los permisos. Si el pedido ya no es el último o cambiaste los permisos, revisa la instrucción y envíala de nuevo. Si se indica que Sira no pudo comprobar una ejecución anterior, revisa el historial antes de repetir la acción.

Si ves **Comprobar historial**, el trabajo pudo iniciarse. Ese botón consulta la conversación sin repetir la acción. Si encuentra la respuesta del pedido original, la muestra en su sitio y conserva los mensajes posteriores. Si sigue pendiente, revisa los archivos antes de pedir otra edición. Cuando el identificador del envío corresponde a una instrucción distinta, se desactiva el reintento.

El historial puede conservar un resumen de las acciones aunque haya fallado el guardado de los detalles. En ese caso verás hasta los primeros 80 pasos, con sus estados. Revisa el resultado en el proyecto antes de volver a pedir el cambio.

Despliega **Actividad del agente** o la duración de la respuesta para repasar los pasos. Al terminar, si hay al menos cuatro acciones de varios tipos, usa **Tipo de acción** para reunir las de lectura, edición o verificación. Si tienen distintos resultados puedes elegir, por ejemplo, **Denegadas**. Cambiar de tipo quita el filtro de resultado. **Ver todas las acciones** consulta el detalle guardado sin ejecutar herramientas.

Si el agente se detiene porque repitió una acción, alternó dos herramientas sin avanzar o agotó los pasos, revisa la última acción en **Actividad del agente**. Para continuar, indica qué falta y qué versión del archivo debe usar. Esos límites detienen también la generación automática de una nueva copia.

## Revisar lo que quedó en cola

Si envías otro mensaje mientras Sira trabaja, verás el pendiente dentro del mismo chat. Puedes editarlo antes de que le toque el turno. El borrador que escribas a continuación se conserva por separado.

- **Otra pestaña gestiona la cola** indica que esa pestaña coordina los envíos. Si sigue abierta, continúa allí. Si la cierras, vuelve al chat y revisa el historial. La recuperación de un envío reservado requiere que el navegador pueda coordinar las pestañas.
- Si el navegador no puede comprobar una reserva, el envío queda en pausa. Usa **Comprobar entrega** cuando esté disponible. Para un pendiente sin reserva, **Revisar pendiente** recupera el texto sin enviarlo.
- **Comprobar entrega** consulta el resultado de ese mensaje sin volver a pedir el trabajo. Está disponible para un envío pendiente de confirmación en un chat identificado. Dos instrucciones iguales pueden tener respuestas diferentes.
- Si hay una respuesta completa y verificable, Sira la sitúa en el historial y retira ese pendiente. Revisa por separado los demás mensajes en pausa. Si falla la comprobación, consulta el chat y el archivo de destino. Puede haberse guardado una parte del trabajo.
- **Revisar pendiente** devuelve texto y adjuntos disponibles al borrador. Si ya tenías un borrador, se añade a continuación. Enviarlo desde allí crea un pedido nuevo, que podría repetir un trabajo previo. **Quitar** elimina el pendiente local. Para detener la ejecución usa **Detener**.

La cola y el chat admiten hasta 100.000 unidades de texto UTF-16 por mensaje. Algunos caracteres, como muchos emojis, ocupan dos unidades. Si superas el límite, acorta el mensaje o adjunta un archivo. Si un adjunto no está disponible al poner el trabajo en cola, conserva el borrador y comprueba la subida.

Las copias de la cola no están cifradas por la aplicación. Se guardan en el navegador por cuenta e incluyen el texto, las opciones y los datos de los adjuntos ya subidos. No se comparten entre dispositivos. Si falta espacio o el navegador no puede coordinar las pestañas, mantén abierta la actual y guarda tu texto antes de salir. Las entradas recuperadas sin coordinación requieren revisión.

Si Sira no puede confirmar el estado de una edición tras varios intentos, la cola de esa conversación muestra **En pausa**. Vuelve al chat para comprobar si ya hay una entrega. Si aparece **Revisar pendiente**, puedes recuperar el pedido y los adjuntos disponibles en el borrador antes de decidir si lo envías de nuevo.

### Si se pierde la conexión o cambias de cuenta

Si aparece **No se pudo cargar el historial**, elige **Volver a cargar chats** en la barra lateral o en la búsqueda sin texto. Puedes seguir escribiendo mientras se consulta la lista. La acción conserva tu borrador y no envía mensajes.

Si se interrumpe una respuesta en un chat personal, mantén la conversación abierta. Cuando el servidor ofrece reanudar por lectura, Sira solicita la parte pendiente sin reenviar tu pregunta. Si el registro caducó, comprueba el historial antes de iniciar otro encargo. Los proyectos, los espacios compartidos, Coding y algunas consultas especializadas tienen sus propios controles de acceso y recuperación.

Si vuelves a un chat y aparece **Aún falta confirmar la respuesta**, usa **Comprobar entrega**. Se consulta el historial de esa conversación. Si la pregunta se había enviado, espera a que llegue la respuesta. Si el cuadro de mensaje está vacío, **Recuperar borrador** te permite revisar el texto antes de decidir si lo envías. Si ya escribiste algo, guárdalo aparte antes de recuperar el texto anterior. Revisa los archivos y permisos antes de enviar.

El navegador intenta recuperar los envíos recientes de la cuenta activa. Antes de repetir un turno pendiente, consulta el historial de ese chat. Cuando cambia la cuenta, descarta la lectura en curso. Si vuelves a la cuenta anterior, comprueba otra vez el estado. Una entrega pendiente de comprobación puede haber llegado al servidor. Evita copiarla en otro chat hasta revisar el historial.

Las nuevas copias de recuperación tienen una clave por turno y admiten hasta 128 entradas por cuenta y 512 en ese navegador. El límite de espacio del navegador puede alcanzarse antes. Los borradores pendientes contienen el texto del pedido en el perfil de navegador. Evita usar un perfil compartido. La revisión de una entrega pendiente está disponible durante un máximo de 24 horas desde el envío. Si bloqueas el almacenamiento, una orden de detener o eliminar puede quedar registrada solo en esta pestaña. Revisa la conversación antes de repetir una operación tras la recarga.

### Convertir una conversación en una habilidad

Abre el menú del título y elige **Convertir en habilidad**. Si el cuadro del chat nuevo está libre, se prepara una instrucción con el título y el identificador de sesión. Comprueba el texto y la habilidad antes de enviarlos. Si ya estabas escribiendo en el destino, se conserva ese borrador y no se selecciona el creador. El chat de origen mantiene su propio borrador.

Desde **Ajustes → Skills → Descubrir**, usa **Probar** para elegir una habilidad en un chat nuevo. Una habilidad seleccionada se aplica al siguiente envío. Puedes quitarla antes de enviar. Al cambiar de cuenta se descartan las selecciones pendientes y las respuestas tardías del catálogo anterior.

### Reenviar una imagen sin perder el borrador

Abre el menú de la imagen y elige **Reenviar**. Puedes preparar un chat nuevo o elegir otra conversación de la misma cuenta. El menú requiere que siga disponible el identificador del archivo. Si el borrador ya tiene adjuntos, revísalos antes de continuar.

Espera a ver la imagen sobre el cuadro de mensaje. Comprueba el destino y el texto antes de enviar. La X del aviso retira la referencia. Puedes volver al chat de origen y recuperar el borrador que tenías allí. Si cambias de conversación mientras se carga el destino, se descarta el reenvío pendiente.

### Comprobar si se recibió un adjunto

Cuando adjuntas un archivo desde el equipo, la carga queda asociada a esa visita al chat. Cambiar entre Chat y Coding dentro de esa visita conserva la carga. Al ir a otro chat se cancela el trabajo pendiente. Si el servidor ya había recibido el archivo, puede conservar una copia.

Si ves **Comprobar subida**, Sira pudo haber recibido el archivo aunque se cortara la conexión. Vuelve a conectarte y pulsa ese botón. Consulta el recibo sin enviar los datos otra vez. Si elegiste varios archivos juntos, una consulta puede actualizar varios adjuntos. Comprueba el nombre de cada uno antes de enviar el mensaje.

- Mientras aparezca **Sin confirmar** o falte el resultado, espera unos instantes y vuelve a comprobar. **Reintentar subida** vuelve a transferir el archivo. Úsalo si la subida falló y quieres intentarlo de nuevo.
- La consulta está disponible en la pestaña y la visita originales para las subidas habituales que usan recibo. El plazo máximo es de 24 horas. Si quitas el adjunto, recargas o cambias de conversación o de cuenta, puedes perder la opción de consultarlo. Comprueba tus archivos antes de adjuntarlo de nuevo.
- Los archivos grandes que se envían por partes tienen su propio mecanismo de reanudación. Las grabaciones recibidas pueden seguir pendientes de transcripción.

En el chat, los archivos de 8 MiB o más se envían por partes. Un archivo de 20 MiB puede requerir tres transferencias. El tamaño permitido del archivo depende del tipo y de lo que quieras hacer con él. Por ejemplo, que un archivo se pueda subir no garantiza que pueda editarse.

Si se interrumpe una subida por partes en el chat, vuelve a adjuntar el archivo sin modificarlo, desde la misma carpeta, en la misma cuenta, navegador y conversación. El navegador lee el archivo por bloques para identificar su contenido. En archivos grandes puede tardar antes de enviar datos.

- Sira puede omitir partes ya guardadas si conserva la referencia local, el servidor aún tiene los datos y la comprobación coincide. Cambiar el contenido, aunque el nombre y el tamaño coincidan, puede iniciar una subida aparte.
- Si no se puede comprobar la copia, conserva el original y revisa los archivos recibidos antes de volver a intentarlo. El almacenamiento local bloqueado, la falta de Web Crypto o la extracción de audio en el equipo pueden requerir una subida nueva.
- Si ves **Revisar entrega**, el servidor ya no puede confirmar si recibió el archivo. Comprueba tu biblioteca o consulta el chat antes de elegir **Subir otra copia**. **Volver** cierra la pregunta sin transferir el archivo.
- Si el navegador avisa de que el archivo ya se está subiendo, revisa primero la otra pestaña. La segunda acción queda en pausa y no se ejecutará automáticamente.
- Mientras se lee un archivo grande, el porcentaje de **Leyendo archivo** corresponde al dispositivo. **Verificando la copia anterior** comprueba las partes recibidas antes de enviar más. **Confirmando entrega** espera al servidor. Aunque la transferencia haya llegado al 100 %, aún puede faltar la confirmación o el procesamiento.
- En **Proyectos**, los envíos se procesan por grupos. Si se corta el envío o cambias de proyecto, es posible que se hayan recibido archivos sin vincularlos. Vuelve al proyecto, revisa cuáles aparecen y añade solo lo que falte. Si falló el envío de una nota, revisa y copia el borrador antes de salir. Una vinculación confirmada puede seguir pendiente de lectura.

Al crear un proyecto, abre la lista antes de volver a pulsar **Crear** si perdiste la conexión. Una nueva acción puede crear otro proyecto con el mismo nombre. La aplicación reconoce una repetición de la solicitud original mientras el servidor conserva el registro compatible.

Cuando pegas un texto largo que se convierte en archivo, Sira conserva los espacios y tabuladores del texto recibido. En una tabla, esto permite mantener, por ejemplo, una primera celda vacía. Si pegas contenido enriquecido, revisa el texto convertido antes de enviarlo.

## Consultar varios chats a la vez

Abre la barra lateral y pulsa **Tareas de los chats** junto a **Recientes**. La ventana muestra un estado por conversación, en grupos de hasta 40 de la lista cargada. No incluye proyectos, archivados ni borradores locales pendientes de envío.

- **En curso** reúne las tareas que tienen actividad reciente, incluidas las que están intentando detenerse.
- **En cola** señala las que esperan al servidor.
- **Por comprobar** indica que falta una señal reciente. Abre el chat y verifica el resultado antes de enviar otro pedido.

Pulsa una fila para abrir esa conversación. **Actualizar** vuelve a consultar la página sin iniciar tareas. Mientras haya trabajo activo y la pestaña esté visible, el panel se actualiza cada 15 segundos. Si la página está vacía, usa **Actualizar** para buscar novedades.

Para localizar una tarea, escribe parte del título en **Buscar por título** y pulsa **Buscar** o la tecla Intro. Las palabras pueden estar en distinto orden. Se revisan todos los títulos de chats cargados de la lista, aunque estés en otra página. La consulta escrita queda en el navegador y el servidor recibe los identificadores para comprobar el estado. Un chat puede coincidir y carecer de actividad reciente. **Quitar búsqueda** recupera la página anterior y conserva el filtro de estado.

**Anterior** y **Siguiente** recorren los grupos que ya tienes cargados. En el último puedes usar **Cargar chats anteriores** para ampliar la lista sin cerrar la ventana. Se mantiene el filtro de estado. Comprueba el intervalo de chats de la cabecera y avanza de grupo si aparece una página nueva. Si falla la carga, vuelve a pulsar el botón. La lista puede cambiar de orden mientras se actualizan otros chats.

## Revisar la actividad del agente

En una respuesta terminada, abre **Actividad del agente**. Cuando el historial esté resumido, **Ver todas las acciones** consulta las acciones guardadas para esa respuesta. Puedes filtrar por tipo de acción y por resultado cuando haya varias categorías.

- **Tiempos por acción** muestra hasta cinco de las acciones visibles con mayor duración registrada. Varias acciones pueden ejecutarse al mismo tiempo. Evita sumar sus duraciones para estimar cuánto esperaste.
- **Descargar actividad en CSV** se ofrece con el historial completo y respeta los filtros actuales. El archivo conserva el orden original, la categoría, el resultado y la duración en milisegundos. Una casilla vacía indica que falta el tiempo. El CSV no incluye instrucciones, datos de los archivos, direcciones, identificadores ni argumentos de herramientas.
- Las acciones denegadas, interrumpidas o con error se muestran por separado. Si una acción se interrumpió, comprueba el destino antes de volver a solicitarla.

## Recuperar una tarea en segundo plano

En una tarea interrumpida, pulsa **Consultar estado**. La consulta solo lee el registro de esa tarea en el chat abierto. Si sigue en curso, verás la actividad. Si ya terminó, verás el resultado disponible.

- **Reanudar tarea** permite continuar desde un paso de lectura verificado. Por ejemplo, puede recuperar las fuentes de una búsqueda completada antes de una interrupción.
- **Empezar de nuevo** inicia otro intento desde el principio. Solo se ofrece cuando el servidor puede descartar que la tarea anterior haya llegado a producir cambios.
- Si se perdió la confirmación, vuelve a consultar y revisa el destino antes de repetir una acción. Una edición, una entrega o una cancelación sin resultado confirmado pueden impedir que aparezcan esos botones.

El servidor comprueba el intento, el acceso al chat, el proyecto actual, los archivos y el plan al recibir la solicitud. Si cambias de cuenta o de permisos, revisa el estado en la conversación correspondiente. La recuperación de tareas de fondo requiere una cola disponible. El historial antiguo puede no aportar pruebas suficientes para ofrecerla.

## Crear y editar documentos

Para escribir desde cero, elige **Crear documento → Crear aquí**. Escoge el formato, cambia el nombre y trabaja en el borrador. **Revisar copia** abre el resultado en el editor cuando el formato lo permite. Si prefieres pedirle la tarea al agente, elige el formato en **Con el agente** y describe el resultado que necesitas.

Para revisar un archivo local, elige **Editar archivo → Editar una copia → Elegir archivo**. Conserva el original. **Descargar copia** guarda una versión distinta en tu equipo. **Adjuntar al chat** comparte el archivo con el servicio y lo deja preparado en la conversación. Comprueba el contenido antes de compartirlo.

Cuando adjuntos como Word o PDF todavía se están leyendo, **Enviar** espera a que terminen. Puedes seguir escribiendo mientras tanto. Cuando estén listos, confirma el envío. Si hay una carga sin confirmar, pulsa **Comprobar subida**. Para un error confirmado, revisa el archivo y decide si reintentar o quitarlo. El envío de grabaciones ya recibidas por el servidor permite que su transcripción continúe en segundo plano.

Con el editor abierto, pulsa **Ctrl + S** o **⌘ + S** para descargar una copia cuando esté lista. Termina primero la fórmula o cierra el cuadro de edición activo. Al crear una hoja, una tabla dinámica o una sustitución de imagen se abre una copia con los cambios anteriores incorporados. Si quieres conservar dos versiones, descarga la primera antes de hacer ese cambio. El historial de **Deshacer** de la sesión no se guarda en el archivo.

### Elegir el formato y la vía de edición

**Crear aquí** y **Editar una copia** trabajan en el navegador. Al abrir un archivo local se admite un máximo de 20 MiB, con límites adicionales según la estructura del documento. Guarda la copia antes de cerrar la pestaña. Puedes volver a elegirla para continuar.

| Archivo | Qué puedes hacer |
| --- | --- |
| DOCX, XLSX, PPTX | Trabajar sobre párrafos, celdas y diapositivas. Las operaciones disponibles dependen de la estructura del original. |
| ODT, ODS, ODP, RTF y EPUB | Editar texto y revisar la copia en su formato. Comprueba el diseño en la aplicación de destino. |
| PDF | Crear documentos, rellenar campos compatibles, marcar pasajes o añadir una página de observaciones. Un escaneo sin capa de texto limita la búsqueda. |
| CSV y TSV | Revisar los valores de una tabla. Elige una hoja de cálculo si necesitas formatos o fórmulas. |
| Texto, código y datos | Modificar el contenido en UTF-8. Para Jupyter puedes trabajar por celdas. El editor local no ejecuta el código. |

Para **DOC, XLS o PPT** antiguos, adjunta el archivo al chat. Abre la vista previa, elige **Editar copia** y revisa el formato de destino antes de pulsar **Convertir copia**. Esta opción usa el servicio de conversión. Descarga la versión DOCX, XLSX o PPTX después de verificar las páginas, las fórmulas y las imágenes.

Para preparar una importación, usa **Tareas para Jira** o **Página HTML**. También puedes crear conjuntos de datos SAV y sintaxis SPS para SPSS o un libro de códigos QDC. Revisa los campos requeridos en la aplicación de destino antes de importar. Descargar la copia deja tus espacios externos intactos.

### Conservar espacios en Writer, Calc e Impress

Al revisar un archivo ODT, ODS u ODP puedes conservar varios espacios seguidos, tabulaciones y saltos manuales en los bloques de texto editables. Por ejemplo, cambia solo *Norte* en `Sede  Norte` y vuelve a abrir la copia para comprobar la doble separación. En Calc, para pegar una tabulación o un salto dentro de una misma celda, delimita ese campo con comillas dobles. Las celdas numéricas deben seguir conteniendo números. Los campos complejos, las tabulaciones con posición y los elementos protegidos pueden quedar fuera de la edición.

### Cambiar un código en el chat sin quitar los ceros

Para editar una celda de un XLSX, describe la ubicación y el valor. Por ejemplo, escribe «Cambia la celda A2 a "00123" y la celda C2 a 500». Las comillas permiten distinguir un código que perdería ceros o precisión de una cantidad. Un número sencillo entre comillas puede seguir siendo numérico. Si aparece una petición de aclaración, especifica el valor exacto.

Para un libro con varias hojas indica el nombre completo, por ejemplo «En la hoja “Ventas”, cambia la celda E2 a “00123” y la celda C2 a 500». El editor de valores puede usar un único XLSX adjunto o la última copia identificada en este chat. Admite de una a doce celdas distintas dentro del área usada de una misma hoja visible. En libros grandes reduce el número de cambios hasta que el tamaño del archivo multiplicado por el número de celdas sea de 64 MiB o menos. No sobrescribe fórmulas, celdas combinadas ni celdas con validaciones. Para este recorrido usa un archivo sin gráficos, tablas dinámicas, firmas, macros ni vínculos externos de libro.

Si la copia indica que falta recalcular, ábrela en una aplicación de hojas de cálculo, recalcula y guarda otra copia antes de usar los totales. Una fórmula puede seguir presente aunque su resultado se vea en blanco. Los libros en modo manual conservan ese modo. Las zonas protegidas, ocultas y las fórmulas complejas pueden conservar un resultado anterior.

### Revisar textos y cifras por lotes con Excel

1. Abre una copia DOCX, XLSX, PPTX, ODT, ODS u ODP. Pulsa **Por lotes** y **Descargar plantilla XLSX**. Si hay varios lotes, elige uno. La plantilla incluye el texto original y su ubicación. Compártela solo con quienes puedan leerlo.
2. En la primera hoja edita únicamente la columna D, **Propuesta**. Deja la celda en blanco o igual al original para omitir esa fila. Usa texto, incluso para los códigos que empiezan por cero. Para cambiar cifras utiliza números simples con punto decimal. No apliques fórmulas, porcentajes ni formatos de fecha a las propuestas.
3. Si ordenas la hoja, mueve juntas las cuatro columnas. Conserva las dos hojas, los identificadores y los títulos. Retira los filtros activos y muestra las filas antes de guardar el XLSX.
4. Vuelve a abrir el **mismo archivo original**. En **Por lotes → Elegir Excel revisado**, comprueba la ubicación y selecciona los cambios que quieras. Los elementos que ya editaste quedan bloqueados. Si hay cambios de estructura, guarda primero una copia aparte y prepara una plantilla nueva a partir de ella.
5. Pulsa **Aplicar**. Podrás deshacer la selección completa en un solo paso. Usa **Descargar copia** para conservar el resultado.

Cada lote admite hasta 500 elementos y 200 000 caracteres. El XLSX de intercambio puede ocupar hasta 4 MB. Se omiten fórmulas, pasajes protegidos y otros elementos con anotaciones o estructuras que impidan una sustitución precisa. La comprobación SHA-256 evita confundir archivos homónimos. Revisa las propuestas incluso cuando la huella coincida, ya que no identifica a la persona que las escribió.

### Consultar dos documentos sin editarlos

Adjunta las dos versiones que quieres revisar en el mismo turno y pregunta «Compara exactamente dos versiones del Word, sin modificar el archivo» o «¿Qué cambiarías del documento y por qué?». Puedes revisar las sugerencias en el chat antes de pedir una corrección. Pedir que se aplique un cambio o que se entregue un archivo con la comparación inicia un flujo distinto.

### Revisar el Word de esta conversación

Después de editar un DOCX en el chat puedes pedir una segunda lectura sin adjuntar los archivos otra vez. Por ejemplo, escribe «Revisa la última versión del Word sin hacer cambios», «Revisa el Word original sin modificar el archivo» o «Compara el Word original con la última copia y señala las diferencias». Puedes contrastar las sugerencias antes de pedir otra edición. Esta consulta solo utiliza el texto del cuerpo del documento. Las imágenes, el diseño, los encabezados, los pies y las notas quedan fuera.

El chat comprueba la última entrega y, si pides el original, sigue la cadena de ediciones hasta el adjunto. Comprueba la cuenta, el chat, el proyecto y las huellas de los archivos. El historial consultado abarca los últimos 40 mensajes. Cada archivo debe ocupar como máximo 20 MiB. La pregunta admite hasta 1 000 caracteres y el conjunto de los textos con sus etiquetas, hasta 40 000. Si faltan pasos, subiste otro documento o necesitas una versión intermedia, adjunta la copia exacta que quieres consultar.

Puedes preguntar «Confírmame si lo lees». Si ya tienes una copia del Word, el chat usará la última entrega comprobada. La pregunta por sí sola no inicia una edición.

### Continuar o empezar desde el original

Para continuar con la copia entregada, pide el siguiente cambio en el mismo chat. Si falta el archivo o Sira no puede comprobar su versión, la edición se detiene. Adjunta la copia que necesitas o elige expresamente el original. Si hay una sola cadena de ediciones y el adjunto sigue disponible, prueba «Parte del archivo original, cambia “Pendiente” por “Aprobado”». El cambio crea otra copia y deja el original intacto.

Si perdiste la conexión, vuelve a la conversación y deja que se recupere el resultado antes de enviar otra petición. El recibo acredita la entrega anterior. Un archivo retirado después de esa entrega puede haber dejado de estar disponible.

### Comentar un párrafo sin cambiar su texto

Adjunta un DOCX y pide «En el Word, agrega un comentario nativo de revisión en el párrafo 4 que diga “Confirmar con el equipo”. No cambies el texto». Cuenta los párrafos desde 1 e incluye el título. Si no estás seguro del número, escribe el párrafo completo entre comillas y comprueba que aparezca una sola vez. Por ejemplo, «Añade un comentario al párrafo “Plazo del proyecto” con el texto “Revisar antes del lunes”».

Descarga la copia y muestra los comentarios en **Revisar** en Word. La anotación se ancla al párrafo completo y conserva su texto. Cada petición admite un comentario clásico de hasta 1 500 caracteres, en un párrafo del cuerpo que pueda identificarse con seguridad. Si hay texto oculto, marcas protegidas, otro comentario en el mismo pasaje o dudas sobre la versión, revisa la selección y adjunta el archivo exacto. Las respuestas en hilos y la resolución de comentarios siguen fuera de este flujo.

### Elegir cambios de una segunda versión

1. Abre el original en **Editar una copia** y elige **Por lotes → Otra versión**. Selecciona un segundo archivo del mismo formato. Puedes usar DOCX, PPTX, XLSX, ODT, ODP y ODS.
2. Comprueba los nombres, las huellas y las ubicaciones. Dos archivos con párrafos o celdas en las mismas posiciones pueden tener orígenes diferentes. La aplicación no acredita la autoría de la revisión.
3. Marca solo las sustituciones que quieras conservar. Por ejemplo, si «Región Norte» aparece dos veces, puedes elegir solo la segunda. La comparación toma como base el archivo abierto, incluso si ya empezaste a editarlo. Las posiciones con ediciones propias quedan bloqueadas.
4. Pulsa **Aplicar** y revisa el resultado. **Deshacer** retira la selección entera. **Descargar copia** conserva una versión nueva con el formato del original. El otro archivo permanece en tu dispositivo y no se modifica.

Las inserciones, reordenaciones detectadas, fórmulas cambiadas o diferencias complejas pueden hacer que toda la comparación quede en modo de lectura. Se pueden elegir hasta 500 cambios y 200 000 caracteres. Los estilos, vínculos e imágenes de la versión recibida quedan fuera de la transferencia.

En Excel revisa el valor almacenado y su presentación en el original. Por ejemplo, `0.75` con formato de porcentaje puede verse como `75.0%`. Dos calendarios distintos, unidades incompatibles, pérdida de decimales o celdas con formato no reconocido bloquean la transferencia. La comparación puede mostrar los valores guardados aunque se oculten en la aplicación de origen. Comprueba los formatos especiales y los colores del tema en Excel.

### Volver a una entrega anterior

1. Abre **Historial** en la tarjeta de una copia editada. En el móvil, busca el icono de reloj. **Última guardada** indica la entrega más reciente del archivo. **Mismo contenido que esta tarjeta** identifica las entradas que apuntan a la copia que estás viendo.
2. Para recuperar el archivo en tu equipo, pulsa **Descargar** junto a la versión deseada. Para añadir esa copia al final del historial, pulsa **Restaurar**. Por ejemplo, si hay dos versiones y restauras la primera, aparece una versión 3 con el contenido de la primera.
3. La restauración conserva la tarjeta, la copia con la que trabaja el chat y el original. Para continuar desde una versión concreta, pulsa **Abrir** junto a ella y elige **Editar copia** en la vista previa. Revisa qué archivo está abierto antes de pedir más cambios en el chat. Si no aparece **Abrir**, descarga el archivo y adjúntalo de forma explícita.
4. Si se pierde la confirmación, mantén abierta la ventana y pulsa **Consultar historial**. La consulta busca el recibo del mismo pedido. Si alguien guardó otra versión, revisa la lista actualizada antes de decidir si todavía quieres restaurar.

El historial se ofrece en las entregas vinculadas a un adjunto. Puede faltar una versión si falló el registro o si la tarjeta es antigua. Los textos guardados se recuperan desde el editor de texto. Si un archivo ya no se puede verificar, conserva las descargas que tengas y comprueba la copia antes de continuar.

### Guardar y recuperar una versión de texto

1. Abre desde el chat una copia de un adjunto de tu cuenta en TXT, MD o Markdown. Elige **Versiones** para ver hasta 30 versiones recientes. Un archivo local con el mismo nombre no da acceso al historial del adjunto.
2. Para conservar los cambios en tu cuenta, pulsa **Guardar versión**. Se envía el texto completo de la copia. El envío, incluida la información de la solicitud, admite hasta 1 MiB. Puedes descargar el archivo en tu dispositivo sin guardar una versión.
3. Si se pierde la confirmación, usa **Comprobar guardado**. Sira consulta el recibo y verifica el texto. Si otra persona o pestaña guardó antes, actualiza la lista. Descarga primero tu borrador si quieres conservarlo y después abre la versión que desees comparar.
4. **Descargar copia de Word** crea un DOCX con el texto literal. Los signos de Markdown se conservan como texto.

### Elegir qué apariciones cambiar

1. Abre una copia de Word, PowerPoint o Excel en el editor. Busca una frase con **Buscar texto o posición**. La lista también encuentra ubicaciones. Los reemplazos exigen el texto literal, con las mismas mayúsculas.
2. Escribe el **Reemplazo**. Si lo dejas vacío se eliminará el texto marcado. Abre **Elegir coincidencias** junto al botón para reemplazar una sola aparición.
3. Comprueba la ubicación y la frase resaltada. Si dos párrafos son idénticos, puedes elegir la segunda aparición del segundo párrafo. Al pasar de página se mantienen las marcas. **Aplicar cambios** reúne todo en un paso de **Deshacer**. **Cancelar** o **Esc** cierra la revisión sin editar.
4. Si está activo **Cambios**, tanto la lista como **Reemplazar en todos** se limitan a los elementos con cambios. Desactívalo para incluir también los originales. Comprueba el resultado y descarga la copia.

Si la misma palabra aparece en negrita y luego en cursiva, elige cuál borrar. En los párrafos editables con formato simple de Word y PowerPoint y en las celdas con texto enriquecido de Excel, la otra aparición conserva su estilo. Excel limita el cambio a las celdas elegidas, incluso cuando varias usan el mismo texto compartido.

La revisión admite hasta 1.000 coincidencias sin solapamiento. Si hay más, usa una frase más concreta. Se omiten fórmulas, números, celdas booleanas y elementos protegidos. En Word se conservan las citas y comentarios que queden íntegramente fuera del texto sustituido. Si el cambio pisa una referencia, el lote puede quedar bloqueado hasta que ajustes la selección.

### Revisar dos correcciones en el mismo párrafo de Word

Cuando un DOCX trae control de cambios, puedes decidir qué conservar. Si el párrafo contiene varias correcciones independientes, abre **Revisar un cambio**. Avanza con las flechas. El número de cambio, la frase tachada, la propuesta y el texto vecino permiten distinguir dos sustituciones idénticas.

1. Sitúate en **Cambio 2 de 2**. Pulsa **Rechazar cambio** para conservar el texto anterior solo en esa posición.
2. Comprueba que quede una decisión pendiente. **Dejar este cambio pendiente** restaura sus marcas. **Acciones para todo el párrafo** reemplaza las decisiones individuales.
3. Descarga la copia. Antes de adjuntarla, revisa las marcas pendientes. El programa donde se abra puede enseñar también el texto eliminado y los datos del autor de las revisiones.

La selección individual requiere correcciones de texto identificables y separadas en el cuerpo del documento. En tablas, campos, enlaces, grupos ambiguos o sustituciones sin autor y fecha coincidentes, revisa la copia en Word.

### Elegir una sección de Word desde el chat

Con el DOCX adjunto, indica el título y el texto exacto. Por ejemplo, «Cambia “Pendiente” por “Listo” solo en la sección Resultados». Si la frase se repite, indica qué aparición quieres cambiar dentro de esa sección, de la primera a la décima o la última. Por ejemplo, «En la sección Resultados, cambia la última aparición de “Norte” por “Sur”». Si indicas dos posiciones contradictorias para el mismo cambio, tendrás que aclararlas. Puedes agrupar hasta ocho sustituciones independientes.

Con varios DOCX, escribe el nombre del archivo al principio. Una orden válida sería «“Informe de mayo.docx”, en la sección Resultados, cambia “Norte” por “Sur” y “12” por “15”». Todas las ubicaciones se resuelven en la misma versión antes de preparar la copia.

El título debe tener un nivel de esquema en Word. La sección incluye sus apartados hasta el siguiente título del mismo nivel o superior. Una mención en otro párrafo no delimita la sección. Si hay dos títulos iguales, un destino protegido o una referencia que podría cambiar otra sección, elige un párrafo editable más específico o usa el selector de apariciones del editor.

### Cambiar solo la segunda aparición

Con el DOCX activo, prueba «Cambia solo la 2.ª aparición de “Lima” por “Quito”». Puedes limitar el recuento a una sección de Word o indicar primero «En la diapositiva 2» en PowerPoint. Los números dentro de las comillas forman parte del texto. Si la posición no existe, es contradictoria o queda fuera del intervalo admitido, revisa la selección antes de volver a intentarlo. El editor conserva el original.

### Preparar cartas de Word a partir de una tabla

1. En **Editar una copia**, abre un DOCX con marcadores de texto, por ejemplo «Hola, {{Nombre}}. Tu cita es el {{Día}}». Puedes corregir la plantilla antes de generar las cartas.
2. Pulsa **Combinar**. Pega las columnas desde una hoja de cálculo, con los mismos nombres en la primera fila, sin llaves. **Insertar encabezados** prepara la primera fila.
3. Pulsa **Revisar registros** y elige una fila. Comprueba los párrafos personalizados, también en encabezados y pies. La vista muestra los textos que cambian. Revisa el diseño final abriendo las cartas.
4. Pulsa **Generar ZIP** y después **Descargar ZIP**. Se guarda una copia DOCX por registro en el orden de las filas. Comprueba cada destinatario antes de compartir su archivo. El ZIP contiene el lote completo.

Prueba con estos registros ficticios. Las columnas están separadas por tabulaciones.

```text
Nombre	Día
Ada	miércoles
Bruno	jueves
```

El lote se genera en el dispositivo. Admite un DOCX de hasta 2 MiB, hasta 20 registros, 24 columnas y 128 apariciones de marcadores en la plantilla. Cada celda debe contener un valor de hasta 512 caracteres, sin fórmulas, llaves ni saltos de línea. También se limita el tamaño acumulado de las copias. Algunas plantillas, incluidas las que tienen revisiones, campos protegidos o enlaces externos, requieren preparar primero una copia simple.

Los guiones de no separación y los tabuladores posicionales de Word se conservan cuando corriges el texto contiguo. Si un marcador de Word abarca un párrafo, el editor puede protegerlo para evitar que cambie una referencia en otra sección.

### Insertar una imagen en Word o PowerPoint

Elige un PNG o JPEG de hasta 5 MB y 16 megapíxeles. La copia incluye los metadatos del archivo de imagen. Revisa que puedas compartirlos antes de entregar el documento.

- En Word, elige un párrafo de texto sencillo y pulsa **Imagen**. Comprueba la ubicación, describe la imagen y ajusta el ancho en milímetros. La altura se calcula en proporción. **Insertar debajo** añade un párrafo centrado. Si cambias de idea, vuelve al mismo párrafo para ajustar o quitar la imagen antes de descargar la copia.
- En PowerPoint, elige la diapositiva y pulsa **Añadir foto**. Usa el esquema para mover la foto con el ratón o las flechas. Ajusta el tamaño y el texto alternativo. Evita las zonas rayadas que ocupan otros objetos. La foto se guarda como un elemento independiente.

Comprueba la distribución en la aplicación de destino. Una imagen puede desplazar el texto a otra página en Word. Una estructura protegida o compleja puede impedir la inserción.

En **Fotos**, selecciona la imagen de la diapositiva para cambiar su descripción o su marco. Si hay texto delante de la foto, puedes corregir solo el **Texto alternativo** sin recolocar nada. Al mover o ampliar la foto, comprueba el espacio libre. Si decides colocar texto sobre la imagen, revisa también el contraste de las letras. La aplicación pide confirmar la superposición cuando puede mantener el texto delante.

### Cambiar una imagen de Word o PowerPoint

1. Abre un DOCX o un PPTX y pulsa **Cambiar imagen**. Si la misma foto aparece varias veces, usa las flechas y comprueba el número, el nombre y el párrafo o la diapositiva. En Word, una imagen de encabezado o pie cambiará en todas las páginas que compartan ese elemento.
2. Pulsa **Elegir imagen** y compara las dos fotos. La nueva debe ser un PNG o JPG estático de hasta 5 MiB y 16 megapíxeles. Usa una proporción similar para evitar que se deforme.
3. Pulsa **Crear copia** y revisa el resultado en el documento. El marco conserva su posición, tamaño y recorte. En la comparación ves los archivos completos. Si quieres ocultar una parte de la foto, elimínala del archivo de origen antes de usarlo. La copia incluye la imagen completa y puede contener metadatos.

Funciona con imágenes insertadas compatibles, incluso si el documento tiene poco texto. Los archivos protegidos, los objetos enlazados y ciertos formatos de dibujo pueden impedir el cambio. Reemplazar la imagen visible tampoco sirve para borrar de forma segura todos los recursos incrustados.

### Unir varios PDF

1. En **Editar una copia**, elige **Unir PDF**. Añade entre dos y diez documentos. Si ya tienes un archivo abierto comprueba si aparece como **Copia actual con cambios**.
2. Usa las flechas para cambiar el orden de los archivos. Escribe un nombre y pulsa **Unir y verificar**. Revisa el número de páginas y descarga el resultado. Con **Editar copia** puedes seguir trabajando en el archivo combinado.
3. Descarga las versiones previas antes de cambiar de documento. La operación admite PDF de la versión 1.0 a la 1.7 con páginas independientes, hasta 8 MiB y 150 páginas en total. El resultado debe respetar esos límites.

Se conservan las páginas y su orientación. Los datos generales de autor y título se omiten. Firmas, enlaces, anotaciones, marcadores, formularios, contraseñas o dependencias entre páginas pueden impedir la unión. El proceso no anonimiza el contenido.

### Crear un PDF rellenable

1. En **Crear documento → Crear aquí**, elige **Formulario PDF**. Si ya escribiste instrucciones en formato PDF, pulsa **Añadir campos rellenables**. Revisa **Texto inicial**. Se incluirá en páginas separadas antes de las preguntas.
2. Cambia el título, elige una pregunta y selecciona el tipo de respuesta. Puedes usar texto corto o largo, una casilla, un desplegable, opciones de respuesta única o una lista de selección múltiple. Añade y reordena hasta 40 campos. Para las listas y grupos, escribe de 2 a 10 opciones distintas, una por línea, de hasta 46 caracteres.
3. Pulsa **Descargar** para conservar una plantilla en blanco. Usa **Revisar copia** para probar las respuestas y descarga esa copia por separado. **Mi borrador** vuelve al diseño original. Descarga las versiones que necesites antes de cerrar.

Los campos llevan un número para distinguir preguntas repetidas. **Obligatorio** añade un asterisco y la propiedad correspondiente del PDF. Se puede guardar una copia incompleta. El formulario usa caracteres latinos compatibles con la fuente del PDF. Si una respuesta no cabe, acórtala. El diseño admite hasta 120 caracteres en una línea y 800 en texto largo, según el espacio disponible. El archivo se genera en el navegador y no incluye un botón de envío.

### Completar un formulario PDF

1. Abre un PDF con **Editar copia**. Elige un campo por su nombre en la lista. Puedes rellenar texto, marcar casillas, elegir una opción de un grupo o desplegable y cambiar una lista de selección única o múltiple.
2. Busca en listas de más de ocho opciones. Las selecciones que quedan fuera del filtro se conservan. El botón **Quitar selección** aparece cuando el campo admite dejarlo vacío. Puedes **Deshacer** o **Rehacer** cada cambio.
3. Descarga la copia y ábrela para revisar los resultados. En los desplegables y listas, la etiqueta visible puede ser distinta del código interno que conserva el archivo.

El editor omite campos protegidos, contraseñas, menús de texto libre y opciones ambiguas. Los reemplazos masivos excluyen los controles de selección. Un escaneo sin campos interactivos conserva su imagen. Puedes resaltarlo, pero no se convierte automáticamente en un formulario. La edición local no envía respuestas a la organización que creó el formulario.

### Buscar una frase en el PDF

Abre la página en **Editar copia**. Pulsa la lupa junto a los controles de giro, o usa `Ctrl + F` o `⌘ + F` desde la vista del PDF. Escribe una frase y pulsa **Enter** para buscar y avanzar. **Mayús + Enter** retrocede. Cada resultado indica el número de la página original. El recorrido sigue el orden de la copia y deja fuera las páginas excluidas.

El recuadro azul de la búsqueda es temporal. Para conservarlo en la copia, comprueba que cubre el texto correcto, pulsa **Resaltar coincidencia** y revisa el color y el comentario. Para volver a la vista normal, pulsa **Esc**. Puedes deshacer la marca antes de descargar.

El lector busca en la capa de texto horizontal dentro de una línea. Ignora diferencias de mayúsculas y de acentos en vocales, y distingue «ñ» de «n». En páginas escaneadas depende del texto que ya incluya el PDF. La posición puede ser aproximada si faltan las medidas de las letras. En ese caso verás una línea discontinua y podrás marcar el área a mano. No se activa un servicio de OCR. La consulta y el índice de esta herramienta se descartan al cerrar el buscador.

### Resaltar y comentar un PDF

1. En **Editar copia**, elige la página en la lista. Puedes usar **Ampliar página** para ver mejor el texto.
2. Pulsa **Resaltar** y arrastra sobre el área que quieres señalar. Con teclado, elige **Añadir al centro** y usa las flechas para mover el recuadro. **Mayús** y flechas cambian su tamaño. **Posición y tamaño (%)** permite introducir las medidas desde la esquina superior izquierda de la vista.
3. Elige amarillo, verde o azul. Puedes dejar un comentario de hasta 1.000 caracteres. Usa la lista junto al botón para cambiar entre las marcas de una página. **Cambios** muestra las páginas afectadas. Puedes revisar, quitar, deshacer y rehacer las marcas nuevas antes de descargar.
4. Si mueves o giras la página, sus marcas la acompañan. Para excluirla, retira sus notas y marcas nuevas. La copia admite hasta 100 resaltados nuevos. Tras descargar, un lector de PDF compatible puede mostrar los comentarios como anotaciones. Si abres la copia de nuevo en Sira, las marcas anteriores forman parte de la vista original.

El resaltado es un rectángulo sobre una zona de la página. También sirve en imágenes escaneadas. **Deja visible y recuperable el contenido de debajo**. Para ocultar información sensible necesitas una herramienta de censura permanente. Los comentarios en las marcas viajan con el archivo. La nota de página se imprime aparte como anexo.

### Añadir un índice con enlaces en Word

1. Abre un DOCX en **Editar copia**. Comprueba los niveles de los títulos en **Esquema**. Para convertir un párrafo en título, selecciónalo y cambia su nivel.
2. En **Índice del documento**, escribe el nombre y elige el nivel máximo del 1 al 6. Revisa el número de enlaces y pulsa **Añadir índice**.
3. Descarga la copia. Cada entrada lleva al párrafo correspondiente, incluso cuando hay dos títulos iguales. El índice usa enlaces internos y deja la paginación al procesador de textos.
4. Para cambiar el nombre o el nivel, vuelve a abrir la copia, modifica el índice y pulsa **Actualizar índice**. **Quitar índice** conserva los títulos. Si el último título queda fuera del nivel elegido, amplía la profundidad, deshaz el cambio o quita el índice.

Se admiten hasta 500 entradas y 80 caracteres para el nombre. Los índices externos, los que ya se modificaron fuera del editor y los documentos con seguimiento obligatorio pueden impedir que aparezca este control. Revisa los campos en Word tras cambiar su contenido.

Si usas el agente, especifica qué título quieres cambiar y su párrafo vecino. Por ejemplo, «Cambia a Informe de junio el segundo título de sección El mismo título, justo antes de Zona del sur». En un índice recién generado por el editor, el agente puede actualizar el enlace asociado y conservar la otra aparición. Para quitar un título, insertar uno nuevo o revisar cambios con seguimiento, usa el esquema de la copia. Comprueba las referencias si otro editor personalizó el índice.

### Citar una fuente al pie de página en Word

1. Abre una copia DOCX y selecciona el fragmento en **Nueva versión**. Si la frase se repite, marca la aparición a la que quieres remitir.
2. Elige **Nota al pie** o usa **Ctrl + Alt + F**. En Mac, **⌘ + ⌥ + F**. Revisa el resaltado y el punto donde aparecerá la llamada. Escribe la fuente o aclaración en un solo párrafo y pulsa **Guardar nota**.
3. Abre **Notas al pie** para buscar por cita o por fuente. Pulsa un resultado para ir a su párrafo. El lápiz permite corregir la nota. Una nota nueva también puede descartarse antes de descargar la copia.
4. Puedes deshacer cambios o corregir texto alrededor de la cita. Si una edición afecta a la referencia, divídela en pasos por fuera del fragmento citado. Descarga la copia y revisa la numeración y los saltos de página en tu procesador de texto.

Word guarda una referencia al final del fragmento. Si citas varias palabras, el editor puede añadir un marcador de Word para conservar la selección completa. En el índice de notas, identifica cada aparición por su orden y contexto. Tras abrir la copia, comprueba dónde salta cada nota. En una nota antigua que solo conserve la llamada, el editor selecciona la última palabra. Admite notas simples del cuerpo, de hasta 4000 caracteres, con un máximo de 16 por párrafo. Las notas con estructura compleja y las notas finales quedan protegidas. Usa párrafos distintos para añadir notas al pie y para añadir comentarios o sugerencias. Todo se queda en la copia local hasta que la adjuntes.

Si ya tienes un pasaje seleccionado en el navegador de Sira, pulsa **Citar en un DOCX** junto a esa cita y elige un documento local. Selecciona el texto exacto donde quieres colocar la referencia. Elige **Añadir nota al pie** y **Usar cita del lector**. Revisa la nota preparada y confirma. La copia incluye el pasaje elegido con su referencia. Las notas personales del lector permanecen en el cuaderno. Una marca de lectura parcial indica que solo se obtuvo parte de la página.

### Una tabla de Word entre dos párrafos

1. Abre un DOCX y elige en la lista el párrafo después del cual quieres insertar la tabla. Si hay texto repetido, comprueba el número del párrafo.
2. Pulsa **Tabla**. Escribe en una celda o pega un rango tabulado de Excel. El rango se coloca a partir de la celda activa y la tabla crece si hace falta. Los valores se guardan como texto.
3. Para sustituir la cuadrícula completa, usa **Importar datos**. Puedes pegar datos separados por tabuladores, un CSV o una tabla Markdown. Todas las filas deben tener el mismo número de columnas y cada celda debe ocupar una sola línea.
4. Selecciona una celda y usa los menús de fila y columna para insertar, mover o quitar. Define la alineación de la columna, el estilo y si la primera fila se repite como encabezado.
5. Pulsa **Insertar tabla**. Vuelve a abrirla desde el mismo párrafo para modificarla. Al descargar la copia y volver a abrirla, sus celdas se pueden editar como las de las demás tablas simples del archivo.

Dentro de la cuadrícula puedes deshacer y rehacer operaciones. En el editor de Word, deshacer revierte una inserción completa. Si una celda ya forma parte del archivo original, el editor conserva su estructura y permite revisar el texto de las celdas compatibles.

La inserción se ofrece en párrafos sencillos del cuerpo. Los campos, cambios protegidos, secciones y rangos que atraviesan el párrafo pueden impedirla. Se admite una tabla por punto de inserción, hasta 24 tablas nuevas y 3000 celdas nuevas por copia. Cada tabla admite hasta 200 filas, 12 columnas, 1200 celdas y 150 000 caracteres en total. Una celda admite hasta 4000 caracteres. También se aplican los límites del documento completo.

### Cambiar filas o columnas de una tabla de Word

Desde el chat con edición de Office, adjunta el DOCX. Especifica la tabla, la posición y los valores completos. Por ejemplo, «En la tabla de sedes, conserva la primera fila de Sur y quita la segunda. Agrega una columna al final llamada Control con los valores Correcto y Revisar para las dos sedes restantes. Comprueba los valores por fila y devuélveme una copia». Para una celda en blanco puedes pedir directamente el texto y su ubicación.

El agente puede cambiar la estructura de tablas rectangulares sencillas con ancho explícito. Agregar una columna reparte el espacio de la contigua. Al retirarla, esa columna recupera el espacio. Comprueba la distribución del texto en el DOCX final. Las tablas con celdas unidas, campos, comentarios, listas, objetos anidados, protección o revisiones pueden requerir edición manual. El control de cambios para corregir una celda se limita a un párrafo simple. Cambiar la estructura requiere una copia sin seguimiento de cambios.

### Añadir registros al final de una tabla de Word

1. Abre un DOCX y selecciona una celda de la tabla en el editor. Comprueba el identificador de la tabla y su contenido antes de pulsar **Añadir filas**. Dos tablas pueden tener los mismos encabezados.
2. Pega las filas desde una hoja de cálculo o escribe los campos separados por tabulaciones. Utiliza una línea por fila y respeta el número de columnas.
3. Comprueba las celdas de la vista previa y confirma la adición. Los valores se guardan como texto. Por ejemplo, `002` conserva ambos ceros y `=1+2` se conserva literalmente. Puedes corregir los nuevos datos en la cuadrícula, deshacer el cambio o descargar la copia.

El editor toma el formato de la última fila original y admite hasta 100 filas adicionales. La opción está disponible en tablas sencillas del cuerpo del documento. Las celdas combinadas y las estructuras con campos, revisiones o protección pueden impedirla.

### Codificar pasajes de Word y recuperar el análisis

1. Abre el DOCX en el editor y pulsa **Codificar**. Si hiciste cambios en el editor, usa **Descargar DOCX de referencia**. Guarda esa copia junto al análisis. El programa comprueba los bytes del documento, así que volver a guardarlo en otra aplicación puede cambiar su huella.
2. Elige un párrafo, selecciona una frase y usa **Crear código**. Por ejemplo, en dos respuestas distintas puedes marcar *esperé una hora* con el código *Tiempo de espera*. Añade una nota si hace falta y pulsa **Asignar al pasaje**. Puedes aplicar más de un código a la misma selección.
3. Revisa las citas desde la lista. Si hay una frase repetida, cada asignación conserva su párrafo y posición exactos. Los índices de Excel cuentan unidades UTF-16 desde cero y el fin indica la primera posición fuera de la cita.
4. Descarga **Evidencias .xlsx**. El libro incluye las citas, las notas, el recuento por código y las huellas del DOCX y de las tablas. Para seguir después, abre el documento de referencia, pulsa **Codificar → Retomar desde Excel** y elige el libro original sin editar. Conserva una copia independiente para tus cálculos en Excel.
5. **Códigos .qdc** exporta el diccionario de códigos en REFI-QDA. Las asignaciones, pasajes y notas permanecen en Excel. Para trabajar en ATLAS.ti comprueba la compatibilidad del importador de tu versión. El intercambio de códigos tiene un alcance menor que el de un proyecto completo.

El análisis se prepara en el dispositivo. Admite 100 códigos, 300 asignaciones y hasta 1.200 unidades UTF-16 por pasaje. Se ofrecen párrafos sencillos del cuerpo. Se excluyen tablas, revisiones, saltos de línea internos y texto protegido. Las asignaciones quedan fuera del DOCX.

### Reutilizar un libro de códigos

En **Codificar → Importar .qdc**, elige el libro de códigos, revisa los nombres, grupos, colores y descripciones y pulsa **Añadir**. Para seguir con otra entrevista puedes importar el mismo QDC en su DOCX. Para continuar una entrevista anterior, abre primero el DOCX y sus evidencias de Excel, y después importa los códigos nuevos.

Solo se añaden códigos que falten. El mismo identificador GUID debe conservar nombre, descripción, grupo, color y permiso de asignación. Si dos códigos diferentes tienen el mismo nombre, la importación se detiene y se conserva el análisis. Para asignar una cita selecciona un código que la admita. Los grupos marcados como no codificables sirven para organizar la lista.

Se admite la jerarquía de códigos REFI-QDA 1.0 con identificadores GUID, nombres únicos de hasta 100 caracteres, descripciones de hasta 500 y colores opcionales en formato RGB de seis cifras. El límite es de 24 niveles y 100 códigos en total. Usa un QDC en UTF-8 de hasta 1 MB sin conjuntos ni extensiones. Tras importar, vuelve a descargar **Evidencias .xlsx** para guardar la jerarquía, los colores y las asignaciones. El intercambio de proyectos QDPX queda fuera de este flujo.

### Comparar citas codificadas

En **Codificar**, pulsa **Comparar pasajes** y elige el primer código. Puedes revisar sus citas o elegir un segundo código. Con **Texto en común**, dos pasajes deben compartir al menos un carácter en el mismo párrafo. Dos apariciones distintas de «Río Claro» se conservan por separado. Con **En el mismo párrafo**, ambas cuentan aunque ocupen posiciones diferentes.

Comprueba los recuentos y guarda **Informe de pasajes .docx**. La copia contiene las citas y códigos incluidos en la lista. Guarda por separado el archivo de análisis para recuperar las notas. Si editas un diccionario REFI en formato QDC, revisa los identificadores GUID declarados antes de guardar. Cada uno debe identificar un único código.

### Exportar texto y fechas desde Excel

En **Exportar**, compara el valor guardado con la vista previa. Por ejemplo, una proporción de `0.125` puede aparecer como `12.5%`. **Valores almacenados** conserva los valores de origen. Para un archivo de texto, **Como se ve (texto)** aplica formatos que el editor puede verificar sin redondear. Está disponible en exportaciones directas compatibles, entre ellas CSV para Jira y HTML para revisar en Confluence. Si hay un análisis activo, revisa los datos y filtros sobre los valores originales.

En una fecha, comprueba si el libro usa el calendario de 1900 o el de 1904. El día 1 de enero de 2024 puede figurar como `45292` o `43830`, respectivamente. Para SPSS, elige **Números de serie de Excel** si necesitas esos valores numéricos. **Fechas ISO como categorías** representa ambos ejemplos con la etiqueta `2024-01-01`. Esta opción requiere días válidos completos o celdas vacías en la columna. En el SAV son categorías nominales. Para operar con días elige **Fechas de calendario de SPSS**. Así se guardan como números de segundos desde el 14 de octubre de 1582 con el formato nativo `SDATE10`. Esta opción está disponible para columnas completas de fechas válidas y celdas vacías en una exportación directa. Los días fraccionarios, las columnas mixtas y el 29 de febrero ficticio de Excel de 1900 impiden usarla. Las demás cifras mantienen sus valores originales.

En el análisis de una fecha puedes consultar el primer día, el último y la duración del período. Si tienes dos columnas de fechas elige **Relacionar dos variables**. Los intervalos corresponden a la segunda menos la primera, en días. Un resultado negativo indica que el final es anterior al comienzo. Los casos incompletos se excluyen del resumen y quedan identificados en **Casos** del informe de Excel.

Al reabrir en el editor un SAV de este perfil, escribe cada día en formato `AAAA-MM-DD`. Para dejar un valor perdido borra el contenido. Verifica la fecha escrita y descarga otra copia. Este flujo trabaja con días completos, sin horas ni conversiones de zona horaria.

### Preparar contenido para Jira y Confluence

En **Crear documento → Crear aquí** elige **Documento de Atlassian** o activa **Crear para Jira o Confluence (ADF)** en un JSON. Escribe un título con `#`, un párrafo, una lista con guiones, una cita con `>` o una tabla sencilla con barras verticales. Elige **Revisar copia** para corregir un fragmento y descarga el JSON. Se crea un cuerpo de documento ADF versión 1.

En **Editar una copia** puedes abrir un cuerpo ADF, una incidencia con descripción o entorno ADF, un comentario de Jira con ese cuerpo o una página de Confluence en formato `atlas_doc_format`. Revisa el contexto y el formato antes de sustituir cada fragmento. El texto nuevo debe tener contenido y ocupar una línea, salvo en un bloque de código. El título de página y el resumen de incidencia admiten hasta 255 caracteres. Los enlaces y las menciones se conservan sin abrirlos.

Desde una tabla de Excel puedes elegir **Tabla para Atlassian (.json)**. La primera fila será el encabezado. El límite es de 2500 celdas, 50 columnas y 1001 filas, incluido el encabezado. Estos archivos son para revisión local. Tendrás que comprobar los campos y permisos de tu espacio antes de utilizarlos allí.

### Preparar datos para SPSS

1. Abre una tabla o crea un CSV con encabezados distintos en la primera fila. En **Exportar**, elige **SPSS (.sav y .sps)**.
2. Selecciona las filas y comprueba el orden del resultado. Revisa en el diccionario cuáles son categorías y cuáles son medidas de escala. Un número de sede suele ser una categoría aunque solo contenga cifras.
3. Usa **Descargar .sav** para guardar los datos y el diccionario. La sintaxis **.sps** permite revisar la construcción de la tabla y el análisis elegido antes de ejecutarlos en tu aplicación. **Informe de Excel** guarda los resultados del análisis en otra copia.

Las variables se llaman `v1`, `v2` y siguientes. Sus etiquetas conservan los encabezados. Cada categoría recibe un código numérico desde 1 según el orden en que aparece en la tabla exportada. Si cambias el orden o filtras, comprueba de nuevo el diccionario antes de cruzar resultados. Los huecos se guardan como valores perdidos del sistema. No sustituyas un cero real por una celda vacía.

La exportación local admite hasta 64 variables y 12 000 celdas, incluidos los encabezados. Una variable nominal admite hasta 500 categorías. Para análisis o importaciones con otras aplicaciones, contrasta el número de casos, las etiquetas, los decimales y los valores perdidos con la fuente.

### Revisar casos en un archivo SAV

Abre la copia `.sav` desde el selector local del editor. En **Diccionario** revisa el significado de cada código antes de cambiar un dato. Elige las categorías por su etiqueta. Para una medida usa punto decimal y respeta la precisión indicada por la variable. Deja vacía una celda solo si el dato está ausente. Pulsa **Descargar** y vuelve a abrir la copia para comprobarla.

El editor admite archivos numéricos `$FL2` en UTF-8 de hasta 2 MiB, con 64 variables como máximo y 12.000 celdas incluidos los encabezados. Acepta el formato sin compresión de Studio y ciertos archivos con compresión por bytes. Conserva los códigos, las etiquetas y los valores perdidos del sistema. Los encabezados son fijos. La copia se descarga localmente y queda fuera de los adjuntos del chat.

Conserva el original. Si el lector rechaza la estructura, comprueba en tu programa de estadística si contiene variables de texto, compresión ZSAV o metadatos fuera del perfil admitido. Cambiar la extensión del archivo no convierte los datos.

### Analizar cambios en un SAV

Pulsa **Analizar** para revisar los casos con los cambios que tienes en pantalla. Las categorías conservan sus códigos aunque desaparezca su última observación. Elige una o dos variables y revisa los casos incluidos y excluidos antes de interpretar el resultado. Con dos medidas, por ejemplo, comprueba la correlación y la recta ajustada. Según los datos puede faltar variabilidad para estimarlas.

**Informe de Excel** guarda resultados, casos y diccionario de las variables elegidas. Descarga también la copia `.sav` para conservar todas las ediciones. Los valores ausentes se excluyen del análisis cuando faltan datos de la selección. Las tablas cruzadas se limitan a 1.000 combinaciones.

### Actualizar datos de gráficos de Excel

En una copia XLSX, modifica las celdas de origen y descarga la copia. Si dos gráficos de una hoja de resumen utilizan las mismas etiquetas o valores de otra hoja, el editor actualiza ambos cuando se pueden comprobar los rangos y valores originales. Revisa el archivo en una hoja de cálculo con recálculo habilitado. Un visor que solo lee valores guardados puede mostrar el gráfico incompleto si el libro depende de fórmulas.

Las referencias compatibles apuntan a celdas o rangos rectos dentro del libro. Una referencia externa, una fuente rota o una protección puede impedir guardar el cambio.

### Recuperar una tabla de texto Unicode

Si Excel exportó texto Unicode, abre la copia TXT, CSV o TSV con su marca de orden de bytes. Sira indica **UTF-16 LE** o **UTF-16 BE**. Al descargar, conserva esa codificación y los saltos de línea de las zonas intactas. TXT se edita como texto. Para trabajar por celdas usa un TSV o importa el archivo al añadir una hoja de Excel.

Estas copias UTF-16 solo se descargan. Para guardar una versión de texto en el chat usa un original UTF-8 compatible. Si falta la marca, el editor espera UTF-8. Si el archivo no abre, comprueba su codificación antes de convertirlo y guarda siempre el original.

### Añadir una pestaña de Excel

1. Abre un XLSX y pulsa **Añadir hoja**. Escribe un nombre distinto de los existentes, de hasta 31 caracteres.
2. Pega datos con tabulaciones, comas o punto y coma, importa un CSV o TSV UTF-8 o elige una tabla de la respuesta. Comprueba los encabezados y que cada fila tenga el mismo número de columnas.
3. Usa **Ver muestra** para revisar las primeras doce filas y ocho columnas. Las fórmulas se importan como texto salvo que actives **Permitir fórmulas aritméticas que empiecen con =**. Revisa las referencias en la aplicación de destino después del recálculo.
4. Pulsa **Crear copia**. Se abre la pestaña nueva. Continúa editando o descarga el libro.

El editor admite hasta 32 hojas, 12 000 elementos editables y un millón de caracteres en el libro. Algunas protecciones o estructuras bloquean la inserción. Las hojas ocultas pueden seguir dentro del archivo aunque se omitan en el selector. Revisa el libro completo antes de adjuntarlo.

### Resumir datos con una tabla dinámica de Excel

1. En la hoja de origen, selecciona el rango, incluida la fila de encabezados. Pulsa **Tabla dinámica** en la barra de la cuadrícula. Si no has seleccionado varias celdas, comprueba el rango propuesto y corrígelo antes de pulsar **Leer rango**.
2. Elige una columna de texto en **Agrupar por** y una numérica en **Valores de**. Elige suma, recuento, promedio, mínimo o máximo. Puedes cambiar el título del resultado y el de la pestaña.
3. Comprueba los grupos y el total general. El promedio general se calcula con los registros de origen. Pulsa **Crear copia** para abrir la pestaña nueva.
4. Para cambiar un resultado, edita una celda de datos en el origen. Pulsa **Actualizar resumen** para ver el nuevo cálculo en la copia. La descarga también recalcula. El rango es fijo. Las filas que añadas fuera del rango quedan fuera del resumen.

Prueba con estas tres columnas en `B3:D7` y elige **Zona**, **Importe** y **Suma**.

| Zona | Mes | Importe |
| --- | --- | ---: |
| Norte | Mayo | 10.25 |
| Sur | Mayo | 20.25 |
| Norte | Junio | 7.25 |
| Sur | Junio | 20 |

El resultado debe mostrar 17,50 para Norte, 40,25 para Sur y 57,75 en total. Cambia `D4` a `100.25` y comprueba que el total pasa a 147,75.

Elige hasta 2000 registros, 12 columnas, 6000 celdas incluidos los encabezados y 200 grupos. Usa encabezados únicos y datos visibles de un solo tipo por columna, sin huecos ni fórmulas. Evita nombres de grupo que solo se distingan por mayúsculas. Pueden impedirlo los filtros activos, tablas estructuradas, celdas combinadas, protecciones y formatos especiales. Se admite una tabla dinámica creada en Sira por libro compatible, con una categoría y una medida. Los resultados y los nombres de los campos quedan protegidos en el editor. Las tablas de otras aplicaciones pueden quedar en modo de solo lectura.

**Antes de compartir**, ten en cuenta que la tabla almacena en el libro una copia de todo el rango de origen. Si una columna contiene información que no quieres incluir, retírala antes de crear la tabla. Ocultarla en la vista de resultados deja los datos dentro del archivo.

### Más filas en Excel

1. Abre una copia XLSX y selecciona la hoja. Pulsa **Filas** en la barra de la cuadrícula. En un teléfono busca el icono de tres filas.
2. Pega registros sin cabecera. Usa tabulaciones o comas entre columnas. El editor muestra el rango de destino y las primeras cinco filas. Comprueba los decimales con punto. Si necesitas conservar cadenas como `12.50` al pie de la letra, marca **Guardar todos los valores como texto**.
3. Pulsa **Añadir filas**. Puedes editar las celdas, deshacer la inserción o incluir las filas nuevas al crear un gráfico. Para rellenar una fórmula, reserva la columna con ceros, pulsa **Σ** en la primera celda numérica y revisa el rango antes de aplicar.
4. Revisa las referencias de los totales y de los gráficos. Los rangos existentes siguen apuntando a las mismas celdas. El filtro sencillo de cabecera sí se amplía. Descarga la copia para conservarla.

Las fórmulas pegadas, los códigos con ceros iniciales y las cifras de más de 15 dígitos se guardan como texto. Las filas nuevas usan el formato predeterminado. Puedes añadir hasta 500 filas en total dentro del límite de 12 000 celdas editables y un millón de caracteres. La acción se ofrece en hojas rectangulares desde A1, de hasta 64 columnas. Si faltan celdas o hay filas ocultas, una tabla estructurada, protección, condiciones de filtro, rangos personalizados o validaciones de datos, utiliza el editor de origen para ampliar la hoja.

### Editar un rango de Excel

En **Editar archivo → Editar una copia**, abre un XLSX y elige la hoja. Marca el rango arrastrando el ratón o con Mayús y las flechas. También puedes hacer clic en una esquina y luego en la opuesta mientras mantienes Mayús. En un teléfono, toca una celda, abre **Editar rango** con el icono de cuatro cuadrados y escribe las direcciones en **Desde** y **Hasta**.

| Acción | Uso |
| --- | --- |
| Rellenar | Repite un valor. Cada celda mantiene su tipo. |
| Pegar | Introduce un bloque tabulado de las mismas dimensiones. Los textos como `0012` o `=1+2` se conservan en las celdas de texto. |
| Serie | Define el inicio y el incremento. La secuencia sigue por filas o por columnas desde la esquina superior izquierda. |
| Ajustar | Suma, multiplica o cambia un porcentaje sobre el valor de cada celda. Por ejemplo, escribe `-12.5` para reducir un 12,5 %. |
| Texto | Cambia mayúsculas, recorta los extremos, añade un prefijo o sustituye todas las coincidencias literales dentro del rango. |
| Fórmula | Usa `=ROUND(B2*C2,2)` en D2:D4 para calcular el importe de cada fila. Usa `$C$2` cuando debas mantener fija esa referencia. |
| Color | Resalta los números que cumplan una condición o usa una escala de dos colores. |
| Lista | Limita las opciones de una columna de texto mediante una lista desplegable de Excel. |

Pulsa **Ver cambios** para revisar las diferencias por dirección. Puedes volver y ajustar la propuesta. **Aplicar todo** actualiza el rango como un único paso que se puede deshacer. Descarga la copia para guardarla. Los cálculos de las fórmulas quedan a cargo de Excel o Calc al abrir el archivo.

Usa hasta 1000 celdas editables y contiguas de una hoja. Los huecos, celdas omitidas o valores incompatibles cancelan la propuesta completa. Usa un punto decimal y hasta 15 dígitos. Comprueba los números de origen, en particular los valores que Excel presenta como fechas o porcentajes. Las reglas de validación reconocidas siguen aplicándose. Para sustituir una fórmula usa la acción **Fórmula**. Solo admite expresiones compatibles y destinos numéricos sencillos o fórmulas editables.

### Mostrar importes, porcentajes y fechas en Excel

1. Abre un XLSX, selecciona una celda y abre el editor de rango. En **Formato numérico**, elige la primera y la última celda. Se admiten hasta 1.000 celdas por copia con números originales visibles y sin fórmulas.
2. Elige el formato y compara **Valor real** con **Vista**. Si aplicas porcentaje a `0.15`, verás `15.00%`. En soles, `1234.5` se muestra como `S/ 1,234.50`. El valor almacenado se conserva. El formato de moneda no convierte divisas.
3. Para fechas, comprueba el calendario del libro, de 1900 o 1904. Elige números enteros válidos y revisa la fecha ISO. Evita mezclar horas, fechas y texto. Revisa el resultado en Excel con tu configuración regional.

### Fijar cabeceras y preparar filtros en Excel

En **Filtros y paneles**, selecciona el rango con su fila de encabezados y los datos que deben moverse juntos. La vista previa te deja comprobar las flechas de filtro y fijar hasta 20 filas superiores y ocho columnas de la izquierda. Los rangos admiten hasta 64 columnas y 10.000 celdas. **Soltar paneles** revierte la inmovilización. Si la hoja ya tiene un filtro activo, el editor puede protegerlo para conservar sus criterios.

### Aplicar color según el valor de la celda

En **Editar rango → Color**, elige **Mayor que**, **Menor que**, **Entre los dos límites** o **Escala de dos colores**. Para marcar valores entre el 25 % y el 75 %, escribe `0,25` y `0,75`. Los dos extremos cuentan. Revisa la vista previa, aplica y guarda una copia. La regla de Excel se recalcula al editar los números.

Usa hasta 1.000 celdas con números visibles originales y un máximo de ocho reglas nuevas por copia. Evita fechas, fórmulas, rellenos previos, rangos que se crucen con otra regla y hojas con protección, celdas combinadas o tablas incompatibles.

### Validar el estado de una tarea en Excel

1. Selecciona una columna de texto sin el encabezado. En **Editar rango → Lista**, escribe `Pendiente`, `En revisión` y `Hecho`, cada uno en una línea.
2. Incluye todos los valores originales y actuales de ese rango. Revisa el resultado y aplica la lista. Para cambiar una celda, selecciónala y elige una opción bajo la cuadrícula.
3. Si intentas pegar valores incompatibles en varias celdas, el editor señala el problema y conserva el rango entero. Tras descargar, comprueba la regla de validación en la hoja de cálculo de destino. Algunas aplicaciones permiten saltarse la validación al pegar.

Se admiten hasta ocho listas nuevas por hoja y copia, de hasta 1.000 celdas cada una. Escribe entre 2 y 20 opciones distintas. Cada etiqueta debe empezar por una letra y ocupar hasta 60 caracteres. Excel limita el conjunto a 255 caracteres incluidas comillas y separadores. El editor protege las validaciones complejas o dinámicas que no puede representar.

### Ordenar filas en Excel

Selecciona una celda, abre **Editar rango** y elige **Ordenar → Toda la tabla**. Para ordenar solo algunas filas, indica las esquinas opuestas del rango e incluye todas sus columnas. Confirma si la primera fila contiene encabezados. Elige la primera columna y el sentido del orden. Para desempatar, selecciona otra columna y su dirección.

Pulsa **Ver cambios**. En cada celda que cambia, **De A5** indica que el nuevo dato proviene de A5. Comprueba la propuesta antes de aplicarla. Usa **Deshacer** para recuperar el orden anterior en un solo paso.

El editor admite hasta 1.000 celdas por selección en tablas rectangulares simples y visibles. Cada columna necesita un tipo de dato y un formato uniforme en las filas seleccionadas. Las columnas mantienen sus códigos de texto, incluidos los ceros iniciales. Los empates completos mantienen su posición relativa. No se ofrece ordenamiento en libros con fórmulas, objetos vinculados o filtros que ocultan filas.

### Revisar un XLSX adjunto con el teclado

Abre la vista previa del archivo y usa Tab para entrar en la cuadrícula. Puedes leer una fórmula en la barra **fx** y consultar el resultado guardado en la celda. Los valores pueden estar pendientes de recálculo.

- Usa las flechas para desplazarte. En una celda combinada, la selección se sitúa en la esquina superior izquierda visible.
- Inicio y Fin llevan a los extremos de la fila. Añade Ctrl o ⌘ para ir al inicio o al final de la vista previa.
- Re Pág y Av Pág cambian la posición en grupos de cien filas. Los botones de paginación seleccionan la primera celda de la nueva página.
- Lleva el foco con Tab a la hoja activa y usa las flechas horizontales para cambiar de hoja. La cuadrícula muestra hasta 200 columnas. Descarga el original para abrir todas las columnas y revisar el diseño completo.

### Comprobar los valores de una hoja de cálculo

En una vista previa, la primera hoja visible puede ser distinta de la primera hoja del libro. El visor conserva resultados como el número cero o el valor falso. Si el archivo indica que falta recalcular, puedes ver la fórmula en lugar de su último resultado. La descarga del adjunto incluye todo el libro, también las hojas ocultas.

### Si una copia necesita recálculo

Un libro puede guardar resultados que dependen de una celda editada, incluso en hojas protegidas u ocultas. Si ves **Esta copia necesita un recálculo**, puedes cancelar y seguir editando o elegir **Descargar para recalcular**. El visor oculta resultados pendientes y el editor bloquea el envío de esa copia al chat.

Abre la copia en Excel o Calc, recalcula el libro entero y vuelve a guardarlo. Revisa fórmulas, cifras y gráficos antes de adjuntarlo. Conserva el original para comparar.

### Fórmulas de Excel desde el chat

Para rellenar una columna vacía de un XLSX sencillo, prueba una de estas instrucciones completas en un solo mensaje.

- `Rellena C2:C20 con =A2*B2, ajusta las referencias por fila`
- `En la hoja «Ventas Perú», rellena C2:C20 con =($A2*B$1)+$F$1, ajusta las referencias por fila`

La edición directa admite un archivo de hasta 8 MiB, una hoja y hasta 500 filas por pedido. Usa números visibles escritos en las celdas, operaciones aritméticas y referencias de esa misma hoja. Al bajar una fila, `$A2` pasa a `$A3`, mientras que `B$1` y `$F$1` conservan la fila 1. Si el destino contiene datos, una referencia apunta a otra fórmula o hay una división por cero, revisa el aviso y corrige la instrucción o el libro. Descarga la copia y comprueba los resultados al recalcularla en tu hoja de cálculo.

También puedes resumir cada fila con una función sobre un único rango horizontal. Prueba estos pedidos por separado, usando la última copia para el segundo.

1. `En la hoja «Ventas», rellena D2:D20 con =SUMA(A2:C2), ajusta las referencias por fila`
2. `En la hoja «Ventas», rellena F2:F20 con =MAX(A2:C2), ajusta las referencias por fila`

Se admiten SUMA, PROMEDIO, MIN y MAX, además de SUM y AVERAGE. Cada fila debe incluir de 2 a 128 celdas numéricas contiguas, hasta 32.000 valores por operación. El cero numérico cuenta. Un hueco, un número escrito como texto, un valor oculto o una precisión que no se pueda comprobar pueden impedir el cambio.

El XLSX guarda la función en inglés y el resultado calculado. Al encadenar ediciones, solo se conservan resultados anteriores si se vuelven a comprobar sobre los mismos datos dentro del límite. Otras fórmulas pueden aparecer sin valor hasta abrir el archivo en una hoja de cálculo y recalcular.

### Operaciones de Excel con el agente

Adjunta el libro e indica la hoja por su nombre y el rango. Puedes pedir «En Ventas, multiplica las unidades de B por el precio de C en D2:D40. En E2:E40 calcula el impuesto usando el porcentaje fijo en F1. Conserva los formatos, comprueba la primera y la última fórmula y recalcula los importes de una copia».

El agente puede rellenar hasta 5.000 celdas por operación y comprobar bloques de valores antes de sustituirlos. Para conservar códigos largos o textos que empiezan por `=`, indica que son texto. Para una fórmula, usa referencias A1 del mismo libro. Las combinaciones, las fórmulas compartidas o matriciales y las hojas protegidas pueden impedir el cambio. Revisa el resultado al abrirlo en Excel, sobre todo si el libro usa funciones que difieren de LibreOffice.

### Cambiar una aparición desde el chat en PowerPoint

Adjunta un PPTX y prueba «En la diapositiva 3, cambia solo la segunda aparición de “Lima” por “Quito”. Conserva los estilos y las notas». El número sigue el orden de la presentación. Si hay varias coincidencias, indica una sola, por ejemplo la segunda o la última. Usa comillas para separar el texto original de la sustitución.

Comprueba la diapositiva y las notas en la copia descargada. La edición directa admite una sustitución literal en texto compatible. Las instrucciones ambiguas, los textos complejos y las animaciones que dependen de posiciones de caracteres pueden requerir una edición manual.

### Actualizar las notas del presentador en PowerPoint

Abre un PPTX en el chat e indica una sola diapositiva por su número. Escribe un párrafo entre comillas. Estos dos ejemplos realizan acciones distintas.

- Para agregar un párrafo al final, pide «Añade “Contar una anécdota” a las notas del presentador de la diapositiva 3».
- Para sustituir todas las notas de esa diapositiva, pide «En la diapositiva 3, reemplaza las notas del presentador por “Pedir ejemplos”».

Revisa las notas de la copia descargada. La edición directa admite diapositivas visibles de la 1 a la 200 y un texto de hasta 2000 caracteres por petición. El resultado admite hasta 16 000 caracteres y 501 párrafos. Los campos, enlaces, notas compartidas o protegidas pueden impedir el cambio. Se conservan las notas de las demás diapositivas.

Si el último párrafo ya coincide con el que quieres añadir, no se agrega otra vez. Si perdiste la confirmación, consulta el recibo antes de crear un pedido nuevo. Una solicitud independiente puede contar como un uso aunque indique que el contenido ya coincide.

### Corregir los datos de un gráfico en PowerPoint

En **Editar copia** abre un PPTX y selecciona un gráfico editable. Revisa la tabla antes de cambiar el título, los nombres de las series, las categorías o los valores. La descarga actualiza también el libro de Excel incrustado. Los colores de la vista previa sirven para distinguir las series. La copia conserva los estilos del archivo.

Se admiten gráficos sencillos de líneas, columnas, barras horizontales y circulares 2D de una serie con valores comprobables. Si el circular contiene datos negativos o solo ceros, corrige las cifras para ver los sectores. Puedes mantener el gráfico original y editar otro elemento. Los gráficos combinados, apilados, con enlaces externos o con orígenes protegidos pueden requerir PowerPoint.

### Dar formato a una frase en PowerPoint

Para cambiar una aparición concreta, indica la diapositiva, el nombre de la forma o un fragmento vecino y la posición de la frase. Por ejemplo, «En la diapositiva 1, dentro de Plan, pon solo el segundo “En revisión” en negrita roja y 25 puntos. Conserva el resto del texto, el formato y las notas». El agente puede separar una frase del resto de su párrafo, incluso cuando cruza fragmentos de estilos distintos.

El formato explícito se puede comprobar en la copia. La vista previa ayuda a revisar el resultado visual y los estilos que dependen del tema. Los campos automáticos, como el número de diapositiva, requieren edición en la aplicación de origen.

### Insertar texto o formas en una diapositiva

1. Abre un PPTX en **Editar copia** y selecciona la diapositiva. Pulsa **Insertar** debajo de las notas.
2. Elige texto, rectángulo, rectángulo redondeado, óvalo o flecha. Escribe el texto del objeto y elige el color, el tamaño de letra y la posición. El esquema muestra los cuadros editables. Las imágenes, los gráficos y el fondo pueden ocupar zonas que parecen libres.
3. Pulsa **Insertar** para aplicar el cambio. El nuevo objeto queda seleccionado. Puedes revisar el texto o usar **Posición y tamaño** para moverlo y ajustar sus medidas. Usa **Deshacer** para retirar la inserción y **Rehacer** para recuperarla.
4. Descarga la copia y revisa la composición final. El objeto se conserva como texto o forma editable. En algunas presentaciones con animaciones, protecciones o elementos no compatibles, la inserción se desactiva.

### Alinear y distribuir varios cuadros en PowerPoint

Abre **Posición y tamaño → Alinear varios** en una diapositiva compatible. Elige los cuadros en el esquema o por nombre en la lista. El contorno de la selección sirve de referencia.

- Con dos o más cuadros puedes alinear los bordes o los centros.
- Con tres o más puedes elegir **Horizontal** o **Vertical** para igualar el espacio entre ellos. Los dos cuadros de los extremos mantienen su posición en ese eje.
- Revisa el esquema y aplica cuando el reparto sea correcto. Se conservan las dimensiones y las capas. Deshacer afecta al conjunto.

Los adornos fijos aparecen en gris. Si faltan coordenadas, se produciría una superposición o el orden es ambiguo, prueba con otra selección. Esta operación requiere una diapositiva estática y compatible de hasta 100 objetos. Abre la copia en PowerPoint para comprobar fuentes y saltos de línea.

### Una segunda versión de una diapositiva

1. En una copia de PowerPoint PPTX, selecciona la diapositiva. Puedes cambiar el texto, darle formato o ajustar sus cuadros antes de duplicarla.
2. Pulsa **Duplicar** en la barra de diapositivas. En el teléfono es el icono de dos hojas con un signo más. La copia aparece a la derecha de la elegida, con la indicación **Copia**. La búsqueda se limpia para mostrar el resultado.
3. Cambia el título o una celda de la tabla en la copia. Si hay un gráfico compatible, prueba a cambiar un dato. El gráfico de origen conserva su propio libro de Excel. Revisa también las **Notas del presentador**, que se copian con la diapositiva y viajan dentro del archivo.
4. Usa las flechas para mover la copia y **Deshacer** para revertir una acción. **Recuperar el orden inicial** lleva las diapositivas originales al principio y sitúa las copias al final en orden de creación. Para retirar la copia recién creada, deshaz la duplicación. Guarda el resultado con **Descargar copia**.

El editor admite hasta 200 diapositivas en esta operación. Si encuentra elementos que no puede trasladar de forma segura, como una animación o una transición, conserva el trabajo anterior y avisa. El botón puede faltar en archivos con secciones, diapositivas ocultas o notas que el editor no puede interpretar. Los archivos ODP admiten reordenación, sin duplicación.

### Quitar una diapositiva

Selecciona la diapositiva, pulsa **Quitar diapositiva** y comprueba el número antes de confirmar. Se quitan también las notas asociadas. Puedes deshacer el cambio en el editor. Conserva al menos una diapositiva y revisa los enlaces internos. Si hay dependencias que el editor no puede conservar, la operación se bloquea.

### Guion de una presentación

En un chat con edición de Office disponible, adjunta el PPTX y especifica la lámina y la operación. Por ejemplo, «Duplica la diapositiva 2 conservando su gráfico y sus notas. Añade al final de las notas de la copia un párrafo que diga “Explicar el periodo de medición”. Deja intacta la diapositiva original. Verifica ambas notas y entrega el PPTX».

También puedes pedir objetos editables. Por ejemplo, «En la segunda diapositiva, busca un espacio libre e inserta un rectángulo azul con esquinas redondeadas y el texto “+14 %”. Nómbralo Demanda. Añade a la derecha un cuadro de texto independiente con “Zona norte”. Reabre la presentación y comprueba que puedo editar ambos objetos». El agente puede darles nombre, texto alternativo, posición y tamaño en milímetros, formato, relleno y contorno. Revisa en la presentación si se superponen a otras formas.

Las notas se guardan como texto del orador. El PDF normal enseña solo la diapositiva. Revisa las notas en el archivo editable y comprueba la numeración si moviste las láminas. Si el agente señala que las notas son parciales o que hay campos o enlaces incompatibles, conserva el original y comprueba el contenido completo antes de sustituirlo.

### Un libro electrónico

En **Crear aquí**, selecciona **Libro EPUB**. La primera línea es el título. Escribe una línea por párrafo, `##` antes de un capítulo y `###` antes de un apartado. Usa `- ` para listas y dos asteriscos a cada lado de una frase para ponerla en negrita. El archivo nuevo usa EPUB 3 e incluye un índice enlazado y otro NCX de compatibilidad. El idioma de los metadatos sigue al del editor.

En **Editar una copia**, el título del libro y los textos aparecen en el orden de lectura. Los dos números de cada sección identifican su posición en el libro y el bloque de texto dentro de ella. Busca una frase y revisa su posición cuando aparezca más de una vez. Al renombrar un encabezado, se actualizan los rótulos simples de índice que apuntan a él y coinciden con su texto anterior. Un rótulo personalizado conserva su redacción.

La descarga es local. El editor admite un subconjunto de libros adaptables EPUB 2 y 3 de hasta 20 MB, con 250 secciones y 800 archivos internos como máximo. Conserva ilustraciones locales compatibles y omite bloques complejos, por ejemplo los que mezclan texto con enlaces o imágenes. Quedan fuera libros protegidos, maquetación fija, scripts, hojas de estilo con recursos externos o fuentes incrustadas y formatos de imagen no compatibles. Revisa el resultado en tu lector habitual.

### Un cuaderno de Jupyter

1. En **Crear aquí**, elige **Cuaderno Jupyter**. Escribe Python 3. En una línea aparte, usa `# %%` para comenzar una celda de código, `# %% [markdown]` para una de Markdown y `# %% [raw]` para texto literal. Las líneas de Markdown conservan sus símbolos. Pulsa **Revisar copia**. También puedes abrir un archivo `.ipynb` desde **Editar una copia**.
2. Elige una celda por número. Con `Ctrl + F` o `⌘ + F` busca texto exacto. Pulsa Intro para ir al siguiente resultado. Puedes reemplazar una coincidencia o confirmar el cambio en todas las celdas. Las salidas y los adjuntos quedan fuera de la búsqueda.
3. Las flechas cambian el orden. Los botones **Código**, **Markdown** y **Texto** añaden una celda después de la seleccionada. Puedes eliminar celdas, deshacer o rehacer. **Restaurar** recupera el texto original de la celda seleccionada.
4. Descarga la copia en tu dispositivo. Cambiar una celda de código retira sus salidas y su contador de ejecución. Cambiar o eliminar código también quita los widgets guardados del cuaderno. Al mover una celda existente, sus resultados viajan con ella. Si pueden haber quedado desactualizados, usa **Quitar todos los resultados y widgets de la copia**. Se conservan otros metadatos y los archivos adjuntos a celdas. Revísalos antes de compartir.

Se admiten cuadernos UTF-8 de Jupyter 4.0 a 4.5 de hasta 8 MB, 1000 celdas y un millón de caracteres de contenido editable. El estudio trabaja en tu navegador sin ejecutar las celdas, representar HTML, cargar imágenes ni enviar el cuaderno al chat. Si después abres una copia en Jupyter, comprueba el contenido y el origen antes de ejecutar código o confiar en ella.

## Buscar, leer y recordar fuentes

En **Chat agéntico**, abre **Buscar en la web**. Escribe una consulta o pega la dirección pública de una página. En **Lectura** puedes limitar la búsqueda por sitio o fecha, volver a resultados anteriores y buscar palabras dentro del texto recuperado. Comprueba los avisos de lectura antes de citar. Un resultado puede tener solo un resumen o carecer de acceso.

### Acotar una búsqueda desde el chat

En Chat agéntico o Coding, prueba «Busca informes solares site:example.org -site:archivo.example.org». En una búsqueda web general, el primer operador incluye ese dominio y sus subdominios. El segundo excluye el subdominio indicado. Puedes combinar varios sitios. Usa nombres de dominio públicos sin ruta, sin comillas alrededor del operador y separados por espacios.

Si ninguna fuente coincide, revisa la ortografía o amplía el ámbito. Estos operadores se aplican a la búsqueda web general. Una dirección abierta directamente, una búsqueda especializada, los adjuntos y el texto que ya estaba en la conversación tienen otros controles. Para comprobar una afirmación, abre la fuente citada.

Si el agente necesita otra búsqueda, puedes comprobar las fuentes que esa consulta añadió a la respuesta. Una búsqueda vacía no ocupa un número de cita. Al abrir de nuevo el chat, revisa el título y el enlace de la fuente antes de utilizarla.

Si quieres trabajar con lo que ya tienes, escribe «Usa solo lo anterior» o «No consultes otras fuentes». Estas instrucciones se aplican al turno actual. Un enlace acompañado de «solo esa fuente» puede requerir la lectura de esa dirección.

### Retomar una búsqueda

En **Fuentes**, usa **Retomar búsqueda** para volver a editar la consulta de una respuesta. Tiene que ser una consulta pública identificable en el historial de tu propio chat, con al menos una fuente utilizada. Si el texto se acortó, se reformuló o pertenece a una conversación compartida, el botón puede faltar. Los enlaces siguen disponibles.

El cuadro de mensaje debe estar vacío y sin acciones pendientes. Al pulsar, la consulta queda como borrador. Puedes revisarla y decidir si quieres seleccionar la búsqueda en la web antes de enviarla. En el móvil, Fuentes se cierra cuando la copia termina.

### Consultar varias páginas

Abre **Nueva pestaña de lectura** con el botón **+** del encabezado. En cada resultado tienes un botón para abrirlo en otra pestaña del lector. También puedes mantener `Ctrl` o `⌘` al pulsar el título o un enlace del artículo. Desde la barra de direcciones, `Ctrl + Intro` o `⌘ + Intro` abre una búsqueda o una dirección en una pestaña nueva. Las flechas recorren las pestañas cuando una está enfocada. Inicio y Fin van a los extremos y Suprimir cierra la pestaña activa si hay otra abierta.

**Reintentar** repite la solicitud que falló. **Recargar** actualiza la lectura que ya estaba abierta. Si has empezado otra consulta, se conserva en el cuadro de búsqueda con sus filtros. Comprueba la consulta que aparece en los resultados y pulsa **Buscar** solo cuando quieras enviar la edición.

Cada pestaña conserva su dirección, sus filtros, su posición y hasta 20 entradas de historial. Puedes abrir seis. Cambiar de pestaña deja que termine una lectura pendiente. Cerrar la pestaña cancela su espera. Al pasar a **Interactivo** o llevar una cita al cuadro de mensaje, puedes volver a las lecturas terminadas del mismo chat. Este retorno temporal se pierde al recargar, cerrar sesión o cambiar de cuenta o conversación. Para continuar tras una recarga, guarda una copia explícitamente. **Interactivo** usa su propia sesión.

- Enfoca el lector y pulsa `Ctrl + F` o `⌘ + F` para buscar dentro de la página. Para comparar un término con otras páginas, abre al menos dos pestañas y carga una lectura. Pulsa la lupa **Buscar en pestañas** o usa `Ctrl + Mayús + F` o `⌘ + Mayús + F`. Escribe el texto y elige el pasaje con el ratón, el dedo o las flechas e Intro. El lector resalta esa aparición y permite recorrer las otras en la misma página. Esc cierra la búsqueda.
- La lupa busca en el texto de los artículos disponibles al abrir el panel, incluidas las copias locales. Omite los borradores, el historial, los listados de resultados y las pestañas con errores o cargas pendientes. Si una carga acaba después, vuelve a abrir el panel. La consulta permanece en el dispositivo. Se muestran hasta 500 coincidencias por página, en grupos de ocho.
- **Seleccionar** reúne hasta tres fuentes. Al elegir una página abierta se conserva la versión leída. Si su contenido cambia, quita la fuente y selecciónala otra vez para citar la lectura nueva. En un resultado pendiente, lee la página para capturar su contenido. Abre **Fuentes** y pulsa **Leer y citar** para una página o **Comparar fuentes** para varias. Elige pasajes y añade tus notas. Puedes preparar un informe de Word, una presentación de PowerPoint, una tabla de citas de Excel o referencias RIS. Descarga tu trabajo antes de cerrar el lector.
- **Enlaces guardados → Guardar lectura** permite crear una copia local en el navegador. Revisa las búsquedas y páginas antes de confirmar. Se guarda el último resultado de cada pestaña con sus filtros y posición, la selección de fuentes, las lecturas comparadas, las citas y las notas. El historial anterior, las direcciones sin enviar y las búsquedas pendientes quedan fuera.
- Si dos direcciones seleccionadas llevan a una misma página, la copia local distingue qué lectura corresponde a cada enlace. Antes de citar, revisa el enlace original y la dirección final.
- **Retomar lectura** reemplaza el trabajo abierto en el lector sin repetir las búsquedas. Comprueba la fecha de lectura. **Actualizar** vuelve a consultar la pestaña. **Actualizar copia** reemplaza la copia local. Si otra ventana la ha cambiado, pulsa **Volver a cargar** y revisa la versión antes de continuar.
- Tienes una copia de hasta 1,5 MB por cuenta y chat, y otra para el inicio sin conversación. La copia queda sin cifrar en ese perfil de navegador. Evita guardar información sensible o usar un perfil compartido. Caduca a los siete días y se limpia al volver al panel de guardados. Usa **Borrar copia** para quitarla antes, incluso si vas a cerrar sesión. Borrar los datos del sitio también puede eliminarla. La recuperación se limita a este dispositivo y es independiente de la memoria del asistente.
- **Usar en el chat** incorpora la referencia al borrador. Revisa el texto antes de enviarlo.
- **Guardar enlace en memoria** pide confirmar la URL. Revisa los parámetros de la dirección antes de aceptarla. Para este marcador se guarda la dirección pública en la categoría Trabajo. Usa el icono de marcador para consultar los enlaces y **Memoria** para revisar o borrar el recuerdo. Quitar el marcador deja intactos los mensajes y archivos donde ya lo hayas citado.
- **Interactivo** abre el navegador de la sesión cuando está disponible. Los filtros de sitio y fecha son del lector. Una consulta con filtros no se reenvía al pasar al modo interactivo. Hace falta un servicio de navegación aislado para usarlo fuera de las pruebas locales.

Si vuelves al lector mientras se guarda el enlace, espera a que termine. Puedes reintentar si falla. Si quitas un marcador en otra vista, abre de nuevo la lista completa de enlaces en la misma cuenta para actualizar su estado.

Desde una lectura, elige **Interactivo** para abrir la página en una pestaña del navegador. Si existe una pestaña que coincide, Sira intenta seleccionarla. Para consultar las pestañas actuales sin enviar la dirección del lector, usa el globo del encabezado. Abre **Más opciones del navegador → Volver al lector** para recuperar la lectura. La referencia a la sesión interactiva se conserva dentro de esta visita. Al cerrar el panel o cambiar de cuenta o chat, Sira deja de usar esa referencia. Cerrar el panel no garantiza que se detenga un trabajo que siga en el servidor.

Si una dirección contiene parámetros privados, quitar esos parámetros puede llevar a otro documento. En ese caso Sira puede mostrar **Enlace no disponible** junto al número de la fuente. Conserva la página original en el lector si necesitas comprobarla más adelante.

Si en **Interactivo** aparece **Comprobar estado**, Sira perdió la confirmación de una acción. Pulsa ese botón para consultar las pestañas de la sesión. Revisa la página actual antes de volver a abrir o cerrar una pestaña, recargar o cambiar de página. Una pulsación nueva puede repetir la acción original.

Al abrir una página que redirige a otra dirección pública, el lector identifica la captura por la página que se leyó. **Recargar** actualiza esa posición del historial. Si confirmas que quieres guardar el enlace en memoria, las otras pestañas del mismo lector pueden ver el resultado. Si borras la dirección de tu memoria, podrás volver a guardarla con otra confirmación.

### Contrastar una cita con una segunda lectura

1. Abre una página en **Lectura** y pulsa **Seleccionar**. Si quieres revisar citas concretas, marca los pasajes en **Revisar fuentes** y vuelve a la lectura.
2. Actualiza la pestaña o abre otra lectura de la misma dirección. Pulsa **Comparar con esta pestaña** debajo del aviso de selección. Revisa las fechas. La pestaña actual también puede mostrar una versión anterior.
3. Usa las flechas para recorrer las diferencias entre pasajes. Para cada cita, comprueba dónde aparece literalmente en la pestaña. Si el mismo texto se repite, revisa el contexto antes de usarlo en un informe.

Esta comparación usa los textos ya abiertos. Las citas siguen ligadas a la selección original y la comprobación no vuelve a pedir las páginas. Cambiar el orden o la división de los pasajes puede cambiar la comparación. Si una lectura es parcial, que una frase no aparezca en los pasajes recibidos no demuestra que el sitio la haya eliminado.

### Preguntar por una o varias citas

1. Abre **Buscar en la web**. Usa **Seleccionar** en los resultados y abre **Revisar fuentes → Leer y citar** o **Comparar fuentes**.
2. Pulsa **Citar** en cada pasaje de interés. En **Notas** puedes escribir comentarios para ti. Para preguntarle al modelo, pulsa **Preguntar sobre citas**.
3. Marca solo los pasajes necesarios. Comprueba su texto, dominio, número y si la lectura es parcial. Escribe la pregunta y pulsa **Preguntar en el chat**. Si tienes un borrador, adjuntos, herramientas o un turno en curso, termina ese trabajo primero.
4. En la conversación, despliega **Citas de lectura** para ver lo enviado. En una respuesta terminada puedes pulsar un marcador como `[C1]` para contrastar el texto. Comprueba la interpretación del modelo. Un marcador indica el pasaje citado, sin garantizar que sostenga la afirmación.

El envío comparte la pregunta y las citas marcadas con el chat y el proveedor del modelo. Se guardan como mensajes. Cada cita incluye solo su código, dominio, número de pasaje, estado de lectura parcial y texto literal. Examina el propio texto por si contiene enlaces o datos privados. El envío excluye tus notas, los demás pasajes, las direcciones de las páginas y el historial anterior. Esta respuesta usa texto, sin herramientas ni nuevas lecturas web.

Puedes enviar hasta doce citas de 700 caracteres cada una, una pregunta de 3.000 caracteres y un máximo de 18.000 caracteres en el mensaje completo. Vuelve a abrir **Buscar en la web** en el mismo chat para retomar una vez el cuaderno que dejaste al enviar. Se pierde al recargar, salir de la cuenta o cambiar de conversación. Para una copia duradera, descarga el informe. Para retomar la lectura durante siete días, usa **Guardar lectura** en el dispositivo.

Al usar en el chat los enlaces elegidos desde el inicio, comprueba las direcciones en el borrador. Las notas de la selección quedan en la libreta local al abrirse la conversación para ese envío. Solo el contenido que decidas incluir se incorpora al mensaje. Cambiar de cuenta o interrumpir esa sesión desvincula la libreta anterior.

### Si cambias la memoria mientras trabaja el agente

Si el cambio se confirma durante la lectura de una página, la respuesta puede continuar con el historial de esa conversación y sin los recuerdos descartados. Si el mensaje ya estaba preparado con datos personales, Sira puede detenerlo y pedirte que revises tus preferencias. Comprueba las acciones terminadas y los archivos generados antes de repetir la solicitud. Los datos ya enviados y las acciones ya ejecutadas no se pueden retirar con ese cambio.

Si desactivas la memoria automática y falla la confirmación, revisa el estado antes de volver a activarla. Las pestañas del mismo navegador pueden conservar la opción restrictiva para tu cuenta si tienen acceso al almacenamiento local. Con el almacenamiento bloqueado, esa protección local solo dura mientras la vista permanezca abierta. Para que el cambio se aplique en otros dispositivos necesitas la confirmación del servidor.

### Guardar parte de una respuesta

1. En una respuesta terminada abre **Más acciones → Recordar esto**. El cuadro muestra lo que se guardaría en la cuenta actual.
2. Si la respuesta supera los 400 caracteres, elige un fragmento en **Respuesta original** y pulsa **Usar selección** o redacta un resumen. El texto se puede revisar antes de confirmar. El contador mide el texto en una línea y agrupa los espacios repetidos.
3. Elige la categoría y confirma con **Guardar en memoria**. **Cancelar** o **Esc** descarta el borrador antes del envío. El mensaje original y el texto del compositor se conservan.
4. Abre **Memoria** para consultar, corregir o eliminar el recuerdo. Si aparece un error de cuenta, vuelve a entrar con la cuenta adecuada antes de guardar. Evita incluir información confidencial.

Si el aviso indica que no se pudo confirmar el cambio, revisa la lista de **Memoria** antes de volver a guardarlo o borrarlo. La operación pudo completarse aunque se interrumpiera la respuesta. El borrador del recuerdo se conserva mientras tengas abierto el cuadro. Copia el texto antes de cerrarlo si lo quieres conservar.

### Volver a un enlace guardado desde el navegador

Una dirección escrita en la barra queda pendiente mientras cierras otra pestaña. Pulsa **Intro** para visitarla o **Esc** para recuperar la dirección de la página actual. Si pasas a otra pestaña, el navegador muestra la dirección de esa pestaña.

1. Desde una página pública del navegador **Interactivo**, abre **Más opciones del navegador → Guardar enlace en memoria**. Lee la dirección completa y confirma si quieres que forme parte de Memoria en la categoría Trabajo.
2. Para recuperarlo, abre **Más opciones del navegador → Enlaces guardados**. Puedes filtrar por dominio o por una parte de la dirección. Verás hasta 100 direcciones públicas distintas. Para encontrarlas se consultan hasta 512 entradas recientes de Trabajo que comienzan por una dirección web. En **Memoria** puedes revisar las demás.
3. Elige una dirección. Se coloca en la barra sin visitar la página. Comprueba el dominio y pulsa **Ir** o **Enter**. Con **Esc** puedes descartar la dirección. Si ya habías escrito otra, termina o descarta primero ese borrador.

Si ya confirmaste el guardado y cambias de pestaña mientras llega el recibo, la misma dirección queda en espera. Regresa a la pestaña original para ver **Enlace guardado**. Este seguimiento solo dura durante esa visita. Después de recargar, consulta **Enlaces guardados** antes de repetir la operación.

La lista es de la cuenta. El filtro se queda en el dispositivo y se descarta al cerrar el cuadro. No está disponible mientras el agente navega, durante un inicio de sesión ni al revisar una acción o dibujar. Las direcciones guardadas se gestionan desde **Memoria**.

### Buscar en la lectura desde el chat

Con un artículo visible en el lector, escribe «Busca en esta página el precio de hoy» o «Localiza la palabra “energía” en esta página» y pulsa **Enter** en el chat de texto, sin adjuntos ni herramientas seleccionadas. Aparece el contador de coincidencias del artículo. El mensaje sigue como borrador. Si no tienes abierto un artículo compatible, el aviso te indica cómo abrirlo. Para recorrer varias lecturas usa el buscador de las pestañas.

### Buscar dentro de la página interactiva

En una página pública, usa **Más opciones del navegador → Buscar en esta página**, o pulsa `Ctrl + F` o `⌘ + F` con el foco en el navegador. Escribe la frase y pulsa **Enter** para buscar y avanzar. **Mayús + Enter** retrocede y **Esc** cierra el buscador. Un contorno ámbar marca el texto unos segundos. Puedes recorrer hasta 500 coincidencias.

El término solo se envía al servidor de la sesión al confirmar. No se añade al chat ni a Memoria. La búsqueda omite formularios, contenido editable, marcos, texto oculto e imágenes. Se limita al documento principal y avisa si queda texto sin revisar. Usa el modo Interactuar y borra los dibujos antes de buscar. Durante un inicio de sesión, una revisión de acción o la navegación del agente, el acceso a esta función queda suspendido.

### Preparar archivos a partir de las lecturas

Abre **Ver notas** en la comparación de fuentes y elige **Formato del archivo**. Puedes descargar o usar **Editar copia** sin perder lo que escribiste en el lector. Si cambias la copia, el cuaderno de lectura conserva su versión anterior.

- **Word · Informe** incorpora una llamada nativa después de cada cita. En **Notas al pie** busca un número de pasaje o el dominio de una página. La llamada lleva el título leído, el pasaje, el estado, la hora de consulta en UTC y la dirección final. La lista de fuentes conserva el enlace seleccionado si la página redirigió la lectura.
- **PowerPoint · Presentación** combina portada, síntesis, citas y fuentes. El texto de cada cita sigue siendo editable. Las citas largas se distribuyen en varias diapositivas con la misma referencia. **Notas del presentador** incluye los enlaces completos y tus notas personales. Revísalas antes de compartir el archivo. Si cambias el orden de las diapositivas, revisa los números de página del diseño.

El lector conserva la diferencia entre una fuente abierta por completo, una lectura parcial y una fuente pendiente. Una selección sin leer aparece en la lista, con su dominio. Las citas se crean a partir del texto recuperado. La hora indicada corresponde a la consulta.

### Añadir citas a un documento que ya tienes

Elige una cita en el cuaderno de lecturas. Comprueba el título, el pasaje, la posición, si la lectura es parcial y el enlace final. Si hubo una redirección también puedes revisar el enlace solicitado. El selector te permite usar varias citas en la misma copia, hasta el límite de 12 del cuaderno.

- En **Citar en un DOCX** abre el archivo, selecciona el texto que llevará la llamada y pulsa **Añadir nota al pie**. Elige la **Cita del cuaderno** y pulsa **Usar cita del lector**. Revisa el texto antes de insertarlo. Para citar otro pasaje, selecciona su destino y repite estos pasos sin salir de la copia.
- En **Citar en un PPTX** elige la diapositiva y abre **Notas del presentador**. Revisa la referencia y el número de diapositiva antes de añadirla. La cita se agrega después de las notas previas y queda fuera del área proyectada. El editor señala si ya está en esa diapositiva o si excede las 300 líneas o los 12.000 caracteres de las notas.
- En **Añadir citas a un XLSX** abre el libro y marca los pasajes. Pulsa **Revisar pestaña** y comprueba qué filas se incorporarán en el orden del cuaderno. Si cambias la selección, vuelve a revisarla. **Añadir y abrir la copia** crea una pestaña con un nombre disponible, por ejemplo **Citas 2**. Las referencias y los valores como `00042` o `=SUM(A1:A3)` se escriben como texto. Tus comentarios personales y tu síntesis no se incluyen. Puedes deshacer la incorporación de la hoja completa.

Las citas inválidas quedan fuera del selector. Si la elegida ya no se puede comprobar, vuelve a abrir la fuente y selecciónala de nuevo. Descarga la copia y ábrela para revisar las posiciones. Adjuntarla al chat requiere una confirmación aparte.

### Localizar dos citas idénticas

Si la misma frase aparece dos veces, selecciona la aparición concreta antes de citar. Al regresar desde la nota, comprueba el resaltado. Los informes pueden indicar la posición dentro del párrafo mediante un intervalo en unidades UTF-16. Se cuenta desde cero y se excluye el límite final. Por ejemplo, `[25, 27)` cubre dos unidades y puede identificar el segundo «42» de una misma oración.

## Abrir una conversación compartida

Revisa el texto y los nombres de los adjuntos antes de compartir. Un enlace puede incluir una conversación completa o una pregunta con su respuesta. La copia muestra los nombres de archivos y las referencias públicas compatibles. Los archivos privados siguen en la cuenta de origen. Los datos personales que escribas directamente en el texto pueden quedar a la vista.

Al abrir un enlace válido con sesión iniciada se intenta guardar una copia en esa cuenta. Si el contenido cambia, la sesión cambia o la confirmación se interrumpe, revisa tus chats antes de abrir de nuevo el enlace. Una nueva visita puede crear otra copia. Revocar el enlace no elimina las copias guardadas con anterioridad.

## Encontrar y revisar código

Si quieres modificar una aparición concreta, indica el archivo, la frase literal y el número de aparición. Por ejemplo, «En `src/ciudades.txt`, cambia solo la segunda aparición de Lima por Piura y vuelve a leer el archivo». La edición numerada de Coding cuenta desde uno. Los espacios, las comillas y los saltos de línea forman parte de la coincidencia. Tras un cambio externo, vuelve a comprobar el texto antes de editarlo.

En **Coding**, abre el editor de un proyecto vinculado a tu conversación. Pulsa la lupa o `Ctrl + P` para abrir un archivo por nombre. Elige **Buscar texto** para encontrar coincidencias dentro del proyecto. También puedes pulsar `Ctrl + Mayús + F` desde el editor. En Mac usa `⌘` en lugar de `Ctrl`.

Escribe el texto literal, acota la ruta si hace falta y pulsa **Buscar**. El botón **Aa** distingue mayúsculas. **Palabra completa** distingue, por ejemplo, `total` de `subtotal`. Las flechas recorren la lista e Intro abre la coincidencia seleccionada. Si su versión cambió, actualiza la búsqueda antes de editar.

- **Solo borradores** busca en el texto sin guardar del archivo activo y las pestañas fijadas de ese editor. Una búsqueda del proyecto también tiene en cuenta estos cambios locales. El contenido del borrador se compara en el navegador.
- Las búsquedas del proyecto envían al servidor el texto y las opciones elegidas. Evita pegar datos privados. Se revisan archivos de código y texto visibles para Git. Se excluyen, entre otros, archivos ocultos, rutas protegidas y binarios. Una consulta admite hasta 128 caracteres. El límite de lectura es de 500 archivos y 8 MiB en conjunto, con 500 KiB por archivo y hasta 150 resultados. Usa el filtro de ruta si el informe es parcial.
- Al abrir otro archivo desde un resultado, el editor fija un borrador pendiente para conservarlo. Puedes fijar hasta ocho pestañas. Usa **Diferencias** para revisar el cambio y guarda cada archivo. Si el proyecto cambió durante la edición, compara las versiones antes de decidir cómo combinar los cambios.
- Los borradores de recuperación pertenecen a la pestaña del navegador y caducan. Descarga una copia o guarda los cambios en el proyecto antes de cerrar la pestaña o cambiar de dispositivo.

### Revisar una propuesta de cambios en Coding

Cuando eliges otro repositorio, espera a que aparezcan sus ramas y comprueba la selección. Una respuesta pendiente del anterior no debe sustituirla. Si la sesión caduca, vuelve a iniciar sesión y revisa el destino antes de reintentar la vinculación.

En **Cambios**, revisa el destino, los archivos y el título antes de pulsar **Revisar PR**. Seleccionar un archivo filtra las diferencias que ves. La propuesta incluye todos los archivos indicados en el plan. **Cancelar** conserva tu título y vuelve a la revisión. Solo **Confirmar y abrir PR** solicita la escritura. El plan dura diez minutos. Si cambia el contenido, el destino o la cuenta, actualiza los cambios y vuelve a revisar el plan. Una vista incompleta sirve para leer los cambios y puede requerir que reduzcas el conjunto de archivos para continuar. Si se interrumpe la conexión al confirmar, comprueba primero si la rama o la solicitud ya existe.

### Cambiar entre Coding y Chat con un borrador

Si estás leyendo una página y necesitas revisar código, pulsa **Coding**. Para recuperar las pestañas y las notas, vuelve a **Chat agéntico** y abre **Buscar en la web** en la misma conversación y el mismo proyecto. **Cerrar navegador** descarta la lectura abierta. Para retomarla después de recargar la aplicación usa **Guardar lectura** antes de salir.

Para volver a una edición, regresa a **Coding** en la misma conversación y elige el archivo. Si el editor avisa de que hay cambios solo en esta vista, la copia temporal se conserva mientras sigas en esa pestaña, cuenta, chat y proyecto. Puede ocurrir si falta espacio en el navegador o si el texto se excluye del almacenamiento por privacidad. Guarda el archivo antes de recargar, salir o cambiar de proyecto. Una segunda pestaña no comparte esa copia temporal.

Si un corte interrumpe la comprobación de un proyecto ya abierto, puedes conservar el borrador en esa misma vista y usar **Volver a comprobar el proyecto**. Mientras siga pendiente, puedes escribir y revisar el borrador, pero las acciones remotas, como guardar, crear archivos o ejecutar comandos, quedan en pausa. El botón consulta el vínculo sin guardar el archivo. Si ya habías enviado un cambio antes del corte, comprueba la revisión del archivo antes de volver a guardarlo. Si pierdes acceso o cambias de cuenta, el editor deja de mostrar esa copia.

Al revisar cambios, comprueba el título, la rama y los archivos. Volver a cargar la lista o editar los datos del envío descarta una confirmación pendiente. Si el envío se interrumpe, comprueba el resultado antes de iniciar otro.

Si el agente pide permiso para cambiar el proyecto, puedes volver a esa conversación en la misma pestaña mientras la solicitud siga vigente. Si ya respondiste, espera el resultado. Si se perdió la respuesta, comprueba la propuesta actual antes de decidir de nuevo. Recargar la página, salir de la cuenta o detener el turno interrumpe esa revisión local.

### Revisar una construcción de aplicación

En un proyecto de aplicaciones ya abierto en `/apps`, selecciona el proyecto y activa **Plan** antes de pulsar **Enviar** si quieres revisar las páginas, los componentes y las tareas. Para continuar, pulsa **Aprobar y construir**. Con el plan automático, el servidor puede pasar a la construcción al terminar el plan.

Si se corta la conexión, vuelve al mismo proyecto y revisa el estado del trabajo. Un permiso pendiente requiere una decisión para la acción indicada. Usa **Denegar** para impedir esa acción o **Detener** para solicitar la cancelación del trabajo. Comprueba siempre el resultado y los cambios guardados antes de empezar de nuevo.

Si la ejecución de **Apps** pierde la conexión y no llega una confirmación, usa **Volver a leer el progreso**. Esta acción vuelve a consultar la ejecución de ese proyecto. Si la ejecución ya no está disponible para tu cuenta, revisa qué proyecto tienes seleccionado antes de iniciar otra.

Mientras se realiza el primer envío puedes escribir un borrador para ese proyecto. Guarda su contenido antes de cambiar de proyecto. La selección manual de otro proyecto limpia el borrador para que el texto no llegue al destino equivocado.

En el constructor puedes añadir archivos de texto en UTF-8. El envío espera a que termine la lectura. Si hay un archivo binario, ilegible o demasiado grande en la nueva selección, corrige el lote y vuelve a elegirlo. Los archivos adjuntos anteriormente siguen ahí. El máximo de 20.000 unidades de texto UTF-16 se aplica a la solicitud completa, incluidas las instrucciones del proyecto y los adjuntos. El aviso indica cuánto hay que reducir. Un envío de archivos sin instrucciones prepara un plan que requiere aprobación.

Si el servidor rechaza un pedido y el cuadro sigue vacío, el texto y los adjuntos vuelven al editor. Si ya escribiste otro, usa **Intercambiar borradores** para conservar ambos. **Siguiente borrador** cambia la selección cuando hay varios pendientes. Ante un **Envío sin confirmar**, comprueba primero los trabajos de ese proyecto. **Recuperar borrador** permite editar el contenido en la misma pestaña. Pulsa **Enviar** solo si quieres crear otra solicitud.

### Preguntar por unas líneas sin ejecutar el proyecto

1. Abre el archivo, selecciona el fragmento y pulsa **Citar**. En una pantalla pequeña busca el icono de cita, con el nombre **Preguntar sobre la selección**. También puedes pulsar el número de línea para seleccionar una línea completa.
2. Comprueba la ruta, los números y el texto. Un punto indica cambios sin guardar. Quita antes cualquier dato privado. La detección de contenido sensible es parcial.
3. Pulsa **Añadir al borrador**. Escribe tu pregunta y envíala cuando estés listo. Puedes pulsar el nombre del archivo para revisar la selección o **Quitar fragmento** para retirarla. El fragmento es una copia. Si cambias el archivo, vuelve a seleccionarlo.
4. En la conversación, despliega la fila **Solo lectura** para ver el texto enviado. Esta consulta no abre enlaces ni ejecuta el código. Para preguntar de nuevo sobre una versión actualizada, selecciónala en el editor.

Puedes citar una selección continua de hasta 120 líneas y 12.000 caracteres, con una pregunta de hasta 8.000 caracteres. Envía cada pregunta sin archivos adicionales, herramientas ni comandos. Si abandonas el chat antes del envío, se descarta la cita. Una vez enviada, se conserva dentro del historial del chat.

### Reemplazar texto en varios archivos

1. En **Buscar texto**, ejecuta la búsqueda y pulsa **Reemplazar**. Ajusta el filtro de ruta si la lista está recortada.
2. Escribe un reemplazo literal o activa **Quitar texto** para borrarlo. Marca coincidencias individuales, archivos completos o todas las coincidencias editables de la lista. Comprueba el contador de cambios.
3. Pulsa **Revisar**. Cada línea afectada aparece antes y después del cambio. Si hay varios resultados en una línea, verás su efecto combinado. Los demás borradores conservan su contenido.
4. Pulsa **Preparar borradores** para fijar los archivos en el editor. **Deshacer grupo** revierte la operación mientras los archivos del grupo sigan en las pestañas y mantengan el contenido y la versión preparados. Puedes cambiar de pestaña antes de deshacer.
5. Revisa y **Guarda** cada archivo por separado. Una vez guardado un archivo, los demás siguen pendientes. Si su versión cambió, compara el borrador con el proyecto.

Se admiten hasta ocho pestañas en total y reemplazos de una línea de hasta 128 caracteres. Las coincidencias ocultas o protegidas quedan fuera. El editor comprueba las versiones contra el servidor al revisar y al confirmar, también si partiste de una búsqueda en borradores locales. En esas lecturas solo pide las rutas. El reemplazo permanece en tu navegador hasta guardar. Si se interrumpe la lectura, falta una versión o hay otro borrador que recuperar, vuelve a abrir el archivo y repite la búsqueda.

### Descargar un parche privado en Coding

1. Abre **Cambios → Borradores** mientras tengas cambios pendientes en el editor del proyecto. Verás el archivo activo y los borradores de las pestañas fijadas. **Proyecto** muestra los cambios ya guardados frente a la rama base del repositorio vinculado.
2. Despliega cada archivo para comparar el texto eliminado y añadido. Pulsa **SHA-256 del original** para consultar la huella de la copia que abriste. Si la vista abrevia una línea larga, usa **Abrir en el editor → Diferencias** para verla completa.
3. Marca los archivos que quieras incluir. **Descargar parche** crea `sira-drafts.patch` en tu dispositivo. Las pestañas siguen pendientes de guardar. Revisa el parche antes de compartirlo porque también contiene texto original y líneas cercanas a los cambios.

La huella comprueba los bytes de cada copia abierta contra su revisión en el editor. El proyecto puede haber cambiado desde entonces. Antes de aplicar el archivo en otra copia, comprueba que corresponda a las mismas versiones y ejecuta `git apply --check ruta/al/sira-drafts.patch` desde la raíz de esa copia. Git puede encontrar contextos parecidos en otras revisiones.

La descarga excluye rutas ocultas o protegidas, revisiones sin verificar, algunos caracteres de control y posibles datos sensibles. La detección es parcial. Cada versión de un archivo debe caber en 500 KiB y 25.000 líneas. Solo se incluyen cambios de contenido en archivos de texto existentes.

### Retomar un parche de Coding

1. Abre el proyecto correspondiente y elige **Cambios → Abrir parche**. Selecciona un `.patch` descargado con esta versión de Coding. La primera línea debe ser `SiraGPT-Drafts: 1`. Los parches antiguos o de otras herramientas pueden carecer de las huellas necesarias.
2. Revisa las rutas y marca las que quieras recuperar. **Verificar originales** consulta los archivos del proyecto. El contenido del parche se lee en el navegador. Si una ruta falta, cambió de versión o tiene otro borrador, resuelve la diferencia o desmárcala antes de seguir.
3. Examina los fragmentos de cada archivo, también las líneas largas y los avisos de salto final. **Preparar borradores** consulta de nuevo los originales y deja los cambios en las pestañas del editor si todo el grupo se puede recuperar. La huella comprueba la versión de partida. La autoría y el efecto del código requieren tu revisión.
4. Para retirar el grupo, pulsa **Deshacer grupo** antes de editar o guardar alguno de los archivos. Para conservar los cambios, revisa y guarda cada archivo por separado. El guardado vuelve a comprobar su versión en el proyecto.

Se aceptan parches de hasta 12 MiB. El editor admite ocho pestañas fijadas en total. Si la descarga incluye además un noveno archivo activo, desmarca uno y trabaja por partes. La importación se limita al contenido de archivos de texto existentes y visibles del proyecto.

### Recuperar un borrador si un archivo cambia de ruta

En **Coding**, abre el mismo chat del proyecto en la misma pestaña y pulsa **Revisar borradores de esta pestaña** si aparece. Puedes recorrer la lista en grupos de 32 o usar **Filtrar por ruta**. Selecciona la ruta anterior. Si ya no existe, comprueba el texto y usa **Descargar copia de texto** para conservarlo como `.draft.txt`. Si existe, vuelve a abrirlo en el explorador y compara el contenido actual antes de guardar. La copia no se pega automáticamente en otra ruta.

La revisión requiere acceso vigente al proyecto desde el chat de origen. Solo se ofrecen copias locales disponibles durante un máximo de 24 horas. Cerrar la pestaña, borrar sus datos o bloquear el almacenamiento puede hacer que dejen de estar disponibles. Una copia local no confirma que el proyecto ya recibió un guardado.

### Si vuelves a un archivo mientras se guarda

Cuando una escritura está en curso puedes cambiar de chat y volver en la misma pestaña. Mientras siga pendiente, guarda los cambios siguientes en tu borrador. En cuanto termine, usa **Comparar versiones** si aparece un aviso. Comprueba las diferencias antes de guardar otra vez. Al recargar la pestaña se pierde la indicación de escritura en curso y puede seguir siendo necesario revisar el contenido del archivo.

### Resolver un cambio simultáneo

Si al guardar aparece **El archivo cambió en el proyecto**, tu borrador se conserva. Pulsa **Comparar versiones**. Si las modificaciones afectan a líneas distintas puedes elegir **Combinar en borrador**.

Si las mismas líneas cambiaron en las dos versiones, pulsa **Resolver por bloques**. Consulta la **Versión base**, elige **Mi borrador** o **Proyecto** para cada bloque, o pulsa **Escribir mi versión**. Dejar ese campo vacío elimina el bloque. Comprueba los saltos de línea al modificar el texto. Las flechas permiten volver a una decisión anterior.

Cuando completes todos los bloques, pulsa **Preparar borrador**, revisa las diferencias y elige **Guardar**. Si el proyecto volvió a cambiar mientras comparabas, tendrás otra oportunidad de revisarlo. En conflictos extensos o cuando se han reordenado líneas, el editor puede ofrecer solo la comparación del archivo completo.
