'use strict';

/**
 * Is a file of the chat what the message works on? Pure and synchronous.
 *
 * The document agent can only end with a file or an error. It used to take any
 * message with a work verb once the chat had a file, attached or made earlier:
 * after one Word, «hazme un chiste», «genera una contraseña» or «¿por qué
 * cambia el clima?» ran as an edit of that Word, and «hazme 5 preguntas de este
 * pdf» was made as a new PDF.
 *
 * The first thing the message orders decides:
 *   - a change («cambia», «agrega», «corrige») works on the file;
 *   - what is made («crea», «hazme», «genera») is for the file when it is a
 *     part of it («una portada», «la conclusión»), another one like it («otra
 *     más corta») or is put in it («… y agrégalo al final»);
 *   - words («un resumen», «5 preguntas», «una lista») are answered in the chat.
 * Anything else that is made belongs to a file sent with the message, and never
 * to one that was only made earlier.
 */

const MAKE = 'crea|creame|créame|genera|hazme|arma|dise[nñ]a|make|create';
const CHANGE = 'edita|modifica|cambia|pon|ponle|ponme|coloca|ponlas|p[ií]ntalas|uniformi[sz]a|agrega|añade|anade|corrige|arregla|inserta|reemplaza|borra|elimina';
const WORK_RE = new RegExp(`\\b(?:${MAKE}|${CHANGE})\\b`, 'i');

function normalize(text) {
  return String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
}

// ── Orders, and the same words when they only tell something ─────────────
// «lo que cambia», «quién crea las leyes», «cómo se genera la energía»; «quiero que crea un word» is an order.
const TOLD_RE = new RegExp(`\\b(?:(?<!\\b(?:quiero|quisiera|necesito|deseo|gustaria|pido|solicito|favor|puedes|podrias)\\s(?:de\\s)?)que|quien(?:es)?|como|cuando|cuanto|cual(?:es)?|donde|se|who|what|that|which|how)\\s+(?:(?:se|me|te|le|les|nos|l[oa]s?|no|ya|mas|to|does|do)\\s+){0,3}(?:${MAKE}|${CHANGE})\\b`, 'g');
const NOT_WORK_RE = /\b(?:el|un|una|la|su|cada|otra)\s+arma\b|\bmake\s+(?:sense|sure)\b|\bcambia\s+de\s+(?:tema|idioma|conversacion|asunto|modelo|chat)\b/g;
// «hazme el favor de cambiar la fecha», «me haces un favor? corrige el título»:
// the favour is the change that follows.
const FAVOUR_RE = /\b(?:ha[zs](?:me|nos)?|hagame|me\s+har?(?:c?es|ias?))\s+(?:el|un|este)\s+(?:gran\s+)?favor\b[\s,:;.?!]*(?:(?:de|y)\s+)?/;
const CHANGED_RE = /\b(?:cambi|modific|edit|corr[ie]g|arregl|mejor|quit|borr|elimin|pon(?!erme\b)|agreg|anad|insert|reemplaz|traduc|acort|alarg|numer|resalt|hacerl[aeo]s?)\w*/;
const WORKED_RE = /\b(?:complet|llen|sum|orden|un(?=ir|e\b)|pas(?=ar|a\b)|calcul)\w*/;
const NO_BACKGROUND_RE = /\b(?:quita|saca|elimina|borra)(?:le|les)?\s+(?:(?:el|ese|todo|su)\s+){1,2}fondo\b/;
// Things of the account, the agenda or the memory: other tools change them.
const NOT_OF_A_FILE = '(?:cuenta|contrasena|suscripcion|memorias?|recuerdos?|historial|chats?|conversacion(?:es)?|modelo|calendario|agenda|eventos?|recordatorios?|alarmas?|temporizador|reunion(?:es)?|musica|cancion(?:es)?)';
const NOT_OF_A_FILE_RE = new RegExp(`\\b(?:${CHANGE})\\s+(?:[^\\s,.;:]+\\s+){0,3}?${NOT_OF_A_FILE}\\b`);
const ORDER_RE = new RegExp(`\\b(${MAKE}|haz|${CHANGE})\\b`);
// In a question only what opens a sentence is an order: «¿cambias el título? corrige la fecha».
const ORDER_IN_QUESTION_RE = new RegExp(`(?:^|[¿?¡!.,;:]\\s*)(?:(?:hola+|buenas|buenos\\s+dias|tardes|noches|hey|oye|por\\s+favor|porfa|ahora|ok|entonces|listo|dale|bueno|ya|si|y)\\s+){0,4}(${MAKE}|${CHANGE})\\b`);
const POLITE_RE = /\b(?:puedes|podrias|pudieras|podras|quisieras|serias|es\s+posible|me\s+ayudas?|can\s+you|could\s+you|would\s+you|will\s+you|please)\b/;
const MAKES_RE = new RegExp(`^(?:${MAKE}|haz|ponme)$`);

