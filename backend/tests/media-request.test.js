'use strict'

// Pictures, video, voice and music are asked for in words, and nothing else in
// a message may start one: after #1163 «hazme un chiste» drew a picture, and
// «de la imagen qie te di cual es la respuesta correcta?» drew another one.
const { test } = require('node:test')
const assert = require('node:assert/strict')

const { pictureRequest, pictureDoubt, pictureCount, recordingRequest, asksForWords, turnsIntoText, askedPicture, picturesMeant } = require('../src/services/media/media-request')

const list = (text) => text.split('|').map((phrase) => phrase.trim()).filter(Boolean)
const each = (text, check) => assert.deepEqual(list(text).filter((phrase) => !check(phrase)), [])

test('a picture described by itself is drawn at once', () => {
  each(`
  crea un burro | crea un gato espacial | hazme un león rojo | dibuja una casa moderna en la montaña |
  pinta un atardecer en la playa | genera un dragón dorado | dibuja un gato espacial | hazme un dragón rojo |
  crea una imagen de un gato astronauta | hazme un logo minimalista para una cafetería |
  genera 3 fotos hiperrealistas de un bosque, formato vertical | make an illustration of a dragon |
  genera una imagen de un gato | crea una imagen de un atardecer | create an image of a sunset |
  crea una imagen de un perro | quiero una imagen de un bosque | hazme un logo para mi cafetería |
  genera una foto de un volcán | dame una imagen de un león | dibuja un gato |
  ¿puedes crear una imagen de un perro en la playa? | me haces un logo para mi tienda de ropa? |
  podrías hacerme un dibujo de una bailarina | necesito que me crees una imagen de un robot cocinando |
  por favor crea un póster para el día de la madre | hola, crea una imagen de una casa de campo |
  imagen de un perro en la playa | una foto de un volcán en erupción | logo para cafetería estilo vintage |
  quiero un sticker de un perrito feliz | diseña un banner para mi canal de cocina |
  crea una portada de facebook para mi panadería | crea la imagen de un perro en la nieve |
  diseña el logo de mi empresa de limpieza | genera imágenes de gatos jugando |
  crea una imagen que diga "¿Cuál es tu respuesta?" sobre fondo rojo | crea una imagen de un mercado peruano |
  crea una imagen de un cartero entregando un correo antiguo | para mi cafetería necesito un logo minimalista |
  soy fotógrafo y necesito un logo elegante para mi estudio | en estilo anime dibuja un gato |
  dibújame un paisaje de otoño | draw a cat with a hat | give me a picture of a red car |
  crea una miniatura para mi video de cocina | haz un retrato de una mujer andina, que sea realista |
  crea un caballo negro corriendo | crea una imagen de un perro y un gato |
  crea una imagen de un hombre que lee un libro | hazme un avatar de una chica con lentes |
  dibuja la torre Eiffel de noche | crea un cartel que diga "Se vende" |
  quiero una ilustración de un colibrí sobre una flor | no quiero un video sino una imagen de un perro |
  crea una imagen de un perro sin fondo | créame una imagen, un gato con sombrero en la luna |
  hagame una imagen de una virgen del carmen | crea una imagen para mi presentación sobre la selva |
  hazme un collage de frutas tropicales | imagen de una célula animal |
  crea un meme de un gato cansado el lunes | creame una imgaen de un perro salchicha con corbata |
  quiero que me hagas una imagen de una playa al atardecer con dos personas caminando |
  hazme porfa un dibujo de una mariposa para colorear |
  necesito un logo para una empresa de construccion llamada Andes SAC |
  puedes hacerme una foto de un plato de ceviche | genera una ilustracion infantil de un oso leyendo |
  crea 2 imagenes de un bosque encantado | hazme un poster de una pelicula de terror sobre zombis |
  me puedes dibujar un caballo | dame un fondo de pantalla de montañas nevadas |
  quisiera una caricatura de un profesor enojado | crea un flyer para mi pollería con precios |
  haz un avatar de un robot futurista | crea una imagen realista de una mujer con traje típico de Cusco |
  elabora un afiche sobre el cuidado del agua | diseñame un logotipo moderno para mi marca de ropa |
  i need a logo for my coffee shop | can you draw a dragon breathing fire |
  make me an image of a futuristic city | crea una foto de producto de un perfume sobre mármol |
  genera un sticker de una llama con lentes | quiero ver una imagen de una casa minimalista |
  realiza una imagen de una reunión de trabajo | crea una imagen cinematográfica de un astronauta en Marte |
  pintame un cuadro al oleo de un barco en tormenta | crea un cartel de se busca con un gato |
  una imagen de una familia feliz en el parque | foto de un auto deportivo rojo en la ciudad |
  crea un icono para una app de comida | crea imagen de un delfín saltando |
  hazme una imagen con fondo verde de un niño saludando | sorprendeme con una imagen de un paisaje |
  crea un logo en svg | hazme un dibujo de un gato en svg
  `, (phrase) => pictureRequest(phrase).direct)
})

