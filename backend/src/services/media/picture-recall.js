'use strict';

/**
 * The pictures from before that a message speaks of: «usa el logo que te pasé
 * ayer», «muéstrame las zapatillas que hicimos», «ponle mi logo a la foto que
 * te mandé». One rule for the browser, which decides where the message goes,
 * and the server, which finds them (picture-memory.js). Pure: no I/O.
 */

const { meantWords } = require('../meant-words');
const { readNewFormat, readFileTypes } = require('./picture-format');
const { orders3d } = require('./model-request');

const DAY = 86_400_000;
const LONGEST = 2000;

const plain = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const fold = (text) => plain(meantWords(String(text || '').slice(0, LONGEST)))
  .replace(/[«»“”"¿?¡!()]/g, ' ').replace(/\b(a|de)l\b/g, '$1 el').replace(/\s*([.,;:\n])\s*/g, ' $1 ').replace(/[^\S\n]+/g, ' ').trim();

const ANY_PICTURE = 'imagen(?:es)?|fotos?|fotografias?|fotitos?|dibuj(?:it)?os?|ilustracion(?:es)?|images?|photos?|pictures?|pics?|drawings?|illustrations?';
// What a person keeps and uses again: naming it as theirs is enough.
const LOGO = 'logo(?:tipo)?s?|logitos?|isotipos?|escudos?';
const OTHER_PICTURE = 'selfies?|retratos?|afiches?|posters?|cartel(?:es)?|flyers?|volantes?|banners?|miniaturas?|capturas?|pantallazos?|screenshots?|stickers?|caricaturas?|renders?|mockups?|pizarras?|infografias?|postal(?:es)?|bocetos?|collages?|memes?|thumbnails?';
// A story has characters, a Word has a cover and a page has a design: these are
// pictures only when one of the person's says so.
const KEPT = 'mascotas?|personajes?|firmas?|sellos?|avatar(?:es)?|mascots?|characters?|signatures?';
const AMBIGUOUS = `disenos?|designs?|portadas?|covers?|tarjetas?|cards?|invitacion(?:es)?|sketch(?:es)?|${KEPT}`;
const OWN_THING = `${LOGO}|${KEPT}`;
const PICTURE = `(?:${ANY_PICTURE}|${LOGO}|${OTHER_PICTURE}|${AMBIGUOUS})`;
const THE = '(?:el|la|los|las|mis?|tus?|su|nuestr[oa]s?|es[ae]s?|est[ae]s?|es[oa]s|est[oa]s|aquel(?:l[oa]s?)?|the|my|our|that|those|these|this)';
const THE_ONE = `\\b${THE} (?:[a-z0-9]+ )?${PICTURE}\\b`;
// «la foto de mi perro negro que te mandé», «la foto con el gorro rojo que te mandé»
const THE_PICTURE = `${THE_ONE}(?: (?:de|of|con|sin|with|without)(?: [a-z0-9ñ]+){1,5}?)?(?: [a-z]+)?`;

const WHILE = '(?: (?:que|which|that))?(?: (?:ya|antes|ayer|hoy|anoche|recien|yo|tu|tambien))*';
const GIVEN = `${WHILE} (?:(?:te|les|os|le) (?:(?:he|habia|hube) )?(?:pase|mande|envie|di|subi|comparti|mostre|adjunte|ensene|deje|pasado|mandado|enviado|dado|subido|compartido|mostrado|adjuntado|ensenado)|subi|envie|adjunte|comparti|mande|i (?:already |just )?(?:sent|gave|shared|uploaded|attached|showed))\\b`;
const MADE = `${WHILE} (?:(?:(?:me|nos|te) )?(?:(?:has|habias|hemos|habiamos) )?(?:hiciste|creaste|generaste|dibujaste|disenaste|preparaste|armaste|hicimos|creamos|generamos|dibujamos|disenamos|hecho|creado|generado|dibujado|disenado|pedi|solicite|encargue)|(?:you|we) (?:just |already )?(?:made|drew|created|generated|designed))\\b`;
const all = (pattern) => new RegExp(pattern, 'g');
const GIVEN_RE = all(THE_PICTURE + GIVEN);
const MADE_RE = all(THE_PICTURE + MADE);
// «un flyer como el que hicimos ayer»: what it is was said before.
const GIVEN_ONE_RE = all(`\\b(?:(?:el|la|los|las)(?= que )|the ones?)${GIVEN}`);
const MADE_ONE_RE = all(`\\b(?:(?:el|la|los|las)(?= que )|the ones?)${MADE}`);
// «las zapatillas que hicimos»: a picture is known by what it shows, but so are the report and the song.
const OTHER_THING_RE = /\b(?:resumen|informes?|reportes?|ensayos?|tesis|documentos?|archivos?|word|excel|pdf|hojas?|tablas?|cuadros?|listas?|presentacion(?:es)?|diapositivas?|laminas?|textos?|parrafos?|titulos?|nombres?|descripcion(?:es)?|informacion|datos|instrucciones|indicaciones|cartas?|correos?|mensajes?|poemas?|cuentos?|historias?|guion(?:es)?|articulos?|codigos?|programas?|apps?|aplicacion(?:es)?|paginas?|web|funcion(?:es)?|grafic[oa]s?|diagramas?|mapas?|videos?|cancion(?:es)?|audios?|musica|plan(?:es)?|recetas?|rutinas?|ejercicios?|tareas?|preguntas?|respuestas?|examen(?:es)?|contratos?|links?|enlaces?|reports?|summary|documents?|files?|tables?|lists?|text|letters?|emails?|poems?|story|code|pages?|charts?|songs?|recipes?|exercises?|questions?|answers?)\b/;
const THE_THING = `\\b${THE} (?:[a-z]+ )?[a-z0-9ñ]{4,}(?: (?:de|of)(?: [a-z0-9ñ]+){1,5}?)?(?: [a-z]+)?`;
const GIVEN_THING_RE = all(THE_THING + GIVEN);
const MADE_THING_RE = all(THE_THING + MADE);

// ── When ──────────────────────────────────────────────────────────────────
const DAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const DAYS_EN = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'sep?tiembre', 'octubre', 'noviembre', 'diciembre'];
const MONTHS_EN = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const COUNT = { un: 1, una: 1, a: 1, an: 1, dos: 2, two: 2, tres: 3, three: 3, cuatro: 4, four: 4, cinco: 5, five: 5, seis: 6, six: 6, unos: 4, unas: 4, varios: 6, varias: 6, algunos: 5, algunas: 5, 'un par de': 2, 'a few': 4, 'a couple of': 2 };
const UNIT_DAYS = { h: 0, m: 0, d: 1, s: 7, w: 7, mes: 30, mon: 30, a: 365, y: 365 };
const AGO_RE = /\bhace (?:como |mas o menos |casi )?(\d{1,3}|un par de|un[oa]?s?|dos|tres|cuatro|cinco|seis|varios|varias|algunos|algunas) (hora|minuto|dia|semana|mes|ano)(?:e?s)?\b|\b(\d{1,3}|an?|two|three|four|five|six|a few|a couple of) (hour|minute|day|week|month|year)s? ago\b/;
const FIXED = [
  [/\b(?:anteayer|antier|antes de ayer|anteanoche)\b/, 0.8, 3.2],
  [/\b(?:ayer|anoche|yesterday|last night)\b/, 0, 2.2],
  [/\b(?:hoy|esta (?:manana|tarde|noche)|hace un rato|today|this (?:morning|afternoon))\b/, 0, 1.2],
  [/\b(?:la semana pasada|last week)\b/, 1, 15],
  [/\b(?:el mes pasado|last month)\b/, 5, 65],
  [/\b(?:el ano pasado|last year)\b/, 60, 800],
];
const WEEKDAY_RE = new RegExp(`\\b(?:el|este|on|last|from) (${[...DAYS, ...DAYS_EN].join('|')})\\b( pasado)?`);
const DATE_RE = new RegExp(`\\b(?:(\\d{1,2}) de |en |de |in )(${MONTHS.join('|')})\\b|\\b(?:in |on )?(${MONTHS_EN.join('|')})(?: (\\d{1,2})\\b)?`);

/** How many days ago the words place it, from the nearest to the farthest: people are vague. Null when they do not say. */
function daysAgo(said, now) {
  for (const [words, from, to] of FIXED) if (words.test(said)) return [from, to];
  const ago = said.match(AGO_RE);
  if (ago) {
    const unit = ago[2] || ago[4]; const number = ago[1] || ago[3];
    const days = UNIT_DAYS[unit.slice(0, 3)] ?? UNIT_DAYS[unit[0]];
    const middle = (COUNT[number] ?? Number(number)) * days;
    const margin = Math.max(1.5, days * 0.7, middle * 0.25);
    return [Math.max(0, middle - margin), middle + margin];
  }
  const day = said.match(WEEKDAY_RE);
  if (day) {
    const back = (now.getUTCDay() - Math.max(DAYS.indexOf(day[1]), DAYS_EN.indexOf(day[1])) + 7) % 7 || 7;
    return [Math.max(0, back - 1.5), back + (day[2] ? 8 : 1.5)];
  }
  const date = said.match(DATE_RE);
  if (!date) return null;
  const month = date[2] ? MONTHS.findIndex((name) => new RegExp(`^${name}$`).test(date[2])) : MONTHS_EN.indexOf(date[3]);
  const number = Number(date[1] || date[4] || 0);
  const start = [0, 1].map((years) => Date.UTC(now.getUTCFullYear() - years, month, number || 1)).find((at) => at <= now.getTime() + DAY);
  const back = (now.getTime() - start) / DAY;
  return [Math.max(0, back - (number ? 2.5 : 32)), back + 1.5];
}

const ELSEWHERE_RE = /\b(?:en|de|desde|in|from) (?:(?:el|la|un|una|los|las|mis|algun|alguna|the|my) )?(?:otr[oa]s? (?:chats?|conversacion(?:es)?|charlas?)|(?:chat|conversacion|charla) (?:anterior|pasad[oa]|de ayer)|(?:another|other|previous|last) (?:chat|conversation)s?)\b/;
const WHEN = `(?:hace|ayer|anoche|anteayer|antier|la semana|el mes|el ano|la otra vez|la vez pasada|la ultima vez|el otro dia|(?:el )?(?:${DAYS.join('|')})|(?:el )?\\d{1,2} de (?:${MONTHS.join('|')})|${MONTHS.join('|')}|last (?:week|month|time|night|year)|yesterday|the other day|${DAYS_EN.join('|')}|(?:\\d{1,2}|an?|two|three|a few) (?:days?|weeks?|months?) ago)`;
// «la portada del viernes»; «el afiche para el viernes» is still to be made.
const DATED_RE = all(`${THE_PICTURE} (?:de|from|of) ${WHEN}\\b`);
const THE_PICTURE_RE = all(THE_PICTURE);

// ── What for ──────────────────────────────────────────────────────────────
// «crea la portada del informe de ayer» makes one.
const CREATES_IT_RE = new RegExp(`\\b(?:(?:cre|gener|disen|dibuj|elabor|prepar)(?:a|ar|es|ame)|ha(?:z|zme|cer|gas)|make|create|generate|design|draw)(?: me| us)? ${THE} (?:[a-z]+ )?${PICTURE}\\b`);
const LEAD = '(?:(?:hola|oye|por favor|porfa(?:vor)?|ahora|ya|y|sira|please|hey|can you|could you|me|puedes|podrias|quiero que|necesito que|vuelve(?:me)? a|volver a|vuelvas a) )*';
// «pásame la foto», «me pasas la foto»; «pasa la foto a blanco y negro» turns it into something.
const SHOW = '(?:(?:muestr|mostr|ensen|reenvi|recuper)(?:a|ar|as|es)(?:me|nos)?|(?:pas|mand|envi)(?:a|ar|as|es)(?:me|nos)|(?<=\\b(?:me|nos|a) (?:puedes |podrias )?)(?:pas|mand|envi)(?:a|ar|as|es)|dame|danos|tra(?:e|er|igas)(?:me|nos)?|bus(?:ca|car|ques)(?:me|nos)?|enc(?:ue|o)ntr(?:a|ar|es)(?:me|nos)?|abr(?:e|ir|as)(?:me|nos)?|(?:quiero|necesito|quisiera) (?:volver a )?ver|donde (?:esta|estan|quedo|quedaron)|te ac(?:ue|o)rdas de|rec(?:ue|o)rdas|(?:show|send|get) me|find(?: me)?|open|where (?:is|are)|bring back|(?:do you )?remember)';
const SHOW_RE = new RegExp(`^${LEAD}${SHOW}(?: (?:otra vez|de nuevo|todas|todos|again|all))* (?=${THE} )`);
// «esta foto» is in view.
const OPENS_PICTURE_RE = new RegExp(`^(?!(?:est[aeo]s?|this|these) )${THE_ONE.slice(2)}`);
// «dame el afiche» may be the one they are still talking about making; «busca el afiche» or «pásame otra vez el afiche» is not.
const FROM_BEFORE_RE = /\b(?:otra vez|de nuevo|nuevamente|again|vuelve(?:me)? a|volver a|vuelvas a|reenvi[a-z]*|recuper[a-z]*|bus(?:ca|que)[a-z]*|enc(?:ue|o)ntr[a-z]*|donde|ac(?:ue|o)rdas|rec(?:ue|o)rdas|find|where|bring back|remember)\b/;
// «¿cuál era el logo que te pasé?», «¿tienes la foto que te mandé?»; not «¿cuál es la imagen correcta?».
const HAVE_RE = new RegExp(`^${LEAD}(?:cual(?:es)? (?:es|era|fue|son|eran|fueron)|(?:(?:aun|todavia) )?tienes|(?:which|what) (?:is|was|are|were)|do you (?:still )?have) (?=${THE} )`);
// «¿qué imágenes hicimos la semana pasada?», «what photos did I send you?»: they ask to see them.
const WHICH_RE = new RegExp(`^(${LEAD})(?:que|cuales) ((?:[a-z]+ )?${PICTURE}(?: (?:de|con)(?: [a-z0-9ñ]+){1,5}?)?)(?=${GIVEN}|${MADE}| (?:tengo|tenemos|hay)(?: guardad[oa]s)?(?:$| (?:aqui|en (?:mis|este|el|los|nuestros)) ))`);
const PAST = { send: 'sent', give: 'gave', share: 'shared', upload: 'uploaded', attach: 'attached', show: 'showed', make: 'made', draw: 'drew', create: 'created', generate: 'generated', design: 'designed' };
const WHICH_EN_RE = new RegExp(`^(${LEAD})(?:what|which) ((?:[a-z]+ )?${PICTURE}) did (i|we|you) (?:already )?(${Object.keys(PAST).join('|')})\\b`);
const askedToSee = (said) => said
  .replace(WHICH_RE, (_, lead, named) => `${lead}muestrame las ${named}`)
  .replace(WHICH_EN_RE, (_, lead, named, who, verb) => `${lead}show me the ${named} ${who} ${PAST[verb]}`);
// «muéstrame mi logo en una taza», «quiero ver la imagen de un gato»: a new one.
const NEW_ONE_RE = new RegExp(`^(?:.{0,60}?${PICTURE} (?:de|of|with|con) (?:un|una|unos|unas|a|an)\\b)|\\b(?:en|con|sin|on|with|in) (?:un|una|unos|unas|a|an|fondo|color|estilo|formato|blanco|negro)\\b|\\b(?:en|a|in|to) (?:word|excel|power ?point|texto|text)\\b|\\b(?:pero|mas|menos|but|por (?:correo|email|whatsapp)|by email)\\b`);
const COLOR = '(?:azul|roj|verde|amarill|negr|blanc|rosa|morad|naranja|celeste|gris|dorad|platead|violeta|turquesa|blue|red|green|yellow|black|white|pink|purple|orange|gr[ae]y|gold|silver)[a-z]*';
// «busca la foto que te mandé y ponle un marco», «dame el afiche sin el texto»: they want more than to see it.
const MORE_RE = new RegExp(`\\b(?:sin|pero|without|but|(?:en|con|a|on|in|with) (?:${COLOR}|otr[oa]s?|another|colou?r(?:es)?|mas|menos|more|less|3d|hd|4k|fondo|estilo|formato|un|una|unos|unas|an?)|(?:mas|menos) [a-z]+|(?:pon|agreg|anad|coloc|insert|estamp|inclu|aplic|utiliz|gener|dibuj|disen|mejor|cambi|edit|modific|retoc|recort|convi|quit|borr|pint|ajust|corri|improv|chang|remov|crop|creat)[a-z]*|met[ae](?:l[oea]s?)?|us[ae](?:l[oa]s?|r[a-z]*)?|ha(?:z|ga|cer)[a-z]*|cre[ae](?:me|r)?|put|add|use|make|turn|draw|fix)\\b`);
const MINE_RE = all(`(?<!\\b(?:para|for|sobre|about) )\\b(?:(?:mis?|nuestr[oa]s?|my|our) (?:[a-z]+ )?(?:${OWN_THING})|(?:el|la|the) (?:${OWN_THING}) (?:de|of) (?:mi|nuestr[oa]|my|our) [a-z]+)\\b`);
// What is used in a picture comes right after the verb: «ponle», «agrega a esta foto», «ponle la ropa de».
const USES = '(?:us(?:a|ar|as|e|es|ando)|utiliz[a-z]+|con|por|inclu[a-z]+|agreg[a-z]+|anad[a-z]+|pon(?:le|les|er|erle|gale|ga|iendo)?|llev[ae]|coloc[a-z]+|insert[a-z]+|met[a-z]+|estamp[a-z]+|sum[a-z]+|aplic[a-z]+|a partir de|using|use|with|by|add|put|include|from)';
const TO = '(?:a|en|sobre|encima de|dentro de|on|onto|over|to|in|into)';
const USING = `\\b${USES}(?: (?:tambien|por favor|ahi|encima|arriba|aqui))?(?: ${TO} [^.,;:\\n]{1,40}(?<!\\b(?:de|of|con|with|${TO.slice(3)}))?`;
const AS_PART_RE = new RegExp(`${USING}(?: (?:el|la|los|las|the) (?:[a-z]+ )?[a-z]+ (?:de|of))?$`);
const AS_LOOK_RE = /\b(?:como|segun|(?:basa(?:d[oa]s?|te|ndote)|inspira(?:d[oa]s?|te|ndote)|fijate) en|parecid[oa]s? a|similar(?:es)? a|igual(?:es)? (?:a|que)|(?:estilo|colores|look|diseno) (?:de|que)|like|based on|inspired by|same (?:style|colors?) as|the style of)$/;
// «ponle mi logo a [la foto que te mandé]»; «pon a [mi mascota] en la playa» is what is put.
const INTO_RE = new RegExp(`\\b${TO}$`);
const PERSONAL_A_RE = /(?<!l[eo]s?) a$/;
const LIVING_RE = /\b(?:mascotas?|personajes?|avatar(?:es)?)\b/;
const NEW_PICTURE_OF_RE = new RegExp(`\\b(?:cre|gener|dibuj|disen|ha[cgz]|quier|necesit|mak|draw)[a-z]*\\b.*\\b${PICTURE} (?:de|of)$`);
// «el logo que te pasé, úsalo en una tarjeta», «… y ponlo en el Word»; not «ponlo en azul».
const USED_LATER_RE = new RegExp(`^[^.\\n]{0,40}?\\b(?:(?:us|utiliz)[ae]l[oa]s?|inclu[iy]e?l[oa]s?|use (?:it|them)|(?:pon|agrega|anade|coloca|mete|inserta)l[oa]s? (?:${TO}) (?:${THE}|un|una|unos|unas) (?:[a-z]+ )?(?:(?:${PICTURE}|encabezado|cabecera|pie|header|footer)\\b|${OTHER_THING_RE.source.slice(2)}))`);
// Where what a picture is called ends: «el logo que te pasé en una tarjeta».
const NEXT_THING_RE = / (?:para|y|pero|por|sin|for|and|but|by|without|(?:(?:en|con|a|in|on|with) )?(?:un|una|unos|unas|an?))(?: |$)|[.,;:\n]/;
const JOINED_RE = /(?:^| )(?:y|e|and|,)$/;
const NAMED_RE = all(`\\b${USES} (?:el|la|the) (?:${OWN_THING}) (?:de|of) ([a-z0-9ñ]{4,})\\b`);
const OWN_THING_RE = new RegExp(`\\b(?:${OWN_THING})\\b`);
const LOGO_RE = new RegExp(`\\b(?:${LOGO})\\b`);
const PICTURE_RE = new RegExp(`\\b${PICTURE}\\b`);
const THE_ONE_RE = all(THE_ONE);
const PICTURE_G_RE = all(`\\b${PICTURE}\\b`);
const AMBIGUOUS_RE = new RegExp(`^(?:${AMBIGUOUS})$`);
// «ponle mi logo»; «agrega mi logo a esta foto» also says where.
const ONTO_RE = /\b(?:pon|agreg|anad|coloc|met|insert|estamp|inclu|aplic|sum)[a-z]*(?:les?|sel[oa]s?)\b/;
const PLACE_RE = all(`\\b${TO} (?:${THE} (?:[a-z]+ )?${PICTURE}|est[ao]|ella)\\b`);
const CHANGES_RE = /\b(?:mejor|cambi|edit|modific|retoc|recort|convi|vuelv|quit|borr|pint|ajust|corri|improv|chang|remov|crop|fix)[a-z]*\b/;
const SEVERAL_RE = new RegExp(`\\b(?:los|las|mis|tus|nuestr[oa]s|es[oa]s|est[oa]s|these|those) (?:[a-z0-9]+ )?${PICTURE}\\b|\\b(?:images|photos|pictures|drawings|logos|designs|imagenes|fotos|dibujos|disenos)\\b`);

// ── What it shows ─────────────────────────────────────────────────────────
const COMMON = new Set([
  'usalo usala ponlo ponla hazlo hazla tiene tienen tengo tenemos hay guardado guardada guardados guardadas primero primera era fue son',
  'que con por para una uno unos unas los las del sus mis tus este esta estos estas ese esa esos esas ella ellos como pero mas muy sin sobre entre desde hasta donde cuando porque estan quedo quedaron algo',
  'the and with for that this from into like was were your you all back again',
  'quiero quisiera necesito puedes podrias favor porfa porfavor please hola ahora tambien igual mismo misma otra otro otras otros vez veces nuevo nueva',
  'usa usar use usando pon ponle poner agrega agregale anade incluye lleve crea crear haz hazme hacer hagas genera disena dibuja muestra muestrame pasa pasame pasar manda mandame mandar envia enviame enviar busca buscame encuentra dame trae traeme abre ver',
  'pase mande envie subi comparti hiciste hicimos creamos creaste generaste pedi solicite encargue hecho enviado mandado pasado dado subido chat chats conversacion conversaciones empresa negocio tienda marca',
  'sent gave shared made show find send get make create open bring',
  'hace dia dias semana semanas mes meses ano anos ayer anoche hoy anteayer pasada dos tres cuatro cinco seis varios varias algunos yesterday last week month ago setiembre septiembre',
  ...DAYS, ...DAYS_EN, ...MONTHS, ...MONTHS_EN,
].join(' ').split(' '));
const GENERIC_RE = new RegExp(`^(?:${ANY_PICTURE}|disenos?|designs?)$`);
const wordsIn = (said) => [...new Set(said.match(/[a-z0-9ñ]{3,}/g) || [])].filter((word) => !COMMON.has(word) && !GENERIC_RE.test(word));

/**
 * @returns {{ finds: boolean, known: boolean, more: boolean, show: boolean, onto: boolean, place: boolean, elsewhere: boolean, pictures: Array<{
 *   sure: boolean, role: 'part'|'look'|null, from: 'USER'|'ASSISTANT'|null, days: [number, number]|null, several: boolean,
 *   said: string, words: string[], thing: string, logo: boolean }> }|null}
 *   finds      it asks for them: «muéstrame», «busca», «¿te acuerdas de…?».
 *   known      they can only be pictures that exist. Without it, the conversation says whether one has to be made.
 *   more       something else has to be done with them: «y ponle un marco».
 *   show       to see them again is all that is asked: `finds` and `known`, without `more`.
 *   onto       something goes on a picture; `place`: the message names that picture, and it is not one from before.
 *   elsewhere  they are in another chat.
 *   Of each one, in the order of the message:
 *   sure   the words can only mean a picture that exists. Without it, one of the person's has to say what the words say.
 *   role   what it is for in a picture: a 'part' of it, its 'look', or null when it is the one that changes.
 *   said   the words that name it; `words`: what may be said of it where it was sent or drawn.
 *   thing  what it has to be: «mi logo» is never the photo of a dog. `logo`: it is the person's logo.
 */
function recalledPictures(text, now = new Date()) {
  const asked = fold(text);
  const said = askedToSee(asked);
  const creates = CREATES_IT_RE.test(said);
  const changes = CHANGES_RE.test(said);
  // «haz en 3D el gato que hicimos ayer»
  const inThreeD = orders3d(text);
  const elsewhere = said.match(ELSEWHERE_RE);
  // Only an order to see a picture may name its format, and most messages are none.
  const isFormatted = () => said === asked && (readFileTypes(text).length > 0 || Boolean(readNewFormat(text)));
  const shows = !creates && said.match(SHOW_RE);
  const verb = shows || (!creates && said.match(HAVE_RE));
  const upTo = (index) => said.slice(0, index).trim();
  const roleAt = (index) => (AS_LOOK_RE.test(upTo(index)) ? 'look' : AS_PART_RE.test(upTo(index)) ? 'part' : null);

  const found = [];
  const add = (pattern, kind, fits = () => true) => {
    for (const match of said.matchAll(pattern)) {
      // «mi logo de la foto que te mandé» is the photo.
      const inner = kind.own || kind.one ? 0 : [...match[0].matchAll(THE_ONE_RE)].at(-1)?.index ?? 0;
      const [start, end] = [match.index + inner, match.index + match[0].length];
      if (!found.some((other) => start < other.end && other.start < end) && fits(match)) found.push({ ...kind, at: match.index, start, end, name: match[1] });
    }
  };
  add(GIVEN_RE, { from: 'USER' });
  add(MADE_RE, { from: 'ASSISTANT' });
  if (!creates) add(DATED_RE, {});
  const nounBefore = (index) => (upTo(index).match(PICTURE_G_RE) || []).at(-1);
  add(GIVEN_ONE_RE, { from: 'USER', one: true }, ({ index }) => nounBefore(index));
  add(MADE_ONE_RE, { from: 'ASSISTANT', one: true }, ({ index }) => nounBefore(index));
  // «explica el algoritmo que hicimos» asks nothing of a picture.
  const isShown = (match) => !OTHER_THING_RE.test(match[0]) && Boolean(verb || changes || inThreeD || ONTO_RE.test(said) || roleAt(match.index)
    || (JOINED_RE.test(upTo(match.index)) && (found.length || said.search(MINE_RE) >= 0)));
  add(GIVEN_THING_RE, { from: 'USER', loose: true }, isShown);
  add(MADE_THING_RE, { from: 'ASSISTANT', loose: true }, isShown);
  if (elsewhere && !creates && !found.length) {
    const named = [...said.matchAll(THE_PICTURE_RE)];
    const nearest = named.filter(({ index }) => index < elsewhere.index).at(-1) || named[0];
    if (nearest) found.push({ at: nearest.index, start: nearest.index, end: nearest.index + nearest[0].length });
  }
  const wanted = verb ? verb[0].length : -1;
  const first = found.find(({ at }) => at === wanted);
  const opens = shows && !first && said.slice(wanted).match(OPENS_PICTURE_RE);
  const formatted = Boolean(first || opens) && isFormatted();
  const finds = Boolean(first || (opens && !formatted && (found.length || !NEW_ONE_RE.test(said.slice(wanted)))));
  const known = finds && (found.length > 0 || said !== asked || FROM_BEFORE_RE.test(said));
  const then = finds ? said.slice(first ? first.end : wanted + opens[0].length) : '';
  const more = finds && (formatted || /^ (?:a|to|into) /.test(then) || MORE_RE.test(then));
  if (!creates) {
    add(MINE_RE, { own: true });
    add(NAMED_RE, { own: true });
  }
  if (finds && !found.some(({ at }) => at === wanted)) found.push({ start: wanted, end: wanted, loose: !known });
  found.sort((a, b) => a.start - b.start);

  const pictures = [];
  found.forEach((one, index) => {
    const { start, end, from = null, name } = one;
    const own = Boolean(one.own) && !finds;
    const before = upTo(start);
    const words = said.slice(start, end);
    // What names it is next to it: «el logo que te pasé para el anuncio del viernes» is not from a Friday.
    const after = said.slice(end, Math.min(end + 45, found[index + 1]?.start ?? Infinity)).split(NEXT_THING_RE)[0].split(MORE_RE)[0];
    const near = words + after;
    const put = Boolean(name) || AS_PART_RE.test(before) || NEW_PICTURE_OF_RE.test(before) || (PERSONAL_A_RE.test(before) && LIVING_RE.test(words));
    const role = AS_LOOK_RE.test(before) ? 'look' : put || USED_LATER_RE.test(said.slice(end)) ? 'part' : INTO_RE.test(before) ? null
      : JOINED_RE.test(before) && pictures.length ? pictures.at(-1).role : own && !changes ? 'part' : null;
    const logo = own && !name && LOGO_RE.test(words);
    // «mi mascota está enferma» is not about a picture, and in «quita mi logo de la foto que te mandé» the photo changes.
    if (own && !put && ((!changes && !logo) || (!role && found.some((other) => !other.own)))) return;
    const noun = one.one ? nounBefore(start) : (words || near).match(PICTURE_RE)?.[0];
    const thing = own ? words.match(OWN_THING_RE)[0].slice(0, 4) : '';
    pictures.push({
      sure: !own && !one.loose && (known || !one.own) && Boolean(noun) && !AMBIGUOUS_RE.test(noun),
      role, from,
      days: own ? null : daysAgo(near, now),
      several: SEVERAL_RE.test(near),
      said: near.trim(),
      words: thing ? [thing, ...(name ? [name] : [])] : wordsIn(one.one ? noun : near),
      thing, logo,
    });
  });
  if (!pictures.length) return null;
  const place = [...said.matchAll(PLACE_RE)].some(({ index, 0: where }) => !found.some(({ start, end }) => index < end && start < index + where.length));
  return { finds, known, more, show: known && !more, onto: place || ONTO_RE.test(said), place, elsewhere: Boolean(elsewhere), pictures };
}

module.exports = { recalledPictures, plain, DAY, DAYS_EN };
