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
const CHANGE_STEMS = ['cambi', 'modific', 'modifiqu', 'edit', 'ajust', 'corrig', 'correg', 'mejor', 'arregl', 'actualiz', 'actualic', 'pint', 'colore', 'convert', 'conviert', 'transform', 'traduc', 'traduzc',
  'acort', 'reduc', 'reduzc', 'alarg', 'extiend', 'extend', 'ampli', 'simplific', 'simplifiqu', 'retoc', 'retoqu', 'redisen', 'reemplaz', 'reemplac', 'sustitu', 'quit', 'elimin', 'borr', 'agreg', 'anad', 'inclu',
  'insert', 'aplic', 'apliqu', 'adapt', 'vuelv', 'rehaz', 'rehac', 'rehag', 'repit', 'regener', 'resalt', 'subray', 'orden', 'reorden', 'acomod', 'aline', 'centr', 'muev', 'mov', 'agrand', 'achic', 'achiqu', 'aument',
  'disminu', 'uniformiz', 'personaliz', 'personalic', 'profundiz', 'complet', 'combin', 'junt', 'divid', 'separ', 'numer', 'export', 'vuelc', 'volc'];
const MAKE_STEMS = ['haz', 'hac', 'hag', 'pon', 'pas', 'dej', 'entreg', 'cre', 'gener', 'elabor', 'prepar', 'arm', 'disen', 'constru', 'escrib', 'redact', 'mand', 'envi', 'us', 'utiliz', 'utilic', 'saca', 'saqu', 'met',
  'coloc', 'coloqu', 'realiz', 'realic', 'produc', 'produzc', 'descarg', 'compart', 'guard', 'intent', 'reintent', 'prueb'];
const TELL_STEMS = ['explic', 'expliqu', 'resum', 'sintetiz', 'sintetic', 'cuent', 'describ', 'interpret', 'analiz', 'analic', 'evalu', 'opin', 'recomiend', 'recomend', 'sugier', 'suger', 'aconsej'];
const SHORT = {
  change: set('change changes modify fix improve translate shorten extend remove delete replace update rewrite redo turn convert correccion correcciones modificacion modificaciones edicion actualizacion ampliacion reduccion traduccion adaptacion conversion'),
  make: set('has hasme hasmelo haslo hasla dame damelo damela damelos damelas danos da das dar darme dale dales make create generate give put send write build use add retry try'),
  tells: set('dime dimelo decime dinos dices dirias lee leelo leela leeme leer leerlo tell explain summarize summarise describe analyze analyse'),
};
const VERB_END_RE = /^(?:(?:[aeiou]|y[ae]|u[ae]|g[ao])?[nrs]?|[aei]d[oa]s?|(?:a|ie|ye)ndo|(?:[aei]|ga)mos|[ai]ste|[aei]r[ai]as?)(?:me|te|se|nos)?(?:l[aeo]s?)?$/;
const INFINITIVE_RE = /[aei]r(?:me|te|se|nos)?(?:l[aeo]s?)?$/;
const CLITIC_RE = /(?:l[oae]s?|mel[oa]s?|sel[oa]s?|nosl[oa]s?)$/;
// «produce» orders something, «producción» is a thing.
const isVerb = (word, stems) => stems.some((stem) => word.startsWith(stem) && VERB_END_RE.test(word.slice(stem.length)));