test('what the scene shows, the framing and a misspelt verb do not hide the request', () => {
  each(`
  crea una foto de mi producto en primer plano con fondo blanco | crea una imagen real de un leon |
  crea un logo con letras doradas para mi tienda | crea una imagen con letras rojas que diga feliz dia |
  crea una imagen completa del cuerpo humano | crea una imagen de un hombre escribiendo codigo |
  crea una imagen de una oficina con graficos en la pantalla | create an image of a mermaid |
  crea una imagen de un profesor explicando una ecuacion | crea una imagen de un mapa del tesoro |
  has un logo para mi tienda | haceme una imagen de un perro | nesecito una imagen de un perro |
  kiero una imagen de un perro | ase una imagen de un gato | mostrame una imagen de un perro |
  necezito un afiche para mi negocio
  `, (phrase) => pictureRequest(phrase).direct)
  each(`
  crea una imagen de un grafico de barras con mis ventas | crea una imagen con un diagrama de flujo |
  crea un codigo qr | has visto la imagen que te mande | hace una semana te mande una foto | has un chiste |
  kiero un resumen | crea una imagen clara de la situacion del mercado
  `, (phrase) => !pictureRequest(phrase).direct)
})

test('a picture that needs the conversation, or comes with other work, is asked for but not drawn at once', () => {
  each(`
  crea una imagen | genera una imagen de eso | hazme un logo | crea una imagen de lo que acabas de decir |
  crea una imagen de esta historia | otra imagen igual pero de noche | dame otra imagen |
  explícame la fotosíntesis y dibuja una hoja | crea un video y una foto de un perro |
  crea una imagen de un perro y un word con su historia |
  crea una imagen de un volcán y explícame cómo se forma | quiero una imagen más clara |
  crea una imagen con un diagrama de flujo del proceso | haz una imagen parecida a la anterior |
  crea una ilustración del personaje | genera una imagen basada en el cuento |
  dibuja a mi personaje favorito goku | hazme un mandala
  `, (phrase) => pictureRequest(phrase).asks && !pictureRequest(phrase).direct)
})