// ── What is made ─────────────────────────────────────────────────────────
const WORDS = 'resumen(?:es)?|sintesis|preguntas?|cuestionarios?|quiz(?:zes)?|trivias?|examen(?:es)?|respuestas?|explicacion(?:es)?|analisis|listas?(?!\\s+(?:desplegables?|de\\s+(?:validacion|tablas|figuras|abreviaturas)))|listados?|lluvia|ideas?|esquemas?|mapas?|tarjetas?|flashcards?|fichas?|apuntes|chistes?|cuentos?|historias?|poemas?|poesias?|rimas?|canci(?:on|ones)|adivinanzas?|trabalenguas|acrosticos?|oracion(?:es)?|frases?|esloganes|eslogan|ejemplos?|contrasenas?|claves?|nombres?(?!\\s+de\\s+rango)|titulos?|tareas?|ejercicios?|problemas?|plan(?:es)?|horarios?|rutinas?|recetas?|menus?|correos?|e-?mails?|mensajes?|comentarios?|opinion(?:es)?|guion(?:es)?|discursos?|dialogos?|debates?|definicion(?:es)?|conceptos?|comparacion(?:es)?|argumentos?|calculos?|operacion(?:es)?|numeros?|usuarios?|musica|favor|summary|summaries|questions?|outline|notes|list|ideas|joke|story|poem|passwords?|examples?|explanation|analysis|message';
const DRAWN = 'tablas?(?!\\s+(?:de\\s+contenidos?|dinamicas?))|cuadros?|graficos?|graficas?|diagramas?|flujogramas?|organigramas?|infografias?|linea\\s+de\\s+tiempo|formulas?|tables?|charts?|diagram';
const PARTS = 'portadas?|caratulas?|indices?|tablas?\\s+(?:de\\s+contenidos?|dinamicas?)|listas?\\s+(?:desplegables?|de\\s+\\w+)|nombres?\\s+de\\s+rango|introduccion|conclusion(?:es)?|recomendaciones|encabezados?|pies?\\s+de\\s+pagina|columnas?|filas?|hojas?|paginas?|anexos?|apendices?|bibliografia|referencias|citas|seccion(?:es)?|capitulos?|apartados?|parrafos?|subtitulos?|diapositivas?|laminas?|slides?|celdas?|fondos?|color(?:es)?|disenos?|formato|letras?|fuente|margen(?:es)?|version(?:es)?|copias?|duplicado|documentos?|informes?|reportes?|archivos?|word|docx|excel|xlsx|planilla|pptx?|powerpoint|presentacion(?:es)?|pdf|cover|headers?|footers?|cells?|rows?|columns?|sheets?|pages?|documents?|reports?|files?|version|copy';
// The nearest thing named after the verb: [1] words, [2] drawn, [3] part or file.
const MADE_RE = new RegExp(`^\\S+\\s+(?:[^\\s,.;:!?]+\\s+){0,5}?(?:(${WORDS})|(${DRAWN})|(${PARTS}))\\b`);
// Also things by themselves («un presupuesto de viaje»): the file has THE budget.
const SECTIONS = 'marco\\s+(?:teorico|conceptual|legal|metodologico|referencial)|bases\\s+(?:teoricas|legales)|antecedentes|hipotesis|objetivos?|justificacion|metodologia|discusion|cronograma|presupuesto|planteamiento|formulacion|delimitacion|dedicatoria|agradecimientos?|variables|operacionalizacion|matriz|glosario|abstract|resumen\\s+ejecutivo|numeracion|plan\\s+de\\s+cuentas|sub\\s?totales|totales|total|promedios?|suma';
const SECTION_RE = new RegExp(`^\\S+\\s+(?:el|la|los|las|sus?|mis?)\\s+(?:${SECTIONS})\\b`);
// What the file already says, in another look: «los títulos en rojo», «la lista con viñetas».
const LOOKED = '(?:titulos?|subtitulos?|letras?|textos?|parrafos?|nombres?|numeros?|listas?|preguntas?|problemas?|frases?|ideas?|resumen|definiciones|conceptos)';
const LOOK = '(?:en\\s+(?:negrita|cursiva|mayusculas?|minusculas?|negativo|vinetas|orden|apa|arial|times|calibri|ingles|espanol|(?:color\\s+)?(?:roj|negr|blanc|amarill|morad|rosad)[oa]s?|(?:color\\s+)?(?:azul|verde|celeste|gris|naranja)(?:es)?|(?:una|dos|tres|\\d)\\s+(?:sola\\s+)?(?:tabla|columnas?|cuadro|paginas?))|con\\s+(?:vinetas|numeracion|(?:\\w+\\s+)?decimales|bordes?)|(?:mas|menos)\\s+(?:grande|pequen|cort|larg|grues|formal)\\w*|(?:centrad|justificad|alinead|subrayad|resaltad|ordenad|numerad)\\w*|arriba|abajo|al\\s+(?:inicio|principio|comienzo|final|costado|centro))';
const LOOK_RE = new RegExp(`^\\S+\\s+(?:que\\s+)?(?:tod[oa]s?\\s+)?(?:el|la|los|las|mis?)\\s+(?:[^\\s,.;:]+\\s+){0,1}?${LOOKED}\\b[^.;:?!]{0,60}?\\b${LOOK}\\b`);
// «ponme mi nombre: Juan Pérez»: written in the file.
const WRITTEN_IN_IT_RE = /^ponme\s+(?:[^\s,.;:]+\s+){0,3}?(?:titulos?|nombres?|numeros?|numeracion|listas?)\b/;

