'use strict';

/**
 * image-directive — pure, dependency-free parser that turns spoken image
 * requests into concrete generation / edit directives.
 *
 * Product goal: the user should be able to say things like
 *   - "dame una imagen vertical de un perro"
 *   - "hazme una imagen orisontal para la portada"   (typo-tolerant)
 *   - "en la imagen cambia el cielo a un atardecer naranja"
 *   - "cambia solo los ojos a color verde"
 * and the agent / image route gets: a clean visual prompt, an exact frame
 * (1:1, 3:4, 16:9, 9:16, …), quality, count, style/type and — for edits —
 * an explicit target + an optional normalized selection region.
 *
 * Everything here is deterministic (no model calls) so it runs on the hot
 * path and is fully unit-testable. A missed spec only degrades to a sane
 * default; it never invents visual content.
 */

const { pictureCount } = require('../media/media-request');

// ── Normalisation (accent + case insensitive, typo-tolerant) ─────────────

function normalizeImageText(text) {
  return String(text == null ? '' : text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // strip combining diacritics
    .replace(/\s+/g, ' ')
    .trim();
}

// Common Spanish typos seen in chat ("dma euna imagen orisailntal",
// "cre aun aimgen de un gato"). Word-boundary anchored so normal words
// are never rewritten. "aun" (aún) is only rewritten before an image noun.
const TYPO_REPLACEMENTS = [
  [/\bdma\b/g, 'dame'],
  [/\beuna\b/g, 'una'],
  [/\biamgen\b/g, 'imagen'],
  [/\baimgen\b/g, 'imagen'],
  [/\bimajen\b/g, 'imagen'],
  [/\bimasgen\b/g, 'imagen'],
  [/\bimgen\b/g, 'imagen'],
  [/\blgoo\b/g, 'logo'],
  [/\bfotto\b/g, 'foto'],
  [/\bimgagen\b/g, 'imagen'],
  [/\bimangen\b/g, 'imagen'],
  [/\bimagne\b/g, 'imagen'],
  [/\boris[a-z]*ntal\b/g, 'horizontal'],
  [/\boriz[a-z]*ntal\b/g, 'horizontal'],
  [/\borizontal\w*/g, 'horizontal'],
  [/\bvertial\b/g, 'vertical'],
  [/\bvertica\b/g, 'vertical'],
  [/\bcmabia\b/g, 'cambia'],
  [/\bcanbia\b/g, 'cambia'],
  [/\bgenra\b/g, 'genera'],
  [/\bcre\b/g, 'crea'],
  // "aun" after stripping accents is also "aún". Only rewrite the article
  // typo when it sits in front of an image noun ("cre aun imagen").
  [/\baun\s+(?=imagen\b)/g, 'una '],
  [/\bmimso\b/g, 'mismo'],
  [/\bseleciona\b/g, 'selecciona'],
  [/\bgeenracion\b/g, 'generacion'],
  // «par aportada» / «para aportada»: the space slipped one letter.
  [/\bpar\s+aportada\b/g, 'para portada'],
  [/\bpar(?:a)?\s+a?portada\b/g, 'para portada'],
  [/\b(?:facebok|facebbok|facbook|facebock|feisbuk|feisbook|face\s+book)\b/g, 'facebook'],
  [/\b(?:rectagulo|retangulo|rectangulo)\b/g, 'rectangulo'],
];

// ── Fuzzy layer: mangled media nouns / create verbs ──────────────────────
// "cre aun aimgen de un gato" must still be an image request. Only tokens
// close (optimal string alignment distance, transpositions count 1) to ONE
// media lexicon word are rewritten; real words in STOP_WORDS never are.
const FUZZY_LEXICON = [
  'imagen', 'imagenes', 'foto', 'fotos', 'fotografia', 'fotografias', 'ilustracion', 'ilustraciones',
  'dibujo', 'dibujos', 'logo', 'logotipo', 'poster', 'afiche', 'retrato', 'pintura', 'sticker',
  'avatar', 'icono', 'portada', 'wallpaper', 'render', 'video', 'videos', 'videoclip', 'animacion',
  'cancion', 'canciones', 'musica', 'melodia', 'audio', 'narracion', 'locucion', 'podcast',
  'crea', 'creame', 'genera', 'generame', 'dibuja', 'dibujame', 'hazme', 'disena', 'diseñame',
  'elabora', 'produce', 'quiero', 'necesito', 'dame', 'ponme',
  'horizontal', 'vertical', 'cuadrada', 'realista', 'caricatura', 'anime', 'acuarela',
];
const FUZZY_STOP_WORDS = new Set([
  'para', 'pero', 'como', 'este', 'esta', 'esto', 'con', 'los', 'las', 'del', 'que', 'una', 'uno',
  'unos', 'unas', 'por', 'sobre', 'entre', 'hasta', 'desde', 'cuando', 'donde', 'gato', 'gata',
  'perro', 'casa', 'auto', 'coche', 'tema', 'texto', 'todo', 'toda', 'nada', 'vida', 'ver', 'dato',
  'datos', 'sino', 'aun', 'aqui', 'algo', 'mira', 'fuera', 'cara', 'foto', 'video', 'audio', 'logo',
  'crea', 'dame', 'haz', 'pon', 'seria', 'serie', 'poema', 'canta', 'cuenta', 'idea', 'ideas',
  // Clitic edit verbs sit one letter from "ponme" (a create verb): rewriting
  // them turned every "ponle un sombrero" into a new generation.
  'ponle', 'ponla', 'ponlo', 'ponles',
  // English media words are already recognised as-is by the lexicons; never
  // rewrite them into their Spanish neighbours ("image" → "imagen" broke
  // English reframe follow-ups).
  'image', 'images', 'photo', 'photos', 'picture', 'pictures', 'drawing', 'drawings', 'illustration',
  'illustrations', 'artwork', 'video', 'videos', 'song', 'songs', 'music', 'audio', 'voice', 'render',
  'poster', 'sticker', 'avatar', 'icon', 'icons', 'cover', 'scene', 'same', 'make', 'create', 'generate',
  'draw', 'design', 'build', 'want', 'need', 'give',
]);
const FUZZY_LEXICON_SET = new Set(FUZZY_LEXICON);

/** Optimal string alignment distance, bounded by `max` (returns max+1 beyond). */
function osaDistanceLe(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows = [];
  for (let i = 0; i <= a.length; i += 1) { rows[i] = [i]; }
  for (let j = 1; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, rows[i - 2][j - 2] + 1);
      rows[i][j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
  }
  return rows[a.length][b.length];
}

function sortedLetters(s) {
  return s.split('').sort().join('');
}

function fuzzyMediaToken(token) {
  // Precision first: 4-letter tokens are too close to real words ("moto"
  // vs "foto"), so they only go through the curated TYPO_REPLACEMENTS.
  if (token.length < 5 || FUZZY_STOP_WORDS.has(token) || FUZZY_LEXICON_SET.has(token)) return null;
  const max = token.length >= 6 ? 2 : 1;
  let hit = null;
  for (const word of FUZZY_LEXICON) {
    if (Math.abs(word.length - token.length) > max) continue;
    const d = osaDistanceLe(token, word, max);
    if (d > max) continue;
    // Distance 2 only for scrambled spellings of the same letters
    // ("aimgen" → "imagen"); "raster" must never become "poster".
    if (d === 2 && sortedLetters(token) !== sortedLetters(word)) continue;
    if (hit && hit !== word) return null; // ambiguous → leave it
    hit = word;
  }
  return hit;
}

// Split / merged create verbs: "cre aun" → "crea un", "crea me" → "creame".
const SPLIT_FIXES = [
  [/\bcre a?un(a|as|os)?\b/g, (m, suf) => `crea un${suf || ''}`],
  [/\bcrea a?un(a|as|os)?\b/g, (m, suf) => `crea un${suf || ''}`],
  [/\bgener a?un(a|as|os)?\b/g, (m, suf) => `genera un${suf || ''}`],
  [/\b(crea|genera|dibuja|haz|disena) me\b/g, (m, v) => `${v}me`],
  [/\bha z(me)?\b/g, (m, me) => `haz${me || ''}`],
];

function canonicalizeImageTypos(normalizedText) {
  let out = ` ${String(normalizedText || '')} `;
  for (const [re, replacement] of TYPO_REPLACEMENTS) {
    out = out.replace(re, ` ${replacement} `);
  }
  for (const [re, fn] of SPLIT_FIXES) out = out.replace(re, fn);
  out = out.replace(/[a-z]{4,}/g, (token) => fuzzyMediaToken(token) || token);
  return out.replace(/\s+/g, ' ').trim();
}

function canonicalText(text) {
  return canonicalizeImageTypos(normalizeImageText(text));
}

const SAME_IMAGE_REF = /\b(?:(?:la|esta|esa|the)\s+misma(?:\s+(?:imagen|foto|fotografia|ilustracion))?|same\s+(?:image|photo|picture)|that\s+same\s+(?:image|photo|picture)|the\s+same\s+(?:image|photo|picture))\b/;
const HAZLA_ORIENTATION = /\b(?:hazla|ponla|pasala|vuelvela|make it|make this)\s+(?:a\s+|en\s+)?(?:vertical|horizontal|cuadrad[oa]|portrait|landscape|square)\b/;
// A reframe needs a spoken ORIENTATION. detectImageFrame also maps visual
// types (logo, avatar, portada, banner…) to frames, so "la misma imagen pero
// con el logo más grande" used to become a square reframe that dropped the
// request.
// «retrato» and «historia» are also image TYPES («mejora este retrato»); they
// only mean a frame in a framing position («pero retrato», «para historias»).
const ORIENTATION_TOKEN_RE = /\b(?:1:1|2:3|3:2|3:4|9:16|4:3|16:9|1x1|2x3|3x2|3x4|9x16|4x3|16x9|vertical(?:es)?|horizontal(?:es)?|cuadrad[oa]s?|portrait|landscape|square|apaisad[oa]s?|panoramic[oa]s?|widescreen|rectangular(?:es)?|mas alto que ancho|mas ancho que alto|(?:pero|en|formato|a|como|modo)\s+retrato|(?:para|formato|en|como|de)\s+(?:histori(?:a|as)|story|stories)|reels?|tiktok|shorts?|formato movil|para movil)\b/;

/** Frame named by the FIRST spoken orientation token, or null. */
function frameFromOrientationToken(norm) {
  const match = String(norm || '').match(ORIENTATION_TOKEN_RE);
  if (!match) return null;
  const token = match[0].replace(/^(?:pero|en|formato|a|como|modo|para|de)\s+/, '').replace('x', ':');
  if (IMAGE_FRAMES[token]) return { frame: token, orientation: IMAGE_FRAMES[token].orientation };
  if (/^(?:histori|story|stories|reel|tiktok|short|formato movil|para movil)/.test(token)) return { frame: '9:16', orientation: 'portrait' };
  if (/^(?:vertical|retrato|portrait|mas alto)/.test(token)) return { frame: '3:4', orientation: 'portrait' };
  if (/^(?:cuadrad|square)/.test(token)) return { frame: '1:1', orientation: 'square' };
  return { frame: '16:9', orientation: 'landscape' };
}

// The user attached an image and wants the result built FROM it ("como esta",
// "con este logo", "de referencia", "basada en esta foto"). Matched on
// canonical text; the caller decides whether an attachment exists.
// A bare "esta imagen" is NOT a cue: "describe esta imagen" / "lee el texto
// de esta foto" are vision questions. The cue needs a comparison, a
// reference word, or a creation verb that takes the attachment as material.
const REFERENCE_IMAGE_NOUN = '(?:logo|logotipo|foto|fotos|fotografia|imagen|imagenes|dibujo|ilustracion|diseno|retrato|captura|screenshot)';
// «como esta» only means «like this one» when it closes the clause or leads
// into a variation («como esta pero…»); «cómo está vestida» is a question.
const REFERENCE_CUE_RE = new RegExp([
  `\\bcomo est[ae]s?(?:\\s+${REFERENCE_IMAGE_NOUN})?(?=\\s*(?:$|[,.;:!?]|\\b(?:pero|con|sin|en|y|para|solo|solamente)\\b))`,
  `\\bcomo es[ae]s?\\s+${REFERENCE_IMAGE_NOUN}\\b`, `\\bcon (?:es[ae]s?|esos|el mismo|la misma|los mismos|las mismas) ${REFERENCE_IMAGE_NOUN}\\b`,
  '\\bigual (?:a|que) est?[ae]s?\\b', '\\bparecid[ao]s? a est?[ae]s?\\b',
  `\\b(?:est[ae]s?|es[ae]s?|la|el|mi|mis)\\s+(?:${REFERENCE_IMAGE_NOUN}\\s+)?(?:de|como) referencia\\b`, '\\badjunt[ao]s? (?:de|como) referencia\\b',
  '\\bbasad[ao]s? en (?:est[ae]s?|es[ae]s?|mi|mis)\\b', '\\ba partir de (?:est[ae]s?|es[ae]s?|mi|mis)\\b',
  `\\bcon (?:este|esta|estos|estas|mi|mis) ${REFERENCE_IMAGE_NOUN}\\b`,
  `\\busando (?:est?[ae]|la|el|mi)\\b.{0,24}\\b${REFERENCE_IMAGE_NOUN}\\b`,
  `\\b(?:crea(?:me)?|genera(?:me)?|haz(?:me)?|hag(?:a|ame)|dibuja(?:me)?|disena(?:me)?|elabora(?:me)?|make|create|generate|draw|design)\\b[^.]{0,60}\\b(?:de|con|sobre|desde) (?:est?[ae]|mi) ${REFERENCE_IMAGE_NOUN}\\b`,
  '\\blike this(?:\\s+(?:one|photo|image|picture|logo))?(?=\\s*(?:$|[,.;:!?]|\\b(?:but|with|without|in|and)\\b))', '\\bbased on (?:this|that|the|my)\\b', '\\bas (?:a )?reference\\b',
  '\\bfrom (?:this|my) (?:photo|image|picture|logo)\\b', '\\bwith (?:this|my) (?:logo|photo|image|picture|drawing)\\b',
  '\\b(?:make|create|generate|draw|design)\\b[^.]{0,60}\\b(?:this|my) (?:logo|photo|image|picture|drawing)\\b',
].join('|'));
// Greetings and indirect questions share the words of the comparison cue.
const REFERENCE_CUE_QUESTION_FRAME_RE = /\b(?:hola|buenas|buenos dias|buenas tardes|buenas noches|hey|hi|hello|que tal|dime|cuentame|explicame|saber|se|sabes|sabe|ver|mira|pregunto|i|we|you|they|do you|really)\b[^a-z0-9]*\b(?:como est[ae]s?|like this)\b/;
// A text deliverable built FROM the picture («haz un resumen de esta imagen»)
// is a vision answer, never an image to edit.
const TEXT_DELIVERABLE_NOUN = '(?:resumen(?:es)?|lista(?:do)?s?|informes?|reportes?|tablas?|analisis|descripcion(?:es)?|textos?|transcripcion(?:es)?|traduccion(?:es)?|documentos?|explicacion(?:es)?|titulos?|nombres?|ideas|preguntas?|respuestas?|cuentos?|poemas?|caption|summary|summaries|list|report|table|description|analysis|transcription|translation|explanation|story|poem|titles?|names?|questions?)';
const TEXT_DELIVERABLE_CUE_RE = new RegExp(`\\b(?:crea(?:me)?|genera(?:me)?|haz(?:me)?|hag(?:a|ame)|elabora(?:me)?|dame|escribe(?:me)?|redacta(?:me)?|make|create|generate|write|give me)\\b[^.]{0,40}\\b${TEXT_DELIVERABLE_NOUN}\\b`);

/** True when the request leans on an attached image as its reference. */
function detectReferenceCue(text) {
  const norm = canonicalText(text);
  if (!norm || REFERENCE_CUE_QUESTION_FRAME_RE.test(norm) || TEXT_DELIVERABLE_CUE_RE.test(norm)) return false;
  return REFERENCE_CUE_RE.test(norm);
}

// A creation request whose material is the attachment and whose DELIVERABLE
// has its own shape («crea un banner con este logo»): the output frame comes
// from the deliverable, never from the reference's pixels.
const FRAMED_DELIVERABLE_RE = /\b(banners?|portadas?|covers?|cabeceras?|encabezados?|posters?|carteles|cartel|flyers?|afiches?|miniaturas?|thumbnails?|wallpapers?|fondos? de pantalla|histori(?:a|as)|story|stories|reels?|avatar(?:es)?|iconos?|icons?|stickers?|fotos? de perfil|profile pictures?)\b/;
const FOLLOWUP_DELIVERABLE_PREP_RE = /\b(?:como|para|en formato|convertirl[oa] en|pasarl[oa] a|adaptarl[oa] (?:a|para)|as a|into a)\s+(?:una?\s+|la\s+|el\s+|mi\s+)?(banners?|portadas?|covers?|cabeceras?|encabezados?|posters?|carteles|cartel|flyers?|afiches?|miniaturas?|thumbnails?|wallpapers?|fondos? de pantalla|histori(?:a|as)|story|stories|reels?|avatar(?:es)?|iconos?|icons?|stickers?|fotos? de perfil|profile pictures?)\b/;

function deliverableNounToFrame(noun) {
  if (/^(?:histori|story|stories|reel)/.test(noun)) return { frame: '9:16', orientation: 'portrait', deliverable: noun };
  if (/^(?:avatar|icon|sticker|foto|profile)/.test(noun)) return { frame: '1:1', orientation: 'square', deliverable: noun };
  return { frame: '16:9', orientation: 'landscape', deliverable: noun };
}

function detectReferenceDeliverableFrame(text) {
  const norm = canonicalText(text);
  if (!norm || !detectReferenceCue(text) || !REFERENCE_CREATE_VERB_RE.test(norm)) return null;
  const withoutMaterial = norm.replace(new RegExp(`\\b(?:con|de|usando|from|with|sobre|desde|a partir de|basad[ao]s? en)\\s+(?:este|esta|estos|estas|mi|mis|this|my|la|el)\\s+${REFERENCE_IMAGE_NOUN}\\b`, 'g'), ' ');
  const match = withoutMaterial.match(FRAMED_DELIVERABLE_RE);
  if (!match) return null;
  return deliverableNounToFrame(match[1]);
}

/**
 * Conversational deliverable adaptation of an existing chat image
 * («quiero el gato como portada de Facebook», «ahora para historia de Instagram»):
 * requires an explicit conversion preposition (`como`, `para`, `en formato`,
 * `as a`, `into a`) so object mentions inside a scene («con el logo más grande»)
 * never accidentally reframe the image.
 */
function detectFollowupDeliverableFrame(text) {
  const norm = canonicalText(text);
  if (!norm || /\b(?:inserta(?:r)?|pega(?:r)?|incrusta(?:r)?|adjunta(?:r)?)\b/.test(norm)) return null;
  const match = norm.match(FOLLOWUP_DELIVERABLE_PREP_RE);
  if (!match) return null;
  return deliverableNounToFrame(match[1]);
}

// The user names the PREVIOUS image as the thing to edit while attaching a
// new one ("ponle este logo a la imagen anterior"): the new file is a
// reference, the chat's last image is the canvas.
// Explicit words for the chat's previous image («la imagen anterior», «la
// que generaste», «the previous image»).
const PREVIOUS_IMAGE_EXPLICIT_RE = new RegExp([
  '\\b(?:la|a la|en la|de la|sobre la|al|el) (?:imagen|foto|fotografia|ilustracion|dibujo|resultado)(?: que)? (?:anterior|de antes|de arriba|previ[ao]|generad[ao]|ultim[ao]|generaste|hiciste|creaste|editaste|me diste)\\b',
  // «a la misma» only with «a»: «en la misma posición / esquina» is a place
  // inside the current picture, never the previous image.
  '\\bla ultima (?:imagen|foto)\\b', '\\ba la (?:misma|anterior|de antes|de arriba|que (?:generaste|hiciste|creaste|editaste))\\b',
  '\\b(?:en|sobre) la (?:anterior|de antes|de arriba|que (?:generaste|hiciste|creaste|editaste))\\b', '\\bal resultado (?:anterior|de antes)\\b',
  '\\bthe (?:previous|last|earlier) (?:image|picture|photo|one)\\b', '\\bthe (?:image|picture|photo) (?:you (?:generated|made|created)|from before)\\b',
].join('|'));
// Object clitic = the previous image, demonstrative = the new upload:
// "hazla como esta foto", "ponle este logo a la camiseta". Only holds with
// ONE upload: with two («ponle este logo a la foto») the destination is the
// other attachment, not the chat's previous image.
const PREVIOUS_IMAGE_CLITIC_RE = new RegExp([
  '\\b(?:hazl[ao]|ponl[ao]|dejal[ao]|vuelvel[ao])\\b[^.]{0,40}\\b(?:como|igual a|igual que|parecid[ao] a) (?:est[ae]s?|es[ae]s?)\\b',
  `\\bponl[eo]\\b[^.]{0,30}\\b(?:este|esta|mi) ${REFERENCE_IMAGE_NOUN}\\b[^.]{0,40}\\b(?:a la|al|en la|en el|sobre la|sobre el)\\b`,
].join('|'));
const PREVIOUS_IMAGE_CUE_RE = new RegExp(`${PREVIOUS_IMAGE_EXPLICIT_RE.source}|${PREVIOUS_IMAGE_CLITIC_RE.source}`);

// «el fondo de la imagen anterior», «como la imagen anterior», «con los colores
// de la que generaste»: it lends something; the picture just sent is the canvas.
const BORROWS_FROM_PREVIOUS_RE = /\b(?:(?:el |la |los |las )?(?:mism[oa]s? )?(?:fondo|estilo|color(?:es)?|paleta|tipografia|letras?|marco|diseno|formato|luz|iluminacion|pose|ropa|logo|texto|tamano) (?:de|que(?: hay| esta)? en)|como|igual (?:que|a)|parecid[oa]s? a|similar(?:es)? a|al estilo de|(?:in the )?style of|like) (?:la|el|the) (?:(?:ultima|previous|last|earlier) )?(?:(?:imagen|foto|fotografia|ilustracion|dibujo|resultado|image|picture|photo)\b|(?:anterior|de antes|de arriba|que (?:generaste|hiciste|creaste|editaste))\b)/;
const CHANGES_ITS_PART_RE = /\b(?:cambi|reempla[zc]|quit|sustitu|borr|elimin|corrig|edit|modific|mejor|arregl|change|replace|remove)\w* (?:el |la |los |las |the )?\w+ (?:de|of|in|en) (?:la|el|the) /;

// «la primera imagen», «the second photo»: a specific OTHER image the user
// selects, never the previous one.
const ORDINAL_IMAGE_SELECTOR_RE = new RegExp(`\\b(?:la|el|a la|al|en la|de la) (?:primer[ao]|segund[ao]|tercer[ao]|cuart[ao]|quint[ao]|penultim[ao]|otr[ao]) (?:${REFERENCE_IMAGE_NOUN})\\b|\\bthe (?:first|second|third|other) (?:image|picture|photo)\\b`);

/**
 * True when the instruction targets the chat's previous image. `strict`
 * (callers with two or more uploads) accepts only the explicit words: the
 * clitic form «ponle este logo a la foto» then names the other upload.
 */
function detectPreviousImageCue(text, { strict = false } = {}) {
  const norm = canonicalText(text);
  if (!norm || ORDINAL_IMAGE_SELECTOR_RE.test(norm)) return false;
  // With an upload beside it («strict»), «ponle a esta foto el fondo de la
  // imagen anterior» works on the upload.
  if (strict) {
    // «cambia el fondo de la imagen anterior por esta foto» does work on it.
    const borrowed = CHANGES_ITS_PART_RE.test(norm) ? norm : norm.replace(BORROWS_FROM_PREVIOUS_RE, ' ');
    return PREVIOUS_IMAGE_EXPLICIT_RE.test(borrowed);
  }
  return PREVIOUS_IMAGE_CUE_RE.test(norm);
}

/**
 * A frame the user actually SPOKE («vertical», «9:16», «cuadrada»), as
 * opposed to one inferred from a visual type («logo» → 1:1): the latter must
 * never re-frame an edit of an existing image.
 */
function detectSpokenImageFrame(text) {
  const norm = canonicalText(text);
  if (!norm) return null;
  return frameFromOrientationToken(norm);
}

/**
 * "la misma imagen pero vertical" — keep the scene, change only the frame.
 * Not a new generation. Returns the detected frame or null.
 */
function detectImageReframe(text) {
  const norm = canonicalText(text);
  if (!norm) return null;
  // The spoken orientation decides («hazla horizontal con el logo» is 16:9,
  // not the logo's square).
  const frame = frameFromOrientationToken(norm);
  if (!frame) return null;
  if (SAME_IMAGE_REF.test(norm) || HAZLA_ORIENTATION.test(norm) || /^(?:ahora|ahora en|now|now in)\s+(?:formato\s+)?(?:vertical|horizontal|\d+:\d+)(?:\s+(?:por favor|porfavor|please))?[.!]?$/i.test(norm)) return frame;
  return null;
}

// What only goes along with the frame, once the words that name it are gone:
// the picture itself, courtesy, where it will be seen, and filling the new
// space without losing anything.
const REFRAME_FILLER_RE = /\b(?:ahora|now|pero|but|en|in|a|to|al|formato|format|tamano|orientacion|proporcion|la|el|lo|los|las|misma|mismo|mismas|mismos|imagen|imagenes|foto|fotos|fotografia|ilustracion|image|photo|picture|por|favor|porfavor|porfa|please|gracias|thanks|puedes|podrias|can|could|you|(?:pas|haz|pon|vuelv|dej|cambi|conviert)[aeo]?(?:l[ao])?|(?:pas|cambi|dej)arl[ao]|(?:hac|pon)erl[ao]|convertirl[ao]|make|turn|into|it|this|that|the|same|esa|ese|esta|este|y|and|con|with|de|del|version|quiero|necesito|mejor|tambien|que|sea|quede|se|vea|dame|hazme|me|un|una|otra|otro|ponme|igual|solo|solamente|para|for|mi|my|celular|movil|telefono|phone|pantalla|instagram|whatsapp|facebook|youtube|publicacion|post|estados?|(?:sin|que no se) (?:cort|recort|estir|deform|pierd|perd)\w*|(?:manten|conserv|extend|extiend|ampli|complet|rellen)\w*(?: (?:el|la|los|las|mas|todo|the))*(?: (?:fondo|escena|colores|background|scene|colors))?|todo|nada|resto|demas)\b/g;

/** What a message asks besides the new frame: «hazla vertical y en 3d» → «3d». */
function besidesTheFrame(text) {
  return canonicalText(text)
    .replace(SAME_IMAGE_REF, ' ')
    .replace(HAZLA_ORIENTATION, ' ')
    .replace(ORIENTATION_TOKEN_RE, ' ')
    .replace(REFRAME_FILLER_RE, ' ')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The new frame when nothing else is asked, so every pixel of the picture can
 * stay. «Hazla vertical y en 3d» draws the picture again.
 */
function detectFrameOnly(text) {
  return besidesTheFrame(text) ? null : detectImageReframe(text);
}

function resolveReframeDirective(text, aspectRatio) {
  const detected = (aspectRatio && detectImageFrame(aspectRatio)) || detectImageReframe(text) || detectImageFrame(text);
  const ratio = detected && detected.frame ? detected.frame : '3:4';
  const orientation = detected && detected.orientation ? detected.orientation : 'portrait';
  const composition = (IMAGE_FRAMES[ratio] && IMAGE_FRAMES[ratio].prompt) || 'vertical portrait composition';
  const parts = [
    `Professionally reframe THIS exact photograph to a ${composition} (${ratio}).`,
    'Keep the same scene, subjects, location, lighting, weather, colors, camera style and identity.',
    'Do not invent a different place, person, animal or subject.',
    'Extend ONLY the transparent canvas outside the source photograph. Never crop, stretch or replace the existing photograph.',
    'Complete the surrounding scene naturally without borders, blank margins or duplicate subjects. The protected original area stays unchanged.',
    'Photorealistic continuity with the source image.',
  ];
  const instruction = String(text || '').trim();
  if (instruction && besidesTheFrame(text)) parts.push(`Besides the new frame, apply this request inside the same scene: "${instruction.slice(0, 500)}".`);
  const prompt = parts.join(' ');
  return {
    prompt,
    instruction,
    operation: 'reframe',
    frame: ratio,
    orientation,
    aspectRatio: TOOL_ORIENTATION_FOR_FRAME[ratio] || 'portrait',
    scope: 'whole',
    confidence: 'high',
  };
}

/** Fix known chat typos inside an original-cased string (for prompts). */
function fixKnownTypos(originalText) {
  let out = String(originalText == null ? '' : originalText);
  for (const [re, replacement] of TYPO_REPLACEMENTS) {
    out = out.replace(new RegExp(re.source, 'gi'), replacement);
  }
  return out.replace(/\s+/g, ' ').trim();
}

// ── Frames ────────────────────────────────────────────────────────────────

const IMAGE_FRAMES = {
  '1:1': { orientation: 'square', prompt: 'square 1:1 composition' },
  '2:3': { orientation: 'portrait', prompt: 'vertical 2:3 portrait composition' },
  '3:2': { orientation: 'landscape', prompt: 'horizontal 3:2 landscape composition' },
  '3:4': { orientation: 'portrait', prompt: 'vertical 3:4 portrait composition' },
  '4:3': { orientation: 'landscape', prompt: 'horizontal 4:3 composition' },
  '9:16': { orientation: 'portrait', prompt: 'story 9:16 vertical composition' },
  '16:9': { orientation: 'landscape', prompt: 'panoramic 16:9 cinematic composition' },
};

const TOOL_ORIENTATION_FOR_FRAME = {
  '1:1': 'square',
  '2:3': 'portrait',
  '3:4': 'portrait',
  '9:16': 'portrait',
  '3:2': 'wide',
  '4:3': 'wide',
  '16:9': 'wide',
};

/**
 * Detect an explicit frame / orientation in free text.
 * @returns {{frame: string, orientation: 'square'|'portrait'|'landscape'}|null}
 */
function detectImageFrame(text) {
  const norm = canonicalText(text);
  if (!norm) return null;

  const colon = norm.match(/\b(1:1|2:3|3:2|3:4|9:16|4:3|16:9)\b/);
  if (colon) {
    const frame = colon[1];
    return { frame, orientation: IMAGE_FRAMES[frame].orientation };
  }
  const cross = norm.match(/\b(1x1|2x3|3x2|3x4|9x16|4x3|16x9)\b/);
  if (cross) {
    const frame = cross[1].replace('x', ':');
    return { frame, orientation: IMAGE_FRAMES[frame].orientation };
  }

  // Full-screen vertical surfaces → tall 9:16.
  if (/\b(histori(?:a|as)|story|stories|reels?|tiktok|status|shorts?|(?:para|de) (?:el |mi )?(?:movil|celular|telefono)|formato movil)\b/.test(norm)) {
    return { frame: '9:16', orientation: 'portrait' };
  }
  if (/\b(?:fondos? de (?:pantalla|escritorio)|wallpapers?)\b/.test(norm) && /\b(?:escritorio|pc|computadora|laptop|monitor|desktop)\b/.test(norm)) {
    return { frame: '16:9', orientation: 'landscape' };
  }
  // Generic vertical / portrait → 3:4.
  if (/\b(vertical|retrato|portrait|mas alto que ancho)\b/.test(norm)) {
    return { frame: '3:4', orientation: 'portrait' };
  }
  // Square marks (profile pictures, logos, avatars, icons).
  if (/\b(cuadrad[oa]s?|square|post de instagram|foto de perfil|avatar|logo|logotipo|icono)\b/.test(norm)) {
    return { frame: '1:1', orientation: 'square' };
  }
  // Horizontal / landscape / rectangular / social-wide → 16:9.
  if (/\b(rectangular(?:es)?|horizontal(?:es)?|apaisad[oa]s?|panoramic[oa]s?|landscape|widescreen|para youtube|youtube|miniatura|thumbnail|portada|portadas|facebook|banner|banners|cover|cabecera|encabezado|cartel|carteles|flyer|flyers|poster|posters|afiche|afiches|mas ancho que alto)\b/.test(norm)) {
    return { frame: '16:9', orientation: 'landscape' };
  }

  return null;
}

// ── Quality ───────────────────────────────────────────────────────────────

function detectImageQuality(text) {
  const norm = canonicalText(text);
  if (!norm) return null;
  if (/\b(4k|ultra hd|ultra alta|calidad maxima|maxima calidad)\b/.test(norm)) return '4K';
  if (/\b(2k|hd|alta calidad|alta resolucion|alta definicion|high quality|muy nitid[oa]|super nitid[oa])\b/.test(norm)) return '2K';
  if (/\b(1k|calidad media|media calidad|standard|estandar)\b/.test(norm)) return '1K';
  if (/\b(512px|baja calidad|calidad baja|borrador|rapida|low)\b/.test(norm)) return '512px';
  return null;
}

function toolQualityFor(appQuality) {
  return appQuality === '2K' || appQuality === '4K' ? 'hd' : 'standard';
}

// ── Count ─────────────────────────────────────────────────────────────────

/** How many images the user asked for (2..5), or null when unspecified or singular. */
function detectImageCount(text) {
  const count = pictureCount(fixKnownTypos(text));
  return count && Math.min(5, count);
}

// ── Style + image type ────────────────────────────────────────────────────

const STYLE_KEYWORDS = [
  ['realistic', /\b(realista|realist|fotorrealista|fotorealista|hiperrealista|photorealistic)\b/],
  ['photographic', /\b(fotografic[oa]|fotografia|photographic|photo style)\b/],
  ['anime', /\b(anime|manga|cel shaded)\b/],
  ['digital-art', /\b(arte digital|digital art|render 3d|\b3d\b|ilustracion digital)\b/],
  ['oil-painting', /\b(oleo|oil painting|pintura al oleo)\b/],
  ['line-art', /\b(line art|boceto|sketch|dibujo a lapiz|tinta)\b/],
  ['natural', /\b(natural|luz natural|estilo natural)\b/],
];

/** Map free text to one of the generate_image style keys, or null. */
function detectImageStyle(text) {
  const norm = canonicalText(text);
  if (!norm) return null;
  for (const [key, re] of STYLE_KEYWORDS) {
    if (re.test(norm)) return key;
  }
  return null;
}

/** A look for the whole picture, by what makes it recognisable: the name alone barely changes a photo. */
const LOOKS = [
  [/\b(?:realistas?|fotorrealistas?|hiperrealistas?|foto real|photorealistic|realistic)\b/, 'a photograph: real materials and textures, natural light and depth of field, plainly not a drawing'],
  [/\b(?:3d|tres dimensiones|tridimensional(?:es)?)\b/, 'a polished 3D render: a solid digital model in three-quarter view with sculpted volume, smooth materials, studio light, a soft shadow and a clean background, plainly not a photograph'],
  [/\b(?:anime|manga)\b/, 'an anime illustration: clean ink outlines, cel shading, expressive features and vivid colours'],
  [/\b(?:caricaturas?|cartoons?|dibujos? animados?)\b/, 'a cartoon: bold outlines, simplified exaggerated shapes and flat bright colours'],
  [/\b(?:acuarelas?|watercolou?rs?)\b/, 'a watercolour painting: translucent washes, soft edges that bleed and visible paper grain'],
  [/\b(?:oleo|oil painting)\b/, 'an oil painting: thick visible brushstrokes, rich layered colour and canvas texture'],
  [/\b(?:bocetos?|a lapiz|sketch|pencil)\b/, 'a pencil sketch: graphite lines and hatching on white paper, without colour'],
  [/\b(?:comics?|historietas?)\b/, 'a comic book panel: heavy ink lines, halftone dots and flat saturated colours'],
  [/\b(?:pixel art|pixelad[oa]s?)\b/, 'pixel art: a coarse visible grid of square pixels and a small palette'],
  [/\b(?:plastilina|arcilla|clay)\b/, 'a clay model: rounded shapes made by hand, matte colours and studio light'],
];
// «ponle un título en 3d», «el fondo en acuarela», «solo la cara»: a part.
// «que no parezca 3d», «quítale el efecto 3d»: not wanted.
const NOT_THE_WHOLE_PICTURE_RE = /\b(?:textos?|titulos?|letras?|letreros?|logos?|nombres?|frases?|numeros?|fondos?|solo|solamente|text|titles?|letter(?:s|ing)?|background|only|just)\b|\b(?:agreg|anad|insert|coloc|quit|elimin|remov)\w*|\b(?:ponles?|add|put|no|sin|menos|nunca|not|without|less)\b/;
// «esta caricatura en una foto realista»: what the picture is now.
const WHAT_IT_IS_NOW_RE = /\b(?:est[aeo]s?|es[aeo]s?|mis?|el|la|los|las|this|these|the|my)\s+(?:\w+\s+)?(?:3d|anime|manga|caricaturas?|cartoons?|dibujos? animados?|acuarelas?|bocetos?|sketch|comics?|historietas?)\b/g;

/** The look a message asks for the whole picture («en 3d», «como anime»), or null. */
function wholeLook(text) {
  const norm = canonicalText(text);
  if (NOT_THE_WHOLE_PICTURE_RE.test(norm)) return null;
  const wanted = norm.replace(WHAT_IT_IS_NOW_RE, ' ');
  return LOOKS.find(([re]) => re.test(wanted))?.[1] || null;
}

const IMAGE_TYPES = [
  ['photo', /\b(foto(?:s|grafia)?s?|photograph|photo)\b/, 'photograph'],
  ['illustration', /\b(ilustracion(?:es)?|illustration)\b/, 'detailed illustration'],
  ['drawing', /\b(dibujo(?:s)?|drawing)\b/, 'clean drawing'],
  ['logo', /\b(logos?|logotipos?)\b/, 'minimal logo design, vector style, centered, no background clutter'],
  ['poster', /\b(posters?|cartel(?:es)?|flyers?|afiches?)\b/, 'poster composition with a bold layout'],
  ['portrait', /\b(retrato(?:s)?)\b/, 'portrait'],
  ['landscape', /\b(paisaje(?:s)?)\b/, 'landscape scene'],
  ['avatar', /\b(avatar(?:es)?|foto de perfil)\b/, 'centered avatar portrait'],
  ['sticker', /\b(stickers?|pegatinas?)\b/, 'die-cut sticker with a thick white outline'],
  ['wallpaper', /\b(wallpapers?|fondo de pantalla)\b/, 'wallpaper composition, no text'],
  ['cover', /\b(portada(?:s)?|cover|banner|banners|cabecera|miniatura|thumbnail)\b/, 'wide cover composition with space for a title'],
  ['infographic', /\b(infografi(?:a|as)|infographics?)\b/, 'structured infographic layout with clear visual modules'],
  ['diagram', /\b(diagrama(?:s)?|esquema(?:s)?|mapa(?:s)? mental(?:es)?|schematics?)\b/, 'clean schematic diagram with clear visual hierarchy'],
  ['packaging', /\b(empaque(?:s)?|packaging|envase(?:s)?)\b/, 'commercial packaging design presentation'],
  ['ui', /\b(interfaz|dashboard|wireframe|ui mockup|app screen)\b/, 'clean digital interface presentation'],
];

/** Detect the kind of visual requested (logo, poster, photo, …). */
function detectImageType(text) {
  const norm = canonicalText(text);
  if (!norm) return null;
  for (const [type, re, descriptor] of IMAGE_TYPES) {
    if (re.test(norm)) return { type, descriptor };
  }
  return null;
}

// ── Command stripping (keeps the original casing / accents) ──────────────

const COMMAND_POLITE = new Set(['por', 'favor', 'porfa', 'please']);
const COMMAND_ADDRESS = new Set(['oye', 'sira', 'siragpt']);
const COMMAND_VERBS = new Set([
  'dame', 'deme', 'crea', 'creame', 'genera', 'generame', 'haz', 'hazme',
  'disena', 'disename', 'dibuja', 'dibujame', 'quiero', 'necesito', 'pon',
  'ponme', 'prepara', 'preparame', 'elabora', 'elaborame', 'make', 'create', 'generate',
]);
const COMMAND_ARTICLES = new Set(['una', 'un', 'unas', 'unos', 'la', 'el', 'las', 'los', 'esta', 'este', 'esto']);
const COMMAND_NOUNS = new Set([
  'imagen', 'imagenes', 'foto', 'fotos', 'fotografia', 'ilustracion', 'ilustraciones',
  'dibujo', 'dibujos', 'logo', 'poster', 'image', 'images', 'photo', 'photos', 'picture',
]);
const COMMAND_PREPS = new Set(['de', 'del', 'sobre', 'acerca', 'con', 'que', 'sea', 'muestre']);

const EDIT_PREFIX_SKIPS = new Set(['en', 'de', 'sobre', 'la', 'esta', 'este', 'esto', 'esa', 'ese', 'the', 'this', 'that']);

// Compare tokens ignoring surrounding punctuation ("favor," → "favor") so
// the word alignment with the original text survives chat punctuation.
function tokenKey(word) {
  return String(word || '').replace(/^[^a-z0-9:]+|[^a-z0-9:]+$/g, '');
}

function splitWords(text) {
  return String(text || '').split(/\s+/).filter(Boolean);
}

/**
 * Remove a leading spoken command wrapper ("dame una imagen de …",
 * "por favor créame una foto …") while preserving the original casing and
 * accents of the remaining visual description.
 */
function stripImageCommand(originalText) {
  const original = String(originalText == null ? '' : originalText).trim();
  if (!original) return '';
  const canon = canonicalText(original);
  const origWords = splitWords(original);
  const canonWords = splitWords(canon).map(tokenKey);
  if (!origWords.length || origWords.length !== canonWords.length) return original;

  let i = 0;
  const take = (set) => {
    if (i < canonWords.length && set.has(canonWords[i])) {
      i += 1;
      return true;
    }
    return false;
  };

  // Optional politeness / address: "por favor", "oye sira,".
  while (take(COMMAND_POLITE) || take(COMMAND_ADDRESS)) { /* consume */ }
  // One command verb is required for this to be a wrapper.
  if (!take(COMMAND_VERBS)) return original;
  // Allow a trailing "que + verb" form ("quiero que me crees" is rare).
  if (canonWords[i] === 'que' && COMMAND_VERBS.has(canonWords[i + 1])) {
    i += 2;
  }
  take(COMMAND_ARTICLES);
  take(COMMAND_NOUNS);
  take(COMMAND_PREPS);

  if (i <= 0 || i >= origWords.length) return original;
  return origWords.slice(i).join(' ').trim() || original;
}

/** Remove a leading existing-image reference for edits ("en la imagen …"). */
function stripEditPrefix(originalText) {
  const original = String(originalText == null ? '' : originalText).trim();
  if (!original) return '';
  const canon = canonicalText(original);
  const origWords = splitWords(original);
  const canonWords = splitWords(canon).map(tokenKey);
  if (!origWords.length || origWords.length !== canonWords.length) return original;

  let i = 0;
  while (i < canonWords.length && EDIT_PREFIX_SKIPS.has(canonWords[i])) i += 1;
  if (i > 0 && i < canonWords.length && COMMAND_NOUNS.has(canonWords[i])) {
    i += 1;
    const rest = origWords.slice(i).join(' ').trim();
    return rest || original;
  }
  return original;
}

// ── Edit parsing ──────────────────────────────────────────────────────────

const EDIT_OPERATION_PATTERNS = [
  ['remove-background', /\b(quit(?:a|ale|ar|emos)|elimin(?:a|ale|ar)|borr(?:a|ale|ar)|remove|erase)\b.{0,24}\b(fondo|background)\b|\bsin fondo\b|\bbackground removal\b/],
  ['remove', /\b(quit(?:a|ale|ar|emos)|elimin(?:a|ale|ar)|borr(?:a|ale|ar)|remove|erase|delete)\b/],
  ['add', /\b(agreg(?:a|ale|ar|ame)|anad(?:e|ele|ir)|add|incluy(?:e|a)|suma(?:le)?|ponle)\b/],
  ['change', /\b(cambi(?:a|ale|ar|emos)|modific(?:a|ame|ar)|conviert(?:e|elo|ela)|transforma|haz(?:la|lo|me)?|vuelv(?:e|elo|ela)|pon|change|modify|turn into|make it)\b/],
  ['recolor', /\b(colore(?:a|ar)|pint(?:a|alo|ala|ar)|tin(?:e|ta)|recolor|colorize)\b/],
  ['restyle', /\b(estilo|style|restyle|filtros?|blanco y negro|blanco-y-negro|vintage|cinematic[oa])\b/],
  ['retouch', /\b(retoc(?:a|ame|ar)|mejor(?:a|ame|ar)|restaur(?:a|ame|ar)|retouch|enhance|improve|upscal|escal(?:a|ar)|aclar(?:a|ar)|oscurec(?:e|er)|nitidez)\b/],
  ['crop', /\b(recort(?:a|ame|ar)|encuadr(?:a|ar)|crop|reframe)\b/],
  ['rotate', /\b(volte(?:a|ar)|gir(?:a|ar)|rot(?:a|ar)|flip|rotate)\b/],
];

const WHOLE_IMAGE_TARGET = /^(la|esta|este|esto|esa|ese|aquella|the|this|that)\s+(imagen|imagenes|foto|fotos|fotografia|ilustracion|dibujo|images?|photos?|pictures?)$/;

function cleanTargetPhrase(phrase) {
  return String(phrase || '')
    .replace(/^[“"‘'(\[]+/, '')
    .replace(/[”"’'().,;:!\]?]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * Parse a natural-language edit into { operation, target, replacement, scope }.
 * Scope is 'target-only' when the user says "solo …" / "only …", 'target'
 * when a target was found without an exclusivity marker, and 'whole' for
 * global operations with no detectable target.
 */
function parseImageEdit(text) {
  const stripped = stripEditPrefix(text);
  const norm = canonicalText(stripped);
  if (!norm) return { operation: null, target: null, replacement: null, scope: 'whole', confidence: 'low' };

  let operation = null;
  for (const [name, re] of EDIT_OPERATION_PATTERNS) {
    if (re.test(norm)) {
      operation = name;
      break;
    }
  }
  if (!operation) return { operation: null, target: null, replacement: null, scope: 'whole', confidence: 'low' };

  const onlyScope = /\b(solo|solamente|unicamente|exclusivamente|only|just)\b/.test(norm);

  // Replacement: the phrase after a / en / por / con / to / into / with.
  let replacement = null;
  const replacementMatch = norm.match(/\b(?:a|en|por|con|como|to|into|with)\s+([a-z0-9][a-z0-9\s'&\-.,]{1,80})$/);
  if (replacementMatch && !/^(la imagen|esta foto|the image)\b/.test(replacementMatch[1])) {
    replacement = cleanTargetPhrase(replacementMatch[1]);
  }

  // Target: noun phrase right after the operation verb, up to the
  // replacement preposition or the end of the sentence. Verb stems consume
  // their inflection AND attached clitics ("quítale" → "quita"+"le",
  // "cámbiale" → "cambia"+"le", "ponle" → "pon"+"le").
  let target = null;
  const verbMatch = norm.match(/\b(quit|elimin|borr|agreg|anad|incluy|cambi|modific|convirt|transform|color|pint|retoc|mejor|restaur|recort|encuadr|volt|gir|rot|pon|haz|vuelv|aclar|oscurec|escal|remove|eras|delet|add|chang|modif|make|turn|recolor|retouch|enhanc|upscal|crop)[a-z]*\s*(solo|solamente|unicamente|only|just)?\s*([a-z0-9][a-z0-9\s'&\-]{1,60}?)(?=\s+(?:a|en|por|con|como|to|into|with|de la imagen|de esta foto)\b|$)/);
  if (verbMatch) {
    let candidate = cleanTargetPhrase(verbMatch[3] || verbMatch[2]);
    // "hazla como esta foto" / "ponle … a la imagen anterior": a comparison
    // or the previous image is never the PART being edited.
    if (candidate && (/^(?:como|like)\b/.test(candidate) || PREVIOUS_IMAGE_CUE_RE.test(` ${candidate}`))) candidate = '';
    if (candidate && !WHOLE_IMAGE_TARGET.test(candidate) && candidate !== 'fondo' && candidate !== 'background') {
      target = candidate;
    } else if (operation === 'remove-background') {
      target = 'el fondo';
    }
  }

  if (operation === 'remove-background' && !target) target = 'el fondo';

  const scope = onlyScope ? 'target-only' : (target ? 'target' : 'whole');
  return {
    operation,
    target,
    replacement: replacement || null,
    scope,
    confidence: target || replacement ? 'high' : 'medium',
  };
}

// ── Selection normalisation ───────────────────────────────────────────────

const NAMED_REGIONS = {
  'top-left': { x: 0, y: 0, width: 50, height: 50 },
  'top-right': { x: 50, y: 0, width: 50, height: 50 },
  'bottom-left': { x: 0, y: 50, width: 50, height: 50 },
  'bottom-right': { x: 50, y: 50, width: 50, height: 50 },
  top: { x: 0, y: 0, width: 100, height: 50 },
  bottom: { x: 0, y: 50, width: 100, height: 50 },
  left: { x: 0, y: 0, width: 50, height: 100 },
  right: { x: 50, y: 0, width: 50, height: 100 },
  center: { x: 25, y: 25, width: 50, height: 50 },
};

function round1(n) {
  return Math.round(n * 10) / 10;
}

function normalizeBoxNumbers(box) {
  if (!box || typeof box !== 'object') return null;
  const x = Number(box.x ?? box.left);
  const y = Number(box.y ?? box.top);
  const width = Number(box.width ?? box.w);
  const height = Number(box.height ?? box.h);
  if (![x, y, width, height].every(Number.isFinite)) return null;

  // Accept fractions (0..1) or percentages (0..100). A box is read as
  // fractions when every value fits in [0,1] and at least one value is a
  // non-integer — plus the {0,0,1,1} full-frame shorthand. Anything else
  // (e.g. {0,0,100,40}) is percentages.
  const inUnitRange = [x, y, width, height].every((n) => n >= 0 && n <= 1);
  const hasFraction = [x, y, width, height].some((n) => !Number.isInteger(n));
  const isFullFrame = x === 0 && y === 0 && width === 1 && height === 1;
  const scale = inUnitRange && (hasFraction || isFullFrame) ? 100 : 1;
  const nx = x * scale;
  const ny = y * scale;
  const nw = width * scale;
  const nh = height * scale;
  if (nx < 0 || ny < 0 || nw <= 0 || nh <= 0) return null;
  if (nx > 100 || ny > 100 || nx + nw > 100.001 || ny + nh > 100.001) return null;
  return { x: round1(nx), y: round1(ny), width: round1(nw), height: round1(nh) };
}

/**
 * Normalise a user selection into a provider-safe contract.
 * Accepts boxes (fractions or 0..100 percentages), named regions
 * ("top-left", "center", …), labels ("el cielo") and mask refs.
 * Returns { ok:true, selection } or { ok:false, error }.
 */
function normalizeImageSelection(selection) {
  if (selection == null) return { ok: false, error: 'empty selection' };
  if (typeof selection === 'string') {
    const label = selection.trim().slice(0, 80);
    if (!label) return { ok: false, error: 'empty selection label' };
    if (Object.prototype.hasOwnProperty.call(NAMED_REGIONS, label.toLowerCase())) {
      return { ok: true, selection: { kind: 'box', ...NAMED_REGIONS[label.toLowerCase()], label } };
    }
    return { ok: true, selection: { kind: 'label', label } };
  }
  if (typeof selection !== 'object') return { ok: false, error: 'unsupported selection' };

  const kind = String(selection.kind || '').toLowerCase();
  if ((!kind || kind === 'box') && (selection.x !== undefined || selection.left !== undefined || selection.box)) {
    const box = normalizeBoxNumbers(selection.box || selection);
    if (!box) return { ok: false, error: 'invalid box selection' };
    const out = { kind: 'box', ...box };
    if (typeof selection.label === 'string' && selection.label.trim()) out.label = selection.label.trim().slice(0, 80);
    return { ok: true, selection: out };
  }
  if (kind === 'region' || (!kind && typeof selection.region === 'string')) {
    const name = String(selection.region || selection.label || '').toLowerCase().trim();
    if (!Object.prototype.hasOwnProperty.call(NAMED_REGIONS, name)) return { ok: false, error: 'unknown region' };
    return { ok: true, selection: { kind: 'box', ...NAMED_REGIONS[name], label: name } };
  }
  if (kind === 'label') {
    const label = String(selection.label || '').trim().slice(0, 80);
    if (!label) return { ok: false, error: 'empty selection label' };
    return { ok: true, selection: { kind: 'label', label } };
  }
  if (kind === 'mask') {
    const ref = String(selection.ref || selection.maskId || '').trim().slice(0, 200);
    if (!ref) return { ok: false, error: 'empty mask reference' };
    return { ok: true, selection: { kind: 'mask', ref } };
  }
  return { ok: false, error: 'unsupported selection' };
}

/** The zone the person marked: a box, a named part or a painted mask. */
function zoneClause({ selection = null, hasMask = false, maskBounds = null, language = 'es' }) {
  if (selection) return selectionClause(selection, language);
  if (!hasMask) return '';
  const where = maskBounds && Number.isFinite(maskBounds.x) && Number.isFinite(maskBounds.width)
    ? ` (x=${maskBounds.x}%, y=${maskBounds.y}%, width=${maskBounds.width}%, height=${maskBounds.height}%)`
    : '';
  return language === 'en'
    ? ` Apply the edit ONLY inside the provided precision mask${where}; keep everything outside the mask pixel-identical.`
    : ` Aplica la edición SOLO dentro de la máscara de precisión proporcionada${where}; conserva todo lo que quede fuera píxel por píxel.`;
}

function selectionClause(selection, language) {
  if (!selection) return '';
  const en = language === 'en';
  if (selection.kind === 'box') {
    const where = `x=${selection.x}, y=${selection.y}, width=${selection.width}, height=${selection.height} (percent 0-100, origin top-left)`;
    const what = selection.label ? ` ("${selection.label}")` : '';
    return en
      ? ` Apply the edit ONLY inside the selected region${what} at ${where}; do not modify anything outside that region.`
      : ` Aplica la edición SOLO dentro de la región seleccionada${what} en ${where}; no modifiques nada fuera de esa región.`;
  }
  if (selection.kind === 'label') {
    return en
      ? ` Apply the edit only to "${selection.label}"; keep everything else exactly the same.`
      : ` Aplica la edición solo en "${selection.label}"; conserva todo lo demás exactamente igual.`;
  }
  if (selection.kind === 'mask') {
    return en
      ? ' Apply the edit only inside the provided mask; keep everything outside the mask pixel-identical.'
      : ' Aplica la edición solo dentro de la máscara proporcionada; conserva todo lo que quede fuera píxel por píxel.';
  }
  return '';
}

// The creation verbs media-intent routes with, plus «usa / use»: a verb added
// there reaches the reference-preservation clause here too.
const REFERENCE_CREATE_VERB_RE = new RegExp(`\\b(?:${require('./media-intent')._internal.CREATE_VERB_SOURCE}|us(?:a|ando)|use|using)\\b`);

function pickEditLanguage(instruction) {
  const norm = canonicalText(instruction);
  const spanish = /\b(el|la|los|las|una|para|cambia|quita|fondo|cielo|imagen|foto|haz|pon)\b/.test(norm);
  if (spanish) return 'es';
  const english = /\b(the|this|that|remove|change|background|image|photo|make)\b/.test(norm);
  return english ? 'en' : 'es';
}

// ── Public resolvers ──────────────────────────────────────────────────────

/**
 * Resolve a free-text generation request. Explicit overrides always win;
 * spoken context fills the gaps.
 */
function resolveGenerationDirective(text, overrides = {}) {
  const original = String(text == null ? '' : text).trim();
  const frame = detectImageFrame(original);
  const qualityApp = detectImageQuality(original);
  const count = detectImageCount(original);
  const styleKey = detectImageStyle(original);
  const type = detectImageType(original);
  const cleaned = fixKnownTypos(stripImageCommand(original) || original);

  const coerceOrientation = (value) => {
    const v = String(value || '').trim().toLowerCase();
    if (['square', 'wide', 'portrait'].includes(v)) return v;
    if (v === 'landscape' || v === 'horizontal') return 'wide';
    if (v === 'vertical') return 'portrait';
    if (Object.prototype.hasOwnProperty.call(TOOL_ORIENTATION_FOR_FRAME, v)) return TOOL_ORIENTATION_FOR_FRAME[v];
    return null;
  };

  const aspectRatio = coerceOrientation(overrides.aspectRatio)
    || (frame ? TOOL_ORIENTATION_FOR_FRAME[frame.frame] : null)
    || 'square';

  const qualityOverride = String(overrides.quality || '').trim();
  const quality = ['standard', 'hd'].includes(qualityOverride.toLowerCase())
    ? qualityOverride.toLowerCase()
    : toolQualityFor(qualityApp || '2K');

  const styleOverride = String(overrides.style || '').trim();
  const style = styleOverride || styleKey || 'vivid';

  const parts = [cleaned];
  if (type && !canonicalText(cleaned).includes(type.type)) parts.push(type.descriptor);
  if (frame) parts.push(`Image framing requirement: ${IMAGE_FRAMES[frame.frame].prompt}.`);
  const prompt = parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 4000) || original;

  return {
    prompt,
    subject: cleaned,
    style,
    aspectRatio,
    quality,
    frame: frame ? frame.frame : null,
    orientation: frame ? frame.orientation : null,
    qualityApp,
    count: Number.isInteger(overrides.count) && overrides.count >= 1
      ? Math.min(5, overrides.count)
      : (count || 1),
    imageType: type ? type.type : null,
  };
}

/**
 * Resolve a free-text edit into a provider-safe instruction that keeps the
 * change scoped (explicit target / selection wins, spoken target otherwise).
 */
function resolveEditDirective(instruction, opts = {}) {
  const original = String(instruction == null ? '' : instruction).trim();
  const parsed = parseImageEdit(original);
  const explicitTarget = String(opts.target || '').trim();
  const resolvedTarget = (explicitTarget || parsed.target || '').slice(0, 120) || null;

  let selection = null;
  if (opts.selection !== undefined && opts.selection !== null) {
    const normalized = normalizeImageSelection(opts.selection);
    if (normalized.ok) selection = normalized.selection;
  }

  const language = pickEditLanguage(original);
  // «crea un banner con este logo»: the attachment is material for a NEW
  // layout, so the deliverable noun is never the part being edited and the
  // clause asks for a new composition instead of preserving the old one.
  const deliverable = explicitTarget ? null : detectReferenceDeliverableFrame(original);
  const target = deliverable ? (explicitTarget || null) : resolvedTarget;
  const hasMask = Boolean(opts.hasMask || opts.maskDataUrl);
  const maskBounds = opts.maskBounds && typeof opts.maskBounds === 'object' ? opts.maskBounds : null;
  let intentPlan = null;
  try {
    intentPlan = require('../media/image-intent-planner').classifyImageIntent(original, {
      hasSourceImage: true,
      hasMask,
      hasSelection: Boolean(selection),
      isReplyToImage: Boolean(opts.isReplyToImage),
    });
  } catch (_) { /* optional planner */ }

  const look = selection || hasMask || explicitTarget ? null : wholeLook(original);
  let prompt = original;
  if (deliverable) {
    prompt += language === 'en'
      ? ` Use the attached image as material: keep its identity and colors and build a new ${deliverable.deliverable} composition (${deliverable.frame}) around it.`
      : ` Usa la imagen adjunta como material: conserva su identidad y colores y construye alrededor de ella una nueva composición de ${deliverable.deliverable} (${deliverable.frame}).`;
  } else if (look) {
    prompt += ` Redraw the whole picture as ${look}. The change has to be plain at first glance; keep who or what appears recognisable.`;
  } else if (intentPlan && intentPlan.isCompoundEdit && !explicitTarget) {
    // Compound multi-clause edit ("cambia el cielo a naranja y agrega un pájaro"):
    // never narrow the focus clause to only the first clause; preserve every delta.
    const numbered = intentPlan.deltas.map((delta, i) => `(${i + 1}) ${delta}`).join('; ');
    prompt += language === 'en'
      ? ` Apply ALL requested edits faithfully: ${numbered}. Keep every unmentioned part of the image identical (subject identity, composition, lighting and background).`
      : ` Aplica TODOS los cambios solicitados fielmente: ${numbered}. Conserva todo lo demás exactamente igual (identidad del sujeto, composición, iluminación y fondo).`;
  } else if (target && parsed.operation !== 'remove-background') {
    prompt += language === 'en'
      ? ` Focus the change on ${target}; keep the rest of the image exactly the same (composition, colors, background, lighting and all other elements).`
      : ` Enfoca el cambio en ${target}; conserva el resto de la imagen exactamente igual (composición, colores, fondo, iluminación y todos los demás elementos).`;
  } else if (parsed.operation === 'remove-background') {
    prompt += language === 'en'
      ? ' Remove the background completely and keep the main subject unchanged.'
      : ' Quita el fondo por completo y conserva el sujeto principal sin cambios.';
  } else if (!target && detectReferenceCue(original) && (REFERENCE_CREATE_VERB_RE.test(canonicalText(original)) || !parsed.operation)) {
    // "genera una imagen como esta pero con fondo azul": a creation verb
    // with the attachment as its reference. The provider only receives the
    // identity contract when there are several images, so a single
    // reference needs it spelled out or the subject gets reinvented.
    prompt += language === 'en'
      ? ' Use the attached image as the reference: keep its subject, identity, composition and style, and apply only the requested variation; do not reinvent the subject.'
      : ' Usa la imagen adjunta como referencia: conserva su sujeto, identidad, composición y estilo, y aplica solo la variación pedida; no reinventes el sujeto.';
  }
  prompt += zoneClause({ selection, hasMask, maskBounds, language });
  prompt = prompt.replace(/\s+/g, ' ').trim().slice(0, 4000) || original;

  return {
    prompt,
    instruction: original,
    operation: parsed.operation,
    target,
    replacement: parsed.replacement,
    scope: selection || hasMask ? 'selection' : parsed.scope,
    selection,
    hasMask,
    intent: intentPlan ? intentPlan.intent : null,
    deltas: intentPlan ? intentPlan.deltas : [original],
    confidence: parsed.confidence,
  };
}

module.exports = {
  IMAGE_FRAMES,
  fuzzyMediaToken,
  osaDistanceLe,
  normalizeImageText,
  canonicalizeImageTypos,
  fixKnownTypos,
  detectImageFrame,
  detectImageQuality,
  toolQualityFor,
  detectImageCount,
  detectImageStyle,
  detectImageType,
  stripImageCommand,
  stripEditPrefix,
  parseImageEdit,
  normalizeImageSelection,
  zoneClause,
  wholeLook,
  resolveGenerationDirective,
  resolveEditDirective,
  detectImageReframe,
  detectFrameOnly,
  resolveReframeDirective,
  detectReferenceCue,
  detectPreviousImageCue,
  detectSpokenImageFrame,
  detectReferenceDeliverableFrame,
  detectFollowupDeliverableFrame,
  pickEditLanguage,
};