test('nothing else asks for a picture', () => {
  each(`
  de la imagen qie te di cual es la respuesta correcta? | de la imagen que te di cual es la correcta |
  resuelve el ejercicio de la imagen | dame la respuesta de la imagen | quiero la respuesta de la imagen |
  explica la imagen | haz el ejercicio de la imagen | hazme la tarea de la foto |
  dame los datos de la imagen en una tabla | convierte la imagen a texto | pasa la imagen a word |
  en la imagen esta el problema, resuelvelo | la imagen tiene la respuesta c? |
  cual es la respuesta correcta de la foto | que dice la imagen | ayudame con la imagen |
  segun la imagen, cuanto vale x | imagen de la tarea, cual es la respuesta |
  imagen de la tarea cual es la respuesta correcta | foto de mi cuaderno, resuelve el 3 |
  quiero saber que dice la foto | necesito el resultado de la imagen |
  crea una tabla con los datos de la imagen | genera una descripción de esta imagen |
  hazme un resumen de esta imagen | haz un análisis de esta foto | crea un cuento basado en esta imagen |
  genera 5 ideas de post con esta imagen | genera un alt text para esta imagen |
  crea un prompt para esta imagen | dame un título para esta imagen |
  haz un prompt para crear una imagen de un perro | dame ideas para un logo | hazme un chiste |
  genera una contraseña segura | haz una oración con la palabra perro | haz una suma de 3 y 5 |
  crea una adivinanza | haz una traducción al inglés de hola | hazme un favor |
  crea un acróstico con mi nombre | genera un número aleatorio | haz un brindis para una boda |
  crea una hipótesis sobre el clima | haz una crítica de la película Matrix | crea un trabalenguas |
  hazme un debate sobre la IA | haz una introducción sobre la seguridad | genera una conclusión del tema |
  haz un análisis | crea una rima | dame una imagen mental del problema | genera una excusa para faltar |
  crea una variable en ruby | hazme una consulta para buscar clientes | haz un verso sobre el mar |
  genera una justificación teórica | make me a joke | create a password | generate a random number |
  crea un personaje para mi novela | hazme un esquema | crea un cuento sobre un burro |
  crea una canción sobre un burro | crea un word sobre burros | crea un juego de burros |
  crea una app de gestión | crea una estrategia para mejorar la imagen corporativa |
  quiero una buena imagen ante mis clientes | crea una imagen de docker con node |
  ¿cómo crear una imagen en canva? | como hago un logo | qué es una imagen vectorial | ¿qué ves en esta foto? |
  describe esta imagen | transcribe la foto | no quiero una imagen | no me hagas una imagen, solo responde |
  resuelve el ejercicio, no generes otra imagen | me creaste una imagen que no pedí |
  por qué me diste una imagen | dibuja la curva de oferta y demanda | dibuja un diagrama de flujo |
  dibuja un triángulo rectángulo con catetos 3 y 4 | dibújalo | pinta la celda A1 de amarillo |
  crea un gato en html y css | dame el código svg de un icono | crea un icono svg animado | crea una imagen en el word |
  crea un perro con plastilina paso a paso | haz una copia de la foto | crea un editor de fotos |
  quiero un perro | necesito un carro | haz la imagen más grande | mejora la foto |
  quita el fondo de la imagen | cambia el color del logo | create a dog breed list |
  make a cat name generator | crea un formulario con foto de perfil |
  haz una lista de imágenes necesarias para mi web | crea una galería de fotos |
  ilustra el concepto con un ejemplo | crea un informe sobre volcanes con una imagen de un volcán |
  crea una ppt con esta imagen de fondo | cambia de tema | dale un vistazo a esta imagen |
  quiero que me expliques la imagen | necesito ayuda con esta foto | hazme el examen de la imagen | resolver |
  la respuesta es a? | y eso que significa | gracias por la imagen | buena imagen! | la foto salió borrosa |
  quiero programar un videojuego | una pregunta sobre la foto | haz lo mismo con la otra imagen |
  analiza la foto y dame un informe | dame el texto de la imagen | crea un caballo de troya |
  hazme una rutina de ejercicios | haz un mapa conceptual | genera un código qr | hazme un cuadro comparativo |
  hazme un resumen con imagen | en esta foto que planta es | me ayudas con el ejercicio 4 de la foto |
  la imagen que subi es de mi examen, dame las claves | de la foto que te pase saca los puntos |
  hazme las preguntas de la imagen | hazme el ejercicio que esta en la imagen |
  completa la tabla de la imagen | que significa el logo de apple | cual es el mejor logo de estos |
  quiero que resuelvas la imagen | quiero que hagas lo que dice la imagen |
  necesito que me digas que hay en la foto | puedes ver la imagen? | puedes leer la imagen que te mande |
  ya te mande la foto | te adjunto la imagen del problema | aqui esta la foto | esta es la imagen |
  la imagen es de mi tarea de matemáticas | mira la imagen y dime la respuesta |
  con la imagen que te di haz un resumen | haz un codigo que lea imagenes |
  crea un algoritmo para reconocer fotos | haz un ensayo sobre la imagen de la mujer en la publicidad |
  crea una rúbrica para evaluar un dibujo | haz un plan de lectura | crea un horario |
  genera un nombre para mi perro | haz un cuento de un dragon | haz una lista de animales |
  genera una lista de perros | haz una comparación entre gatos y perros | crea una frase para mi foto |
  genera un texto para la foto de perfil | dame hashtags para la foto | hazme una carta para mi mamá |
  haz una broma sobre un gato | crea una definicion de fotosintesis |
  haz una investigación sobre los volcanes | hazme un poema de una rosa | crea un usuario y contraseña |
  crea un repositorio | haz una llamada | hazme una cita | genera un token |
  crea una pregunta de examen sobre el burro | haz una metafora de la luna | quiero una respuesta corta |
  quiero otra respuesta | necesito otra explicación | dame un ejemplo de imagen literaria |
  que es una imagen literaria | crea una imagen literaria con el mar | imagen corporativa: definición |
  haz una dinamica para niños | crea una base de datos de autos | crea una clase Perro en java |
  haz un programa que dibuje un cuadrado | haz un dibujo en ascii de un gato | puedes crear imagenes? |
  sabes dibujar? | qué modelo usas para crear imágenes | quiero aprender a dibujar un rostro |
  enséñame a dibujar un gato | no me dibujes nada | cuanto cuesta un logo | donde descargo la imagen |
  descarga la imagen | guarda la imagen | elimina la imagen | manda la imagen por correo |
  muéstrame la imagen anterior | por que la imagen salio mal | la imagen no es lo que pedí |
  esa imagen no me sirve, dame la respuesta escrita | hazlo sin imagen | responde sin imagenes |
  dame el logo en texto | el auto rojo cuesta 5000, cuanto es con descuento |
  haz un analisis foda de una empresa de autos | genera un reporte de ventas de flores |
  crea una tarea para comprar flores | hazme una cotización de autos |
  genera un plan de negocio de una tienda de flores
  `, (phrase) => !pictureRequest(phrase).asks)
})