// ── Where it goes and what it is made from ───────────────────────────────
const THE = '(?:el|la|los|las|est[ae]s?|estos|es[ae]s?|esos|mis?|tus?|sus?|the|this|that|these|my)';
const FILES = '(?:documentos?|archivos?|ppts?|pptx|power\\s?points?|presentacion(?:es)?|diapositivas?|laminas?|deck|slides?|word|docx|excel|xlsx|pdf|document|file|presentation|spreadsheet)';
const PLACES = `(?:${FILES}|hojas?|celdas?|columnas?|filas?|paginas?|portada|caratula|seccion(?:es)?|capitulos?|tablas?|introduccion|conclusion(?:es)?|indice|cronograma|anexos?|encabezado|sheets?|pages?)`;
const NTH = '(?:(?:mism[oa]|primer[oa]?|segund[oa]|tercer[oa]?|ultim[oa]|siguiente|nuev[oa]|otr[oa]|archivos?|documentos?)\\s+(?:de\\s+)?)';
// «de este pdf», «según el documento», «basadas en la ppt», «lo que dice en el word».
const FROM = '(?:de|sobre|segun|para|con|desde|usando|utilizando|leyendo|a\\s+partir\\s+de|basad[oa]s?\\s+en|basandote\\s+en|(?:en|con)\\s+base\\s+(?:a|en)|de\\s+acuerdo\\s+(?:a|con)|(?:dicen?|esta|estan|hay|aparecen?|salen?|vienen?|menciona[ns]?|explica[ns]?|indica[ns]?|tratan?|figuran?|muestran?|incluid[oa]s?|escrit[oa]s?|mencionad[oa]s?|explicad[oa]s?|descrit[oa]s?|presentad[oa]s?|contenid[oa]s?)\\s+en|of|from|about|for|using|based\\s+on)';
const SOURCE_RE = new RegExp(`\\b(?:(?:del|segun\\s+el)|${FROM}\\s+(?:${THE}|una?|an?)|a\\s+partir\\s+del|(?:en\\s+base|de\\s+acuerdo)\\s+al)\\s+${NTH}{0,2}${PLACES}\\b(?:\\s+(?:de\\s+)?${FILES}\\b)?`, 'g');
const IN_IT_RE = new RegExp(`\\bpara\\s+cada\\s+${PLACES}\\b|\\b(?:en|dentro\\s+del?|in(?:to)?)\\s+(?:(?:(?:${THE}|cada|otra)\\s+)?${NTH}{0,2}${PLACES}|(?:una?|an?)\\s+(?:nuev[oa]\\s+)?${FILES})\\b`);
const BESIDE_RE = new RegExp(`\\b(?:al\\s+(?:final|inicio|principio|comienzo)|despues|antes|debajo|at\\s+the\\s+(?:end|beginning|start))\\s+(?:del?|of)\\s+(?:${THE}\\s+)?${NTH}{0,2}${PLACES}\\b`);
const PUT_IT_RE = /\b(?:agrega|agregue|anade|inserta|pon|ponga|coloca|incluye|mete|incorpora|pega)(?:me|se)?l[oa]s?\b/;
// «la tabla de gastos», «con esos datos», «otra más corta», «uno igual».
const OF_THE_FILE_RE = /\b(?:el|la|los|las)\s+(?:nuev[oa]s?\s+|ultim[oa]s?\s+)?(?:tablas?(?!\s+(?:de\s+multiplicar|del\s+\d))|cuadros?|graficos?|graficas?|formulas?)\b|\b(?:es[oa]s|est[oa]s|los)\s+(?:mismos\s+)?datos\b/;
const LIKE_IT_RE = /\b(?:otr[oa]|un[oa]|another|one)\s+(?:igual|similar|parecid[oa]|con|sin|pero|mas|like)\b|\botr[oa]\s*$|\b(?:la|el|lo|est[ea]|es[ea])\s+mism[oa]\b/;

