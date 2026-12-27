'use strict';

/**
 * Whether a message is about software to build or to change, read from its
 * ORDERS (orders-in-text): «crea una app» builds one, «hazme un plan de
 * negocio para una app» does not, and «Prueba de análisis», «la función del
 * peso» or «la aplicación de la ley» have nothing to do with code.
 *
 * Pure: the page and the server read the same file.
 */

const { readOrders, withoutFences } = require('../orders-in-text');

function normalize(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const OFFICE_FORMAT_RE = /\b(word|docx|pdf|excel|xlsx|pptx?|powerpoint|power\s*point)\b/;
const DOCUMENT_NOUN_RE = /\b(informe|ensayo|reporte|tesis|monografia|brochure|folleto|propuesta|contrato|manual|documento|presentacion|diapositivas?|copy)\b/;
const DIAGRAM_RE = /\b(diagrama|mermaid|organigrama|grafico|grafica|chart|uml|swot|foda|mapa mental)\b/;
const COPY_OR_DATA_RE = /\b(datos de ventas|copy de ventas|analisis de ventas|tabla de ventas|cifras de ventas|copy\b.{0,40}\bbrochure|copy\b.{0,40}\bfolleto)\b/;
const CREATE_RE = /\b(crea(?:r|me)?|haz(?:me)?|genera(?:r|me)?|desarrolla(?:r|me)?|programa(?:r|me)?|construye(?:r|me)?|implementa(?:r|me)?|disena(?:r|me)?|maqueta(?:r|me)?|arma(?:r|me)?|build|make|develop|quiero|necesito)\b/;
const STACK_DELIVERABLE_RE = /\b(app web|web app|sitio web|pagina web|landing|e-?commerce|tienda online)\b/;
const STACK_HINT_RE = /\b(next\.?js|react|tailwind|html|css|javascript|typescript|vite)\b/;

// ─── What is built ───────────────────────────────────────────────────────

const WITH_PRONOUN = '(?:me|nos|te|le|les|lo|la|los|las|melo|mela|noslo)?';
const MAKES = new RegExp(`^(?:cre(?:a|ar|es|e|en|emos)|ha(?:z|ga|gas|gan|cer|gamos)|gener(?:a|ar|es|e|en)|desarroll(?:a|ar|es|e|en)|program(?:a|ar|es|e|en)|codifi(?:ca|car|que|ques)|constru(?:ye|ya|yas|yan|ir)|implement(?:a|ar|es|e|en)|disen(?:a|ar|es|e|en)|maquet(?:a|ar|es|e)|arm(?:a|ar|es|e)|mont(?:a|ar|es|e)|tener|quiero|quisiera|necesito|deseo|gustaria|requiero|ocupo|build|make|create|develop|program|code|implement|design|want|need|like)${WITH_PRONOUN}$`);
const WANTS = /^(?:tener|quiero|quisiera|necesito|deseo|gustaria|requiero|ocupo|want|need|like)$/;

// A product is software by itself.
const PRODUCT_RE = /\b(?:sitios? web|paginas? web|websites?|webpages?|landings?(?: pages?)?|web apps?|(?:mini)?apps?|aplicacion(?:es)? (?:web|movil(?:es)?|de escritorio|android|ios)|e-?commerce|tiendas? (?:online|virtual(?:es)?|en linea)|saas|software|sofware|chatbots?|bots?|plugins?|apis?(?![ _-]?keys?\b)|backend|frontend|microservicios?|crud|(?:plataforma|portal|sistema|panel|interfaz|proyecto) web|online (?:store|shop)|mobile app)\b/;
// «una web», «mi primera web»; «una búsqueda web» and «tráfico web» are not one.
const WEB_RE = /^(?:(?:un|una|la|mi|tu|su|nuestra|esta|otra|a|the|my|our)\s+)?(?:(?:nueva|pequena|gran|buena|bonita|linda|moderna|simple|sencilla|completa|profesional|mini|primera|propia|elegante|minimalista|increible|hermosa|mejor|rapida|espectacular|new|simple|small|modern)\s+)*webs?\b/;
// «una aplicación de notas» yes; «una aplicación de la derivada», «práctica», no.
const APPLICATION_RE = /aplicacion(?:es)?\b(?!\s+(?:practicas?|clinicas?|reales|real|concretas?|del|de\s+(?:la|las|los|el|esta|este|estos|estas|dich[oa]s?|un|una)|al?|en\s+(?:la|el|las|los))\b)/;
// «una página de ventas»; «una página de resumen» is a length.
const PAGE_RE = /\bpaginas?\s+(?:de|para)\s+(?!(?:resumen|texto|word|introduccion|conclusion(?:es)?|ensayo|diario|cuaderno|libro|apuntes|contenido|teoria|ejercicios|portada|informe|tarea|notas|largo|extension|facebook|instagram|linkedin|tiktok|wikipedia)\b)\w/;
// A program is software when its language, its file or what it does is said. A
// function or a component alone is an answer with its code, not a project.
const PIECE_RE = /\b(?:scripts?|programas?|programs?|proyectos?|projects?|servidor(?:es)?|servers?)\b/;
const LANGUAGE = '(?:javascript|typescript|python|react|next\\.?js|node(?:\\.?js)?|vue|svelte|angular|django|flask|fastapi|laravel|express|rust|golang|java|kotlin|swift|php|ruby|sql|html|css|tailwind|bash|c\\+\\+|c#)';
const LANGUAGE_RE = new RegExp(`(?:^|\\s)${LANGUAGE}(?=$|[\\s,.;:])`);
const DOES_RE = /\bprogramas?\s+(?:informaticos?|que\s+(?:calcul|convier|ordene|gestion|administr|registr|lea|muestr|genere|permit|reciba|pida|haga|controle|simule|resuelva|valide|descargue|automatice)\w*)|\bscripts?\s+(?:que|para)\b/;
const NOT_CODE_SCRIPT_RE = /\b(?:video|youtube|tiktok|reels?|podcast|obra|teatro|pelicula|corto|escena|comercial|anuncio|ventas|llamadas?|telefon\w*|presentador|radio|discurso)\b/;
// «a bicycle shop with a backend», «un juego en React».
const STACK = LANGUAGE.replace('|sql|html|css|tailwind|bash', '');
const WITH_STACK_RE = new RegExp(`\\b(?:con|with|usando|using|en|in)\\s+(?:(?:un|una|a|an|su|its|el|la)\\s+)?(?:${STACK}|backend|frontend|login|base de datos|database|api|sqlite|postgres\\w*|mongodb|firebase|supabase)(?=$|[\\s,.;:])`);
// What is written ABOUT software: «10 preguntas de Python», «un curso de React».
const WRITING_RE = /\b(?:resumen|examen|cuestionario|preguntas?|lista|listado|ejercicios?|tabla|explicacion|comparacion|comparativa|curso|clases?|leccion(?:es)?|planes|plan|guia|ensayo|articulo|informe|reporte|presentacion|documento|post|hilo|texto|imagen|logo|video|mapa|glosario|roadmap|ruta|temario|tutorial|ejemplos?|analisis|busqueda|diagrama|grafic[oa]s?|nombres?|ideas?|summary|exam|quiz|questions?|list|exercises?|table|course|lesson|guide|essay|article|report|presentation|image|picture|diagram|chart|names?)\b/;
// «necesito un software para editar video, ¿cuál me recomiendas?»
const ADVICE_RE = /\b(?:recomiend\w*|recomendacion(?:es)?|alternativas?|cual(?:es)? (?:es|son|app|software|programa|me)|mejores\s+(?:apps?|software|programas?|paginas)|suger\w*|recommend\w*|which)\b/;
// «una app de recomendaciones de películas», «una app que recomiende libros», «a recommendation app»: what it does, not advice that is asked for.
const RECOMMENDS_BY_ITSELF_RE = /\b(?:de|con|para|of|with|for) (?:\w+ ){0,2}?(?:recomendacion(?:es)?|alternativas?|sugerencias?|recommendations?|suggestions?)\b|\bque (?:\w+ ){0,3}?(?:recomiende[ns]?|sugiera[ns]?)\b|\b(?:that|which) (?:\w+ )?(?:recommends|suggests)\b|\bto (?:recommend|suggest)\b|\brecommend(?:ations?|er) (?:app|system|engine|site|website|bot|tool|platform)s?\b/g;
const asksForAdvice = (n) => ADVICE_RE.test(n.replace(RECOMMENDS_BY_ITSELF_RE, ' '));
const WISHES_TO_RE = /\b(?:want|like|need|going) to\b/;
const INFINITIVE_RE = /[aei]r(?:me|nos|l[oa]s?)?$/;
const LEARNS_RE = /\b(?:aprender|saber|entender|conocer|estudiar|comprar|descargar|instalar|usar|vender|publicar|promocionar|learn|know|buy|download|install|sell)\b/;

function builds({ verb, said, object, no, wants }) {
  if (no || !MAKES.test(verb)) return false;
  const thing = object.join(' ');
  // «necesito la app del banco» is one that exists; «necesito una app», one to make.
  if ((wants || WANTS.test(verb)) && /^(?:la|las|el|los|esta|este|esa|ese|the|this|that)\b/.test(thing)) return false;
  if (LEARNS_RE.test(thing)) return false;
  const about = WRITING_RE.exec(thing);
  const product = PRODUCT_RE.exec(thing) || WEB_RE.exec(thing);
  if (product && !(about && about.index < product.index)) return true;
  if (about) return false;
  const near = said.split(' ').slice(0, 14).join(' ');
  if (/aplicacion/.test(thing) && APPLICATION_RE.test(near)) return true;
  if (/\bpaginas?\b/.test(thing) && PAGE_RE.test(near)) return true;
  if (PIECE_RE.test(thing) && (LANGUAGE_RE.test(said) || SOURCE_FILE_RE.test(said) || (DOES_RE.test(said) && !NOT_CODE_SCRIPT_RE.test(said)))) return true;
  return SOURCE_FILE_RE.test(thing) || (Boolean(thing) && WITH_STACK_RE.test(said));
}

/** «créame una web de ventas», «quiero una app de notas», «haz un script en Python». */
function ordersSoftware(text, orders = readOrders(text).orders) {
  const built = orders.filter(builds);
  if (!built.length) return false;
  const n = normalize(text);
  // «crea una app de recetas y recomiéndame un nombre» orders it all the same. «necesito una app», «quiero crear una app, ¿cuál me recomiendas?» only wish for one.
  return !asksForAdvice(n) || (!WISHES_TO_RE.test(n) && built.some(({ verb, wants }) => !wants && !WANTS.test(verb) && !INFINITIVE_RE.test(verb)));
}

function isCopyOrDataAsk(text) {
  return COPY_OR_DATA_RE.test(normalize(text));
}

function isExplicitDocumentRequest(text) {
  const n = normalize(text);
  if (!n) return false;
  if (/\b(?:en|como|a|formato)\s+(?:un\s+|una\s+|el\s+|la\s+)?(?:word|docx|pdf|excel|xlsx|pptx?|powerpoint|documento\s+word)\b/.test(n)) return true;
  if (OFFICE_FORMAT_RE.test(n) && (CREATE_RE.test(n) || DOCUMENT_NOUN_RE.test(n))) return true;
  return CREATE_RE.test(n) && DOCUMENT_NOUN_RE.test(n) && !ordersSoftware(text);
}

function isSoftwareBuildRequest(text) {
  const n = normalize(text);
  if (!n || isCopyOrDataAsk(n) || isExplicitDocumentRequest(text)) return false;
  return ordersSoftware(text) || namesProduct(n);
}

// What a page cannot be, by what it is or by the language it is ordered in.
const CODE_PIECE_RE = /\b(?:scripts?|programas?|programs?|servidor(?:es)?|servers?|apis?|endpoints?|backend|microservicios?|(?:chat)?bots?|plugins?|librerias?|library|modulos?|modules?|componentes?|components?|funcion(?:es)?|functions?|algoritmos?)\b/;
const WEB_NOUN_RE = /\b(?:web\w*|paginas?|landings?)\b/;
const OTHER_LANGUAGE_RE = /\b(\w+) (?:en|con|usando|utilizando|in|with|using) (?:python|django|flask|fastapi|laravel|rust|golang|java|kotlin|swift|php|ruby|c\+\+|c#|flutter|react native|visual basic)(?=$|[\s,.;:])/;

/** Whether the software ordered is code that no page can be: «un script», «una API», «una app en Flutter». The rest opens in a browser. */
function isCodeOnlyRequest(text) {
  return readOrders(text).orders.filter(builds).some(({ said, object }) => {
    const thing = object.join(' ');
    const [file] = SOURCE_FILE_RE.exec(thing) || [];
    const language = OTHER_LANGUAGE_RE.exec(said.slice(said.indexOf(thing)));
    // Written in it: «una web en PHP». «Un juego para aprender a programar en Python» and «una landing para mis clases en Java» are about it.
    const written = language && !/^program/.test(language[1]) && !WRITING_RE.test(language[1]) && (language.index < thing.length || !WEB_NOUN_RE.test(thing));
    return CODE_PIECE_RE.test(thing) || Boolean(written) || Boolean(file && !file.endsWith('.html'));
  });
}

/** «landing en React con Tailwind», without a verb; never «¿React o Vue para una página web?». */
function namesProduct(n) {
  return n.split(' ').length <= 25 && !/[?¿]/.test(n) && !asksForAdvice(n) && STACK_DELIVERABLE_RE.test(n) && STACK_HINT_RE.test(n)
    && !WRITING_RE.test(n) && !EXPLANATION_ONLY_RE.test(n);
}

// ─── What is changed ─────────────────────────────────────────────────────

const SOURCE_FILE_RE = /\b[\w.-]+\.(?:[cm]?[jt]sx?|py|rb|rs|go|java|kt|swift|c|cpp|cs|h|html|css|scss|sql|sh)\b/;
const WORKS_ON_CODE = new RegExp(`^(?:cre(?:a|ar|es)|ha(?:z|gas|cer)|gener(?:a|ar)|desarroll(?:a|ar|es)|constru(?:ye|yas|ir)|implement(?:a|ar|es)|program(?:a|ar)|corr(?:ige|ija|ijas|egir)|arregl(?:a|ar|es)|repar(?:a|ar|es)|edit(?:a|ar|es)|modifi(?:ca|car|ques)|cambi(?:a|ar|es)|refactori(?:za|zar|ces)|optimi(?:za|zar|ces)|mejor(?:a|ar|es)|actuali(?:za|zar|ces)|quit(?:a|ar|es)|elimin(?:a|ar|es)|integr(?:a|ar|es)|migr(?:a|ar|es)|anad(?:e|ir|as)|agreg(?:a|ar|ues)|depur(?:a|ar)|revis(?:a|ar|es|e)|verifi(?:ca|car|que|ques)|anali(?:za|zar|ce|ces)|prueb(?:a|e|es)|probar|ejecut(?:a|ar|es)|clon(?:a|ar)|abr(?:e|ir|as)|pon(?:gas)?|build|create|make|develop|fix|debug|review|inspect|test|refactor|update|implement|clone|open|add|remove|change|edit)${WITH_PRONOUN}$`);
const REVIEWS = new RegExp(`^(?:revis(?:a|ar|es|e)|verifi(?:ca|car|que|ques)|anali(?:za|zar|ce|ces)|review|inspect)${WITH_PRONOUN}$`);
const ANOTHER_CODE = '(?!\\s+(?:qr|postal|civil|penal|procesal|tributario|laboral|sanitario|genetico|etico|morse|deontologico|de\\s+(?:verificacion|seguridad|acceso|descuento|seguimiento|activacion|barras|whatsapp|etica|conducta|trabajo|comercio|vestimenta|honor|la\\s+ley|hammurabi|familia)))';
const CODE_RE = new RegExp(`\\bcodigo\\b${ANOTHER_CODE}|\\b(?:source code|codebase|backend|frontend|fullstack|full stack|endpoint|github|api)\\b`);
const REPOSITORY_RE = /\brepo\b|\brepositorio\b(?!\s+(?:institucional|academico|universitario|digital|cientifico|nacional|tematico|de\s+(?:la\s+(?:universidad|biblioteca)|tesis|datos|documentos)))|\b(?:github|pull request|pr)\b/;
// «mi app», «la web», «este script»: something of the person that is software.
const OWN_SOFTWARE_RE = /\b(?:mi|mis|nuestr[oa]s?|tu|est[ea]|es[ea]|el|la|los|las|al|del|una?|my|our|this|the)\s+(?:apps?|web|website|softwares?|sofware|scripts?|aplicacion(?:es)?(?!\s+(?:practicas?|clinicas?|del|de\s+(?:la|las|los|el|esta|este|estos|estas)|al?|en\s+(?:la|el))\b))\b/;
const OWN_RE = /\b(?:mi|mis|nuestr[oa]s?|est[ea]|my|our|this)\s+(?:apps?|web|website|softwares?|sofware|scripts?|aplicacion(?:es)?)\b/;

const CALL_RE = /\b[a-z_]\w*\(\)/;
const speaksOfCode = (words) => CODE_RE.test(words) || CALL_RE.test(words) || REPOSITORY_RE.test(words) || SOURCE_FILE_RE.test(words) || LANGUAGE_RE.test(words);

// «haz un botón rojo en mi app», not «haz un guion para el video de mi app».
const PART_RE = /\b(?:boton(?:es)?|menu|formularios?|login|registro|pantallas?|seccion(?:es)?|endpoints?|funcion(?:es)?|componentes?|tests?|pruebas|rutas?|carrito|buscador|filtros?|modal(?:es)?|cabecera|header|footer|navbar|sidebar|barra|migracion(?:es)?|validacion(?:es)?|funcionalidad(?:es)?|panel|dashboard|mejoras?|cambios?|ajustes?|correccion(?:es)?|soporte|integracion(?:es)?|autenticacion|features?|buttons?|forms?|screens?|improvements?|changes|support)\b/;

// «con Python, ponme en una gráfica mis ventas»: a picture of some data, that the chat draws with code.
const SHOWS_RE = /^(?:pon|haz|hag|hac|dibuj|grafi[cq]|muestr|genera|crea|make|draw|plot|show)\w* (?:(?:en|con|un|una|el|la|a|the|me) )*(?:(?:python|codigo|r|matplotlib) )?(?:graficos?|graficas?|histogramas?|diagramas?|charts?|plots?|graphs?)\b/;

/** «corrige el error de mi app», «analiza checkout.ts»; not «analiza el impacto de la app en la salud». */
function changes(order) {
  if (order.no || !WORKS_ON_CODE.test(order.verb)) return false;
  if (MAKES.test(order.verb) && !PART_RE.test(order.object.join(' '))) return false;
  if (/^(?:abr|open)/.test(order.verb)) return speaksOfCode(order.said); // «ábreme la aplicación de música»
  if (NOT_CODE_TEXT_RE.test(order.object.join(' ')) && !OWN_SOFTWARE_RE.test(order.said.split(',')[0])) return false; // «actualiza mi currículum: hice una app en React»
  if (SHOWS_RE.test(order.said) && !OWN_SOFTWARE_RE.test(order.said) && !REPOSITORY_RE.test(order.said) && !SOURCE_FILE_RE.test(order.said)) return false;
  return speaksOfCode(order.said) || speaksOfCode(order.sentence)
    || (REVIEWS.test(order.verb) ? OWN_RE : OWN_SOFTWARE_RE).test(order.said) || OWN_RE.test(order.sentence);
}

// «Calcula con Python la flecha… Ejecuta el código», «prueba esta función»: it runs in the chat, no project is needed.
const RUNS_RE = /^(?:ejecut|corr|prueb|prob|run|test)(?!eg|ig|ij)/;
const RUNS_IT_RE = /^\w+ (?:(?:el|este|ese|tu|the|this|that|your) (?:codigo|script|programa|code|program|snippet)|(?:esta|esa|la|this|the) (?:funcion|function)|lo|it)\b/;
// «no la reescribas», «don't change anything»: what is wanted of a pasted code is only what is said about it.
const TOUCHES_RE = /^(?:reescrib|rewrit|cambi|modifi|edit|toqu|toc|arregl|corrij|corrig|correg|fix|change|touch|ejecut|run|refactor)/;

const CODE_FOLLOWUP_RE = /\b(?:continua|continuar|sigue|prosigue|arregla|corrige|cambia|anade|agrega|quita|elimina|modifica|actualiza|hazlo|prueba|ejecuta|implementa|refactoriza|optimiza|revisa|verifica|instala|configura|publica|despliega|deploy|fix|update|continue|run|test|add|remove)\b/;
// A long message goes on with the project when that is what it orders first,
// or names a part of it: «calcula…, y verifica que las filas sumen 1» does not.
const LONG_WORDS = 40;
const GOES_ON_RE = /^(?:continu|sig(?:ue|a|amos)|prosig|arregl|corr[ei](?:g|j)|cambi|anad|agreg|quit|elimin|modific|actualiz|implement|refactor|optimi|instal|configur|public|despl[ei]|pon|fix|update|continue|add|remove|change|deploy)/;
const SCREEN_PART_RE = /\b(?:boton(?:es)?|menu|formularios?|login|pantallas?|endpoints?|carrito|buscador|navbar|sidebar|footer|modal(?:es)?|dashboard|backend|frontend)\b/;
const WORKSPACE_EDIT_ACTION_RE = /\b(?:pon(?:le|me)?|anade(?:le|lo|la|los|las)|agrega(?:le|lo|la|los|las)|conecta|integra|haz)\b/;
const WORKSPACE_EDIT_TARGET_RE = /\b(?:fondo|colores?|diseno|interfaz|botones?|pantallas?|carrito|login|inicio de sesion|base de datos|autenticacion|registro|menu|navegacion|formularios?)\b/;
const WORKSPACE_APPEARANCE_RE = /^(?:(?:por favor|ahora)\s+)*(?:(?:quiero|necesito)\s+)?que\s+(?:se\s+vea|luzca|sea)\s+(?:(?:un\s+poco\s+)?mas\s+)?(?:modern[oa]|limpi[oa]|minimalista|elegante|profesional|clar[oa]|oscur[oa]|azul|rojo|verde|blanco|negro)\b/;
const EXPLANATION_ONLY_RE = /^(?:(?:por favor|quiero saber|necesito saber|dime)\s+)*(?:explica(?:me)?|ensena(?:me)?|que es|que significa|como (?:se |puedo |puede |funciona|crear|programar)|how (?:to|does)|what (?:is|does)|tutorial|pasos para)\b/;
const NEGATED_CODE_RE = /\b(?:no\s+(?:(?:quiero|necesito)\s+que\s+)?(?:crees|hagas|edites|modifiques|cambies|programes|construyas|pongas|conectes|integres|anadas|agregues)|(?:do not|don't)\s+(?:create|build|edit|modify|change))\b/;
const ANOTHER_CODE_RE = /\b(?:codigo|code)\s+(?:qr|postal|de\s+(?:verificacion|seguridad|acceso|descuento|seguimiento|activacion|barras|whatsapp))\b/;
const WORKSPACE_REUSE_CONSTRAINT_RE = /\b(?:no\s+(?:(?:quiero|necesito)\s+que\s+)?(?:crees|hagas|construyas)\s+(?:otro|un\s+nuevo)\s+proyecto|(?:do not|don't)\s+(?:create|build)\s+(?:another|a\s+new)\s+project)\b/g;
// In a project with Coding open, «un botón para exportar a PDF» is a feature and «hazme un Excel» is still a document.
const OWN_DOCUMENT_RE = /^(?:(?:por favor|ahora|oye)\s+)*(?:crea|genera|haz|prepara|redacta|elabora|exporta|convierte|pasa|pon|dame|quiero|necesito)(?:r|me|lo|la|melo|mela)?\s+(?:(?:esto|eso|todo|un|una|el|la|en|a|nuevo|nueva)\s+)*(?:(?:archivo|documento|hoja|reporte|informe|tabla)\s+(?:(?:de|en)\s+)?)?(?:word|docx|pdf|excel|xlsx|pptx?|powerpoint|presentacion|diapositivas?|informe|documento)\b/;
const FILE_WORK_RE = /\b(?:resum|transcri|traduc|subtitul|summar|translat)\w*/;
const OFFICE_FILE_RE = /\b(?:word|docx|excel|xlsx|powerpoint|pptx?|pdf|documento|presentacion|diapositivas?)\b/;
const BUILDS_FROM_RE = /\b(?:implementa|crea|haz|programa|construye|desarrolla|maqueta|usa|integra|aplica|sigu|segun|basa|como)\w*/;

// «hola», «ok, gracias», «¿cómo estás?» are courtesy, never work. With Coding open on a project, «sí», «dale», «no» or
// «ok» answer what the assistant has just asked.
const COURTESY_RE = /^(?:(?:hola+|holi|hi|hey|hello|buenas(?: tardes| noches)?|buenos dias|(?:(?:muchas|mil) )?gracias|thanks|ty|adios|bye|chao|chau|hasta luego|saludos|de nada|np|que tal|como (?:estas|vas|andas)|quien eres|ok(?:ay|ey|a)?|vale|perfecto|listo|genial|entendido|si|sip|yes|yeah|no|nop|dale|claro|de acuerdo)(?: |$))+$/;
const ANSWER_RE = /^(?:ok(?:ay|ey|a)?|vale|perfecto|listo|genial|entendido| )+$|\b(?:si|sip|yes|yeah|no|nop|dale|claro|de acuerdo)\b/;

const words = (text) => normalize(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** «sí», «dale», «no», «ok»: nothing but an answer. */
function isAnswer(text) {
  const said = words(text);
  return COURTESY_RE.test(said) && ANSWER_RE.test(said);
}

const REPOSITORY_URL_RE = /(?:^|[\s(<"'])((?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9][A-Za-z0-9._-]{0,38})\/([A-Za-z0-9._-]{1,100})[^\s,;)>"'«»]*)/i;
const NAMED_REPOSITORY_RE = /\b(?:repo(?:sitorio)?|github|pr\s+en|pull request\s+en)\s+(?:de\s+|en\s+)?(([A-Za-z0-9][A-Za-z0-9_-]{0,38})\/([A-Za-z0-9._-]{1,100}))/i;

/** The first repository that the message names, and where. */
function findRepository(raw) {
  const named = REPOSITORY_URL_RE.exec(raw) || NAMED_REPOSITORY_RE.exec(raw);
  if (!named) return null;
  const owner = named[2];
  const repo = named[3].replace(/[.,?!:]+$/, '').replace(/\.git$/i, '');
  if (!repo || owner.includes('..') || repo.includes('..') || /^(?:settings|login|signup|features|topics)$/i.test(owner)) return null;
  const from = named.index + named[0].length - named[1].length;
  return { address: `https://github.com/${owner}/${repo}`, from, to: from + named[1].replace(/[.,?!:]+$/, '').length };
}

function chatGithubRepository(text) {
  return findRepository(withoutFences(String(text || '')))?.address || null;
}

const LINK = '«enlace»';
const TELLS_RE = /^(?:dim|dinos|decir|explic|explique|ensen|cuent[ae]|defin|resum|traduc|compar|opin|tell|explain|summari|translat|defin)/;
const BRINGS_RE = /^(?:clon|fork|import|instal|descarg|baj|levant|ejecut|corr[ae]|despl[ei]|mont|trabaj|continu|sig[ua]|us[ae]|prueb|prob|sub|tra[ei]|arranc|dockeriz|document|install|run|deploy|use|work|test)/;
const LOCAL_RE = /\b(?:en local|locally)\b/;
// «ayúdame a instalar «enlace» en mi Mac»: nobody but the person can do it there, so it is explained.
const THEIR_MACHINE_RE = /\b(?:en|on|in) (?:mi|my) (?:mac\w*|pc|compu\w*|laptop|notebook|portatil|windows|linux|ubuntu|servidor|maquina|equipo|celular|telefono|computer|machine|server|phone|raspberry)\b/;
// «como en…», «es el mismo de…»: it is only compared with. «la librería…», «este ejemplo…»: it is for another thing.
const ALIKE_RE = /\b(?:como|igual|mism[oa]|similar|parecid[oa]|inspirad[oa]s?|segun|like|same)\b/;
const AID_RE = /\b(?:libreria|paquete|dependencia|modulo|library|package|dependency|documentacion|docs|referencia|ejemplo|example|reference)(?: (?:llamad[oa]|named|called))? ?$/;
const FOR_ANOTHER_RE = /^ (?:(?:a|en|in|into|to|with|con|para|for) (?:mi|mis|nuestr[oa]s?|my|our|el|la|the|este|esta|this) (?:apps?|web|sitio|pagina|proyecto|software|codigo|tienda|aplicacion|website|site|project|code)|(?:como|de|as(?: an?)?) (?:referencia|ejemplo|guia|inspiracion|reference|example|guide|inspiration))\b/;
const ASKS_OF_RE = /^\S+ (?:si|que|cuando|cuant[oa]s?|quien(?:es)?|por que|como|if|whether|what|when|who|why|how)\b/;
const STATES_RE = /\b(?:esta|estan|es|son|hay|tienen?|hacen?|is|are|has|have|does)\b/;
const NOT_CODE_TEXT_RE = /\b(?:correos?|cartas?|e?mails?|mensajes?|cv|curriculum|letters?|messages?|parrafos?|traduccion)\b/;
// What comes before the address of what is worked on: nothing, «en», «mira», «mi repo es», «tengo un error en».
const PRESENTS_RE = /^(?:en|de|con|sobre|in|on|from|for|with|mir[ae]|abr[ea]|tom[ae]|use|usa|ve a|entra (?:a|en)|revis[ae]|look at|open|take|check)?$|\b(?:repo(?:sitorio|sitory)?|proyecto|codigo|app|web|project|code|readme|enlace|link|error(?:es)?|bugs?|fallos?|problemas?)\b/;

/** «corrige el login de «enlace»», «clona «enlace»»; not «haz un resumen de «enlace»» nor «agrega «enlace» a mi app». */
function worksOnLink({ no, verb, said, sentence }) {
  const at = said.indexOf(LINK);
  if (no || at < 0 || TELLS_RE.test(verb) || ASKS_OF_RE.test(said)) return false;
  const before = said.slice(0, at);
  const after = said.slice(at + LINK.length);
  if (ALIKE_RE.test(before) || AID_RE.test(before) || FOR_ANOTHER_RE.test(after) || THEIR_MACHINE_RE.test(after) || (MAKES.test(verb) && WRITING_RE.test(before))) return false;
  if (MAKES.test(verb) && /\b(?:con|usando|utilizando|with|using) $/.test(before) && !/^ (?:como|as) (?:una? |a )?(?:base|plantilla|template)\b/.test(after)) return false;
  const told = sentence.slice(0, Math.max(sentence.indexOf(LINK), 0));
  const clause = told.slice(told.lastIndexOf(',') + 1);
  if (clause !== told && STATES_RE.test(clause) && !/^ que\b/.test(clause)) return false; // «arregla esto, la documentación está en…»
  return WORKS_ON_CODE.test(verb) || BRINGS_RE.test(verb) || LOCAL_RE.test(said);
}

/**
 * The repository that the message orders to bring or to change. One that is
 * asked about, told of or compared with is read like any page, never cloned.
 */
function repositoryToWorkOn(text) {
  const raw = withoutFences(String(text || ''));
  const found = findRepository(raw);
  if (!found) return null;
  const others = (part) => part.replace(/\bhttps?:\/\/\S+/gi, 'eso');
  const head = others(raw.slice(0, found.from));
  const tail = others(raw.slice(found.to));
  const { orders } = readOrders(`${head} https://repositorio ${tail}`);
  if (orders.some(worksOnLink)) return found.address;
  const before = normalize(head).split(/[.,;:!?¡¿)(]/).at(-1).trim();
  const opens = /^(?:sub[ea]|(?:\S+ ){0,3}work on)$/.test(before); // they are not read as orders: «la sube», «my work»
  if (ALIKE_RE.test(before) || !(opens || PRESENTS_RE.test(before))) return null;
  const apart = [...orders, ...readOrders(tail).orders].some(({ no, verb, said, object }) => !no && !said.includes(LINK) && !TELLS_RE.test(verb)
    && (WORKS_ON_CODE.test(verb) || BRINGS_RE.test(verb) || LOCAL_RE.test(said)) && ![WRITING_RE, NOT_CODE_TEXT_RE, ALIKE_RE, AID_RE].some((other) => other.test(object.join(' '))));
  const asks = /[?¿]/.test(raw);
  return apart || (!asks && (opens || /^\W*(?:en local|locally)\b/.test(normalize(tail)))) ? found.address : null;
}

/** «https://github.com/acme/tienda», «este repo: …»: an address and nothing asked of it. */
function isOnlyARepository(raw) {
  const found = findRepository(raw);
  return Boolean(found) && words(`${raw.slice(0, found.from)} ${raw.slice(found.to)}`).split(' ').filter((word) => word && !/^(?:https?|www|git|este|esta|es|el|la|mi|mira|aqui|repo|repositorio|proyecto|en|this|is|my|the|repository|project|here)$/.test(word)).length === 0;
}

// «una rama de la medicina», «the main idea», «¿qué es un repositorio?»: the words of Git are also everyday words.
const GIT_RE = /\bgit (?:clone|push|pull|commit|checkout|rebase|merge)\b/;
const GIT_WORDS_RE = /\b(?:pull requests?|prs?|commits?|push|fork|checkout|(?:mi|la|una|otra|esta|nueva|the|a|my|new) (?:rama|branch)(?! de (?:la|las|los|el)\b)|(?:rama|branch) (?:main|master|principal|production\S*)|a (?:github|main|master)|ci|github actions?)\b/;

// «conecta mi GitHub», «inicia sesión en GitHub», «abre GitHub»: the person's account, that the chat opens by itself.
const ACCOUNT_RE = /^(?:(?:re)?conect|vincul|enla[zc]|autori[zc]|autenti|logue|inici|abr|acced|ingres|entr|connect|link|authoriz|log|sign|open)\S*(?: \S+){0,6}? github\b(?! (?:actions|pages)\b)/;

/** Whether it orders something of a repository: «clona mi repo», «haz commit y push», «revisa el CI». */
function ordersRepositoryWork(text) {
  const said = withoutFences(String(text || ''));
  if (repositoryToWorkOn(said) || GIT_RE.test(normalize(said))) return true;
  return readOrders(said).orders.some(({ no, verb, said: order }) => !no && !TELLS_RE.test(verb)
    && (GIT_WORDS_RE.test(order) || (REPOSITORY_RE.test(order) && (!ACCOUNT_RE.test(order) || /\brepo/.test(order)))));
}

const INLINE_CODE_RE = /```(?:javascript|typescript|jsx|tsx|js|ts|python|py|ruby|rb|rust|rs|golang|go|java|kotlin|kt|swift|c|cpp|csharp|cs|php|html|css|scss|sql|bash|sh|shell|json|yaml|yml)\s*\r?\n[\s\S]*?```/i;

/**
 * @param {string} text
 * @param {{ hasWorkspace?: boolean, hasAttachments?: boolean, coding?: boolean, modality?: string|null }} [options]
 * @returns {{ active: boolean, kind: 'create'|'repository'|'edit'|'review'|'followup'|null, repositoryUrl: string|null }}
 */
function readCodingRequest(text, options = {}) {
  const none = { active: false, kind: null, repositoryUrl: null };
  const raw = String(text || '');
  // Source-code comments and strings are task data, never routing instructions.
  const said = withoutFences(raw);
  const n = options.hasWorkspace ? normalize(said).replace(WORKSPACE_REUSE_CONSTRAINT_RE, ' ').trim() : normalize(said);
  // Coding is open on a project: what the words alone do not tell is about it too.
  const inProject = options.coding === true && options.hasWorkspace === true;
  if ((!n && !(inProject && raw.trim())) || options.modality) return none;
  // Greetings, instructions about documents and explicit educational asks
  // never create a cloud project, including inside an existing coding chat.
  if (COURTESY_RE.test(words(n)) && !(inProject && isAnswer(n))) return none;
  if (!inProject && (EXPLANATION_ONLY_RE.test(n) || (options.hasWorkspace && (NEGATED_CODE_RE.test(n) || ANOTHER_CODE_RE.test(n))))) return none;
  const { orders } = readOrders(said);
  // A mini app is a page that opens in the chat, with its downloads: a project only when it has a stack.
  if (!options.hasWorkspace && !WITH_STACK_RE.test(n) && orders.some((order) => builds(order) && /\bmini[ -]?(?:app|aplicacion)/.test(order.object.join(' ')))) return none;
  const software = ordersSoftware(said, orders) || namesProduct(n);
  if (inProject) {
    if (OWN_DOCUMENT_RE.test(n) && !software) return none;
    if (options.hasAttachments && (FILE_WORK_RE.test(n) || (OFFICE_FILE_RE.test(n) && !BUILDS_FROM_RE.test(n)))) return none;
  } else if (!software) {
    if (isExplicitDocumentRequest(said) || isCopyOrDataAsk(n)) return none;
    // «agrega un gráfico de barras», «revisa el documento»: of a file, unless it says that the software has it.
    if ((DOCUMENT_NOUN_RE.test(n) || DIAGRAM_RE.test(n)) && !orders.some((order) => changes(order) && !DOCUMENT_NOUN_RE.test(order.said))) return none;
  }
  if (/\b(?:crea|genera|hazme)\b\s+(?:(?:una?|la|el)\s+)?(?:imagen|video|musica|cancion|audio|voz)\b/.test(n)) return none;
  // With Coding open, a message that is only its address says enough: it is the one to work on.
  const repositoryUrl = repositoryToWorkOn(raw) || (options.coding === true && !/[?¿]/.test(raw) && isOnlyARepository(raw) ? chatGithubRepository(raw) : null);
  const asksOfAnother = !repositoryUrl && Boolean(chatGithubRepository(raw)); // «how do I run github.com/…?» is not about the project of the chat
  const works = orders.filter((order) => !order.no && WORKS_ON_CODE.test(order.verb));
  const runs = ({ verb, said: order }) => !options.hasWorkspace && RUNS_RE.test(verb) && RUNS_IT_RE.test(order);
  const onCode = works.filter((order) => changes(order) && !runs(order));
  const pasted = INLINE_CODE_RE.test(raw);
  let kind = null;
  if (repositoryUrl || works.some((order) => REPOSITORY_RE.test(order.sentence))) kind = 'repository';
  else if (software) kind = 'create';
  else if (onCode.length || (pasted && works.some((order) => !runs(order)))) kind = (onCode.length ? onCode : works).some(({ verb }) => REVIEWS.test(verb)) ? 'review' : 'edit';
  else if (options.hasWorkspace && !options.hasAttachments && !asksOfAnother && (n.split(' ').length > LONG_WORDS
    ? GOES_ON_RE.test(orders.find(({ no }) => !no)?.verb || '') || works.some(({ said: order }) => SCREEN_PART_RE.test(order.split(' ').slice(0, 9).join(' ')))
    : CODE_FOLLOWUP_RE.test(n) || (WORKSPACE_EDIT_ACTION_RE.test(n) && WORKSPACE_EDIT_TARGET_RE.test(n)) || WORKSPACE_APPEARANCE_RE.test(n))) kind = 'followup';
  else if (inProject) kind = 'followup';
  if (kind === 'review' && pasted && !options.hasWorkspace && orders.some(({ no, verb }) => no && TOUCHES_RE.test(verb))) return none;
  return kind ? { active: true, kind, repositoryUrl } : none;
}

const SECRET_RE = /\b(?:sk[-_]|rk_(?:live|test)_|pk_(?:live|test)_|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|Bearer\s|Basic\s|eyJ[\w-]{8,}\.|BEGIN\s+(?:RSA\s+|OPENSSH\s+)?PRIVATE\s+KEY)|[a-z]:\/\/[^\s/@]+:[^\s/@]+@/i;
const NO_NAME = 'Proyecto de código';

/**
 * What a new project is called: a label, never an excerpt with source code, addresses or credentials.
 * @param {string} text
 * @param {string | null} [repositoryUrl]
 */
function projectLabel(text, repositoryUrl = null) {
  const raw = String(text || '');
  if (SECRET_RE.test(raw) || SECRET_RE.test(repositoryUrl || '')) return NO_NAME;
  if (repositoryUrl) return repositoryUrl.split('/').slice(-2).join('/').slice(0, 80);
  const safe = raw.split(/```/)[0]
    .replace(/https?:\/\/\S+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '')
    .split(/\b(?:api[_ -]?key|token|password|secret|clave|contrasena|contraseña)\b/i)[0]
    .replace(/[\r\n]+/g, ' ').trim();
  const named = /\b(?:llamad[ao]|nombre|named|called)\s+["“']([^"”'\n]{1,64})["”']/i.exec(safe);
  const product = /\b(?:sitio web|p[aá]gina web|web app|app web|aplicaci[oó]n web|tienda online|landing page|landing|e-?commerce|software|aplicaci[oó]n|app|web|api|script)\b(?:\s+(?:de|para)\s+[^,;.!?:]{1,65})?/i.exec(safe);
  const candidate = (named?.[1] || product?.[0] || NO_NAME)
    .split(/\s+(?:con|usando|utilizando|que|y\s+(?:crea|genera|necesito|quiero|backend|frontend))\b/i)[0]
    .replace(/[<>\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return candidate ? candidate[0].toUpperCase() + candidate.slice(1) : NO_NAME;
}

module.exports = {
  normalize, isCopyOrDataAsk, isExplicitDocumentRequest, isSoftwareBuildRequest, isAnswer, chatGithubRepository, ordersRepositoryWork,
  readCodingRequest, projectLabel, NO_NAME,
  isCodeOnlyRequest, ordersSoftware,
};