test('a bare noun is worth a question, not a picture', () => {
  each('una imagen | imagen | una foto por favor | un logo', (phrase) => pictureRequest(phrase).bare && !pictureRequest(phrase).asks)
})

test('video, voice and music have to be asked for too', () => {
  each(`
  crea un video de un perro volando | que un perro este volando crea un video de 10 segundos |
  hazme un vídeo de 10 segundos de una playa | quiero un video de un dragón |
  genera una canción de cumpleaños para Ana | hazme una canción de rock sobre mi ciudad |
  crea una melodía relajante para dormir | dame un audio que diga buenos días |
  genera la voz en off de este texto | crea un audio con este texto | haz un clip de un gato saltando |
  make a video of a cat dancing | create a song about summer | necesito una pista de música electrónica |
  genera un efecto de sonido de lluvia | crea una animación de una pelota rebotando |
  quiero una narración de este cuento con voz de mujer
  `, recordingRequest)
  each(`
  dame el resumen del video | qué dice el audio | transcribe el video | resume la canción |
  de qué trata el video | hazme un guion para un video | crea un guion de video sobre el agua |
  dame ideas para un video | haz un resumen del audio | extrae el audio del video | cómo hago un video |
  qué canción es esta | hazme un chiste | escribe la letra de una canción | crea una app de música |
  crea una lista de canciones | no quiero un video | quita el audio del video | traduce el audio al inglés |
  haz la minuta de la grabación | edita el video | el video dura 10 minutos, dame los puntos clave |
  crea una presentación sobre la música criolla | crea un plan para mi canal de videos |
  haz un ensayo sobre la musica criolla | hazme un speech de ventas | crea una animacion en css |
  quiero ver un video de como sumar fracciones | crea un guion para mi podcast | quiero aprender musica
  `, (phrase) => !recordingRequest(phrase))
})

