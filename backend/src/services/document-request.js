'use strict';

/**
 * What a message asks when the chat shows a document: a change of it, another
 * one, or words.
 *
 * «dame una PPT de la gestión administrativa» and then «cámbialo a color
 * rosado» is the same presentation in pink. So are «hazlo rosado», «en rosado»,
 * «la misma pero en rosado» and «quiero la ppt en color rosado», and each was
 * looked up in a list of phrases: the ones that were not there made another
 * presentation, about the colour pink. What decides is what the message brings
 * of its own. When it only says how the thing has to look, how long it has to
 * be or in what language, it can be about nothing but what is there.
 *
 * The page and the server read a message the same way: nothing here may need
 * the server. Whatever is left in doubt is read by the model of the turn, with
 * the conversation (document-judge.js).
 */

const { meantWords } = require('./meant-words');

const LONGEST_READ = 1500;

const fold = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const set = (words) => new Set(words.trim().split(/\s+/));

// Say nothing by themselves.
const COURTESY = set(`hola holaa buenas buenos dias tardes noches favor porfa porfavor porfis porfi plis pls plz please gracias thanks bueno bien genial perfecto
  super oye mira ahora entonces mejor pero tambien ademas aun todavia solo solamente nomas quizas creo amigo amiga disculpa perdon ojala capaz now also just then
  instead hey igualmente bro sira siragpt eh ah mm mmm jaja jeje ayuda ayudame ayudes ayudas ayudar ayudarme help`);
// How people talk, and dictate: «o sea», «se supone que», «me parece que», «es urgente».
const SPOKEN = set(`digamos osea pues verdad cierto realmente realidad teoria supone supongo suponia obviamente basicamente literalmente simplemente exactamente rapido rapida rapidito rapidamente urgente urgentemente inmediatamente
  pronto hoy manana rato momento momentito porque pensando pienso pense parece imagino espero siento tengo tenia tenemos veo ver vea vean veas viera veria verian quedaria quedarian estaria estarian podamos pueda puedan puedas hagamos lleve lleven
  hermano amigos joven senor senorita ingeniero doctor profe licenciado usted ustedes tio causa posible resulta sucede pasa comento cuestion tal nada lugar despues antes final inicio principio
  verla verlo verlas verlos entienda entiendan encanto encanta encantaron encantado sigo espera esperar esperando ambos ambas falta faltan falto faltaria exponer expongo exponerla pide piden pidio pidieron quiere quieren dijo dijeron sirve sirvio`);
// «dale» after «¿la hago en rosado?» is an order, and «no» an objection.
const ANSWERS = set('si sii sip no nop ok okay oki okey vale dale listo ya claro obvio yes yeah sure adelante procede proceda continua continue sigue seguir prosigue hazlo hazla');
const WITH_AN_ANSWER = set('por supuesto que asi de una vez esta eso acuerdo todo como lo la excelente entendido correcto exacto hace falta luego despues favor me parece');
const NO_RE = /\b(?:no|nop|nunca|tampoco|luego|despues|todavia|asi esta bien|dejal[oa] asi)\b/;
const YES_RE = /\b(?:sii?|sip|dale|claro|obvio|yes|yeah|sure|adelante|proced[ea]|hazl[oa]|de una|por supuesto|de acuerdo|vale|ok(?:ay|i|ey)?|perfecto|listo|ya|bueno|bien|genial|excelente|correcto|exacto|entendido|contin[uú]a|sigue|prosigue|eso)\b/;
const GRAMMAR = set(`a al ante antes con de del desde hacia hasta segun mediante donde sobre acerca era fue eran fueron cuanto cuanta cuantos cuantas cuando quien quienes cuales e el ella ellas ello ellos en entre la las le les lo los me mi mis nos o para por que se sin su sus te
  ti tu tus u un una unas uno unos y yo como cual si ni mas menos muy mucho mucha muchos muchas poco poca pocos pocas algo todo toda todos todas cada tan tanto bastante demasiado
  mismo misma mismos mismas igual iguales otro otra otros otras vez veces nuevo nueva nuevos nuevas nuevamente anterior anteriores ultimo ultima este esta esto estos estas ese esa eso
  esos esas aquel aquella aquello es sea sean esten estaba estan esta quede queden quedara quedo tenga tengan tiene tienen tienes tendras sabes crees piensas necesitas prefieres deseas vas voy vamos vaya salga salgan fuera ser estar tener
  puedes podrias podria pudieras puede podemos gustaria encantaria quisiera quiero quieres queria necesito necesitamos deseo prefiero pido gusta gusto debe deberia tendria hay
  aqui ahi alli asi the an it its this that these those to in into on of with without and or but not more less very all some same again my your can could would want like make made be is are was
  completo completa completos completas entero entera total cosa cosas parte partes forma manera modo version versiones opcion opciones alternativa alternativas variante
  dije dijiste dicho digo decia pedi pedido mencione refiero referia seria serian pareceria haga hagas original originales previa previo antigua antiguo deshaz deshacer deshazlo revierte revertir
  hice hiciste hizo hicieron hecho hecha hara haras haria harias diste dio pusiste`);
// To change something, or to want it another way.
const CHANGE_STEMS = ['cambi', 'modific', 'modifiqu', 'edit', 'ajust', 'corrig', 'corrij', 'correg', 'mejor', 'arregl', 'actualiz', 'actualic', 'pint', 'colore', 'convert', 'conviert', 'transform', 'traduc', 'traduzc',
  'acort', 'reduc', 'reduzc', 'alarg', 'extiend', 'extend', 'ampli', 'simplific', 'simplifiqu', 'retoc', 'retoqu', 'redisen', 'reemplaz', 'reemplac', 'sustitu', 'quit', 'elimin', 'borr', 'agreg', 'anad', 'inclu',
  'insert', 'aplic', 'apliqu', 'adapt', 'vuelv', 'rehaz', 'rehac', 'rehag', 'repit', 'regener', 'resalt', 'subray', 'orden', 'reorden', 'acomod', 'aline', 'centr', 'muev', 'mov', 'agrand', 'achic', 'achiqu', 'aument',
  'disminu', 'uniformiz', 'personaliz', 'personalic', 'profundiz', 'complet', 'combin', 'junt', 'divid', 'separ', 'numer', 'export', 'vuelc', 'volc'];
const MAKE_STEMS = ['haz', 'hac', 'hag', 'pon', 'pas', 'dej', 'entreg', 'cre', 'gener', 'elabor', 'prepar', 'arm', 'disen', 'constru', 'escrib', 'redact', 'mand', 'envi', 'us', 'utiliz', 'utilic', 'saca', 'saqu', 'met',
  'coloc', 'coloqu', 'realiz', 'realic', 'produc', 'produzc', 'descarg', 'compart', 'guard', 'intent', 'reintent', 'prueb'];
// Of the changes, those of what it says: «corrígela», «complétala», «agrega la teoría».
const CONTENT_STEMS = ['mejor', 'corrig', 'corrij', 'correg', 'arregl', 'complet', 'ampli', 'acort', 'alarg', 'extiend', 'extend', 'simplific', 'simplifiqu', 'reduc', 'reduzc', 'profundiz', 'actualiz', 'actualic', 'traduc', 'traduzc', 'orden', 'reorden',
  'agreg', 'anad', 'inclu', 'insert', 'quit', 'elimin', 'borr', 'reemplaz', 'reemplac', 'sustitu', 'muev', 'mov', 'junt', 'combin', 'divid', 'separ', 'numer', 'fix', 'improv', 'translat', 'shorten', 'remov', 'delet', 'replac', 'updat', 'rewrit'];
const TELL_STEMS = ['explic', 'expliqu', 'resum', 'sintetiz', 'sintetic', 'cuent', 'describ', 'interpret', 'analiz', 'analic', 'evalu', 'opin', 'recomiend', 'recomend', 'sugier', 'suger', 'aconsej',
  'revis', 'verific', 'verifiqu', 'comprob', 'comprueb', 'chequea', 'chequee'];
