'use strict';

/**
 * What an answer cannot go without: a search, a file, a calculation, running
 * the code.
 *
 * The answer that comes without the tool is sent back, so this is read from what
 * the person ORDERS (orders-in-text), never from the words of what they ask,
 * tell, quote, forbid or bring as material: «¿qué es un PDF?», «no quiero un
 * Word», «la función del hígado» or a dossier that says «acta» need no tool.
 *
 * Pure and linear.
 */

const { askedIn, readOrders } = require('../orders-in-text');
const { asksForAFile } = require('../file-request');
const { declinesWebSearch } = require('../computer/web-search-directive');
const { splitPastedCode } = require('../pasted-code');

const plain = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const wordCount = (text) => (text.match(/[\p{L}\p{N}]+/gu) || []).length;
const numberCount = (text) => (text.match(/(?:^|[^\p{L}\p{N}])\d[\d.,]*/gu) || []).length;

// ─── A search ────────────────────────────────────────────────────────────

const SEARCHES_RE = /^(?:busc|busq|investig|recopil|rastre|averigu|indag|google|search|research|look|find)/;
// «busca errores en mi texto», «busca en mis archivos».
const AT_HAND_RE = /\b(?:maneras?|formas?|ideas?|nombres?|frases?|pasajes? (?:bonit|biblic|cort)\w*|versos?|versiculos?|salmos?|lemas?|eslogan(?:es)?|chistes?|adivinanzas?|refran(?:es)?|antonimos?|metaforas?|consejos?|excusas?|rimas?|mis?|my|adjunt\w*|archivos?|documentos?|texto|parrafos?|codigo|code|error(?:es)?|bugs?|faltas?|sinonimos?|palabras?|proyecto|repo\w*|chat|conversacion|errors?|files?)\b/;
const THE_WEB_RE = /\b(?:internet|web|online|en linea|google)\b/;
const GIVES_RE = /^(?:d(?:a|e|en|ar)(?:me|nos|le)?$|deme|haz|hag|hacer|cre[ae]|gener|elabor|prepar|redact|escrib|entreg|inclu|agreg|anad|anex|cit[ae]|respald|sustent|arm[ae]|desarroll|propor|pon|reun|consegu|consig|trae|traig|mostr|muestr|list|enumer|quiero|quisiera|necesito|give|make|create|write|include|add|cite|list|provide|want|need)/;
// Only somewhere else: never in what the person wrote.
const OUT_THERE_RE = /\b(?:doi|papers?|articulos? (?:cientific|academic|indexad|original|arbitrad|de (?:investigacion|revista))\w*|(?:estudios?|investigaciones|evidencia|publicaciones|datos|noticias) (?:recientes?|actual(?:es|izad[oa]s?)|cientific\w*|publicad\w*|empiric\w*)|estado del arte|revision (?:sistematica|bibliografica|de (?:la )?literatura)|metaanalisis|scielo|redalyc|dialnet|openalex|crossref|pubmed|semantic scholar|doaj|scopus|web of science|(?:estudio|investigacion) de mercado|benchmark(?:ing)?|(?:fuentes|sources) (?:oficiales|externas|confiables|recientes|actuales|official|external|reliable|recent))\b/;
const SOURCES = '(?:fuentes?|referencias?|bibliografia|citas|enlaces?|links?|literatura|(?<!\\bopen[ -])sources?|references|citations?)';
const SOURCES_RE = new RegExp(`\\b${SOURCES}\\b`);
// «un párrafo sobre la importancia de las fuentes primarias»: they are what it is about.
const ABOUT_SOURCES_RE = new RegExp(`\\b(?:sobre|acerca de|about) (?:(?!con |y |e |citando |with |and )\\w+ ){0,6}${SOURCES}\\b`);
// «cita las siguientes fuentes», «compara estas referencias»: they are in the message.
const THEIR_SOURCES_RE = /\b(?:est[ao]s|es[ao]s|dich[ao]s|siguientes?|anteriores?|mis|the following|these|those|my) (?:\w+ )?(?:fuentes?|referencias?|citas|enlaces?|links?|articulos?|papers?|estudios?|sources?|references)\b|\b(?:fuentes?|referencias?|articulos?|papers?|estudios?|sources?|references) (?:siguientes?|anteriores?|adjunt\w*|below|above|attached)\b/;
const ABOUT_WORDS_RE = /^[\s¿¡]*(?:y |entonces )?(?:que (?:es|son|significa)|como|para que|por que|cual es la diferencia|what (?:is|are|does)|how|why)\b/;

// «title, abstract, methods and references»: a part of what is made, as the others.
const A_SECTION_RE = /\b(?:abstract|methods?|metodos|metodologia|introduccion|introduction|resultados?|results?|discusion|discussion|conclusion(?:es)?|conclusions?|desarrollo)\b.{0,60}\b(?:referencias?|bibliografia|references|citas|citations?)\b(?! (?:reales|verificables|verificadas|actualizadas|recientes|con (?:doi|enlaces?)|with (?:doi|links?)|real))/;
const ONE_LINK_RE = /\b(?:el|mi|la|un|the|my|a) (?:link|enlace|cita|referencia|fuente)\b/;