test('the amount counts pictures, never what is in them', () => {
  const counts = {
    'crea tres imagenes de un perro': 3, 'un par de imágenes': 2, 'hazme varias imágenes de gatos': 3, 'seis imagenes de gatos': 6,
    'dame cuatro versiones': 4, 'de esta imagen hazme 3 versiones': 3, 'quiero 3 logos para mi cafeteria': 3, 'tres hermosas imágenes': 3,
    'créame 2 imágenes, una de un perro y otra de un gato': 2, 'hazme un video de 15 segundos 9:16 y tres imágenes estilo anime': 3,
    'créame una imagen de un gato': null, 'una imagen de varias personas': null, 'crea una foto de familia con distintas personas': null,
    'crea una imagen de una pareja bailando': null, 'crea una foto de un par de zapatos': null, 'agrega varios pajaros a la foto': null,
    'ponle a la foto un par de lentes': null, 'pon flores de diferentes colores en la imagen': null, 'un afiche con 3 logos': null,
    'haz una infografía con 8 iconos': null, 'una lámina de matemáticas con 12 dibujos': null, 'an infographic about water with 8 icons': null, 'crea un cuento con 3 dibujos': 3, 'un set de 6 iconos': 6,
    'une las 3 fotos en una': null, 'imagen 4k de una casa': null, '3 ideas para un logo': null,
  }
  assert.deepEqual(Object.fromEntries(Object.keys(counts).map((phrase) => [phrase, pictureCount(phrase)])), counts)
})

test('beside a picture, a remark needs no answer about it and an order is always looked at', () => {
  const doubt = (phrase) => pictureDoubt(phrase, { inView: true })
  each('gracias | gracias, me encanta | esta muy bonito | no me gusta | perfecto | jajaja | ok | te quedó genial | no, gracias', (phrase) => doubt(phrase) === null)
  each('perfecto, ahora en azul | gracias, ahora ponle un sombrero | no me gusta el fondo | jajaja ponle un sombrero | donde esta el perro pon un gato | hazlo por mi', (phrase) => doubt(phrase) === 'any')
  each('cuantos gatos hay | ¿qué dice aquí? | cual es la respuesta correcta', (phrase) => doubt(phrase) === 'answer')
  // Without a picture none of these has anything to do with one.
  each('cuantos gatos hay | hazlo por mi | ahora en azul | hazme un chiste', (phrase) => pictureDoubt(phrase, { inView: false }) === null)
})

test('a format alone is about the picture in view, and says nothing without one', () => {
  const phrases = 'en 4:5 | en A4 | en 4K | dámela en pdf | ahora vertical | para portada de facebook'.split(' | ')
  for (const phrase of phrases) {
    assert.equal(pictureDoubt(phrase, { inView: 'picture' }), 'any', phrase)
    assert.equal(pictureDoubt(phrase, { inView: false }), null, phrase)
  }
  each('dame el informe en pdf | pásalo a word | hazme un resumen en pdf', (phrase) => pictureDoubt(phrase, { inView: 'picture' }) !== 'format')
})

test('a long laugh or a pasted page is read at once', () => {
  const started = Date.now()
  for (const text of ['ja'.repeat(300), 'jaja'.repeat(200) + ' ponle un sombrero', 'no '.repeat(2000), 'hi'.repeat(200) + 'z', 'crea una imagen de '.repeat(3000)]) {
    pictureDoubt(text, { inView: true }); pictureRequest(text); pictureCount(text); recordingRequest(text); askedPicture(text)
  }
  assert.ok(Date.now() - started < 1500, `${Date.now() - started} ms`)
})