const SHORT = {
  change: set('change changes modify fix improve translate shorten extend remove delete replace update rewrite redo turn convert correccion correcciones modificacion modificaciones edicion actualizacion ampliacion reduccion traduccion adaptacion conversion'),
  make: set('has hasme hasmelo haslo hasla des den dame damelo damela damelos damelas danos da das dar darme dale dales make create generate give put send write build use add retry try'),
  tells: set('dime dimelo decime dinos dices dirias digas lee leas leelo leela leeme leer leerlo tell explain summarize summarise describe analyze analyse check review verify proofread'),
};
const VERB_END_RE = /^(?:(?:[aeiou]|y[ae]|u[ae]|g[ao])?[nrs]?|[aei]d[oa]s?|(?:a|ie|ye)ndo|(?:[aei]|ga)mos|[ai]ste|[aei]r[ai]as?)(?:me|te|se|nos)?(?:l[aeo]s?)?$/;
const INFINITIVE_RE = /[aei]r(?:me|te|se|nos)?(?:l[aeo]s?)?$/;
const CLITIC_RE = /(?:l[oae]s?|mel[oa]s?|sel[oa]s?|nosl[oa]s?)$/;
// «produce» orders something, «producción» is a thing.
const isVerb = (word, stems) => stems.some((stem) => word.startsWith(stem) && VERB_END_RE.test(word.slice(stem.length)));

// How it looks. A colour also comes as «rosadito», «azulada», «amarillento».
const COLOUR_RE = /^(?:azul|celest|turques|roj|rojiz|rosa|rosad|rosit|fucsi|magent|verd|verdos|amarill|naranj|anaranjad|morad|violet|lil|purpur|lavand|rozad|asul|marron|cafe|beig|crem|dorad|platead|gris|grisace|negr|blanc|vino|guind|granat|coral|salmon|menta|oliv|esmerald|aguamarin|indig|cian|neon|pastel|arcoiris|pink|red|blue|green|yellow|orange|purple|black|white|gray|grey|gold|silver|brown|teal|navy)(?:[oae]?s?|it[oa]s?|os[oa]s?|ad[oa]s?|ent[oa]s?|l[oa]s?|os|es)?$/;
const COLOUR_WORD_RE = /^colou?r(?:es|s)?$/;
const LOOK = set(`tono tonos tonalidad tonalidades matiz matices paleta apa vancouver fondo fondos letra letras fuente fuentes tipografia tipografias tamano tamanos grande grandes pequeno pequena pequenos pequenas chico chica gruesa grueso
  delgada delgado negrita negritas cursiva subrayado mayuscula mayusculas minuscula minusculas estilo estilos diseno disenos disenado disenada formato formatos plantilla tema temas aspecto apariencia look visual visuales visualmente
  elegante elegantes profesional profesionales profesionalmente moderno moderna modernos modernas minimalista minimalistas bonito bonita bonitos bonitas lindo linda lindos lindas bello bella hermoso hermosa atractivo atractiva
  atractivos atractivas llamativo llamativa llamativos creativo creativa creativos creativas formal formales informal serio seria sobrio sobria clarito clarita oscurito oscurita oscuro oscura oscuros oscuras claro clara claros claras brillante brillantes vivo vivos
  viva vivas intenso intensa degradado degradados colorido colorida coloridos coloridas vistoso vistosa impactante impactantes ejecutivo ejecutiva corporativo corporativa academico academica infantil infantiles juvenil limpio
  limpia ordenado ordenada organizado organizada premium avanzado avanzada calidad vertical horizontal margen margenes interlineado espaciado borde bordes sombra sombras decorado decorada adornos adorno detalles animado animada
  animaciones transiciones uniforme uniformes feo fea feos feas horrible cargado cargada saturado saturada vida dark light elegant professional modern minimal minimalist beautiful nice pretty colorful background font style design theme bold`);
// Things that are also a look: «una ppt del café», «una ppt de color café», «dale más vida».
const COLOUR_THINGS = set('vida cafe vino naranja naranjas rosa rosas coral corales salmon menta oliva olivas crema cremas lila lilas violeta violetas guinda guindas granate esmeralda esmeraldas lavanda turquesa turquesas neon pastel pasteles');
// How long it is, how it is told and to whom.
const MANNER = set(`corto corta cortos cortas cortito cortita largo larga largos largas breve breves extenso extensa extensos extensas resumido resumida resumidos detallado detallada detallados simple simples sencillo sencilla
  sencillos facil faciles complejo compleja claro didactico didactica dinamico dinamica interactivo interactiva divertido divertida tecnico tecnica humano humana natural naturales amigable directo directa concreto concreta
  general generales editable editables profundo profunda mitad doble maximo minimo minuto minutos hora horas palabra palabras parrafo parrafos texto textos contenido contenidos informacion info datos data ejemplos imagen imagenes foto fotos fotografias iconos graficos graficas ilustraciones dibujos logo
  shorter longer short long brief detailed simpler words text images pictures`);
const AUDIENCE = set(`ninos ninas nino adolescentes jovenes adultos estudiantes estudiante universitarios universitario primaria secundaria colegio principiantes expertos directivos gerentes gerencia clientes cliente inversionistas inversores
  docentes profesores profesor profesora maestra maestro padres alumnos publico equipo jefe jefa kids children students beginners experts executives`);
// «para mi jefe» says how it has to be told; «mi jefe la pidió» does not.
const WHO_ASKS = set('jefe jefa profesor profesora maestra maestro cliente clientes equipo profesores docentes gerente');
const LANGUAGES = set(`ingles espanol castellano portugues frances aleman italiano chino mandarin japones coreano ruso arabe catalan euskera gallego quechua aimara latin idioma english spanish portuguese french german italian chinese japanese korean`);
const NUMBERS = set(`dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciseis veinte treinta two three four five six seven eight ten primera primer primero segunda segundo tercera tercer tercero cuarta quinta`);
// The document itself, and its parts.
const FILE = set(`ppt ppts pptx powerpoint power point presentacion presentaciones diapositivas diapos laminas slides deck word docx doc documento documentos archivo archivos excel xlsx xls pdf csv file document presentation spreadsheet`);
const PART = set(`diapositiva diapo lamina slide hoja hojas pagina paginas page pages titulo titulos subtitulo subtitulos portada caratula indice introduccion conclusion conclusiones recomendaciones bibliografia referencias encabezado encabezados
  pie anexo anexos seccion secciones capitulo capitulos punto puntos columna columnas fila filas celda celdas title cover slide sheet column row`);
// What a document is called when it is not a format: «mejora el informe», «una carta».
const WORK = set(`informe informes reporte reportes trabajo trabajos tarea tareas ensayo ensayos monografia monografias carta cartas contrato contratos cv curriculum propuesta propuestas guia guias manual manuales tabla tablas cuadro cuadros
  cronograma presupuesto plan proyecto exposicion expo tesis articulo solicitud oficio acta memorandum folleto triptico report essay letter contract proposal guide`);
// Of those, the ones that say by themselves what they are about.
const SAYS_IT = set('carta cartas contrato contratos cv curriculum cronograma presupuesto solicitud oficio acta memorandum letter contract');
const FORMATS = { ppt: 'pptx', ppts: 'pptx', pptx: 'pptx', powerpoint: 'pptx', presentacion: 'pptx', presentaciones: 'pptx', diapositivas: 'pptx', diapos: 'pptx', slides: 'pptx', deck: 'pptx', presentation: 'pptx', word: 'docx', docx: 'docx', doc: 'docx',
  excel: 'xlsx', xlsx: 'xlsx', xls: 'xlsx', spreadsheet: 'xlsx', pdf: 'pdf', csv: 'csv' };

// Said in the chat, never in a file by itself.
const TOLD = set('trata habla dice dicen contiene contienen incluye significa significan says said about contain contains');
const WORDS_NOUN = set(`resumen resumenes sintesis pregunta preguntas respuesta respuestas cuestionario examen examenes trivia quiz analisis lista listado explicacion ideas idea chiste chistes cuento cuentos poema poemas opinion consejo consejos sugerencias recomendacion definicion significado guion speech discurso mensaje correo email
  summary questions joke story`);
