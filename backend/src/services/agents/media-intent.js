'use strict';

/**
 * media-intent — deterministic, bilingual (ES/EN) detector that maps a
 * chat message to a concrete media-generation INTENT and extracts the
 * SPECS the user stated in natural language.
 *
 * Product goal: when a user types in the chat bar things like
 *   - "créame una imagen de un gato astronauta, estilo realista, vertical"
 *   - "hazme un video de 15 segundos en formato 9:16, cinematográfico"
 *   - "necesito un audio narrando este texto"
 *   - "genérame una canción de 3 minutos estilo lofi"
 * the agentic runtime should (a) load + call the RIGHT tool and (b) call
 * it with the parameters the user already gave — without the user having
 * to pick a tool manually in the UI.
 *
 * This module is PURE and dependency-free so it runs on the hot path of
 * every create-type chat turn and is unit-testable in isolation. It does
 * NOT call any model. It produces a high-confidence hint that biases the
 * agent's tool choice and pre-fills the parameters extracted from the
 * prompt. The agent still owns the final tool call, so a missed spec only
 * degrades to the tool's own default — never to a wrong deliverable.
 *
 * Design notes:
 * - Recall over precision: a missed media request means the user gets text
 *   instead of the asset they asked for, which defeats the feature. A loose
 *   match merely loads a few extra tools, which the agent ignores.
 * - Detection priority is VIDEO → MUSIC → AUDIO → IMAGE. Video wins over
 *   music so "video musical" / "videoclip" routes to the video tool; music
 *   wins over the generic "audio" noun so "audio de una canción" is a song.
 */

const { pictureRequest, pictureCount, recordingRequest, asksForWords, turnsIntoText, onlyAsksPicture } = require('../media/media-request');
const { alsoOrders3d } = require('../media/model-request');

// ── Text normalisation (accent + case insensitive) ───────────────────────

function normalize(text) {
  return String(text == null ? '' : text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, ''); // strip combining diacritics
}

// Lazy, one-way dependency on the image-directive parser (it is pure and
// dependency-free, so this cannot cycle). Used for typo-tolerant canonical
// text plus exact frames / counts / edit targets in image intents.
let imageDirectiveMod = null;
function getImageDirective() {
  if (!imageDirectiveMod) imageDirectiveMod = require('./image-directive');
  return imageDirectiveMod;
}

/** Accent/case-normalised text with common chat typos canonicalised. */
function canonicalNorm(text) {
  return getImageDirective().canonicalizeImageTypos(normalize(text));
}

/**
 * The message asks for a new picture. A message that only names one («cuál es
 * la respuesta de la imagen») is about a picture that exists.
 */
const asksForPicture = (raw, norm) => pictureRequest(raw).asks || pictureRequest(norm).asks;
/** «una imagen», and nothing else, is worth a question. */
const pictureConfidence = (raw, norm) => (asksForPicture(raw, norm) ? 'high' : pictureRequest(norm).bare ? 'medium' : 'low');

/**
 * high: the order is for a recording («hazme un video de…»); low: it is for
 * something else («dame el resumen del video», «un ensayo sobre la música») or
 * a question; medium: only the noun, or «narra este texto».
 */
function recordingConfidence(raw, norm) {
  if (QUESTION_START.test(norm) || MEDIA_IDEATION_OR_LEARNING.test(norm)) return 'low';
  if (recordingRequest(raw) || recordingRequest(norm)) return 'high';
  if (/\b(?:en voz alta|out loud|aloud)\b/.test(norm)) return 'medium';
  return CREATE_VERB.test(norm) || asksForWords(raw) ? 'low' : 'medium';
}

// «una miniatura para mi video», «una imagen de una banda de música»: what the
// picture is for or shows, not another recording to make.
const RECORDING_COMPLEMENT_RE = /\b(?:de|del|para|con|en|sobre|of|for|with|about)\s+(?:(?:un|una|el|la|mi|tu|su|the|my|a|an)\s+)?(?:[a-z]+\s+){0,2}(?:videos?|videoclips?|clips?|reels?|cancion(?:es)?|musica|music|songs?|podcasts?|audios?)\b/g;

// ── Media-kind lexicons (matched against the normalised text) ────────────
// Word-boundary anchored so "video" does not fire on "videojuego" and
// "foto" does not fire on "fotosintesis".

const VIDEO_NOUNS = /\b(videos?|videoclips?|clips?|reels?|cortometrajes?|animaciones?|animacion|gifs?|metraje|trailer|teaser)\b/;
const MUSIC_NOUNS = /\b(canciones?|cancion|musica|music|melodi(?:a|as)|instrumental(?:es)?|soundtracks?|banda sonora|jingles?|tema musical|temas musicales|beats?|songs?|tune)\b/;
const AUDIO_NOUNS = /\b(audios?|voz|voces|narracion(?:es)?|narra|locucion(?:es)?|podcasts?|voiceover|voice over|audiolibros?|dictado|tts|speech|doblaje|voz en off)\b/;
const IMAGE_NOUNS = /\b(imagen(?:es)?|imagenes|fotos?|fotografias?|fotografia|ilustracion(?:es)?|ilustracion|dibujos?|logos?|logotipos?|posters?|afiches?|renders?|retratos?|wallpapers?|fondo de pantalla|pinturas?|stickers?|avatares?|avatar|iconos?|portadas?|images?|image|photos?|pictures?|drawings?|illustrations?|artwork)\b/;

// A create / transform verb makes the intent unambiguous. Bilingual stems.
const CREATE_VERB = /\b(cr[ée]a(?:me|r|las?|los?)?|cre[ée]me|gener(?:a|ame|ar|en?|alas?)|haz(?:me|melo|lo|los|las)?|hag(?:a|ame|amos)|elabor(?:a|ame|ar)|dibuj(?:a|ame|ar)|dise[nñ](?:a|ame|ar|o)|compon(?:e|me|er|gas)|produce|produce?me|prepar(?:a|ame)|construy(?:e|eme)|quiero|necesito|dame|ponme|pon|crea\b|make|create|generate|draw|compose|produce|design|build|render|i want|i need|give me)\b/;
const QUESTION_START = /^[\s¿?]*(?:que|what|como|how|por que|why|cual|cuanto|cuando)\b/;
const DRAW_VERB_ONLY = /\b(?:dibuj(?:a|ame|amelo|ar)|pint(?:a|ame)|ilustr(?:a|ame)|draw(?:\s+me)?|sketch|paint(?:\s+me)?)\b/;
const MEDIA_IDEATION_OR_LEARNING = /\b(?:ideas?|consejos?|tips?|sugerencias?|guiones?|guion|scripts?|storyboards?|tutorial(?:es)?|aprender|aprende|ensename|explicame)\b.{0,50}\b(?:videos?|videoclips?|clips?|reels?)\b|\b(?:videos?|videoclips?|clips?|reels?)\b.{0,50}\b(?:ideas?|consejos?|tips?|sugerencias?|guiones?|guion|scripts?|storyboards?|tutorial(?:es)?|aprender)\b/;

// ── Word-number maps (ES + EN), common values only ───────────────────────

const WORD_NUMBERS = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6,
  siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, quince: 15,
  veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60,
  noventa: 90, ciento: 100, cien: 100,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12,
};

const NUM_TOKEN =
  '(?:\\d+(?:[.,]\\d+)?|un|uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veinte|treinta|cuarenta|cincuenta|sesenta|noventa|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen)';

function tokenToNumber(tok) {
  if (tok == null) return null;
  const t = String(tok).trim().replace(',', '.');
  if (/^\d+(?:\.\d+)?$/.test(t)) return parseFloat(t);
  return Object.prototype.hasOwnProperty.call(WORD_NUMBERS, t) ? WORD_NUMBERS[t] : null;
}

const HARD_MAX_SECONDS = 3600; // 1h ceiling — callers clamp tighter per tool.

/**
 * Parse a duration expressed in natural language into seconds.
 * Understands: "3 minutos", "30 segundos", "2 min y 30 seg", "1:30",
 * "minuto y medio", "media hora", "dos minutos", "90s".
 * @returns {number|null} seconds, or null when no duration is stated.
 */
