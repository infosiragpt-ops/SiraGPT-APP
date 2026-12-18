'use strict';

// Only analyse commands outside literal copy. Never send this projection to a
// provider instead of the original request (e.g. the title “SIN LOGO 9:16”).
const LITERAL = /"([^"\n]+)"|«([^»\n]+)»|“([^”\n]+)”|‘([^’\n]+)’|(?<![\p{L}\d])'([^'\n]+)'(?![\p{L}\d])/gu;

function unquoted(text) {
  return String(text ?? '').replace(LITERAL, ' ').replace(/\s+/g, ' ').trim();
}

function positiveCues(text) {
  return unquoted(text)
    .replace(/\b(?:sin|evita(?:ndo)?|no (?:incluyas|pongas|agregues|uses)|without|avoid|no|not)\s+[^.,;!?\n]{1,110}?(?=\s+(?:con|en|para|pero|estilo|formato|with|in|for|but|style)\b|[.,;!?\n]|$)/gi, ' ')
    .replace(/\s+/g, ' ').trim();
}

// Only a direct object counts. "Quita el perro del fondo" is an object
// edit, and "quiero un logo sin fondo" is a new generation.
const REMOVE = /\b(?:(?:quita(?:le|rle|r|me|s)?|quites|elimina(?:le|rle|r|me|s)?|elimines|borra(?:le|r|me)?|borres|remueve(?:le)?|retira(?:le|r)?|saca(?:le|r)?) (?:solo |unicamente )?(?:(?:el|su|este) )?fondo|(?:remove|erase|delete|strip) (?:(?:the|this|its|image|photo) ){0,2}background|background removal)\b/;
const ALPHA = /\b(?:sin (?:el )?fondo|fondo (?:(?:sea|quede) )?(?:totalmente )?transparente|transparente (?:el |su )?fondo|transparent background|background transparent|without (?:a |the )?background|no background)\b/;
const KEEP = /\b(?:no (?:le |me )?(?:quit\w*|elimin\w*|borr\w*|remuev\w*|quiero|hagas|dejes)|sin (?:quitar|eliminar|borrar)|(?:don't|do not|never|without) (?:remov\w*|eras\w*|delet\w*))\b[^.,;]{0,28}\b(?:fondo|background)\b/;
const REPLACE = /\b(?:sustitu\w*|reemplaz\w*|replace|swap)\b|\b(?:cambia\w*|change|pon(?:le|lo|la)?|coloca(?:lo|la)?|agrega|anade|add|use|set|put)\b[^.,;]{0,35}\b(?:otro|uno|fondo|background|paisaje|escena|blanco|negro|azul|white|black|blue|new|en|in|on)\b|\b(?:fondo|background) (?:por|con|para poner|with|to) (?!transparen)\S+/;
const ASK = /^(?:por favor |please )?(?:como (?!portada|banner|cover|miniatura|historia|foto de perfil)|how |explica(?:me)? |ensena(?:me)? |dime como |que (?!sea|tenga|este|quede)|what |why |por que |tutorial |consejos |pasos |instrucciones |show me how |explain |describe )|\b(?:prompt para|prompt for|tutorial|pasos para|codigo para|script para|instructions for|ideas para|ayuda para aprender)\b/;
const LEARN_OR_DESCRIBE = /\b(?:explicame|me expliques|ensename|me ensenes|dime como|quiero saber|me puedes decir|describe|describeme|puedo aprender|tell me how|explain how)\b|\b(?:dame|haz(?:me)?|genera|quiero|escribe|write|give me) (?:una? |la |el |a |the )?(?:prompt|descripcion|tutorial|texto alternativo|description|alt text|caption|analisis|resumen|ideas?)\b/;
const DECLINE = /^(?:por favor |please )?(?:no (?:me |quiero que )?(?:generes|crees|hagas|edites|dibujes)|(?:don't|do not|never) (?:create|generate|draw|edit))\b/;

function normalize(text) {
  return String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/^[¿¡?!\s]+/, '').replace(/[?!.,;:]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function imageDiscussion(text) {
  const norm = normalize(unquoted(text));
  return ASK.test(norm) || LEARN_OR_DESCRIBE.test(norm) || DECLINE.test(norm) || (KEEP.test(norm) && !/\b(?:cambia|edita|agrega|ponle|change|add)\b/.test(norm));
}

// A cutout may run without generative editing ONLY when the whole request
// is accounted for. Anything left over (another change, target, style,
// dimensions, etc.) belongs to the selected editor.
function backgroundIntent(text) {
  const norm = normalize(unquoted(text)).replace(/\b(?:por ?favor|porfa|please)\b/g, ' ').trim();
  if (!/\b(?:fondo|background)\b/.test(norm)) return null;
  if (imageDiscussion(text)) return 'discuss';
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

function requiresAlpha(intent) {
  return intent === 'cutout' || intent === 'transparent-edit' || intent === 'alpha';
}

// Agent calls may echo the target extracted by parseImageEdit. This is
// still a whole-canvas cutout, unlike a selection or another named region.
function cutoutEligible({ intent, target, sourceCount, count, selection, mask, operation }) {
  return intent === 'cutout' && operation === 'edit' && !selection && !mask
    && sourceCount === 1 && Number(count ?? 1) === 1
    && (!target || /^(?:(?:el|the) )?(?:fondo|background)(?: transparente)?$/.test(normalize(target)));
}

const EXPLICIT_LETTERING_CUE_RE = /\b(?:que\s+diga|con\s+el\s+texto|con\s+la\s+frase|con\s+el\s+titulo|con\s+las\s+palabras|letrero|rotulo|cartel\s+con|texto\s*:|titulo\s*:|with\s+(?:the\s+)?text|that\s+says|reading|saying|titled|headline)\b/i;
const TYPOGRAPHIC_DELIVERABLE_RE = /\b(?:logos?|logotipos?|posters?|cartel(?:es)?|afiches?|flyers?|portadas?|covers?|banners?|miniaturas?|thumbnails?|infografi(?:a|as)|etiquetas?|packaging|empaque|camisetas?|letreros?|neones?)\b/i;

/**
 * Extract exact quoted strings intended for on-image typographic rendering.
 */
function extractQuotedTypography(text) {
  const raw = String(text == null ? '' : text);
  if (!raw) return [];
  const norm = normalize(positiveCues(raw));
  const hasExplicitCue = EXPLICIT_LETTERING_CUE_RE.test(norm);
  if (!hasExplicitCue && (!TYPOGRAPHIC_DELIVERABLE_RE.test(norm)
      || /\b(?:sin (?:texto|letras)|(?:no|without) text)\b/i.test(unquoted(raw)))) return [];

  const matches = [];
  for (const match of raw.matchAll(LITERAL)) {
    const prefix = normalize(raw.slice(Math.max(0, match.index - 48), match.index));
    if (/\b(?:sin|evita|omite|no incluyas|no pongas|without|avoid|exclude)(?: (?:la palabra|el texto|the words?))?$/.test(prefix)) continue;
    const val = match.slice(1).find(Boolean).replace(/\s+/g, ' ').trim();
    if (val && val.length <= 160 && !matches.includes(val)) matches.push(val);
  }
  return matches.slice(0, 3);
}

module.exports = { LITERAL, unquoted, positiveCues, backgroundIntent, requiresAlpha, cutoutEligible, imageDiscussion, extractQuotedTypography };
