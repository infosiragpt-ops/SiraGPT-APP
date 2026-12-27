'use strict';

/**
 * Whether a message speaks of something in 3D, and whether its words plainly
 * order a real 3D model, that is turned round, downloaded and printed. When they
 * do not, the model of the turn says it (picture-judge.js). The page reads this
 * file too: nothing here may need the server.
 */

const { meantWords } = require('../meant-words');

const THREE_D = '(?:3 ?d|tres dimensiones|tercera dimension|tridimensional(?:es)?|three[- ]dimension(?:s|al))';
const A_FILE = '(?:glb|gltf|stl|usdz|3mf|fbx)';
const SPEAKS_RE = new RegExp(`\\b(?:${THREE_D}|${A_FILE}|(?:archivo|formato|en|file|format|in) obj|realidad aumentada|augmented reality)\\b`);

const ASKS_RE = /^(?:(?:y|pero|and|but) )?(?:que|cual(?:es)?|como|cuant[oa]s?|donde|por que|para que|quien|se puede|es posible|sirve|hay|what|how|which|why|where|is|are|does|do|can you tell)\b/;
const REFUSED_RE = /\b(?:no (?:lo |la |los |las )?(?:quiero|pongas|hagas|conviertas|pases|necesito)|sin (?:el )?(?:efecto )?3 ?d|don t|do not)\b/;
// The chat has better tools for these: a chart, a plan, a molecule, a part with its exact measures, code, a document.
const OTHER_TOOLS_RE = /\b(?:grafi[cq]\w*|barras|histogramas?|charts?|plots?|planos?|diagramas?|mapas?|moleculas?|proteinas?|funcion(?:es)?|ecuacion(?:es)?|superficies?|autocad|dxf|\d+(?:[.,]\d+)?(?: ?(?:x|por) ?\d+(?:[.,]\d+)?)+|\d+ ?mm|milimetros?|tornillos?|engranajes?|codigo|script|three ?js|blender|unity|unreal|openscad|react|html|web|word|excel|ppt|power ?point|presentacion(?:es)?|diapositivas?|documentos?|pdf)\b/;
// Words about it: ideas, advice, a price, a course.
const WORDS_RE = /\b(?:ideas?|consejos?|tips|recom\w+|precios?|cuesta|comprar|impresoras?|filamentos?|cursos?|tutorial(?:es)?|expli\w+|busca\w*|investig\w+|escrib\w+|ensayos?|resum\w+|listas?|advice|printers?|price|tutorials?|explain|write)\b/;
// Only the look of a picture, still or moving.
const A_LOOK_RE = new RegExp(`\\b(?:(?:estilo|efecto|look|aspecto|apariencia|acabado|tipo|style|effect) (?:en |de |con )?(?:el )?${THREE_D}|${THREE_D} (?:style|effect|look)|render(?:s|iza\\w*)?|ilustracion(?:es)?|illustrations?|icon(?:o|os|s)?|stickers?|pegatinas?|emojis?|avatar(?:es|s)?|wallpapers?|fondos?|posters?|afiches?|flyers?|banners?|miniaturas?|portadas?|pixar|disney|animacion(?:es)?|animado|videos?|gifs?|peliculas?|lentes|cine)\\b`
  + '|\\b(?:un|una|unos|unas|otr[oa]s?|a|an|another|\\d+|dos|tres|cuatro|varias|mas) (?:[a-z]+ ){0,2}?(?:imagen(?:es)?|fotos?|fotografias?|dibujos?|images?|pictures?|photos?|drawings?)\\b'
  + '|\\b(?:cre|gener|ha|dibuj|mak)[a-z]* (?:imagen(?:es)?|images?)\\b');
const A_MODEL_RE = new RegExp(`\\b(?:(?:modelos?|modelado|modelar|objetos?|figuras?|figuritas?|esculturas?|munec[oa]s?|maquetas?|piezas?|archivos?|llaveros?|trofeos?|letras?|models?|objects?|figures?|figurines?|sculptures?|assets?|mesh|letters) (?:[a-z]+ ){0,4}?(?:en |in )?${THREE_D}|${THREE_D} (?:models?|objects?|prints?|figures?|mesh|files?|scans?|letters))\\b`);
const TURNED_RE = new RegExp(`\\b(?:en|a|in|into|to) ${THREE_D}\\b`);
const PRINTED_RE = /\b(?:imprim|impres|print)/;
const FILE_RE = new RegExp(`\\b(?:${A_FILE}|(?:archivo|formato|en|file|format|in) obj|realidad aumentada|augmented reality)\\b`);

/** Lower case, without accents, signs nor what is quoted: a name is not an order. */
const fold = (text) => meantWords(String(text || '').slice(0, 4000)).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/"[^"\n]{0,200}"|«[^»\n]{0,200}»|“[^”\n]{0,200}”/g, ' ').replace(/\b3-d\b/g, '3d').replace(/[^a-z0-9.,]+/g, ' ').replace(/[.,](?!\d)/g, ' ').replace(/ +/g, ' ').trim();

/** «hazlo en 3D», «un ícono 3D», «¿qué es un STL?» */
const speaksOf3d = (text) => SPEAKS_RE.test(fold(text));

/** «convierte mi logo en 3D», «dámelo en STL»: a model, whoever reads it. */
function orders3d(text) {
  const said = fold(text);
  if (!SPEAKS_RE.test(said) || ASKS_RE.test(said) || [REFUSED_RE, OTHER_TOOLS_RE, WORDS_RE, A_LOOK_RE].some((one) => one.test(said))) return false;
  return A_MODEL_RE.test(said) || TURNED_RE.test(said) || FILE_RE.test(said) || PRINTED_RE.test(said);
}

/** «escribe su descripción y hazla en 3D»: beside something written, a part of the message orders it. */
const alsoOrders3d = (text) => String(text || '').slice(0, 4000)
  .split(/[,;:.!?\n]+(?:\s|$)|\s(?:y|e|and|then|luego|despu[eé]s|tambi[eé]n|adem[aá]s)\s/i).some(orders3d);

module.exports = { speaksOf3d, orders3d, alsoOrders3d };