// «que sea rosado», «que tenga 10 láminas» are wishes.
const QUESTION_RE = /^[¿\s]*(?:y\s+|pero\s+|oye\s+|hola\s+)*(?:(?:esta|estan|es|son|hay|tienen?|crees|debo|deberia)\b(?=[^?]*\?)|que(?!\s+(?:(?!que\b|crees\b|piensas\b|opinas\b)\w+\s+){0,4}(?:sea|sean|tenga|tengan|quede|queden|vea|vean|este|esten|vaya|vayan|salga|salgan|lleve|lleven|diga|digan|incluya|haya|pueda|parezca|use|muestre|entiendan?|guste|dure|combine|resalte|impacte|contenga|abarque|cambies?|hagas?|pongas?|agregues?|quites?)\b)|cual(?:es)?|cuant[oa]s?|como|cuando|donde|quien(?:es)?|por\s*que|de\s+que|en\s+que|para\s+que|sirven?|what|which|how|why|who|when|where|is|are|does)\b/;
const REQUEST_RE = /\b(?:puedes|podrias|pudieras|podras|(?:es|seria)\s+posible|se\s+(?:puede|podria)|hay\s+(?:forma|manera)|me\s+(?:l[oae]s?\s+)?(?:ayud|d|pas|mand|envi|hac|gener|cre|arm|prepar|pon|cambi|traduc|arregl|corrig|mejor|agreg|quit|conviert|regal)[ae]?s|quisiera|quiero|can\s+you|could\s+you|would\s+you|please)\b/;
// «hoja de vida», «hoja de cálculo», «página web»: no page of a document.
const COMPOUNDS = [[/\bhojas? de vida\b/g, 'curriculum'], [/\bcartas? de presentacion\b/g, 'carta'], [/\bhojas? de calculo\b/g, 'excel'], [/\bpaginas? (?:web|de internet|html)\b|\b(?:landing|web) ?pages?\b|\bsitios? web\b/g, 'web'],
  // «una de las hojas está vacía»: of the ones that are there. «Hazme una de los incas» is one more.
  [/\b(?:un[oa]|otr[oa]|one|another) (?:de|of) (?=(?:l[oa]s|es[oa]s|est[oa]s|the|those|these) (?:hojas|laminas|diapositivas|paginas|secciones|tablas|filas|columnas|celdas|slides|sheets|pages)\b)/g, '']];
// «cambia de tema», «cambia el modelo»: the chat, not the document.
const OF_THE_CHAT_RE = /\b(?:(?:cambi|us)\w*\s+(?:de|el|a\s+otro)\s+modelo\b(?!\s+de\b)|cambi\w+\s+de\s+(?:tema|idioma|conversacion|asunto|chat)|(?:nuevo|otro)\s+chat|mi\s+(?:cuenta|contrasena|suscripcion|plan|memoria|historial))\b/;
// «ya te mando el pdf», «voy a subir el archivo»: one of theirs is on its way.
const ON_ITS_WAY_RE = /\b(?:te|les?)\s+(?:l[oa]s?\s+)?(?:mand|envi|pas|dej|compart|sub|adjunt)o\b|\b(?:voy\s+a|dejame|dejeme|ahorita|ahora)\s+(?:te\s+)?(?:subir|subo|adjuntar|adjunto|mandar|enviar|cargar|pasar)(?:te)?(?:l[oa]s?)?\b|\bte\s+(?:voy\s+a|puedo)\s+(?:l[oa]s?\s+)?(?:mandar|enviar|pasar|subir)/;
// «corrige este texto: ola», «convierte 10 dólares a soles», «arregla mi código»: what it works on is not the document.
const ON_SOMETHING_ELSE_RE = /\b(?:corrij|corrig|mejor|traduc|traduzc|resum|parafras|analiz|simplific|acort|ampli|reescrib|revis)\w*\s+(?:est[eao]s?|(?:(?:el|la|lo|los|las)\s+)?siguientes?)(?:\s+(?:textos?|parrafos?|frases?|oracion(?:es)?|correos?|mensajes?|codigos?|poemas?|palabras?|escritos?))?\s*:\s*\S|\b\d[\d.,]{0,15}\s*(?:mil(?:lones)?\s+(?:de\s+)?)?(?:dolar(?:es)?|euros?|soles|pesos?|reales|libras?|yenes|bitcoins?|k(?:ilo|m|g)\w*|metros?|millas?|pies|pulgadas?|litros?|galones?|grados?|celsius|fahrenheit|horas?\s+a\s+minutos?)\s+(?:a|en|to)\b|\bmis?\s+(?:codigos?|script|programa|app|aplicacion|web|vida|celular|computadora|pc|laptop)\b/;
// «¿puedes generar archivos word?», «¿haces presentaciones?»: what the app can do.
const CAN_YOU_RE = /^[^a-z]*(?:(?:hola|oye|tu|y|tambien)\W+)*(?:puedes|podrias|podras|sabes|haces|creas|generas|lees|aceptas|eres\s+capaz\s+de|se\s+pueden?|can\s+you)\s+(?:(?:hacer|crear|generar|leer|editar|abrir|procesar|analizar|manejar|exportar|elaborar|preparar|trabajar\s+con|make|create|read)\s+)?(?:archivos|documentos|presentaciones|ppts|pdfs|excels|words|diapositivas|informes|hojas|files|documents|presentations|decks)\b(?!.*\b(?:l[ao]s?|est[aeo]s?|es[aeo]s?|mis?|de|del|con|sobre)\b)/;
// «dame 5 títulos», «dame más ejemplos», «dame un color»: said here, or put there?
const GIVE_SOME_RE = /^[^a-z]*(?:(?:hola|oye|y|ahora|tambien|porfa|por\s+favor|mejor)\W+)*(?:dame|dime|danos|quiero|necesito|sugiere\w*|propon\w*|recomiend\w*|give\s+me)\s+(?:\d+|un[oa]?s?|dos|tres|cuatro|cinco|seis|siete|ocho|diez|mas|otr[oa]s?|algun[oa]s?|vari[oa]s|some|more)\s+(?:mas\s+|otr[oa]s\s+)?(?:titulos?|subtitulos?|puntos|conclusion(?:es)?|recomendaciones|ejemplos?|referencias|datos|detalles|informacion|colores|color|paletas?|parrafos?|textos?|nombres|frases|imagenes|examples|titles|colors?)\b(?!.*\b(?:en|a|al|para)\s+(?:la|el|cada|las|los)\b)/;
// «la ppt le gustó a mi jefe», «quedó muy bien».
const PRAISE_RE = /\b(?:(?:me|le|les|nos)\s+(?:gust|encant|fascin|sirvi)\w*|(?:quedo|salio|esta|estuvo)\s+(?:muy\s+|super\s+|bastante\s+)?(?:bien|genial|perfect[oa]|excelente|increible|hermos[oa]|lind[oa]|bonit[oa]|espectacular|buenisim[oa])|buen\s+trabajo|felicit\w*)\b/;
// «una ppt», «otro informe», «make me a deck»: one more.
const ONE_MORE = set('un una unos unas otro otra otros otras nuevo nueva nuevos nuevas another new');
const BETWEEN = set('nuevo nueva nuevos nuevas new archivo documento buen buena gran');
// Where what a document is about begins and ends: «una ppt sobre el color», «de mejora y adaptación para niños».
const OPENS = set('sobre acerca respecto about titulado titulada llamado llamada');
const OF = set('de del of');
const THE = set('el la los las mi mis tu tus su sus nuestro nuestra nuestros nuestras este esta estos estas ese esa esos esas the my your our this that these those');
const ENDS = set('con para que en pero por como si cuando sin with for in that but without');
// «de la información», «sobre ese tema»: what was said or made before.
const REFERS = set(`tema temas informacion info datos texto textos contenido contenidos imagen imagenes foto fotos ejemplos logo grafico graficos grafica graficas tabla tablas cuadro respuesta respuestas resumen explicacion analisis
  lista listado pregunta preguntas ideas archivo documento trabajo`);
