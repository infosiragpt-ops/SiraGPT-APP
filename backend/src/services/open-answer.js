'use strict';

/**
 * «¿La quieres en Word o en PDF?» · «los dos».
 *
 * Every reader of a turn looks for what it orders, and «sí», «dale» or «1»
 * order nothing by themselves: they answer what the chat has just asked or
 * offered. A file that is taken so is written here as the order it is, for
 * whoever decides how the turn is done; the model still reads what the person
 * wrote.
 *
 * Pure and bounded. Only the server reads it: the page has no conversation at
 * hand when it sends, so it never decides that a short message is light talk.
 */

const { readOrders } = require('./orders-in-text');
const { withoutRefused } = require('./request-negation');

const LAST_WORDS = 500; // of an answer: what it offers is at its end
const SHORT_REPLY = 8; // words
const LONGEST_REPLY = 12;

// «¿La hago en rosado?», «Si quieres, te la paso a PDF.»
const OPEN_RE = /[?¿]|\b(?:si (?:quieres|deseas|prefieres|gustas|te parece)|puedo (?:tambien |también )?\p{L}+(?:r|rl[aeo]s?|rte(?:l[ao]s?)?)\b|av[ií]same|dime (?:si|qu[eé]|cu[aá]l)|conf[ií]rma(?:me|l[oa])\b|confirma (?:si|que|qu[eé]|cu[aá]l)\b|if you(?:'d)? (?:like|want|prefer)|want me to|i can (?:also )?\p{L}+|let me know)/iu;
// «gracias», «no, gracias»: nothing is left to do.
const COURTESY_ONLY = /^[\s¿¡]*(?:(?:hola+|hi|hello|hey|buenas(?:\s+(?:tardes|noches))?|buenos\s+d[ií]as|(?:no[\s,]+)?(?:(?:muchas|mil)\s+)?gracias|thanks|thank\s+you|adi[oó]s|bye|chao|hasta\s+luego|qu[eé]\s+tal|c[oó]mo\s+(?:est[aá]s|vas))[\s.,!?¡¿]*)+$/i;

/** Whether an answer ends asking or offering something, so that a «sí» after it says what to do. */
const leavesSomethingOpen = (answer) => OPEN_RE.test(String(answer || '').trim().slice(-LAST_WORDS));

/** «sí», «la segunda», «hazlo» after «¿la paso a PDF?» or «puedo buscarlo»: it needs the tools that make what was offered. */
function repliesToAnOpenAnswer(prompt, answer) {
  const said = String(prompt || '').trim();
  return Boolean(said) && said.split(/\s+/).length <= SHORT_REPLY && !COURTESY_ONLY.test(said) && leavesSomethingOpen(answer);
}

const plain = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();

const FILES = [ // the words of each kind of file, and how it is ordered
  ['docx', /\b(?:word|docx|documentos?|document)\b/g, 'un documento de Word'],
  ['pdf', /\bpdfs?\b/g, 'un PDF'],
  ['xlsx', /\b(?:excel|xlsx|hojas? de calculo|planillas?|spreadsheets?)\b/g, 'una hoja de Excel'],
  ['pptx', /\b(?:power ?points?|pptx?|presentacion(?:es)?|diapositivas|slides|presentation|deck)\b/g, 'una presentación de PowerPoint'],
  ['csv', /\bcsv\b/g, 'un archivo CSV'],
];
const OFFERS_RE = /\b(?:quieres|quieren|deseas|prefieres|gustaria|te parece|te (?:l[oa]s? )?(?:paso|preparo|hago|doy|armo|exporto|convierto|genero|entrego|dejo|mando)|l[oa]s? (?:quieres|prefieres|necesitas)|(?:lo|la|te) (?:puedo|podria)|puedo (?:tambien )?(?:preparar|pasar|hacer|convertir|exportar|entregar|generar|crear|armar)|would you like|do you want|want me to|shall i|should i|i can|i could|let me know|prefer)/;
// «Listo, aquí tienes tu Excel»: it is there already, and nothing is offered.
const DELIVERED_RE = /\b(?:aqui (?:tienes|esta|va)|ya (?:esta|quedo)|te (?:deje|adjunto|adjunte)|here (?:is|are)|attached)\b/;

/** The kinds of file that an answer ends offering, in the order it names them. */
function offeredFiles(answer) {
  const end = plain(String(answer || '').slice(-LAST_WORDS));
  const offers = end.split(/(?:[.!\n]|(?=¿)|\?)+/).filter((said) => OFFERS_RE.test(said) && !DELIVERED_RE.test(said)).at(-1);
  if (!offers) return [];
  return FILES.flatMap(([format, words]) => [...offers.matchAll(words)].slice(0, 1).map(({ index }) => [index, format]))
    .sort((a, b) => a[0] - b[0]).map(([, format]) => format);
}

const YES_RE = /^(?:(?:y|pues|ay|uy|oh|well)[ ,]+)*(?:si+p?|claro|dale|ok(?:ay|ey|i)?|ya|bueno|porfa\w*|porfis|por favor|hazl[oa]s?|hazmel[oa]s?|pas(?:al|amel)[oa]s?|mand(?:al|amel)[oa]s?|de una|listo|perfecto|genial|excelente|bacan|chevere|buenisimo|adelante|me parece|me gustaria|vale|obvio|por supuesto|yes|yeah|yep|yup|sure|please|go ahead|do (?:it|that)|that would be|sounds good|great|absolutely|of course)\b/;
const NO_RE = /^(?:no|nop|nope|nunca|todavia no|aun no|mejor no|asi esta bien|dejal[oa] asi)\b/;
const BOTH_RE = /\b(?:l[oa]s dos|amb[oa]s|l[oa]s tres|tod[oa]s|both|all of them)\b/;
const ANY_RE = /\b(?:cualquiera|(?:el|la|lo) que (?:sea|quieras|prefieras|gustes)|como (?:quieras|prefieras|gustes)|da igual|me da igual|either|whichever|any)\b/;
const PLACES = [/\b(?:primer[oa]?|1r[oa]|first)\b|^\W*1\W*$/, /\b(?:segund[oa]|2d[oa]|second)\b|^\W*2\W*$/, /\b(?:tercer[oa]?|3r[oa]|third)\b|^\W*3\W*$/];
// «ok, explícame la mitosis», «ya, ¿y cuánto cuesta?»: it goes on to something else.
const TELLS_RE = /^(?:dim|dinos|explic|expliqu|cuent|cuant|resum|busc|busq|investig|traduc|compar|calcul|tell|explain|summari|search|find|translat)/;


const setOf = (words) => new Set(words.split(/\s+/));
// What stands around a format or a file without naming anything else.
const AROUND = setOf(`a al ahi ahora alli and aqui are as asi bien but can celular como compartirlo computadora con could dame damela damelo damelos de del do does
  donde el en enlace enviame enviamela enviamelo enviarlo es eso esta este esto falta falto favor for formato format get give guardame guardamelo guardar guardarlo hacer have
  hay haz hazla hazlo hola how i in instead is it la las link listo llego lo los make manda mandame mandamela mandamelo mandas me mejor mi missing movil my necesito need
  ningun ningunos no nop not of on or para pasame pasamela pasamelo pasas pasa pc pero phone please pls poder podria podrias ponlo por porfa porfavor porfis prefer prefiero
  presentarlo puede puedes puedo pues que quiero quisiera rather se sea send si solo that the there this ti to todo tu un una uno ver veo want where y ya you`);
const TO_PRINT_RE = /^(?:imprimir(?:l[oa]s?)?|print(?:able)?)$/;
const A_FILE_RE = /^(?:descarg(?:a|o|ar|arl[oa]s?|arme|ables?)|bajarl[oa]s?|download(?:able)?|archiv(?:os?|itos?)|files?|imprimir(?:l[oa]s?)?|print(?:able)?)$/;
const wordsOf = (said) => said.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ');

/** The kinds of file that a text names, and the words that are left without them. */
function kindsIn(said) {
  const formats = FILES.filter(([, words]) => said.search(words) >= 0).map(([format]) => format);
  return { formats, rest: wordsOf(FILES.reduce((text, [, words]) => text.replace(words, ' '), said)).filter(Boolean) };
}

/**
 * «quiero descargarlo», «¿y el archivo?», «me lo mandas en un archivito»: what
 * was answered, as a file. The kinds that it names («descargable en word»), or null.
 */
function wantsItAsAFile(prompt) {
  const said = plain(prompt);
  if (said.split(' ').length > LONGEST_REPLY || /^\W*(?:que es|what is|what s)\b/.test(said)) return null;
  const { formats, rest } = kindsIn(withoutRefused(said));
  return rest.some((word) => A_FILE_RE.test(word)) && rest.every((word) => AROUND.has(word) || A_FILE_RE.test(word)) ? formats : null;
}

/** Whether an answer has something to put in a file: «Puedo prepararla con fecha y firmas. ¿En Word o en PDF?» has not. */
function givesSomething(answer) {
  const said = (String(answer || '').slice(0, 4000).match(/[^.!?\n]+[.!?\n]*/g) || []).filter((part) => !OPEN_RE.test(part) && !OFFERS_RE.test(plain(part)));
  return said.join('').replace(/\s+/g, ' ').length >= 40;
}

const listed = (things) => (things.length > 1 ? `${things.slice(0, -1).join(', ')} y ${things.at(-1)}` : things[0]);

/** The kinds of file that a reply takes of the ones an answer offered. */
function takenOf(prompt, answer) {
  const said = plain(prompt).replace(/^[¿¡\s]+/, '');
  if (!said || said.split(' ').length > LONGEST_REPLY || /[?¿]/.test(String(prompt))) return [];
  const offered = offeredFiles(answer);
  if (!offered.length) return [];
  const { formats: named, rest } = kindsIn(withoutRefused(said));
  // «no, mejor en PDF»: another kind than the one offered.
  if (named.length && rest.every((word) => AROUND.has(word))) return named;
  if (NO_RE.test(said) || readOrders(prompt).orders.some(({ no, verb }) => no || TELLS_RE.test(verb))) return [];
  if (named.some((format) => offered.includes(format))) return named.filter((format) => offered.includes(format));
  if (offered.length > 1 && BOTH_RE.test(said)) return offered;
  const place = PLACES.findIndex((words) => words.test(said));
  if (offered.length > 1 && place >= 0) return offered.slice(place, place + 1);
  return YES_RE.test(said) || ANY_RE.test(said) ? offered.slice(0, 1) : [];
}

/**
 * The file that a short message takes from the last answer: what it offered
 * («los dos», «1», «hazlo»), another kind of it («no, mejor en PDF») or the
 * answer itself («quiero descargarlo», «¿y el archivo?»).
 * @param {string} prompt what the person answers
 * @param {{ answer: string, format?: string|null, made?: boolean }} chat
 *   the last answer, the format of what it answered, and whether the chat made a file already
 * @returns {{ formats: string[], file: string, gives: boolean, order: string } | null}
 *   gives  whether the answer has what goes into the file
 *   order  the same as an order
 */
function fileTaken(prompt, { answer, format = null, made = false }) {
  const gives = givesSomething(answer);
  let formats = takenOf(prompt, answer);
  if (!formats.length) {
    // Code is delivered as its own file, by whoever wrote it.
    const named = gives && !made && !/```/.test(answer) ? wantsItAsAFile(prompt) : null;
    if (!named) return null;
    formats = named.length ? named : [FILES.some(([name]) => name === format) ? format : wordsOf(plain(prompt)).some((word) => TO_PRINT_RE.test(word)) ? 'pdf' : 'docx'];
  }
  const file = listed(formats.map((name) => FILES.find(([known]) => known === name)[2]));
  return { formats, file, gives, order: `Crea ${file} con lo que respondiste` };
}

module.exports = { leavesSomethingOpen, repliesToAnOpenAnswer, offeredFiles, wantsItAsAFile, fileTaken };