function parseDurationSeconds(normText) {
  // Strip common aspect-ratio tokens first so "9:16" / "16:9" are NOT
  // misread as MM:SS clock durations (9:16 → 556s would be wrong).
  const t = normText.replace(/\b(?:16:9|9:16|4:3|3:4|21:9|1:1|2:1|3:2|4:5|5:4)\b/g, ' ');

  // Clock form MM:SS (e.g. "1:30", "03:00").
  const clock = t.match(/\b(\d{1,3}):([0-5]\d)\b/);
  if (clock) {
    return Math.min(parseInt(clock[1], 10) * 60 + parseInt(clock[2], 10), HARD_MAX_SECONDS);
  }

  let total = 0;
  let found = false;

  // Idiomatic fractions.
  if (/\bminuto y medio\b/.test(normText)) { total += 90; found = true; }
  if (/\bmedio minuto\b/.test(normText)) { total += 30; found = true; }
  if (/\bmedia hora\b/.test(normText)) { total += 1800; found = true; }
  if (/\bhora y media\b/.test(normText)) { total += 5400; found = true; }

  // Hours.
  const hoursRe = new RegExp(NUM_TOKEN + '\\s*(?:horas?|hrs?)\\b', 'g');
  for (const m of t.matchAll(hoursRe)) {
    const n = tokenToNumber(m[0].replace(/\s*(?:horas?|hrs?)\b/, '').trim());
    if (n != null) { total += n * 3600; found = true; }
  }

  // Minutes.
  const minRe = new RegExp(NUM_TOKEN + '\\s*(?:minutos?|mins?)\\b', 'g');
  for (const m of t.matchAll(minRe)) {
    const n = tokenToNumber(m[0].replace(/\s*(?:minutos?|mins?)\b/, '').trim());
    if (n != null) { total += n * 60; found = true; }
  }

  // Seconds.
  const secRe = new RegExp(NUM_TOKEN + '\\s*(?:segundos?|segs?|seconds?|secs?)\\b', 'g');
  for (const m of t.matchAll(secRe)) {
    const n = tokenToNumber(m[0].replace(/\s*(?:segundos?|segs?|seconds?|secs?)\b/, '').trim());
    if (n != null) { total += n; found = true; }
  }

  if (!found || total <= 0) return null;
  return Math.min(Math.round(total), HARD_MAX_SECONDS);
}

/**
 * Detect a requested aspect ratio / orientation.
 * @returns {'vertical'|'horizontal'|'square'|null}
 */
function detectOrientation(normText) {
  if (/\b(9:16|9x16|vertical|retrato|portrait|tiktok|reels?|histori(?:a|as)|story|stories|para movil|formato movil)\b/.test(normText)) return 'vertical';
  if (/\b(16:9|16x9|horizontal|apaisad[oa]s?|panoramic[oa]s?|landscape|widescreen|para youtube|youtube|rectangular(?:es)?|facebook|portada|banner|cover|cabecera|miniatura|thumbnail|cartel|flyer|poster|afiche)\b/.test(normText)) return 'horizontal';
  if (/\b(1:1|1x1|cuadrad[oa]s?|square|post de instagram)\b/.test(normText)) return 'square';
  if (/\b(4:3)\b/.test(normText)) return 'standard';
  return null;
}

/**
 * Resolve a free-text image request to a concrete aspect-ratio key that the
 * image-generation route understands ('1:1','2:3','3:2','3:4','9:16','4:3',
 * '16:9'), or null when the user did not describe a shape/orientation.
 *
 * This lets a plain message like "una imagen rectangular para facebook" or
 * "un retrato vertical" drive the generated frame, instead of always falling
 * back to the picker's default. Explicit ratio tokens win; then platform
 * presets (stories/tiktok → tall, facebook/youtube/banner → wide); then the
 * generic shape words. "rectangular" maps to landscape (the common intent,
 * e.g. a Facebook post).
 */
function resolveImageAspectRatio(text) {
  // Single source of truth lives in image-directive.js (typo-tolerant and
  // shared with the agent tools); this wrapper preserves the public API and
  // its exact return contract (concrete ratio or null).
  try {
    const detected = getImageDirective().detectImageFrame(text);
    return detected ? detected.frame : null;
  } catch {
    return null;
  }
}

function resolveVideoAspectRatio(text) {
  const norm = normalize(text);
  if (!norm) return null;

  const colon = norm.match(/\b(1:1|9:16|16:9|4:3|3:4|21:9)\b/);
  if (colon) return colon[1];
  const cross = norm.match(/\b(1x1|9x16|16x9|4x3|3x4|21x9)\b/);
  if (cross) return cross[1].replace('x', ':');

  if (/\b(cuadrad[oa]s?|square|post de instagram|feed de instagram)\b/.test(norm)) return '1:1';
  if (/\b(vertical(?:es)?|retrato|portrait|tiktok|reels?|histori(?:a|as)|story|stories|shorts?|para movil|formato movil|mas alto que ancho)\b/.test(norm)) return '9:16';
  if (/\b(rectangular(?:es)?|horizontal(?:es)?|apaisad[oa]s?|panoramic[oa]s?|landscape|widescreen|youtube|miniatura|thumbnail|banner|portada|cover|cabecera|mas ancho que alto)\b/.test(norm)) return '16:9';
  if (/\b(cinema|cinematico|cinematografico|ultrawide|panavision)\b/.test(norm)) return '21:9';

  return null;
}

const ORIENTATION_TO_IMAGE = { vertical: 'portrait', horizontal: 'wide', square: 'square', standard: 'square' };
const ORIENTATION_TO_VIDEO = { vertical: '9:16', horizontal: '16:9', square: '1:1', standard: '4:3' };
const DEFAULT_VIDEO_DURATION_SECONDS = 8;
const DEFAULT_VIDEO_ASPECT_RATIO = '16:9';
const DEFAULT_VIDEO_MODEL = 'veo-fast';

/** High-quality / HD hint. */
function detectHighQuality(normText) {
  return /\b(hd|alta calidad|alta resolucion|alta definicion|4k|2k|high quality|ultra|maxima calidad|nitid[oa])\b/.test(normText);
}

// Known style / genre tokens worth surfacing verbatim into the hint.
const STYLE_TOKENS = [
  // image / video styles
  'realista', 'realistic', 'fotorrealista', 'photorealistic', 'anime', 'cartoon',
  'caricatura', 'oleo', 'oil painting', 'acuarela', 'watercolor', 'pixel art',
  'minimalista', 'minimalist', 'line art', 'sketch', 'boceto', '3d', '3d render',
  'cinematografic', 'cinematic', 'vintage', 'retro', 'ciberpunk', 'cyberpunk',
  'abstracto', 'abstract', 'acrilico', 'comic', 'claymation', 'animado', 'animated',
  // music genres / moods
  'lofi', 'lo-fi', 'rock', 'pop', 'jazz', 'clasica', 'classical', 'electronica',
  'electronic', 'reggaeton', 'rap', 'hip hop', 'hip-hop', 'trap', 'salsa', 'cumbia',
  'bachata', 'ambient', 'cinematic', 'epica', 'epic', 'relajante', 'chill',
  'instrumental', 'orquestal', 'orchestral', 'blues', 'metal', 'country', 'folk',
  'r&b', 'funk', 'house', 'techno', 'edm', 'corrido', 'mariachi', 'bolero',
];