// «ahora en word», «pásala a pdf»: what it becomes. «la ppt», «al word» are the ones that are there.
const INTO_RE = /\b(?:en|a|como|in|to|as|into)\s+(?:(?:un[oa]?|formato|archivo|documento|version|an?)\s+){0,6}(pptx?|power\s*point|presentacion|diapositivas|word|docx?|excel|xlsx?|pdf|csv|presentation|spreadsheet|slides)\b/g;
const OF_A_DECK_RE = /\b(?:diapositivas?|diapos?|laminas?|slides?)\b/;
// «5 preguntas en word»: the words are asked for as a file.
const IN_A_FILE_RE = /\b(?:en|a|como|in|to|as)\s+(?:(?:un[oa]?|formato|archivo|documento|an?|\d+|dos|tres|cuatro|cinco|seis|ocho|diez)\s+){0,3}(?:pptx?|power\s*point|presentacion|diapositivas|laminas|paginas?|word|docx|excel|xlsx|pdf|csv|presentation|spreadsheet|slides|pages?)\b/;
// «dame la ppt otra vez»: as it is. «déjala como estaba», «vuelve a la versión anterior»: as it was.
const GIVES_RE = /\b(?:me\s+(?:l[oa]s?\s+)?(?:das|pasas|mandas|envias|compartes)|dame|damel[oa]|pasa(?:me|mel[oa])|manda(?:me|mel[oa])|envia(?:me|mel[oa])|entrega(?:me|mel[oa])|comparte(?:me|mel[oa])?|descarg\w+|quiero|necesito|give\s+me|send\s+me)\b/;
const AS_IT_WAS_RE = /\b(?:como\s+(?:estaba|era)n?|(?:version|la|el|al)\s+(?:anterior|original|previa|de\s+antes)|(?:primera|antigua|previous|original|earlier)\s+version|deshaz\w*|deshacer|reviert\w*|revertir|undo|revert)\b/;
const NOT_THERE_RE = /\bno\s+(?:(?:me|lo|la|se|puedo)\s+)*(?:veo|ver|aparece|llego|llega|encuentro|sale|salio|descarga|descargar\w*)\b/;
// «el final en rosado», «ponla en rosado y agrega la teoría»: a place or a thing of it, and not «al final» or «en teoría».
const A_PLACE_RE = /\b(?:el|la|l[oa]s|un|una|otr[oa]|del)\s+(?:teorias?|causas?|finales|final|inicios?|principios?|partes?|lugar(?:es)?|cuestion(?:es)?)\b|\bmas\s+complet[oa]s?\b/;
// «recomienda cambios», «dime una mejora», «lo que cambia», «si cambia algo»: nothing is ordered.
const A_NOUN_RE = /^(?:cambios?|mejoras|ajustes?|arreglos?|retoques?|\w+[cs]ion(?:es)?)$/;
// «dame 3 mejoras», «recomienda cambios»: said here.
const TELLS_THEM_RE = /^(?:dame|dime|danos|dinos|give|tell|sug[ei]+r\w*|recomi?end\w*|propon\w*|mencion\w*|enumer\w*)$/;
const SOME_RE = /^(?:algun[oa]s|vari[oa]s|posibles|mas|some|more)$/;
const NOT_ORDERED_RE = /^(?:como|que|se|si|cual(?:es)?|donde|cuando|el|una?|un[oa]s|del?|al?|sus?|mis?|tus?|para|por|sin|algun\w*|otr[oa]s?|cada|es[ae]|est[ae]|no)$/;
// «lee la ppt y cambia el fondo»: reading it is only how it starts.
const CHECKS_RE = /^(?:revis|verif|compr[ou]|cheque|check|review|proofread)/;
const READS_RE = /^(?:le(?:e|a|er)|anali[zcsy]|analy|evalu|interpret|revis|verif|compr[ou]|cheque|check|review|proofread)/;
// «dime si el fondo cambia a rosado», «explícame cómo cambia»: asked, not ordered.
const ASKED_RE = /^(?:si|que|como|cual(?:es)?|cuando|donde|cuant[oa]s?|if|whether|how|why|what|when|where)$/;
const WISHED_RE = /es$|^(?:corrij|traduzc|reduzc|convirt|incluy|anad|hag|pong)as$/; // «quiero que cambies»
// «… y agrega animaciones», «… en vertical», «… con otra letra», «… y más ordenada», «cámbiale el diseño y …».
const MORE_THAN_COLOUR_RE = new RegExp(`\\b(?:animacion\\w*|animad[oa]s?|transicion\\w*|vertical|horizontal|margen(?:es)?|interlineado|espaciado|sombras?|bordes?|(?:ma|mi)[yn]usculas?|negritas?|cursiva|subrayad[oa]s?|tipografias?|fuentes?|fonts?|letras?|tamanos?
|grandes?|pequen[oa]s?|chic[oa]s?|grues[oa]s?|delgad[oa]s?|adorn\\w+|decorad[oa]s?|detalles|ordenad[oa]s?|organizad[oa]s?|plantillas?|formatos?|apa|vancouver|mas\\s+(?!clar|oscur|viv|inten|suav|fuert|brillant|palid|bonit|lind)\\w+
|(?:cambi|mejor|renov|otr|nuev)\\w*(?:\\s+(?:le|el|la|su|una?|de|otr[oa]|nuev[oa]|todo))*\\s+(?:diseno|estilo|aspecto|apariencia|look|tema)(?=\\s*(?:[,.;]|$|\\s(?:y|e|pero|and)\\s)))\\b`.replace(/\n/g, ''));
const COMPLAINT_RE = /\b(?:no\s+(?:(?:me|te|se)\s+)?(?:gust|convenc|sirv|era|es|esta|quer|ped|qued|entend)\w*|(?:esta|quedo|sali[oo])\s+(?:mal|fe[oa]|horrible|incompleto|incompleta)|muy\s+fe[oa]|falt\w+|te\s+(?:equivoc|olvid)\w+|incorrect\w+|eso\s+no|asi\s+no)\b/;

// «no me des otra», «no quiero que hagas otra»: what comes after is not asked for.
const NEGATION = set('no ni nunca tampoco sin not dont never without');
const UNDER_NEGATION_RE = /^(?:me|te|se|nos|l[oae]s?|que|quiero|quise|pedi|dije|necesito|hagas|des|me|give|want|you|to|do)$/;
const TRANSLATE_RE = /^(?:traduc|traduzc|translat)/;
const GREETING_RE = /^(?:hola|buen[oa]s|gracias|adios|perdon)$/;

// «add a chart to it», «can you put a cover on it?»: in English what it points at is a word apart.
const IT_RE = /\b(?:add|put|include|insert|give|make|turn|change|translate|convert|shorten|extend|fix|improve|update|remove|delete|replace|move|rewrite|redo|edit|modify)\b[^.,;:!?\n]{0,60} (?:(?:it|them)\b|(?:to|in|into|on) (?:this|that)(?=$|[\s]*[.,;:!?]))/;

const isNumber = (word) => /^\d+$/.test(word) || NUMBERS.has(word);
const isLook = (word) => LOOK.has(word) || COLOUR_RE.test(word);
const isManner = (word) => MANNER.has(word) || AUDIENCE.has(word) || LANGUAGES.has(word) || isNumber(word);

function isRefused(words, paused, at) {
  let before = at - 1;
  while (before >= 0 && !paused[before + 1] && UNDER_NEGATION_RE.test(words[before])) before -= 1;
  return before >= 0 && !paused[before + 1] && NEGATION.has(words[before]);
}

