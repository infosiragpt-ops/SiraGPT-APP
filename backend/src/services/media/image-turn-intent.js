'use strict';

/**
 * What a message in the image composer means when the chat already has a
 * picture. Pure and synchronous (no LLM, no I/O).
 *
 * The composer used to treat any wording outside a fixed follow-up list as a
 * brand-new picture: «quiero que sea rectángulo par aportada de Facebook»
 * produced an unrelated car advert. The default is now the opposite: the
 * message works on the picture being created, unless it clearly describes
 * another one («crea un logo de una cafetería», «un gato en la luna»).
 */

const directive = require('../agents/image-directive');
const { pictureRequest } = require('./media-request');

const norm = (text) => directive.canonicalizeImageTypos(directive.normalizeImageText(text))
  .replace(/[¡!¿?"«»“”]/g, ' ').replace(/\s+/g, ' ').trim();

// ── Frames ────────────────────────────────────────────────────────────────

// Published canvases wider than the composer's own ratios.
const PLATFORM_CANVASES = [
  { key: 'facebook-cover', label: 'portada de Facebook', width: 820, height: 312,
    re: /\b(?:portadas?|covers?|banners?|cabeceras?|encabezados?)\b(?:\s+(?:de|del|para|en|for|mi|la|el|pagina|page|perfil))*\s+(?:facebook|fb)\b|\b(?:facebook|fb)\s+(?:cover|banner|header)\b/ },
  { key: 'x-header', label: 'encabezado de X', width: 1500, height: 500,
    re: /\b(?:portadas?|covers?|banners?|cabeceras?|encabezados?)\b(?:\s+(?:de|del|para|en|for|mi|la|el|perfil))*\s+(?:twitter|x)\b|\b(?:twitter|x)\s+(?:cover|banner|header)\b/ },
];

function detectPlatformCanvas(text) {
  const value = norm(text);
  const hit = PLATFORM_CANVASES.find((entry) => entry.re.test(value));
  return hit ? { key: hit.key, label: hit.label, width: hit.width, height: hit.height } : null;
}

// «rectángulo» is a frame only in a framing position; «dibuja un rectángulo
// rojo alrededor del logo» asks for a shape.
const RECTANGLE_FRAME_RE = /\b(?:sea|quede|este|en|a|como|formato|(?:forma|formato) de|hazl[ao]|ponl[ao]|dejal[ao]|vuelvel[ao]|version)\s+(?:en\s+)?(?:un\s+|mas\s+)?(?:rectangulo|rectangular|alargad[oa]|anch[oa])\b/;
const VERTICAL_RE = /\b(?:vertical|retrato|portrait)\b/;

/**
 * The frame the user asks an EXISTING picture to take, or null. `canvas` is
 * the exact published size when the platform has one; `frame` is the nearest
 * ratio every provider understands.
 */
function detectAdaptationFrame(text) {
  const value = norm(text);
  if (!value) return null;
  const platform = detectPlatformCanvas(value);
  if (platform) return { frame: '16:9', orientation: 'landscape', deliverable: platform.label, canvas: { width: platform.width, height: platform.height } };
  const spoken = directive.detectSpokenImageFrame(value);
  if (spoken) return spoken;
  const deliverable = directive.detectFollowupDeliverableFrame(value);
  if (deliverable) return deliverable;
  if (RECTANGLE_FRAME_RE.test(value)) {
    return VERTICAL_RE.test(value) ? { frame: '3:4', orientation: 'portrait' } : { frame: '16:9', orientation: 'landscape' };
  }
  return null;
}

/** «vertical 9:16 (historia)» */
function canvasName(target, language = 'en') {
  const size = target.canvas ? `${target.canvas.width}:${target.canvas.height}` : target.frame;
  const shape = { portrait: 'vertical', square: language === 'en' ? 'square' : 'cuadrado' }[target.orientation] || 'horizontal';
  return `${shape} ${size}${target.deliverable ? ` (${target.deliverable})` : ''}`;
}

const FILLS_THE_CANVAS = 'Redistribute and resize the elements so the composition fills the whole new canvas naturally; do not stretch, crop or frame the original or leave side bars. Keep all text and logos at least 8% away from every edge.';

/** What a change drawn on a new frame adds to its instruction. */
const newCanvas = (target) => `Draw it on a ${canvasName(target)} canvas. ${FILLS_THE_CANVAS}`;

/** Provider instruction for moving a finished design to another frame. */
function adaptationPrompt(instruction, target, { language = 'es' } = {}) {
  return language === 'en'
    ? `${instruction}\n\nAdapt THIS SAME design to a new canvas: ${canvasName(target)}. It is the same piece: except for what the request changes, keep the brand, logo, every text word for word, products, objects, colors and style. Do not change the subject, invent content or remove elements. ${FILLS_THE_CANVAS}`
    : `${instruction}\n\nAdapta ESTE MISMO diseño a un lienzo ${canvasName(target, language)}. Es la misma pieza: salvo lo que el pedido cambia, conserva la marca, el logo, todos los textos palabra por palabra, los productos, objetos, colores y estilo. No cambies de tema, no inventes contenido ni quites elementos. Redistribuye y reescala los elementos para que la composición ocupe todo el lienzo nuevo con naturalidad; no estires, recortes ni enmarques el original, ni dejes franjas laterales. Mantén todos los textos y logos al menos a un 8% de cada borde.`;
}

// ── Continuation or new picture ───────────────────────────────────────────

const NEW_QUALIFIER = '(?:otr[oa]s?|nuev[oa]s?|another|different|new)';
const ARTICLE = '(?:un|una|unos|unas|a|an|\\d+|dos|tres|cuatro|cinco|varias|varios)';
const CREATE = '(?:cre(?:a|ar|ame|es|e)|gener(?:a|ar|ame|es|e)|haz(?:me)?|hag(?:as|a|ame)|hacer(?:me)?|dibuj(?:a|ar|ame|es)|disen(?:a|ar|ame|es)|elabor(?:a|ar|ame|es)|ilustra(?:me)?|pinta(?:me)?|imagina|make|create|generate|draw|design)';
const WANT = '(?:quiero|necesito|dame|quisiera|me gustaria|i want|i need|give me)';
const PICTURE = '(?:imagen(?:es)?|fotos?|fotografias?|ilustracion(?:es)?|dibujos?|logos?|logotipos?|posters?|afiches?|carteles|cartel|banners?|flyers?|volantes?|portadas?|miniaturas?|retratos?|avatar(?:es)?|iconos?|stickers?|wallpapers?|infografias?|images?|photos?|pictures?|illustrations?|drawings?|covers?|thumbnails?)';
// Things that live INSIDE the current picture: «un fondo azul», «otro color»,
// «crea una versión más seria» keep working on it.
const PART = '(?:fondos?|colores|color|tonos?|bordes?|marcos?|sombras?|degradados?|brillo|contraste|luz|iluminacion|textos?|titulos?|subtitulos?|letras?|fuentes?|tipografias?|estilos?|version(?:es)?|variacion(?:es)?|variantes?|opcion(?:es)?|propuestas?|alternativas?|toques?|detalles?|efectos?|boton(?:es)?|lineas?|espacios?|margen(?:es)?|tamanos?|formatos?|angulos?|posicion|frases?|eslogan|slogan|numeros?|telefonos?|correos?|iconos?|background|colou?rs?|borders?|shadows?|texts?|titles?|fonts?|styles?|versions?|variations?|sizes?)';

const PART_OBJECT_RE = new RegExp(`\\b(?:${ARTICLE}|${NEW_QUALIFIER})\\s+(?:${NEW_QUALIFIER}\\s+)?(?:pequen[oa]s?\\s+|gran(?:de)?\\s+|buen[oa]?\\s+)?${PART}\\b`);
// The current picture named as the material or the thing being changed; «la
// imagen de un perro» names a new one.
const CURRENT_RE = /\b(?:est[aeo]s?|es[aeo]s?|la misma|el mismo|lo mismo|(?:la imagen|el diseno)(?!\s+de\s+(?:un|una|unos|unas)\b)|la anterior|el anterior|this|that|the same|it)\b/;
const NEW_CREATION_RE = new RegExp(`\\b${CREATE}\\s+(?:me\\s+)?(?:${ARTICLE}|${NEW_QUALIFIER})\\s+[a-z]|\\b${CREATE}\\s+(?:${PICTURE})\\b|\\b${WANT}\\s+(?:${ARTICLE}|${NEW_QUALIFIER})\\s+[a-z]|\\b${NEW_QUALIFIER}\\s+${PICTURE}\\b|\\b(?:desde cero|from scratch|empecemos de nuevo)\\b`);
// «ahora un perro en la playa», «un gato astronauta».
const BARE_SCENE_RE = new RegExp(`^(?:(?:ahora|y|mejor|ok|vale|now)\\s+)?${ARTICLE}\\s+[a-z]`);
const CHANGE_RE = /\b(?:edita|modific|retoc|ajust|cambi|quit|elimin|borr|agreg|anad|recort|restaur|aclar|oscure|gira|volte|rota|ampli|escal|mejor|conviert|convert|transform|reempla|sustitu|coloc|desenfoc|pon(?:le|l[ao]|me|er|gas?)?\b|dej(?:a|al|es)|hazl|vuelv|dale|sub(?:e|ir)|baj(?:a|ar|al)|reduc|aument|corrig|correg|traduc|escrib|inclu|mueve|muev|centr|aline|acomod|separ|junt|adapt|pasal|resalt|destac|optimiz|complet|arregl|cubr|tapa|saca|usa(?:r|ndo)?\b|falta|sobra|edit|modify|remove|erase|crop|replace|move|resize|translate|fix|add\b|put\b|keep\b|change)/;
const STATE_RE = /\b(?:que (?:sea|quede|tenga|diga|este|se vea|no|el|la|los|las)|mas|menos|sin|con|solo|demasiado|muy|more|less|without|with)\b/;
const DEFINITE_LEAD_RE = /^(?:(?:pero|y|ahora|me gusta|bien|ok|perfecto|genial)[\s,]+)*(?:pero\s+)?(?:el|la|los|las|mi|mis|su|al|en|de|the|my)\b/;

/**
 * True when the message works on the chat's current picture. Callers check
 * first that the chat really has one; questions about it are routed before.
 */
function continuesRecentImage(text) {
  const value = norm(text);
  if (!value) return false;
  // «dibuja un rectángulo rojo alrededor del logo» names a place in it.
  if (/\b(?:alrededor de|encima de|debajo de|al lado de|junto a|detras de|around|behind|next to)\s*l?\s*(?:el|la|los|las|the)?\s*(?:logo|texto|titulo|imagen|diseno|marca)\b/.test(value)) return true;
  const currentNamed = CURRENT_RE.test(value);
  // «un icono para una app de comida», «un fondo de pantalla de montañas»: a
  // word for a part, in a picture that is described by itself.
  const ownPicture = !currentNamed && pictureRequest(text).direct;
  if (NEW_CREATION_RE.test(value)) {
    if (currentNamed || (PART_OBJECT_RE.test(value) && !ownPicture)) return true;
    // «hazme un banner para Facebook»: a format with no subject of its own is
    // the format for this design; «un banner de zapatos» is another picture.
    const rest = value
      .replace(new RegExp(`\\b(?:${CREATE}|${WANT}|${ARTICLE}|${PICTURE}|${NEW_QUALIFIER})\\b`, 'g'), ' ')
      .replace(/\b(?:facebook|fb|instagram|whatsapp|youtube|tiktok|linkedin|twitter|historias?|story|pagina|perfil|redes|sociales|horizontal|vertical|cuadrad[oa]|rectangular|para|de|del|en|mi|la|el|por|favor|porfavor|for|my|the)\b/g, ' ')
      .trim();
    return !rest && !new RegExp(`\\b${NEW_QUALIFIER}\\s+${PICTURE}\\b`).test(value) && Boolean(detectPlatformCanvas(value) || directive.detectImageFrame(value));
  }
  if (ownPicture) return false;
  if (currentNamed || PART_OBJECT_RE.test(value)) return true;
  if (BARE_SCENE_RE.test(value)) return false;
  if (CHANGE_RE.test(value) || DEFINITE_LEAD_RE.test(value) || detectAdaptationFrame(value)) return true;
  const words = value.split(' ').length;
  if (words <= 3) return true;
  // «afiche de pizza con queso», «paisaje de montañas al atardecer»: a scene
  // with its own subject.
  return STATE_RE.test(value.split(' ').slice(0, 3).join(' '));
}

/** True for a picture described by itself, whatever picture the chat shows. */
const describesNewPicture = (text) => pictureRequest(text).direct && !continuesRecentImage(text);

module.exports = { detectPlatformCanvas, detectAdaptationFrame, adaptationPrompt, canvasName, newCanvas, continuesRecentImage, describesNewPicture };