/** Best-effort style/genre string from "estilo X" / "style X" / known tokens. */
function detectStyle(normText) {
  const explicit = normText.match(/\b(?:estilo|style|tipo|genero|genre|al estilo de|tono)\s+(?:de\s+)?([a-z0-9'&\- ]{2,40})/);
  if (explicit) {
    const cleaned = explicit[1].trim().split(/\s*(?:,|\.|;| y | con | en | para | de\b)/)[0].trim();
    if (cleaned.length >= 2) return cleaned;
  }
  // Leading boundary + optional ES inflection so stems match real forms
  // ("cinematografic" → "cinematografico", "epica" → "epicas").
  const hits = STYLE_TOKENS.filter((tok) => {
    const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('\\b' + esc + '(?:s|es|o|a|os|as|co|ca|cos|cas)?\\b').test(normText);
  });
  return hits.length ? hits.join(', ') : null;
}

const KIND_TO_TOOL = {
  image: 'generate_image',
  'image-edit': 'edit_image',
  video: 'generate_video',
  audio: 'generate_speech',
  music: 'generate_music',
  'model-3d': 'create_3d_model',
};

// ── Image EDIT detection (img2img) ────────────────────────────────────────
// "edita/modifica/retoca esta foto", "quítale el fondo", "ponle un sombrero
// a la imagen", "remove the background" → the user wants to TRANSFORM an
// existing image, not create a new one. Routed to `edit_image`, which
// resolves the source from the chat (attachment or last generated image).

const EDIT_VERB = /\b(edita(?:r|me|la|lo)?|modific(?:a|ame|ar|alo|ala)|retoc(?:a|ame|ar)|ajust(?:a|ale|ar)|cambi(?:a|ale|ar|emos)|quit(?:a|ale|ar|emos)|elimin(?:a|ale|ar)|borr(?:a|ale|ar)|agreg(?:a|ale|ar)|anad(?:e|ele|ir)|recort(?:a|ame|ar)|restaur(?:a|ame|ar)|coloriz(?:a|ar)|aclar(?:a|ar)|oscurec(?:e|er)|volte(?:a|ar)|gir(?:a|ar)|rot(?:a|ar)|amplia(?:r)?|escala(?:r)?|mejor(?:a|ame|ar)|conviert(?:e|elo|ela)|convertir|transform(?:a|alo|ala|ar)|reemplaz(?:a|alo|ala|ar)|sustituy(?:e|elo|ela)|coloc(?:a|ale|ar)|inviert(?:e|elo|ela)|desenfoc(?:a|ar)|ponle|ponl[ao]s?|ponles|dejal[ao]s?|hazl[ao]s?|vuelvel[ao]s?|dale|edit|modify|retouch|adjust|remove|erase|crop|restore|colorize|brighten|darken|flip|rotate|upscale|enhance|improve|add|replace|transform|invert|blur|sharpen)\b/;

// One noun list for every "existing image" reference below, so a noun added
// here («captura») classifies the same in both forms.
const IMAGE_REF_NOUN = 'imagen(?:es)?|foto(?:s|grafias?)?|ilustracion(?:es)?|dibujos?|logos?|logotipos?|retratos?|avatar(?:es)?|capturas?|screenshots?|images?|photos?|pictures?|drawings?';

// A reference to an EXISTING image ("esta foto", "la imagen", "mi logo",
// "the picture") — required so edit verbs inside generation requests
// ("crea una imagen y cámbiale el fondo" → generation) don't misroute.
const EXISTING_IMAGE_REF = new RegExp(`\\b(?:est[ae]s?|es[ae]s?|aquell[ao]s?|la|mi|tu|dich[ao]|this|that|the|my)\\s+(?:ultim[ao]\\s+|misma?\\s+|last\\s+)?(?:${IMAGE_REF_NOUN})\\b`);

// "cambia el color del logo", "cámbiale el fondo al retrato": the article
// forms a creation sentence also uses ("crea una imagen del logo"), so this
// wider reference only counts when no strict creation verb is present. Only
// the extra determiners differ from EXISTING_IMAGE_REF.
const WIDE_IMAGE_REF = new RegExp(`\\b(?:el|los|las|del|al|este|esta|ese|esa|estos|estas)\\s+(?:ultim[ao]\\s+|misma?\\s+)?(?:${IMAGE_REF_NOUN})\\b`);
const ANY_IMAGE_REF = new RegExp(`${EXISTING_IMAGE_REF.source}|${WIDE_IMAGE_REF.source}`);
const ANY_IMAGE_REF_GLOBAL = new RegExp(ANY_IMAGE_REF.source, 'g');

// «dale un vistazo a esta imagen», «take a look at this photo»: a request
// to LOOK, never an edit, whatever the picture.
const LOOK_REQUEST_RE = /\b(?:dale|echale|echa|da|pega(?:le)?)\s+(?:un|una)\s+(?:vistazo|mirada|ojo|ojeada|revisada|leida|chequeo)\b|\b(?:take|have)\s+a\s+look\b|\bcheck\s+(?:this|that)\s+out\b/;

// Standalone edit operations that imply an existing image even without an
// explicit noun reference ("quita el fondo", "remove the background").
const IMPLICIT_EDIT_OP = /\b(?:quit(?:a|ale|ar)|elimin(?:a|ale|ar)|borr(?:a|ale|ar)|remove|erase)\b.{0,24}\b(?:fondo|background)\b|\bsin fondo\b|\bbackground removal\b/;

// Attribute edits that are only unambiguous once an image is in play
// ("cámbiale el fondo a rojo", "ponle otro color"): with no attachment and
// no recent image the same words describe a document or a deck.
const CONTEXTUAL_EDIT_OP = /\bcambi(?:a|ale|ar)\b.{0,24}\b(?:fondo|background|color(?:es)?|cielo|ojos|pelo|cabello|ropa|luz|iluminacion)\b|\b(?:pon(?:le)?|dale)\s+(?:otro|otra|un|una|el|la|los|las|mas|menos)?\s*(?:color(?:es)?|fondo|luz|brillo|contraste|sombra|borde|marco)\b/;

// Short, subject-less continuations after an image ("ahora en azul", "que
// sea de noche", "hazla más oscura", "la misma pero con sombrero").
const FOLLOWUP_ATTRIBUTE_RE = /\b(?:fondo|background|luz|iluminacion|brillo|contraste|saturacion|nitidez|calidad|resolucion|color(?:es)?|estilo|style|sombra|borde|marco|sombrero|gorra|gafas|lentes|barba|bigote|pelo|cabello|ojos|ropa|camisa|vestido|logo|marca|noche|dia|atardecer|amanecer|lluvia|nieve|sol|nublado|invierno|verano|cielo|arbol(?:es)?|flores|sepia|blanco y negro|vintage|retro|anime|caricatura|realista|fotorrealista|acuarela|oleo|3d|minimalista|oscur[ao]|clar[ao]|grande|pequen[ao]|brillante|nitid[ao]|rojo|roja|azul|verde|amarill[ao]|naranja|morad[ao]|rosa|rosad[ao]|negr[ao]|blanc[ao]|gris|dorad[ao]|platead[ao]|celeste|turquesa|violeta|marron|cafe|beige|darker|brighter|lighter|bigger|smaller|larger|night|day|sunset|sunrise|red|blue|green|yellow|black|white|pink|purple|orange|gold|golden|silver|hat|cap|glasses|sunglasses|beard|mustache|hair|eyes|clothes|shirt|dress|sky|trees?|flowers|rain|snow|winter|summer|frame|border|shadow|watercolor|cartoon|realistic)\b/;
// «la misma imagen pero de noche», «the same image but at night»: the noun
// may sit between «misma» and «pero»; the same picture can only be an
// existing one.
const FOLLOWUP_SAME_RE = /\b(?:(?:la|el|lo|esa|ese|esta|este) mism[ao](?:\s+(?:imagen|foto|fotografia|ilustracion|dibujo|logo|retrato|image|photo|picture))? pero|igual pero|otra vez pero|de nuevo pero|(?:the |that |this )?same(?:\s+(?:image|photo|picture|one))? but)\b/;
// A connector that leads a continuation, with or without a lead word:
// «ahora en azul», «pero más oscura», «now in blue», «but darker».
const FOLLOWUP_LEAD_RE = /^(?:(?:ahora|y|pero|mejor|ok|vale|si|now|and|but|also)\b[\s,]*(?:que (?:sea|tenga|este|quede)|en|con|sin|mas|menos|de color|en color|make it|in|with|without|more|less)?|(?:que (?:sea|tenga|este|quede)|en|con|sin|mas|menos|de color|en color|make it|in|with|without|more|less))\b/;
const FOLLOWUP_FORMAT_LEAD_RE = /^(?:(?:ahora|y|pero|mejor|ok|vale|si)\s+)?(?:(?:quiero|necesito|quisiera|prefiero|me gustaria)\s+que\s+(?:sea|este|quede|tenga)|que\s+(?:sea|quede|este)|l[ao]\s+(?:quiero|necesito)|hazl[ao]|ponl[ao]|pasal[ao]|adaptal[ao]|conviertel[ao]|dejal[ao]|ajustal[ao]|vuelvel[ao])\b/;
// Conversational deliverable framing adaptation after an image («como portada de Facebook», «ahora para historia de Instagram»).
const FOLLOWUP_DELIVERABLE_ADAPT_RE = /^(?:(?:ahora|y|pero|mejor|ok|vale|si|now|and|but|pasal[oa] a|adaptal[oa] (?:a|para)|conviertel[oa] en|hazl[oa]|make it)\s+)?(?:como|para|en formato|as a|into a)\s+(?:una?\s+|la\s+|el\s+|mi\s+)?(?:portadas?(?:\s+de\s+[a-z0-9]+)?|banners?(?:\s+de\s+[a-z0-9]+)?|covers?(?:\s+(?:de|for)\s+[a-z0-9]+)?|cabeceras?|posters?|cartel(?:es)?|miniaturas?|thumbnails?|wallpapers?|fondos? de pantalla|histori(?:a|as)(?:\s+de\s+[a-z0-9]+)?|story|stories|reels?|tiktok|fotos? de perfil|profile pictures?|avatar(?:es)?|stickers?)\b/;
// Definite-article subject continuations («el gato de color celeste», «quiero el gato como portada de Facebook», «the cat in sky blue»).
const DEFINITE_SUBJECT_NOUN_SOURCE = [
  'gat[oa]s?', 'gatit[oa]s?', 'michis?', 'perr[oa]s?', 'perrit[oa]s?', 'cachorr[oa]s?',
  'caball[oa]s?', 'leon(?:es|as)?', 'tigres?', 'lob[oa]s?', 'os[oa]s?', 'zorr[oa]s?',
  'conej[oa]s?', 'pajar[oa]s?', 'aves?', 'aguilas?', 'buhos?', 'colibri(?:es)?', 'peces?',
  'tiburon(?:es)?', 'ballenas?', 'delfin(?:es)?', 'tortugas?', 'ranas?', 'dragon(?:es)?',
  'unicornios?', 'dinosaurios?', 'monstruos?', 'criaturas?', 'animales?', 'mascotas?',
  'mariposas?', 'elefantes?', 'jirafas?', 'monos?', 'pandas?', 'ciervos?', 'venados?',
  'cats?', 'kittens?', 'dogs?', 'puppies', 'horses?', 'lions?', 'tigers?', 'wolves', 'wolf',
  'bears?', 'fox(?:es)?', 'rabbits?', 'birds?', 'eagles?', 'owls?', 'dragons?', 'creatures?', 'animals?', 'pets?',
  'personajes?', 'protagonistas?', 'sujetos?', 'personas?', 'chic[oa]s?', 'nin[oa]s?',
  'bebes?', 'hombres?', 'mujer(?:es)?', 'joven(?:es)?', 'ancian[oa]s?', 'rey(?:es)?',
  'reinas?', 'princesas?', 'principes?', 'guerrer[oa]s?', 'caballer[oa]s?', 'astronautas?',
  'robots?', 'androides?', 'mag[oa]s?', 'brujas?', 'superheroes?', 'heroes?', 'heroinas?',
  'modelos?', 'doctora?s?', 'chefs?', 'pilotos?', 'piratas?', 'samurais?', 'ninjas?',
  'characters?', 'protagonists?', 'subjects?', 'persons?', 'girls?', 'boys?', 'men', 'man',
  'women', 'woman', 'kids?', 'warriors?', 'knights?', 'astronauts?', 'wizards?', 'models?',
  'autos?', 'coches?', 'carros?', 'camionetas?', 'motos?', 'motocicletas?', 'bicicletas?',
  'avion(?:es)?', 'naves?', 'barcos?', 'trenes?', 'casas?', 'edificios?', 'castillos?',
  'cabanas?', 'tiendas?', 'cafeterias?', 'habitacion(?:es)?', 'salas?', 'cocinas?', 'jardines?',
  'bosques?', 'playas?', 'montanas?', 'ciudades?', 'paisajes?', 'escenas?', 'productos?',
  'botellas?', 'frascos?', 'perfumes?', 'relojes?', 'zapatos?', 'zapatillas?', 'camisetas?',
  'vestidos?', 'trajes?', 'chaquetas?', 'tazas?', 'flores?', 'rosas?', 'arboles?', 'espadas?',
  'cars?', 'trucks?', 'bikes?', 'planes?', 'spaceships?', 'houses?', 'buildings?', 'castles?',
  'rooms?', 'forests?', 'beaches?', 'scenes?', 'products?', 'bottles?', 'watches?', 'shoes?', 'flowers?',
].join('|');
const DEFINITE_SUBJECT_LEAD_RE = new RegExp(
  `^(?:(?:ahora|y|pero|mejor|ok|vale|si|now|and|but)\\s+)?`
  + `(?:(?:quiero|dame|haz(?:me)?|pon(?:me)?|muestrame|dejame|pasame|necesito|i want|give me|show me|make)\\s+)?`
  + `(?:a\\s+)?(?:el|la|los|las|al|ese|esa|esos|esas|este|esta|the|that|this)\\s+(?:mism[oa]s?\\s+)?(?:${DEFINITE_SUBJECT_NOUN_SOURCE})\\b`
);
const DEFINITE_SUBJECT_MODIFIER_RE = new RegExp([
  FOLLOWUP_ATTRIBUTE_RE.source,
  '#[0-9a-f]{3,6}\\b',
  '\\b(?:como|para|en formato|en version|version|formato|as a|into a|for a?)\\s+(?:una?\\s+|la\\s+|el\\s+|mi\\s+)?(?:portadas?|banners?|covers?|cabeceras?|posters?|cartel(?:es)?|miniaturas?|thumbnails?|wallpapers?|fondos? de pantalla|histori(?:a|as)|story|stories|reels?|tiktok|fotos? de perfil|avatar(?:es)?|stickers?|vertical|horizontal|cuadrad[oa]|panoramic[oa]|16:9|9:16|1:1|3:4)\\b',
  '\\b(?:corriendo|caminando|sentad[oa]|acostad[oa]|durmiendo|jugando|volando|saltando|nadando|mirando|sonriendo|riendo|leyendo|bailando|conduciendo|en (?:la|el|un|una) (?:playa|nieve|lluvia|bosque|jardin|espacio|luna|ciudad|calle|cama|sofa|mesa|montana|mar|parque|oficina|cocina|sala)|running|walking|sitting|sleeping|playing|flying|jumping|looking|smiling|on the beach|in (?:the )?(?:snow|rain|forest|garden|space|city|street|park))\\b',
].join('|'));
const NEW_SUBJECT_CREATION_GUARD_RE = /\b(?:otra|otro|nuev[oa]s?|another|different|new)\s+[a-z]{3,}\b|\b(?:crea(?:me)?|genera(?:me)?|dibuja(?:me)?|disena(?:me)?|make|create|generate|draw|design)\s+(?:una?|unas?|unos?|el|la|a|an|another)\s+(?:imagen|foto|fotografia|ilustracion|dibujo|retrato|poster|banner|portada|logo|image|photo|picture|portrait|drawing)\b|\b(?:inserta(?:r)?|pega(?:r)?|incrusta(?:r)?|adjunta(?:r)?)\b/;
// Words that make a short follow-up about something other than the image.
const FOLLOWUP_EXCLUDE_RE = /\b(?:diapositivas?|laminas?|slides?|ppt|pptx|presentacion(?:es)?|documento|docx|word|excel|xlsx|hoja|celdas?|paginas?|parrafos?|codigo|script|funcion|programa|python|javascript|html|css|sql|videos?|clips?|cancion(?:es)?|musica|audio|voz|narracion|tabla|grafic[oa]s?|informe|reporte|archivo|texto del|redaccion|resumen)\b/;
// A deck / document / code deliverable: never an image request, even when
// an image is attached as material («crea una ppt con esta imagen de fondo»).
const OFFICE_DELIVERABLE_SOURCE = 'ppt|pptx|powerpoint|presentacion(?:es)?|diapositivas?|laminas?|slides?|deck|word|docx|excel|xlsx|hoja de calculo|celdas?|html|css|codigo|script|pagina web|sitio web|documents?|spreadsheets?|presentations?';
const OFFICE_DELIVERABLE_RE = new RegExp(`\\b(?:${OFFICE_DELIVERABLE_SOURCE})\\b`);
// «ponle esta foto al excel», «put this photo in the deck»: the document is
// the destination of the picture.
const DOC_DESTINATION_RE = new RegExp(`\\b(?:a|al|en|dentro de|sobre|into|in|to|onto)\\s+(?:el|la|los|las|mi|mis|este|esta|estos|estas|the|my|this)?\\s*(?:${OFFICE_DELIVERABLE_SOURCE})\\b`);
const DEMONSTRATIVE_RE = /\b(?:est[ae]s?|es[ae]s?|this|that)\b/;

/**
 * The document deliverable is the OBJECT of the request when it is named
 * before any image reference («crea una ppt con esta imagen de fondo»,
 * «cambia el fondo de la diapositiva») or as the destination of the picture
 * («ponle esta foto al excel»). An image named first keeps the image as the
 * object («quita el fondo de esta imagen para el informe»).
 */
function documentDeliverableVeto(norm) {
  const doc = norm.search(OFFICE_DELIVERABLE_RE);
  if (doc < 0) return false;
  if (DOC_DESTINATION_RE.test(norm)) return true;
  const ref = norm.search(ANY_IMAGE_REF);
  return ref < 0 || doc < ref;
}

function detectDefiniteSubjectFollowup(norm) {
  if (!norm || QUESTION_START.test(norm) || /[?¿]/.test(norm)) return false;
  if (NEW_SUBJECT_CREATION_GUARD_RE.test(norm)) return false;
  if (FOLLOWUP_EXCLUDE_RE.test(norm) || LOOK_REQUEST_RE.test(norm)) return false;
  if (VIDEO_NOUNS.test(norm) || MUSIC_NOUNS.test(norm) || AUDIO_NOUNS.test(norm)) return false;
  const leadMatch = norm.match(DEFINITE_SUBJECT_LEAD_RE);
  if (!leadMatch) return false;
  const tail = norm.slice(leadMatch[0].length).trim();
  if (!tail) return false;
  return DEFINITE_SUBJECT_MODIFIER_RE.test(tail);
}

function detectFollowupDeliverableAdaptation(norm) {
  if (!norm || /[?¿]/.test(norm)) return false;
  if (QUESTION_START.test(norm) && !FOLLOWUP_DELIVERABLE_ADAPT_RE.test(norm)) return false;
  if (NEW_SUBJECT_CREATION_GUARD_RE.test(norm) || FOLLOWUP_EXCLUDE_RE.test(norm)) return false;
  if (VIDEO_NOUNS.test(norm) || MUSIC_NOUNS.test(norm) || AUDIO_NOUNS.test(norm)) return false;
  return FOLLOWUP_DELIVERABLE_ADAPT_RE.test(norm);
}

/**
 * Short continuation that only makes sense as an edit of the image the chat
 * already has. Pure text check; the caller supplies the image context.
 */
function detectImageFollowupEdit(norm) {
  if (!norm) return false;
  const words = norm.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 16) return false;
  if (FOLLOWUP_EXCLUDE_RE.test(norm)) return false;
  if (VIDEO_NOUNS.test(norm) || MUSIC_NOUNS.test(norm) || AUDIO_NOUNS.test(norm)) return false;
  const definiteSubject = detectDefiniteSubjectFollowup(norm);
  const deliverableAdapt = detectFollowupDeliverableAdaptation(norm);
  if (STRICT_CREATE_VERB.test(norm) && IMAGE_NOUNS.test(norm) && !FOLLOWUP_SAME_RE.test(norm) && !definiteSubject && !deliverableAdapt) return false;
  if (definiteSubject || deliverableAdapt) return true;
  // «quiero que sea rectángulo para portada de Facebook», «hazlo horizontal»:
  // a format for the existing picture, with no new subject.
  if (!NEW_SUBJECT_CREATION_GUARD_RE.test(norm) && FOLLOWUP_FORMAT_LEAD_RE.test(norm)) {
    const { asksOnlyForFormat, readNewFormat } = require('../media/picture-format');
    if (readNewFormat(norm) || asksOnlyForFormat(norm)) return true;
  }
  const attribute = FOLLOWUP_ATTRIBUTE_RE.test(norm) || IMAGE_NOUNS.test(norm);
  if (EDIT_VERB.test(norm) && attribute) return true;
  if (FOLLOWUP_SAME_RE.test(norm)) return true;
  if (FOLLOWUP_LEAD_RE.test(norm) && attribute) return true;
  return false;
}

function detectReferenceCue(text) {
  try { return getImageDirective().detectReferenceCue(text); } catch { return false; }
}

/** Cheap pre-check for callers that must look up the chat's last image lazily. */
function isImageFollowupCandidate(text) {
  const norm = canonicalNorm(text);
  if (!norm || OFFICE_DELIVERABLE_RE.test(norm)) return false;
  // «crea una versión anime de esta foto» names the chat's photo as its
  // material; worth one bounded history read.
  if (DEMONSTRATIVE_RE.test(norm) && detectReferenceCue(text)) return true;
  return detectImageFollowupEdit(norm);
}

/**
 * Detect an image-EDIT intent (transform an existing image).
 * @param {string} text raw user message
 * @param {{hasImageAttachment?: boolean, hasRecentImage?: boolean}} [opts]
 *   context hints: the message carries an attached image (referential cues
 *   can be implicit, a reference cue means "build from it") or the chat
 *   already holds an image (short continuations edit it).
 * @returns {boolean}
 */
function detectImageEditIntent(text, opts = {}) {
  const norm = canonicalNorm(text);
  if (!norm) return false;
  try {
    if (getImageDirective().detectImageReframe(text)) return true;
  } catch { /* parser optional */ }
  // A deck, document or code deliverable is never an image edit, whatever
  // picture sits in the chat («cambia el fondo de la diapositiva a azul»).
  if (documentDeliverableVeto(norm)) return false;
  if (LOOK_REQUEST_RE.test(norm)) return false;
  // «convierte la imagen a texto», «en la imagen, cuál es la correcta»: the
  // user wants words about the picture, not another picture.
  if (turnsIntoText(text) || (!EDIT_VERB.test(norm) && asksForWords(text))) return false;
  const explicitImageRef = ANY_IMAGE_REF.test(norm);
  if (FOLLOWUP_EXCLUDE_RE.test(norm) && !explicitImageRef) return false;
  // "genera una imagen como esta", "crea un banner con este logo": the
  // attachment is the reference, which only edit_image can deliver as pixels.
  // After a generated image, «crea una versión anime de esta foto» points at
  // the chat's picture the same way.
  if (opts.hasImageAttachment && detectReferenceCue(text)) return true;
  if (opts.hasRecentImage && DEMONSTRATIVE_RE.test(norm) && detectReferenceCue(text)) return true;
  const imageContext = Boolean(opts.hasImageAttachment || opts.hasRecentImage);
  if (!EDIT_VERB.test(norm)) {
    return imageContext && detectImageFollowupEdit(norm);
  }
  if (IMPLICIT_EDIT_OP.test(norm)) return true;
  if (EXISTING_IMAGE_REF.test(norm)) return true;
  if (!STRICT_CREATE_VERB.test(norm) && WIDE_IMAGE_REF.test(norm)) return true;
  if (imageContext && CONTEXTUAL_EDIT_OP.test(norm)) return true;
  // With an image attached, an edit verb + any image noun is enough
  // ("mejora la calidad", "recorta la imagen").
  if (opts.hasImageAttachment && (IMAGE_NOUNS.test(norm) || /\b(fondo|background|calidad|colores?)\b/.test(norm))) return true;
  if (imageContext && detectImageFollowupEdit(norm)) return true;
  return false;
}

const QUOTED_LETTERING_CUE_RE = /\b(?:que\s+diga|con\s+el\s+texto|con\s+la\s+frase|con\s+el\s+titulo|con\s+las\s+palabras|letrero|rotulo|cartel\s+con|texto\s*:|titulo\s*:|with\s+(?:the\s+)?text|that\s+says|reading|saying|titled|headline)\b/;
const QUOTED_TYPO_DELIVERABLE_RE = /\b(?:logos?|logotipos?|posters?|cartel(?:es)?|afiches?|flyers?|portadas?|covers?|banners?|miniaturas?|thumbnails?|infografi(?:a|as)|etiquetas?|packaging|empaque|camisetas?|letreros?|neones?)\b/;
const IMAGE_DOCUMENT_GROUNDING_RE = new RegExp([
  '\\b(?:segun|basad[oa]s?\\s+en|a\\s+partir\\s+de|tomando\\s+de|descrit[oa]s?\\s+en|mencionad[oa]s?\\s+en)\\s+(?:el\\s+|la\\s+|los\\s+|las\\s+|mi\\s+|nuestro\\s+|este\\s+|esta\\s+)?(?:documento|documentos|pdf|informe|reporte|manual(?:\\s+de\\s+marca)?|guia(?:\\s+de\\s+estilo)?|brand\\s*book|presentacion|deck|archivo|ficha\\s+tecnica|brief)\\b',
  '\\b(?:manual\\s+de\\s+marca|identidad\\s+de\\s+(?:la\\s+)?marca|paleta\\s+de\\s+(?:la\\s+)?marca|colores\\s+corporativos|brand\\s+guidelines|brand\\s+book|style\\s+guide)\\b',
  '\\b(?:according\\s+to|based\\s+on|described\\s+in)\\s+(?:the\\s+|this\\s+|my\\s+|our\\s+)?(?:document|pdf|report|brand\\s+book|style\\s+guide|deck|attached\\s+file|spec|brief)\\b',
].join('|'));

function extractQuotedImageText(rawText, norm) {
  if (!rawText || !norm) return null;
  if (!QUOTED_LETTERING_CUE_RE.test(norm) && !QUOTED_TYPO_DELIVERABLE_RE.test(norm)) return null;
  const out = [];
  for (const re of [/"([^"\n]{1,72})"/g, /«([^»\n]{1,72})»/g, /“([^”\n]{1,72})”/g]) {
    for (const m of String(rawText).matchAll(re)) {
      const val = String(m[1] || '').replace(/\s+/g, ' ').trim();
      if (val && !out.includes(val)) out.push(val);
    }
  }
  return out.length ? out.slice(0, 3) : null;
}

/** Extract the per-kind specs the user stated in natural language. */
function buildSpecsForKind(kind, norm, rawText) {
  const durationSeconds = parseDurationSeconds(norm);
  const orientation = detectOrientation(norm);
  const style = detectStyle(norm);
  const hd = detectHighQuality(norm);

  const specs = {};
  if (kind === 'image' || kind === 'image-edit') {
    if (orientation) specs.aspectRatio = ORIENTATION_TO_IMAGE[orientation] || 'square';
    if (hd) specs.quality = 'hd';
    const count = pictureCount(norm);
    if (count) specs.count = Math.min(10, count);
    if (style) specs.style = style;
    const quotedText = extractQuotedImageText(rawText, norm);
    if (quotedText) specs.quotedText = quotedText;
    if (IMAGE_DOCUMENT_GROUNDING_RE.test(norm)) specs.documentGrounded = true;
    // Exact spoken image directive: concrete frame, typo-tolerant count and
    // — for edits — an explicit target. Never overrides the coarse specs
    // above when they already agree; it only fills gaps and adds detail.
    try {
      const directive = getImageDirective();
      const source = typeof rawText === 'string' && rawText ? rawText : norm;
      if (kind === 'image') {
        const generation = directive.resolveGenerationDirective(source, {});
        if (generation.frame) {
          specs.frame = generation.frame;
          specs.aspectRatio = generation.aspectRatio === 'wide' ? 'wide'
            : generation.aspectRatio === 'portrait' ? 'portrait' : 'square';
        }
        if ((!specs.count || specs.count < 2) && generation.count > 1) {
          specs.count = Math.min(10, generation.count);
        }
        if (!specs.style && generation.imageType) specs.imageType = generation.imageType;
      } else {
        const edit = directive.resolveEditDirective(source, {});
        if (edit.operation) specs.editOperation = edit.operation;
        if (edit.target) specs.editTarget = edit.target;
        if (edit.replacement) specs.editReplacement = edit.replacement;
        if (edit.scope) specs.editScope = edit.scope;
      }
    } catch { /* best-effort: keep the coarse specs */ }
  } else if (kind === 'video') {
    specs.durationSeconds = durationSeconds || DEFAULT_VIDEO_DURATION_SECONDS;
    specs.aspectRatio = orientation ? (ORIENTATION_TO_VIDEO[orientation] || DEFAULT_VIDEO_ASPECT_RATIO) : DEFAULT_VIDEO_ASPECT_RATIO;
    specs.model = DEFAULT_VIDEO_MODEL;
    if (style) specs.style = style;
  } else if (kind === 'audio') {
    if (durationSeconds) specs.durationSeconds = durationSeconds;
    // language hint for narration
    if (/\b(en ingles|in english|english)\b/.test(norm)) specs.language = 'en';
    else if (/\b(en espanol|en castellano|spanish)\b/.test(norm)) specs.language = 'es';
    if (/\b(voz femenina|female voice|mujer|femenina)\b/.test(norm)) specs.voice = 'female';
    else if (/\b(voz masculina|male voice|hombre|masculina)\b/.test(norm)) specs.voice = 'male';
  } else if (kind === 'music') {
    if (durationSeconds) specs.durationSeconds = durationSeconds;
    if (style) specs.genre = style;
  }
  return specs;
}

/**
 * Detect which media kind the user is asking the assistant to create and
 * the specs they stated.
 *
 * @param {string} text raw user message
 * @returns {{
 *   kind: 'image'|'video'|'audio'|'music'|null,
 *   tool: string|null,
 *   confidence: 'high'|'medium'|'low',
 *   hasCreateVerb: boolean,
 *   specs: object,
 *   reason: string,
 * }}
 */
function detectMediaIntent(text) {
  const empty = { kind: null, tool: null, confidence: 'low', hasCreateVerb: false, specs: {}, reason: 'no-media-noun' };
  const raw = String(text == null ? '' : text);
  if (!raw.trim()) return empty;

  const norm = canonicalNorm(raw);
  const wantsPicture = asksForPicture(raw, norm);
  const made = wantsPicture ? norm.replace(RECORDING_COMPLEMENT_RE, ' ') : norm;

  let kind = null;
  if (VIDEO_NOUNS.test(made)) kind = 'video';
  else if (MUSIC_NOUNS.test(made)) kind = 'music';
  else if (AUDIO_NOUNS.test(made)) kind = 'audio';
  else if (wantsPicture || IMAGE_NOUNS.test(norm)) kind = 'image';
  // "dibújame un gato" / "píntame un paisaje": a drawing verb alone is an
  // image request even without a media noun.
  else if (DRAW_VERB_ONLY.test(norm) && !QUESTION_START.test(norm)) kind = 'image';

  if (!kind) return empty;

  const hasCreateVerb = CREATE_VERB.test(norm);
  const specs = buildSpecsForKind(kind, norm, raw);

  return {
    kind,
    tool: KIND_TO_TOOL[kind],
    confidence: kind === 'image' ? pictureConfidence(raw, norm) : recordingConfidence(raw, norm),
    hasCreateVerb,
    specs,
    reason: hasCreateVerb ? 'create-verb+noun' : 'noun-only',
    // True when the typo-tolerant canonicalisation rewrote the text (fuzzy
    // media tokens / split verbs): a weaker signal for the RLCD decision.
    repaired: norm !== normalize(raw).replace(/\s+/g, ' ').trim(),
  };
}

// Strict creation verbs (subset of CREATE_VERB): when one of these targets
// the request, a generation intent beats an edit cue inside the same message
// ("crea una imagen de un perro y quítale el fondo" → generation; the
// prompt itself carries the "sin fondo" requirement).
// Shared with image-directive's reference-preservation clause so a verb
// added here routes AND renders the same way.
const CREATE_VERB_SOURCE = 'cr[ée]a(?:me)?|cre[ée]me|gener(?:a|ame|ar)|haz(?:me)?|hag(?:a|ame)|dibuj(?:a|ame|ar)|dise[nñ](?:a|ame|ar)|elabor(?:a|ame|ar)|make|create|generate|draw|design|render';
const STRICT_CREATE_VERB = new RegExp(`\\b(${CREATE_VERB_SOURCE})\\b`);

/** Attachment metadata that describes an image (every caller's shape). */
function isImageAttachment(file) {
  if (!file || typeof file !== 'object') return false;
  if (file.attachmentKind === 'image') return true;
  return /^image\//i.test(String(file.mimeType || file.mime || file.type || file.contentType || ''));
}

/**
 * Does this turn, with a picture attached, ask for IMAGE work the chat loop
 * must do (an edit, a reference-guided creation, or a new image)? Vision
 * Q&A («describe esta imagen», «genera un alt text para esta imagen») stays
 * on the plain stream: there the only image noun names the attachment.
 * One predicate for the route gate and the loop gate, so they never disagree.
 */
function isImageMediaRequest(text, opts = {}) {
  const raw = String(text == null ? '' : text);
  if (!raw.trim()) return false;
  if (opts.picture) return MAKES_PICTURE.has(opts.picture);
  let intents = [];
  try { intents = detectMediaIntents(raw, { hasImageAttachment: true, ...opts }); } catch { return false; }
  if (intents.some((i) => i && i.kind === 'image-edit')) return true;
  if (!intents.some((i) => i && i.tool === 'generate_image' && i.confidence === 'high')) return false;
  const norm = canonicalNorm(raw);
  const withoutReferences = norm.replace(ANY_IMAGE_REF_GLOBAL, ' ');
  return IMAGE_NOUNS.test(withoutReferences);
}

/**
 * Shared edit-vs-generate decision for an IMAGE request, so the composer
 * route and the chat loop never disagree. A reference cue with an attachment
 * ("genera una imagen como esta") is an edit even with a creation verb; a
 * creation verb + image noun without a reference stays a generation even
 * when it carries edit wording ("crea una imagen de un perro sin fondo").
 *
 * @returns {{operation: 'generate'|'edit'|'reframe'|null, referenceGuided: boolean, reason: string}}
 */
function classifyImageRequest(text, opts = {}) {
  const raw = String(text == null ? '' : text);
  if (!raw.trim()) return { operation: null, referenceGuided: false, reason: 'empty' };
  const norm = canonicalNorm(raw);
  try {
    const directive = getImageDirective();
    if (directive.detectImageReframe(raw)) return { operation: directive.detectFrameOnly(raw) ? 'reframe' : 'edit', referenceGuided: false, reason: 'reframe' };
  } catch { /* parser optional */ }
  if (documentDeliverableVeto(norm)) return { operation: null, referenceGuided: false, reason: 'document-deliverable' };
  const referenceGuided = Boolean(opts.hasImageAttachment) && detectReferenceCue(raw);
  const historyReference = !opts.hasImageAttachment && Boolean(opts.hasRecentImage) && DEMONSTRATIVE_RE.test(norm) && detectReferenceCue(raw);
  const editIntent = detectImageEditIntent(raw, opts);
  const hasImageNoun = IMAGE_NOUNS.test(norm);
  const contextualContinuation = (
    FOLLOWUP_SAME_RE.test(norm)
    || detectDefiniteSubjectFollowup(norm)
    || detectFollowupDeliverableAdaptation(norm)
  ) && Boolean(opts.hasImageAttachment || opts.hasRecentImage);
  if (editIntent && (referenceGuided || historyReference || contextualContinuation || !(hasImageNoun && STRICT_CREATE_VERB.test(norm) && !EXISTING_IMAGE_REF.test(norm)))) {
    return { operation: 'edit', referenceGuided, reason: referenceGuided ? 'reference-guided' : 'edit' };
  }
  if (hasImageNoun || asksForPicture(raw, norm) || (DRAW_VERB_ONLY.test(norm) && !QUESTION_START.test(norm))) {
    return { operation: 'generate', referenceGuided: false, reason: 'image-noun' };
  }
  return { operation: null, referenceGuided: false, reason: 'no-image-intent' };
}

/**
 * What the turn does with a picture. `opts.picture` is what the model of the
 * turn read in the message (media/picture-judge.js); without it the words
 * decide, and a question about a picture of the chat never makes another one.
 */
function pictureOperation(raw, opts) {
  const read = classifyImageRequest(raw, opts);
  switch (opts.picture) {
    case 'about': case 'words': return { ...read, operation: null };
    case 'draw': return { ...read, operation: 'generate' };
    case 'edit': return { ...read, operation: read.operation === 'reframe' ? 'reframe' : 'edit' };
    case 'both': return { ...read, operation: read.operation || 'generate' };
    default: return onlyAsksPicture(raw) ? { ...read, operation: null } : read;
  }
}

const MAKES_PICTURE = new Set(['draw', 'edit', 'both']);

/**
 * Multi-intent variant of detectMediaIntent: detects EVERY media kind the
 * user asked for in a single message, so "crea un video y una foto de un
 * perro" activates BOTH generate_video and generate_image instead of only
 * the highest-priority kind.
 *
 * Ordering follows the single-intent priority (video → music → audio →
 * image) so intents[0] is always what detectMediaIntent would have chosen —
 * existing callers can treat it as the primary intent. An image-EDIT cue
 * ("quítale el fondo a esta foto") replaces the image-generation intent
 * with kind 'image-edit' / tool 'edit_image'.
 *
 * @param {string} text raw user message
 * @param {{hasImageAttachment?: boolean, hasRecentImage?: boolean, picture?: 'draw'|'edit'|'both'|'about'|'words'|'model3d'|null}} [opts]
 * @returns {Array<{kind: string, tool: string, confidence: string, hasCreateVerb: boolean, specs: object, reason: string}>}
 */
function detectMediaIntents(text, opts = {}) {
  const raw = String(text == null ? '' : text);
  if (!raw.trim()) return [];
  const norm = canonicalNorm(raw);

  const wantsPicture = asksForPicture(raw, norm);
  const made = wantsPicture ? norm.replace(RECORDING_COMPLEMENT_RE, ' ') : norm;
  const kinds = [];
  if (VIDEO_NOUNS.test(made)) kinds.push('video');
  if (MUSIC_NOUNS.test(made)) kinds.push('music');
  // The generic "audio" noun loses to music ("audio de una canción" is a song).
  if (!kinds.includes('music') && AUDIO_NOUNS.test(made)) kinds.push('audio');

  // What the model of the turn read; beside something written, the words say that it is no drawing.
  if (opts.picture === 'model3d' || (opts.picture === 'both' && alsoOrders3d(raw))) {
    return [{ kind: 'model-3d', tool: KIND_TO_TOOL['model-3d'], confidence: 'high', hasCreateVerb: true, specs: {}, reason: 'read-by-model' }];
  }
  const image = pictureOperation(raw, opts);
  if (image.operation === 'edit' || image.operation === 'reframe') kinds.push('image-edit');
  else if (image.operation === 'generate') kinds.push('image');

  if (!kinds.length) return [];

  const hasCreateVerb = CREATE_VERB.test(norm);
  // "que sea de noche" after an image starts like a question but is a
  // follow-up edit; the short-continuation rule already vetted it.
  const followupEdit = kinds.includes('image-edit') && Boolean(opts.hasRecentImage || opts.hasImageAttachment) && detectImageFollowupEdit(norm);
  // Only the «que sea …» continuation is exempt from the question penalty;
  // «¿cómo quito el fondo en gimp?» stays a question.
  const questionWaived = followupEdit && (
    /^[\s¿?]*(?:ahora|y|pero|mejor|ok|vale|si|now|and|but)?[\s,]*que (?:sea|tenga|este|quede)\b/.test(norm)
    || (!/[?¿]/.test(raw) && FOLLOWUP_DELIVERABLE_ADAPT_RE.test(norm))
  );
  const confidenceOf = (kind) => {
    if (/^image/.test(kind) && MAKES_PICTURE.has(opts.picture)) return 'high';
    if (kind === 'image') return pictureConfidence(raw, norm);
    if (kind !== 'image-edit') return recordingConfidence(raw, norm);
    return (QUESTION_START.test(norm) && !questionWaived) || MEDIA_IDEATION_OR_LEARNING.test(norm) ? 'low' : 'high';
  };

  return kinds.map((kind) => ({
    kind,
    tool: KIND_TO_TOOL[kind],
    confidence: confidenceOf(kind),
    hasCreateVerb,
    specs: buildSpecsForKind(kind, norm, raw),
    reason: kind === 'image-edit'
      ? (image.referenceGuided ? 'reference-guided' : (followupEdit && !EDIT_VERB.test(norm) ? 'followup-edit' : 'edit-verb+image-ref'))
      : (hasCreateVerb ? 'create-verb+noun' : 'noun-only'),
    ...(kind === 'image-edit' ? { referenceGuided: image.referenceGuided } : {}),
    // Words and a picture, with one already in view: only the model that reads
    // them can say whether the new one is made from it.
    ...(kind === 'image' && opts.picture === 'both' && (opts.hasImageAttachment || opts.hasRecentImage) ? { mayStartFromPicture: true } : {}),
    repaired: norm !== normalize(raw).replace(/\s+/g, ' ').trim(),
  }));
}

/** What one call of generate_image can make. */
const MOST_PER_CALL = 5;
/**
 * With a picture in view and a message that wants a new one (`picture` is
 * 'draw' or 'both'): whether the words still work on that picture («…y ponle un
 * marco») or make the new one with it («una portada con ese logo»). Read clause
 * by clause: «escribe el texto» in the next one says nothing about the picture.
 */
function startsFromPicture(text, picture) {
  if (!['draw', 'both'].includes(picture)) return true;
  return detectMediaIntents(text, { hasRecentImage: true, picture }).some(({ kind }) => kind === 'image-edit')
    || String(text || '').split(/[.,;:\n]|\s(?:y|e|and|luego|then)\s/i).some(detectReferenceCue);
}

const KIND_LABEL_ES = {
  image: 'una imagen',
  'image-edit': 'una edición de una imagen existente',
  video: 'un video',
  audio: 'un audio (voz / narración)',
  music: 'música (una canción)',
  'model-3d': 'un modelo 3D de verdad',
};

// «explícame qué es un volcán con una imagen»: the picture never replaces the words.
const ALSO_WORDS_ES = 'Si el mensaje también pide algo escrito (una explicación, un resumen, una carta, un texto para publicar), escríbelo completo en la respuesta; si solo pide el recurso, basta una breve descripción de lo que creaste.';

/**
 * Render an explicit Spanish directive for the agent's system prompt so the
 * model reliably calls the right tool with the extracted specs instead of
 * answering with plain text. Returns '' when there is no media intent.
 */
function buildMediaIntentHint(intent) {
  if (!intent || !intent.kind || !intent.tool) return '';
  const lines = [];
  lines.push('[Activación automática de herramienta multimedia]');
  lines.push(`El usuario quiere que GENERES ${KIND_LABEL_ES[intent.kind]}.`);
  lines.push(`DEBES usar la herramienta \`${intent.tool}\`${intent.mayStartFromPicture ? ' (o `edit_image`, según se explica abajo)' : ''} en este turno —sin pedir confirmación— y NO responder solo con texto.`);
  lines.push('Usa el contenido del mensaje del usuario como base del prompt/contenido y respeta estos parámetros detectados (a menos que el usuario indique algo distinto):');

  const s = intent.specs || {};
  const params = [];
  if (intent.kind === 'image-edit') {
    params.push('- instruction: la transformación que pidió el usuario (extráela literal del mensaje).');
    if (intent.referenceGuided) {
      params.push('- El usuario adjuntó una imagen como REFERENCIA: llama a `edit_image` (recibe las imágenes adjuntas automáticamente, no hace falta pasar fileId) y conserva el sujeto, la identidad y la composición de la referencia aplicando solo la variación pedida.');
      params.push('- NO uses `generate_image`: generaría una imagen nueva solo desde texto y perdería la referencia adjunta.');
    } else {
      params.push('- NO generes una imagen nueva con `generate_image`: el usuario quiere MODIFICAR una imagen existente (la adjunta o la última del chat).');
    }
    if (s.editTarget) params.push(`- objetivo de la edición: "${s.editTarget}" — pásalo como \`target\` y aplica el cambio solo ahí, conservando el resto.`);
    if (s.editReplacement) params.push(`- resultado esperado en el objetivo: "${s.editReplacement}".`);
    if (Array.isArray(s.quotedText) && s.quotedText.length) {
      params.push(`- texto literal en la edición: conserva exactamente ${s.quotedText.map((q) => `"${q}"`).join(', ')} entre comillas dentro de \`instruction\` sin traducirlo ni modificarlo.`);
    }
    if (s.documentGrounded) {
      params.push('- anclaje documental/marca detectado: conserva en `instruction` la referencia al manual/documento, nombres propios y colores HEX (#RRGGBB) o materiales indicados.');
    }
  } else if (intent.kind === 'image') {
    if (intent.mayStartFromPicture) {
      params.push('- En el chat ya hay una imagen. Si pide otra versión de ESA imagen, o una hecha con ella (con su estilo, su logo o su personaje), llama a `edit_image`: la recibe sola. Si pide una imagen distinta, llama a `generate_image` y descríbela entera: esa herramienta no recibe la imagen del chat.');
    }
    if (s.aspectRatio) params.push(`- aspectRatio: "${s.aspectRatio}"`);
    if (s.frame) params.push(`- frame exacto: "${s.frame}" (inclúyelo en el prompt como requisito de encuadre).`);
    if (s.quality) params.push(`- quality: "${s.quality}"`);
    if (s.style) params.push(`- style: "${s.style}"`);
    if (s.imageType) params.push(`- tipo de visual: "${s.imageType}" (conserva ese formato en el prompt).`);
    if (s.count > MOST_PER_CALL) {
      params.push(`- el usuario pidió ${s.count} imágenes: \`generate_image\` hace hasta ${MOST_PER_CALL} por llamada. Llámala con \`count: ${MOST_PER_CALL}\` y otra vez solo con las que falten.`);
    } else if (s.count) {
      params.push(`- el usuario pidió ${s.count} imágenes: pasa \`count: ${s.count}\` a \`generate_image\` en UNA sola llamada (devuelve las ${s.count} como artefactos).`);
    }
    if (Array.isArray(s.quotedText) && s.quotedText.length) {
      params.push(`- texto literal en la imagen: incluye exactamente ${s.quotedText.map((q) => `"${q}"`).join(', ')} entre comillas dentro de \`prompt\` sin traducirlo ni abreviarlo.`);
    }
    if (s.documentGrounded) {
      params.push('- anclaje documental/marca detectado: conserva en `prompt` la referencia al documento/marca, nombres propios, materiales y códigos HEX (#RRGGBB) mencionados para que el RAG visual los aplique con exactitud.');
    }
  } else if (intent.kind === 'video') {
    params.push(`- model: "${s.model || DEFAULT_VIDEO_MODEL}" (Veo Fast).`);
    params.push(`- duration: ${s.durationSeconds || DEFAULT_VIDEO_DURATION_SECONDS} (segundos; por defecto Veo Fast 8s, ajústalo al rango válido de la herramienta solo si el usuario pidió otra duración).`);
    params.push(`- aspectRatio: "${s.aspectRatio || DEFAULT_VIDEO_ASPECT_RATIO}"`);
    if (s.style) params.push(`- style: "${s.style}"`);
  } else if (intent.kind === 'audio') {
    params.push('- text: el texto que el usuario quiere escuchar (extráelo del mensaje; si pidió "narra esto" usa el texto provisto o genéralo a partir del tema).');
    params.push('- Entrega un archivo MP3/WAV descargable. PROHIBIDO crear HTML con speechSynthesis / Web Speech API o un reproductor en el navegador.');
    if (s.language) params.push(`- idioma preferido: ${s.language}`);
    if (s.voice) params.push(`- voz preferida: ${s.voice}`);
  } else if (intent.kind === 'music') {
    if (s.durationSeconds) params.push(`- durationSeconds: ${s.durationSeconds}`);
    if (s.genre) params.push(`- género/estilo: "${s.genre}"`);
    params.push('- prompt: describe la canción (tema, instrumentos, ánimo) a partir del mensaje del usuario.');
  }

  if (intent.kind === 'model-3d') params.push('- request: lo que pide, con sus palabras y lo que añade la conversación. La herramienta encuentra sola las imágenes y los modelos del chat. Si te devuelve una pregunta (`ask`), házsela a la persona.');

  if (params.length) lines.push(...params);
  else lines.push('- (sin parámetros explícitos: infiere valores razonables del mensaje).');

  lines.push(`Tras generar el recurso, finaliza en español. ${ALSO_WORDS_ES}`);
  return lines.join('\n');
}

/**
 * Multi-intent variant of buildMediaIntentHint: one directive covering EVERY
 * media tool the user asked for in the same message, so the agent calls all
 * of them (e.g. generate_video AND generate_image) before finalizing.
 * Falls back to the single-intent hint when only one intent was detected.
 */
function buildMediaIntentsHint(intents) {
  const list = Array.isArray(intents) ? intents.filter((i) => i && i.kind && i.tool) : [];
  if (!list.length) return '';
  if (list.length === 1) return buildMediaIntentHint(list[0]);

  const lines = [];
  lines.push('[Activación automática de herramientas multimedia — PEDIDO MÚLTIPLE]');
  lines.push(`El usuario pidió ${list.length} recursos distintos en el mismo mensaje: ${list.map((i) => KIND_LABEL_ES[i.kind]).join(' y ')}.`);
  lines.push('DEBES llamar TODAS estas herramientas en este turno (una tras otra), sin pedir confirmación, y NO responder solo con texto ni omitir ninguna:');
  for (const intent of list) {
    const single = buildMediaIntentHint(intent);
    // Reuse the per-intent parameter lines, dropping the shared header/footer.
    const body = single
      .split('\n')
      .filter((line) => line.startsWith('- '))
      .join('\n');
    lines.push(`• \`${intent.tool}\` → ${KIND_LABEL_ES[intent.kind]}.`);
    if (body) lines.push(body);
  }
  lines.push(`Tras generar TODOS los recursos, finaliza en español. ${ALSO_WORDS_ES}`);
  return lines.join('\n');
}

module.exports = {
  detectMediaIntent,
  detectMediaIntents,
  detectImageEditIntent,
  classifyImageRequest,
  isImageFollowupCandidate,
  isImageMediaRequest,
  isImageAttachment,
  startsFromPicture,
  buildMediaIntentHint,
  buildMediaIntentsHint,
  resolveImageAspectRatio,
  resolveVideoAspectRatio,
  // Exposed for unit testing:
  _internal: {
    normalize,
    parseDurationSeconds,
    detectOrientation,
    detectStyle,
    detectHighQuality,
    DEFAULT_VIDEO_DURATION_SECONDS,
    DEFAULT_VIDEO_ASPECT_RATIO,
    DEFAULT_VIDEO_MODEL,
    resolveImageAspectRatio,
    resolveVideoAspectRatio,
    KIND_TO_TOOL,
    buildSpecsForKind,
    detectImageEditIntent,
    detectImageFollowupEdit,
    classifyImageRequest,
    isImageMediaRequest,
    documentDeliverableVeto,
    CREATE_VERB_SOURCE,
    ANY_IMAGE_REF,
  },
};
