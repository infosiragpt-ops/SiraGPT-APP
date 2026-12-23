'use strict';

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
 * «hacer el word en azul») is not one of them.
 */

function normalize(text) {
  return String(text || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[“”"«»*_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const DECK = '(?:ppt?s?x?|pptx|power\\s*points?|pre[sc]enta[csz]ion(?:es)?|presentations?|diapo[sc]itivas?|diapos|laminas?|slides?|deck)';
const FILE = '(?:word|docx|documento\\s+word|excel|xlsx|pdf)';

const LEAD = '(?:(?:hola+|buenas(?:\\s+(?:tardes|noches))?|buenos\\s+dias|hey|oye|sira(?:gpt)?|por\\s+favor|porfa(?:vor|s)?|please|pls|ahora|entonces|bueno|ok(?:ay)?|vale|listo|perfecto|genial|gracias|bien|mejor|tambien|ademas|luego|despues|y|si)\\b[\\s,.:;!¡¿]*)*';
const WISH = '(?:(?:(?:yo\\s+)?(?:quiero|quisiera|necesito|requiero|deseo|me\\s+gustaria|queremos|necesitamos)|hay\\s+que|(?:tienes|tendrias|tienen)\\s+que|debes|vamos\\s+a|ayuda(?:me|nos)?\\s+(?:a|con|en)|(?:me|nos)\\s+ayudas?\\s+(?:a|con)|(?:(?:me|nos)\\s+)?(?:puedes|podrias|puede|podria|podemos)(?:\\s+(?:ayudar(?:me|nos)?\\s+(?:a|con)|por\\s+favor))?|can\\s+you|could\\s+you|i\\s+(?:want|need)\\s+(?:you\\s+)?to|help\\s+me(?:\\s+to)?)\\s+)?';

// The same verbs the imperative list has, in the forms people type.
const ANY_VERB = '(?:(?:crear|generar|hacer|armar|disenar)(?:me|nos|le|les)?|(?:me|nos)\\s+(?:haces|creas|generas|armas|disenas|hace|crea|genera)|que\\s+(?:(?:me|nos)\\s+)?(?:hagas|crees|generes|armes|disenes)|hagas|hagame|haganme|generame|creeme|create|make|build|generate|prepare|draft)';
// Decks only: «prepara / elabora un word» stays with the general loop, which
// owns multi-file turns (see agent-runner-create-routing.test.js).
const DECK_VERB = '(?:(?:elaborar|preparar|construir|desarrollar|realizar|montar|sacar|producir)(?:me|nos|le|les)?|(?:me|nos)\\s+(?:elaboras|preparas|construyes|montas)|que\\s+(?:(?:me|nos)\\s+)?(?:elabores|prepares|construyas|desarrolles|realices)|realiza(?:me)?|realice|montame)';

const COUNT = '(?:\\d{1,3}|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|quince|veinte)';
const INDEFINITE = `(?:un|una|uno|unos|unas|otr[oa]s?|algun|alguna|a|an|another|${COUNT})`;
const DEFINITE = '(?:el|la|los|las|mi|mis|nuestr[oa]s?|the|my)';
const ADJECTIVE = '(?:nuev[oa]s?|buen[oa]?s?|gran|pequen[oa]s?|breves?|cort[oa]s?|sencill[oa]s?|simples?|complet[oa]s?|excelentes?|bonit[oa]s?|profesional(?:es)?|mejor(?:es)?|archivos?|documentos?|new|nice|short|professional)';
const SUBJECT = '(?:de|del|sobre|acerca|con|para|que|donde|explicando|referente|relacionad[oa]s?|titulad[oa]s?|about|on|for|with|of)';

const head = `^[\\s¿¡]*${LEAD}${WISH}`;
const objectOf = (noun) => `(?:${INDEFINITE}\\s+(?:${ADJECTIVE}\\s+(?:(?:de|en)\\s+)?){0,3}${noun}\\b`
  // «hacer la presentación DE mi tesis» is new; «hacer la ppt más corta» is an edit.
  + `|${DEFINITE}\\s+(?:${ADJECTIVE}\\s+){0,2}${noun}\\s+${SUBJECT}\\b`
  // Without an article a subject is needed: «puedes crear presentaciones» asks what it can do.
  + `|(?:${ADJECTIVE}\\s+){0,2}${noun}\\s+(?:de|del|sobre|acerca|about|on)\\b)`;

const CREATE_ANY_RE = new RegExp(`${head}${ANY_VERB}\\s+${objectOf(`(?:${DECK}|${FILE})`)}`);
const CREATE_DECK_RE = new RegExp(`${head}(?:${ANY_VERB}|${DECK_VERB})\\s+${objectOf(DECK)}`);
const CREATE_IN_FORMAT_RE = new RegExp(`${head}${ANY_VERB}\\s+${INDEFINITE}\\s+[^.?!\\n]{2,90}?\\b(?:en|como|in|as)\\s+(?:un\\s+|una\\s+|a\\s+)?(?:formato\\s+|archivo\\s+(?:de\\s+)?)?(?:${DECK}|${FILE})\\b`);
const ASK = '(?:(?:quiero|quisiera|necesito|requiero|deseo|me\\s+gustaria|dame|i\\s+(?:want|need)|give\\s+me)\\s+)?';
const BARE_DECK_RE = new RegExp(`^[\\s¿¡]*${LEAD}${ASK}(?:${INDEFINITE}\\s+)?(?:${ADJECTIVE}\\s+){0,2}(?!laminas?\\b)${DECK}\\s+(?:en\\s+(?:power\\s*point|ppt)\\s+)?(?:de|del|sobre|acerca|explicando|about|on)\\b`);
const BARE_FILE_RE = new RegExp(`^[\\s¿¡]*${LEAD}${ASK}${INDEFINITE}\\s+(?:${ADJECTIVE}\\s+){0,2}${FILE}\\s+(?:sobre|acerca|con|about|with)\\b`);

// A document named as the thing to read or change, not to make («ppt de la
// clase: corrige la ortografía»). Commands only: «presentación sobre la mejora
// continua» or «ppt sobre el cambio climático» name a subject.
const WORK_ON_IT_RE = /(?<!\b(?:la|el|una|un|de|del|su|sus|en|para|sobre)\s)\b(?:resume(?:la|lo|me)?|corrige(?:la|lo|me)?|traduce(?:la|lo|me)?|explica(?:la|lo|me)?|analiza(?:la|lo|me)?|revisa(?:la|lo|me)?|mejora(?:la|lo|me)?|cambia(?:le|la|lo)?|agrega(?:le|la|lo)?|anade(?:le|la|lo)?|quita(?:le|la|lo)?|elimina(?:le|la|lo)?|borra(?:le|la|lo)?|modifica(?:la|lo)?|edita(?:la|lo)?|actualiza(?:la|lo)?|reemplaza(?:la|lo)?|compara(?:la|lo)?|extrae|lee(?:la|lo|me)?|transcribe(?:la|lo)?|dime|opina|summarize|translate|review|fix|edit)\b/;
const HOW_TO_RE = /^[\s¿¡]*(?:como|cuando|cuanto|por que|para que|que(?!\s+(?:(?:me|nos)\s+)?(?:hagas|crees|generes|armes|disenes|elabores|prepares|construyas|desarrolles|realices)\b)|cual|how|why|what|when)\b/;
const NEGATED_RE = /\b(?:no|sin|nunca|not|never|don'?t)\s+(?:(?:quiero|necesito|me|want|need|to|que)\s+){0,3}(?:crear|crees|hacer|hagas|generar|generes|armar|elaborar|preparar|create|make|una?\s+(?:ppt|word|excel|pdf|presentacion))/;

/** True when the message asks for a new deck / Word / Excel / PDF in everyday words. */
function isNaturalCreateRequest(text) {
  const value = normalize(text);
  if (!value || HOW_TO_RE.test(value) || NEGATED_RE.test(value)) return false;
  if (CREATE_ANY_RE.test(value) || CREATE_DECK_RE.test(value) || CREATE_IN_FORMAT_RE.test(value)) return true;
  if (/[?]\s*$/.test(value)) return false;
  const bare = BARE_DECK_RE.exec(value) || BARE_FILE_RE.exec(value);
  return Boolean(bare) && !WORK_ON_IT_RE.test(value.slice(bare[0].length));
}

module.exports = { isNaturalCreateRequest };