/** What a word is by itself. */
function kindOf(word) {
  if (TOLD.has(word)) return 'told';
  if (WORDS_NOUN.has(word)) return 'words';
  if (SHORT.tells.has(word) || (!MANNER.has(word) && isVerb(word, TELL_STEMS) && !/^(?:revis|verific|comprob)ad[oa]s?$/.test(word))) return 'tells'; // «la versión revisada»
  if (FILE.has(word)) return 'file';
  if (WORK.has(word)) return 'work';
  if (PART.has(word)) return 'part';
  if (isLook(word)) return 'look';
  if (isNumber(word)) return 'number';
  if (isManner(word)) return 'manner';
  if (COLOUR_WORD_RE.test(word)) return 'colour';
  if (ANSWERS.has(word)) return 'answer';
  if (COURTESY.has(word) || GRAMMAR.has(word) || SPOKEN.has(word)) return 'filler';
  if (SHORT.change.has(word) || isVerb(word, CHANGE_STEMS)) return 'change';
  if (SHORT.make.has(word) || isVerb(word, MAKE_STEMS)) return 'make';
  return word.length > 2 ? 'own' : 'filler';
}
const isOrder = (kind) => kind === 'change' || kind === 'make' || kind === 'tells' || kind === 'told';

/** The words of a message, without what it quotes: a title in quotes is content. */
function wordsIn(prompt) {
  const text = COMPOUNDS.reduce((said, [pattern, word]) => said.replace(pattern, word), fold(meantWords(String(prompt || '').slice(0, LONGEST_READ))));
  const quoted = /["“«]([^“«"”»]{2,})["”»]/.test(text);
  const words = [];
  const paused = []; // whether a sign comes before each one
  let sign = false;
  for (const [part] of text.replace(/["“«][^“«"”»]*["”»]/g, ' " ').replace(/#[\da-f]{6}\b/g, ' azul ').replace(/\bcalidad total\b/g, 'calidadtotal').matchAll(/[a-z]+|\d+|[^a-z\d\s]/g)) {
    if (!/[a-z\d]/.test(part)) { sign = true; continue; }
    words.push(part);
    paused.push(sign);
    sign = false;
  }
  return { text, quoted, words, paused };
}

/**
 * What each word is where it stands. After «de» or «sobre» there are things,
 * not orders («de mejora continua»), and what a document is about is its
 * topic, whatever its words mean elsewhere: «sobre el color», «de los niños».
 */
function kindsOf(words, paused, asks) {
  const kinds = words.map(kindOf);
  const isOf = (at) => OF.has(words[at]) || OPENS.has(words[at]);
  const saysMore = kinds.some((kind) => kind !== 'filler' && kind !== 'answer');
  words.forEach((word, at) => {
    if (saysMore && /^hazl[oa]s?$/.test(word)) kinds[at] = 'make'; // «hazla más corta»; by itself it answers
    else if (/^colou?r(?:es|s)?$/.test(word) && /^(?:todo|mas|full|muchos|varios)$/.test(words[at - 1])) kinds[at] = 'look'; // «a todo color»
    else if (NUMBERS.has(word) && /^l[oa]s$/.test(words[at - 1]) && !['part', 'file', 'work', 'manner', 'number', 'own'].includes(kinds[at + 1])) kinds[at] = 'filler'; // «las dos en rosado»
    else if (word === 'mejor' && /^hazl[oa]s?$/.test(words[at - 1]) && !paused[at]) kinds[at] = 'change'; // «hazlo mejor»
    else if (word === 'incluye' && !asks && (!at || paused[at] || /^(?:y|e|favor|porfa|tambien|ahora)$/.test(words[at - 1]))) kinds[at] = 'change'; // «incluye un cronograma»
    else if (WHO_ASKS.has(word) && !words.slice(Math.max(0, at - 3), at).some((said) => /^(?:para|nivel|por|for)$/.test(said))) kinds[at] = 'filler';
    else if (kinds[at] === 'change' && A_NOUN_RE.test(word)) {
      let verb = at - 1;
      while (isNumber(words[verb]) || ONE_MORE.has(words[verb]) || SOME_RE.test(words[verb])) verb -= 1;
      if (TELLS_THEM_RE.test(words[verb])) kinds[at] = 'words';
    } else if (GREETING_RE.test(word) && /^(?:traduc|traduzc|translat|escrib|pon|agreg)/.test(words[at - 1])) kinds[at] = 'own'; // «traduce hola al inglés»
  });
  kinds.forEach((kind, at) => { if (isOrder(kind) && kind !== 'told' && isRefused(words, paused, at)) kinds[at] = 'filler'; });
  // «la ppt de ventas hazla más corta».
  const pointsAt = (at) => isOrder(kinds[at]) && kinds[at] !== 'told' && words[at].length > 4 && CLITIC_RE.test(words[at]) && !INFINITIVE_RE.test(words[at]);
  // «… y agrega imágenes» is another order; «mejora y cambio», one thing.
  const orders = (at) => isOrder(kinds[at]) && (CLITIC_RE.test(words[at]) || (at + 1 < words.length && !paused[at + 1]
    && (THE.has(words[at + 1]) || ONE_MORE.has(words[at + 1]) || !['own', 'filler', 'answer'].includes(kinds[at + 1]) || /^(?:mas|todos?|todas?|algun[oa]s|en|al?)$/.test(words[at + 1]))));
  kinds.forEach((kind, at) => {
    if (!isOrder(kind) || INFINITIVE_RE.test(words[at])) return;
    if (isOf(at - 1) || (THE.has(words[at - 1]) && isOf(at - 2))
      || (kinds[at - 1] === 'file' && !paused[at] && !/[aei]d[oa]s?$/.test(words[at]) && !orders(at))) kinds[at] = 'own'; // «una ppt mejora continua»
  });
  words.forEach((word, open) => {
    const strong = OPENS.has(word);
    if (!strong && !(OF.has(word) && open > 0 && !paused[open] && (['file', 'work', 'own'].includes(kinds[open - 1]) || /^(?:otr[oa]s?|un[oa]s?|l[oa]s?|el)$/.test(words[open - 1])))) return;
    let start = open + 1;
    while (strong && /^(?:del?|al?|que|of)$/.test(words[start]) && !paused[start]) start += 1;
    let end = start;
    while (end < words.length && !(paused[end] && end > start) && !ENDS.has(words[end]) && !isOf(end) && !(end > start && pointsAt(end)) && !(/^(?:[yeou]|and|or)$/.test(words[end]) && orders(end + 1))) end += 1;
    // «una ppt de la falta de agua», «del perdón», «de cómo exponer»: there it is a thing.
    let head = THE.has(words[start]) ? start + 1 : start;
    const named = strong || head > start || word === 'del' || ['file', 'work'].includes(kinds[open - 1]);
    while (/^(?:como|que|por|no)$/.test(words[head])) head += 1;
    if (named && [SPOKEN, COURTESY, WHO_ASKS].some((said) => said.has(words[head]))) kinds[head] = 'own';
    const said = [];
    for (let at = start; at < end; at += 1) if (kinds[at] !== 'filler' && kinds[at] !== 'answer') said.push(at);
    if (!said.length) return;
    const [first] = said;
    const definite = THE.has(words[start]) || words[start - 1] === 'del';
    const parts = said.every((at) => ['file', 'part', 'number'].includes(kinds[at]));
    // «de la información», «sobre el word»: what is there. «de color rosado», «de 10 diapositivas»: how it is.
    const pointsBack = definite && (parts || /^mism/.test(words[start]) || (said.length === 1 && REFERS.has(words[first])));
    const describes = !definite && !strong && (parts || !(['work', 'words'].includes(kinds[first]) || [AUDIENCE, LANGUAGES, COLOUR_THINGS].some((group) => group.has(words[first]))));
    if (said.some((at) => kinds[at] === 'own') || (!pointsBack && !describes)) said.forEach((at) => { kinds[at] = 'own'; });
    // «una ppt de la información», «de datos»: neither its topic nor how it has to look.
    else if (said.length === 1 && !parts && (pointsBack || kinds[first] === 'manner')) kinds[first] = 'filler';
  });
  return kinds;
}

const isPlaced = (word) => OF.has(word) || OPENS.has(word) || ENDS.has(word) || /^(?:al?|to|into|on|cada|entre)$/.test(word);

// Between the order and what it orders: «hazme ahora por favor un word».
const ASIDE = set('ahora ya tambien ademas mejor solo solamente nomas por favor porfa porfavor please hoy luego despues aqui entonces pues urgente urgentemente rapido rapidamente rapidito igualmente me te nos');
const WANTS = set('quiero quisiera quisieramos queremos queria necesito necesitamos necesitaria deseo falta faltaria gustaria encantaria pido prefiero want need');
// «tengo un pdf», «te mando un word», «me enviaron un excel», «ya hice una ppt».
const HAS_ONE_RE = /^(?:ten(?:go|ia|ias|emos|ian)|tienen?|tienes|hay|habia|existen?|parecen?|ve[or]|vi|he|ha|han|hice|hizo|hicimos|hecho|hecha|subi|escribi|recibi|abri|lei|(?:mand|envi|pas|dej|compart|us|guard|descarg|utiliz|escrib|prepar|entreg|hag|gener|elabor|redact|disen|realiz|sub|adjunt|abr|le|firm|busc|estudi)o|\w{2,}(?:aste|iste|aron|ieron|ando|iendo|yendo|ad[oa]|id[oa]))$/;
const HANDS_OVER_RE = /^(?:mand|envi|pas|compart|dej|us|utiliz|guard|descarg)[aei]r/;

/**
 * Whether «un pdf» is asked for there. Not in «no puedo abrir un pdf», «te voy
 * a mandar un word», «estoy haciendo una ppt» or «pasos para hacer una ppt».
 */
function isAsked(words, kinds, paused, at) {
  let last = at - 1;
  while (last >= 0 && !paused[last + 1] && (ASIDE.has(words[last]) || ONE_MORE.has(words[last]) || BETWEEN.has(words[last]))) last -= 1;
  if (last < 0 || paused[last + 1]) return true;
  const word = words[last];
  const lead = words.slice(Math.max(0, last - 5), last);
  const near = lead.slice(-2);
  if ([...lead, word].some((said) => /^(?:ayud|apoy)/.test(said))) return true;
  if (/^(?:es|era|son|fue|seria)$/.test(word)) return lead.some((said) => WANTS.has(said)); // «lo que quiero es una ppt»
  if (kinds[last] === 'tells' || (HAS_ONE_RE.test(word) && !['look', 'manner'].includes(kinds[last]))) return false;
  if (INFINITIVE_RE.test(word) && ['make', 'own'].includes(kinds[last]) && !THE.has(words[last - 1])) {
    if (kinds[last] === 'own') return /^(?:ten|obten|consegu|recib)/.test(word);
    if (near.some((said) => /^(?:como|para|se|voy|aprend\w*|ensen\w*|intent\w*|trat\w*)$/.test(said))) return false;
    return !HANDS_OVER_RE.test(word) || /(?:me|nos)$/.test(word) || lead.some((said) => /^(?:me|nos|puedes?|podrias?|pudieras|podras)$/.test(said));
  }
  if (kinds[last] !== 'own') return !/^(?:de|sobre|con|que)$/.test(word);
  // «quiero que leas un pdf», «abre un pdf», or a topic said first: «de la fotosíntesis una ppt».
  return !near.includes('que') && words.slice(0, last).some((said) => OF.has(said) || OPENS.has(said) || WANTS.has(said));
}

/**
 * What it asks for one more of: a 'document' («una ppt», «otro informe», «ppt
 * de ventas»), 'other' («una imagen», «un logo»), 'like' what is there («ahora
 * una de marketing») or null, and where it is said. `into`: only as what
 * something has to become («ponlo en un excel»). `one`: a document that is
 * named and not asked for («abre un pdf»).
 */
function oneMore(words, kinds, paused) {
  const changes = kinds.indexOf('change'); // «agrega una tabla» changes what is there
  const upTo = changes < 0 ? words.length : changes;
  let more = null;
  let into = false;
  let one = false;
  let where = words.length;
  for (let at = 0; at < upTo; at += 1) {
    if (kinds[at] === 'file' && FORMATS[words[at]] && !THE.has(words[at - 1]) && !/^(?:al?|del?|en|to|in|of|mism[oa]s?|cada)$/.test(words[at - 1] || '')
      && (kinds[at + 1] === 'own' || ((OF.has(words[at + 1]) || OPENS.has(words[at + 1])) && kinds.slice(at + 2, at + 6).includes('own')))) {
      if (isAsked(words, kinds, paused, at)) return { more: 'document', into: false, at };
      one = true;
    }
    if (/^mism[oa]s?$/.test(words[at]) && /^(?:pero|de|sobre|para)$/.test(words[at + 1])) more ||= 'like'; // «lo mismo pero de contabilidad»
    if (!ONE_MORE.has(words[at]) && !(/^an?$/.test(words[at]) && [words[at - 1], words[at - 2]].some((word) => /^(?:make|create|give|write|build|generate|need|want)$/.test(word)))) continue;
    if (/^(?:para|por|segun|desde|for)$/.test(words[at - 1]) || isRefused(words, paused, at)) continue; // «es para una exposición, hazla más corta»
    let name = at + 1;
    if (kinds[name] === 'number' && ['file', 'part', 'manner'].includes(kinds[name + 1])) continue; // «de unas 5 diapositivas»
    if (OF.has(words[name]) || OPENS.has(words[name])) {
      // «una de las etapas» is one of them.
      if (at === 0 || kinds[at - 1] === 'make' || (kinds[at - 1] === 'filler' && !isPlaced(words[at - 1]) && !/^l[oa]s$/.test(words[name + 1] || ''))) more ||= 'like';
      continue;
    }
    let past = name;
    while (BETWEEN.has(words[past])) past += 1;
    if (kinds[past] === 'file' || kinds[past] === 'work') name = past; // «un nuevo archivo word»
    if (name >= words.length) continue;
    if (kinds[name] === 'file' || kinds[name] === 'work') {
      // «pasar un pdf a word» is of one that is there.
      const becomes = /^pas/.test(words[at - 1]) && /^(?:al?|en)$/.test(words[name + 1]) && kinds[name + 2] === 'file';
      if (becomes || !isAsked(words, kinds, paused, at)) { one = true; continue; }
      into = Boolean(FORMATS[words[name]]) && /^(?:en|al?|como|in|to|as|into)$/.test(words[at - 1] || '');
      more = 'document';
      where = name;
      if (!into) break;
    } else if (more !== 'document' && !['filler', 'answer', 'part', 'look', 'colour'].includes(kinds[name]) && !AUDIENCE.has(words[name])) more = 'other';
  }
  return { more, into, at: where, one: one && more !== 'document' };
}

/** Whether how it looks is all that the orders are about. */
function onlyLooks(words, kinds) {
  return words.every((word, at) => {
    if (kinds[at] === 'tells' || kinds[at] === 'words') return /^le(?:e|a|er)/.test(word);
    if (kinds[at] !== 'change' || !CONTENT_STEMS.some((stem) => word.startsWith(stem))) return true;
    return objectOf(kinds, at).some((kind) => kind === 'look' || kind === 'colour');
  });
}

/** What an order works on: what comes before the next one. */
function objectOf(kinds, at) {
  const next = kinds.findIndex((kind, later) => later > at && isOrder(kind));
  return kinds.slice(at + 1, next < 0 ? undefined : next);
}

/**
 * The change that comes with something asked in words: 'change' when only the
 * document can take it («lee la presentación y cambia el fondo a rosado»,
 * «ponla en azul y dime cómo quedó»), 'words' when it may be for the words
 * («hazme un resumen y agrega ejemplos»), null when nothing has to change.
 */
function changeWithWords(text, words, kinds, paused, tells) {
  const howTo = words.slice(0, tells + 1).includes('como');
  // «¿puedes leer la ppt y cambiar el fondo?»
  const inInfinitive = INFINITIVE_RE.test(words[tells]) && !howTo && (REQUEST_RE.test(text) || words.some((word) => /^ayud/.test(word)));
  const pointsAtIt = (at) => words[at].length > 4 && CLITIC_RE.test(words[at]);
  /** Whether that verb orders a change; null when it may. */
  const orders = (at) => {
    const word = words[at];
    const it = /^l[oa]s?$/.test(words[at - 1] || ''); // «y la cambies»
    if (kinds[at] !== 'change' && !(kinds[at] === 'make' && (it || pointsAtIt(at) || (/^(?:pon|dej|haz)/.test(word) && THE.has(words[at + 1]))))) return false;
    if (A_NOUN_RE.test(word) || (word === 'mejora' && THE.has(words[at - 1]))) return false;
    let lead = at - 1;
    while (lead >= 0 && !paused[lead + 1] && /^(?:me|te|nos|l[oae]s?)$/.test(words[lead])) lead -= 1;
    const before = lead < 0 || paused[lead + 1] ? '' : words[lead];
    if (INFINITIVE_RE.test(word)) return inInfinitive && /^[ye]$/.test(before);
    if (before === 'que') return WISHED_RE.test(word);
    let start = at;
    while (start > 0 && !paused[start] && !/^(?:y|e|pero|and|but)$/.test(words[start - 1])) start -= 1;
    if (NOT_ORDERED_RE.test(before) || words.slice(start, at).some((said) => ASKED_RE.test(said))) return false;
    // «el fondo cambia a rosado» tells it, or was dictated.
    return pointsAtIt(at) || !before || !THE.has(words[lead - 1]) || THE.has(words[at + 1]) || ONE_MORE.has(words[at + 1]) ? true : null;
  };
  let doubt = null;
  for (let at = 0; at < words.length; at += 1) {
    const ordered = orders(at);
    if (ordered === false) continue;
    const object = objectOf(kinds, at);
    const seen = object.some((kind) => kind === 'look' || kind === 'colour');
    if (object.includes('words') && !seen) continue; // «mejora el resumen»
    if (ordered && (seen || object.includes('part') || object.includes('file') || at < tells || READS_RE.test(words[tells])
      // «dime qué errores tiene y corrígelos»; «resúmela y tradúcela» may be the summary.
      || (pointsAtIt(at) && !kinds.includes('words') && !/^(?:resum|sint|summ)/.test(words[tells])))) return 'change';
    doubt = 'words';
  }
  return doubt;
}

/** Whether another colour is all that the orders ask for: not «ponlas rosadas y agrega la teoría», «… y ponle una imagen» or «… en vertical». */
function onlyAColour(text, words, kinds) {
  return onlyLooks(words, kinds) && !MORE_THAN_COLOUR_RE.test(text) && kinds.every((kind, at) => {
    if (kind === 'manner') return /^(?:general|simple|natural)(?:es)?$/.test(words[at]);
    if (kind !== 'make') return true;
    const object = objectOf(kinds, at);
    return object.some((said) => said === 'look' || said === 'colour') || !object.some((said) => ['part', 'own', 'words', 'work', 'number'].includes(said));
  });
}

/** 'yes', 'no', or null when the message says anything else: «sí, por favor», «dale», «mejor no», «así está bien». */
function yesOrNo(prompt) {
  const { text, words } = wordsIn(prompt);
  if (!words.length || words.length > 8 || /[¿?]/.test(String(prompt)) || !words.every((word) => ANSWERS.has(word) || COURTESY.has(word) || WITH_AN_ANSWER.has(word)) || /\bhazl[oa]s? mejor\b/.test(text)) return null;
  if (NO_RE.test(text)) return 'no';
  // «ok, gracias» closes the matter; «sí, gracias» accepts.
  return YES_RE.test(/\b(?:gracias|thanks)\b/.test(text) ? text.replace(/\b(?:ok|okay|vale|listo|perfecto|bueno|bien|genial|excelente|ya|eso|entendido)\b/g, ' ') : text) ? 'yes' : null;
}

/**
 * @param {string} prompt
 * @param {{ latest?: boolean, files?: Array<{ name: string, format: string }> }} [document]  latest: it came with the last answer of the chat
 * @returns {{ want: 'change'|'new'|'same'|'words'|null, sure: boolean, about: boolean, another: boolean, theirs: boolean, from: boolean, looks: boolean, recolours: boolean, makes: boolean, before: boolean, lacks: 'colour'|null,
 *   own: string[], called: string[], quoted: boolean, formats: string[], into: string[], of: string|null }}
 *   want   'same': the file as it is or as it was; null when the words do not say it
 *   sure   false: whoever has the conversation should read it
 *   about  whether anything in the message may be about the document
 *   another whether it orders one more document: «una ppt»
 *   theirs whether it talks of one that the person has: «te mando un word», «convierte un pdf a word»
 *   from   whether that one is made of what is there: «haz un resumen en word»
 *   looks  whether how it looks is all that it says; `recolours`, whether another colour is all that it orders
 *   makes  whether it orders to make something and to change nothing: «genera el pdf»
 *   before whether it is about how it was before a change
 *   lacks  what it leaves out and has to be asked
 *   own    what it brings of its own: a topic, a name, a fact; `called`, the words of it that name one of the files
 *   formats the formats it names, and of those `into` the ones it has to become
 *   of     the format of the document whose parts it names: «la diapositiva 3»
 */
function readDocumentRequest(prompt, { latest = true, files = [] } = {}) {
  const { text, quoted, words, paused } = wordsIn(prompt);
  const nothing = { want: null, sure: true, about: false, another: false, theirs: false, from: false, looks: false, recolours: false, makes: false, before: false, lacks: null, own: [], called: [], quoted, formats: [], into: [], of: null };
  if (!words.length || OF_THE_CHAT_RE.test(text) || ON_SOMETHING_ELSE_RE.test(text) || words.every((word) => COURTESY.has(word))) return nothing;

  const kinds = kindsOf(words, paused, /[¿?]/.test(String(prompt)));
  const has = Object.fromEntries(kinds.map((kind) => [kind, true]));
  // «cámbialo», «ponle»: the first word that points at something.
  const points = kinds.findIndex((kind, at) => isOrder(kind) && kind !== 'told' && ((words[at].length > 4 && CLITIC_RE.test(words[at]))
    || (/^l[oa]s?$/.test(words[at - 1]) && !INFINITIVE_RE.test(words[at])))); // «que la pongas»
  has.it = points >= 0 || IT_RE.test(text);
  has.to = kinds.some((kind, at) => (kind === 'change' || kind === 'make') && words[at].length > 4 && /les?$/.test(words[at]) && CLITIC_RE.test(words[at]));
  const formats = [...new Set(words.filter((_, at) => kinds[at] === 'file').map((word) => FORMATS[word]).filter(Boolean))];
  let own = words.filter((_, at) => kinds[at] === 'own');
  let { more, into: becomes, at: ordered, one } = oneMore(words, kinds, paused);
  if (becomes && !own.length) more = null;
  // «un contrato en word», «una ppt en blanco»: nothing is missing.
  if (more === 'document' && !own.length && (SAYS_IT.has(words[ordered]) || (!files.length && /\b(?:en blanco|blank)\b/.test(text)))) own = [words[ordered]];
  // «la de marketing en azul»: what it brings is the name of a file. So is
  // «una ppt de la gestión administrativa pero en rosado», once there is one.
  const names = new Set(files.flatMap(({ name }) => fold(name).replace(/\.[a-z0-9]{2,5}$/, '').match(/[a-z]{4,}/g) || []));
  const called = own.filter((word) => names.has(word));
  if (more === 'document' && called.length && called.length === own.length && (has.look || has.manner) && !/\b(?:otr[oa]s?|another)\b/.test(text)) more = null;
  if (more !== 'document' && called.length) {
    has.file = true;
    own = own.filter((word) => !names.has(word));
  }
  const looks = Boolean(has.look && !has.manner && !has.number && !has.part && !quoted && !own.length && !A_PLACE_RE.test(text) && onlyLooks(words, kinds));
  const lacks = has.colour && !has.look && !own.length && !quoted ? 'colour' : null;
  const before = AS_IT_WAS_RE.test(text);
  const into = [...text.matchAll(INTO_RE)].map(([, name]) => FORMATS[name.replace(/\s+/g, '')]).filter(Boolean);
  const recolours = Boolean(has.look && !into.length && onlyAColour(text, words, kinds));
  const of = OF_A_DECK_RE.test(text) ? 'pptx' : null;
  const makes = Boolean(has.make && !has.change);
  const answer = (want, sure) => ({ ...nothing, want, sure, about: true, another: more === 'document', looks, recolours, makes, before, lacks, own, called, formats, into, of });
  const named = has.file || has.work || has.part;
  // «en la segunda diapositiva pon una imagen».
  const placed = kinds.some((kind, at) => kind === 'part' && [1, 2, 3].some((back) => /^(?:en|al?|cada|in|on)$/.test(words[at - back])
    && words.slice(at - back + 1, at).every((word) => THE.has(word) || isNumber(word) || /^(?:todas?|todos?|ultim[oa]|cada)$/.test(word))));
  const how = has.look || has.manner || (has.number && named);
  const complains = COMPLAINT_RE.test(text);
  if (/\b(?:gracias|thanks|thank)\b/.test(text) && !how && !own.length && !complains && !has.it && !has.change && !has.make && !named) return nothing;

  if (CAN_YOU_RE.test(text) && !how && !own.length) return answer('words', true);
  if (PRAISE_RE.test(text) && !/[¿?]/.test(String(prompt)) && !complains && !how && !has.it && !has.change && !has.make && !has.tells && more !== 'document') return nothing;
  if (NOT_THERE_RE.test(text) && !how && !has.part && !quoted && more !== 'document') return answer('same', latest);

  // «¿de qué trata?», «explícame la diapositiva 3», «hazme un resumen», «5 preguntas de la ppt».
  const asks = QUESTION_RE.test(text);
  if ((asks || /[¿?]/.test(String(prompt))) && !REQUEST_RE.test(text) && !has.it) {
    if (!asks && (how || into.length) && !own.length && !has.told) return answer('change', false); // «¿y en rosado?», «¿lo tienes en pdf?»
    return has.file || has.part || has.told || !own.length ? answer('words', !own.length || has.file) : { ...nothing, own };
  }
  // «dame ideas para una ppt» is about words; «lee el pdf y hazme una ppt», about the ppt.
  const tells = kinds.findIndex((kind) => kind === 'tells' || kind === 'words');
  const makesIt = (at) => kinds[at] === 'make' && !INFINITIVE_RE.test(words[at]) && !/^(?:como|que|se|si)$/.test(words[at - 1]);
  if (tells >= 0 && (more !== 'document' || (tells < ordered && !words.slice(tells, ordered).some((_, at) => makesIt(tells + at))))) {
    // «resúmela en 5 diapositivas» makes that presentation shorter; «en 5 puntos», no.
    const inSoMany = words.some((word, at) => isNumber(word) && /^(?:diapositiva|lamina|slide|pagina|hoja)/.test(words[at + 1]));
    if (kinds[tells] === 'tells' && CLITIC_RE.test(words[tells]) && inSoMany && (formats.length ? formats : [of]).every((format) => files.some((file) => file.format === format))) return answer('change', latest && !own.length);
    if (formats.length && IN_A_FILE_RE.test(text)) return { ...answer('new', !own.length && !quoted), from: true };
    const also = changeWithWords(text, words, kinds, paused, tells);
    if (also) return answer(also, false);
    // «la diapositiva 3 tiene mucho texto, resúmela», «revisa la ortografía»: there, or here?
    return answer('words', !IN_A_FILE_RE.test(text) && !(has.it && (has.words || has.part)) && !(own.length && CHECKS_RE.test(words[tells])));
  }
  // «te mando un word», «no puedo abrir un pdf», «ya te mando el archivo».
  if ((one || ON_ITS_WAY_RE.test(text)) && !has.it && !has.change && !how) return { ...answer(null, false), theirs: true };
  // «convierte un pdf a word», «corrige un word»: which one?
  const from = formats.filter((format) => !into.includes(format));
  const changes = kinds.indexOf('change');
  const elsewhere = (into.length && from.length && !from.some((format) => files.some((file) => file.format === format)))
    || (/^una?$/.test(words[changes + 1]) && ['file', 'work'].includes(kinds[changes + 2]) && !/^(?:agreg|anad|inclu|insert)/.test(words[changes]));
  if (more !== 'document' && !has.it && (elsewhere || GIVE_SOME_RE.test(text))) return { ...answer(null, false), theirs: elsewhere };

  // «borra la presentación», «elimínala»: there is no such change of a file.
  if (has.change && !own.length && !quoted && !how && !has.part && !into.length && !has.make && words.every((word, at) => kinds[at] !== 'change' || /^(?:elimin|borr)/.test(word))) return nothing;

  if (!own.length && !quoted) {
    // «ponle un logo» is for the document, «hazme un logo» is not, and «una imagen de portada» can be.
    if (more === 'other') return has.to || (placed && (has.make || has.change)) ? answer('change', latest) : named || has.it ? answer(null, false) : nothing;
    if (before) return answer(how ? 'change' : 'same', true);
    // «pásame la ppt otra vez». «pásame el word» of a presentation is another format of it.
    if ((has.file || /\bdescarg\w+l[oa]s?\b/.test(text)) && !how && !has.change && more !== 'document' && !has.part && !complains && GIVES_RE.test(text)
      && !formats.some((format) => !files.some((file) => file.format === format))) return answer('same', latest);
    // «cámbiale el color»: to which one?
    if (lacks) return answer(has.change || has.make ? 'change' : null, false);
    if (more === 'document' && !how) return answer(null, false); // «dame una ppt»
    // «dame una ppt en color rosado»: with no topic, it can only be that of the one that is there.
    if (how || formats.some((format) => into.includes(format) || !files.some((file) => file.format === format)) || (has.change && (has.it || named)) || (has.make && has.part)) return answer('change', latest && !complains);
    // «sí», «otra vez», «eso no», «hazlo» are read with what was said before.
    return answer(null, false);
  }
  if (more === 'document' && !(points >= 0 && points < ordered && /l[oa]s?$/.test(words[points])) && !/\b(?:l[ao]s?\s+mism[ao]s?|igual)\b/.test(text)) return answer('new', true);
  if (more === 'like' && !has.it) return answer('new', false);
  if (more === 'other' && !has.it && !named) return { ...nothing, own };
  // «traduce hola al inglés»: the text is in the message.
  if (has.change && !has.it && !named && kinds.every((kind, at) => kind !== 'change' || TRANSLATE_RE.test(words[at]))) return { ...nothing, own };
  // «cambia el título por Ventas», «le falta información de costos», «agrega una lámina de costos».
  if (has.it || complains || quoted || ((has.change || has.make || how) && (named || has.change))) return answer('change', false);
  return named || how || words.length <= 3 ? answer(null, false) : { ...nothing, own };
}

/** The other format in which a change of these documents wants them («ahora en word»), or null. */
function convertedFormat(request, documents = []) {
  return readDocumentRequest(request).formats.find((format) => !documents.some((file) => file.format === format)) || null;
}

// Said of the request they add nothing, and they are things: «la otra vez», «la primera parte».
const NOUNS_RE = /^(?:vez|veces|version\w*|partes?|cosas?|opcion\w*)$/;
const VERBS_RE = /^(?:son|era|eran|fue|salio|salieron|llevan?|abren?|hacen?|necesitan?)$/;
/** «la primera lámina», «la otra vez»: a word that names a thing, and not «ponla», «en» or «azul». */
const namesSomething = (word) => NOUNS_RE.test(word) || (['own', 'part', 'file', 'work', 'words', 'manner', 'number', 'colour'].includes(word && kindOf(word)) && !VERBS_RE.test(word));

module.exports = { readDocumentRequest, convertedFormat, yesOrNo, namesSomething, isColour: (word) => COLOUR_RE.test(word) };