test('a message about a picture that wants words is told from one that changes it', () => {
  each(`
  de la imagen qie te di cual es la respuesta correcta? | en la imagen esta el problema, resuelvelo |
  convierte la imagen a texto | pasa la imagen a word | ¿qué color tiene el fondo? | de que color es el fondo |
  describe esta imagen | transcribe la foto | pon la respuesta correcta | y cual es el resultado |
  resuelve el 3 | dame la respuesta | traduce el texto de la imagen | explícame la imagen | como se resuelve
  `, asksForWords)
  each(`
  quítale el fondo | ponle un sombrero | modifícala en estilo acuarela | edítala con fondo de playa |
  cambia el color del fondo a azul | hazla en blanco y negro |
  quiero que sea rectángulo par aportada de Facebook | cambia el título a HOLA | corrige el título |
  hazlo más grande | hazla vertical | para portada de facebook | que sea de noche | ponle borde celeste |
  cambia el texto a "¿Qué esperas?" | agrega un texto que diga hola | mejora la calidad
  `, (phrase) => !asksForWords(phrase))
  each('pasa la foto a texto | convierte la imagen a texto | pasa la foto a una tabla', turnsIntoText)
  each('pasa la imagen a blanco y negro | convierte la imagen en acuarela | convierte la imagen a vertical', (phrase) => !turnsIntoText(phrase))
})

test('a question about a picture of the chat says whose picture to look at first', () => {
  const from = (phrase) => askedPicture(phrase)?.from
  each(`
  de la imagen qie te di cual es la respuesta correcta? |
  ¿cuál es la respuesta correcta de la imagen que te di? | en la foto, ¿qué alternativa es? |
  de esta foto que respuesta marco | resuelve el ejercicio de la imagen | resuelve la pregunta 4 de la foto |
  dame la respuesta de la imagen | ¿qué hay en mi foto? | which answer is correct in the picture?
  `, (phrase) => from(phrase) === 'USER')
  each('que color tiene el gato de la imagen que creaste | ¿qué ves en la imagen que me diste? | what does the picture you made say?', (phrase) => from(phrase) === 'ASSISTANT')
  each(`
  describe la imagen anterior | q dice la imgen | que dice el letrero de la foto | qué significa el logo? |
  de que color es el fondo de la imagen | explicame el dibujo | pasa la foto a texto |
  how many people are in the photo?
  `, (phrase) => from(phrase) === null)
  each('compara las dos fotos que te mandé | cuál de las imágenes es mejor?', (phrase) => askedPicture(phrase)?.several)
})

test('any other question leaves the pictures of the chat alone', () => {
  each(`
  cuanto es 2+2 | cuando es 2+2? | gracias | hazme un chiste | resume el documento |
  qué dice la imagen del documento | qué dice la foto del pdf | describe una imagen | explica qué es una foto |
  cómo saco una captura de pantalla? | qué es una imagen vectorial? | cual es la mejor app para editar fotos? |
  ¿cómo mejoro la imagen de marca de mi empresa? | ¿puedes crear imágenes? | crea una imagen de un gato |
  quiero otra imagen | ponle un sombrero a la imagen | quita el fondo de la foto
  `, (phrase) => askedPicture(phrase) === null)
})

test('a picture from before is looked at when something is made with it, and just shown when that is all', () => {
  for (const inView of [false, 'picture']) {
    for (const text of ['usa el logo que te pasé en una tarjeta', 'ponle mi logo', 'mejora la foto que te mandé', 'crea un afiche con mi logo', 'ponle un marco al dibujo que hicimos ayer', 'busca la foto que te mandé ayer y ponle un marco', 'muéstrame el logo que te pasé y ponlo en azul', 'abre la imagen del gato y quítale el fondo', 'dame el afiche que hicimos sin el texto']) {
      assert.equal(pictureDoubt(text, { inView }), 'any', text);
    }
    for (const text of ['muéstrame el logo que te pasé', '¿dónde están los dibujos que hicimos?', 'pásame otra vez la foto de mi perro', '¿te acuerdas de la foto de mi perro?', '¿qué imágenes hicimos la semana pasada?']) assert.equal(pictureDoubt(text, { inView }), null, text);
  }
  // A document that carries the logo is a document.
  for (const text of ['crea una presentación con mi logo', 'pon mi logo en el encabezado del word', 'agrega mi logo a la portada del informe', 'mi mascota está enferma']) assert.equal(pictureDoubt(text), null, text);
  assert.equal(pictureDoubt('¿qué decía la pizarra que te mandé el lunes?'), null, 'a question is answered in the chat');
});