// What changes with time, and when it is asked for: «¿cuánto cuesta hoy el dólar?», «hay paro mañana en Bogotá?».
const WHEN_RE = /\b(?:hoy|ahora|actual(?:es|mente)?|en la actualidad|en este momento|a esta hora|manana|esta (?:semana|noche|tarde|temporada)|este (?:mes|ano|fin de semana)|(?:ano|mes|semana) (?:que|q) viene|en (?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)|(?:proxim|entrante)\w*|today|tonight|tomorrow|now|current(?:ly)?|latest|this (?:week|weekend|month|year|season)|next (?:week|month|year))\b/;
const CHANGES_RE = /\b(?:precios?|valor|cuestan?|cuanto (?:estan?|valen?|salen?|quedo|cobran)|a (?:cuanto|como) estan?|cotiza\w*|dolar(?:es)?|euros?|bitcoin|inflacion|(?:salario|sueldo) minimo|noticias?|clima|temperatura|pronostico|llueve|llovera|va a llover|paros?|huelgas?|bloqueos?|caid[oa]|presidente|president|ministr[oa]|alcaldes?|alcaldesa|gobernador\w*|entrenador\w*|ceo|partidos?|marcador|gano|ganaron|campeon\w*|(?:que|lo que) (?:paso|ocurrio|sucedio)|tendencias?|virales|pegando|what happened|trending|prices?|pricing|costs?|exchange rate|weather|forecast|news|strikes?|scores?|won|temblor(?:es)?|sismos?|earthquakes?|trafico|traffic|cartelera|peliculas?|estrenos?|movies?|showtimes?|horarios?|abiert[oa]s?|abren?|cierran?|atienden?|open|closed|playing|jueg(?:a|an|o)|sorteos?|loterias?|tinka|chance|melate|baloto|quiniela|eventos?|conciertos?|events?|concerts?|vuelos?|flights?|pasajes?|gasolina|contingencia|cobran|uf|uit|uvr)\b/;
// «¿quién ganó ayer?», «temblor anoche»: what happened, and only just.
const JUST_NOW_RE = /\b(?:ayer|anoche|anteayer|la semana pasada|el fin de semana|yesterday|last (?:night|week|weekend))\b/;
const HAPPENED_RE = /\b(?:gano|ganaron|perdio|quedo|quedaron|jugo|jugaron|partidos?|marcador|resultados?|temblor|temblo|sismo|sorteo|loteria|cerro|won|lost|scores?|game|match|earthquake)\b/;
// Known only by looking, whenever it is asked.
const TO_LOOK_AT_RE = /\b(?:tipo de cambio|exchange rate|(?:a (?:cuanto|como)|cuanto) esta el (?:dolar|euro|oro|cobre|bitcoin)|(?:que|como esta el) (?:clima|tiempo) (?:hace|hara|en)|pronostico del tiempo|weather (?:in|for|(?:gonna |going to )?be)|(?:farmacias?|notarias?) (?:esta |estan )?de turno|convocatorias abiertas|(?:ya|han) (?:salio|salieron|salido|publicaron|publicado|abrieron) (?:ya )?(?:el|la|los|las)|que noticias hay|el ultimo (?:iphone|modelo|precio)|latest (?:news|version)|como esta el (?:dolar|euro|oro|bitcoin)|(?:a (?:cuanto|como)|cuanto|como) esta (?:la |el )?(?:uf|uit|uvr|utm|gasolina|libra|peso|real|yen|plata|petroleo)|(?:cotizacion|precio) (?:del? )?(?:dolar|euro|oro|cobre|petroleo|bitcoin)|pico y placa|hoy no circula|contingencia (?:ambiental|atmosferica)|cartelera|(?:informe|reporte|estado) del? (?:clima|tiempo|trafico|transito)|(?:traffic|weather) report|tabla de posiciones|standings|(?:nba|nfl|mlb|nhl|premier league|liga 1|laliga|champions(?: league)?) (?:scores?|results?|resultados?|games?)|numero ganador|tasas? de interes (?:vigentes?|actual(?:es)?|del? banco central)|horarios? (?:de atencion )?(?:del?|de la) (?:banco|reniec|sunat|metro|tren|correo|consulado|municipalidad|clinica|hospital|biblioteca|museo|aeropuerto|registro civil|supermercado|mall|centro comercial)|(?:como|cuanto) qued(?:o|aron) (?:el (?:partido|juego|clasico)|la final|peru|la seleccion)|(?:cuando|a que hora|contra quien|donde) (?:juegan?|es el partido|empieza el partido)|(?:when|what time) (?:is|does|do) (?:the )?(?:super bowl|game|match|final|\w+ play)|(?:lista de )?convocados (?:de|a) la seleccion|planilla de la seleccion|vuelos? (?:mas )?baratos?|cheap flights?|plan(?:es)? de (?:internet|datos|celular)(?: \w+){0,3} (?:barat\w+|para casa|ilimitad\w+|en)|(?:quien(?:es)? (?:es|son)|who(?:'s| is)) (?:el |la |the )?(?:actual |current |nuev[oa] |new )?(?:presidente|presidenta|president|primer ministro|prime minister|alcalde|alcaldesa|mayor|gobernador|governor|ministr[oa]|papa|pope|ceo|(?:director|gerente) tecnico|entrenador|coach)(?: actual)?(?= (?:de|del|of)\b| (?!de|en|of|in)|$))\b/;
// Of what happened long ago nobody has to look: «¿quién ganó el mundial de 1986?».
// «¿a cuánto está el dólar hoy comparado con 2020?»: today is asked for too. Not «un día como hoy en 1980».
const RIGHT_NOW_RE = /\b(?:hoy|ahora|actual(?:es|mente)?|en la actualidad|en este momento|today|right now|now|current(?:ly)?)\b/;
const LONG_AGO_RE = /\b(?:1\d{3}|200\d|201\d|202[0-3])\b|\bsiglo\b|\bprimer (?:presidente|alcalde|gobernador)\b|\bfirst (?:president|mayor)\b/;
// «un hotelito en Chiquinquirá para dos noches», «vuelos de Lima a Cusco»: what there is, and free, is looked up.
const A_STAY_RE = /^\S+ (?:(?:un|una|unos|unas|el|la|los|las|a|an|the|algun|alguna|buen|buena|some|me) ){0,3}(?:hotel\w*|hostal\w*|hospedaje|alojamiento|airbnb|vuelos?|pasajes? (?:a|de|para)|flights?|hostels?)\b/;
const LOOKS_THERE_RE = /\b(?:mir[ae]\w*|fij[ae]te|revis[ae]\w*|consult[ae]\w*|chequ?e\w*|verifi\w+|comprueb\w+|check|look|see) (?:\w+ ){0,3}(?:en|por|on|in) (?:internet|la web|google|the web|line)\b/;
const WANTS_RE = /^(?:quier|quisier|necesit|dese|want|need)/;
const TO_KNOW_RE = /^\S+ (?:(?:to|que me) )?(?:saber|conocer|averiguar|enterarme|digas|cuentes|informacion|noticias?|datos|know|find out|information)\b/;
const LOOKS_UP_RE = /^(?:consult|compar|recomiend|recomend|suger|sugier|recommend|suggest|check)/;
const TELLS_ME_RE = /^(?:d(?:i|ime|inos|ices|igame|igas|a|ame|anos|as|eme)|cuent|inform|muestr|enter|tell|give|show|quiero|necesito|want|need)/;

/** Whether nobody knows it without looking today. */
const isOfToday = (said) => (!LONG_AGO_RE.test(said) || RIGHT_NOW_RE.test(said.replace(/\bcomo hoy\b/g, ' '))) && (TO_LOOK_AT_RE.test(said) || (WHEN_RE.test(said) && CHANGES_RE.test(said)) || (JUST_NOW_RE.test(said) && HAPPENED_RE.test(said)));
const ASKS_FIRST_RE = /^(?:y |oye |hola |pero )*(?:cuant[oa]s?|a (?:cuanto|como)|quien(?:es)?|cual(?:es)?|cuando|donde|que|a que hora|how much|who|what|when|where)\b/;
function asksForToday(raw, { orders, questions, askings }) {
  if (askings.some(isOfToday)) return true;
  if (orders.some(({ no, verb, said, wants }) => !no && ((TELLS_ME_RE.test(verb) && isOfToday(said)) || (wants && A_STAY_RE.test(said))))) return true;
  // «cuánto está el euro y pásame 350 euros a pesos»: asked and ordered at once, without a mark.
  if (orders.length && wordCount(raw) <= 40 && plain(raw).split(/[,.;:?!\n]| y | and /).some((part) => ASKS_FIRST_RE.test(part.trim()) && isOfToday(part))) return true;
  return !orders.length && !questions.length && isOfToday(askedIn(raw) || (wordCount(raw) <= 6 ? plain(raw) : '')); // «dólar hoy sunat», «hoy no circula»
}

const GOES_ON_RE = /^(?:y|and|what about|how about)\b/;
const ADDS_RE = /^(?:agreg|anad|inclu|add|include)/;
/**
 * «¿y mañana?», «¿y el dólar?», «agrega la temperatura de hoy»: whether that is
 * looked up depends on what the chat was about.
 */
function goesOnToToday(raw) {
  const { orders, questions } = readOrders(raw);
  if (orders.some(({ no, verb, said }) => !no && ADDS_RE.test(verb) && isOfToday(said) && !/^\S+ (?:que|that)\b/.test(said))) return true;
  const said = plain(raw).replace(/^\W+|(?<!\W)\W+$/g, '');
  return !orders.length && GOES_ON_RE.test(said) && wordCount(said) <= (questions.length ? 8 : 3) && (WHEN_RE.test(said) || CHANGES_RE.test(said));
}

/**
 * What a message asks to be told, without accents: its questions, what it says
 * to tell or to look for, or all of a short one that orders nothing («precio del
 * bitcoin ahora»). Not what it tells, nor the text it gives to be changed.
 */
function askedToKnow(raw) {
  const { orders, questions, askings } = readOrders(raw);
  if (!orders.length && !questions.length) return [askedIn(raw) || (wordCount(raw) <= 12 ? plain(raw) : '')].filter((said) => said && !asksForAFile(raw));
  const told = orders.filter(({ no, verb, said }) => !no && (WANTS_RE.test(verb) ? TO_KNOW_RE.test(said)
    : TELLS_ME_RE.test(verb) || SEARCHES_RE.test(verb) || LOOKS_UP_RE.test(verb)));
  return [...askings.filter((said) => !ABOUT_WORDS_RE.test(said)), ...told.map(({ said }) => said)];
}

function needsSearch(raw, read) {
  const { orders, questions } = read;
  if (declinesWebSearch(raw)) return false;
  if (asksForToday(raw, read)) return true;
  const text = plain(raw);
  const short = wordCount(text) < 45; // a longer one brings its material, and «cita la fuente» is about it
  if (wordCount(text) < 120 && LOOKS_THERE_RE.test(text)) return true; // «fíjate en internet, porque mi prima dice que lo cambiaron»
  const outside = (said) => !THEIR_SOURCES_RE.test(said) && (OUT_THERE_RE.test(said) || (short && SOURCES_RE.test(said) && !ABOUT_SOURCES_RE.test(said)));
  if (orders.some(({ no, verb, said, object }) => !no && (SEARCHES_RE.test(verb)
    ? THE_WEB_RE.test(said) || OUT_THERE_RE.test(said) || !AT_HAND_RE.test(object.join(' '))
    : GIVES_RE.test(verb) && outside(said)))) return true;
  if (questions.some((asked) => !ABOUT_WORDS_RE.test(asked) && OUT_THERE_RE.test(asked) && !THEIR_SOURCES_RE.test(asked))) return true;
  return !orders.length && !questions.length && short && outside(text) && !ONE_LINK_RE.test(text) && !A_SECTION_RE.test(text); // «10 artículos científicos sobre gestión»; not «para el link de la bio»
}

// ─── A file ──────────────────────────────────────────────────────────────

// ─── Code ────────────────────────────────────────────────────────────────

const WRITES_CODE_RE = /^(?:cre|haz|hag|hacer|gener|escrib|escrev|program|desarroll|implement|constru|codific|copi|clon|fusion|integr|refactor|reescrib|adapt|autom|comit|migr|build|write|make|create|develop|code|merge|copy)/;
const CHANGES_CODE_RE = /^(?:corr[ie]|correg|repar|arregl|depur|optimi|mejor|prueb|prob|teste|ejecut|cambi|modific|actualiz|agreg|anad|quit|elimin|revis|complet|termin|segui|sig|continu|sub|desplieg|despleg|public|fix|debug|repair|improve|optimize|test|run|change|update|add|remove|review|deploy|continue)/;
const CODE_RE = /\b(?:codigo(?! (?:qr|postal|civil|penal|procesal|tributario|laboral|sanitario|genetico|etico|morse|deontologico|de (?:verificacion|seguridad|acceso|descuento|barras|etica|conducta|vestimenta)))|code(?! of conduct)|codebase|software|sofware|scripts?|bugs?|backend|frontend|fullstack|github|repo(?:sitorio)?s?|openclaw|typescript|javascript|python|react|next\.?js|node\.?js|sql|html|css|web app|endpoints?|apis?|modul[eo]s?|unit tests?|e2e)\b/;
const NOT_CODE_SCRIPT_RE = /\bscripts? (?:de|para) (?:un |una |el |la |mi )?(?:video|youtube|tiktok|reel|podcast|obra|pelicula|corto|comercial|anuncio|ventas|llamada|radio)\b/;
const A_TEXT_RE = /^\S+ (?:(?:un|una|unos|unas|el|la|los|las|mi|este|esta|a|an|the|my|\d+|breve|corto|corta|short) )*(?:poemas?|cuentos?|ensayos?|parrafos?|cartas?|correos?|emails?|articulos?|discursos?|cancion(?:es)?|historias?|resumen(?:es)?|guion(?:es)?|posts?|publicacion(?:es)?|titulos?|eslogan(?:es)?|informes?|reportes?|tuits?|mensajes?|noticias?|biografias?|monografias?|poems?|stor(?:y|ies)|essays?|letters?|articles?|paragraphs?|speech(?:es)?|songs?|summar(?:y|ies))\b/;
const CODE_FILE_RE = /\b[\w-]{1,80}\.(?:[cm]?[jt]sx?|py|rb|rs|go|java|kt|swift|c|cpp|cs|php|sql|sh|html|css)\b/;
// «una función que ordene una lista»; not «la función del hígado» nor «un programa de radio».
const A_PROGRAM_RE = /^\S+ (?:\w+ ){0,3}(?:funcion|algoritmo|programa|clase|function|algorithm|program|class)\b(?! (?:de|del|para|social|of|for)\b)/;
// «dame código en Python», «necesito un script que…»; not «dame una explicación del código».
const GIVES_CODE_RE = /^(?:d[ae](?:me|nos)|quiero|quisiera|necesito|prepar\w*|arm[ae]\w*|pasa(?:me|nos)|muestra(?:me|nos)|give|want|need|show|prepare)$/;
const SOME_CODE_RE = /^(?:(?:un|una|el|la|otro|otra|a|an|the|some|me) )*(?:breve |simple |pequen[oa] |nuev[oa] )?(?:codigo(?! (?:qr|postal|civil|penal|de|del))|code|script|snippet|funcion|programa|algoritmo|clase|function|program|algorithm)\b/;
const BRINGS_CODE_RE = /`{3}|~{3}|`[^`\n]*[(){};=<>][^`\n]*`|\bhttps?:\/\/|\b[\w-]{1,80}\.(?:[cm]?[jt]sx?|py|rb|rs|go|java|kt|swift|c|cpp|cs|php|sql|sh|html|css)\b/i;

// «haz la cuenta con código», «saca con Python la media», «calculándola con Python»: code is how it is done, not what is asked for.
const WITH_CODE_RE = /\b(?:con|usando|en|mediante|with|using|in|com|em) (?:un |a |el |um |o )?(?:python|javascript|codigo|code|script|pandas|numpy)\b|\b(?:ejecutando|corriendo|running|executing)\b[^,]{0,20}\b(?:codigo|code|script|python)\b/;
const A_SUM_RE = /\b(?:cuentas?|calculos?|operacion(?:es)?|simulacion(?:es)?|medias?|moda|promedios?|total(?:es)?|sumas?|porcentajes?|cuotas?|intereses|tasa|varianza|desviacion|mediana|percentil(?:es)?|raiz|planilla|average|mean|sum|calculations?|simulations?)\b|\bcalcul(?:ando|andol[oa]s?)\b/;
const USES_RE = /^(?:us[ae]|utiliz|utilic|emple|use)/;
const A_PIECE_RE = /\b(?:funcion(?:es)?|programas?|scripts?|algoritmos?|clases?|apps?|webs?|functions?|programs?|algorithms?|class)\b/;
const byCode = ({ no, verb, said }, numbers) => !no
  && (WITH_CODE_RE.test(said) || (USES_RE.test(verb) && /^\w+ (?:python|javascript|codigo|code)\b/.test(said))) && !A_PIECE_RE.test(said.replace(WITH_CODE_RE, ' '))
  && (A_SUM_RE.test(said) || (/l[oa]s?$/.test(verb) && numbers >= 2) || (USES_RE.test(verb) && numbers >= 4 && !/\b(?:draw|dibuj\w*)\b/.test(said)));
// Bare or between fences.
const bringsCode = (raw) => /`{3}[\s\S]*?\S/.test(raw) || Boolean(splitPastedCode(raw).code);

const LOOKS_AT_IT_RE = /^(?:revis|review|inspect|audit|check|critic|coment|comment|le[ea]|mir[ae])/;
const THEY_RUN_IT_RE = /\b(?:i'?ll|i will|i can|i'm going to) (?:run|test|try) (?:it|this|them)\b|\b(?:yo|ya) (?:lo|la|los|las) (?:ejecuto|corro|pruebo|prob[eo])\b|\b(?:lo|la) (?:ejecuto|corro|pruebo) (?:yo|aca|aqui|en mi)\b|\b(?:code only|solo (?:el )?codigo)\b/;
const MARKUP_RE = /\b(?:html|css|svg|xml|markdown|regex|expresion regular)\b(?!.*\b(?:javascript|js|python|php)\b)/; // «el código HTML del botón»: to paste, with nothing to test
// «implementa mejoras en el backend»: software that is somewhere, and not in the message.
const SOFTWARE_THERE_RE = /\b(?:el|la|los|las|del|al|mis?|tus?|sus?|nuestr[oa]s?|est[ea]|the|my|our|your|this) (?:\w{1,20} ){0,2}(?:backend|frontend|software|sofware|apps?|aplicacion|plataforma|codebase|repo(?:sitorio)?|repository|servidor|server)\b/;
/** `code`: it orders some code to be written or changed. `tests`: and there will be something to test. `elsewhere`: what changes is not in the message. */
function worksOnCode(raw, { orders, questions }, { hasFiles }) {
  const text = plain(raw);
  const fenced = bringsCode(raw);
  const speaks = (said) => CODE_RE.test(said) && !NOT_CODE_SCRIPT_RE.test(said);
  if (!orders.length) {
    const named = !questions.length && speaks(text) && wordCount(text) < 45;
    return { code: named, tests: named };
  }
  const works = { code: false, tests: false };
  const numbers = numberCount(text);
  // «code only, I'll run it on my side», «don't run anything»: it is not tried here.
  const untried = THEY_RUN_IT_RE.test(text) || orders.some(({ no, verb }) => no && EXECUTES_RE.test(verb));
  for (const { no, verb, said, object } of orders) {
    if (no || byCode({ no, verb, said }, numbers)) continue;
    if (WRITES_CODE_RE.test(verb) || (GIVES_CODE_RE.test(verb) && SOME_CODE_RE.test(object.join(' ')))) {
      const about = !A_TEXT_RE.test(said);
      works.tests ||= about && !MARKUP_RE.test(said) && (fenced || speaks(said));
      works.code ||= about && (fenced || speaks(said) || A_PROGRAM_RE.test(said));
    }
    if (CHANGES_CODE_RE.test(verb) && (fenced || speaks(said) || CODE_FILE_RE.test(said))) {
      works.code = true;
      // With nothing to run, there is nothing to test: «corrige la función de Python», «revisa mi repositorio». And «corre main.py» only runs it.
      works.tests ||= !LOOKS_AT_IT_RE.test(verb) && !EXECUTES_RE.test(verb) && (fenced || hasFiles || BRINGS_CODE_RE.test(raw));
    }
  }
  if (untried) works.tests = false;
  works.elsewhere = works.code && !fenced && !hasFiles && !BRINGS_CODE_RE.test(raw) && orders.some(({ no, said }) => !no && SOFTWARE_THERE_RE.test(said));
  // «revisa esta función y no la reescribas»: nothing is to be written.
  const given = orders.filter(({ no }) => !no);
  if (works.code && given.some(({ verb }) => LOOKS_AT_IT_RE.test(verb)) && !given.some(({ verb }) => WRITES_CODE_RE.test(verb) || (CHANGES_CODE_RE.test(verb) && !LOOKS_AT_IT_RE.test(verb)))) works.reviews = true;
  return works;
}

// ─── A calculation ───────────────────────────────────────────────────────

const CALCULATES_RE = /^(?:calcul|comput|promedi|factoriz|cuantific|calculate|compute)/;
// «resuelve estas preguntas», «integra estos párrafos», «suma dos ejemplos»: a calculation only of something mathematical.
const MAY_CALCULATE_RE = /^(?:estim|resuelv|resolv|hall|integr|deriv|simplific|proyect|simul|sum[ae]|solve|estimate|simulate|integrate|derive|simplify)/;
const MATHS_RE = /\d\s*(?:[-+*\/×÷=^%]|x\s*\d)|\b\d*[a-z]\s*(?:\^\s*\d|[-+*\/=]\s*[\da-z]\b)|\b(?:ecuaci(?:on|ones)|inecuaci(?:on|ones)|integral(?:es)?|derivadas?|limites? (?:de|cuando)|matri(?:z|ces)|determinante|polinomios?|fracci(?:on|ones)|raiz|raices|area|volumen|perimetro|hipotenusa|expresion algebraica|equations?|fractions?|montecarlo|monte carlo|soles|pesos|dolares|euros|usd)\b/;
const RUNS_RE = /^(?:aplic|ejecut|corr[ea]|realiz|haz|hag|hacer|gener|obten|obteng|determin|evalu|analiz|analic|proces|compar|contrast|verific|inclu|agreg|anad|elabor|constru|run|apply|perform|determine|analy[sz]e|include)/;
// «salud integral», «factor determinante», «mediana empresa», «plan de contingencia»: everyday words.
const STATISTIC_RE = /\b(?:regresion|correlacion|covarianza|tablas? de contingencia|anova|manova|cronbach|spearman|pearson|(?:chi|ji)[ -]?(?:cuadrado|square)|t de student|t[ -]student|(?:prueba|test) (?:t|z|f|u)|[tzfu][ -]test|kolmogorov|smirnov|shapiro|levene|wilcoxon|mann[ -]whitney|kruskal|tukey|bonferroni|fisher|friedman|mcnemar|bartlett|varianza|desviacion (?:estandar|tipica)|percentil(?:es)?|cuartil(?:es)?|mediana(?! (?:empresa|edad|escala|estatura))|promedios?|derivada|(?:la|las|una|unas|estas?|dos|tres) integral(?:es)?|integral(?:es)? (?:de|del|entre|definida|indefinida|doble|triple|impropia|por)|determinante de|autovalores?|probabilidad(?:es)?|distribucion (?:estacionaria|normal|binomial|de poisson)|(?:pruebas?|tests?) de (?:hipotesis|normalidad|independencia|homogeneidad|fiabilidad|correlacion|significancia)|regression|correlation|variance|standard deviation|median)\b/;
const MEAN_RE = /\b(?:media|moda|promedio|total|suma|porcentajes?|cuota|interes(?:es)?|tasa|average|mean)\b/;
const BY_HAND_RE = /\bsin (?:usar |ejecutar |escribir )?(?:codigo|herramientas|python|programar|calculadora)\b|\ba mano\b|\bmentalmente\b|\bcon lapiz y papel\b|\bwithout (?:code|tools|python)\b|\bby hand\b/;
const byHand = (text) => BY_HAND_RE.test(text.replace(/\bno (?:\w+ )?(?:a mano|mentalmente)\b/g, ' ')); // «con Python, no a mano»
const DATA_FILE_RE = /\.(?:xlsx?|xlsm|ods|csv|tsv|sav|dta|parquet|sas7bdat)$|spreadsheet|ms-excel|text\/csv/i;
const READS_DATA_RE = /^(?:analiz|analic|proces|interpret|cruz|grafic|graf|limpi|tabul|resum|compar|cuent|cont|analy[sz]e|summari[sz]e|plot|clean)/;
// «1. ¿Qué es…? 2. ¿Qué…?», «2 párrafos y 3 citas», «el 12 de mayo de 1990», «la guía 3»: numbers, and not what is worked out.
const NOT_DATA_RE = /(?:^|\n|\s)\d{1,2}[.)]\s|\b\d+ (?:frases?|parrafos?|titulos?|ejemplos?|citas?|palabras?|preguntas?|ideas?|lineas?|laminas?|diapositivas?|puntos?|vinetas?|sinonimos?|antonimos?|conclusiones|recomendaciones|anexos?|fuentes|comentarios|tablas?|sentences?|paragraphs?|words?|questions?|bullets?)\b|\b\d{1,2} de (?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre)\b|\b(?:19|20)\d\d\b|\b(?:guia|clausula|capitulo|articulo|ley|area|piso|pagina|ejercicio|pregunta|unidad|tema|grado|apa|contrato|numero|n°) \d+/g;
const dataCount = (text) => numberCount(text.replace(NOT_DATA_RE, ' '));

function needsCalculation(raw, { orders, questions }, { fileMetadata }) {
  const text = plain(raw);
  if (byHand(text)) return false;
  const numbers = dataCount(text);
  const data = fileMetadata.some((file) => DATA_FILE_RE.test(`${file?.name || file?.originalName || file?.filename || ''}`) || DATA_FILE_RE.test(`${file?.mimeType || file?.type || ''}`));
  const names = (said) => STATISTIC_RE.test(said) || MEAN_RE.test(said);
  if (orders.some(({ no, verb, said }) => !no && (
    (CALCULATES_RE.test(verb) && (numbers >= 2 || names(said)))
    || (MAY_CALCULATE_RE.test(verb) && ((numbers >= 2 && MATHS_RE.test(text)) || STATISTIC_RE.test(said)))
    || (RUNS_RE.test(verb) && STATISTIC_RE.test(said))
    || (data && READS_DATA_RE.test(verb))))) return true;
  return questions.some((asked) => !ABOUT_WORDS_RE.test(asked) && names(asked) && numberCount(asked) >= 3);
}

// ─── Something to run ────────────────────────────────────────────────────

const WITH_IT = '(?:me|nos|lo|la|los|las|le|les|melo|mela)?';
const EXECUTES_RE = new RegExp(`^(?:ejecut(?:a|ar|es|e|en)|executa|executar|corr(?:e|er|as|an|a)|rod(?:e|a|ar)|lanz(?:a|ar)|lances|teste(?:a|ar|es)?|compil(?:a|ar|e|es)|run|execute|launch|test)${WITH_IT}$`);
const TRIES_RE = new RegExp(`^(?:prueb(?:a|es|e)|prob(?:ar|emos)|try|teste)${WITH_IT}$`);
const CONFIRMS_RE = /^(?:verific|verifiqu|comprueb|comprob|valid|confirm|demuestr|demostr|check|verify|confirm)/;
// «haz correr las pruebas», «dale run al código», «pasa los tests».
const PUTS_TO_RUN_RE = /^(?:haz(?:me|le)?|pon(?:er|lo|la)?|deja|echa(?:lo|la)?|dale|hagan?|make|let) (?:a |el |un )?(?:correr|ejecutar|run|play)\b/;
const PASSES_TESTS_RE = /^pas(?:a|ar|e|ale|ame)? (?:los|las|todos los|todas las) (?:tests?|pruebas)\b(?! (?:a|al|de|en|del (?!(?:proyecto|repo\w*|codigo|backend|frontend|modulo|paquete)\b))\b)/;
// Of a program: «las pruebas», «los tests del proyecto». «La prueba t», «el test de Levene» or «la prueba de embarazo» are not.
const TESTS_RE = new RegExp('(?:^\\w+|\\b(?:los?|las?|mis?|sus?|tus?|todos|todas|unos?|unas?|algun[oa]s|est[oa]s|es[oa]s|el|the|my|all|these|those|some|its|os|as|\\d+|dos|tres|cuatro|cinco|diez|two|three|five)) (?:(?:unit|integration|e2e|unitari[oa]s|basic[oa]s|simples|buenas?|otras?) )?'
  + '(?:tests?|testes|suites?|pruebas?|casos? de pruebas?|test suite)\\b(?=\\s*(?:$|[^\\w\\s]|(?:y|e|o|i|a|and|or|con|en|with|in|on|otra|de nuevo|again|antes|before|para|for|que|ahora|unitari\\w+|automatiz\\w+|de (?:integracion|regresion|verdad|codigo)|del (?:proyecto|repo\\w*|codigo|backend|frontend|modulo|script|programa|paquete)|(?:de (?:la|el|mi|este|esta|mis|tu)|d[aoe]s?t?[ae]?) (?:funcion|funcao|codigo|clase|classe|modulo|proyecto|projeto|app|repo\\w*|programa|script|rama)|of (?:the|my|this))\\b))');
const RUNNABLE_RE = /\b(?:codigo|code|scripts?|notebooks?|celdas?|comandos?|commands?|snippet|algoritmos?|(?:consultas?|queries|query) sql|funcion(?:es)?|funcao|functions?|programas?(?! (?:de|del|para|social)\b)|program)\b|\bselect\b.+\bfrom\b/;
const COMMAND_RE = /^\S+ (?:(?:el |the )?(?:comando |command )?)(?:sudo )?(?:npm|npx|pnpm|yarn|bun|node|deno|python3?|pip3?|pytest|jest|vitest|bash|sh|git|make|cargo|docker|curl|ls|cat|pwd|echo|php|composer|java|javac|gcc|dotnet|ruby|jupyter|psql|sqlite3)\b/;
const TEST_COMMAND_RE = /\b(?:(?:npm|yarn|pnpm|bun)(?: run)? test\w*|pytest|jest|vitest|cargo test|phpunit|rspec)\b/;
const RUN_FILE_RE = /\b[\w-]{1,80}\.(?:ipynb|sh|r|[cm]?[jt]sx?|py|rb|rs|go|java|kt|swift|c|cpp|cs|php|sql)\b/;
// «corre esto: print(2+2)»
// «y prueba con tres casos», «and test with an empty list»: what was just written.
const WITH_CASES_RE = /^\w+ (?:con|com|with) (?:\w+ ){0,3}(?:casos?|cases?|ejemplos?|exemplos?|examples?|datos|dados|data|valor\w*|values?|inputs?|entradas?|listas?|lists?|numeros|numbers)\b/;
const BRINGS_AFTER_RE = /(?:^|[\s¿¡])(?:ejecut|corr|run|execut|rod|prueb|prob|test|try)\w*\b[^:\n]{0,40}:\s*[^\s:][^\n]*[(=]/i;
// «prueba si esto funciona: …», «a ver si corre», «check if it works».
const IF_IT_WORKS_RE = /^\w+ (?:a ver )?(?:si|if|whether) (?:\w+ ){0,3}?(?:funcion|sirv|corr|compil|works?|runs?)/;
// «instala pandas y dime la versión»; not «instala WhatsApp en mi celular».
const INSTALLS_RE = /^instal\w* (?:(?:la|el|las|los|the) )?(?:(?:librerias?|paquetes?|modulos?|packages?|library|libraries|modules?)|pandas|numpy|scipy|sympy|matplotlib|seaborn|requests|scikit|sklearn|openpyxl|nltk|spacy|pillow|opencv|flask|django|fastapi|tensorflow|torch|pytorch|express|lodash|axios)\b(?!.*\b(?:en|on|in) (?:mi|my) )/;
// «simula 1000 lanzamientos de un dado»: only running it says what came out. Not «simula 3 preguntas de entrevista».
const SIMULATES_RE = /^simul\w* (?:\d[\d.,]*|cien|mil|miles de|(?:diez|cien) mil|un millon de|a (?:hundred|thousand)) (?:lanzamientos?|tiradas?|tiros?|volados?|monedas?|dados?|sorteos?|repeticiones|iteraciones|muestras|experimentos?|veces|trayectorias?|caminatas?|(?:coin |dice )?(?:rolls?|tosses|flips?|throws?|trials?|draws?|samples?|iterations?|times|runs?))\b/;
const SUMS_RE = /\b(?:calculos?|simulacion(?:es)?|montecarlo|monte carlo|optimizacion|modelo (?:estadistico|lineal|de regresion)|analisis (?:estadistico|factorial|de (?:varianza|regresion|correlacion|datos))|calculations?|simulations?)\b/;
const IT_RE = /^\w+ (?:est[eoa]s?|es[eoa]s?|this|it|that|these|those|them)\b/;

/**
 * What the person expressly orders to run, or null: its result can only come
 * from running it. «Escribe un script» does not, «y ejecútalo» does, and
 * «calcula la media» only with «con Python».
 * @param {string} [before] the answer that this message follows: «ejecútalo» is said of its code
 */
function ordersToRun(raw, { orders }, before = '') {
  const text = plain(raw);
  if (orders.some(({ no, verb }) => no && EXECUTES_RE.test(verb))) return null; // «no ejecutes nada»
  const given = orders.filter(({ no }) => !no);
  const brings = bringsCode(raw);
  const code = brings || CODE_RE.test(text) || CODE_FILE_RE.test(text) || BRINGS_AFTER_RE.test(raw) || /`{3}/.test(before)
    || given.some(({ verb, object, wants }) => (wants || WRITES_CODE_RE.test(verb)) && /\b(?:funcion(?:es)?|algoritmo|programa|functions?|webs?|apps?|aplicacion|pagina web|sitio web)\b/.test(object.join(' ')));
  const saysTests = given.some(({ said }) => TESTS_RE.test(said)) || /\b(?:def test_|assert\b|unittest\b|pytest\b)|\b(?:describe|it|test|expect)\(/.test(brings ? raw : '');
  const itself = (verb) => /(?:lo|la|los|las)$/.test(verb); // «pruébala», «ejecútalo»
  for (const { verb, said: words } of given) {
    if (PASSES_TESTS_RE.test(words)) return 'tests';
    const said = words.replace(PUTS_TO_RUN_RE, 'ejecuta');
    if (EXECUTES_RE.test(verb) || said !== words) {
      if (TESTS_RE.test(said) || TEST_COMMAND_RE.test(said)) return 'tests';
      if (SUMS_RE.test(said) || STATISTIC_RE.test(said)) return 'calculation';
      const it = itself(verb) || IT_RE.test(said);
      if (code && it && saysTests) return 'tests';
      if (/^test/.test(verb) && ((code && (it || WITH_CASES_RE.test(said))) || RUNNABLE_RE.test(said))) return 'tests';
      if (RUNNABLE_RE.test(said) || COMMAND_RE.test(said) || RUN_FILE_RE.test(said) || (code && it) || BRINGS_AFTER_RE.test(raw)) return 'code';
    }
    if (TRIES_RE.test(verb) && code && (itself(verb) || IT_RE.test(said) || WITH_CASES_RE.test(said) || RUNNABLE_RE.test(said) || IF_IT_WORKS_RE.test(said))) return 'tests';
    if (INSTALLS_RE.test(said)) return 'code';
    if (SIMULATES_RE.test(said) && !byHand(text)) return 'calculation';
    if (CONFIRMS_RE.test(verb) && /\b(?:con|mediante|with) (?:\w+ )?(?:pruebas|tests?)\b/.test(said) && code) return 'tests';
  }
  if (byHand(text)) return null;
  const numbers = numberCount(text);
  if (given.some((order) => byCode(order, numbers))) return 'calculation';
  const calculates = ({ verb, said }) => CALCULATES_RE.test(verb) || MAY_CALCULATE_RE.test(verb) || (USES_RE.test(verb) && /\b(?:calcul|comput|estim|resolver|hallar|solve)/.test(said));
  return given.some((order) => (calculates(order) || CONFIRMS_RE.test(order.verb)) && (WITH_CODE_RE.test(order.said)
    || (USES_RE.test(order.verb) && /\b(?:python|codigo|code|javascript|pandas|numpy)\b/.test(order.said)))) ? 'calculation' : null;
}

/**
 * @param {string} goal the person's message
 * @returns {{ search: boolean, today: boolean, file: boolean, calculation: boolean, code: boolean, tests: boolean, run: null|'tests'|'code'|'calculation', works: boolean, own: string }}
 *   `today`: it asks for what nobody knows without looking today. `run`: what
 *   it orders to run (`before` is the answer it follows); `calculation` and
 *   `tests`, what is worth checking even when nobody said it. `works`: it orders something to be made
 *   or changed, or only names it («1000 agentes para el backend»): not a
 *   question, nor «explícame». `own`: the person's words, without what they
 *   quote or paste.
 */
function readNeeds(goal, { hasFiles = false, fileMetadata = [], before = '' } = {}) {
  const raw = String(goal || '');
  const read = readOrders(raw);
  const { orders, questions } = read;
  return {
    search: needsSearch(raw, read),
    today: asksForToday(raw, read),
    file: asksForAFile(raw),
    calculation: needsCalculation(raw, read, { fileMetadata: Array.isArray(fileMetadata) ? fileMetadata : [] }),
    ...worksOnCode(raw, read, { hasFiles }),
    run: ordersToRun(raw, read, before),
    works: orders.some(({ no }) => !no)
      ? orders.some(({ no, verb }) => !no && (WRITES_CODE_RE.test(verb) || CHANGES_CODE_RE.test(verb)))
      : !questions.length,
    own: plain(read.text || raw),
  };
}

/** «ejecuta este código», «corre las pruebas»: only the loop has where to run them. */
const ordersARun = (goal, before = '') => ordersToRun(String(goal || ''), readOrders(String(goal || '')), before);

/** The tools that a message needs to run what it asks for: a cap on the tools of the turn never leaves them out. */
function toolsToRun(goal, about = {}) {
  const { run, calculation, tests } = readNeeds(goal, about);
  return [
    ...(run || calculation ? ['python_exec'] : []),
    ...(run ? ['bash_exec', 'run_javascript'] : []),
    ...(run === 'tests' || tests ? ['run_tests'] : []),
  ];
}

module.exports = { readNeeds, askedToKnow, goesOnToToday, ordersARun, toolsToRun };
