'use strict';

const { meantWords } = require('../meant-words');

/**
 * The everyday ways of asking for a NEW document that the imperative list
 * («crea», «genera», «hazme») never matched. Pure and synchronous.
 *
 * Prod 2026-12-23: «crear una ppt de la gestión administrativa con gráficos…»
 * was not a creation request because only «crea» was, so the deck went to the
 * general task loop instead of the document runner. The same happened with
 * «hacer», «elaborar», «quiero crear…», «me haces una ppt…» and a bare «ppt
 * de…».
 *
 * Three shapes, all read from the START of the message (after a greeting, a
 * courtesy or a wish), so «cómo crear una ppt» or «no sé crear un word» are
 * never requests:
 *   1. verb + document as its direct object («crear una ppt sobre…»);
 *   2. verb + anything + «en <formato>» («hacer un informe en word»);
 *   3. the document alone with its subject («ppt de la gestión…», «un word
 *      sobre la célula»).
 * An edit of the document that already exists («hacer la ppt más corta»,
 * «hacer el word en azul») is not one of them. «Hacer la ppt con fondo azul»
 * is one only when the chat has a deck to change.
 */

function normalize(text) {
  return meantWords(text)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[“”"«»*_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// «una presentación oral» is spoken: there is no file in it.
const DECK = '(?:ppt?s?x?|pptx|power\\s*points?|pre[sc]enta[csz]ion(?:es)?(?!\\s+(?:oral|personal))|presentations?|diapo[sc]itivas?|diapos|laminas?|slides?|deck)';
const FILE = '(?:word|docx|documento\\s+word|excel|xlsx|pdf)';

const LEAD = '(?:(?:hola+|buenas(?:\\s+(?:tardes|noches))?|buenos\\s+dias|hey|oye|sira(?:gpt)?|por\\s+favor|porfa(?:vor|s)?|please|pls|ahora|entonces|bueno|ok(?:ay)?|vale|listo|perfecto|genial|gracias|bien|mejor|tambien|ademas|luego|despues|y|si)\\b[\\s,.:;!¡¿]*)*';
const WISH = '(?:(?:ha[zs]me\\s+(?:el|un)\\s+(?:gran\\s+)?favor\\s+de|(?:yo\\s+)?(?:quiero|quisiera|ne[cs]e[cs]ito|requiero|deseo|me\\s+gustaria|queremos|necesitamos)|hay\\s+que|(?:tienes|tendrias|tienen)\\s+que|debes|vamos\\s+a|ayuda(?:me|nos)?\\s+(?:a|con|en)|(?:me|nos)\\s+ayudas?\\s+(?:a|con)|(?:(?:me|nos)\\s+)?(?:puedes|podrias|puede|podria|podemos)(?:\\s+(?:ayudar(?:me|nos)?\\s+(?:a|con)|por\\s+favor))?|can\\s+you|could\\s+you|i\\s+(?:want|need)\\s+(?:you\\s+)?to|help\\s+me(?:\\s+to)?)\\s+)?';

// The same verbs the imperative list has, in the forms people type.
const ANY_VERB = '(?:(?:crear|generar|hacer|armar|disenar)(?:me|nos|le|les)?|(?:me|nos)\\s+(?:haces|creas|generas|armas|disenas|hace|crea|genera)|(?:que|q)\\s+(?:(?:me|nos)\\s+)?(?:hagas|crees|generes|armes|disenes)|hagas|has(?:me)?|hagame|haganme|generame|creeme|create|make|build|generate|prepare|draft)';
// Decks only: «prepara / elabora un word» stays with the general loop, which
// owns multi-file turns (see agent-runner-create-routing.test.js).
const DECK_VERB = '(?:(?:elaborar|preparar|construir|desarrollar|realizar|montar|sacar|producir)(?:me|nos|le|les)?|(?:me|nos)\\s+(?:elaboras|preparas|construyes|montas)|que\\s+(?:(?:me|nos)\\s+)?(?:elabores|prepares|construyas|desarrolles|realices)|realiza(?:me)?|realice|montame)';

const COUNT = '(?:\\d{1,3}|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|quince|veinte)';
const INDEFINITE = `(?:un|una|uno|unos|unas|otr[oa]s?|algun|alguna|a|an|another|${COUNT})`;
const DEFINITE = '(?:el|la|los|las|mi|mis|nuestr[oa]s?|the|my)';
const ADJECTIVE = '(?:nuev[oa]s?|buen[oa]?s?|gran|pequen[oa]s?|breves?|cort[oa]s?|sencill[oa]s?|simples?|complet[oa]s?|excelentes?|bonit[oa]s?|profesional(?:es)?|mejor(?:es)?|archivos?|documentos?|new|nice|short|professional)';

const head = `^[\\s¿¡]*${LEAD}${WISH}`;
const objectOf = (noun) => `(?:${INDEFINITE}\\s+(?:${ADJECTIVE}\\s+(?:(?:de|en)\\s+)?){0,3}${noun}\\b`
  // «hacer la presentación DE mi tesis», «el excel PARA mi negocio» are new; «hacer la ppt más corta» is an edit.
  + `|${DEFINITE}\\s+(?:${ADJECTIVE}\\s+){0,2}${noun}\\s+(?:de|del|sobre|acerca|para|con|que|donde|about|on|for|with)\\b`
  // Without an article a subject is needed: «puedes crear presentaciones» asks what it can do.
  + `|(?:${ADJECTIVE}\\s+){0,2}${noun}\\s+(?:de|del|sobre|acerca|about|on)\\b)`;

// «hacer la ppt de la célula CON FONDO AZUL»: the one that exists, restyled.
const DEFINITE_LOOK_RE = new RegExp(`${head}(?:${ANY_VERB}|${DECK_VERB})\\s+${DEFINITE}\\s+(?:${ADJECTIVE}\\s+){0,2}(${DECK}|${FILE})\\b.*\\bcon\\s+(?:(?:mas|menos)\\s|(?:(?:el|la|un|una|otr[oa]s?)\\s+)?(?:fondo|letras?|colou?r(?:es)?|fuente|tipografia|interlineado|margen(?:es)?|normas?|formato|diseno|estilo|animaciones|imagenes)\\b)`);
const CREATE_ANY_RE = new RegExp(`${head}${ANY_VERB}\\s+${objectOf(`(?:${DECK}|${FILE})`)}`);
const CREATE_DECK_RE = new RegExp(`${head}(?:${ANY_VERB}|${DECK_VERB})\\s+${objectOf(DECK)}`);
const SOFTWARE = `(?:scripts?|macros?|bots?|apis?|apps?|aplicacion(?:es)?|software|funcion(?:es)?|(?:programas?|codigos?)\\s+(?:que|en\\s+(?!${DECK}|${FILE})))`;
// Part of a document that exists: with that file attached it is an edit.
const PART = '(?:indices?|tablas?|cuadros?|parrafos?|introduccion|conclusion(?:es)?|encabezados?|pies?|columnas?|filas?|formulas?|graficos?|hojas?|portadas?|caratulas?|cambios?|correccion(?:es)?|anexos?)';
const CREATE_PART_RE = new RegExp(`${head}${ANY_VERB}\\s+${INDEFINITE}\\s+(?:${ADJECTIVE}\\s+)?${PART}\\b`);
const AS_FORMAT = `(?:en|como|in|as)\\s+(?:un\\s+|una\\s+|a\\s+)?(?:formato\\s+|archivo\\s+(?:de\\s+)?)?(?:${DECK}|${FILE})\\b`;
const SOMETHING_IN_FORMAT = `${INDEFINITE}\\s+(?!(?:${ADJECTIVE}\\s+)?${SOFTWARE}\\b)[^.?!\\n]{2,90}?\\b${AS_FORMAT}`;
const CREATE_IN_FORMAT_RE = new RegExp(`${head}${ANY_VERB}\\s+${SOMETHING_IN_FORMAT}`);
// The imperative list the runner claims by itself («crea», «hazme», «quiero»), read here only for the document it names.
const ORDER = '(?:(?:crea|genera|arma|disena|redacta|escribe|elabora|prepara|haz)(?:me|nos|le|les)?|dame|quiero|quisiera|necesito)';
const ORDERED_RE = new RegExp(`${head}${ORDER}\\s+(?:${objectOf(`(?:${DECK}|${FILE})`)}|${SOMETHING_IN_FORMAT})`);
const ASK = '(?:(?:quiero|quisiera|ne[cs]e[cs]ito|requiero|deseo|me\\s+gustaria|dame|i\\s+(?:want|need)|give\\s+me)\\s+)?';
const BARE_DECK_RE = new RegExp(`^[\\s¿¡]*${LEAD}${ASK}(?:${INDEFINITE}\\s+)?(?:${ADJECTIVE}\\s+){0,2}(?!laminas?\\b)${DECK}\\b\\s+(?:en\\s+(?:power\\s*point|ppt)\\s+)?(?:de|del|sobre|acerca|explicando|about|on)\\b`);
const BARE_FILE_RE = new RegExp(`^[\\s¿¡]*${LEAD}${ASK}${INDEFINITE}\\s+(?:${ADJECTIVE}\\s+){0,2}${FILE}\\s+(?:sobre|acerca|con|about|with)\\b`);

// A document named as the thing to read or change, not to make («ppt de la
// clase: corrige la ortografía»). Commands only: «presentación sobre la mejora
// continua» or «ppt sobre el cambio climático» name a subject.
const WORK_ON_IT_RE = /(?<!\b(?:la|el|una|un|de|del|su|sus|en|para|sobre)\s)\b(?:resume(?:la|lo|me)?|corrige(?:la|lo|me)?|traduce(?:la|lo|me)?|explica(?:la|lo|me)?|analiza(?:la|lo|me)?|revisa(?:la|lo|me)?|mejora(?:la|lo|me)?|cambia(?:le|la|lo)?|agrega(?:le|la|lo)?|anade(?:le|la|lo)?|quita(?:le|la|lo)?|elimina(?:le|la|lo)?|borra(?:le|la|lo)?|modifica(?:la|lo)?|edita(?:la|lo)?|actualiza(?:la|lo)?|reemplaza(?:la|lo)?|compara(?:la|lo)?|extrae|lee(?:la|lo|me)?|transcribe(?:la|lo)?|dime|opina|summarize|translate|review|fix|edit|pasal[ao]s?|conviertel[ao]s?)\b/;
// «ppt de la célula, hazla de 10 láminas»: how the new one has to be, or a change of the one the chat has.
const RESTYLED_RE = /\b(?:ponl[aeo]s?|hazl[aeo]s?)\b/;
const ABOUT_THE_FILE_RE = /\b(?:no\s+(?:abren?|sirve|funciona|carga|se\s+(?:abre|ve|descarga|puede)|me\s+gusto)|(?:es|esta|estan|quedo|quedaron|salio|salieron)\s+(?:muy\s+(?:larg|cort|fe|simple|pesad|bien|mal|bonit)|mal|bien|vaci[ao]s?|incomplet[ao]s?)|donde\s+esta|ya\s+l[ao]s?\s+tengo)/;
// The user wants an answer first, not the file yet.
const HELP_FIRST_RE = /\b(?:(?:dame|necesito|quiero)\s+(?:unas\s+|algunas\s+)?(?:ideas|consejos|sugerencias|tips|recomendaciones)|que\s+(?:temas?|partes|titulos?)\s+(?:pongo|incluyo|incluir|debo|puedo|lleva)|que\s+(?:pongo\s*[?]*$|me\s+recomiendas)|no\s+se\s+(?:como|por\s+donde|de\s+que)|solo\s+(?:dame\s+)?el\s+texto|(?:antes|primero)\s+(?:dime|ayudame|dame)|como\s+(?:hago|se\s+hace|l[ao]\s+hago)|what\s+(?:topics|should)|step\s+by\s+step)\b/;
const HOW_TO_RE = /^[\s¿¡]*(?:como|cuando|cuanto|por que|para que|que(?!\s+(?:(?:me|nos)\s+)?(?:hagas|crees|generes|armes|disenes|elabores|prepares|construyas|desarrolles|realices)\b)|cual|how|why|what|when)\b/;
const NEGATED_RE = /\b(?:no|sin|nunca|not|never|don'?t)\s+(?:(?:quiero|necesito|me|want|need|to|que)\s+){0,3}(?:crear|crees|hacer|hagas|generar|generes|armar|elaborar|preparar|create|make|una?\s+(?:ppt|word|excel|pdf|presentacion))/;

const FORMAT_OF = [[/^(?:word|docx|documento\s+word)$/, 'docx'], [/^(?:excel|xlsx)$/, 'xlsx'], [/^pdf$/, 'pdf']];
const NOUNS_RE = new RegExp(`\\b(?:${FILE}|${DECK})\\b`, 'g');
const formatOf = (noun) => FORMAT_OF.find(([re]) => re.test(noun))?.[1] || 'pptx';

/**
 * True when the message asks for a new deck / Word / Excel / PDF in everyday words.
 *
 * @param {string} text
 * @param {string[]} [existing] Office formats the chat already has a file of
 */
function isNaturalCreateRequest(text, existing = []) {
  const value = normalize(text);
  if (!value || HOW_TO_RE.test(value) || HELP_FIRST_RE.test(value)) return false;
  const restyled = existing.length ? DEFINITE_LOOK_RE.exec(value) : null;
  if (restyled && existing.includes(formatOf(restyled[1]))) return false;
  if (CREATE_ANY_RE.test(value) || CREATE_DECK_RE.test(value) || CREATE_IN_FORMAT_RE.test(value)) return true;
  if (/[?]\s*$/.test(value) || NEGATED_RE.test(value)) return false;
  const bare = BARE_DECK_RE.exec(value) || BARE_FILE_RE.exec(value);
  const rest = bare ? value.slice(bare[0].length) : '';
  return Boolean(bare) && !WORK_ON_IT_RE.test(rest) && !ABOUT_THE_FILE_RE.test(rest)
    && !(RESTYLED_RE.test(rest) && existing.includes(formatOf(bare[0].match(NOUNS_RE)?.[0] || '')));
}

const THEN_FORMAT_RE = new RegExp(`^\\s+${AS_FORMAT}`);

/** Format of the document the message asks to make («una carta en WORD para la presentación…» → docx); null when it names none. */
function requestedCreateFormat(text) {
  const value = normalize(text);
  const match = (isNaturalCreateRequest(text)
    && (CREATE_ANY_RE.exec(value) || CREATE_DECK_RE.exec(value) || CREATE_IN_FORMAT_RE.exec(value) || BARE_DECK_RE.exec(value) || BARE_FILE_RE.exec(value)))
    || ORDERED_RE.exec(value);
  if (!match) return null;
  // «una presentación EN WORD»: the format said last.
  const asFormat = THEN_FORMAT_RE.exec(value.slice(match[0].length));
  const nouns = `${match[0]}${asFormat ? asFormat[0] : ''}`.match(NOUNS_RE);
  if (!nouns) return null;
  return formatOf(nouns[nouns.length - 1]);
}

/** «crear una tabla en word»: with that Word attached, a change to it. */
function asksForDocumentPart(text) {
  return CREATE_PART_RE.test(normalize(text));
}

module.exports = { isNaturalCreateRequest, requestedCreateFormat, asksForDocumentPart };