// Luis, 2026-12-26: sets, several at once, and all of them in one PDF.
test('a set of pictures is asked about, and all of them in one PDF are not a document', () => {
  each(`
  carrusel de 5 láminas sobre el café | cómic de 4 páginas de un gato | storyboard de 6 escenas | una lámina por cada mes |
  pack de stickers de perros | set de iconos de comida | paso a paso en 5 imágenes de cómo plantar |
  explícame la fotosíntesis en 4 imágenes | cuéntame un cuento en 3 ilustraciones | haz una baraja con 10 animales
  `, (phrase) => pictureDoubt(phrase) === 'any');
  each(`
  ponlas todas en un pdf | haz un pdf con todas | crea un pdf con estas fotos | júntalas en un solo pdf |
  pon las 3 fotos en un pdf | dámelas en pdf | pásala a pdf
  `, (phrase) => pictureDoubt(phrase, { inView: 'picture' }) === 'any');
  each(`
  crea un informe en pdf | convierte el word a pdf | haz un pdf con un resumen de las fotos | haz un pdf de la tarea |
  ponlas en un word | crea una ppt con estas fotos
  `, (phrase) => pictureDoubt(phrase, { inView: 'picture' }) === null);
  each('crea un código qr para mi web | haz una ppt de 10 láminas | los 12 signos del zodiaco', (phrase) => pictureDoubt(phrase) === null);
  assert.deepEqual(['carrusel de 5 láminas', 'un cómic de 4 páginas', 'un cómic de 4 viñetas', '8 logos para mi café'].map(pictureCount), [5, 4, null, 8]);
});

test('which of the pictures in view the words mean', () => {
  for (const [text, count, places] of [
    ['ponle un sombrero a la segunda', 3, [1]], ['el logo 3 en negro', 3, [2]], ['la del medio', 3, [1]], ['la última', 5, [4]],
    ['la primera y la tercera en azul', 3, [0, 2]], ['las dos últimas en azul', 4, [2, 3]], ['los 3 primeros en rojo', 5, [0, 1, 2]], ['the last two in red', 4, [2, 3]],
    ['todas en blanco y negro', 3, [0, 1, 2]], ['a cada una ponle su nombre', 3, [0, 1, 2]], ['une las dos', 2, [0, 1]], ['make both black and white', 2, [0, 1]],
    ['todas menos la segunda', 3, [0, 2]], ['todas menos la primera y la tercera', 4, [1, 3]], ['haz un collage con todas las imágenes', 3, [0, 1, 2]],
    ['quita el gato de la segunda y ponlo en la primera', 2, [1, 0]],
    // Two of three, another thing that is counted, an hour, a date.
    ['une las dos', 3, null], ['quita todas las letras', 3, null], ['los dos perros más grandes', 2, null], ['nos vemos a las 3 de la tarde', 3, null], ['el 2 de mayo', 3, null],
    // A set has up to twelve.
    ['anima la imagen 10', 12, [9]], ['la 11 con fondo azul', 12, [10]], ['la duodécima en negro', 12, [11]], ['the tenth one', 12, [9]], ['la imagen siete', 12, [6]], ['la foto 13', 12, null],
    ['pon las doce en blanco y negro', 12, [...Array(12).keys()]], ['todas menos la 10', 11, [0, 1, 2, 3, 4, 5, 6, 7, 8, 10]],
    ['las imágenes 3, 5 y 10', 12, [2, 4, 9]], ['la 3,5 y 8 en azul', 12, [2, 4, 7]], ['las 2 y 4 más oscuras', 12, [1, 3]], ['las 3 y 10', 12, [2, 9]], ['la primera y la décima', 12, [0, 9]],
    ['el 10 de mayo', 12, null], ['el dos de mayo', 12, null], ['a las 10', 12, null], ['ponle 3 estrellas y 5 lunas', 12, null], ['la primera con 10 velas y 5 globos', 12, [0]],
    ['la segunda línea', 3, null], ['ahora en azul', 3, null], ['ponle un sombrero a la segunda', 1, null], ['la quinta', 3, null],
  ]) assert.deepEqual(picturesMeant(text, count), places, text);
});