// How it looks. A colour also comes as «rosadito», «azulada», «amarillento».
const COLOUR_RE = /^(?:azul|celest|turques|roj|rojiz|rosa|rosad|rosit|fucsi|magent|verd|verdos|amarill|naranj|anaranjad|morad|violet|lil|purpur|lavand|rozad|asul|marron|cafe|beig|crem|dorad|platead|gris|grisace|negr|blanc|vino|guind|granat|coral|salmon|menta|oliv|esmerald|aguamarin|indig|cian|neon|pastel|arcoiris|pink|red|blue|green|yellow|orange|purple|black|white|gray|grey|gold|silver|brown|teal|navy)(?:[oae]?s?|it[oa]s?|os[oa]s?|ad[oa]s?|ent[oa]s?|l[oa]s?|os|es)?$/;
const COLOUR_WORD_RE = /^colou?r(?:es|s)?$/;
const LOOK = set(`tono tonos tonalidad tonalidades matiz matices paleta fondo fondos letra letras fuente fuentes tipografia tipografias tamano tamanos grande grandes pequeno pequena pequenos pequenas chico chica gruesa grueso
  delgada delgado negrita negritas cursiva subrayado mayuscula mayusculas minuscula minusculas estilo estilos diseno disenos disenado disenada formato formatos plantilla tema temas aspecto apariencia look visual visuales visualmente
  elegante elegantes profesional profesionales profesionalmente moderno moderna modernos modernas minimalista minimalistas bonito bonita bonitos bonitas lindo linda lindos lindas bello bella hermoso hermosa atractivo atractiva
  atractivos atractivas llamativo llamativa llamativos creativo creativa creativos creativas formal formales informal serio seria sobrio sobria oscuro oscura oscuros oscuras claro clara claros claras brillante brillantes vivo vivos
  viva vivas intenso intensa degradado degradados colorido colorida coloridos coloridas vistoso vistosa impactante impactantes ejecutivo ejecutiva corporativo corporativa academico academica infantil infantiles juvenil limpio
  limpia ordenado ordenada organizado organizada premium avanzado avanzada calidad vertical horizontal margen margenes interlineado espaciado borde bordes sombra sombras decorado decorada adornos adorno detalles animado animada
  animaciones transiciones uniforme uniformes feo fea feos feas horrible cargado cargada saturado saturada dark light elegant professional modern minimal minimalist beautiful nice pretty colorful background font style design theme bold`);
// Things that are also colours: «una ppt del café», «una ppt de color café».
const COLOUR_THINGS = set('cafe vino naranja naranjas rosa rosas coral corales salmon menta oliva olivas crema cremas lila lilas violeta violetas guinda guindas granate esmeralda esmeraldas lavanda turquesa turquesas neon pastel pasteles');
// How long it is, how it is told and to whom.
const MANNER = set(`corto corta cortos cortas cortito cortita largo larga largos largas breve breves extenso extensa extensos extensas resumido resumida resumidos detallado detallada detallados simple simples sencillo sencilla
  sencillos facil faciles complejo compleja claro didactico didactica dinamico dinamica interactivo interactiva divertido divertida tecnico tecnica humano humana natural naturales amigable directo directa concreto concreta
  general generales editable editables profundo profunda mitad doble maximo minimo palabras parrafo parrafos texto textos contenido contenidos informacion info datos data ejemplos imagen imagenes foto fotos fotografias iconos graficos graficas ilustraciones dibujos logo
  shorter longer short long brief detailed simpler words text images pictures`);