/** The first thing the message orders, from its verb on; null when it orders nothing. */
function firstOrder(text) {
  const raw = String(text || '').trim();
  const said = normalize(raw);
  const t = said.replace(FAVOUR_RE, ' ').trim();
  const change = t === said ? null : CHANGED_RE.exec(t) || WORKED_RE.exec(t);
  if (change) return { t, verb: CHANGED_RE.test(change[0]) ? 'cambia' : 'trabaja', clause: `cambia ${t.slice(change.index + change[0].length).trim()}` };
  const rest = t.replace(TOLD_RE, ' ').replace(NOT_WORK_RE, ' ');
  const asks = /^¿|\?\s*$/.test(raw) && !POLITE_RE.test(t);
  const found = (asks ? ORDER_IN_QUESTION_RE : ORDER_RE).exec(rest);
  if (!found) return null;
  const clause = rest.slice(rest.indexOf(found[1], found.index));
  return { t, verb: found[1], clause };
}

/** It has a work verb and orders nothing: «¿por qué cambia el clima?». */
const onlyTells = (text) => WORK_RE.test(String(text || '')) && !firstOrder(text);

const placedInFile = (t) => IN_IT_RE.test(t.replace(SOURCE_RE, ' ')) || BESIDE_RE.test(t) || PUT_IT_RE.test(t);

/**
 * «hazme 5 preguntas de este pdf», «un resumen del documento»: what is made is
 * words, and the file they name is only what to read. «… en Word» is a file.
 * «¿qué genera el calentamiento según el pdf?» makes nothing at all.
 */
function asksForWords(text) {
  const order = firstOrder(text);
  if (!order) return onlyTells(text);
  if (!MAKES_RE.test(order.verb)) return false;
  const made = MADE_RE.exec(order.clause);
  if (!made || !made[1]) return false;
  const rest = order.t.replace(SOURCE_RE, ' ');
  return !new RegExp(`\\b${FILES}\\b`).test(rest) && !placedInFile(order.t);
}

/**
 * @param {string} text
 * @param {object} [file]
 * @param {boolean} [file.attached] it came with this message
 * @param {string|null} [file.format] Office family of the file (pptx, docx, xlsx)
 */
function worksOnFile(text, { attached = false, format = null } = {}) {
  const order = firstOrder(text);
  if (!order) return NO_BACKGROUND_RE.test(normalize(text));
  const { t, verb, clause } = order;
  const placed = placedInFile(t);
  if (verb === 'trabaja') return attached || placed || new RegExp(`\\b${PLACES}\\b`).test(clause);
  if (!MAKES_RE.test(verb)) return attached || placed || !NOT_OF_A_FILE_RE.test(clause);
  if (placed || SECTION_RE.test(clause) || LOOK_RE.test(clause)) return true;
  const made = MADE_RE.exec(clause);
  if (made && made[1]) return attached && Boolean(format) && WRITTEN_IN_IT_RE.test(clause);
  if (made && made[2]) return OF_THE_FILE_RE.test(t) || (attached ? Boolean(format) : format === 'xlsx' && /^formula/.test(made[2]));
  // «haz un logo» asks for anything; «haz la conclusión», for a part of the file.
  return (attached && verb !== 'haz') || Boolean(made) || OF_THE_FILE_RE.test(t) || LIKE_IT_RE.test(t);
}

// «agrégale una gráfica», «add a sheet to it»: to what is there, not «agrega» to anything.
const TO_WHAT_IS_THERE_RE = /\b(?:agreg|anad|insert|inclu|suma|met|coloc|quit|sac|borr|elimin|pon)\w*?les?\b|\b(?:add|put|insert|include|remove|delete)\b[^.,;:!?\n]{0,60} (?:to|in|into|on|from) (?:it|this|that)\b/;
const goesToWhatIsThere = (text) => {
  const t = normalize(text);
  return TO_WHAT_IS_THERE_RE.test(t) && !new RegExp(`\\b${NOT_OF_A_FILE}\\b`).test(t);
};

module.exports = { WORK_RE, onlyTells, asksForWords, worksOnFile, goesToWhatIsThere };
