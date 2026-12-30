'use strict';

const sharp = require('sharp');
const { setImmediate: yieldTurn } = require('node:timers/promises');
const { mistakes } = require('./picture-words');

// Conservative, non-generative operation for marks on plain or softly graded
// backdrops. A null result means the selected alpha editor is still needed.
// At most 9 bytes/pixel of JS storage (RGBA, visited, FIFO), plus the codec.
const MAX_PIXELS = 12 * 1024 * 1024;

// Only analyse commands outside literal copy.
const LITERAL = /"([^"\n]+)"|«([^«»\n]+)»|“([^“”\n]+)”|‘([^‘’\n]+)’|(?<![\p{L}\d])'([^'\n]+)'(?![\p{L}\d])/gu;

const REMOVE = /\b(?:(?:quita(?:le|rle|r|me|s)?|quites|elimina(?:le|rle|r|me|s)?|elimines|borra(?:le|r|me)?|borres|remueve(?:le)?|retira(?:le|r)?|saca(?:le|r)?) (?:solo |unicamente )?(?:(?:el|su|este) )?fondo|(?:remove|erase|delete|strip) (?:(?:the|this|its|image|photo) ){0,2}background|background removal)\b/;
const ALPHA = /\b(?:sin (?:el )?fondo|fondo (?:(?:sea|quede) )?(?:totalmente )?transparente|transparente (?:el |su )?fondo|transparent background|background transparent|without (?:a |the )?background|no background)\b/;
const KEEP = /\b(?:no (?:le |me )?(?:quit\w*|elimin\w*|borr\w*|remuev\w*|quiero|hagas|dejes)|sin (?:quitar|eliminar|borrar)|(?:don't|do not|never|without) (?:remov\w*|eras\w*|delet\w*))\b[^.,;]{0,28}\b(?:fondo|background)\b/;
// Another background, not none: «quita el fondo y pon un paisaje», «cambia el
// fondo por uno azul», «quita el fondo y ponlas en una playa».
const PLACE = '(?:paisaje|escena|playa|bosque|ciudad|montanas?|estudio|calle|cielo|mar|desierto|nieve|jardin|parque|selva|espacio|degradado)';
const COLOUR = '(?:blanco|negro|azul|white|black|blue)';
const REPLACE = new RegExp([
  '\\b(?:sustitu\\w*|reemplaz\\w*|replace|swap)\\b',
  `\\b(?:cambia\\w*|change|(?:pon|coloca|agrega|anade)(?:les?|los?|las?)?|(?:poner|colocar|agregar|anadir)(?:les?|los?|las?)?|add|use|set|put)\\b[^.,;]{0,35}\\b(?:otro|uno|fondo|background|new|${PLACE}|${COLOUR})\\b`,
  `\\b(?:(?:pon|coloca|deja|ubica)(?:er|r)?l[oa]s?|(?:put|place|set|leave) (?:it|them|him|her)|(?:esten?|aparezcan?|se vean?)) (?:\\w+ )?(?:en|sobre|in|on|at) (?:${COLOUR}\\b|(?:un[ao]?|el|la|los|las|a|an|the) (?!(?:png|archivo|imagen|foto|file|image)\\b))`,
  '\\b(?:fondo|background) (?:por|con|para poner|with|to) (?!transparen)\\S+',
].join('|'));
const ASK = /^(?:por favor |please )?(?:como (?!portada|banner|cover|miniatura|historia|foto de perfil)|how |explica(?:me)? |ensena(?:me)? |dime como |que (?!(?:(?:el|la|los|las|su) \w+ )?(?:sean?|tengan?|este|esten|queden?)\b)|what |why |por que |tutorial |consejos |pasos |instrucciones |show me how |explain |describe )|\b(?:prompt para|prompt for|tutorial|pasos para|codigo para|script para|instructions for|ideas para|ayuda para aprender)\b/;
const LEARN_OR_DESCRIBE = /\b(?:explicame|me expliques|ensename|me ensenes|dime como|quiero saber|me puedes decir|describe|describeme|puedo aprender|tell me how|explain how)\b|\b(?:dame|haz(?:me)?|genera|quiero|escribe|write|give me) (?:una? |la |el |a |the )?(?:prompt|descripcion|tutorial|texto alternativo|description|alt text|caption|analisis|resumen|ideas?)\b/;
const DECLINE = /^(?:por favor |please )?(?:no (?:me |quiero que )?(?:generes|crees|hagas|edites|dibujes)|(?:don't|do not|never) (?:create|generate|draw|edit))\b/;

function unquoted(text) {
  return String(text ?? '').replace(LITERAL, ' ').replace(/\s+/g, ' ').trim();
}

function normalize(text) {
  return String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/^[¿¡?!\s]+/, '').replace(/[?!.,;:]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function isDiscussion(text) {
  const norm = normalize(unquoted(text));
  return ASK.test(norm) || LEARN_OR_DESCRIBE.test(norm) || DECLINE.test(norm)
    || (KEEP.test(norm) && !/\b(?:cambia|edita|agrega|ponle|change|add)\b/.test(norm));
}

// A cutout may run without generative editing ONLY when the whole request
// is accounted for. Anything left over (another change, target, style,
// dimensions, etc.) belongs to the selected editor.
function backgroundIntent(text) {
  const norm = normalize(unquoted(text)).replace(/\b(?:por ?favor|porfa|please)\b/g, ' ').trim();
  if (!/\b(?:fondo|background)\b/.test(norm)) return null;
  if (isDiscussion(text)) return 'discuss';
  if (KEEP.test(norm)) return null;
  const removal = REMOVE.test(norm);
  if (!removal && !ALPHA.test(norm)) return null;
  if (removal && !ALPHA.test(norm) && REPLACE.test(norm)) return 'replace';
  const remainder = norm.replace(REMOVE, ' ').replace(ALPHA, ' ')
    .replace(/\b(?:y )?(?:conserva|manten) el sujeto original con transparencia real\b/, ' ')
    .replace(/\b(?:(?:y|pero) )?(?:sin (?:tocar|modificar|cambiar|alterar)|no (?:cambies|modifiques|toques|alteres)|manten|conserva|deja(?:r)? solo) (?:el resto|nada mas|el logo(?:tipo)?|la imagen|el texto|todo lo demas)(?: igual| intacto)?\b/, ' ')
    .replace(/\b(?:y )?(?:(?:dame|devuelve(?:me)?|entrega(?:me)?) (?:un |el )?png|deja(?:la|lo)? transparente|con transparencia(?: real)?)\b/g, ' ')
    .replace(/\b(?:puedes|podrias|can you|could you|quiero|necesito|que|solo|solamente|unicamente|ahora|deja(?:la|lo|me)?|haz(?:la|lo)?|pon(?:le)?|con|me|le|a|al|de|del|en|la|el|mi|este|esta|esa|ese|imagen|foto|fotografia|logo|logotipo|archivo|adjunt[ao]|anterior|png|transparente|from|this|the|my|it|image|photo|picture|file|attached|make|with|as|just|only|transparent)\b/g, '')
    .trim();
  if ((!remainder || remainder === 'y') && !String(text).match(LITERAL)) return 'cutout';
  return removal ? 'transparent-edit' : 'alpha';
}

// A new picture with nothing behind it: «un logo sin fondo». What comes after it may tell which background it has not («sin fondo blanco»,
// «sin fondo de flores», «no background clutter»), and «un pozo sin fondo» is a deep one.
const asSaid = (text) => unquoted(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[?!.,;:()¿¡]+/g, ' , ').replace(/[-*_`\s]+/g, ' ').trim()
  .replace(/\btr[a-z]{7,12}\b/g, (word) => (mistakes(word, 'transparente') < 3 && !word.endsWith('cy') ? 'transparente' : word))
  .replace(/\b(?:si|s|sim)n? ?(?:fondo+|fomdo|fndo|fodno|fonod|fonfo)\b/g, 'sin fondo');
const HUE = '(?:blanc|negr|roj|amarill|morad|rosad|dorad|platead|anaranjad)o|gris|azul|verde|naranja|rosa|celeste|lila|violeta|beige|crema|marron|turquesa|fucsia|guinda|cian|magenta';
// Only what can be said of a background: «un gato sin fondo sentado», «una silueta sin fondo negra» and «sin fondo blanco y negro» speak of the thing.
const ANOTHER = `(?:(?:(?:tan|muy|mas|demasiado|un color) )?(?:(?:${HUE})(?! y (?:${HUE}))|(?:${[
  'oscur', 'clar', 'plan', 'lis', 'solid', 'neutr', 'borros', 'ruidos', 'difuminad', 'desenfocad', 'degradad', 'recargad', 'sobrecargad', 'cargad', 'saturad', 'complicad', 'complej', 'desordenad', 'suci', 'fe', 'aburrid',
  'colorid', 'llamativ', 'definid', 'fals', 'urban', 'texturizad', 'cuadriculad', 'estampad', 'abstract', 'iluminad', 'luminos', 'vistos', 'monoton', 'opac', 'geometric', 'fotografic',
].join('|')})o|simple|uniforme|distractor|artificial|natural|musical|marino)`
  + '|con (?:gente|personas?|ruido|objetos?|cosas|distraccion(?:es)?|patron(?:es)?|texturas?)|de (?!(?:una?|unos|unas|el|la|los|las|mis?|sus?|cuerpo|medio|frente|lado|costado|perfil|espaldas?|pie|cerca|lejos|arriba|donde|estilo|tamano|tipo|forma|alta|buena|calidad|\\d+)\\b)[a-z]+)\\b';
const GOES_ON = '(?: ,|$| (?:please|pls|for|with|and|or|on|in|so|that|which|just|only|to|at|flat|style|png|svg|\\d\\w*)\\b)'; // in English its kind comes after it, and any name can be one
const WHOLLY = '(?:(?:100 ?%|todo|total|totalmente|completamente|fully|completely) )?';
const HAS_NONE = new RegExp([
  `sin (?:(?:poner|agregar|anadir|colocar|usar)(?:les?)? )?(?:(?:el|un|ningun|ningun tipo de|nada de|color de) )?(?:fondo|fondos(?! [a-z]+os\\b))\\b(?! ${ANOTHER})`,
  '(?:nada de|no (?:quiero|necesito|hace falta|(?:quiero )?(?:que )?(?:(?:les?|me) )?(?:tengan?|lleven?|haya|uses?|pongas?|agregues?|hagas?|anadas?|coloques?|incluyas?)|(?:debe(?:ria)?|tiene que|puede) (?:tener|llevar)))'
    + ` (?:(?:el|un|ningun|ningun tipo de|color de) )?fondos?\\b(?! (?:transparente|${ANOTHER}))`,
  'sin nada (?:detras|atras|(?:al|en el) fondo)\\b',
  `(?:no|without(?: any| an?| the)?|zero) (?:bg|background|backdrop)s?(?=${GOES_ON})`, 'background ?(?:free|less)\\b',
].map((way) => `\\b${way}`).join('|'), 'g');
const DEEP = /\b(?:pozo|abismo|precipicio|agujero|hoyo|foso|fosa|cueva|caverna|tunel|grieta|sima|barranco|vacio|mar|oceano|lago|laguna|estomago|bolsillo|pit|well|hole|abyss)(?:s|es)?(?: (?!con\b|para\b)[a-z]+){0,3} $/;
const CUT = '(?:pngs?|logos?|logotipos?|isotipos?|imagotipos?|emblemas?|iconos?|stickers?|pegatinas?|calcomanias?|imagen(?:es)?|dibujos?|ilustracion(?:es)?|sellos?|firmas?|marcas? de agua|avatar(?:es)?|cliparts?|vector(?:es)?)';
const IS_CLEAR = new RegExp([
  `fondos? (?:que )?(?:(?:sea|este|quede|vaya|salga|es|en|de|(?:debe(?:ria)?|tiene que) (?:ser|estar|ir|quedar)) )?${WHOLLY}(?:transparente|invisible|png)\\b`,
  '(?:sin|no [a-z]{4,10}) fondos? [^,]{1,40} ,(?: (?:que|sea|quede|este|mejor|sino|solo|pero|y|lo|la|quiero))* transparente(?= ,|$| por)',
  `(?:bg|background|backdrop)s? (?:(?:is|to be|should be|must be|that is) )?${WHOLLY}transparente(?=${GOES_ON})`,
  '(?:bg|background|backdrop)s? (?:removed|erased|deleted)\\b',
  '(?:transparente|see through) (?:back|bg|background|backdrop|png|logo|icon|sticker|emblem|image|picture|illustration|clipart|cutout|stamp|watermark|signature)s?\\b',
  `${CUT} (?:(?:en |en formato |formato )?png )?transparente\\b(?! y (?!(?:un|una|otr[oa]|su|el|la|en|con|que|de|para)\\b))`, `${CUT}\\b[^,]{0,60} , transparente(?= ,|$)`,
  '(?:png|webp|fondo|logo|logotipo|icono|sticker) con transparencias?\\b', 'con transparencias? (?:en (?:formato )?(?:png|webp)|para (?:poner|colocar|pegar|usar|superponer|imprimir|estampar))\\b',
  '(?:png|webp|logo|icon|sticker|file) with (?:(?:an?|full) )?(?:transparency|alpha)\\b',
  '(?:png cut ?outs?|cut ?out png)\\b',
  '(?:centro|interior|medio|center|centre|middle|inside) (?:(?:que )?(?:sea|este|quede|is) )?transparente\\b', 'transparente (?:por dentro|center|centre|middle|inside)\\b',
].map((way) => `\\b${way}`).join('|'), 'g');
const NOT_SO = new RegExp('(?:^| )(?:no|sin|ni|nada|not|never|without|evit[a-z]+|avoid|do(?:es)?n[\'’]t|shouldn[\'’]t|isn[\'’]t)(?: (?:quiero|sea|este|tenga|lleve|salga|quede|venga|vaya|uses?|pongas?|hagas?|debe|tener|ser|con|en|el|la|lo|los|las|un|una|que|de|les?|me'
  + '|an?|the|it|on|in|with|have|has|be|make|making|use|using|want|need|give|put|get)){0,7} $');
const TAKEN_OFF = new RegExp('\\b(?:(?:quit|elimin|borr|remuev|remov|retir|sac)(?!ar |er )[a-z]+ (?:(?:el|su|todo el) )?fondo\\b'
  + `|(?:remov|eras|delet|strip)[a-z]+ (?:(?:the|its|any|all) )?background(?=${GOES_ON}))`, 'g');

/** Where a request says that a picture has nothing behind it, as [start, end] in `said`. */
function bareIn(said) {
  const before = (index) => said.slice(Math.max(0, index - 60), index);
  const found = (how, except) => [...said.matchAll(how)].filter(({ index }) => !except.test(before(index)));
  const stays = REPLACE.test(said) || KEEP.test(said);
  return [...found(HAS_NONE, DEEP), ...found(IS_CLEAR, NOT_SO), ...(stays ? [] : found(TAKEN_OFF, NOT_SO))].map(({ index, 0: words }) => [index, index + words.length]);
}
const wantsNoBackground = (text) => bareIn(asSaid(text)).length > 0;

// Kinds of pictures. The first ones are cut out by their nature; the others have a background of their own.
const KINDS = [
  ['logo', /\b(?:logo|isotip|imagotip|emblem)[a-z]*/g], ['sticker', /\b(?:sticker|pegatina|calcomania|decal)s?\b/g], ['icon', /\b(?:icon|favicon)[a-z]*/g], ['badge', /\b(?:insignia|badge|sello|stamp)s?\b/g],
  ['cover', /\b(?:portada|caratula|cover)s?\b/g], ['poster', /\b(?:afiches?|posters?|cartel(?:es)?|flyers?|volantes?|folletos?|banners?)\b/g], ['card', /\b(?:tarjeta|card|invitacion|invitation)(?:e?s)?\b/g],
  ['photo', /\b(?:foto|photo)[a-z]*/g], ['drawing', /\b(?:dibujo|drawing|ilustracion|illustration)(?:e?s)?\b/g], ['post', /\b(?:posts?|publicacion(?:es)?|historias?|story|stories)\b/g],
  ['menu', /\b(?:menus?|cartas?)\b/g], ['calendar', /\b(?:calendarios?|calendars?)\b/g], ['diploma', /\b(?:diplomas?|certificad[oa]s?|certificates?|credencial(?:es)?)\b/g],
  ['thumbnail', /\b(?:miniatura|thumbnail)s?\b/g], ['label', /\b(?:etiqueta|label)s?\b/g], ['infographic', /\b(?:infografia|infographic|catalogo|catalog)s?\b/g],
];
const CUT_OUT = new Set(['logo', 'sticker', 'icon', 'badge']);
const kindsIn = (said) => KINDS.flatMap(([kind, how]) => [...said.matchAll(how)].map(({ index }) => ({ kind, index }))).sort((a, b) => a.index - b.index);
const OF_ALL = /\b(?:tod[oa]s|amb[oa]s|l[oa]s (?:dos|tres|cuatro|\d+)|cada un[oa]|both|all|each)(?: [a-z]+){0,3} $/;

/**
 * Whether a thing that a request asks for is the one without a background: of «un logo sin fondo y una tarjeta», the logo.
 * @param {string} request
 * @param {string} thing  how it is called, or described
 */
function isWithoutBackground(request, thing) {
  const said = asSaid(request);
  const places = bareIn(said).slice(0, 8); // nobody says it more times
  const all = kindsIn(said);
  const about = new Set(places.flatMap(([start, end]) => {
    if (OF_ALL.test(said.slice(Math.max(0, start - 60), start))) return [];
    const named = all.filter(({ index }) => index < end);
    const clause = said.lastIndexOf(' , ', start);
    return [...named.slice(-1), ...named.filter(({ kind, index }) => index > clause && CUT_OUT.has(kind))].map(({ kind }) => kind);
  }));
  // Nothing else is asked for, or nobody said of which it is.
  if (!about.size || all.every(({ kind }) => about.has(kind))) return places.length > 0;
  return kindsIn(asSaid(thing)).some(({ kind }) => about.has(kind));
}

// What is in one of these is still by itself: «ponle una estrella en la esquina», «en una sola línea», «in a darker green».
const PLACES = '(?:mano|pata|pierna|brazo|oreja|cabeza|ojo|frente|hand|paw|leg|arm|ear|head|eye|esquina|parte|centro|medio(?! del?\\b)|mitad|lado|costado|izquierda|derecha|punta|borde|orilla|base|sol[ao]|linea|curva|circulo|cuadrado|version|formato|tamano|color(?:es)?|tono|estilo|idioma|letras?|texto|tinta|tipografia|fuente|mayusculas?'
  + '|top|bottom|left|right|cent(?:er|re)|middle|corner|side(?! of)|edge|base|single|line|curve|circle|square|font|size|tone|style|colou?r|(?:(?:mas|more|very|muy) )?(?:dark|light|bright|deep|oscur|clar|intens)[a-z]*'
  + `|${HUE}|red|green|blue|gold|yellow|pink|purple|black|white|brown|orange|gr[ae]y)`;
const ONTO = '(?:pon|coloc|muestr|mostr|met|imagin|aplic|integr|peg|simul|dej|haz|hac|ubic|situ|estamp|imprim|pint|dibuj|cuelg|colg|sient|sent|acuest|par|pas|sub|ve)';
const PUT_IN = new RegExp([
  '\\b(?:escena|scene|escenario|paisaje|landscape|entorno|cielo|sky|mock ?up|maqueta|detras|atras|behind|en medio del?|frente a|delante de|encima de|in front of|on top of)\\b', '\\bsobre (?!todo\\b)',
  `\\b(?:en|contra|dentro de|in|on|at|over|against|onto|inside) (?:una?|unos|unas|an?|mis?|my|est[ea]s?|this|these) (?!${PLACES}\\b)[a-z]`,
  // «Ponlo en la playa», «que esté en el bosque», «in the jungle»: it is what goes there, and not something that is put on it («una corona en la cabeza»).
  `(?:^(?:(?:ahora|mejor|now|y|and) )?|\\b(?:${ONTO}[a-z]{0,5}l[oa]s?|(?:est|v|qued|aparezc|salg|se ve)[ea]n?|it|him|her|them) (?:[a-z]+ )?)(?:en|in|on|at|over) (?:el|la|los|las|the) (?!${PLACES}\\b)[a-z]`,
  '(?:^|\\b(?:it|him|her|them) )(?:in|on|at) (?:space|water|snow|grass|stage)\\b', '\\bllev[a-z]+ (?:al?|hasta) ', '\\b(?:camin|corr|vol|vuel|nad|naveg|viaj|pase)[a-z]+ (?:por|en|sobre|through|across|over) ',
].join('|'));
const NAMED = /\b(?:fondos?|background|backdrop)\b/;
const LEFT_AS_IT_IS = /\b(?:sin|no|ni|mant[a-z]+|dej[a-z]+|conserv[a-z]+|keep|leave|without)\b[^,]{0,30}\b(?:fondos?|background|backdrop)\b/;
/**
 * Whether a picture with nothing behind it gets something there: «ponle un fondo azul», «ponlo en una taza».
 * @param {string} text
 * @param {boolean|null} [said]  by somebody who sees the picture; the words say it when nobody did, and always when they name a background
 */
function getsBackground(text, said = null) {
  const words = normalize(unquoted(text));
  return (NAMED.test(words) && !LEFT_AS_IT_IS.test(words)) || (said ?? PUT_IN.test(words));
}

function requiresAlpha(intent) {
  return intent === 'cutout' || intent === 'transparent-edit' || intent === 'alpha';
}

function cutoutEligible({ intent, target, sourceCount, count, selection, mask, operation }) {
  return intent === 'cutout' && operation === 'edit' && !selection && !mask
    && sourceCount === 1 && Number(count ?? 1) === 1
    && (!target || /^(?:(?:el|the) )?(?:fondo|background)(?: transparente)?$/.test(normalize(target)));
}

// At a hard contour the original antialiasing is a mix of the backdrop
// and the next solid pixel. Recover coverage only for a convincing match
// in all three channels. No blur, erosion or recolouring of the interior.
function recoverCoverage(data, pixel, outside, inside) {
  if (data[pixel + 3] !== 255 || data[inside + 3] !== 255) return;
  let dot = 0;
  let contrast = 0;
  for (let c = 0; c < 3; c++) {
    const span = data[inside + c] - data[outside + c];
    dot += span * (data[pixel + c] - data[outside + c]);
    contrast += span * span;
  }
  if (contrast < 64 * 64) return;
  const alpha = dot / contrast;
  if (alpha < 0.08 || alpha >= 0.98) return;
  for (let c = 0; c < 3; c++) {
    const expected = data[inside + c] * alpha + data[outside + c] * (1 - alpha);
    if (Math.abs(data[pixel + c] - expected) > 8) return;
  }
  data.copy(data, pixel, inside, inside + 3);
  data[pixel + 3] = Math.round(255 * alpha);
}

async function cutoutBackground(input, { signal } = {}) {
  signal?.throwIfAborted();
  let decoded;
  try {
    decoded = await sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
      .rotate().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  } catch {
    return null;
  }
  const { data, info: { width, height } } = decoded;
  const size = width * height;
  if (Math.min(width, height) < 8 || Math.max(width, height) > 16384) return null;
  signal?.throwIfAborted();

  const edge = [];
  for (let x = 0; x < width; x++) edge.push(x, size - width + x);
  for (let y = 1; y < height - 1; y++) edge.push(y * width, (y + 1) * width - 1);
  const asPng = () => sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  if (edge.every(i => data[i * 4 + 3] === 0)) {
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 127) return asPng();
    }
    return null;
  }
  // Refuse a busy perimeter, cropped subject, or partial pre-existing mask.
  if (edge.some(i => data[i * 4 + 3] !== 255)) return null;
  const [r, g, b] = [0, 1, 2].map(c => Math.round(edge.reduce((sum, i) => sum + data[i * 4 + c], 0) / edge.length));
  function distance(i) {
    return Math.max(Math.abs(data[i] - r), Math.abs(data[i + 1] - g), Math.abs(data[i + 2] - b));
  }
  const spread = edge.reduce((max, i) => Math.max(max, distance(i * 4)), 0);
  if (spread > 32) return null;

  // Flood only the connected exterior. Never key out matching colours
  // inside closed glyphs, lettering or enclosed regions of the product.
  const threshold = Math.max(12, spread * 2 + 8);
  const visited = new Uint8Array(size);
  // Follow a smooth shadow or gradient beyond the edge range, but never
  // cross a sharp transition or drift indefinitely across a photograph.
  function step(i, j) {
    return Math.max(Math.abs(data[i] - data[j]), Math.abs(data[i + 1] - data[j + 1]), Math.abs(data[i + 2] - data[j + 2]));
  }
  const queue = new Uint32Array(size);
  let tail = 0;
  let uncertain = 0;
  let boundary = 0;
  function visit(i, from) {
    if (visited[i]) return;
    visited[i] = 1;
    const offset = 4 * i;
    const delta = distance(offset);
    if (delta <= threshold || (delta < 96 && step(offset, from * 4) <= 12)) {
      data[offset + 3] = 0;
      queue[tail++] = i;
    } else {
      boundary++;
      if (step(offset, from * 4) < 32) uncertain++;
      // All perimeter pixels fit the edge range, so i is an interior
      // point with an in-bounds neighbour in the direction of the fill.
      recoverCoverage(data, offset, from * 4, (2 * i - from) * 4);
    }
  }
  visit(0, 0);
  for (let head = 0; head < tail; head++) {
    if ((head & 65535) === 0) {
      await yieldTurn();
      signal?.throwIfAborted();
    }
    const i = queue[head];
    if (i % width) visit(i - 1, i);
    if ((i + 1) % width) visit(i + 1, i);
    if (i >= width) visit(i - width, i);
    if (i + width < size) visit(i + width, i);
  }
  // Require a substantial foreground with a distinct, uncomplicated contour.
  // A flat page, weak shadows and textured photos should never pass as logos.
  if (tail < size * 0.04 || tail > size * 0.995 || !boundary
      || uncertain > boundary * 0.35 || boundary > (width + height) * 8) return null;
  signal?.throwIfAborted();
  // A frame around an already transparent hole must not become an empty file.
  let opaque = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 127 && ++opaque >= size * 0.004) return asPng();
  }
  return null;
}

module.exports = { cutoutBackground, backgroundIntent, requiresAlpha, cutoutEligible, wantsNoBackground, isWithoutBackground, getsBackground };