const AUDIENCE = set(`ninos ninas nino adolescentes jovenes adultos estudiantes estudiante universitarios universitario primaria secundaria colegio principiantes expertos directivos gerentes gerencia clientes cliente inversionistas inversores
  docentes profesores profesor padres alumnos publico equipo jefe kids children students beginners experts executives`);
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
const QUESTION_RE = /^[¿\s]*(?:y\s+|pero\s+|oye\s+|hola\s+)*(?:que(?!\s+(?:(?:no|se|me|la|lo|las|los|le|todo|toda|solo)\s+){0,3}(?:sea|sean|tenga|tengan|quede|queden|vea|vean|este|esten|vaya|vayan|salga|salgan|lleve|lleven|diga|digan|incluya|haya|pueda|parezca|use|muestre)\b)|cual(?:es)?|cuant[oa]s?|como|cuando|donde|quien(?:es)?|por\s*que|de\s+que|en\s+que|para\s+que|what|which|how|why|who|when|where|is|are|does)\b/;
const REQUEST_RE = /\b(?:puedes|podrias|pudieras|podras|me\s+(?:l[oae]s?\s+)?(?:ayud|d|pas|mand|envi|hac|gener|cre|arm|prepar|pon|cambi|traduc|arregl|corrig|mejor|agreg|quit|conviert|regal)[ae]?s|quisiera|quiero|can\s+you|could\s+you|would\s+you|please)\b/;
// «cambia de tema», «cambia de modelo»: the chat, not the document.
const OF_THE_CHAT_RE = /\b(?:cambi\w+\s+de\s+(?:tema|idioma|conversacion|asunto|modelo|chat)|(?:nuevo|otro)\s+chat|mi\s+(?:cuenta|contrasena|suscripcion|plan|memoria|historial))\b/;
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
const INTO_RE = /\b(?:en|a|como|in|to|as|into)\s+(?:(?:un[oa]?|formato|archivo|documento|version|an?)\s+)*(pptx?|power\s*point|presentacion|diapositivas|word|docx?|excel|xlsx?|pdf|csv|presentation|spreadsheet|slides)\b/g;
const OF_A_DECK_RE = /\b(?:diapositivas?|diapos?|laminas?|slides?)\b/;
// «5 preguntas en word»: the words are asked for as a file.
const IN_A_FILE_RE = /\b(?:en|a|como|in|to|as)\s+(?:(?:un[oa]?|formato|archivo|documento|an?|\d+|dos|tres|cuatro|cinco|seis|ocho|diez)\s+){0,3}(?:pptx?|power\s*point|presentacion|diapositivas|laminas|paginas?|word|docx|excel|xlsx|pdf|csv|presentation|spreadsheet|slides|pages?)\b/;
// «dame la ppt otra vez»: as it is. «déjala como estaba», «vuelve a la versión anterior»: as it was.
const GIVES_RE = /\b(?:me\s+(?:l[oa]s?\s+)?(?:das|pasas|mandas|envias|compartes)|dame|damel[oa]|pasa(?:me|mel[oa])|manda(?:me|mel[oa])|envia(?:me|mel[oa])|entrega(?:me|mel[oa])|comparte(?:me|mel[oa])?|descarg\w+|quiero|necesito|give\s+me|send\s+me)\b/;
const AS_IT_WAS_RE = /\b(?:como\s+(?:estaba|era)n?|(?:version|la|el|al)\s+(?:anterior|original|previa|de\s+antes)|(?:primera|antigua|previous|original|earlier)\s+version|deshaz\w*|deshacer|reviert\w*|revertir|undo|revert)\b/;
const NOT_THERE_RE = /\bno\s+(?:(?:me|lo|la|se|puedo)\s+)*(?:veo|ver|aparece|llego|llega|encuentro|sale|salio|descarga|descargar\w*)\b/;
const COMPLAINT_RE = /\b(?:no\s+(?:me\s+)?(?:gust|convenc|sirv|era|es|esta|quer|ped|qued|entend)\w*|(?:esta|quedo|sali[oo])\s+(?:mal|fe[oa]|horrible|incompleto|incompleta)|muy\s+fe[oa]|falt\w+|te\s+(?:equivoc|olvid)\w+|incorrect\w+|eso\s+no|asi\s+no)\b/;

const isNumber = (word) => /^\d+$/.test(word) || NUMBERS.has(word);
const isLook = (word) => LOOK.has(word) || COLOUR_RE.test(word);
const isManner = (word) => MANNER.has(word) || AUDIENCE.has(word) || LANGUAGES.has(word) || isNumber(word);

/** What a word is by itself. */
function kindOf(word) {
  if (TOLD.has(word)) return 'told';
  if (WORDS_NOUN.has(word)) return 'words';
  if (SHORT.tells.has(word) || isVerb(word, TELL_STEMS)) return 'tells';
  if (FILE.has(word)) return 'file';
  if (WORK.has(word)) return 'work';
  if (PART.has(word)) return 'part';
  if (isLook(word)) return 'look';
  if (isNumber(word)) return 'number';
  if (isManner(word)) return 'manner';
  if (COLOUR_WORD_RE.test(word)) return 'colour';
  if (ANSWERS.has(word)) return 'answer';
  if (COURTESY.has(word) || GRAMMAR.has(word)) return 'filler';
  if (SHORT.change.has(word) || isVerb(word, CHANGE_STEMS)) return 'change';
  if (SHORT.make.has(word) || isVerb(word, MAKE_STEMS)) return 'make';
  return word.length > 2 ? 'own' : 'filler';
}
const isOrder = (kind) => kind === 'change' || kind === 'make' || kind === 'tells' || kind === 'told';

/** The words of a message, without what it quotes: a title in quotes is content. */
function wordsIn(prompt) {
  const text = fold(meantWords(String(prompt || '').slice(0, LONGEST_READ)));
  const quoted = /["“«]([^"”»]{2,})["”»]/.test(text);
  const words = [];
  const paused = []; // whether a sign comes before each one
  let sign = false;
  for (const [part] of text.replace(/["“«][^"”»]*["”»]/g, ' " ').replace(/\bcalidad total\b/g, 'calidadtotal').matchAll(/[a-z]+|\d+|[^a-z\d\s]/g)) {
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
function kindsOf(words, paused) {
  const kinds = words.map(kindOf);
  const isOf = (at) => OF.has(words[at]) || OPENS.has(words[at]);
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
    while (end < words.length && !(paused[end] && end > start) && !ENDS.has(words[end]) && !isOf(end) && !(/^(?:[yeou]|and|or)$/.test(words[end]) && orders(end + 1))) end += 1;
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

/**
 * What it asks for one more of: a 'document' («una ppt», «otro informe», «ppt
 * de ventas»), 'other' («una imagen», «un logo»), 'like' what is there («ahora
 * una de marketing») or null, and where it is said. `into`: only as what
 * something has to become («ponlo en un excel»).
 */
function oneMore(words, kinds) {
  const changes = kinds.indexOf('change'); // «agrega una tabla» changes what is there
  const upTo = changes < 0 ? words.length : changes;
  let more = null;
  let into = false;
  let where = words.length;
  for (let at = 0; at < upTo; at += 1) {
    if (kinds[at] === 'file' && FORMATS[words[at]] && !THE.has(words[at - 1]) && !/^(?:al?|del?|en|to|in|of|mism[oa]s?|cada)$/.test(words[at - 1] || '')
      && (kinds[at + 1] === 'own' || ((OF.has(words[at + 1]) || OPENS.has(words[at + 1])) && kinds.slice(at + 2, at + 6).includes('own')))) return { more: 'document', into: false, at };
    if (!ONE_MORE.has(words[at]) && !(/^an?$/.test(words[at]) && [words[at - 1], words[at - 2]].some((word) => /^(?:make|create|give|write|build|generate|need|want)$/.test(word)))) continue;
    let name = at + 1;
    if (OF.has(words[name]) || OPENS.has(words[name])) {
      // «una de las etapas» is one of them.
      if (at === 0 || kinds[at - 1] === 'make' || (kinds[at - 1] === 'filler' && !isPlaced(words[at - 1]) && !/^l[oa]s$/.test(words[name + 1] || ''))) more ||= 'like';
      continue;
    }
    while (BETWEEN.has(words[name]) && name + 1 < words.length) name += 1;
    if (name >= words.length) continue;
    if (kinds[name] === 'file' || kinds[name] === 'work') {
      into = Boolean(FORMATS[words[name]]) && /^(?:en|al?|como|in|to|as|into)$/.test(words[at - 1] || '');
      more = 'document';
      where = name;
      if (!into) break;
    } else if (more !== 'document' && !['filler', 'answer', 'part', 'look', 'colour'].includes(kinds[name])) more = 'other';
  }
  return { more, into, at: where };
}

/** 'yes', 'no', or null when the message says anything else: «sí, por favor», «dale», «mejor no», «así está bien». */
function yesOrNo(prompt) {
  const { text, words } = wordsIn(prompt);
  if (!words.length || words.length > 8 || !words.every((word) => ANSWERS.has(word) || COURTESY.has(word) || WITH_AN_ANSWER.has(word))) return null;
  if (NO_RE.test(text)) return 'no';
  // «ok, gracias» closes the matter; «sí, gracias» accepts.
  return YES_RE.test(/\b(?:gracias|thanks)\b/.test(text) ? text.replace(/\b(?:ok|okay|vale|listo|perfecto|bueno|bien|genial|excelente|ya|eso|entendido)\b/g, ' ') : text) ? 'yes' : null;
}

/**
 * @param {string} prompt
 * @param {{ latest?: boolean, files?: Array<{ name: string, format: string }> }} [document]  latest: it came with the last answer of the chat
 * @returns {{ want: 'change'|'new'|'same'|'words'|null, sure: boolean, about: boolean, another: boolean, from: boolean, looks: boolean, makes: boolean, before: boolean, lacks: 'colour'|null,
 *   own: string[], called: string[], quoted: boolean, formats: string[], into: string[], of: string|null }}
 *   want   'same': the file as it is or as it was; null when the words do not say it
 *   sure   false: whoever has the conversation should read it
 *   about  whether anything in the message may be about the document
 *   another whether it orders one more document: «una ppt»
 *   from   whether that one is made of what is there: «haz un resumen en word»
 *   looks  whether how it looks is all that it says
 *   makes  whether it orders to make something and to change nothing: «genera el pdf»
 *   before whether it is about how it was before a change
 *   lacks  what it leaves out and has to be asked
 *   own    what it brings of its own: a topic, a name, a fact; `called`, the words of it that name one of the files
 *   formats the formats it names, and of those `into` the ones it has to become
 *   of     the format of the document whose parts it names: «la diapositiva 3»
 */
function readDocumentRequest(prompt, { latest = true, files = [] } = {}) {
  const { text, quoted, words, paused } = wordsIn(prompt);
  const nothing = { want: null, sure: true, about: false, another: false, from: false, looks: false, makes: false, before: false, lacks: null, own: [], called: [], quoted, formats: [], into: [], of: null };
  if (!words.length || OF_THE_CHAT_RE.test(text) || words.every((word) => COURTESY.has(word))) return nothing;

  const kinds = kindsOf(words, paused);
  const has = Object.fromEntries(kinds.map((kind) => [kind, true]));
  // «cámbialo», «ponle»: the first word that points at something.
  const points = kinds.findIndex((kind, at) => isOrder(kind) && kind !== 'told' && words[at].length > 4 && CLITIC_RE.test(words[at]));
  has.it = points >= 0;
  has.to = kinds.some((kind, at) => (kind === 'change' || kind === 'make') && words[at].length > 4 && /les?$/.test(words[at]) && CLITIC_RE.test(words[at]));
  const formats = [...new Set(words.filter((_, at) => kinds[at] === 'file').map((word) => FORMATS[word]).filter(Boolean))];
  let own = words.filter((_, at) => kinds[at] === 'own');
  let { more, into: becomes, at: ordered } = oneMore(words, kinds);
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
  const looks = Boolean(has.look && !has.manner && !has.number && !has.part && !quoted && !own.length);
  const lacks = has.colour && !has.look && !own.length && !quoted ? 'colour' : null;
  const before = AS_IT_WAS_RE.test(text);
  const into = [...text.matchAll(INTO_RE)].map(([, name]) => FORMATS[name.replace(/\s+/g, '')]).filter(Boolean);
  const of = OF_A_DECK_RE.test(text) ? 'pptx' : null;
  const makes = Boolean(has.make && !has.change);
  const answer = (want, sure) => ({ ...nothing, want, sure, about: true, another: more === 'document', looks, makes, before, lacks, own, called, formats, into, of });
  const named = has.file || has.work || has.part;
  const how = has.look || has.manner || (has.number && named);
  const complains = COMPLAINT_RE.test(text);
  if (/\b(?:gracias|thanks|thank)\b/.test(text) && !how && !own.length && !complains && !has.it && !has.change && !has.make && !named) return nothing;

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
    if (formats.length && IN_A_FILE_RE.test(text)) return { ...answer('new', !own.length && !quoted), from: true };
    return answer('words', !IN_A_FILE_RE.test(text) && !(has.words && has.it));
  }

  if (!own.length && !quoted) {
    // «ponle un logo» is for the document, «hazme un logo» is not, and «una imagen de portada» can be.
    if (more === 'other') return has.to ? answer('change', latest) : named || has.it ? answer(null, false) : nothing;
    if (before) return answer(how ? 'change' : 'same', true);
    // «pásame la ppt otra vez». «pásame el word» of a presentation is another format of it.
    if (has.file && !how && !has.change && more !== 'document' && !has.part && !complains && GIVES_RE.test(text)
      && !formats.some((format) => !files.some((file) => file.format === format))) return answer('same', latest);
    // «cámbiale el color»: to which one?
    if (lacks) return answer(has.change || has.make ? 'change' : null, false);
    if (more === 'document' && !how) return answer(null, false); // «dame una ppt»
    // «dame una ppt en color rosado»: with no topic, it can only be that of the one that is there.
    if (how || formats.length || (has.change && (has.it || named)) || (has.make && has.part)) return answer('change', latest && !complains);
    // «sí», «otra vez», «eso no», «hazlo» are read with what was said before.
    return answer(null, false);
  }
  if (more === 'document' && !(points >= 0 && points < ordered && /l[oa]s?$/.test(words[points])) && !/\b(?:l[ao]s?\s+mism[ao]s?|igual)\b/.test(text)) return answer('new', true);
  if (more === 'like' && !has.it) return answer('new', false);
  if (more === 'other' && !has.it && !named) return { ...nothing, own };
  // «cambia el título por Ventas», «le falta información de costos», «agrega una lámina de costos».
  if (has.it || complains || quoted || ((has.change || has.make || how) && (named || has.change))) return answer('change', false);
  return named || how || words.length <= 3 ? answer(null, false) : { ...nothing, own };
}

/** The other format in which a change of these documents wants them («ahora en word»), or null. */
function convertedFormat(request, documents = []) {
  return readDocumentRequest(request).formats.find((format) => !documents.some((file) => file.format === format)) || null;
}

module.exports = { readDocumentRequest, convertedFormat, yesOrNo };
