'use strict';

/**
 * The format a message asks for a picture: a size, a sheet of paper, a ratio,
 * or the use people name («una miniatura para YouTube», «tamaño A4»). Pure: no
 * model and no I/O, so the same words always give the same format. What these
 * rules do not know (the banner of a site nobody listed here) is left to the
 * model that words the picture; see picture-instruction.js.
 *
 * @typedef {object} PictureFormat
 * @property {string} name     as a person calls it: «miniatura de YouTube»; '' for a plain ratio
 * @property {number} width
 * @property {number} height
 * @property {boolean} exact   delivered with those pixels; otherwise the numbers are only a ratio
 * @property {number} [dpi]    of a piece that is printed
 * @property {string} [note]   what the image model has to know of that place
 * @property {boolean} [redesign]  another kind of design: a photo does not become one by changing its shape
 */

// The pieces that come in a list.
const LISTED = '(?:flyers?|flayers?|volantes?|afiches?|posters?|carteles|cartel|banners?|portadas?|logos?|tarjetas?|historias?|posts?|publicacion(?:es)?|stickers?|menus?|folletos?|tripticos?|invitacion(?:es)?|diplomas?|miniaturas?|letreros?|fotos? de perfil|story|stories|cards?|thumbnails?)';
// «un logo & un banner», «un post para mi bar además de una historia»: however they are joined, they are like «un logo y un banner».
const JOINED_RE = new RegExp(`(\\b(?:una?|otr[oa]|an?|another|\\d{1,2}) ${LISTED}\\b[^,.]{0,60}?)(?: ?[|–—] ?| (?:(?:y|e|and) )?(?:junto con|(?:ademas|aparte)(?: de)?|asi como|tambien|luego|along with|as well as|plus|also) )(?=(?:una?|otr[oa]|an?|another) ${LISTED}\\b)`, 'g');
// The pieces as they are typed in a hurry.
const MISTYPED = Object.entries({
  banner: 'baner|vaner', tarjeta: 'targeta', invitacion: 'invitasion|imvitacion|imbitacion|inbitacion', publicacion: 'publicasion', presentacion: 'presentasion',
  historia: 'istoria', afiche: 'afich|afice|afishe', flyer: 'flyr|flaier|flier|flyier', logo: 'loguito|logito',
}).flatMap(([word, typed]) => typed.split('|').map((one) => [one, word]));
const MISTYPED_RE = new RegExp(`\\b(?!afiches\\b)(${MISTYPED.map(([typed]) => typed).join('|')})(e?s)?\\b`, 'g');
const TYPED = new Map(MISTYPED);
// «8 íconos para mi web: casa, teléfono, menú», «íconos de teléfono, correo y ubicación»: what each one shows, and no canvas.
const ICONS_RE = /\b((?:iconos|icons|emojis)\b(?:[^.;:]{0,80}:|(?= (?:de|of) [a-z]+(?:,| (?:y|e|and) [a-z]+(?:$|[,.;]))))) ?([^.;:]+)/g;
const EACH = 'cada_cosa';
// «para subir a mi estado», «para ponerla de estado»: that is where it is seen.
const TO_PUBLISH_RE = /\b(?:para|pa|que (?:pueda|quiero|voy a)|(?:la |lo )?(?:quiero|quisiera|voy a|vamos a|necesito)|(?:i want|need|going) to|to) (?:poder )?(?:subir|poner|publicar|compartir|usar|postear|colgar|pasar|mandar|mostrar|cargar|post|put|upload|share|use)(?:l[ao]s?|me)? (?:it |them )?(?:a|al|en|de|como|por|to|on|in|as) (?=(?:(?:mis?|el|la|las|los|un|una|nuestr[oa]s?|my|the|our) )?(?:estados?|historias?|stor(?:y|ies)|status|reels?|feed|muro|perfil)\b)/g;
// «almuerzos a 8k», «arepas desde 4k»: pesos, as they write thousands in Colombia, Chile and Argentina. «Smart TV 4K», «cámaras full HD», «carrera 4K»: that thing. Not «pásalas a 4K» nor «una cámara antigua en 4K».
const PIXELS_OF_A_THING_RE = new RegExp('((?:\\b(?!(?:fotos|imagenes|images|photos|todas|ellas|\\w+l[ao]s) )[a-z]{3,}s (?:a|desde)|\\b(?:desde|por(?: solo)?|cuestan?|valen?|precio:?)|\\$) ?)[48]k\\b(?! (?:de )?(?:resolucion|calidad|uhd|ultra|hd)\\b)'
  + '|(\\b(?:tvs?|televisor(?:es)?|monitor(?:es)?|camaras?|hdmi|proyector(?:es)?|videos?|grabacion(?:es)?|filmacion(?:es)?|carreras?|corridas?|maraton|caminata|trote|race)\\b(?: (?!en |in |calidad )[^ .,;]+){0,5}? )(?:[48]k(?: uhd)?|full ?hd|fhd|uhd|1080p)\\b'
  + '|\\b(?:[48]k|full ?hd|uhd)(?= (?:uhd )?(?:smart ?)?(?:tvs?|televis\\w+|monitors?|cameras?|projectors?)\\b)', 'g');
// «Proverbios 3:5», «ponle salmos 16:9»: a verse, and not a shape. «Gladiadores romanos 16:9» and «mi hija Génesis 9:16» may be either: format-doubts.js asks.
const BOOKS = 'genesis|exodo|levitico|deuteronomio|josue|jueces|cronicas|nehemias|salmos?|proverbios|eclesiastes|cantares|isaias|jeremias|lamentaciones|ezequiel|oseas|habacuc|zacarias|malaquias|mateo|lucas|hechos|romanos|corintios|galatas|efesios|filipenses|colosenses|tesalonicenses|timoteo|hebreos|apocalipsis'
  + '|exodus|joshua|judges|chronicles|psalms?|proverbs|ecclesiastes|isaiah|jeremiah|ezekiel|matthew|romans|corinthians|galatians|ephesians|philippians|colossians|thessalonians|timothy|hebrews|revelation';
const CITED = '(?:versiculos?|citas?|pasajes?|textos? biblicos?|biblia|verses?|scripture|pon(?:le|er|erle|ga|gale)?|agreg\\w*|anad\\w*|add|put|dig[ao]|dice|says?|escrib\\w*|escrit[oa]s?)(?: (?:biblic[oa]s?|abajo|arriba|del?|el|la|los|a|es|por|from|of|the|is|to))*:?';
const A_VERSE = '\\d{1,3} ?: ?\\d{1,3}(?:-\\d{1,3})?';
const VERSE_RE = new RegExp(`\\b(${CITED} (?:${BOOKS})) ${A_VERSE}|\\b(${BOOKS}) (?!(?:16 ?: ?9|9 ?: ?16|1 ?: ?1|4 ?: ?5|4 ?: ?3|3 ?: ?4|2 ?: ?3|3 ?: ?2|21 ?: ?9)(?![\\d-]))${A_VERSE}`, 'g');
// The same word, and another thing: «300 metros cuadrados», «Times Square», «tarjeta madre», «a two story house», «volante para auto».
const ANOTHER_THING_RE = new RegExp(`\\b(?:${[
  '(?:metros?|mts?2?|m|varas?|pies|kilometros?|km|yardas?|cm|centimetros?|leguas?) cuadrad[oa]s?', 'pantalones? cuadrados?', 'juan (?:guillermo )?cuadrado', '(?:times|trafalgar|union|washington|madison) square', 'square (?:nails?|neck|pizzas?|tables?|cakes?|sunglasses|glasses|frames?|jaw|feet|foot|ft|meters?|metres?|miles?|yards?|inches|root|dance|enix|garden|footage)',
  'propiedad horizontal', 'landscap(?:ing|ers?)', 'landscape (?:company|business|architect\\w*|design(?:er)?s?|services?|contractors?|maintenance|crew|lighting|supply)',
  '(?:techos?|vidrios?|parabrisas|quemacocos|ascensor(?:es)?|elevador(?:es)?|bus(?:es)?|tren(?:es)?) panoramic[oa]s?', 'radiografias? panoramicas?', 'panoramic (?:sun ?)?roof',
  'tarjetas? (?:madres?|de video|graficas?|(?:micro ?)?sd|sim|de memoria|de sonido|de red|electronicas?)', 'volantes? (?:de|para) (?:autos?|carros?|coches?|motos?|camion(?:es)?|juegos?|play ?station|ps[345]|xbox|simulador)(?! (?:usad|nuev|seminuev|en venta|de (?:lujo|segunda|ocasion)))',
  'vallas? (?:de|para) (?:madera|metal(?:icas?)?|hierro|pvc|jardin(?:es)?|perros?|construccion|obras?)', 'cabeceras? (?:de cama|matrimonial(?:es)?|king|queen|individual(?:es)?|tapizadas?|capitone)',
  '(?:couch|sofa|seat|pillow|car|duvet|mattress|chair|boat|pool|grill) covers?', 'covers? (?:bands?|ups?|charges?|songs?|crops?|girls?)', '(?:one|two|three|four|single|multi|[1-9])[ -](?:story|stories|storey)(?= (?:houses?|homes?|buildings?|apartment|duplex|townhouse|mansion|cabin|cottage|condo))',
  'post[ -](?:construction|natal|partum|surgery|op|malone|workout|covid)', 'wallpaper (?:install\\w*|removal|hanging|stores?|shops?|business|company|services?)', 'tripticos? de(?= (?:cuadros?|lienzos?|pinturas?)\\b)', 'shorts? (?:hair|haircuts?|sleeves?|nails?)',
].join('|')})\\b`, 'g');
const ANOTHER_THING = 'otra_cosa';
// «foto profesional para LinkedIn», «a headshot for LinkedIn»: the one of the profile.
const FOR_A_CAREER_RE = /\b(?:fotos?|fotografias?|retratos?|headshots?|portraits?)((?: (?:profesional(?:es)?|professional|corporativ[oa]s?|ejecutiv[oa]s?|formal(?:es)?|business|headshots?|photos?|elegantes?|seri[oa]|mi[oa]))*) (?:para|for|de|en) (?:(?:mi|el|my) )?(?:perfil (?:de|en) )?(?=linked ?in\b(?! (?:de|sobre|del|about)\b))/g;
// «un flyer con mi logo y WhatsApp, gracias»
const THANKS_AT_THE_END_RE = /(?:[ ,.;!]{1,4}(?:(?:por favor|porfa(?:vor)?|porfis|please|pl[iz]?s|(?:muchas |mil )?gracias|thank you|thanks|de antemano|urgente)(?![\w:])))+[ .!]*$/;
const IS_WRITTEN_RE = /(?:^|\b(?:dig[ao]n?|dicen?|says?|saying|reads?|textos?|frase|palabra|mensaje|tarjet(?:a|ita)s?|cards?|stickers?|de|con|y|e|un|una|unas|the|and|with|solo|accion|dar|dando|dia))$/; // «una tarjeta con flores que diga gracias»
// «un menú A4 acostado», «hoja carta parada»
const [LIES_DOWN_RE, STANDS_RE] = ['(?:acostad[oa]|echad[oa]|tumbad[oa]|de lado|de costado)', '(?:parad[oa]|de pie)'].map((so) => new RegExp(`\\b(a[0-7]|carta|oficio|hoja|papel|tabloide|formato) ${so}\\b`, 'g'));
// «voltea la imagen horizontalmente», «flip it horizontally»: the same canvas, the other way round
const FLIPS_IT_RE = /\b((?:volte|reflej|inviert|invert|espej|flip|mirror|dale la vuelta|efecto espejo)[^,.;]{0,40}?) (?:horizontalmente|verticalmente|horizontally|vertically)\b/g;
/** They are looked for only at the end, however long the message is. */
const withoutThanks = (value) => {
  const from = Math.max(0, value.length - 200);
  return value.slice(0, from) + value.slice(from).replace(THANKS_AT_THE_END_RE, (said, at) => (IS_WRITTEN_RE.test(value.slice(Math.max(0, from + at - 40), from + at)) ? said : ''));
};
const plain = (text) => withoutRefused(withItsSides(published(withoutThanks(String(text ?? '')
  // What goes in quotes is written in the picture, it does not describe it.
  .replace(/"[^"]*"|«[^«»]*»|“[^“”]*”/g, ' ')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/\bPA\b/g, /[a-z]{2}/.test(text) ? ' ' : 'PA') // «Lancaster PA, phone 717…», and not «HAZ UN FLYER PA MI BAR»
  .toLowerCase()
  .replace(/[¡¿\u200d\ufe0f]|\p{Extended_Pictographic}/gu, ' ')
  .replace(/\s+/g, ' ')
  .replace(/(?: ?[,;])+/g, ',').replace(/,(?=[^\s\d])/g, ', ').replace(/([^\s\d],)(?=\d)/g, '$1 ') // «facebook,instagram», «mi bar,9x5 cm», and not «1,5 m»
  // A space that slipped one letter, and the usual misspellings.
  .replace(/\bpara? a?p[oa]rtadas?\b/g, 'para portada')
  .replace(/\bmin(?:i|u)a?tu[rt]a(s?)\b|\bminitura(s?)\b/g, 'miniatura$1$2')
  .replace(FLIPS_IT_RE, '$1')
  .replace(/\bo?h?orizontal\w*|\borisontal\w*/g, 'horizontal')
  .replace(/\bvert(?:ial|cal|ica)\b/g, 'vertical')
  .replace(/\b(formato|tamano|format|size) ?: ?(?=[a-z\d])/g, '$1 ') // «Formato: historia»
  .replace(/\brect?an?gulo\b/g, 'rectangulo')
  // «agrega mi número de teléfono», «fundas de celular»: no wallpaper of a phone.
  .replace(/\b(numeros?|fundas|carcasas|cases|tiendas?|reparacion(?:es)?|servicio|tecnicos?|accesorios?|cargador(?:es)?|ventas?|repuestos?) (?:de|del) (?=(?:mi |tu |su |el )?(?:telefono|celular|movil|cel|iphone|android|samsung|xiaomi)\b)/g, '$1 ')
  .replace(MISTYPED_RE, (said, word, plural = '') => TYPED.get(word) + plural)
  .replace(/\b(?:buen|perfecto|excelente|optimo|mal|cualquier|todos los) estados?\b|\bestado:? (?:\d{1,2}(?:[.,]\d)? ?(?:de|\/) ?10|impecable|funcional|como nuev[oa]|de (?:conservacion|uso|bateria))\b/g, ' ') // «vendo sofá en buen estado para face», «estado 10/10»
  .replace(/\b(\d{1,2}(?:[.,]\d{1,2})?) ?(?:metros?|mts?|m) ?(?:x|por|by) ?(\d{1,2}(?:[.,]\d{1,2})?) ?(metros?|mts?|m)\b/g, '$1x$2 $3')
  .replace(/\bpa\b['’]?(?! (?:phone|tel\w*|cel\w*|whats\w*|instagram|facebook|ig|fb|call|text)\b:? ?[@(+]?\d)/g, 'para')
  .replace(/\bpal\b/g, 'para el')
  .replace(/\b(mi|el|del|al|de|para|en|por) face\b(?! (?:to|id)\b)/g, '$1 facebook')
  .replace(ICONS_RE, (said, icons, names) => [`${icons} ${EACH}`, ...names.split(/, (?:(?:y|e|and) )?| (?:y|e|and) /).filter((name) => /^(?:una?|otr[oa]|an?|another|tambien|ademas|also) /.test(name))].join(', '))
  .replace(/ ?& ?(?=(?:una?|otr[oa]|an?|another) )/g, ' y ').replace(JOINED_RE, '$1 y ')
  // «un post y una historia de Navidad»: beside a post it is the one that is published.
  .replace(/\b((?:posts?|publicacion(?:es)?)\b[^.;]{0,60}?(?:,|\+|\b(?:y|e|mas)\b) ?(?:otra |una |1 ))historia\b/g, '$1story')
  .replace(/\b((?:posts?|publicacion(?:es)?)(?: (?:para|de) \w+(?: \w+)?)?(?:,| ?\+| y| e| mas) ?)historia\b/g, '$1story') // and not «un post sobre arte, historia y cultura»
  .replace(TO_PUBLISH_RE, 'para ').replace(EACH_SCREEN_RE, '$1 $3 y $2 $3').replace(ITS_COVER_AND_PROFILE_RE, '$1 $2 y foto de perfil $2').replace(/\b(portadas?) (?:y|e) (?:(?:el|la|un|una|mi) )?perfil\b/g, '$1 y foto de perfil')
  .replace(PIXELS_OF_A_THING_RE, (said, price, thing) => `${price || thing || ''}${ANOTHER_THING}`).replace(VERSE_RE, (said, cited, book) => cited || book).replace(ANOTHER_THING_RE, ANOTHER_THING).replace(FOR_A_CAREER_RE, 'foto de perfil$1 para ')
  .replace(LIES_DOWN_RE, '$1 horizontal').replace(STANDS_RE, '$1 vertical').replace(/\bfondos? pantallas?\b/g, 'fondo de pantalla')
).trim())));

const px = (name, width, height) => ({ name, width, height, exact: true });
const shape = (name, width, height) => ({ name, width, height, exact: false });

const PRINT_DPI = 300;
const MOST_PRINT_PIXELS = 9_000_000; // an A4 sheet at 300 dpi

/** A sheet, in centimetres: 300 dpi, or as many as a large piece needs. */
function paper(name, width, height) {
  const inches = (width * height) / (2.54 * 2.54);
  const dpi = Math.min(PRINT_DPI, Math.floor(Math.sqrt(MOST_PRINT_PIXELS / inches)));
  return { name, width: Math.round((width / 2.54) * dpi), height: Math.round((height / 2.54) * dpi), exact: true, dpi, note: 'It is printed and trimmed: the background reaches every edge, and the words stay 6% inside.' };
}

/** «foto carnet»: a small print, and a finer one. */
const officialPhoto = (width, height, note) => ({ ...paper('foto carnet', width, height), width: Math.round((width / 2.54) * 600), height: Math.round((height / 2.54) * 600), dpi: 600, note });

// ── Sizes said with numbers ───────────────────────────────────────────────

const CENTIMETRES = { cm: 1, mm: 0.1, m: 100, in: 2.54, ft: 30.48 };
const UNITS = 'pixeles|pixels|pixel|px|centimetros|centimetro|cms?|milimetros|milimetro|mm|metros|metro|mts?|m|pulgadas|pulgada|pulg|inches|inch|in|pies|feet|foot|ft';
const unitOf = (word) => {
  if (!word) return '';
  if (/^p(?:x|ix)/.test(word)) return 'px';
  if (/^c/.test(word)) return 'cm';
  if (/^mi|^mm/.test(word)) return 'mm';
  if (/^(?:pie|f)/.test(word)) return 'ft';
  return /^m/.test(word) ? 'm' : 'in';
};
const MEASURES_RE = new RegExp(`(?<![\\d.,:])(\\d{1,5}(?:[.,]\\d{1,2})?)\\s?(${UNITS})?\\s?(?:x|×|\\*|por|by)\\s?(\\d{1,5}(?:[.,]\\d{1,2})?)(?:\\s?(${UNITS})\\b)?(?![\\d:])`, 'g');
// «de 60 cm de ancho por 90 de alto», «2 metros de alto x 1 de ancho», «ancho 1080 alto 1920»: 60x90 cm. The one of a table says nothing of its picture.
const [WIDE, TALL] = ['(?:de )?(?:ancho|anchura|base|wide|width)', '(?:de )?(?:alto|altura|largo|high|tall|height|long)'];
const [ITS_SIDE, AND_BY] = [`(\\d{1,5}(?:[.,]\\d{1,2})?) ?(${UNITS})?`, '(?:,| ?x| por| y| by| and| con)? '];
const [LONG, HIGH] = ['(?:de )?(?:largo|longitud)', '(?:de )?(?:alto|altura)'];
const BY_ITS_SIDES = [[`${ITS_SIDE} ${LONG}${AND_BY}${ITS_SIDE} ${HIGH}`, false], [`${ITS_SIDE} ${HIGH}${AND_BY}${ITS_SIDE} ${LONG}`, true], [`${ITS_SIDE} ${WIDE}${AND_BY}${ITS_SIDE} ${TALL}`, false], [`${ITS_SIDE} ${TALL}${AND_BY}${ITS_SIDE} ${WIDE}`, true], [`${WIDE}(?: de)?:? ${ITS_SIDE}${AND_BY}${TALL}(?: de)?:? ${ITS_SIDE}`, false], [`${TALL}(?: de)?:? ${ITS_SIDE}${AND_BY}${WIDE}(?: de)?:? ${ITS_SIDE}`, true]]
  .map(([re, isTallFirst]) => ({ re: new RegExp(`\\b${re}\\b`, 'g'), isTallFirst }));
/** «2 metros de ancho por 80 de alto» are 80 cm. */
const sidesSaid = (a, unitA, b, unitB) => (unitA && unitB ? `${a} ${unitA} x ${b} ${unitB}` : unitOf(unitA) === 'm' && !unitB && number(a) < 10 && number(b) >= 30 ? `${a} m x ${b} cm`
  : unitOf(unitB) === 'm' && !unitA && number(b) < 10 && number(a) >= 30 ? `${a} cm x ${b} m` : `${a}x${b}${unitB || unitA ? ` ${unitB || unitA}` : ''}`);
function withItsSides(value) {
  if (!/\b(?:ancho|anchura|base|largo|longitud|wide|width)\b/.test(value)) return value;
  const isOfIt = (at, all) => !/[a-z]/.test(all.slice(0, at)) || OF_THE_PIECE_RE.test(justBefore(all, at)) || HAS_THAT_SIZE_RE.test(justBefore(all, at)) || /\b(?:mid[ae]n?|sea|make it|dimension(?:es)?|medidas?)(?: (?:de|es))?[ :]*$/.test(justBefore(all, at)) || WHAT_HANGS_RE.test(all);
  return BY_ITS_SIDES.reduce((text, { re, isTallFirst }) => text.replace(re, (said, a, unitA, b, unitB, at, all) => (isOfIt(at, all) ? sidesSaid(...(isTallFirst ? [b, unitB, a, unitA] : [a, unitA, b, unitB])) : said)), value);
}
const RATIOS = new Set(['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '5:7', '7:5', '9:16', '16:9', '10:16', '16:10', '9:21', '21:9',
  '9:19.5', '19.5:9', '9:20', '20:9', '9:18', '18:9', '1:2', '2:1', '1:3', '3:1', '1:4', '4:1', '3:5', '5:3', '5:8', '8:5', '2.35:1', '2.39:1', '1.91:1', '32:9']);
const RATIO_RE = /(?<![\d:.,])(\d{1,2}(?:[.,]\d{1,2})?)\s?[:x]\s?(\d{1,2}(?:[.,]\d)?)(?![\d:]|[.,]\d)/g;
const CALLED_SO_RE = /\b(?:en|a|it|to|formato|format|proporcion(?:es)?|ratio|relacion|aspecto|aspect|tamano|medidas?|size|horizontal|vertical|imagen|foto)(?: (?:de|en|of))? ?$/; // «ponla en 16:09»
const SPOKEN_RATIO_RE = /\b(?:proporcion|relacion|aspecto|ratio|formato)\s+(?:de\s+)?(?:aspecto\s+)?(?:de\s+)?(\d{1,2})\s?(?:a|\/|por|x|:|to)\s?(\d{1,2})\b/;
// Prints of a photo are asked for without a unit: «una foto de 10x15».
const PHOTO_PRINTS = new Set(['9x13', '10x15', '13x18', '15x20', '15x21', '18x24', '20x25', '20x30', '24x30', '30x40', '30x45', '40x50', '40x60', '50x60', '50x70', '60x80', '60x90', '70x100']);
// «menu 11x17 for my pizzeria», «500 flyers 4x6», «un volante de 14x21»: the sheet they print on, beside the piece.
const INCH_SHEETS = new Set(['2x3.5', '4x6', '4.25x5.5', '5.5x8.5', '6x9', '8x10', '8.5x11', '8.5x13', '8.5x14', '9x12', '11x14', '11x17', '12x18', '13x19', '16x20', '22x28', '24x36', '27x40']);
const CM_SHEETS = new Set(['6x9', '8x10', '9x12', '10x14', '10x21', '14x21', '14x20', '15x22', '21x28', '21.5x28', '21.6x28', '21x30', '21x33', '22x28', '28x43', '30x42', '33x48']);
const ONLY_PAPER = new Set(['4.25x5.5', '5.5x8.5', '8.5x11', '8.5x13', '8.5x14', '11x17']); // no room, rug nor frame has them: «a menu for my diner 8.5x14»
const CARD_SHEETS = new Set(['5x8', '5x8.5', '5x9', '5.5x8.5', '5.5x9', '7x10', '10x12']); // «tarjetas 9x5 para los chocolates»
const LIES_ON_PAPER_RE = /\b(?:postcards?|postal(?:es)?|brochures?|trifolds?|tripticos?|certificates?|certificados?|diplomas?|business cards?)\b/;
const PHOTO_IN_CM_RE = /\b(?:fotos?|etiquetas?)(?: \w+){0,3} ?$/; // «una foto 6x9 para el título»
const A_CARD = 'tarjet(?:a|ita|on)s?|credencial(?:es)?|gafetes?|carnets?|fotochecks?';
const A_CARD_RE = new RegExp(`\\b(?:${A_CARD})\\b`);
const OF_A_CARD_RE = new RegExp(`\\b(?:${A_CARD})\\b(?: (?!lotes?|terrenos?|local|locales|casas?|cuartos?|mesas?|puestos?|fotos? de\\b)[a-z]+){0,6} ?$`);
const IN_THE_HAND = 'trifolds?|tripticos?|dipticos?|flyers?|volantes?|menus?|cards?|tarjetas?|postcards?|postal(?:es)?|invitations?|invitacion(?:es)?|brochures?|folletos?|leaflets?|handouts?|programs?|programas?|certificates?|certificados?|diplomas?|prints?|photo|foto|pictures?|sheets?|hojas?|papel|paper|labels?|etiquetas?';
const ON_THE_WALL = 'posters?|afiches?|carteles|cartel|letreros?|menu boards?|signs?';
// «menú tamaño 15x25», «póster científico 90x120»: centimetres, that nobody says.
const SAYS_ITS_SIZE_RE = new RegExp(`\\b(?:${IN_THE_HAND}|${ON_THE_WALL})\\b[^.,;:]{0,40}? (?:tamano|medidas?|mid[ae]n?)(?: (?:de|es))? ?$`);
const A_POSTER_RE = /\b(?:posters?|afiches?|laminas?)(?: (?!(?:para|con|y|de|a)\b)[a-z]+){0,2} ?$/;
const besideASheet = (pieces) => [new RegExp(`\\b(?:${pieces})(?: (?:de|en|a|of|in|size|tamano|medidas?|vertical|horizontal))* ?$`),
  new RegExp(`^ ?(?:inch )?(?:(?!(?:para|pa|de|en|con|y|for|of|with|and|to|in|on|m|cm|mts?|metros?)\\b)[a-z]+ ){0,3}?(?:${pieces})\\b`)];
const A_PRICE = '(?:(?:s/\\.?|us\\$|\\$) ?\\d|\\d+(?:[.,]\\d+)? ?(?:soles|pesos|dolares|euros|cents?|¢|usd|\\$))';
const FOR_ITS_PRICE_RE = new RegExp(`^ ?(?:(?:(?:a|por|desde|solo|for|from|at|only|just) )+${A_PRICE}|(?:soles|pesos|dolares|euros|m2)\\b)`); // «canvas prints 16x20 for $35», «menú 4x6 soles»
const AND_ITS_PRICE_RE = new RegExp(`^ ?${A_PRICE}`); // «photo prints 4x6 25 cents», and not «flyer 8.5x11 $5 car wash»
const [SMALL_SHEET, ANY_SHEET] = [besideASheet(IN_THE_HAND), besideASheet(`${IN_THE_HAND}|${ON_THE_WALL}`)];
// «hazlo 8.5x11», «make it 11x17 please»: the size of the picture in view.
const RESIZED_RE = /^(?:(?:(?:haz|pon|pasa|deja|convierte|cambia|adapta|imprime)(?:me)?l[ao]|que sea|can|could|you|please|make|turn|change|put|resize|print|need|want|it|this|to|in|at|en|a|de|tamano|size|formato|now|ahora|i|lo|la|necesito|quiero|vertical|horizontal|landscape|portrait|acostad[ao]|parad[ao]) )*$/;
const RESIZED_IN_ENGLISH_RE = /\b(?:make|turn|change|resize|print|need|want|put) (?:it|this|that)\b|\bresize to\b/;
const AND_NO_MORE_RE = /^[ ,.!]*(?:(?:for (?:the|my|our|a) [a-z]+|please|por favor|porfa\w*|gracias|thanks|thx|para imprimir\w*|to print(?: it)?)[ .!]*)?$/;
const PHOTO_OF_A_RE = /\b(?:photos?|pictures?|prints?|fotos?) (?:of|de) (?:an?|una?|the|el|la) $/; // «a photo of a 8.5x11 frame»
// «we print 11x17 posters», «mi imprenta: volantes 8.5x11 el ciento», «canvas prints 16x20 for $35»: what they sell.
const PRINTS_THEM_RE = /\b(?:imprentas?|impresiones|imprimimos|copias|copiado|we print|print(?:ing)? (?:shop|service|store)s?|copy (?:shop|center))\b/;
const isSold = (text, at, length) => {
  const [before, after] = [text.slice(0, at), text.slice(at + length, at + length + 40)];
  return PRINTS_THEM_RE.test(before) || FOR_ITS_PRICE_RE.test(after) || (AND_ITS_PRICE_RE.test(after) && !OF_THE_PIECE_RE.test(before.slice(-60)));
};
function isASheet(text, at, length, longest) {
  const [before, after] = [text.slice(Math.max(0, at - 60), at), text.slice(at + length, at + length + 40)];
  const [isBefore, isAfter] = longest >= 10 ? ANY_SHEET : SMALL_SHEET; // «un letrero 4x6» is not 4 inches wide
  return !isSold(text, at, length) && !PHOTO_OF_A_RE.test(before) && (isBefore.test(before) || isAfter.test(after));
}
const number = (text) => Number(String(text).replace(',', '.'));
const sane = (width, height) => width > 0 && height > 0 && Math.max(width / height, height / width) <= 10;

const ON_A_LARGER_ONE_RE = /^ ?(?:cada una? )?(?:dentro del?|en|sobre|on) (?:la |el |una? |an? |the )?(?:hoja|pagina|papel(?= (?:tamano )?(?:a[0-4]|carta|oficio|tabloide)\b)|lamina|pliego|sheet|page|a[0-4]\b)/; // «4 fotos de 10x15 en una hoja A4»
// «un letrero de 3 por 2», «una lona de 5x2»: metres, that nobody says. Not «un banner de 3 por 2 soles».
const HANGS = '(?:vallas?|gigantografias?|espectacular(?:es)?|lonas?|mantas?|pendon(?:es)?|pancartas?|pasacalles?|rotulos?|letreros?|banners?|cartel(?:es)?)(?: publicitari[oa]s?)?';
const HANGS_RE = new RegExp(`\\b${HANGS}(?: de)? (\\d{1,2}(?:[.,]\\d{1,2})?) ?(?:x|por) ?(\\d{1,2}(?:[.,]\\d{1,2})?)\\b(?= ?(?:$|[,.;:)]|m\\b|mts?\\b)| (?:metros?|para|pa|por|con|sin|que|del?|en|y|e|al?|sobre|horizontal|vertical|impres\\w*|full|color|for|with|of|and|in)\\b)(?! (?:en|on) \\w+s\\b)`);
// «una lona 3 x 1.50 XV años Valeria», «un cuadro 1 x 1.20», «que mida 2 x 1.50»: nothing else is said of them with those decimals. «Churros 3 x 1.50» is a price.
const IN_CM = '(?:roll ?ups?|cuadros?|lienzos?|murales|mural|backings?|telon(?:es)?|photocalls?|biombos?|vinil(?:o|es)?)';
const HANGS_EXACTLY_RE = new RegExp(`(?:\\b(?:${HANGS}|(?!roll)${IN_CM}|mamparas?|toldos?|anuncios?|disenos?|impresion(?:es)?)(?: (?:vinilic[oa]s?|luminos[oa]s?|impres[oa]s?|led))?(?: de| en)?|\\b${HANGS}\\b[^.;:]{0,60}? (?:medidas?|tamano)(?: de)?:?|\\b(?:mid[ae]n?|sea|quede|(?:haz|pon|pasa|deja|cambia)l[ao])(?: (?:de|en|a))*|^(?:en|de|medidas?|tamano)) (?:(\\d{1,2}[.,]\\d{1,2}) ?(?:x|por) ?(\\d{1,2}(?:[.,]\\d{1,2})?)|(\\d{1,2}) ?(?:x|por) ?(\\d{1,2}[.,]\\d{1,2}))\\b(?! ?(?:soles|pesos|dolares|euros|cm|mm)\\b)`);
// «una gigantografía para mi pollería 5x2», «lona para mi local 4x2», and not «banner para mi cancha 5x5» nor «… 4x3», that is an offer.
const HANGS_AT_THE_END_RE = /\b(gigantografias?|vallas?|lonas?|mantas?|banners?|letreros?|rotulos?|pancartas?)(?: \w+)? (?:para (?:(?:mis?|la|el|una?|nuestr[oa]) )?[a-z]+(?: de [a-z]+)?|de (?:(?:mis?|la|el|una?|nuestr[oa]) )?(?:[a-z]+eria|tiendas?|bodega|restaurante?|farmacia|hotel|hostal|clinica|consultorio|gimnasio|gym|taller|colegio|academia|iglesia|negocio|local|empresa|bienvenida|cumpleanos|bodas?|grado|graduacion|promocion|navidad|aniversario|inauguracion|apertura|venta|alquiler|publicidad)) (?!4 ?x ?3\b)([4-9]|1\d) ?(?:x|por) ?(\d{1,2})(?= ?(?:$|[,.;]|m\b|mts?\b|metros?\b))/;
// «un banner 0.80 x 1.80»: the one that stands by itself
const isAStand = (width, height) => width < 1.3 && height >= 1.5 && height <= 2.5 && height >= 1.5 * width;
// «a 3x6 banner for my car wash»: the size comes first in English.
const SIZE_THEN_HANGS_RE = new RegExp(`\\b(\\d{1,2}(?:[.,]\\d{1,2})?) ?(?:x|by) ?(\\d{1,2}(?:[.,]\\d{1,2})?) (?:(?:ft|foot|feet) )?(${HANGS})\\b`);
// «un letrero 24x7», «un banner 3x3 para el torneo»: hours and teams. Nor is anything that hangs four times as tall as it is wide, but a «pendón».
// «un cartel de 2 por 1 en ceviche», «… de 2 por 1 para mi bar»: an offer more often than its size, that «una lona de 3 por 2» says.
const OFFER_SAID_RE = /\b(2|3) por (1|2)\b(?! ?(?:$|[,.;]|m\b|mts?\b|metros?|(?:en|de) (?:tela|lona|vinil\w*|papel|acrilico|madera|mdf|carton|foam\w*)\b))/;
// «a banner 3x6 for my car wash», «una lona de 2x4 para la feria»: they hang lying down, whichever side is said first.
const LIES_RE = /^(?:vallas?|gigantografias?|espectacular|lonas?|mantas?|pancartas?|pasacalles?|rotulos?|banners?)/;
const mayHang = (width, height) => sane(width, height) && width !== height && width !== 24 && height <= 3 * width;

// «una lona de 300x200», «roll up 80x200», «un letrero de 120x80»: centimetres, and not a picture of 300 pixels. A banner of 300x250 is an advert on a web page.
const HANGS_IN_CM_RE = new RegExp(`\\b(${HANGS}|${IN_CM})(?: (?:tipo )?(?:arana|roller|luminos[oa]s?|led|portatil(?:es)?|plegables?|de pie|de neon))?(?: (?:para|de|con) (?:(?:mi|la|el|un|una|mis?|l[ao]s) )?[a-z]+)?(?:,? (?:de|en|a|tamano|medidas?|vertical|horizontal|impres[oa]))*[ :,]*$`);
const THEN_HANGS_RE = new RegExp(`^ ?(?:cm )?(${HANGS}|${IN_CM})\\b`);
const ON_A_WEB_PAGE_RE = /\b(?:web|pagina|sitio|blog|email|correo|adsense|google ads|pixeles|px|digital|online)\b/;
const WEB_BANNERS = new Set(['300x250', '250x250', '200x200', '300x50', '300x100', '300x75', '240x120', '180x150', '125x125', '120x60', '88x31', '120x90', '120x240']);
/** The size of something that hangs, without its unit. */
function hangsInCm(text, at, length, width, height) {
  if ([width, height].some((side) => side < 30 || side % 5) || ON_A_WEB_PAGE_RE.test(text.slice(Math.max(0, at - 300), at + 300))) return false;
  const [, piece] = HANGS_IN_CM_RE.exec(text.slice(Math.max(0, at - 80), at)) || THEN_HANGS_RE.exec(text.slice(at + length, at + length + 40)) || [];
  if (!piece) return HAS_THAT_SIZE_RE.test(justBefore(text, at)) && Math.max(width, height) <= 180; // «hazlo de 80x180»
  if (/^(?:banner|letrero|cartel)/.test(piece)) return Math.max(width, height) <= 300 && !(piece.startsWith('banner') && WEB_BANNERS.has(`${width}x${height}`));
  return Math.max(width, height) <= 1000;
}

const PRICE = '(?:(?:s/\\.?|us\\$|\\$) ?\\d|\\d+(?:[.,]\\d+)? ?(?:soles|pesos|dolares|euros|bolivianos|quetzales|lempiras|colones|bs|usd|mxn|cop|clp|€|\\$))';
const PRICE_NEXT_RE = new RegExp(`^ ?(?:(?:a|por|desde|solo) )+${PRICE}`); // «volante de puertas de madera 80x210 cm a 250 soles»: the size of a door. In «un cartel de precio de 20x30 cm $15» it is the one of that sign
// «un letrero de 60x40 cm $10 el agua de coco», «boletos de rifa de 15x5 cm $20»: its own size.
const OF_THE_PIECE_RE = /\b(?:letreros?|carteles|cartel|rotulos?|boletos?|tickets?|cupon(?:es)?|vales?|entradas?|volantes?|flyers?|afiches?|posters?|banners?|lonas?|mantas?|pancartas?|tarjetas?|stickers?|etiquetas?|invitacion(?:es)?|imagen|foto|diseno|tamano|medidas?)(?: (?:de (?:rifa|descuento)|publicitari[oa]s?|impres[oa]s?))?(?: (?:de|en|a|tamano|medidas?))* ?$/;
const PRICED_RE = new RegExp(`(?:^|[^\\w])${PRICE}`);
const ONE_FOR_A_PRICE_RE = new RegExp(`(?:^|[^\\w.,:/-])1 [a-z]+(?: [a-z]+){0,2} (?:(?:por|a|x|solo|desde) )*${PRICE}`); // «1 logo + 1 tarjeta + 1 banner por 100 soles»

const MOST_SIDE = 8192;
function pixels(width, height) {
  const scale = Math.min(1, MOST_SIDE / Math.max(width, height));
  return px('', Math.round(width * scale), Math.round(height * scale));
}

function measured(text) {
  for (const { index, 0: said, 1: a, 2: unitA, 3: b, 4: unitB } of text.matchAll(MEASURES_RE)) {
    const [width, height] = [number(a), number(b)];
    // «3 mts x 80 cm», «1.20 x 80 cm»
    const [unitOfA, unitOfB] = [unitOf(unitA) || (/[.,]/.test(a) && width < 10 && height >= 30 ? 'm' : ''), unitOf(unitB)];
    const inCm = unitOfB === 'cm' && unitOfA === 'm' ? [100 * width, height] : unitOfB === 'm' && unitOfA === 'cm' ? [width, 100 * height] : null;
    if (inCm && sane(...inCm)) return paper(`${inCm[0]} × ${inCm[1]} cm`, ...inCm);
    if (!sane(width, height) || ON_A_LARGER_ONE_RE.test(text.slice(index + said.length, index + said.length + 40)) || /(?:\$|\bs\/\.?) ?$/.test(text.slice(Math.max(0, index - 5), index))) continue; // «$500 por 100 metros»
    const unit = unitOf(unitB || unitA);
    if (unit === 'm' && Math.max(width, height) > 60) continue; // land, and no print
    if (!unit && hangsInCm(text, index, said.length, width, height)) return paper(`${a} × ${b} cm`, width, height);
    // «728x90» is the size of an advert; «una cuadrícula de 5x5» is not a size.
    if (unit === 'px' || (!unit && Math.max(width, height) >= 200 && Math.min(width, height) >= 50)) {
      if (Math.min(width, height) >= 16) return pixels(width, height);
    } else if (unit) {
      if (PRICE_NEXT_RE.test(text.slice(index + said.length, index + said.length + 40)) && !OF_THE_PIECE_RE.test(justBefore(text, index)) && !HAS_THAT_SIZE_RE.test(justBefore(text, index))) continue;
      // «a 3x6 ft banner» lies down, whichever side is said first.
      const [first, second] = unit === 'ft' && width < height && LIES_RE.test((HANGS_IN_CM_RE.exec(text.slice(Math.max(0, index - 80), index)) || THEN_HANGS_RE.exec(text.slice(index + said.length, index + said.length + 40)) || [])[1]) && !/\bvertical/.test(text) ? [b, a] : [a, b];
      return paper(`${first} × ${second} ${unit}`, number(first) * CENTIMETRES[unit], number(second) * CENTIMETRES[unit]);
    } else if (PHOTO_PRINTS.has(`${Math.min(width, height)}x${Math.max(width, height)}`)) {
      return paper(`${a} × ${b} cm`, width, height);
    } else {
      const size = `${Math.min(width, height)}x${Math.max(width, height)}`;
      const isOfACard = CARD_SHEETS.has(size) && (OF_A_CARD_RE.test(text.slice(Math.max(0, index - 60), index)) || (ONLY_PAPER.has(size) && A_CARD_RE.test(text))); // «credencial 5.5x8.5» is in centimetres
      const isInCm = SAYS_ITS_SIZE_RE.test(justBefore(text, index)) ? Math.min(width, height) >= 4 && Math.max(width, height) <= 200 : Math.min(width, height) >= 40 && Math.max(width, height) <= 200 && A_POSTER_RE.test(justBefore(text, index));
      const unitSaid = isOfACard || (isInCm && !INCH_SHEETS.has(size)) ? 'cm' : INCH_SHEETS.has(size) && !(CM_SHEETS.has(size) && PHOTO_IN_CM_RE.test(justBefore(text, index))) ? 'in' : CM_SHEETS.has(size) ? 'cm' : '';
      const isAlone = (ONLY_PAPER.has(size) || (INCH_SHEETS.has(size) && (/\b(?:print|impri[mt]\w*)\b/.test(text) || RESIZED_IN_ENGLISH_RE.test(text)))) && RESIZED_RE.test(text.slice(0, index)) && AND_NO_MORE_RE.test(text.slice(index + said.length));
      const isOfABook = /^(?:5\.5x8\.5|6x9|8x10|8\.5x11)$/.test(size) && BOOK_COVER_RE.test(text) && !isSold(text, index, said.length); // «portada KDP 6x9»
      const isBeside = isAlone || isOfACard || isOfABook || (isInCm && !isSold(text, index, said.length)) || (unitSaid && isASheet(text, index, said.length, Math.max(width, height)));
      if (isBeside || (ONLY_PAPER.has(size) && !isSold(text, index, said.length))) return { ...paper(`${a} × ${b} ${unitSaid}`, width * CENTIMETRES[unitSaid], height * CENTIMETRES[unitSaid]), isEitherWay: true, isBeside, isOfABook, lies: LIES_ON_PAPER_RE.test(`${text.slice(Math.max(0, index - 40), index)} ${text.slice(index + said.length, index + said.length + 40)}`) };
    }
  }
  for (const match of text.matchAll(RATIO_RE)) {
    const [width, height] = [number(match[1]), number(match[2])];
    if (!RATIOS.has(`${width}:${height}`)) continue;
    // «a las 9:16», «9:20 am» and «20:09» are times.
    const isTime = (/:0\d$/.test(match[0]) && !CALLED_SO_RE.test(justBefore(text, match.index))) || /\b(?:las?|hora|at)\s*$/.test(text.slice(Math.max(0, match.index - 20), match.index)) || (/:\d\d$/.test(match[0]) && /^ ?(?:[ap]\.? ?m\b|h(?:rs?|oras)?\b(?! de))/.test(text.slice(match.index + match[0].length)));
    const isArea = /^ ?m(?:t?s?)?(?:2|²)/.test(text.slice(match.index + match[0].length)); // «un local de 5x8 m2»
    if (!isTime && !isArea) return shape('', width, height);
  }
  const spoken = text.match(SPOKEN_RATIO_RE);
  if (spoken && RATIOS.has(`${spoken[1]}:${spoken[2]}`)) return shape('', number(spoken[1]), number(spoken[2]));
  const said = text.match(HANGS_EXACTLY_RE);
  const [exactly, a, b, c, d] = said && !isSold(text, said.index, said[0].length) ? said : []; // «cuadros 1 x 1.20 a 90 soles»
  let [hangs, width, height] = exactly ? [exactly, a || c, b || d] : text.match(HANGS_RE) || [];
  if (!hangs) [, width, height, hangs] = text.match(SIZE_THEN_HANGS_RE) || [];
  if (!hangs) [, hangs, width, height] = text.match(HANGS_AT_THE_END_RE) || [];
  if (!hangs || OFFER_SAID_RE.test(text) || !(hangs.startsWith('pendon') || mayHang(number(width), number(height))) || !sane(number(width), number(height))) return null;
  const sides = [number(width), number(height)];
  return shape('', ...(LIES_RE.test(hangs) && !/\bvertical/.test(text) && !(hangs.startsWith('banner') && isAStand(...sides)) ? sides.sort((one, other) => other - one) : sides));
}

// ── Social networks and shops: the size each one publishes ────────────────

// What a designer knows of each place.
const NOTES = {
  story: 'No words or faces in the top 14% nor in the bottom 20% of the height: the app covers them.',
  profile: 'It is seen small and inside a circle: one centred subject, and nothing that matters in the corners.',
  length: 'It is seen small, among many: one huge subject and at most four words, in very large letters. The bottom-right corner has no words: the length of the video covers it.',
  channel: 'Phones and computers show only the central 60% of the width and 30% of the height: every word and logo goes there.',
  sides: 'Phones cut both sides: words and logos stay within the central 75% of the width.',
  photo: 'The profile photo covers the bottom-left corner: nothing that matters there.',
  clock: 'The top third stays calm: the clock is over it.',
  icon: 'It is seen very small: one bold, simple shape and no words.',
};

const STORY = [1080, 1920];
const POST = [1080, 1350];
const SQUARE = [1080, 1080];
const PLATFORMS = [
  { re: /\b(?:you ?tubes?|youtub(?!er)\w*|yutub(?!er)\w*|yt)\b/, name: 'YouTube', use: 'thumb', thumb: [1280, 720], cover: [2560, 1440], story: STORY, profile: [800, 800], post: SQUARE, wide: [1920, 1080], notes: { thumb: 'length', cover: 'channel' } },
  { re: /\b(?:instagram|instagran|istagram|insta|ig)\b/, name: 'Instagram', use: 'post', thumb: STORY, cover: STORY, story: STORY, profile: SQUARE, post: POST, wide: [1080, 566] },
  { re: /\b(?:facebook|facebok|facebbok|facbook|fcbook|feisbu[ck]|feisbook|fb)\b/, name: 'Facebook', use: 'post', thumb: [1280, 720], cover: [1640, 624], story: STORY, profile: SQUARE, post: POST, event: [1920, 1005], group: [1640, 856], wide: [1200, 630], notes: { cover: 'sides' } },
  { re: /\b(?:tik ?toks?|ti[ck] ?to[ck])\b/, name: 'TikTok', use: 'story', thumb: STORY, cover: STORY, story: STORY, profile: SQUARE, post: STORY, wide: [1920, 1080] },
  { re: /\b(?:whats ?app|whatsap|watsap+|wasap+|guasap+|whats|wsp|wpp)\b/, name: 'WhatsApp', use: 'story', thumb: STORY, cover: [1920, 1080], story: STORY, profile: SQUARE, post: SQUARE, sticker: [512, 512], wide: [1920, 1080] },
  { re: /\b(?:linked ?in|linkedln|linkedin)\b/, name: 'LinkedIn', use: 'wide', thumb: [1280, 720], cover: [1584, 396], company: [2256, 382], story: STORY, profile: SQUARE, post: POST, event: [1600, 900], wide: [1200, 627], notes: { cover: 'photo', company: 'photo' } },
  { re: /\btwitter\b|\b(?:para|en|de|for|on)\s+x\b(?!\s*\d)/, name: 'X', use: 'post', thumb: [1600, 900], cover: [1500, 500], story: STORY, profile: [800, 800], post: [1600, 900], wide: [1600, 900], notes: { cover: 'photo' } },
  { re: /\bpinterest\b/, name: 'Pinterest', use: 'post', thumb: [1000, 1500], cover: [1600, 900], story: STORY, profile: SQUARE, post: [1000, 1500], wide: [1600, 900] },
  { re: /\bthreads\b/, name: 'Threads', use: 'post', thumb: POST, cover: POST, story: STORY, profile: SQUARE, post: POST, wide: [1080, 566] },
  { re: /\bsnapchat\b/, name: 'Snapchat', use: 'story', thumb: STORY, cover: STORY, story: STORY, profile: SQUARE, post: STORY, wide: [1920, 1080] },
  { re: /\btwitch\b/, name: 'Twitch', use: 'wide', thumb: [1280, 720], cover: [1200, 480], story: STORY, profile: [800, 800], post: [1280, 720], sticker: [512, 512], wide: [1920, 1080] },
  { re: /\bspotify\b/, name: 'Spotify', use: 'cover', thumb: [3000, 3000], cover: [3000, 3000], story: STORY, profile: [1500, 1500], post: SQUARE, wide: [2660, 1140] },
  { re: /\bdiscord\b/, name: 'Discord', use: 'wide', thumb: [1280, 720], cover: [1920, 1080], story: STORY, profile: [1024, 1024], post: SQUARE, sticker: [512, 512], wide: [1920, 1080] },
  { re: /\btelegram\b/, name: 'Telegram', use: 'post', thumb: [1280, 720], cover: [1280, 720], story: STORY, profile: [1024, 1024], post: SQUARE, sticker: [512, 512], wide: [1280, 720] },
  { re: /\bmercado ?libre\b/, name: 'Mercado Libre', use: 'post', cover: [1920, 600], post: [1200, 1200] },
  { re: /\bamazon\b/, name: 'Amazon', use: 'post', post: [2000, 2000] },
  { re: /\bshopify\b/, name: 'Shopify', use: 'post', cover: [2400, 1000], post: [2048, 2048] },
  { re: /\betsy\b/, name: 'Etsy', use: 'post', cover: [1600, 400], post: [2700, 2025] },
];
// What a network calls each place, and how the result is named.
const PLACES = [
  ['cover', /\b(?:portadas?|postadas?|covers?(?! letters?\b)|banners?|cabeceras?|encabezados?|headers?|hero)\b/g, 'portada'],
  ['thumb', /\b(?:miniaturas?|minaturas?|thumb(?:nail)?s?|caratulas?)\b/g, 'miniatura'],
  ['story', /\b(?:histori(?:a|as)|story|stories|estados?|status|reels?|shorts?)\b/g, 'historia'],
  ['sticker', /\b(?:stickers?|pegatinas?|emotes?|emojis?|(?:sub )?badges?(?= (?:para|for|de) (?:(?:mi|my) )?(?:canal (?:de )?)?twitch))\b/g, 'sticker'],
  // «5 imágenes para mi perfil de Instagram» are posts.
  ['profile', /\b(?:fotos|imagenes|fotografias) de perfil\b|\b(?:foto|fotografia|logo|icono|imagen(?! para (?:(?:mi|el|un|este) )?(?:grupo|canal)\b(?:,| (?:de|en) (?:whats\w*|wsp|facebook|fb|telegram)\b(?: (?:de|del|para) (?:(?:mi|mis|la|las|el|los) )?\w+)?)? ?(?!$|,? ?(?:con|sin|que (?:sea|tenga|diga))\b)[a-z\d])) (?:de|para|del) (?:mi |el |tu |la )?(?:perfil|canal|cuenta|grupo)\b|\bperfil (?=(?:(?:de|del|en|para) )?(?:(?:mi|el) )?(?:whats|wsp|wpp|wasap))|\bprofile (?:picture|photo|pic|image)\b|\bavatar(?:es)?\b|\bpfp\b|\b(?:icons?|iconos?)(?= (?:para|for|de) (?:(?:mi|my|el|the|un|a) )?(?:discord|telegram|(?:servidor|server|grupo|group) (?:de |en )?(?:discord|telegram|whats)))/g, 'foto de perfil'],
  ['post', /\b(?:posts?|publicacion(?:es)?|feed|carrusel(?:es)?|carousels?|anuncios?|ads?|pin(?:es|s)?|catalogo|productos?|listing)\b/g, 'publicación'],
];
const PLATFORM_USE_RE = /\b(?:para|for|formato|tamano|medidas?|version|modo|dimension(?:es)?|size|(?:pasa|adapta|ajusta|convierte|cambia)l[ao] (?:a|al|para)|(?:voy a|quiero|para) (?:subir|publicar|poner|compartir)(?:l[ao])? (?:a|al|en))\s+(?:(?:de|del|en|of|on|para|mi|mis|tu|el|la|los|las|un|una|my|the|canal|pagina|cuenta|perfil|muro|red|redes|tienda|subir(?:l[ao]s?)?|publicar(?:l[ao]s?)?|usar(?:l[ao]s?)?|poner(?:l[ao]s?)?|compartir(?:l[ao]s?)?|a|al)\s+)*$/;

// «un post para Instagram con fotos de perfil de mi equipo» is a post.
const SHOWN_RE = /\b(?:con|with|de)(?: (?:l[ao]s|sus?|tus?|mis?|nuestras?|the|my|\d{1,2}|dos|tres|cuatro|cinco|seis|varias))? $/;

const BOOK_COVER_RE = /\b(?:portadas?|covers?|tapas?|caratulas?)\b.{0,80}?\b(?:libros?|novelas?|cuentos?|e-?books?|books?|novels?|kindle|kdp)\b|\bbook covers?\b/; // on Amazon it has its own size, and not the one of other products
// «un banner de cumpleaños de TikTok», and not «una historia de cumpleaños de Instagram»
const IS_THE_THEME_RE = /\b(?:cumple(?:anos)?|fiesta|tema|tematica|decoracion)(?: (?:feliz|infantil|de|del|tema|tematica|estilo))* $/;
const IS_PUBLISHED_RE = /\b(?:historias?|stor(?:y|ies)|estados?|status|posts?|publicacion(?:es)?|portadas?|covers?|miniaturas?|anuncios?|reels?|feed|perfil)\b/;
const LOGO_RE = /\b(?:logos?|logotipos?|isotipos?|imagotipos?)\b(?! (?:announcements?|reveals?|launch(?:es)?|tips|design (?:tips|sales?|services?|offers?)|sales?|mugs?|cups?|cookies|cakes?|shirts?|t-?shirts?|hoodies?|caps?|hats?|animations?|contests?|posts?|videos?)\b)/;

/** «ahora el logo para mi página de face», «ajusta mi logo para Facebook», and not «pon el logo más grande y pásala a Facebook». */
const isTheirLogo = (before, between) => /^(?:(?:ahora|ajusta(?:me)?|acomoda(?:me)?|adapta(?:me)?|pasa(?:me)?|haz(?:me)?|deja(?:me)?|dame|quiero|necesito|es|now|make|adjust|fit|give me) )*(?:el|mi|este|ese|the|my|this) $/.test(before) && /^\w+(?: (?:nuevo|mas grande|mas pequeno|mejor))? (?:para|pa|for) (?:(?:el|la|mi|mis|the|my) )?(?:(?:pagina|perfil|cuenta|page|profile)(?: de)? )?(?:el |la )?$/.test(between);

const CHANNEL_OF_VIDEOS_RE = /\b(?:canal|channel|pagina|cuenta|perfil)(?: [a-z]+){0,3}? (?:de|of|for|about|con|with|sobre) (?:(?:mis?|los|my) )?videos?\b/g;
const WORKS_IN_EVENTS_RE = /\b(?:empresa|salon|local|agencia|organiz\w+|decoracion|servicios?|negocio|centro|sala|productora|casa|montaje|catering|planner|dj|animacion|fotograf\w+)(?: [a-z]+)? (?:de|para|en) (?:(?:los|mis|todo tipo de) )?eventos?\b|\bevents? (?:plann\w+|rentals?|venues?|decor\w*|halls?|compan\w+|business|agency|services?|photograph\w+|management|production|organi[sz]\w+|catering|spaces?|studio)\b/g;
const GOODS_RE = /^(?:catalogo|productos?|listing)$/;
const ABOUT_IT_RE = /\b(?:del?|sobre|con|about|of|with)(?: (?:mis?|el|la|l[ao]s|una?|nuestr[oa]s?|the|my|our|an?))? $/;
const OF_A_CLASS_RE = /\b(?:clases?|cursos?|profes\w*|taller(?:es)?|libros?|examen(?:es)?|maestr[oa]s?|asesorias?|tutorias?|reforzamiento|nivelacion) de $/; // «flyer clases de historia, WhatsApp 987…»
function onPlatform(text, { editing = false } = {}) {
  for (const platform of PLATFORMS) {
    const found = platform.re.exec(text);
    if (!found) continue;
    const at = found.index;
    const before = justBefore(text, at);
    if ((IS_THE_THEME_RE.test(before) && !IS_PUBLISHED_RE.test(before)) || (platform.name === 'Amazon' && BOOK_COVER_RE.test(text))) continue;
    const end = at + found[0].length;
    let place = null;
    const places = PLACES.filter(([key]) => platform[key]).flatMap(([key, re, label]) => [...text.matchAll(re)].map((match) => ({ key, label, word: match[0], index: match.index })))
      .filter(({ word, index }) => !(/^(?:fotos|imagenes|fotografias) de perfil$/.test(word) && SHOWN_RE.test(text.slice(0, index))) && !OF_A_CLASS_RE.test(justBefore(text, index)));
    // «historia para Instagram de productos de limpieza», «post para Instagram de historia del Perú»: that story, and that post.
    const isSaidBefore = places.some(({ index }) => index < at);
    const isNotGoods = platform.story && places.some(({ word }) => !GOODS_RE.test(word));
    for (const { key, label, word, index } of places) {
      if ((isSaidBefore && index > at && (/^(?:anuncios?|ads?)$/.test(word) || ABOUT_IT_RE.test(text.slice(Math.max(end, index - 30), index)))) || (isNotGoods && GOODS_RE.test(word))) continue;
      const distance = index < at ? at - (index + word.length) : index - end;
      if (!place || distance < place.distance) place = { key, label, distance };
    }
    const about = (words) => new RegExp(`\\b(?:${words})\\b`).test(text);
    if (place?.key === 'cover') {
      // «la portada de mi video de YouTube» is its thumbnail.
      if (/\bvideos?\b/.test(text.replace(CHANNEL_OF_VIDEOS_RE, ' ')) && platform.name === 'YouTube') place = { key: 'thumb', label: 'miniatura' };
      else if (platform.event && /\beventos?\b|\bevent\b/.test(text.replace(WORKS_IN_EVENTS_RE, ' '))) place = { key: 'event', label: 'portada de evento' };
      else if (platform.group && about('grupos?|group')) place = { key: 'group', label: 'portada de grupo' };
      else if (platform.company && about('empresa|compania|company|negocio|marca')) place = { key: 'company', label: 'portada de empresa' };
    }
    if (!place && !PLATFORM_USE_RE.test(text.slice(0, at))) continue;
    // «un logo para mi Instagram» goes where the photo of the profile does.
    const logo = !place && platform.profile && LOGO_RE.exec(text.slice(0, at));
    const isLogo = (Boolean(logo) && (isAskedFor(text, logo, { editing }) || (editing && isTheirLogo(text.slice(0, logo.index), text.slice(logo.index, at))))) || (!place && Boolean(platform.profile) && /^ (?:(?:quiero|necesito|ocupo|haz|hazme|haceme|crea|creame|dame|disename|i (?:want|need)|make(?: me)?) )?(?:un|el|mi|a|the|my) (?:logo|logotipo)\b/.test(text.slice(end)));
    if (isLogo) place = { key: 'profile', label: 'foto de perfil' };
    const key = place?.key || (platform.name === 'WhatsApp' && /\bcanal (?:de )?$/.test(before) ? 'post' : platform.use); // what is sent to a channel is no story
    const note = NOTES[platform.notes?.[key]] || (platform[key] === STORY ? NOTES.story : NOTES[key]);
    return {
      ...px(place ? `${place.label} de ${platform.name}` : platform.name, ...platform[key]),
      ...(note ? { note } : {}),
      ...(key === 'sticker' || isLogo ? { redesign: true } : {}),
      ...(isLogo ? { isLogo } : {}),
      wide: key === platform.use || key === 'post' ? platform.wide : null,
    };
  }
  const networks = /\b(?:para|for)\s+(?:(?:mis|las|mi|la|my|the)\s+)?(?:redes(?: sociales)?|red social|social media|social networks?)\b/.exec(text);
  const logo = networks && LOGO_RE.exec(text.slice(0, networks.index)); // «un logo para redes sociales», and not «un flyer para redes sociales con mi logo»
  const isOfTheLogo = logo && isAskedFor(text, logo, { editing }) && !/\b(?:haz|crea|gener|disen|elabor|prepar|quiero|necesit|make|create|design)/.test(text.slice(logo.index, networks.index));
  return networks && !isOfTheLogo ? { ...px('redes sociales', ...POST), wide: [1200, 630] } : null;
}

// ── Pieces: what a designer is asked for ──────────────────────────────────

const PHONE = '(?:movil|celular|cel|telefono|iphone|android|smartphone|samsung|xiaomi|phone|cell ?phone)';
const DESKTOP = '(?:escritorio|pc|compu|computador|computadora|laptop|notebook|portatil|ordenador|monitor|mac|macbook|desktop|windows|computer)';
// «phone and desktop wallpaper»: one of each
const EACH_SCREEN_RE = new RegExp(`\\b(${PHONE}|${DESKTOP}|tablet|ipad) (?:and|y) (${PHONE}|${DESKTOP}|tablet|ipad) (wallpapers?|backgrounds?)\\b`, 'g');
const WALLPAPER = '(?:fondos? de pantalla|fondos? de escritorio|wallpapers?(?! (?:hanging|install\\w*|removal)\\b)|pantallas? de bloqueo|lock ?screens?)';
const COLOUR = '(?:blanc[oa]|negr[oa]|gris|roj[oa]|azul|verde|amarill[oa]|rosad?[oa]|morad[oa]|celeste|naranja|beige|lis[oa]|neutr[oa]|transparente|white|black|gr[ae]y|red|blue|green|yellow|pink|plain|solid)';
// «ponle fondo blanco a esta laptop», «con fondo blanco de una mochila para laptop»: what is behind that thing
const A_BACKGROUND = `fondos?(?! \\w+(?: \\w+)? (?:al?|en) (?:est[aeo]s?|es[aeo]s?|la|l[ao]s|mis?|una?|foto|imagen)\\b)(?! ${COLOUR} (?:de|of) (?:una?|el|la|mis?|an?|the|my)\\b)`;
const OWN = '(?:(?:mi|tu|su|el|la|un|una|my|the|a) )?';
// «wallpaper de flores iPhone 15», «un fondo con flores para la compu», «fondo de mi celular»: a plain «fondo» is said to be for that screen. In «un señor con fondo gris trabajando en su laptop» it is what is behind.
const screenOf = (device) => `\\b${WALLPAPER}(?: \\w+){0,4}? ${device}\\b|\\b${A_BACKGROUND}(?: \\w+){0,4}? (?:para|for) ${OWN}(?:pantalla (?:del? )?${OWN})?${device}\\b|^(?:(?:una?|el|quiero|hazme|crea|dame|necesito|haz|genera|imagen de) ){0,3}fondos?(?: (?!(?:con|y|de una?|${COLOUR})\\b)\\w+){1,3} ${device}$|\\bfondos? (?:(?:de|del|en) )?(?:(?:mi|tu|el|la) )?${device}\\b`
  + `|\\b${device} (?:backgrounds?|wallpapers?)\\b|\\bbackgrounds?(?: \\w+){0,4}? for ${OWN}${device}\\b(?! (?:stores?|shops?|repairs?|business|company|sales?|service|cases?|covers?|bags?|stands?|stickers?|skins?)\\b)`;
const A_SERIES = [[84.1, 118.9], [59.4, 84.1], [42, 59.4], [29.7, 42], [21, 29.7], [14.8, 21], [10.5, 14.8], [7.4, 10.5]];
const PRIZE = '(?:participacion|asistencia|aprobacion|capacitacion|formacion|curso|taller|diplomado|honor|merito|excelencia|graduacion|finalizacion|culminacion|logro|reconocimiento|adopcion|mejor)';
const EATERY = '(?:restaurante?s?|cafeteria|bar|pizzeria|cevicheria|polleria|taqueria|jugueria|heladeria|pasteleria|reposteria|panaderia|chifa|fonda|comedor|hamburgueseria|marisqueria|parrilla|restobar|sangucheria|picanteria|food ?truck)';
// What people have or announce: «una historia de mi pollería» is one to publish, and «una historia de mi abuela» is told.
const BUSINESS = `(?:${EATERY}|negocio|empresa|emprendimiento|marca|tienda|local|barberia|peluqueria|salon|spa|gimnasio|gym|academia|colegio|escuela|iglesia|clinica|consultorio|veterinaria|ferreteria|farmacia|botica|taller|inmobiliaria|estudio|agencia|imprenta|optica|joyeria|zapateria|floreria|libreria|bodega|minimarket|discoteca|hotel|evento|promo(?:cion)?|oferta|sorteo|rifa|curso|campana|lanzamiento)`;
const STORY_OF_RE = new RegExp(`(?:^|\\b(?:una|otra|mis?|y|e|\\d{1,2}|dos|tres|cuatro|cinco|haz|hazme|haceme|crea|creame|necesito|quiero|quisiera|dame|disena|disename) )historias? (?:para (?:el|la|mis?|nuestr[oa])|del?(?: la| mis?| nuestr[oa]))(?: \\w+)? ${BUSINESS}s?\\b`);
// «una historia de mi barbería, corte más barba 25 soles» is one to publish, and so are «3 historias para mi barbería». «Una historia de mi colegio» may be told: the model is asked.
const ANNOUNCES_RE = new RegExp(`\\b(?:promo\\w*|ofertas?|descuentos?|sorteos?|rifas?|abiert\\w*|inscri\\w+|matriculas?|horarios?|delivery|pedidos|reservas?|inaugura\\w*|apertura|estreno|gratis|visitanos|siguenos|combos?|campanas?|lanzamiento|publicar|subir|compartir)\\b|(?:s/\\.?|[$€]) ?\\d|\\d ?(?:soles|pesos|dolares|euros|%)|(?:^|\\D)(?!(?:19|20)\\d\\d[ ,-]+(?:19|20)\\d\\d\\b)\\d(?:[ .-]?\\d){5}|@[a-z\\d._]{3}|contacto_`);
const STORIES_OF_RE = new RegExp(STORY_OF_RE, 'g');
const published = (value) => {
  let announces = null; // looked up once, however many stories the text names
  return value.replace(STORIES_OF_RE, (said) => {
    announces = announces ?? ANNOUNCES_RE.test(value);
    return /historias| para /.test(said) || announces ? said.replace(/\b(?:(?:\d{1,2}|dos|tres|cuatro|cinco) )?historias?/, (stories) => (/^h/.test(stories) ? 'story' : 'una story')) : said;
  });
};
const SHEET_BEFORE = '(?:tamano|hoja|papel|formato|size|paper|imprimir|impresion|impreso|print)(?: (?:de|en|en hoja|en papel|tamano|on|size))?';

const CALL = 'contacto_'; // what stands where the message said how to call them
// «una tarjeta para mi mamá», «una tarjeta para agradecer a mis padrinos», «mi papá cumple 60 años, quiero una tarjeta». Not «una tarjeta para mi papá, que es abogado,
// teléfono 987654321», «tarjetas para las sorpresas del cumpleaños» nor «una tarjeta para la barbería de mi hermano».
const LOVED = '(?:mama|mami|mamita|papa|papi|papito|papas|madres?|padres?|novi[ao]|enamorad[ao]|espos[ao]|pareja|(?:mejor(?:es)? )?amig[ao]s?|abuel\\w*|hij[ao]s?|hijit[ao]s?|herman[ao]s?|viej[ao]s?|ti[ao]s?|prim[ao]s?|sobrin[ao]s?|suegr[ao]s?|jef[ea]|profe(?:sora?)?|maestr[ao]s?|madrina|padrinos?|companer[ao]s?)';
const OCCASION = '(?:cumple\\w*|aniversario|bodas?|matrimonio|bautizo|bautismo|comunion|baby shower|graduacion|recibid[ao]|navidad|navidena|ano nuevo|san valentin|14 de febrero|dia de(?:l| la| las| los) (?:madres?|padres?|maestr[oa]s?|mujer|nin[oa]s?|amistad|amor|enamorados|secretaria|abuel[oa]s?|trabaj\\w+)|reyes(?: magos)?|condolencias|pesame|nacimiento|despedida|jubila\\w*)';
const OF_THEIRS = '(?:(?:el|la|l[ao]s|mis?|un|una|su|nuestr[ao]s?) )?';
// «que diga gracias», «gracias por venir», and not the «gracias» of who is polite.
const THANKS_SAID = `(?:(?:dig[ao]n?|dicen?|dar(?:les?)?|dando|frase|palabras?|texto|mensaje|letras?|de|con)(?: (?:un|una|muchas|mil|las|de|gran|muy))* gracias|tarjet(?:a|ita)s? gracias|gracias (?:por (?!(?:tu|su|la|el) (?:ayuda|atencion|tiempo|apoyo)\\b)|a (?:mi|l[ao]s?|el|dios|tod[ao]s)\\b|${LOVED}\\b))`;
const GREETS_SOMEONE_RE = new RegExp(`\\btarjet(?:a|ita)s?\\b(?:[ ,]+(?!(?:para|pa|por)\\b)\\w+){0,6}?[ ,]+(?:para|pa|por|de|del|para (?:regal|dar|entreg|mand|envi|dedic|sorprend)\\w* a) ${OF_THEIRS}(?:${LOVED}(?! que (?:tiene|vende|trabaja|es|hace|ofrece)\\b)|${OCCASION})\\b`
  + `|\\btarjet(?:a|ita)s?\\b.{0,200}?\\b(?:feliz (?:[a-z]+|\\d{1,3}(?! ?(?:(?:am|pm|a)\\b|\\d)))|felicidades|felicit\\w+|agradec\\w+|${THANKS_SAID}|bienvenid[ao]s?|lo siento|perdon|te (?:amo|quiero|extran\\w+|queremos)|siempre juntos|mejorate|recuperate|corazon(?:es)?|globos|que (?:cumplen?|se (?:va|muda|jubila|despide)))\\b|\\b(?:${LOVED}|\\w+) (?:cumplen?|esta de cumple\\w*)\\b.{0,200}?\\btarjet(?:a|ita)\\b|\\b(?:feliz|felicidades|te amo)\\b.{0,200}?\\btarjet(?:a|ita)\\b`);
const THANKS_RE = /\btarjet(?:a|ita)s? (?:(?:de|que diga|para dar las) gracias|gracias (?=(?:para|por|a) ))\b(?!.*\b(?:compras?|comprar\w*|preferencia|preferir\w*|pedidos?|clientes?|negocio|tienda|visita)\b)/; // «una tarjeta de gracias para el doctor de mi hijo»
const WORKS = '(?:fotograf[oa]s?|fotografia|videos?|decora\\w+|organiza\\w+|planner|planificador\\w*|eventos|fiestas infantiles|catering|animador\\w*|animacion|dj|musicos?|orquesta|maquilla\\w+|estilista|barber[oa]?|peluquer[oa]|manicurista|modista|costurer[oa]|sastre|cociner[oa]|chef|reposter[oa]|pasteler[oa]|mecanic[oa]|electricista|gasfiter[oa]|plomer[oa]|cerrajer[oa]|carpinter[oa]|pintor[a]?|jardiner[oa]|taxista|coach|psicolog[oa]|nutricionista|terapeuta|enfermer[oa]|masajista|tatuador[a]?|vendedor[a]?|asesor\\w*|consultor\\w*|contador[a]?|veterinari[oa]|clases|mariachis?|mag(?:o|ia)|show|taxi|puesto|ventas?|desayunos?|bazar|feria|albanil(?:es)?|soldador[a]?|panader[oa]|repartidor[a]?|niner[oa]|gerente|guarderia|sucursal(?:es)?|experiencia|alquiler|fletes?|mudanzas?|trabajos? de|arreglos florales|vend(?:e|o|emos)|arregl(?:a|o|amos)|(?:hago|hace|hacemos) (?!l[ao]s? )[a-z]+s)';
const IS_FOR_WORK_RE = new RegExp(`\\b(?:${BUSINESS}|${WORKS})\\b|\\b(?:gracias por (?:(?:tu|su|la) (?:compra|preferencia|visita|pedido|confianza)|preferir\\w*|comprar\\w*|visitar\\w*|elegir\\w*)|se llama|reservas?|pedidos|delivery|atiend\\w+|atencion|ofrec\\w+|contrat\\w+|precios?|cuenta|datos|identificacion|contacto|emergencia|confirmacion|asistencia|desde \\d+|\\d{1,2} ?(?:am|pm)? (?:a|-) \\d{1,2} ?(?:am|pm))\\b|${PRICE}|\\d{6}|(?:^|\\D)(?!\\d{1,2}[ .-]\\d{1,2}[ .-](?:(?:19|20)\\d\\d|\\d\\d)\\b(?![ .-]?\\d))\\d(?:[ .-]?\\d){6}|\\btarjet(?:a|ita)s? (?:de )?(?:regalo|descuentos?|fidelidad|fidelizacion|clientes?|puntos|socios?|membresia|sellos)\\b|\\bgift ?cards?\\b|\\b(?!galeria|bateria|loteria|materia|histeria|vaqueria|alegria)[a-z]{3,}erias?\\b|\\b(?:estetica|boutique|vulcanizadora|constructora|consultora|distribuidora|ferreteria|lavado|autolavado|hostal|refaccionaria)\\b|\\b(?:presentacion|visita|negocios?|empresas?|emprendimiento|profesional(?:es)?|abogad[oa]|doctora?|dentista|ingenier[oa]|arquitect[oa]|consultorio|estudio|tienda|ventas|telefono|tel|celular|cel|correo|direccion|servicios?|business)\\b|${CALL}`);
// `loose` pieces are told apart by their own words; the others only count when
// the message asks for them (isAskedFor).
// «mi estado», «un estado de cumpleaños», «para el estado de WhatsApp», and not «mi estado de ánimo», «un estado feudal» nor «para el estado de Jalisco».
const STATUS = 'estados?(?! (?:del(?! (?:whats\\w*|wsp|wpp|wasap|dia)\\b)|de(?! (?:mis?|la(?! materia)|una?|nuestr[oa]|whats\\w*|wsp|wpp|wasap|cumple\\w*|buen[oa]s|feliz|amor|navidad|promo\\w*|ofertas?|ventas?|reflexion|motivacion|humor)\\b)|civil|financieros?|nutricional|y capitales|y municipios|unidos|solid[oa]s?|liquid[oa]s?|gaseos[oa]s?|feudal|fisic[oa]|actual|mental|emocional)\\b)\\b';
const OF_A_COUNTRY_RE = /\bel estado (?!contacto_|(?:de |del )?(?:whats|wsp|wpp|wasap|mis?\b)|(?:para|con|que|y)\b)[a-z]/;
// «un menú para mi bar», and not the one of an app nor «menú a 10 soles», that is a lunch.
const LUNCH = `(?: (?:del dia|de hoy|ejecutivo|economico|casero|criollo|marino|completo))?(?: (?:esta|sale|cuesta|vale|desde|solo))*(?: (?:a|por) (?:solo |tan solo )?\\d+\\b(?! ?(?:x|cm|mm|columnas?|colores|tintas|caras|paginas))| (?:a |por )?(?:solo |tan solo )?${PRICE}| de ${PRICE}| \\d+(?=$|[,:;]))`; // «menú del día 12», of «12,50 €»
const OF_AN_APP = '(?:app|aplicacion|juego|videojuego|game|video ?games?|rpg|web|website|pagina(?= web|$|[ ,.;])|sitio|site|landing|software|programa|sistema|server|servidor|stream|directo|discord|twitch|roblox|minecraft|tienda (?:online|virtual)|usuario|navegacion|opciones|inicio|pausa|dvd)';
const MENU_RE = new RegExp(`\\bmenus?\\b(?! (?:(?:\\w+ ){0,2}?(?:de|del|para|para el|for|of)(?: (?:mi|la|una?|el|my|an?|the)(?: \\w+)?)? ${OF_AN_APP}|(?:\\w+ ){0,6}?(?:para|for) (?:mi|un|my|an?|our)(?: \\w+){0,2}? ${OF_AN_APP}|web|desplegable|lateral|hamburguesa|principal|screen|gui|ui|hud)\\b)(?!${LUNCH})`);
// «una foto del menú de hoy, tallarín verde con bistec», «menú infantil en cajita, foto»: that is the food. Not «un menú con fotos de los platos».
const A_MEAL_RE = /\b(?:foto|fotografia|photo) (?:que |para |con |bonita |real |profesional )?(?:de |del |of )?(?:(?:el|la|un|una|mi|mis|a|my|the) )?menus?\b|\bimagen(?:es)? (?:de |del )(?:(?:un|mi) )?menu (?:del dia|de hoy|ejecutivo|economico|casero|criollo|marino|saludable|completo|infantil|dieta|servido)\b|\bmenus?\b.{0,160}?, (?:una )?(?:foto|fotografia)\b(?! (?:de(?:l| los| las| cada)|en) )/;
const THEIR_MENU_RE = new RegExp(`\\b(?:mi|este|ese|nuestro|my|this) menus?(?: \\w+){0,3} ?: ?(?:(?:un|una|mi|\\d{1,2}) )?${LISTED}\\b`); // «haz de mi menú: historias, posts y un banner»
// «a menu photo of a burger», «new menu alert! post for my cafe», «el menú está aburrido»: a word of something else.
const NOT_THE_MENU_RE = /\bmenus? (?:photos?|pictures?|pics?|images?|items?|icons?|stickers?|banners?|updates?|alerts?|drop|launch|reveal|ideas?|sections?|needs?|is|are|was|has|esta|necesita|tiene|lleva|sale)\b/;
const NEWS = '(?:is|out|now|here|available|today|tomorrow|tonight|disponible|ya|llego|listo|desde|coming)';
const SAYS_NEW_MENU_RE = new RegExp(`\\b(?!menus?\\b)(?:${LISTED}|reels?|estados?|facebook|instagram|whatsapp|tik ?tok)\\b[^:]{0,40}: ?(?:\\w+ ){0,3}(?:(?:new|nuevo) menus?|menus? nuevo)\\b`); // «post: nuevo menú de verano»
const NEW_MENU_RE = new RegExp(`^(?:[ :]*${CALL})?[ :]*(?:para )?(?:(?:our|my|nuestro|mi|el|the) )?(?:(?:new|nuevo) menus?|menus? nuevo)\\b(?:(?: (?!para|for)\\w+){0,2} ${NEWS}\\b|[^.!:;,]{0,30}[.!:;].*\\b${LISTED}\\b)`);
// In a change, «conviértela en un menú» and «hazme un menú con esto», and not «menú con fondo negro» nor «un menú igual».
const TO_A_MENU_RE = /\b(?:ahora|tambien|ademas|now|also) (?:una?|an?|mi|my) menus?\b(?! (?:igual|parecido|similar|identico)\b)|\b(?:en|como|into|as|sea|quede|version|formato|tipo|make it|(?:haz|hace|crea|genera|disena|arma|prepara)(?:l[ao]|me)?|quiero|quisiera|queria|me gustaria|deseo|busco|necesito|ocupo|dame|(?:make|give|get|draw|build|generate)(?: me)?|create|design|want|need|turn)(?: (?:una?|mi|an?|my|formato|de|tipo|como|en|nuevo|new|digital))* menus?\b(?! (?:igual|parecido|similar|identico)\b)|^(?:(?:una?|an?|\d) )?menus? ?(?:$|(?:para|pa|for|digital|in|en)\b)/;
const EATERY_MENU_RE = new RegExp(`\\bmenus?(?: \\w+){0,3}? (?:de |para |del )(?:mi |el |la |un |una )?(?:${EATERY}|cafe|comida|negocio|food|postres|bebidas|precios)\\b|\\b(?:restaurant|food|cafe) menus?\\b|\\bcartas? (?:de|del|para) (?:mi |el |la |un |una )?(?:${EATERY}|platos|comidas|bebidas|tragos|postres)\\b`);
// «un sticker para el estado» is that sticker.
const SMALL_FOR_RE = /\b(?:logos?|stickers?|iconos?|emojis?)\b(?: \w+){0,4}? para (?:el|un|una|los) estados?\b/;
const SCHOOL_COVER_RE = /\bcaratulas?\b(?!.{0,40}\b(?:blog|tienda|negocio|celular|telefono|iphone|catalogos?|reloj(?:es)?|(?:\w+ )?watch|velocimetros?|tacometros?|manometros?|tablero|zoom|meet|documental|corto(?:metraje)?|usb|blu ?ray|xbox|ps\d|play ?station|nintendo|evento|sorteo|pagina|web|sitio|app|music\w*|cumbias?|salsas?|rock|rap|trap|reggaeton|regueton|banda|orquesta|soundcloud|cancion(?:es)?|temas? (?:musical|nuevo|de)|nuevo tema|disco|cd|face|videos?|reels?|youtube|canal|peliculas?|series?|programa|episodios?|capitulos?|podcast|juegos?|dvd|cassettes?|instagram|facebook|tik ?tok|twitch|(?:mis|l[ao]s|tus) historias|historias (?:destacad|de insta)\w*|destacad[ao]s?|highlights?|stream\w*|directo|en vivo|transmision|live|presentacion(?:es)?|diapositivas?|ppt|power ?point|slides?|keynote|canva)\b)/;
const SUBJECT = '(?:matematicas?|algebra|geometria|ciencias?|biologia|fisica|quimica|geografia|espanol|lenguaje|ingles|tutoria|civismo|formacion civica|educacion (?:fisica|civica)|estudios sociales|(?:primer|1er|segundo|2do|tercer|3er|cuarto|4to) (?:bimestre|trimestre|semestre|parcial|periodo|grado)|historia (?:universal|del? (?!(?:mi|la|el|una?|instagram|facebook|whats\\w*)\\b)[a-z]+)|materias|asignaturas)';
// «una historia ilustrada para mi hija», «una historia para dormir»: a tale, and not what the networks call so. The model is asked.
const TALE_RE = new RegExp('\\bhistorias? (?:(?:corta|bonita|linda|tierna|divertida) )*(?:ilustrad[ao]s?|infantil(?:es)?|inventada|para (?:dormir|colorear|leer|contar)|en (?:dibujos|imagenes|vinetas|comic|caricaturas?)|con (?:\\w+ ){0,2}?(?:dibujos|ilustraciones|imagenes|personajes)'
  + '|(?:de|para) (?:mis?|el|la|l[ao]s) (?:nen[ae]s?|hij[ao]s?|hijit[ao]s?|nin[ao]s?|alumnos|niet[ao]s?|sobrin[ao]s?|clase|salon|primer|segundo|tercer))\\b(?!.{0,80}\\b(?:cumple\\w*|feliz|felicidades|estado)\\b)|\\bhistorias?\\b.{0,120}?\\b(?:protagonistas?|princesas?|dragon(?:es)?|habia una vez|cuento|moraleja)\\b');
// «flyer de fundas para celular», «for my phone repair shop», «deja espacio para el teléfono»: what is for a phone and is no picture of its screen.
const FOR_A_PHONE = '(?:fundas?|carcasas?|caratulas?|cases?|micas?|laminas?|protector(?:es)?|cargador(?:es)?|cables?|soportes?|bases?|holders?|tripodes?|tripies?|audifonos|auriculares|accesorios?|repuestos?|refacciones|pantallas?|baterias?|parlantes?|bocinas?|forros?|estuches?|vidrios?|cristal(?:es)?|lentes?|aros?|correas?|colgantes?|bolsos?|bolsitas?|reparacion(?:es)?|repar\\w+|servicio|tecnic[oa]s?|arregl\\w+|tiendas?|recargas?|planes|chips?|apps?|aplicacion(?:es)?|juegos?|chargers?|stands?|mounts?|skins?|grips?|espacios?|lugar|lineas?|campos?|casillas?|iconos?|icons?|space|room|line)';
const OF_THEIR_PHONE = '(?:numbers?|calls?|orders?|cases?|covers?|repairs?|screen (?:repair|replacement|protector)s?|shops?|stores?|chargers?|stands?|holders?|accessor\\w+|grips?|skins?|plans?|service|company|sales?|(?:(?:and|y|e) )?(?:e-?mail|address|website|location|correo|direccion|ubicacion))';
const ADVERTS = 'flyers?|volantes?|letreros?|afiches?|posters?|carteles|cartel|banners?|posts?|publicacion|publicidad|anuncios?|avisos?';
const CASE_DESIGN = `(?:disenos?|arte|estampados?|dibujos?|ilustracion|imagen|foto|design|art|image|picture) (?:para|for|de) ${OWN}(?:(?:phone|iphone) (?:cases?|covers?)|(?:fundas?|carcasas?|cases?) (?:(?:de|para|for|of) )?${OWN}${PHONE})`; // it is as tall as the phone
const A_WALLPAPER_RE = new RegExp(`\\b(?:${WALLPAPER}|fondos? (?:(?:de|para) )?${OWN}${PHONE}|(?:formato|tamano|medidas?) (?:(?:de|para|del|un|el|mi) )*${PHONE}|${CASE_DESIGN})\\b`);
const GOODS_FOR_A_PHONE_RE = new RegExp(`\\b${FOR_A_PHONE}(?: (?!(?:para|for)\\b)\\w+){0,3} (?:para|for) (?:(?:el|mi|tu|un|my|the|a|todo|cualquier) )*${PHONE}\\b|\\b${PHONE}\\b.{0,40}?\\b(?:en (?:oferta|venta|remate|promocion)|a (?:solo )?${PRICE})`);
// «un fondo con cristales para mi celular» is one all the same.
const A_BACKGROUND_RE = /^(?:(?!(?:con|de|en|sobre|with|on)\b)\w+ ){0,5}fondos?\b/;
const isSoldForAPhone = (value) => GOODS_FOR_A_PHONE_RE.test(value) && !A_WALLPAPER_RE.test(value) && !(A_BACKGROUND_RE.test(value) && !new RegExp(`\\b(?:${ADVERTS})\\b`).test(value));
// «letrero fotos carnet a 5 soles», «fotos carnet 4 por 10 soles»: what a studio offers.
const OFFERS_PHOTOS_RE = new RegExp(`\\b(?:${ADVERTS})\\b.{0,160}?\\b(?:fotos?|photos?)\\b|\\b(?:fotos?|photos?)\\b.{0,160}?${PRICE}`);
const CAROUSEL_RE = /\b(?:carrusel(?:es)?|carousels?)\b/; // its slides are posts
const A_PASS_RE = /\b(?:credencial(?:es)?|carnets?|fotochecks?|gafetes?|id cards?|badges?)\b/; // and not a photo «tamaño carnet»
const TV = '(?:tv|televisor|television|tele)';
const CALLS = '(?:zoom|google meet|meet|teams|videollamadas?|videoconferencias?)';
// «la portada de mi libro», and «una portada con un dragón rojo, es para mi libro»: what it shows may come first.
const coverOf = (cover, things, orSaidAs = '') => new RegExp(`\\b(?:${cover})(?:(?: \\w+){0,2}? (?:de|para|del|of|for)|(?:,? (?!(?:para|for)\\b)\\w+){1,12}?,? (?:para|for)(?= (?:mis?|una?|el|la|my|the|an?) )) (?:(?:un|una|mi|el|la|my|the|a) )?(?:(?:nuev[oa]|proxim[oa]|primer[ao]?|ultim[oa]|siguiente|segund[oa]|new|next|first|last) )?(?:${things})\\b|\\b(?:${cover}) (?:${things})\\b${orSaidAs}`);
const PIECES = [
  // «para mi celular», «en tamaño de celular». Not «un ícono de teléfono» nor «una mujer con fondo blanco y un celular en la mano».
  { re: new RegExp(`${screenOf(PHONE)}|\\b(?:para|for) ${OWN}(?:pantalla (?:de|del) (?:(?:mi|el|un) )?)?${PHONE}\\b(?! ${OF_THEIR_PHONE}\\b)|\\b(?:formato|tamano|medidas?|vertical)(?: (?:de|del|para|la|el|mi|un|una|pantalla))* ${PHONE}\\b|\\b${CASE_DESIGN}\\b|\\bpantallas? de bloqueo\\b|\\block ?screens?\\b`), when: (value) => !isSoldForAPhone(value), format: { ...px('fondo de celular', 1290, 2796), note: NOTES.clock }, loose: true },
  { re: new RegExp(`${screenOf(DESKTOP)}|\\bfondos? de escritorio\\b|\\b(?:fondos? de pantalla|wallpapers?)(?: \\w+){0,4}? (?:[48]k|uhd|full ?hd|fhd|1080p)\\b`), format: px('fondo de escritorio', 3840, 2160), loose: true },
  { re: new RegExp(screenOf('(?:tablet|ipad)')), format: px('fondo de tableta', 2048, 2732), loose: true },
  // «para la pantalla led de la cancha». In «el partido en pantalla gigante» it is where they show it, and nobody asks for that picture.
  { re: new RegExp(`${screenOf(TV)}|\\b(?:para|for|formato|tamano|medidas?)(?: (?:mostrar|proyectar|poner|pasar|usar|exhibir|publicar)(?:l[ao])? en)?(?: (?:de|la|las|una?|mis?|el|los|nuestr[ao]s?))* pantallas? (?:led|gigantes?|de tv)\\b|\\b(?:adapt|pas|ajust|conviert)\\w* (?:a|en) (?:(?:una?|la|las|mi) )?pantallas? (?:led|gigantes?|de tv)\\b`), format: px('pantalla', 3840, 2160), loose: true },
  { re: new RegExp(`\\bfondos?(?: \\w+){0,3}? (?:para|for) (?:(?:mis?|las?|el|una?) )?(?:(?:reunion(?:es)?|llamadas?|clases?|meetings?|calls?) (?:de|en|por|on) (?:la |el |mi )?)?${CALLS}\\b|\\bfondos? (?:virtual(?:es)? )?(?:(?:de|en) (?:(?:la|el|mi) )?)?${CALLS}\\b|\\b(?:zoom|teams|meet) backgrounds?\\b`), format: px('fondo de videollamada', 1920, 1080), loose: true },
  // «un fondo con montañas nevadas y un lago, para mi laptop», and not «un logo con fondo azul para mi tienda de computadoras»
  { re: new RegExp(`\\b(?:${WALLPAPER}|${A_BACKGROUND})(?:[ ,]+\\w+){0,14}?[ ,]+(?:para(?: (?:poner|usar|tener)(?:l[ao])? en)?|for) ${OWN}${DESKTOP}\\b`), format: px('fondo de escritorio', 3840, 2160) },
  { re: new RegExp(`\\b${WALLPAPER}\\b`), format: { ...px('fondo de pantalla', 1290, 2796), note: NOTES.clock } },

  { re: /\btarjet(?:a|ita)s? (?:de presentacion|de visita|de negocios?|personal(?:es)?|corporativas?|profesional(?:es)?)\b|\b(?:business|visiting) cards?\b/, format: paper('tarjeta de presentación', 9, 5), redesign: true },
  { re: /\btarjet(?:a|ita)s?\b/, when: (value) => (THANKS_RE.test(value) || (GREETS_SOMEONE_RE.test(value) && !IS_FOR_WORK_RE.test(value))) && !/\binvitacion|\b(?:de|para)(?: l[ao]s?)? (?:mesas?|recuerd(?:it)?os?|souvenirs?|bolsitas?)\b/.test(value), format: paper('tarjeta', 12.7, 17.78), redesign: true },
  // «una tarjeta para mi papá y una invitación para el almuerzo» are two.
  { re: /\btarjet(?:a|ita)s?(?: (?!(?:y|e|and|mas)\b)\w+){0,2}? invitacion(?:es)?\b|\binvitacion(?:es)?\b|\binvitations?(?: cards?)?\b/, format: paper('invitación', 12.7, 17.78), redesign: true },
  { re: /\btarjet(?:a|ita)s?(?: (?!(?:descuentos?|fidelidad|regalo|puntos|presentacion|visita|negocios?|clientes?|precios?|hacemos|hago|decorador\w*|decoracion(?:es)?|animador\w*|animacion|organizador\w*|organizamos|servicios?|eventos?|fotograf\w+|salon(?:es)?|alquiler|ventas?|vend\w+|bazar|feria|tienda|empresa|dj)\b)\w+){0,3}? (?:cumple(?:anos)?|compromiso|felicitacion|navidad|navidena|agradecimiento|boda|casamiento|matrimonio|bautizo|comunion|confirmacion|pascuas?|halloween|(?:15|xv|quince)(?= anos)|(?:los|mis|sus) (?:15|xv|quince)|quinceanera|egresad[oa]s?|baby ?shower|amor|amistad|aniversario|recibid[ao]|recibio|titulacion|condolencias|duelo|pesame|graduacion|san valentin|invitar|madre|padre|mama|papa|novi[ao]|espos[ao]|amig[ao]|abuel[ao]|hij[ao]|herman[ao]|maestr[ao]|profesora?)\b|\b(?:greeting|birthday|christmas|thank you) cards?\b/, format: paper('tarjeta', 12.7, 17.78), redesign: true },
  { re: /\btarjet(?:a|ita)s?\b(?! (?:de )?(?:credito|debito|grafica|madre|sim|amarilla|roja|bancaria|video|embarque|memoria))/, format: paper('tarjeta', 9, 5), redesign: true },
  { re: /\bpostal(?:es)?\b|\bpostcards?\b/, format: paper('postal', 15, 10) },
  { re: coverOf('portadas?|caratulas?|tapas?|covers?', 'libros?|novelas?|ebooks?|e-books?|cuentos?|poemarios?|recetarios?|cancioneros?|anuarios?|(?:(?:recipe|cook|children[’\']?s?|kids|coloring) ?)?books?|kindle|(?:amazon )?kdp|(?:historia |cuento )?(?:de |en )?wattpad|fan ?fics?|fan ?fiction', '|\\b(?:book|ebook|kindle|wattpad) covers?\\b'), format: px('portada de libro', 1600, 2560), redesign: true },
  { re: coverOf('portadas?|caratulas?|tapas?|covers?', 'revistas?|magazines?', '|\\bmagazine covers?\\b'), format: paper('portada de revista', 21.3, 27.6), redesign: true },
  { re: coverOf('portadas?|caratulas?|tapas?|covers?|arte', 'disco|album|cancion(?:es)?|single|sencillo|mixtape|podcast|playlist|ep|cd|vinilo|song|track|beats?|remix|tema musical', '|\\b(?:album|podcast|single) (?:covers?|art)\\b'), format: px('portada de álbum', 3000, 3000), redesign: true },
  // «la portada de mi menú», «portada para catálogo de pastelería», «portada de cómic»: the front of something that stands.
  { re: /\b(?:portadas?|covers?|miniaturas?|thumbnails?)(?: (?:de|para|del|for))? (?:(?:mi|un|el|my|an?|the) )?(?:online |udemy |virtual )?(?:curso|clase|taller|course|class)s?(?: [a-z]+){0,3}? (?:online|virtual(?:es)?|en linea|(?:de|en|on|for) (?:udemy|hotmart|domestika|coursera|platzi|crehana|skillshare|teachable))\b|\b(?:covers?|thumbnails?)(?: for)? (?:(?:my|an?|the) )?(?:online|udemy|hotmart|skillshare|teachable) (?:course|class)\b|\b(?:udemy|hotmart|domestika|skillshare|teachable) (?:course )?(?:covers?|thumbnails?|portadas?)\b/, format: px('portada de curso', 1920, 1080) },
  { re: coverOf('portadas?|caratulas?|tapas?|covers?', '(?:menus?|cartas?)(?! de (?:presentacion|motivacion|recomendacion))|catalogos?|catalog(?:ue)?s?|comics?|mangas?|historietas?|periodicos?|newspapers?'), format: paper('portada A4', 21, 29.7), redesign: true },
  { re: coverOf('portadas?|caratulas?|covers?(?: pages?)?', '(?:science |school |math |english |history )?(?:notebooks?|essays?|homework|assignments?|thesis|reports?)', '|\\bcover pages?\\b'), format: paper('portada A4', 21, 29.7), redesign: true },
  { re: coverOf('portadas?|caratulas?', 'tesis|tesina|informes?|trabajos?|monografias?|word|documento|cuadernos?|libretas?|carpetas?|agenda|normas apa|apa|portafolios?(?= (?:docente|de evidencias|escolar|de estudiante|universitario|impreso|del? curso)\\b)|diario(?! mural)|folder|tfg|tfm|tp|proyecto|curso|tarea|ensayo', '|\\bportadas? (?:en |con |estilo |tipo )?(?:(?:el |las )?(?:formato|normas?|estilo|reglas) )?apa\\b'), format: paper('portada A4', 21, 29.7), redesign: true },
  // In Mexico the «portada» of a subject, and in Peru a «carátula», is the first page of a school work.
  { re: new RegExp(`\\bportadas?(?: (?:de|del|para))?(?: (?:l[ao]s?|el|mis?))?(?: (?:clase|materia|curso|area|asignatura) de)? ${SUBJECT}\\b`), format: paper('portada A4', 21, 29.7), redesign: true },
  { re: SCHOOL_COVER_RE, when: (value, editing) => !goesInThat(value, SCHOOL_COVER_RE, editing), format: paper('portada A4', 21, 29.7), redesign: true },
  { re: /\b(?:banners?|cabeceras?|encabezados?|headers?)(?: \w+){0,3}? (?:de |para |del |for )(?:mi |el |un |my )?(?:correos?|emails?|e-mails?|mail|mailing|newsletters?|boletin(?:es)?)\b/, format: px('cabecera de correo', 1200, 400) },
  { re: /\b(?:banners?|cabeceras?|encabezados?|headers?|sliders?)(?: \w+){0,2}? (?:web|de |para |del |for )(?:mi |el |la |un |una |my )?(?:web|sitio(?: web)?|pagina web|landing(?: page)?|tienda (?:online|virtual)|ecommerce|website|blog)\b|\bbanners? web\b|\bweb banners?\b/, format: px('banner web', 1920, 640) },
  { re: /\bimagen(?:es)? destacadas?\b|\bfeatured images?\b|\bog ?:? ?image\b|\bopen graph\b|\bvista previa del? enlace\b/, format: px('imagen destacada', 1200, 630), loose: true },
  { re: /\bfavicons?\b/, format: { ...px('favicon', 512, 512), note: NOTES.icon }, redesign: true },
  { re: /\biconos? (?:de |para |del )(?:mi |la |una |el )?(?:app|aplicacion|apps)\b|\bapp icons?\b/, format: { ...px('icono de app', 1024, 1024), note: NOTES.icon }, redesign: true },
  // «foto tamaño carné», and not «una foto de carne a la parrilla»: no official photo of a steak
  { re: /\bfotos? (?:tamano |tipo |de |para ){0,4}(?:el |la |mi )?(?:carnet|pasaporte|visa|dni|documento de identidad)\b|\bpassport (?:photos?|size)\b|\btamano (?:pasaporte|visa)\b|\btamano carnet?\b|\bfotos? (?:(?:de )?(?:tamano|tipo) |para )?(?:el |mi |un )?carne\b(?= ?(?:$|[,.;:!?])| (?:universitari[oa]|escolar|estudiantil|de (?:identidad|conducir|manejo|extranjeria|biblioteca|estudiante|vacunacion|sanidad)|para (?:mi|el|un)|(?:con )?fondo)\b)/, when: (value) => !OFFERS_PHOTOS_RE.test(value) && !/\b(?:credencial(?:es)?|fotochecks?|gafetes?)(?: de)? tamano carnet/.test(value), format: officialPhoto(3.5, 4.5, 'An official photo: face and shoulders from the front, centred, plain white background, even light, no smile.'), loose: true },
  { re: /\b(?:roll ?ups?|roller ?ups?|banners? (?:de pie|parados?|vertical con estructura))\b/, format: paper('roll up', 85, 200) },
  { re: /\b(?:vallas?(?: publicitarias?)?|gigantografias?|espectacular(?:es)? publicitarios?|billboards?|lonas?|pancartas?|pasacalles?)\b/, format: paper('valla', 300, 150) },
  // What is given as a prize lies on the sheet that is named, and a letter stands: «constancia de trabajo en A4», «certificado de soltería».
  { re: new RegExp(`\\b(?:diplomas?|reconocimientos?(?! facial)|constancias? de participacion|(?:certificados?|certificates?)(?! (?:digital|notarial|medic[oa]s?|laboral(?:es)?|de (?!${PRIZE}\\b))))\\b`), format: paper('diploma', 29.7, 21), redesign: true, lies: true },
  { re: /\b(?:certificados?|constancias?)\b/, format: paper('diploma', 29.7, 21), redesign: true },
  { re: /\b(?:(?:folletos?|volantes?|brochures?)(?: (?:tipo|en forma de))? )?(?:tripticos?|dipticos?)\b|\bfolletos? (?:doblados? en (?:3|tres|dos|2)|de (?:3|tres|dos|2) (?:caras|cuerpos))\b|\b(?:menus? (?:en |tipo )?(?:tri ?-?folds?|tripticos?)|tri ?-?folds?(?: (?:menus?|brochures?|flyers?))?)\b/, format: paper('tríptico', 29.7, 21), redesign: true, lies: true },
  { re: /\bbrochures?\b/, format: paper('tríptico', 29.7, 21), redesign: true, lies: true },
  { re: /\bleaflets?\b/, format: paper('tríptico', 29.7, 21), redesign: true },
  { re: A_PASS_RE, when: (value) => !/\bfotos?(?: (?:tamano|tipo|de|para|y|pasaporte|visa|[ck]arne)){0,3} (?:carnets?|credencial(?:es)?)\b/.test(value) && A_PASS_RE.test(value.replace(/\btamano carnets?\b/g, ' ')), format: paper('credencial', 5.4, 8.56), redesign: true },
  { re: /\b(?:separador(?:es)? (?:de libros?|de paginas?)|marca ?paginas?|bookmarks?)\b/, format: paper('separador', 5, 15), redesign: true },
  { re: EATERY_MENU_RE, when: (value) => !isAPicture(whatIsForThat(value, EATERY_MENU_RE).replace(THEY_HAVE_RE, ' ').replace(ITS_COVER_RE, ' ').replace(/\b(?:imagen|image|picture)\b/, ' ')), format: paper('menú', 21, 29.7), redesign: true },
  { re: /\b(?:offline|starting soon|stream(?:ing)? (?:starting|ending)|be right back|brb|intro|outro|end|ending) screens?\b|\bpantallas? (?:de )?(?:offline|inicio|espera|intro|final) (?:de |del |para )?(?:stream|directo|twitch|youtube)\b/, format: px('pantalla', 1920, 1080) },
  { re: /^(?:hola )?historias? con (?:(?:mis?|el|la|l[ao]s) )?(?:logo|precios?|promo\w*|ofertas?|fotos?|productos?|servicios?|menu|direccion|horarios?|descuentos?|detalles|helados?|comida|postres?|platos?)\b/, format: { ...px('historia', ...STORY), note: NOTES.story } }, // and not «historia con moraleja»
  { re: MENU_RE, when: (value, editing) => !A_MEAL_RE.test(value) && !NOT_THE_MENU_RE.test(value) && !NEW_MENU_RE.test(value) && !SAYS_NEW_MENU_RE.test(value) && (!editing || TO_A_MENU_RE.test(value)) && !isMenuOfTheScene(value) && !THEIR_MENU_RE.test(value) && !goesInThat(value, MENU_RE, editing), format: paper('menú', 21, 29.7), redesign: true },
  { re: /\bcalendarios?\b|\balmanaques?\b|\bcalendars?\b/, format: paper('calendario', 29.7, 42), redesign: true },
  { re: /\b(?:flyers?|flayers?|fliers?|volantes?|volantitos?|bolantes?|folletos?|octavillas?)\b/, format: paper('volante', 14.8, 21), redesign: true },
  { re: /\b(?:posters?|afiches?|afichitos?|carteles|cartel|cartelitos?|letreros?)\b/, format: paper('afiche', 29.7, 42), redesign: true },
  { re: /\binfografias?\b|\binfographics?\b/, format: shape('infografía', 2, 3), redesign: true },
  { re: /\b(?:diapositivas?|slides?|powerpoint|ppt|(?<!tarjetas? de )presentacion(?:es)?|keynote)\b/, when: (value) => !CAROUSEL_RE.test(value), format: px('diapositiva', 1920, 1080) },
  { re: /\b(?:portadas?|miniaturas?|covers?)(?: (?:de|para|del|for))?(?: (?:mis?|el|los|un|my))? (?:reels?|shorts?)\b/, format: { ...px('portada de reel', ...STORY), note: NOTES.story } },
  { re: /\bminiaturas?\b|\bminaturas?\b|\bthumbnails?\b/, format: { ...px('miniatura', 1280, 720), note: NOTES.length } },
  { re: /\breels?\b|\bstor(?:y|ies)\b|\bshorts?\b(?! (?:y |de |deportiv|para (?:damas?|hombres?|mujer(?:es)?|nin[oa]s?|caballeros?)|and |for (?:men|women|kids)))/, format: { ...px('historia', ...STORY), note: NOTES.story } },
  // «la historia del Perú», «una historia de terror» tell something.
  { re: /(?<=\b(?:una|mis?|formato|tamano|modo|para|como|en|sea|sino|hazl[ao]|(?:pasa|convierte|cambia|adapta|transforma)(?:l[ao])? a)(?: (?:una|mis?|de)){0,3} )histori(?:a|as)\b(?! (?:de|del|sobre|acerca)\b| que (?!dig|teng|muestr|llev|inclu|salg))/, when: (value) => !TALE_RE.test(value), format: { ...px('historia', ...STORY), note: NOTES.story } },
  { re: new RegExp(`(?<=\\b(?:mis?|para(?: el)?|una?|formato|hazme|modo) )${STATUS}`), when: (value) => !OF_A_COUNTRY_RE.test(value) && !SMALL_FOR_RE.test(value), format: { ...px('estado', ...STORY), note: NOTES.story } },
  { re: /\b(?:posts?|publicacion(?:es)?|feed|(?:(?:slides?|diapositivas?|laminas?)(?: \d+)? (?:de|del|para|of|for) (?:(?:mi|un|el|my|a|the) )?)?carrusel(?:es)?|(?:slides? (?:(?:of|for) (?:(?:my|a|the) )?)?)?carousels?)\b/, format: px('publicación', ...POST) },
  { re: /\b(?:portadas?|postadas?|covers?(?! letters?\b)|banners?|cabeceras?|encabezados?|headers?)\b/, format: shape('portada', 16, 9) },
  { re: /\b(?:logos?|logotipos?|isotipos?|imagotipos?|emblemas?|insignias?|monogramas?|escudos?)\b/, format: shape('logo', 1, 1), redesign: true },
  { re: /\b(?:stickers?|pegatinas?)\b/, format: shape('sticker', 1, 1), redesign: true },
  { re: /\b(?:avatar(?:es)?|fotos? de perfil|profile (?:picture|photo|pic)s?)\b/, format: { ...shape('foto de perfil', 1, 1), note: NOTES.profile } },
  { re: /\b(?:iconos?|icons?|emojis?)\b/, format: shape('icono', 1, 1), redesign: true },
];

// «un flyer formato historia», «una invitación para mi estado», «una infografía para diapositiva»: the piece is seen there. Not «una portada para mi historia
// de amor» nor «una infografía para historia universal».
const SEEN_AS = '(?:flyers?|flayers?|volantes?|afiches?|posters?|carteles|cartel|tarjet(?:a|ita)s?|invitacion(?:es)?|invitations?|infografias?|infographics?|banners?|anuncios?|folletos?|letreros?|menus?)\\b[^,.;]{0,40}?';
const FRAMED = '(?:(?:en |a |de )?(?:formato|tamano|version|medidas?)(?: (?:de|para|tipo))?|para|pa|for|as|in)(?: (?:mis?|el|la|las|los|una?|my|the|an?))*';
const FOR_A_STORY = { ...px('historia', ...STORY), note: NOTES.story };
const WHERE_IT_IS_SEEN = [
  [`(?:histori(?:a|as)(?! (?:universal|natural|contemporanea|antigua|clinicas?|sin fin|de|del|sobre|acerca)\\b)|stor(?:y|ies)(?! (?:time|telling|board|hour|book|contest|festival|reading|del?(?! (?:mis?|nuestr[oa]s?|la|el|l[ao]s|una?) ))\\b)|reels?(?! del?\\b(?! (?:mis?|nuestr[oa]s?|la|el|l[ao]s|una?) ))|${STATUS}|status(?! (?:report|meeting|update|quo)\\b))`, FOR_A_STORY],
  ['(?:posts?(?! (?:operatori[oa]|part[oa]|natal|venta|grado|pandemia|it|produccion|punk|rock|apocaliptic[oa]|construccion|fiesta|evento|boda)\\b)|publicacion(?:es)?(?! (?:de|del|en (?:una? |la |el )?(?:revista|periodico|diario|libro))\\b)|feed(?! (?:stores?|shops?|barn|mill|supply)\\b))', px('publicación', ...POST)],
  ['(?:foto|imagen) de perfil', { ...shape('foto de perfil', 1, 1), note: NOTES.profile }],
  ['(?:diapositivas?|slides?)', px('diapositiva', 1920, 1080)],
].map(([place, format]) => ({ re: new RegExp(`^(?:${SEEN_AS} ${FRAMED} ${place}|[^,.;]{0,60}? (?:en |a )?(?:formato|tamano)(?: (?:de|para|tipo))? ${place}|[^,.;]{0,60}? in(?: an?)? ${place} (?:format|size))\\b`), format }))
  // «para historia de mi fiesta», and not «para la historia de mi colegio» nor «para historia del Perú»
  .concat({ re: new RegExp(`^${SEEN_AS} (?:en |a )?(?:formato|tamano|version)(?: (?:de|para|tipo))? historias?\\b`), format: FOR_A_STORY }, { re: new RegExp(`^${SEEN_AS} para historias? (?:de|del)\\b(?! (?:exito|superacion|clientes?|pacientes?|alumnos?|egresados?|fantasmas|miedo|horror|fe|guerra|heroes|santos|migrantes|emprendedor\\w*|emprendimiento|hadas|peru|mexico|argentina|colombia|chile|ecuador|bolivia|venezuela|espana|america|roma|egipto|mundo|arte|derecho|amor|terror|vida|la (?:humanidad|musica|medicina|psicologia|filosofia|educacion|iglesia))\\b)`), format: FOR_A_STORY });
// «a flyer for my reels workshop», «a poster for my post punk band»: only a word of that name.
const PART_OF_A_NAME_RE = /^[^,.;]{0,60}? (?:for|as|in|to) (?:(?:my|the|our|your|an?|this) )?(?:stor(?:y|ies) (?:of|about)|(?:feed|stories) (?:and|&) \w+ (?:shop|stores?|supply|show|night|class|club|festival|hour))\b|^[^,.;]{0,60}? (?:for|as|in|to) (?:(?:my|the|our|your|an?|this) )?(?:posts?|reels?|shorts?|feed|stor(?:y|ies)|status)[ -](?!(?:with|without|about|on|of|and|or|that|in|for|to|by|at|from|now|too|please|thanks|sized?|formats?|images?|pictures?|covers?|templates?|designs?|highlights?|versions?|vertical|horizontal|square)\b)[a-z]/;

// «un flyer para post operadas», «… para El Post Restobar»: a word that goes on, and no place.
const GOES_ON_RE = new RegExp(`^[^,.;]{0,60}? (?:para|pa)(?: (?:mis?|el|la|los|las|una?|the|nuestr[oa]s?))? (?:posts?|reels?|shorts?|feed|stor(?:y|ies)|status)[ -](?!(?:del?|con|sin|en|y|e|o|para|pa|que|sobre|por|al?|mis?|el|la|los|las|una?|tipo|estilo|formato|tamano|cuadrad[oa]s?|vertical(?:es)?|horizontal(?:es)?|hd|full|realista|elegante|modern[oa]|llamativ[oa]|colorid[oa]|bonit[oa]|lind[oa]|profesional|sencill[oa]|minimalista|urgente|porfa\\w*|gracias|hoy|ahora|please|with|for|of|about|on|in|and|feed|reels?|stor(?:y|ies)|historias?|posts?|anuncio|carrusel|${PLATFORMS.map(({ re }) => re.source).join('|')})\\b)[a-z]`);

// «una infografía para historia, el imperio incaico»: the subject, though it may be the story of a phone.
const FOR_A_CLASS_RE = /\b(?:infografias?|infographics?|folletos?|afiches?|posters?|carteles|cartel|letreros?)\b[^,.;]{0,40}? para historia\b(?! (?:de )?(?:instagram|insta|ig|facebook|fb|whats\w*|wsp|tik ?tok|estados?|redes|vertical)\b)/;
// «un volante para historia, campaña escolar» may be that too
const MAY_BE_A_CLASS_RE = /\b(?:flyers?|flayers?|volantes?|tarjetas?|invitacion(?:es)?|banners?|menus?)\b[^,.;]{0,40}?( para historia)\b(?! (?:de )?(?:instagram|insta|ig|facebook|fb|whats\w*|wsp|tik ?tok|estados?|redes|vertical)\b)/;

// «a flyer in letter size», and not «make the letter size bigger», «the legal size of a fish» nor «letter size flyers, 100 for $25»
const PRINTED_SIZE_RE = /(\b(?!half\b|quarter\b)[a-z]+ )?\b((?:half |quarter )?letter|legal)[- ]size\b(?! (?:bigger|smaller|larger|is|are|was|too|mas|up|down|of|looks?|should)\b)/;
const OF_THE_WORDS_RE = /^(?:the|el|la|big|bigger|small|smaller|large|larger|huge|tiny|increase|reduce|change|same|font|your|my) $/;
function sizeInEnglish(text) {
  const [said, before = '', name] = text.match(PRINTED_SIZE_RE) || [];
  if (!said || OF_THE_WORDS_RE.test(before) || new RegExp(`^ [a-z]+s\\b[^.;]{0,30}?${PRICE}`).test(text.slice(text.indexOf(said) + said.length))) return null;
  return [said, name];
}
function sheet(text) {
  // «un Audi A4» is a car.
  const series = text.match(new RegExp(`\\b${SHEET_BEFORE}:? a([0-7])\\b`)) || (!/\baudi\b/.test(text) && text.match(/(?:^|\b(?:en|hazl[ao]|(?:pasa|adapta|ajusta|convierte|cambia)l[ao] a|make it(?: an?)?|una|afiche|poster|cartel|letrero|volante|flyer|menu|folleto|diploma|infografia|invitacion|lamina|hoja|documento|imagen|version) )a([0-7])\b/));
  if (series) return paper(`A${series[1]}`, ...A_SERIES[Number(series[1])]);
  const named = text.match(new RegExp(`\\b${SHEET_BEFORE}:? (doble carta|media carta|carta|letter|oficio|legal|tabloide|tabloid)\\b`)) || text.match(/\b(media carta|doble carta)\b/)
    || text.match(/(?:^|\b(?:en|a|flyer|volante|menu|afiche|poster|diploma|calendario|hazl[ao]|ponl[ao]) )(carta|oficio|tabloide)(?= (?:horizontal|vertical)\b)/) || sizeInEnglish(text);
  if (!named) return null;
  const sizes = { carta: [21.59, 27.94], letter: [21.59, 27.94], 'media carta': [13.97, 21.59], 'half letter': [13.97, 21.59], 'quarter letter': [10.8, 13.97], 'doble carta': [27.94, 43.18], oficio: [21.6, 33], legal: [21.59, 35.56], tabloide: [27.94, 43.18], tabloid: [27.94, 43.18] };
  return paper(named[1], ...sizes[named[1]]);
}

// ── Is the piece what they ask for, or something in the scene? ────────────

const words = (list) => new Set(list.split(' '));
// «hazme un afiche», «quiero una miniatura», «diseña mi tarjeta»: only words
// like these come before what is asked for. «Una chica con un afiche» has others.
const OPENING = words(`${CALL} ases hases asme azme hasme aseme haseme por favor porfavor porfa please hola oye ok vale bueno bien perfecto genial excelente listo gracias esta este esa ese ultima ultimo asi me nos te mejor solo tambien ahora luego entonces now next then puedes podrias can could you ayudame a necesito que quiero quisiera deseo dame necesitamos queremos want need give i d like would to crea crear creame creas cree genera generar generame haz hazme hacer hacerme haga hagas hagame disena disenar disename elabora elaborar elaborame prepara preparame arma armame dibuja dibujame realiza realizar imagina pinta make create generate draw design build un una uno unos unas el la los las mi mis tu su the my an otro otra otros nuevo nueva nuevos nuevas another new dos tres cuatro cinco seis varios varias two three four five several bonito bonita lindo linda hermoso hermosa buen buena gran profesional profesionales moderno moderna elegante minimalista creativo creativa simple sencillo sencilla colorido colorida llamativo llamativa bello bella super muy pequeno pequena grande diseno arte modelo plantilla propuesta boceto idea imagen foto de para del of for sea seas quede quedes como formato tamano tipo version medidas en convierte conviertela conviertelo convertir convertirla convertirlo transforma transformala transformalo pasala pasalo pasame adapta adaptala adaptalo vuelvela vuelvelo hazla hazlo ponla ponlo dejala dejalo cambiala cambialo turn it into as sus digital impreso impresa vertical horizontal cuadrado cuadrada in al a`);
// «haceme un logo», «buenas tardes, ocupo un flyer», «me gustaría una tarjeta»: only for a new picture, where nothing else can be meant.
const ALSO_OPENING = words('inch inches ft foot feet sided double single full color colour page fold haceme haces hagan haganme hace hicieras hiciera harias haria podria podrian podes puede pueden pudieras gustaria queria necesitaria regalas regalame mandame mandas enviame disene disenes elabore elabores realice realices ayudas ayudes ayude ayuda ayudar usted ustedes amigo amiga estimados ocupo ocupamos busco buscamos requiero requerimos encargo imprimir imprime imprimeme urgente buenas buenos dia dias tardes noches');
// «mi negocio se llama Dulce Luna quiero una publicación»: what they tell first is no scene. Not «un cartel que diga quiero un logo».
const TELLS_FIRST_RE = /^(?!.*\b(?:dig[ao]n?|dicen?|diciendo|texto|frase|lema|says?|saying)\b).*\b(?:quiero|queremos|quisiera|quisieramos|necesito|necesitamos|ocupo|ocupamos|deseo|busco|hazme|haceme|creame|generame|disename|dame|ayudame(?: con)?|me ayudas(?: con)?|me (?:haces|puedes|podrias|harias|haria)|puedes|podrias|i (?:want|need)|can you|could you|make me)\b/;
// «tengo un negocio de tortas crea un flyer», and not «un artista que diseña un logo»
const WHO_THEY_ARE_RE = /^(?!.*\b(?:dig[ao]n?|dicen?|diciendo|texto|frase|lema|says?|saying|que (?:crea|genera|disena|elabora|dibuja|prepara))\b).*\b(?:tengo|tenemos|soy|somos|vendo|vendemos|trabajo|trabajamos|abri|abrimos|i (?:have|am|sell|run|own)|we (?:have|are|sell))\b.*\b(?:crea|genera|disena|elabora|haz|dibuja|prepara|make|create|design)\b/;
const HELP_WITH_RE = /\bayud\w* con\b|\bhelp(?: me| us)? with\b/; // «¿me ayudas con un afiche?»
// «no quiero flyer, quiero historia», «no necesito un banner, solo un volante»: that piece is the one they do not want.
const REFUSES_RE = /\bno (?:(?:me|nos|lo|la|se) )*(?:quier\w*|quer\w+|quisier\w*|necesit\w*|ocup\w*|dese\w*|busc\w*|prefier\w*|hagas?|hagan|es|era|sea)(?: (?:hacer|que sea|que me hagas|como|un|una|unos|unas|el|la|los|las|mi|mis|otro|otra|mas|ningun|ninguna|tipo))*$|^ni(?: (?:un|una|el|la|los|las))?$|\bni(?: (?:un|una|el|la|los|las))?$/;
const DEFINITE = words('el la los las the');
const THIS_ONE = words('al del este esta estos estas ese esa esos esas aquel aquella this that these those');
const THEIRS = words('mi mis tu tus su sus my your our');
const SAYS_OF_IT_RE = /^ (?:no|ya|se|le|dice|tiene|lleva|esta|quedo|sale|salio|necesita|va|son|es|era|pon|cambi|quit|haz|agreg|anad|borr|sub[ei]|baj|muev|corrig|arregl|needs?|has|is|says?|looks?|does|should)\w*\b/;
// «un banner atrás», «un afiche en la pared»: part of the scene.
const PLACED_RE = /^(?! (?:con|with)\b)(?: \S+){0,4}? (?:atras|detras|arriba|abajo|encima|debajo|al fondo|en el fondo|de fondo|(?:en|sobre) (?:la|el|una|un) (?:pared|muro|mesa|escritorio|esquina|mano|calle|vitrina)|en sus manos|en la parte|a la izquierda|a la derecha|al lado|al costado|al centro|en el centro|behind|above|below|on (?:the|a) (?:wall|table|desk)|in the background|in the corner)\b/;

const TO_PUT_UP_RE = /^(?: \w+){0,2}? para (?:poner|pegar|colgar|colocar|repartir|entregar|exhibir)\b/; // «un cartel para pegar en la pared»

// «ponle abajo: 100 tarjetas por 25 soles», «que diga: menú del día», «un flyer para mi imprenta: tarjetas y volantes»: what it says.
const TO_SAY_RE = /\b(?:dig[ao]n?|dice|diciendo|textos?|titulo|subtitulo|frase|mensaje|lema|eslogan|slogan|escrib\w*|says?|saying|text|title|write)\b[^:;.!?]{0,40}:[^:;.!?]*$/;
const TO_PUT_RE = /\b(?:pon|agreg|anad|coloc|inclu|insert|add|put)\w*\b(?![^:]{0,40}\b(?:formato|tamano|medidas?|version|size)\b)[^:;.!?]{0,40}:[^:;.!?]*$/;
// «título: Gran apertura, crea un flyer»: and then they ask for it.
const NEXT_ORDER_RE = /(?:,| (?:y|e|and)) (?:un[oa]?|otr[oa]|mi|an?) $/;
const TURNS_IT_RE = /\b(?:convert|conviert|transform|adapt)\w*|\b(?:pasa|pasar|vuelve|haz|hace|hacer|deja|cambia|pon)(?:me|te|nos)?l[ao]s?\b/;
const withoutHours = (words) => words.replace(/(\d):(?=\d)/g, '$1h'); // «pon la hora 7:30 pm y conviértela en un flyer»
function isSaid(said, clause, piece, { editing }) {
  const before = withoutHours(said);
  const colon = before.lastIndexOf(':');
  if (colon < 0 || /[;.!?]/.test(before.slice(colon)) || /\b(?:formato|tamano|medidas?|format|size)(?: (?:de|para))*$/.test(clause) || ORDERS_RE.test(clause) || TURNS_IT_RE.test(clause) || NEXT_ORDER_RE.test(before.slice(colon))) return false;
  if (TO_SAY_RE.test(before) || (editing && TO_PUT_RE.test(before))) return true;
  return (WARES_RE.test(piece) || /^menus?\b/.test(piece)) && (TO_PUT_RE.test(before) || isAnAd(before.slice(0, colon)));
}
// «un logo para mi menú», «3 fotos para la carátula»: the logo is what they want, and it goes there.
const FOR_THAT_RE = /(?:^| )(?:para|for) (?:(?:el|l[ao]s?|mis?|una?|nuestr[oa]s?|the|my|our|an?) )?$/;
const PICTURES_RE = /\b(?:fotos?|fotografias?|imagen(?:es)?|dibujos?|ilustracion(?:es)?|retratos?|personajes?|mascotas?|photos?|pictures?|images?|drawings?|illustrations?|(?:una?|otr[oa]) (?:horizontal|vertical|cuadrad[oa]))\b/;
function whatIsForThat(value, re) {
  const before = justBefore(value, Math.max(value.search(re), 0));
  return FOR_THAT_RE.test(before) ? before.replace(FOR_THAT_RE, '') : '';
}
const isAPicture = (words) => PIECE_RE.test(words) || PICTURES_RE.test(words);
const ITS_COVER_RE = /\b(?:portadas?|tapas?|covers?|contraportadas?)\b/; // the cover of a menu is as large as its pages
/** «una hamburguesa para mi menú», «hazla más apetitosa para mi menú» go in it. «Hazla para mi menú» is that menu. */
function goesInThat(value, re, editing) {
  // «la necesito para mi menú, mejórala», «sin fondo, para mi menú»: the photo goes in it
  if (editing && FOR_THAT_RE.test(justBefore(value, Math.max(value.search(re), 0)))) return true;
  const what = whatIsForThat(value, re).replace(ITS_COVER_RE, ' ');
  return isAPicture(what) || !what.split(/[^a-z\d]+/).every((word) => !word || OPENING.has(word) || ALSO_OPENING.has(word) || word === 'algo');
}
const HOW_MANY_RE = /\b(?:[2-9]\d|\d{3,4}) (?:[a-z]+ )?$/;
const ORDERED_RE = /(?:^|[^a-z])(?:haz(?:me)?|haceme|crea(?:me)?|genera(?:me)?|disena(?:me)?|dame|quiero|necesito|ocupo|make(?: me)?|create|design|generate|want|need) \d+ (?:[a-z]+ )?$/;
const SOLD_PIECES_RE = new RegExp(`^(?: (?!para\\b)[a-z]+){0,5}? ?(?:(?:por|a|x|desde|for|at) )*${PRICE}|^(?: [a-z]+)? (?:gratis|apilad[oa]s)\\b`);
/** «500 tarjetas por $350, imagen», «una foto de 200 invitaciones en una caja»: what they print, and not the piece. «100 tarjetas para mi tienda» is that card. */
const isWhatTheyPrint = (before, after) => /\b(?:foto|fotografia|imagen|photo|picture)\b/.test(before)
  || (SOLD_PIECES_RE.test(after) && !ORDERED_RE.test(before) && (/\b\d{3,4} (?:[a-z]+ )?$/.test(before) || /\b(?:imagen|foto|fotografia|photo|picture|flyers?|volantes?|afiches?|posters?|cartel|posts?|anuncio|publicidad|banners?)\b/.test(`${before} ${after}`)));
// «agrégale mi logo, el precio y un sticker de oferta»: one more thing on it, and no sticker of its own.
const ITS_ORDER = '\\b(?:haz\\w*|hac\\w*|crea\\w*|gener\\w*|disen\\w*|quiero|necesito|dame|conviert\\w*|pasal[ao]|make|create|design|want|need|turn)\\b';
const HAS_ITS_ORDER_RE = new RegExp(ITS_ORDER);
const ADDS_RE = new RegExp(`\\b(?:pon|ponle|ponerle|agreg(?:a|ale|ar|arle|ue|uele)|anad(?:e|ele|ir|irle)|coloca(?:le)?|inclu(?:ye|yele|ir)|sumale|add|put|insert)\\b(?!.*${ITS_ORDER})(?!.*\\b(?:en|a|on|to) (?:una?|an?) ${LISTED}\\b)`); // and not «pon mi logo en un flyer y una tarjeta»
const PUT_ON_IT_RE = /^(?:un[oa]?|el|la|los|las|mis?|an?|the|my|\d{1,2}) (?:\w+ )?(?:stickers?|logos?|logotipos?|banners?|letreros?|cartel(?:es|ito)?|etiquetas?|menus?|tarjetas?)\b(?!.*\b(?:para|pa|for) (?:(?:el|la|mi|mis|my|the) )?(?:pagina de |canal de |historias? de )?(?:facebook|face|fb|instagram|insta|ig|whatsapp|tik ?tok|youtube|linkedin|web|pagina)\b)/; // «un banner para Facebook» is another piece
const isPutOnIt = (before, words) => PUT_ON_IT_RE.test(words) && ADDS_RE.test(before);
const clauseOf = (before) => before.split(/[.,;:!?]|\b(?:y|and|pero|but)\b|\b(?=sino\b)/).pop().trim();
/** «agrega fotos carnet a 10 soles», «add icons for phone and email». Not «pon la foto para mi celular» nor «ponle tamaño de celular». */
const isAddedOn = (before, words) => ADDS_RE.test(clauseOf(before)) && !/\b(?:pon|put|coloca|agrega|add) (?:la|el|est[ae]|the|this|it|(?:mi|my) (?:foto|imagen|diseno|flyer|afiche|post|photo|image|picture|design))\b|\b(?:como|formato|tamano|medidas?|version)\b/.test(`${clauseOf(before)} ${words}`);

// «pon la foto en formato historia»
const PUTS_IT_SO_RE = /\bpon\w* (?:el|la|est[ae]|es[ae]|mi) (?:imagen|foto|diseno|flyer|volante|afiche|poster|cartel|banner|post|publicacion|invitacion) (?:en|a|como)(?: (?:formato|tamano|modo|version)(?: (?:de|para))?)?$/;

function isAskedFor(text, match, { editing }) {
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length);
  const clause = clauseOf(before);
  if (isSaid(before, clause, `${clause} ${match[0]}`.trim(), { editing }) || REFUSES_RE.test(clause)) return false;
  if (editing) {
    const own = before.split(/[,;]|\b(?:y|and)\b/).pop();
    if (isPutOnIt(before.slice(0, before.length - own.length), `${own}${text.slice(match.index)}`.trim())) return false;
  }
  const lead = (editing ? clause : clause.replace(TELLS_FIRST_RE, '').replace(WHO_THEY_ARE_RE, '').replace(HELP_WITH_RE, '')).split(' ').filter(Boolean);
  const framed = /\b(?:para|como|formato|tamano|version|medidas|sea|sino|quede|into|as|for|convertir\w*|convierte\w*|transforma\w*|adapta\w*|pasal[ao]|vuelvel[ao]|hazl[ao]|cambia(?= a\b))(?: (?:de|en|un|una|mi|mis|tu|el|la|a|an|my|the|formato|tamano|usarl[ao]|usar|que|sea))*$|^en$|\b(?:dame(?:l[ao])?|damel[ao]|pasamel[ao]|mandamel[ao]|ponl[ao]|ponmel[ao]|l[ao] (?:quiero|necesito)|versiones|tambien) en$/.test(clause);
  if (HOW_MANY_RE.test(before) && isWhatTheyPrint(before, after)) return false;
  if (framed) return (editing && PUTS_IT_SO_RE.test(clause)) || !(editing && /\b(?:agrega|anade|coloca|inserta|add|put|insert|pon(?!l[ao]\b|mel[ao]\b))\w*\b/.test(clause)) || /\b(?:pon|agreg|anad)\w*(?: (?:en|un|el))* (?:formato|tamano)(?: (?:de|para|una?))*$/.test(clause);
  if (!lead.every((word) => OPENING.has(word) || (!editing && ALSO_OPENING.has(word)) || (editing ? /^\d{1,2}$/ : /^\d{1,4}(?:x\d{1,4})?$/).test(word)) || (PLACED_RE.test(after) && !TO_PUT_UP_RE.test(after))) return false;
  if (!editing) return true;
  // «la portada en azul», «al menú quítale las bebidas», «ese cartelito quítalo», «mi logo ponlo más grande»: the design that is there.
  const which = lead.filter((word) => !/^(?:ultim[ao]s?|primer[ao]?|segund[ao]|tercer[ao]?|last|first|second|third|\d+)$/.test(word)).pop() ?? lead[lead.length - 1]; // «la última slide que diga síguenos»
  if (!spokenShape(text, true) && !/^\w+ (?:pero|ahora) (?:para|en|como) /.test(`${match[0]}${after}`) && (THIS_ONE.has(which) || (THEIRS.has(which) && (SAYS_OF_IT_RE.test(after) || (/^(?:al?|del?|to|of)$/.test(lead[lead.length - 2]) && !/^(?:disenos?|design|modelos?|propuestas?|versiones|version|ideas?)$/.test(lead[lead.length - 3])))))) return false;
  return !DEFINITE.has(which) && (lead.length > 0 || !after.trim() || /^ +(?:de|para|for|of|en|con|por|please|contacto_)\b/.test(after));
}

// ── Shapes ────────────────────────────────────────────────────────────────

// «un jardín vertical», «80 metros cuadrados», «una mesa rectangular».
const NOT_A_FRAME = words('jardin jardines huerto huertos granja lineas linea franjas rayas letras letra texto textos barras barra persianas columnas eje agricultura mesa mesas caja cajas edificio edificios ventana ventanas espejo piscina reloj lentes gafas marco marcos pantalla alfombra forma cara mandibula metros metro m2 km kilometros centimetros pies plaza camisa vestido patron cojin panel paneles');
const SHAPE_WORDS = [
  ['square', /\b(?:cuadrad[oa]s?|cuadrao|square)\b/g],
  ['portrait', /\b(?:vertical(?:es)?|mas alt[oa]s? que anch[oa]s?|portrait|(?:pero|en|formato|a|como|modo) retrato)\b/g],
  // «dibuja un rectángulo» is a shape in the picture, «que sea un rectángulo» is the picture.
  ['landscape', /\b(?:horizontal(?:es)?|rectangular(?:es)?|apaisad[oa]s?|panoramic[oa]s?|landscape|widescreen|mas anch[oa]s? que alt[oa]s?)\b|(?<=\b(?:sea|quede|en|como|formato|forma|version|hazl[ao]|ponl[ao]|dejal[ao]|vuelvel[ao])(?: (?:un|en|de|mas|formato|forma)){0,4} )(?:rectangulo|alargad[oa]|anch[oa])\b/g],
];
const CINEMA_RE = /\b(?:formato (?:de )?cine|cinemascope|ultra ?wide|ultra ?panoramic[oa]|21 ?: ?9)\b/;

// «quítale el cuadrado blanco», «ponle un árbol vertical al costado», «que el texto sea vertical»: something of the picture.
const ITS_SHAPE_RE = /\b(?:sea|quede|en|como|a|as|into|it|(?:formato|forma|version)(?: de)?|(?:haz|pon|deja|vuelve|convierte)l[ao](?: en)?)(?: (?:un|the|a|mas))* $/;
const A_SQUARE_RE = /\b(?:el|los|un|unos|ese|este|esos|the|that|a) (?:(?:white|black|red|blue|green|yellow|grey|gray|small|little|big) )?$/;
const WANTS_A_SQUARE_RE = /^(?:\w+ ){0,3}?(?:crea|creame|haz|hazme|quiero|necesito|disena|disename|dame|create|make|want|need)(?: me)? (?:un|a) \w+ (?:con|with)\b/; // «crea un cuadrado con flores», and not «dibuja un cuadrado rojo»
const IS_ITS_END_RE = /^ ?(?:$|[,.;]|(?:para|for|por|porfa|please|publicitario|promocional|de (?:promo\w*|publicidad|oferta)|version|format|formato|one)\b)/; // «quiero un cuadrado para Instagram»
const IS_IN_IT_RE = /\b(?:agreg|anad|quit|borr|elimin|muev|add|remove)\w* (?:un|el|a|the) $/; // «quita el cuadrado»
// «and the square post too», «y el cuadrado con el mismo texto»: that version of it, and not «haz el cuadrado más grande».
const IS_THAT_ONE_RE = /^ (?:[a-z]+ )?(?:posts?|ads?|flyers?|posters?|banners?|images?|pictures?|photos?|covers?|designs?|cards?|logos?|thumbnails?|invitations?|menus?|stor(?:y|ies)|versions?|ones?|formats?)\b/;
const THE_SQUARE_ONE_RE = /(?:^|\b(?:ahora|y|hazme|dame|falta|quiero|necesito|tambien|solo)) el cuadrado (?:con|pero|igual|tambien|de (?:instagram|insta|facebook|whats\w*)|del (?:feed|post|muro)|que (?:dig|teng|llev|inclu)\w*)\b/;
const ITS_FRAME = '(?:orientacion|version|formato|tamano|medida|proporcion|orientation|size|format|shape)';
const THE_WHOLE = `(?:imagen|foto|fotografia|ilustracion|diseno|dibujo|flyer|volante|afiche|poster|cartel|letrero|banner|portada|publicacion|post|tarjeta|invitacion|menu|diploma|infografia|logo|lamina|hoja|pagina|image|photo|picture|design|${ITS_FRAME})`;
// «ponle una foto horizontal» adds one, and «ponme la foto horizontal» is the picture
const ADDED_RE = new RegExp(`\\b(?:(?:ponle|ponerle|agreg\\w*|anad\\w*|add) (?:un[oa]?|an?) (?!${ITS_FRAME}\\b)\\w+|(?:pon(?:le|me|erle)|agreg\\w*|anad\\w*|quit\\w*|borr\\w*|add|put|remove) (?:un[oa]?|el|la|an?|the) (?!${THE_WHOLE}\\b)\\w+) $`);
// «con el mismo texto en vertical», «sin texto, en horizontal», «con mi logo en cuadrado»: what turns is the picture.
const WITH_THOSE_WORDS_RE = /\b(?:mism[oa]s?|same|est[aeo]s?|this|sin|without|no|menos|less) (?:(?:el|la|los|las|the) )?(?:texto|letras?|titulo|nombre|frase|text|title|logo) (?:en|in) $/;
const OF_A_THING_RE = /\b(?:texto|letras?|titulo|nombre|frase|text|title|(?:con|ponle|agreg\w*|anad\w*|with|add) (?:(?:el|mi|su|un|tu|the|my|a) )?logo) (?:(?:sea|este|quede|vaya|is|be)(?: en| in)?|en|in) $/;

/** «un título en horizontal», «mi nombre en vertical»: that is the picture. Not «un flyer con el título en vertical». */
const isTheTitle = (order) => /\b(?:texto|letras?|titulo|nombre|frase|text|title) (?:en|in) $/.test(order)
  && order.split(/[^a-z\d]+/).every((word) => !word || OPENING.has(word) || ALSO_OPENING.has(word) || /^(?:texto|letras?|titulo|nombre|frase|text|title|en|in)$/.test(word));
const isFramed = (before, after, name) => WITH_THOSE_WORDS_RE.test(before) || (/\blogo en $/.test(before) && (name === 'square' || /^ para /.test(after)));
/** `mayBeOfAThing`: also the shape that seems to be of something in the picture, to ask about it. */
function spokenShape(text, editing = true, mayBeOfAThing = false) {
  for (const [name, re] of SHAPE_WORDS) {
    for (const match of text.matchAll(re)) {
      const before = text.slice(Math.max(0, match.index - 60), match.index);
      const after = justAfter(text, match.index + match[0].length);
      const isAThing = (editing && ADDED_RE.test(before) && !GOES_THERE_RE.test(after)) || (name === 'square' && A_SQUARE_RE.test(before) && !IS_THAT_ONE_RE.test(after) && !THE_SQUARE_ONE_RE.test(text.slice(Math.max(0, match.index - 30), match.index + 60)) && (IS_IN_IT_RE.test(before) || !(IS_ITS_END_RE.test(after) || WANTS_A_SQUARE_RE.test(text.slice(0, match.index + match[0].length + 5)))));
      const isOfTheScene = (OF_A_THING_RE.test(before) && !isFramed(before, after, name) && (editing || !isTheTitle(text.slice(0, match.index)))) || (isAThing && !ITS_SHAPE_RE.test(before));
      if ((!isOfTheScene || (mayBeOfAThing && !IS_IN_IT_RE.test(before) && !PLACED_RE.test(after))) && !NOT_A_FRAME.has(before.trim().split(' ').pop())) return name;
    }
  }
  return null;
}

const SHAPES = { square: [1, 1], portrait: [3, 4], landscape: [16, 9] };

/** «un afiche horizontal», «una historia cuadrada»: the shape said wins. */
function turned(format, orientation) {
  if (!orientation) return format;
  const { wide, ...rest } = format;
  const { width, height } = rest;
  if (orientation === 'square') {
    if (width === height) return rest;
    const side = !rest.exact ? 1 : rest.dpi ? Math.min(width, height) : Math.max(1080, Math.min(width, height)); // a square of a cover 624 px high would be tiny
    return { ...rest, width: side, height: side };
  }
  if (orientation === 'landscape' && wide && height >= width) return { ...rest, width: wide[0], height: wide[1] };
  const swap = (orientation === 'landscape' && height > width) || (orientation === 'portrait' && width > height);
  if (width === height) return { ...rest, ...shape(rest.name, ...SHAPES[orientation]) };
  return swap ? { ...rest, width: height, height: width } : rest;
}

const RESOLUTION_RE = /\b(?:(4k|uhd|ultra ?hd|2160p)|(8k|4320p))\b/;
const SCREEN_RE = /\b(?:(1080p|full ?hd|fhd)|720p)\b/;
const FINEST_RE = /\b(?:(?:maxima|mejor|mayor|ultra alta) (?:calidad|resolucion|definicion)|(?:alta|gran|altisima) resolucion|resolucion (?:alta|maxima)|high[- ]res(?:olution)?|gran formato)\b/;
const DRAFT_RE = /\b(?:baja (?:calidad|resolucion)|(?:calidad|resolucion) baja|low[- ]res|(?:borrador|boceto|version|prueba) rapid[oa]|quick (?:draft|sketch))\b/;

/** «en 4K», «en full HD»: the same shape with that many pixels. A sheet of paper has its own. */
function enlarged(format, value) {
  const [most, screen] = [value.match(RESOLUTION_RE), value.match(SCREEN_RE)];
  if (format.dpi || !(most || screen)) return format;
  const { width, height } = format;
  const [name, scale] = most ? [most[1] ? '4K' : '8K', (most[1] ? 3840 : 7680) / Math.max(width, height)]
    : [screen[1] ? 'Full HD' : 'HD', (screen[1] ? 1080 : 720) / Math.min(width, height)];
  if (format.exact && (most ? scale <= 1 : name !== 'Full HD' || format.name !== 'fondo de escritorio')) return format;
  return { ...format, name: format.name || name, width: Math.round(width * scale), height: Math.round(height * scale), exact: true };
}

const tidy = ({ wide, isEitherWay, isBeside, lies, ...format }) => format;

/** «un diploma tamaño A4», and not «un afiche A3 del taller, incluye certificado». */
const asksForOneLyingDown = (value) => [value, ...value.split(NEXT_PART_RE).filter((part) => part && sheet(part))].some((part) => PIECES.some(({ re, lies }) => {
  const at = lies ? part.search(re) : -1;
  return at >= 0 && part.slice(0, at).replace(HELP_WITH_RE, '').split(/[^a-z0-9]+/).every((word) => !word || word === 'es' || /^(?:a\d|letter|legal|size|hoja|papel|carta|oficio)$/.test(word) || OPENING.has(word) || ALSO_OPENING.has(word));
}));

// «un menú para la tele de mi local», «un cartel en full HD para la pantalla»: it is seen there, and not printed.
const SCREEN = '(?:pantallas?|tv|televisor(?:es)?|television|tele|smart ?tv|proyector|screens?)';
const ON_A_TV_RE = new RegExp(`\\bpara proyectar\\b|\\b(?:para|pa|en|for|on) (?:(?:la|el|las|los|mis?|una?|dos|tres|cuatro|\\d{1,2}|the|my|our|a) (?:(?!(?:${SCREEN}|big|gran)\\b)\\w+ )?)?${SCREEN}\\b(?! (?:del?|para) (?:mi |el |un )?(?:${PHONE}|bloqueo)\\b)(?! (?:mounting|repair\\w*|service|printing|print|installation|install\\w*|protectors?|replacement|shop|store|sale|show|series|party|night|cleaning|time|grande|gigante|y (?:celulares|laptops)|,)\\b)`, 'g');
// «un flyer de soportes para tv», «descuentos en pantallas», «flyer for my tv repair shop»: what they sell. With no article it has to follow the piece: «un menú para tv».
const SELLS_SCREENS_RE = /\b(?:descuentos?|ofertas?|rebajas?|promo\w*|remates?|ventas?|vendo|servicios?|tecnic[oa]s?|repar\w+|arregl\w+|soportes?|racks?|muebles?|antenas?|protector(?:es)?|micas?|cables?|control(?:es)?|instala\w*|mantenimiento|partidos?|repuestos?|accesorios?|barras?|cajas?|bases?|sale|deals?|discounts?|repairs?|mounts?|stands?|brackets?|% off)\b[^.;]{0,40}$/;
const AT_ITS_PIECE_RE = new RegExp(`(?:${PIECES.map(({ re }) => re.source).join('|')})(?: (?:boards?|digital(?:es)?|vertical(?:es)?|horizontal(?:es)?|animad[oa]|en|formato|version|full hd|4k|1080p))* $`);
const isSeenOnATv = (value) => [...value.matchAll(ON_A_TV_RE)].some(({ index, 0: said }) => {
  const before = justBefore(value, index);
  if (/^ (?:del|de(?: la| el| mi| nuestr[ao])|en (?:el|la|mi)|(?:in|at|of) (?:the|my)) (?!tu\b|su\b)/.test(value.slice(index + said.length))) return true; // «… para la tele del restaurante»
  if (SELLS_SCREENS_RE.test(before) || (/^(?:para|pa|for) (?:pantallas|televisores|tvs|screens)$/.test(said) && !/\bmenus?\b/.test(before) && !/^ ?(?:$|[,.;]|(?:led|gigantes?|digital(?:es)?|publicitari[oa]s?|de (?:cine|tv|led))\b)/.test(value.slice(index + said.length)))) return false;
  return /^para proyectar|^\w+ (?:la|el|las|los|mi|una?|the|my|our|a) /.test(said) || /\bmenus?\b/.test(before) || AT_ITS_PIECE_RE.test(before);
});

const ON_A_COMPUTER_RE = new RegExp(`\\bpara (?:(?:la|el|mi) )?${DESKTOP}\\b`); // «un calendario full hd para la computadora»

// ── What they want it to be, and not what it is ───────────────────────────

const A_SIZE_SAID = `\\d{1,5}(?:[.,]\\d+)? ?(?:x|:|por|by) ?\\d{1,5}(?:[.,]\\d+)?(?: ?(?:${UNITS})\\b)?`;
const ANY_NETWORK = PLATFORMS.map(({ re }) => re.source).join('|');
const ITS_PAGE = '(?:pagina|perfil|cuenta|muro|fan ?page|page|account) (?:del?|en|on|of)';
const A_FORM = `(?:(?:vertical|horizontal|cuadrad[oa]|square|portrait|landscape|apaisad[oa]|a[0-7]|carta|oficio|feed|reels?|estados?|status|slides?|${LISTED})\\b(?: (?:de|para|for|on|en) (?:(?:mi|el|la|my) )?(?:${ANY_NETWORK}))?|${A_SIZE_SAID}|${ANY_NETWORK})`;
const NAMES_A_FORM_RE = new RegExp(`\\b${A_FORM}`);
const ITS = '(?:(?:el|la|l[ao]s|una?|mis?|the|an?|my|tan|muy|mas|en|in|como|as|de|para|pa|for|formato|tamano|modo|version|medidas?|size|format) ){0,5}';
const AND_THEN = '(?= ?(?:$|[,.;!)])| (?:sino|si no|mejor|but|pero|y|e|and|ni|nor|ahora|now|es|is|it|para|en|solo|l[ao]s?|haz\\w*|hac\\w*|quier\\w*|necesit\\w*|i|make|pon\\w*|pas\\w*|conviert\\w*|cambi\\w*|por favor|porfa\\w*|please|gracias)\\b)';
const INSTEAD_OF_RE = new RegExp(`\\b(?:en vez|en lugar|instead|rather) (?:de|of|than) ${ITS}${A_FORM}`, 'g');
const REFUSED_FORM_RE = new RegExp(`(^|[ ,.;])(?:ya )?(?:no|not|ni|nor|don['’]?t|do not)( (?:(?:l[ao]s?|me|lo|se) )?(?:quier\\w*|queria|necesit\\w*|busc\\w*|hagas?|pong\\w*|dej\\w*|es|era|sea|fuera|pid\\w*|pedi\\w*|want|need)(?: (?:que|sea|este|quede|it|to|be)){0,3})? ${ITS}${A_FORM}${AND_THEN}`, 'g');
const THAT_ONE_NO_RE = new RegExp(`(^|[ ,.;])(?:el|la|una?|en|para|de|the) ${ITS}${A_FORM} no(?=[,.;]|$)|(^|[ ,.;])${A_FORM} no(?=[,.;]|$)`, 'g');
/** «un flyer horizontal, no vertical», «hazlo en vez de historia un post», «la portada no, el post»: without the form that they do not want. */
function withoutRefused(value) {
  if (!/\b(?:no|not|don['’]?t|ni|nor|en vez|en lugar|instead|rather)\b/.test(value)) return value;
  // «no vertical» may be «no, vertical»: it is refused beside the one that they want.
  const unlessAlone = (keep) => (said, before = '', ...rest) => {
    const [at, all] = rest.slice(-2);
    return keep(rest) || NAMES_A_FORM_RE.test(`${all.slice(0, at)} ${all.slice(at + said.length)}`) ? before || ' ' : said;
  };
  return value.replace(INSTEAD_OF_RE, ' ').replace(REFUSED_FORM_RE, unlessAlone(([verb]) => Boolean(verb))).replace(THAT_ONE_NO_RE, unlessAlone(() => false)).replace(/ +/g, ' ').trim();
}

const HOW_IT_IS_RE = new RegExp(`(^|[,.;(] ?|\\b(?:y|and|pero|but|porque|que|oye|hey) )(?:(?:ya|aun|todavia|sigue|still|asi|hola) ){0,2}(?:(?:la|el|est[ae]|es[ae]|the|this|that|it|mi|my) (?:imagen|foto|diseno|flyer|post|image|photo|picture|design|one) )?(?:(?:me|te|se|la|lo|las|los|it|you|i) ){0,3}`
  + `(?:(?:esta|estan|salio|salieron|sale|quedo|hiciste|hizo|diste|dio|mandaste|pasaste|pusiste|dejaste|entregaste|generaste|creaste|tengo|tenia|vino|viene|came(?: out)?|was|made|gave|sent|got|have|encant\\w+|gust\\w+|love|like|liked)(?: (?:it|me|us|out|muy|bien|solo|the|that)){0,2} ${ITS}|(?:es|is|its|it['’]s) (?:(?:una?|an?|muy|solo) ){0,2})${A_FORM}\\b`, 'g');
const FROM_ONE_RE = new RegExp(`\\b(?:de|from) ${ITS}${A_FORM} (?=(?:a|al|to|into|hacia) ${ITS}${A_FORM})`, 'g');
const A_DESIGN = `(?:imagen|foto|fotografia|diseno|dibujo|arte|image|photo|picture|design|artwork|infografia|credencial|calendario|${LISTED})`;
const TURN_THIS_RE = new RegExp(`\\b(?!(?:cambia(?:me)?|change) (?:la|the) (?:portada|foto de perfil|cover|profile (?:picture|photo)) (?:para|for) )(?:(conviert[ea]s?|convertir|transform[ae]r?|pasa(?:r|s|me)?|cambia(?:r|me)?|adapta(?:r|me)?|vuelve|volver)|turn|convert|change|make|adapt|transform|switch|resize) (?:(?:est[ae]|es[ae]|el|la|mi|this|that|the|my) (?:(?!(?:a|en|al|to|into|in|de|del|of|y|and)\\b)[a-z]+ )?${A_DESIGN}(?: (?:de|para|of|for|con|with) (?:(?:mi|la|el|my|the) )?[a-z]+){0,2}|esto|eso|this|that) (?=(?:a|al|en|como|para|to|into|in|as|for) ${ITS}${A_FORM})`, 'g');
// «haz este post en historia», and neither «quiero esta foto para mi menú», which goes in it, nor «haz este flyer en vertical», which is that flyer.
const THIS_AS_RE = new RegExp(`\\b(?:haz(?:me)?|haceme|dame|quiero|necesito|(make|give me|i (?:want|need))) (?:est[ae]|es[ae]|this|that) (?!fotos? de perfil\\b)${A_DESIGN} (?=(?:en|a|como|in|as|to) ${ITS}(?!(?:vertical|horizontal|cuadrad[oa]|square|portrait|landscape|apaisad[oa])\\b)${A_FORM})`, 'g');
// «adapta este flyer a mi página de Facebook». A banner for the page is its cover.
const TO_THEIR_PAGE_RE = new RegExp(`\\b(?:adapta(?:r|me)?|ajusta(?:r|me)?|pasa(?:r|me)?|conviert[ea]|(adapt|convert|resize)) (?:est[ae]|es[ae]|el|la|mi|this|that|the|my) (?!(?:banner|portada|cabecera|encabezado|cover|foto de perfil)\\b)${A_DESIGN} (?=(?:al?|para|to|for) (?:(?:mi|la|el|my|the) )?${ITS_PAGE} (?:${ANY_NETWORK}))`, 'g');
const FORMAT_TO_RE = new RegExp(`\\b(formato|tamano|size|format|orientacion|medidas?)(?: (?:actual|current))? (?:a|to|por|en) (?=${ITS}${A_FORM})`, 'g');
// «ahora hazme el banner», «hazme la tarjeta con el mismo diseño»: another piece, and not «el banner en rojo». «Dame el afiche» is the one that they have.
const ITS_PIECE = `(?:el|la|los|las|the) (?=${LISTED}(?: de (?:presentacion|visita|perfil|cumpleanos|${ANY_NETWORK}))?`;
const TO_MATCH = '(?: (?:con|de|en|with|in|from) (?:el |la |los |las |the )?(?:mism[oa]s?|same|est[ae] (?:mism[oa] )?(?:diseno|estilo))| (?:tambien|a juego|to match|also|too|que (?:combine|haga juego|vaya con)))\\b';
const NEXT = '(?:ahora|now|tambien|also|ademas|luego|next|faltan?|sigue)';
const MAKES = '(?:haz(?:me)?|haceme|crea(?:me)?|genera(?:me)?|disena(?:me)?|make(?: me)?|create|design)';
const WANTS = '(?:dame|necesito|quiero|give me|i need|i want)';
const THE_NEXT_ONE_RE = new RegExp(`\\b((?:${NEXT} )?${MAKES}|${NEXT}(?: (?:falta|do|necesito|quiero|i need|i want))?) ${ITS_PIECE}(?: ?(?:$|[,.;!])|${TO_MATCH}| para | for ))|\\b((?:${NEXT} )?${WANTS}) ${ITS_PIECE}${TO_MATCH})`, 'g');
// «la quiero de portada a mi Facebook»: where it goes, and not what it was.
const WANTED_FOR_RE = new RegExp(`\\b(?:quier|necesit|ocup|dese|prefier|pon|us|sirv|serv|sea|quede|vaya|valga)\\w* (?:de|como) (?:portada|perfil|foto de perfil|historia|estado) (?=(?:al?|en) (?:(?:mi|el|la|nuestr[oa]) )?(?:pagina de |perfil de )?(?:${ANY_NETWORK}))`);
// «con este diseño hazme una tarjeta», «a partir de esto, crea un banner»: the picture that there is comes first.
const FROM_THIS_RE = new RegExp(`^(?:(?:ahora|tambien|now|also|y|and|oye|hola) )*(?:con|usando|usa|use|using|with|from|en base a|basad[oa] en|a partir de|partiendo de) (?:(?:est[ae]|es[ae]|el|la|mi|this|that|the|my)(?: mism[oa])? ${A_DESIGN}|esto|eso|this|that|it),? (?=(?:y |and )?(?:haz|hac|crea|genera|disen|arma|prepara|dame|quiero|necesito|make|create|design|give|i (?:want|need)))`);
// «del post hazme una historia», and not «del flyer quiero 2 fotos más grandes»
const MADE_OF_IT_RE = new RegExp(`^(?:(?:ahora|tambien|now|also|y|and|oye|hola) )*(?:del|de (?:est[ae]|es[ae]|la|mi)) ${A_DESIGN},? (?=(?:haz|hac|crea|genera|saca|dame)\\w* (?:una?|otr[oa]) ${A_FORM})`);
// «puedes pasarla a historia», «que la pases a A4», «me la conviertes en post»
const PASSES_IT_RE = /\b(?:(?:pasar|convertir|cambiar|transformar)l[ao]|l[ao] (?:pas|cambi|adapt|transform)(?:es|as|e)|l[ao] conviert(?:as|es|a))(?= (?:al?|en|como|para)\b)/g;
// A long pattern is prepared the first time that it is used: only when a word that it needs is there.
const replaceIf = (value, needs, re, by) => (needs.test(value) ? value.replace(re, by) : value);
const SAYS_HOW_IT_IS_RE = /\b(?:estan?|salio|salieron|sale|quedo|hiciste|hizo|diste|dio|mandaste|pasaste|pusiste|dejaste|entregaste|generaste|creaste|tengo|tenia|vino|viene|came|was|made|gave|sent|got|have|encant\w+|gust\w+|love|liked?|es|is|its|it['’]s)\b/;
/** A change of `value`: «está vertical y la quiero horizontal», «de post a historia», «convierte este flyer en historia» say what it has to be. */
function asItShouldBe(value) {
  const isTold = (said, before, at, all) => (NAMES_A_FORM_RE.test(`${all.slice(0, at)} ${all.slice(at + said.length)}`) ? before || ' ' : said);
  const passed = value.replace(PASSES_IT_RE, 'pasala');
  const made = replaceIf(replaceIf(passed, /\b(?:con|usando|usa|use|using|with|from|en base a|basad[oa] en|a partir de|partiendo de) /, FROM_THIS_RE, ''), /\b(?:haz|hac|crea|genera|saca|dame)\w* (?:una?|otr[oa]) /, MADE_OF_IT_RE, '');
  const now = replaceIf(made, SAYS_HOW_IT_IS_RE, HOW_IT_IS_RE, isTold);
  // «la quiero de post a historia» has no verb that changes it.
  const changed = !(/\b(?:de|from) /.test(now) && / (?:al?|to|into|hacia) /.test(now)) || WANTED_FOR_RE.test(now) ? now : now.replace(FROM_ONE_RE, (said, at, all) => (!at ? 'conviertela ' : /\b(?:quiero|necesito|prefiero|ocupo) $/.test(all.slice(0, at)) ? 'pasarla ' : ''));
  return replaceIf(changed, /\b(?:conviert|convert|transform|pasa|cambia|adapt|vuelve|volver|turn|change|make|switch|resize)/, TURN_THIS_RE, (said, inSpanish) => (inSpanish ? 'conviertela ' : 'make it ')).replace(THIS_AS_RE, (said, inEnglish) => (inEnglish ? 'make it ' : 'conviertela ')).replace(TO_THEIR_PAGE_RE, (said, inEnglish) => (inEnglish ? 'make it ' : 'adaptala ')).replace(FORMAT_TO_RE, '$1 ')
    .replace(THE_NEXT_ONE_RE, (said, order, gives) => `${order || gives} ${/ las? $/.test(said) ? 'una' : 'un'} `).replace(/ +/g, ' ').trim();
}

// ── What a change is about ────────────────────────────────────────────────

// A change has two kinds of clauses. What to put, take away or write says nothing of the canvas, however many pieces, networks and figures it names:
// «ponle que hacemos tarjetas, volantes y lonas», «agrega las medidas de la mesa», «ponle 2x1». The other ones say its new shape: «y hazla para historia».
const LEADS = '(?:(?:y|e|and|pero|but|mejor|better|ahora|tambien|ademas|por favor|porfa|porfavor|please|oye|ok|ya|si|solo|luego|despues|entonces|then|also|now|just) )*';
const WISHES = '(?:(?:(?:le|les|me|nos|se) )?(?:quiero|quisiera|necesito|gustaria|podrias|puedes|puede|pudieras|can you|could you|i (?:want|need)(?: you)? to|hay que|falta que) )*';
const PUTS_RE = new RegExp(`^${LEADS}${WISHES}(?:que )?(?:(?:le|les|me|nos|se le) )?(?:(?:pon|agreg|anad|escrib|coloc|insert|inclu|encierr|encerr|enmarc|rode|quit|borr|elimin|cambi|reemplaz|sustitu|corrig|corrij|arregl|aument|reduc|ajust)(?!\\w*l[ao]s?\\b)\\w*`
  + '|sac(?:a|ar|ale|arle)|falta\\w*|dig[ao]n?|tengan?|lleven?|haz(?:le|les)|hagas? que|dale|make it say|add|put(?! it\\b)|write|insert|remove|delete|erase|change(?! it\\b)|replace|say|include)\\b');
const A_SHAPE = `(?:vertical|horizontal|cuadrad[oa]s?|square|portrait|landscape|apaisad[oa]|a[0-7]\\b|carta\\b|oficio\\b|\\d{1,5}(?:[.,]\\d+)? ?[x:] ?\\d|[48]k\\b|(?:full )?hd\\b|${PLACES.map(([, re]) => re.source).join('|')}|${PLATFORMS.map(({ re }) => re.source).join('|')}|redes\\b)`;
const TO_A_SHAPE = `(?:para|a|en|como|for|to|into|in|as) (?:(?:el|la|un|una|mis?|the|my|an?|formato|tamano|hoja|modo|version|medidas?|size|format)(?: de)? )*${A_SHAPE}`;
// The design that there is: «el flyer», «esta foto», «la misma imagen».
const THE_ONE = '(?:el|la|est[ae]|es[ae]|the|this|my|mi) (?:(?:mism[oa]|same) )?';
const ITS_NOUN = '(?:imagen|foto|fotografia|diseno|dibujo|flyer|volante|afiche|poster|cartel|letrero|banner|portada|publicacion|post|tarjeta|invitacion|menu|diploma|infografia|image|photo|picture|design|card|cover)';
// «en A4», «de 20x30 cm», «para mi celular», «para imprimir en A4»
const ITS_NEW_SHAPE = `(?:${TO_A_SHAPE}|de (?:\\d{2,4} ?x ?\\d{2,4}|\\d+(?:[.,]\\d+)? ?x ?\\d+(?:[.,]\\d+)? ?(?:${UNITS}))\\b|(?:para|for) ${OWN}(?:pantalla (?:de|del) (?:(?:mi|el) )?)?(?:${PHONE}|${DESKTOP})\\b|para imprimir (?:en|a) (?:(?:tamano|hoja|una|un) )*${A_SHAPE})`;
const IN_ITS_PLACE = '(?:arriba|abajo|al? (?:centro|lado|costado|fondo|la (?:derecha|izquierda))|en (?:el (?:centro|medio|fondo|lado)|la (?:esquina|parte))|(?:on|at|in) the (?:top|bottom|center|middle|corner|left|right))';
const A_PLACE_OF_ITS_OWN = `(?:para|pa|for) (?:(?:el|la|mi|mis|my|the) )?(?:pagina de |canal de |historias? de )?(?:${ANY_NETWORK}|\\b(?:web|pagina|blog|tienda (?:online|virtual|en linea))\\b)`;
const GOES_THERE_RE = new RegExp(`^ ?${A_PLACE_OF_ITS_OWN}`); // «agrega un banner horizontal para mi web» is another one
// «cambia a historia», «ponle formato vertical», «pon la foto en cuadrado», «agrega también una historia», «y un banner para Facebook»: that is its shape, or one more picture.
const PUTS_A_SHAPE = [ // apart: one pattern with all of them takes three times as long to prepare
  TO_A_SHAPE,
  `(?:(?:el|la|un|una|otr[oa]|the|an?) )?(?:formato|tamano|orientacion|proporcion|version|resolucion|size|format)\\b(?! (?:de|del|of) (?:l[ao]s?|el|mis?|the|my|texto|letras?|fuente|titulo|logo)\\b)`,
  `(?:(?:las|los) )?(?:medidas|tamanos|formatos|sizes) (?:de|para|for|of) ${A_SHAPE}`,
  `(?:${THE_ONE})?(?:${ITS_NOUN}|logo(?! (?:de \\d|(?:en|in) (?:el|un|the|a) (?:cuadrado|square)\\b|.{0,30}\\b${IN_ITS_PLACE}\\b))) (?:(?:mas|muy|toda|completa|pero|but) )?${ITS_NEW_SHAPE}`,
  `(?:(?:el|la) )?(?:forma|shape) (?:a|por|to) (?:(?:una?|mas) )?${A_SHAPE}`,
  `(?:a|por|to|into) (?:(?:una?|an?) )?${ITS_NOUN} (?:(?:en|mas) )?${A_SHAPE}`,
  `(?:(?:${THE_ONE}|mis |l[ao]s |amb[ao]s |both |the |these |my ))?(?:(?:dos|tres|cuatro|cinco|\\d{1,2}|two|three|four) )?(?:${ITS_NOUN}|imagenes|fotos|images|photos|pictures|logos?) (?:(?:en|in|into|on|onto) (?:una?|an?|one) (?:(?:sol[ao]|mism[ao]|unic[ao]|single) )?(?:(?:${ITS_NOUN}|lienzo|fondo|hoja|collage|canvas|background)(?: (?:blanc[ao]|negr[ao]))? (?:en )?(?:vertical|horizontal|cuadrad[ao]|rectangular|apaisad[ao])|(?:vertical|horizontal|square|portrait|landscape) (?:${ITS_NOUN}|canvas|background|collage)))\\b`,
  `${THE_ONE}${ITS_NOUN} (?:(?:mas|muy|toda|pero|but) )*(?:vertical|horizontal|cuadrad[oa]|rectangular|apaisad[oa]|panoramic[oa]|square|portrait|landscape)\\b(?! (?:a(?:l| la| un)|en|arriba|abajo|encima|debajo|atras|detras|junto|on|at|to|behind|next)\\b)`,
  '(?:\\d{1,2} ?: ?\\d{1,2}|\\d{2,4} ?x ?\\d{2,4}(?: ?(?:cm|mm|px))?)(?: (?:por favor|porfa\\w*|please))? ?$',
  `(?:tambien |also )?(?:una?|otr[oa]|an?|another) (?:banner|logo|cartel|sticker|tarjeta|menu)(?: \\w+)? ${A_PLACE_OF_ITS_OWN}`,
  `(?:tambien |also )?(?:una?|otr[oa]|an?|another) (?:historia|story|post|publicacion|flyer|volante|version|portada|cover|foto de perfil|reel|afiche|poster|miniatura|invitacion|diploma|folleto)\\b`,
].map((shape) => new RegExp(`^ ?(?:${shape})`));
const putsAShape = (said) => PUTS_A_SHAPE.some((re) => re.test(said));
const SHAPES_IT_RE = new RegExp(`^${LEADS}(?:(?:hacer|dejar|pasar|poner|volver|convertir|cambiar)(?:l[ao]s?)? (?:(?:mas|muy|al?|en|como|todo|formato|tamano) )*${A_SHAPE}|h?a[csz]l[ao]s?\\b|${WISHES}(?:(?:me|te|nos) )?(?:(?:haz|hac|hag|pas|convert|conviert|transform|adapt|pon|dej|vuelv|acomod|ajust|recort|agrand|redimension|gir|rot|cambi|mand|envi|da|entreg|saca)\\w*l[ao]s?\\b|hazme|haceme|dame|creame|genera(?:me)?|crea|make|turn|convert|resize|crop|give me)`
  + `|(?:me )?(?:la|lo|las|los) (?:quier|necesit|ocup|prefier|dese|pas|conviert|adapt|cambi|vuelv|hac|hag|pon|dej)\\w*|(?:quiero|necesito|ocupo|quisiera|i (?:need|want))\\b|que (?:sea|quede|este|vaya|salga)\\b|${TO_A_SHAPE}|(?:formato|tamano|modo|version|orientacion|size|format)\\b`
  + '|(?:una?|otr[oa]|one|another|an?) (?:(?:mas|version|copia) )?(?:para|en|for|in|vertical|horizontal|cuadrad[oa]|historia|story|post|publicacion|flyer|volante|version|portada|cover|foto de perfil|reel|afiche|poster|miniatura|invitacion|diploma|folleto)\\b'
  + `|(?:una?|otr[oa]|an?|another) (?:banner|logo|cartel|sticker|tarjeta|menu)(?: \\w+)? ${A_PLACE_OF_ITS_OWN})`);
const ENDS_IN_THE_DESIGN_RE = new RegExp(`(?:^| )(?:mism[oa] |same )?${A_DESIGN} ?$`);
const ONLY_A_SHAPE_RE = /^(?:vertical|horizontal|cuadrad[oa]|square|portrait|landscape|\d{1,2} ?: ?\d{1,2}|(?:(?:de|a|en|at|in) )?\d{3,5} ?x ?\d{3,5}(?: ?(?:px|pix\w*))?) ?$/;
// «ponle fondo blanco 1000x1000», «quita el fondo 1080x1080 para mercado libre»: the pixels of the picture, unless they are written on it.
const IN_PIXELS_RE = /( \d{3,5} ?x ?\d{3,5}(?: ?(?:px|pix\w*))?(?: (?:para|pa|for) .*)?)$/;
const WRITTEN_PIXELS_RE = /\b(?:textos?|letras?|titulo|frase|numeros?|codigo|medidas|modelo|monitor|resolucion de|dig[ao]n?|dice|mide|escrib\w*|says?|text|write)\b/;
// «ponle fondo blanco 1:1», «ponle un fondo azul cuadrado»
const ON_A_BACKGROUND_RE = /\b(?:fondo|background)(?: [a-z]+){0,3}( (?:(?:formato|en|in|a) )*(?:\d{1,2} ?: ?\d{1,2}|vertical|horizontal|cuadrad[ao]|square))$/;
// «agrega mi nombre para Facebook» may say where the picture goes; «ponle que hacemos volantes para Facebook» and «agrega mis servicios: logos, flyers» do not.
const TO_USE_IT = '(?:para|for|to) (?:(?:mandar|llevar)(?:l[ao]s?)? a )?(?:usar|imprimir|publicar|subir|poner|colgar|mandar|enviar|compartir|colocar|postear|use|print|post|upload|put|send|share)(?:l[ao]s?)?(?: (?:it|this))?';
const ENDS_IN_A_SHAPE_RE = new RegExp(`^.*( (?:para que (?:quede|sea|salga|este|se vea|entre|quepa)|que (?:quede|salga)|que (?:entre|quepa) en|so (?:that )?(?:i|we) can use (?:it|this)|${TO_USE_IT}|para|for|en formato|en tamano|(?:a|de|en|at|to|in)(?= \\d{3,5} ?x ?\\d{3,5}\\b)|en(?= foto (?:de |tamano |tipo )?(?:carnet|pasaporte|visa)\\b)|en una(?: sola)? (?:hoja|pagina|plana|lamina)(?: tamano)?|en(?= \\d{1,2} ?: ?\\d{1,2}\\b)|formato|tamano)(?: (?:en|de|como|mas|as|on|in|el|la|un|una|mis?|the|my|an?|formato|${ITS_NOUN}|${ITS_PAGE}))* (?:${A_SHAPE}|(?:(?:${PHONE}|${DESKTOP}) )?${WALLPAPER}|foto (?:de |tamano |tipo )?(?:carnet|pasaporte|visa|dni)\\b).*)$`);
// «cambia el fondo a blanco para un afiche», «pon mi foto tamaño carnet», and not «agrega espacio para tarjetas» nor «pon la foto para el flyer»
const TO_BE_ONE = '(?:flyers?|flayers?|volantes?|afiches?|posters?|carteles|cartel|banners?|tarjetas?|business cards?|postal(?:es)?|folletos?|tripticos?|invitacion(?:es)?|diplomas?|letreros?|lonas?|gigantografias?|vallas?|pendon(?:es)?|roll ?ups?|diapositivas?|slides?|etiquetas?|credencial(?:es)?|carnets?|pasaportes?|visa|portadas?|miniaturas?)';
const ENDS_AS_A_PIECE_RE = new RegExp(`^(.*)( (?:para que (?:sea|quede)|${TO_USE_IT} (?:en|como|as|on|in|de|por)|para|for|como|as|en formato|en tamano|formato|tamano)(?: (?:una?|an?|formato|tamano|hoja))* ${TO_BE_ONE}\\b.*)$`);
const HOLDS_THEM_RE = /\b(?:espacios?|lugar|huecos?|sitio|room|space|marcos?|sobres?|servicios?|precios?|disenos)$/;
// «quita el texto para mi celular»
const FOR_THEIR_PHONE_RE = new RegExp(`^ ?(?!pon|agreg|anad|coloc|insert|inclu|add|put)[^ ].*( (?:para|for) (?:(?:mi|el|un|my|the|an?) )?(?:${PHONE}|${DESKTOP})) ?$`);
// «ponme en la playa en vertical» is the picture, and «ponle el título en vertical» is not.
const AND_SO_IT_IS_RE = / (?:en|in) (?:(?:formato|modo|version|orientacion) )?(?:vertical|horizontal|cuadrad[oa]|apaisad[oa]|panoramic[oa]|retrato|portrait|landscape|square)(?: (?:mode|format|version|orientation))?$/;
const WRITES_RE = /\bdig[ao]n?\b|\bsay\b|\bescrib|\bwrite\b|\bservicios?\b|\bservices?\b|\blista\b|:(?!\d)|\bque (?:tambien |ya )?(?:\w+mos|hay|hag[oa]|vend[oea]|tengo|se|est\w+)\b/;
// «arregla la portada de Facebook», «ajústame el post de Instagram», «agrega la historia de Instagram»: the picture is that one, or one more is wanted.
// «Quita la foto de perfil de Instagram», «ponle la foto de perfil de Instagram»: something in it.
const PIECE_OF_A_NETWORK = '(?:portadas?|foto de perfil|perfil|historias?|estados?|miniaturas?|banners?|cabeceras?|encabezados?|posts?|publicacion|covers?|story|stories|thumbnails?|profile (?:picture|photo|pic))';
const THE_ONE_OF_A_NETWORK_RE = new RegExp(`^ (?:el|la|the|mi|my) (?:${PIECE_OF_A_NETWORK} (?:del?|para|for|of|on) (?:(?:mi|el|la|my) )?(?:(?:pagina|canal|perfil|estado) de )?(?:${ANY_NETWORK})|(?:${ANY_NETWORK}) ${PIECE_OF_A_NETWORK})\\b`);
const IS_IN_THE_PICTURE_RE = /(?:^|\s)(?:le|les) \w+$|(?:le|les)$|\b(?:quit|borr|elimin|sac|remove|delete|erase)\w*$/;
// «cambia las medidas a 90x50», «pon la medida 60x40», and not «agrega las medidas 90x50» nor «cambia las medidas de la mesa a 90x50»
const SETS_ITS_SIZE_RE = new RegExp(`\\b(?:(?:cambi|ajust|corrig|change)\\w* (?:el|la|los|las|sus?|the)|pon (?:la|el)) (?:medidas?|dimension(?:es|s)?|tamanos?|sizes?)(?: (?:del?|of) (?:la |el |the )?${A_DESIGN})?:? (?:(?:a|en|por|de|to) )?${A_SIZE_SAID}`);
// «ajusta el diseño para un flyer», «ajusta mi foto a tamaño carnet», and not «agrega la foto para el flyer»
const FITS_A_PIECE_RE = new RegExp(`^${LEADS}${WISHES}(?:ajust|adapt|acomod|arregl|prepar|cambi|pon|modific|adjust|resize|fit|format|change)\\w* (?:${THE_ONE})(?:${ITS_NOUN}|logo|texto) (?:para|a|como|for|to|into|as) (?:(?:el|la|un|una|unas|unos|mis?|the|an?|my|tamano|formato|foto|hacer|usar|imprimir) )*(?:${LISTED}|lonas?|pendon(?:es)?|roll ?up|gigantografias?|vallas?|${WALLPAPER}|carnet|pasaporte|visa)\\b`);
// «me falta el cuadrado», «agrega una vertical»: one more of it.
const ONE_MORE_SHAPE_RE = /\b(?:agreg|anad|falta|add)\w*(?: (?:tambien|also))? (?:(?:una|otra|la)(?: version)? (?:vertical|horizontal|cuadrada)|(?:uno|otro|el) (?:vertical|horizontal|cuadrado)|(?:the|an?) (?:square|portrait|landscape) (?:version|post|one|image))(?= ?$| (?:para|pa|for|tambien|too|also)\b)/;
// «que la puerta sea más ancha», «que el botón sea cuadrado», «pon la botella en vertical»: the shape of that thing. «Que la foto sea vertical» and «ponme en la playa en vertical» are of the picture.
const OF_THE_CANVAS = `(?:(?:mism[oa]|nuev[oa]) )?(?:${ITS_NOUN}|${LISTED}|logotipo|ilustracion|retrato|pintura|cuadro|arte|caricatura|fondo|collage|mapa|plano|caratula|etiqueta|calendario|lona|gigantografia|valla|pendon|pancarta|captura|paisaje|estado|reel|render|version|orientacion|forma|medidas?|tamano|proporcion|formato|hoja|pagina|lamina|composicion|vista|toma|escena|cosa)`;
const SHAPE_OF_A_THING_RE = new RegExp(`^${LEADS}(?:(?:quiero|necesito|quisiera|me gustaria) )?que (?:el|la|l[ao]s|mis?|sus?) (?!${OF_THE_CANVAS}\\b)(?!(?:quier|necesit|pong|hag|dej|pas|conviert|cambi)\\w*\\b)[a-z]+(?: (?:de|del) (?:(?:la|el|l[ao]s|mis?) )?[a-z]+)? (?:sean?|esten?|queden?|se vean?|salgan?)\\b`);
const A_THING_STANDS_RE = new RegExp(`(?:^|(\\S+) )(?:el|la|l[ao]s|mis?|the|my) (?!${OF_THE_CANVAS}\\b)[a-z]+(?: (?:de|del|of) (?:(?:la|el|mi|the|my) )?[a-z]+)? (?:en|in) (?:vertical|horizontal|cuadrado|landscape|portrait|square) ?$`);
const WHERE_IT_IS_RE = /^(?:en|in|on|at|sobre|por|de|del|a|hacia|frente|ante|desde|con|with|by|near|cerca)$/;
const standsInIt = (part) => { const found = A_THING_STANDS_RE.exec(part); return Boolean(found) && !WHERE_IT_IS_RE.test(found[1] || ''); };
// Also dictated, with nothing between them: «cambia el fondo a azul hazla vertical»
const APART_RE = new RegExp(`((?:, |;|\\.(?= |$)) ?(?:(?:y|e|and|pero|but) )?| (?:y|e|i(?= (?:pon|haz|pas|dej|agreg|quit|cambi|sac|que|en|l[ao]|el|un|con|mi)\\w*\\b)|and|pero|but) | (?=(?:h?a[csz]|hac[eé]|pon|pas[ae]|dej[ae]|conviert[ea]|vuelv[ea])(?:me)?l[ao]s? (?:(?:en|a|para|como|mas|formato|tamano|una?|mi) )*${A_SHAPE})| (?=make it (?:a |an )?${A_SHAPE}))`);
/** The words of a change without what it puts, takes away or writes. */
function withoutAdded(value) {
  let [adds, writes] = [false, false];
  const parts = value.split(APART_RE);
  return parts.map((part, at) => {
    if (at % 2) { if (/[.;]/.test(part)) adds = false; return part; }
    const [puts] = PUTS_RE.exec(part) || [];
    if (SHAPE_OF_A_THING_RE.test(part)) { adds = true; return EACH; }
    if (puts !== undefined) adds = !(putsAShape(part.slice(puts.length)) || SETS_ITS_SIZE_RE.test(part) || ONE_MORE_SHAPE_RE.test(part) || FITS_A_PIECE_RE.test(part) || (THE_ONE_OF_A_NETWORK_RE.test(part.slice(puts.length)) && !IS_IN_THE_PICTURE_RE.test(puts))) || (/^ an? (?:square|portrait|landscape)\b(?! (?:format|version|size|canvas))/.test(part.slice(puts.length)) && !ONE_MORE_SHAPE_RE.test(part));
    else if (adds && (SHAPES_IT_RE.test(part) || (ONLY_A_SHAPE_RE.test(part) && (parts[at - 1]?.startsWith(',') || (/pero|but/.test(parts[at - 1]) && ENDS_IN_THE_DESIGN_RE.test(parts[at - 2])))))) adds = false;
    if (!adds || !part) return part;
    writes = puts === undefined ? writes : WRITES_RE.test(part);
    const [, before, asAPiece] = ENDS_AS_A_PIECE_RE.exec(part) || [];
    const inPixels = !WRITTEN_PIXELS_RE.test(part) && IN_PIXELS_RE.exec(part)?.[1];
    const its = inPixels || (!writes && (ON_A_BACKGROUND_RE.exec(part)?.[1] || ENDS_IN_A_SHAPE_RE.exec(part)?.[1] || (asAPiece && !HOLDS_THEM_RE.test(before) && asAPiece) || FOR_THEIR_PHONE_RE.exec(part)?.[1] || (AND_SO_IT_IS_RE.test(part) && !standsInIt(part) && spokenShape(part, true) && AND_SO_IT_IS_RE.exec(part)[0]))) || '';
    return `${EACH}${PRICED_RE.test(its) ? '' : its}`; // «ponle cuaderno tamaño carta a $45»
  }).join('');
}
const changeOf = (value) => withoutAdded(asItShouldBe(value));
/** On one line, and each line a clause of its own: «cambia el fondo a azul⏎hazla vertical». */
const inClauses = (text) => plain(String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean).join(', '));
/** What a message says of the picture that changes, with no word of what goes in it: «agrega:⏎- logos⏎- flyers». */
const changeIn = (message) => {
  const text = String(message ?? '');
  const flat = inClauses(text);
  const rest = changeOf(flat);
  return rest === flat ? text : rest;
};

/** @param {{ width: number, height: number }|null} current  the shape of a picture that has to keep it */
// «foto para visa americana», «US passport photo»: two inches by two.
const AMERICAN_PHOTO_RE = /\b(?:visa|pasaporte) (?:(?:de|para) )?(?:(?:los |la )?(?:estados unidos|eeuu|ee ?uu|usa|eua)|american[oa]|estadounidense)\b|\b(?:us|usa|u\.s\.|american) (?:passport|visa)\b|\bgreen card\b/;
const OFFICIAL_SIZE_RE = /\b([2-5](?:[.,]5)?) ?x ?([2-6](?:[.,]5)?)\b(?![.,]\d)/;
function read(text, { editing, current = null }) {
  const value = editing ? changeOf(inClauses(withoutShown(text))) : plain(withoutShown(text));
  if (!value) return null;
  let measures = measured(value);
  const page = sheet(value);
  // «hazla tamaño carta»: a picture that lies down stays so on its sheet.
  const staysLying = Boolean(editing && current && current.width > 1.2 * current.height);
  const orientation = spokenShape(value, editing) || (page && (asksForOneLyingDown(value) || staysLying) ? 'landscape' : null);
  if (measures?.exact && !measures.isEitherWay) return tidy(measures);
  const named = page || onPlatform(value, { editing }) || (() => {
    for (const piece of PIECES) {
      const match = piece.re.exec(value);
      if (!match || (piece.when && !piece.when(value, editing))) continue;
      if (piece.loose ? editing && isAddedOn(value.slice(0, match.index), match[0]) : !isAskedFor(value, match, { editing })) continue;
      const itself = value.slice(match.index, match.index + 160);
      return WHERE_IT_IS_SEEN.find(({ re, format }) => re.test(itself) && !PART_OF_A_NAME_RE.test(itself) && !GOES_ON_RE.test(itself) && !(format === FOR_A_STORY && (OF_A_COUNTRY_RE.test(itself) || itself.search(FOR_A_CLASS_RE) === 0)))?.format || { ...piece.format, ...(piece.redesign ? { redesign: true } : {}) };
    }
    return null;
  })();
  // «instagram post: 11x17 posters»: a post has its own size, and those are what they sell. A size said anywhere is of a piece of paper.
  const isABook = named?.name === 'portada de libro'; // «portada KDP 6x9»
  if (measures?.isEitherWay && !isABook && (named?.exact && !named.dpi ? true : !measures.isBeside && !named?.dpi)) measures = null;
  // «a 4x6 postcard» lies down, as postcards do, and so does the picture that already did.
  if (measures?.isEitherWay) return tidy(turned(measures, spokenShape(value, editing) || ((measures.isOfABook ? false : named ? named.width > named.height : measures.lies) || (staysLying && !named?.redesign) ? 'landscape' : null)));
  const official = named?.name === 'foto carnet' && OFFICIAL_SIZE_RE.exec(value);
  if (official) { // «foto carnet 4x4», «3.5 x 4.5 para pasaporte», in centimetres; «2x2 passport photo», in inches
    const unit = /^2 ?x ?2$/.test(official[0]) ? 2.54 : 1;
    return officialPhoto(number(official[1]) * unit, number(official[2]) * unit, named.note);
  }
  if (named?.name === 'foto carnet' && AMERICAN_PHOTO_RE.test(value)) return officialPhoto(5.08, 5.08, named.note);
  if (measures) return enlarged({ ...tidy(measures), name: named?.name || '' }, value);
  const isShown = named?.dpi && !page && (isSeenOnATv(value) || (PIXELS_RE.test(value) && ON_A_COMPUTER_RE.test(value)));
  if (named) return enlarged(tidy(turned(isShown ? { ...px(named.name, 1920, 1080), ...(named.redesign ? { redesign: true } : {}) } : named, orientation)), value);
  const standing = orientation === 'portrait' && SCREEN_RE.test(value) ? [9, 16] : null; // «vertical, en full HD»: a phone's
  const spoken = CINEMA_RE.test(value) ? [21, 9] : standing || (orientation ? SHAPES[orientation] : null);
  if (spoken) return enlarged(shape('', ...spoken), value);
  if (!(RESOLUTION_RE.test(value) || SCREEN_RE.test(value)) || (editing && !current)) return null;
  if (current && !isSeenOnATv(value)) return enlarged(shape('', current.width, current.height), value);
  const lying = enlarged(shape('', ...SHAPES.landscape), value);
  // «un retrato de mi abuela en 4K» says how fine it is, and not its shape: whoever words the picture knows that it stands.
  return editing || isSeenOnATv(value) ? lying : { ...lying, anyShape: true };
}

/**
 * The format of a picture that is made from nothing: «un afiche para mi bodega».
 * @param {string} text
 * @returns {PictureFormat|null}
 */
const readFormat = (text) => read(text, { editing: false });

/**
 * The new format of a picture that already exists: «que sea una miniatura para
 * YouTube». «Ponle un banner atrás» or «el logo más grande» change the scene.
 * @param {string} text
 * @param {{ width: number, height: number }} [current]  its shape, for «en 4K»
 * @returns {PictureFormat|null}
 */
const readNewFormat = (text, current) => read(text, { editing: true, current });

// ── Several formats in one message ────────────────────────────────────────

const MARKS_RE = /(?:^|\s+)[✅✔☑➡▶►👉🔹🔸📌•▪◾◽]\ufe0f?\s*/gu;
const NUMBERS_RE = /(?:^|\s)\d{1,2}[.)](?=\s)/g;
/** «✅ flyer ✅ historia ✅ post», «1) un logo 2) un flyer», all in one line. */
function unmarked(line) {
  const isNumbered = /(?:^|\s)1[.)]\s/.test(line) && /\s2[.)]\s/.test(line);
  const value = isNumbered ? line.replace(NUMBERS_RE, ',') : line;
  const items = (value.match(MARKS_RE) || []).length > 1 ? value.replace(MARKS_RE, ', ') : value;
  return items === line ? line : items.replace(/^,\s*/, '').replace(/([:,;]),/g, '$1');
}

/** «necesito:⏎- un flyer⏎- un post»: each line is one of them. What a flyer has to say also comes in lines, and that is no list of pieces. */
function listed(said) {
  const text = String(said ?? '').split('\n').map(unmarked).join('\n');
  const lines = text.split(/\n+/).map((line) => line.replace(/^\s*(?:[-*•·▪✅✔]+|\d{1,2}[.)])\s*/, '').trim()).filter(Boolean);
  if (lines.length < 2 || lines.length > MOST_FORMATS + 1) return text;
  const isAnOrder = /: ?$/.test(lines[0]) ? ORDERS_THESE_RE.test(plain(lines[0]).replace(/ ?:$/, '')) : !readFormat(lines[0]) && plain(lines[0]).split(/[^a-z]+/).every((word) => !word || OPENING.has(word) || ALSO_OPENING.has(word) || /^(?:lo|siguientes?|estos?|estas?|disenos?|piezas?|cosas?|following|these|things)$/.test(word));
  if (/: ?$/.test(lines[0]) && !isAnOrder) return text; // «un flyer con:⏎un logo⏎una foto»
  const items = isAnOrder ? lines.slice(1) : lines;
  if (!items.every((line) => readFormat(line)?.name && asksOnlyForFormat(line))) return text;
  // «para Instagram⏎un logo»: that logo, for that place.
  if (new Set(items.map((line) => /^(?:para|for|en|in|formato|format|tamano|size|tipo|estilo|modo|version|como)\b/.exec(plain(line))?.[0])).size > 1) return text;
  return items.map((line) => line.replace(/[\s,;.]+$/, '')).join(', ');
}

// «un flyer una historia y un post», «un logo - un post»: dictated, with no commas.
const UNPUNCTUATED_RE = new RegExp(`\\b((?:un|una|an?|\\d) ${LISTED})(?: -)? (?=(?:un|una|an?|otr[oa]) ${LISTED}\\b)`, 'g');
// «necesito historia, post y flyer»: among pieces, a story needs no article. «Necesito historia para mi clase» is something else.
const LISTED_STORY_RE = new RegExp(`\\bhistorias?(?=(?:,| y| e|, y|, e) (?:(?:un|una|mis?|1) )?${LISTED}\\b)`);
// «logo & business card», and not «flyer for Smith & Sons»
const PIECES_JOINED_RE = new RegExp(`\\b(${LISTED}) & (?=(?:(?:an?|my|${PLATFORMS.map(({ re }) => re.source).join('|')}) )?(?:business cards?|${LISTED})\\b)`, 'g');
// «un anuncio en historia y post», «el mismo diseño en post, historia y portada de Facebook»: that one, in each place.
const A_PLACE = '(?:historias?|stor(?:y|ies)|posts?|publicacion|reels?|estados?|feed|portada|cover)';
const IN_SEVERAL_PLACES_RE = new RegExp(`\\b(?:(?:el|la|un|una|mi|este|esta|the|an?|my) )?(?:(?:mism[oa]|same) )?(?:anuncio|diseno|imagen|arte|foto|publicidad|ad|design|image) (en|in|para|for|as)(?: formato)? (?=${A_PLACE}(?:, ?| y | e | and )(?:(?:en|para|in|for) )?${A_PLACE}\\b)`);
function punctuated(value) {
  const at = value.search(LISTED_STORY_RE);
  const before = value.slice(0, Math.max(at, 0)).split(/[^a-z\d]+/).filter(Boolean);
  const isBare = before.length > 0 && before.every((word) => OPENING.has(word) || ALSO_OPENING.has(word)) && !/^(?:una|otra|mis?|la|las|de|en|a|para|como|formato|tamano|modo)$/.test(before[before.length - 1]);
  return (isBare || /: ?$/.test(value.slice(0, Math.max(at, 0))) ? `${value.slice(0, at)}una ${value.slice(at)}` : value).replace(UNPUNCTUATED_RE, '$1, ').replace(PIECES_JOINED_RE, '$1 and ').replace(IN_SEVERAL_PLACES_RE, '$1 ');
}

const MOST_FORMATS = 8;
/** A part of a message is looked at several times: it is read once. */
function remembering(readOne) {
  const read = once(readOne);
  return (part) => {
    const format = read(part);
    return format && { ...format };
  };
}
function once(answer) {
  const known = new Map();
  return (words) => {
    if (!known.has(words)) known.set(words, answer(words));
    return known.get(words);
  };
}
// «en todos los formatos», «en varias medidas», «las medidas de redes». Not «agrega las medidas», «cortinas en todos los tamaños» nor «síguenos en todas las redes».
const EVERY_FORMAT_RE = new RegExp('\\b(?:todos|todas|vari[oa]s|distint[oa]s|diferentes|divers[oa]s)(?: (?:los|las|mis|sus|principales|distint[oa]s|diferentes)){0,3} (?:formatos|tamanos|medidas)\\b(?! de (?:archivo|imagen)\\b)'
  + '|\\b(?:formatos|tamanos|medidas) (?:principales |estandar |necesari[oa]s )?(?:(?:de|para|en|que (?:usan?|piden?)) (?:(?:las|mis|los|cada|todas las) )?(?:redes?|social)|para publicar)\\b'
  + '|\\btodas (?:las |mis )?redes\\b|\\bkit (?:de |para )?(?:mis |las )?redes\\b|\\b(?:all|every) (?:the )?(?:formats?|sizes?|social networks?)\\b');
// «necesito esta promo en todas las medidas»
const THIS_IN_RE = /\b(?:necesit\w+|quier\w+|ocupo|haz(?:me)?|dame|crea(?:me)?|pasa(?:me)?|adapta(?:me)?|pon(?:me)?|manda(?:me)?|i need|i want|make|give me) (?:est[ae]|es[ae]|this|that) [a-z]+(?: [a-z]+)? (?:en|in|a|para) $/;
/** Whether that is about the picture: «hazla en todos los tamaños», and not the sizes of what they sell. */
function wantsEveryFormat(value) {
  const [said] = EVERY_FORMAT_RE.exec(value) || [];
  if (!said) return false;
  const at = value.indexOf(said);
  const before = value.slice(0, at);
  if (/^ (?:available|disponibles?|in stock|en (?:stock|existencia)|welcome|fit)\b/.test(value.slice(at + said.length))) return false; // «all sizes available»
  if (THIS_IN_RE.test(before)) return true;
  if (/redes|networks/.test(said)) return !new RegExp(`(?:${FOLLOW_US}|\\b(?:estamos|busca\\w*|sigue\\w*) (?:en )?) ?$`).test(before);
  if (!/^(?:\S+ )*?(?:tamanos|medidas|sizes?)$/.test(said) || /(?:redes?|social|publicar)$/.test(said)) return true;
  return before.split(/[^a-z\d]+/).every((word) => !word || OPENING.has(word) || ALSO_OPENING.has(word) || FILLER.has(word) || ASKING_RE.test(word)) || (PICTURES_RE.test(before) && !/\b(?!(?:fotos|imagenes|images|photos|pictures|disenos)\b)[a-z]{3,}s(?: (?:de|en|in|of))*(?: [a-z]+)?(?: (?:en|de|in))? $/.test(before));
}
const EVERY_FORMAT = [
  px('publicación', ...POST), px('publicación cuadrada', ...SQUARE), { ...px('historia', ...STORY), note: NOTES.story }, px('horizontal', 1920, 1080),
];

/** The part names its format first: «linkedin de mi cafetería», «una tarjeta para mi empresa». */
function opensWithFormat(part, readOne) {
  const said = part.split(' ');
  for (let end = 1; end <= Math.min(said.length, 8); end += 1) {
    const opening = said.slice(0, end).join(' ');
    if (readOne(opening)) return asksOnlyForFormat(opening) && !PLACED_RE.test(` ${said.slice(end).join(' ')}`);
  }
  return false;
}

const NEXT_PART_RE = /\s*([,;.] (?:(?:y|and) )?(?:tambien|ademas|aparte|also|plus)(?= (?:una?|otr[oa]|an?|another|\d{1,2}) )|,|;|\.(?= (?:y )?(?:tambien|ademas|aparte|also|plus) )|\+|\/(?!\d)|\be\b(?!-)|\by\b(?: (?:tambien|ademas|otr[oa]|(?:aparte|de paso|de una vez|luego|despues|si se puede|si puedes)(?= (?:tambien |hazme |haceme |dame |quiero )?(?:una?|otr[oa]|\d)\b)))?|\band\b(?: (?:also|another))?|\bmas\b(?= (?:una?|\d{1,2}|dos|tres|cuatro|cinco) \w))\s*/;
const PIXELS_RE = new RegExp(`${RESOLUTION_RE.source}|${SCREEN_RE.source}`);
const ONLY_PIXELS_RE = new RegExp(`^(?:(?:en|in|a|con|de|y|todo|la|muy|super|alta|buena|gran|maxima|mejor|calidad|resolucion|definicion|quality|resolution|high|hd|(?:hiper|foto|ultra)?realista|detallad[oa]|nitid[oa]|profesional|por favor|porfa(?:vor)?|please|${PIXELS_RE.source})(?: |$))+$`);
const DESCRIBES_RE = /^(?:con|sin|que|estilo|letras?|tipografia|colou?r(?:es)?|tonos?|fondo|tema|tematica|inspirad[oa]|donde|with|without|colou?rs|background|theme)\b/;
const ANOTHER_SCREEN_RE = new RegExp(`^(?:para |for |de )?(?:(?:mis?|el|la|una?|my|the) )?(?:${PHONE}|${DESKTOP}|tablet|ipad)\\b`);
const FOR_IT_RE = /^(?:un[oa]? )?(?:para|en|de|for|in|on)\b/;
const A_RATIO_ALONE_RE = /^(?:(?:en|a|de|in|formato|format|proporcion|ratio) ){0,3}\d{1,2} ?: ?\d{1,2}$/;
const SELLS_RE = /\b(?:vend\w*|ventas?|alquil\w*|remat\w*|sell\w*|sales?|rent\w*)\b/;
const ONLY_TURNS_RE = /^(?:(?:en|in|formato|format|orientacion|que sea|que quede) )*(?:vertical|horizontal|cuadrad[oa]|apaisad[oa]|landscape|portrait|square)$/;
const MORE_THAN_ONE_RE = /(?:^|[^\d.,:/-])(?:[2-9]|[1-9]\d) [a-z]{3}/;
const ONE_OF_RE = /(^|[^\w.,:/-])1 (?=(([a-z]{3,})[^,;+]*?)(?: (?:y|e|and|1) |[,;+]|$))/g;
// Another one: «y un anuncio horizontal», «y una 9:16», «imagen vertical»; and not «, un formato vertical».
const A_PICTURE_RE = /^(?:uno|one|otr[oa]|another|una (?=tamano|formato)) ?[a-z\d]|^(?:una?|an?) (?!formato|tamano|medida|proporcion|format|size|(?:vertical|horizontal|cuadrad[oa]|square)$)[a-z\d]|^(?:(?:la|el|the) )?(?:[a-z]+ )?(?:imagen|foto|fotografia|ilustracion|dibujo|image|photo|picture|illustration)\b/;
const ANOTHER_PICTURE_RE = /^(?:un[oa]?|one|an?) (?:imagen|foto|fotografia|diseno|ilustracion|dibujo|etiqueta|intro|image|photo|picture|design|illustration|label)\b/;
const FOR_SOMETHING_OF_THEIRS_RE = / (?:para|for) (?:mis?|nuestr[oa]s?|my|our) /; // «una portada de Facebook con flores y una etiqueta para mis frascos»
const AN_AD_RE = /^(?:(?:tambien|ademas|also) )?(?:un[oa]?|an?) (?:anuncio|publicidad|ad)\b/;
const ITS_OWN_RE = /^(?:un[oa]?|one|an?) (?!(?:para|de|del|en|a|al|for|of|in|on)\b)/;
// «y uno azul», «y una para mi web», «y una más grande»: and not «con flores y una luna».
const ANOTHER_ONE_RE = /^(?:otr[oa]s?|another|uno|one)\b|^una? (?:(?:para|de|del|en|con|sin|mas|menos|version|for|of|in|with|tamano|a[0-7]|azul|roj[oa]|verde|negr[oa]|blanc[oa]|amarill[oa]|rosad[oa]|morad[oa]|naranja|gris|celeste|dorad[oa]|grande|pequen[oa]|chic[oa]|sencill[oa]|simple|elegante|minimalista|normal|distint[oa]|diferente|igual|similar)\b|\d)|\b(?:web|website|site|sitio|blog|landing|pagina|page|portal|app|correos?|e-?mails?|newsletters?|tienda (?:online|virtual))\b/;
const ENDS_WITH_A_NETWORK_RE = new RegExp(`(?:${PLATFORMS.map(({ re }) => re.source).join('|')})$`);
const PIECE_RE = new RegExp([...PLACES, ...PIECES.map(({ re }) => ['', re])].map(([, re]) => re.source).join('|')); // «¿me ayudas con | un logo?»
const ENDS_WITH_A_PIECE_RE = new RegExp(`(?:${[...PLACES, ...PIECES.map(({ re }) => ['', re]), ...PLATFORMS.map(({ re }) => ['', re])].map(([, re]) => re.source).join('|')})$`);
const SEVERAL = 'tarjet(?:a|ita)s|volantes|flyers|flayers|afiches|carteles|posters|banners|stickers|logos|historias|posts|publicaciones|invitaciones|folletos|menus|cards|stories|letreros|diplomas|tripticos|portadas|miniaturas';
// «dos banners, uno para Facebook y otro para YouTube», «3 logos para mi canal, uno azul y dos rojos»: what comes next are those, one by one.
const COUNTED_RE = new RegExp(`\\b(?:[2-9]|1\\d|dos|tres|cuatro|cinco|seis|varios|varias|two|three|four|five|six|several) (?:[a-z]+ ){0,2}?(?:${SEVERAL}|imagenes|fotos|covers|thumbnails|images|pictures|photos)\\b`);
const ONE_OF_THEM_RE = /^(?:un[oa]|(?:(?:el|la) )?otr[oa]|one|another|the other)\b/;
const FIRST_OF_THEM_RE = new RegExp(`(?:: ?|(\\b(?:${SEVERAL})(?: para(?: [a-z]+){1,3}?)?) )(?:un[oa]|one) (?:(?:de|en|para|con|que|vertical|horizontal|cuadrad[oa]|for|with|in|that|\\d)\\b).*$`);
// «un logo para mi Facebook y para las tarjetas», and not «… y tarjetas de presentación»: that logo, printed there
const WHERE_A_LOGO_GOES_RE = /^(?:(?:para|pa|en|for|on) )?(?:(?:imprimir(?:lo)?|poner(?:lo)?|usar(?:lo)?) )?(?:(?:en|para|on|for) )?(?:mis?|l[ao]s?|my|the) (?:tarjetas?|volantes?|flyers?|folletos?|afiches?|polos?|camisetas?|uniformes?|gorras?|tazas?|bolsas?|etiquetas?|empaques?|facturas?|letreros?|cards?|shirts?|bags?)\b(?!.*\b(?:con|que dig\w+|with)\b)/;
const FOR_NETWORKS_RE = /\b(?:para|pa|for|en|on) (?:(?:mis?|l[ao]s?|nuestras?|tod[ao]s|my|our|the) )*(?:redes(?: sociales)?|red social|social (?:media|networks?))\b/;
const GOES_IN_A_MENU_RE = /\b(?:fotos?|imagen(?:es)?|photos?|pictures?)\b.* (?:para|pa|for) (?:el|la|mi|nuestr[ao]|the|my) (?:menu|carta) (?:de|del|of|for)\b/;
const A_PICTURE_FOR_RE = /\b(?:una?|an?|1) (?:imagen|foto|diseno|arte|image|photo|picture|design)\b.* (?:para|pa|for) /;
const PIECES_RE = new RegExp(`^(?:(?:tambien|ademas|also) )?(?:\\d{1,4} )?(?:${SEVERAL})\\b`);
/** «un post para Instagram de afiches»: that post is about them, and so are the «volantes» that come next. In «diseño de afiches y volantes» they are what is asked for. */
function isWhatItIsAbout(part, readOne) {
  const before = part.slice(0, Math.max(part.search(ENDS_WITH_A_PIECE_RE), 0));
  const of = / (?:de|del|of|sobre|about)(?: (?:l[ao]s|mis|nuestr[oa]s|my|our|the))? $/.exec(before);
  return / a la $/.test(before) || Boolean(of && readOne(before.slice(0, of.index))?.name); // «platos a la carta y menú ejecutivo»
}
const WARES_RE = new RegExp(`^(?:\\d{1,4} )?(?:${SEVERAL}|certificados|lonas|gigantografias|pancartas|calendarios|credenciales|infografias)\\b`);
// «con este flyer hazme:», «usa mi logo para:», «con mi logo necesito lo siguiente:»: what comes next is what they order.
const ORDERS_THESE_RE = new RegExp('(?:\\b(?:haz|hac|cre|gener|disen|dibuj|elabor|prepar|arm|quier|quisier|neces|ocup|dese|dame|dan|mand|envi|pas|sac|adapt|aplic|conviert|convert|transform|falta|make|create|design|need|want|give)\\w*'
  + '(?: (?:me|nos|por favor|porfa|tambien|ademas|ahora|l[ao]s?|est[aeo]s?|siguientes?|cosas?|piezas?|disenos?|versiones|formatos?|materiales|todo|un[oa]s?|the|these|this|following|pieces))*'
  + '|\\b(?:para|en|como|a|for|in|as|to|siguientes?|formatos?|versiones|piezas?|materiales|following)) ?$');
/** «un flyer para mi imprenta: hacemos tarjetas, volantes y stickers»: from there on, the pieces are what they sell. */
function tellsWhatTheySell(said) {
  const part = withoutHours(said);
  const [, offered = ''] = /: ?(?:(?:[a-z]+mos|ofrezco|hago|vendo|tengo|hay|(?:disenos?|venta|impresion|elaboracion|creacion) de) )?(.*)$/.exec(part) || [];
  const opening = part.slice(0, part.indexOf(':'));
  return WARES_RE.test(offered) && isAnAd(opening);
}
/** «un flyer para mi imprenta», and not «quiero todo con mi logo» nor «con este flyer hazme». */
const isAnAd = (opening) => PIECE_RE.test(opening.replace(/\b(?:est[aeo]s?|es[aeo]s?|mis?|this|these|my) (?:\w+ )?\w+/g, (theirs) => (PIECE_RE.test(theirs) ? ' ' : theirs))) && !ORDERS_THESE_RE.test(opening);
const IN_SCENE_RE = /\b(?:con|with|sin|without|que|donde|where|agreg\w*|pon\w*|anad\w*|add)\b/;
const hasScene = (part) => IN_SCENE_RE.test(part.slice(PIECE_RE.exec(part)?.index || 0));
// «una mesa, un menú y dos sillas», «incluye un gato y un menú»: one that is seen there. «Un menú para mi bar» is the picture, and so is it beside other pieces.
const A_MENU_RE = /^(?:un|el|a|the) menus?\b(?! (?:\w+ ){0,3}?(?:de|para|del|for) (?:mi|nuestro|my|our)\b)/;
const isSomethingElse = (part) => Boolean(part) && !PIECE_RE.test(part) && !GREETS_RE.test(part) && !part.split(' ').every((word) => OPENING.has(word) || ALSO_OPENING.has(word));
function isMenuOfTheScene(value) {
  const parts = value.slice(0, value.search(MENU_RE)).split(NEXT_PART_RE);
  const lead = parts.pop();
  return parts.some((part, at) => at % 2 === 0 && isSomethingElse(part)) && A_MENU_RE.test(value.slice(value.search(MENU_RE) - lead.length));
}
const GIVEN_AWAY_RE = /\b(?:gratis|de regalo|de cortesia)\b/;
/** «1 flyer y 1 historia para mi spa», «un flyer y 1 historia» are like «un flyer y una historia». In «un flyer con 1 foto y 1 logo», «2 flyers y 1 logo» and «1 flyer, 1 sticker gratis por compra» a number is no article. */
function withArticles(value, readOne) {
  const article = (word) => (/(?:a|ion)$/.test(word) ? 'una' : 'un');
  const pieces = MORE_THAN_ONE_RE.test(value) || GIVEN_AWAY_RE.test(value) || ONE_FOR_A_PRICE_RE.test(value) ? [] : [...value.matchAll(ONE_OF_RE)];
  const isOnlyAPiece = (part) => part.split(/[^a-z]+/).every((word) => !word || OPENING.has(word)) || (Boolean(readOne(part)?.name) && !IN_SCENE_RE.test(part.replace(HELP_WITH_RE, '')));
  const isList = pieces.length > 0 && value.slice(0, pieces[0].index).split(NEXT_PART_RE).every((part, at) => at % 2 === 1 || isOnlyAPiece(part)) && pieces.every(([, , piece, word]) => readOne(`${article(word)} ${piece}`));
  return isList ? value.replace(ONE_OF_RE, (said, before, piece, word) => `${before}${article(word)} `) : value;
}
/** «3 opciones de flyer», and not «3 variaciones del logo», the one that is there. */
const DESIGNS_OF_RE = /\b(?:disenos|modelos|propuestas|ideas|opciones|alternativas|variantes|variaciones|versiones|designs|options|versions|variations) (?:de|of|para|for)(?: (?:una?|an?))? (?!(?:el|la|l[ao]s|mis?|tus?|the|my|your|est[aeo]s?|es[aeo]s?|this|that)\b)/;
const ofOneDesign = (value) => value.replace(DESIGNS_OF_RE, 'una ');
const isSameSize = (one, other) => one.width === other.width && one.height === other.height;
const areTwo = (one, other) => Boolean(one.name && other.name) && !one.name.includes(other.name) && !other.name.includes(one.name);
/** A logo and a sticker, a diploma and a leaflet; and not a story and a status, that are the same picture. */
const areTwoDesigns = (one, other) => areTwo(one, other) && Boolean(one.redesign && other.redesign);
// A story and a status are the same picture, and so may be a logo and the photo of a profile. «Un banner cuadrado y un logo» are two.
const ALIKE = [/\b(?:historia|estado|reel)\b/, /\b(?:foto de perfil|logo|icono)\b/, /\b(?:publicacion|publicación|redes)\b/];
const areAlike = (one, other) => ALIKE.some((re) => re.test(one.name) && re.test(other.name)) || [one, other].some((format) => PLATFORMS.some(({ name }) => format.name === name || format.name.endsWith(` de ${name}`)));
/** What stands before a piece that is asked for: «hola, buenas tardes, necesito un», «me ayudas con una», and not «con fotos de mis» nor «vendo». */
const isAskedAlone = (before) => !/\b(?:con|with|de|del|of|para|for|en|in|que)\b/.test(before.replace(HELP_WITH_RE, ''))
  && [undefined, ''].concat([...OPENING], [...DEFINITE]).includes(before.trim().split(' ').pop());
const isSame = (one, other) => Boolean(one && other) && one.name === other.name && sameShape(one, other);

// «WhatsApp 987654321», «mi número de teléfono es…», «Instagram @mibar»: how to call them. «Un post para Instagram @mibar» is for
// that place, and «fondo celular 1080 1920» says a size.
const NO_SIZE = `(?!\\d|\\s?[-/]?\\s?(?:${UNITS})?\\s?(?:x|×|\\*|por|by|:)\\s?\\d|[.,]\\d)`; // «WhatsApp 987654321 | 1080x1350»
const NETWORK = '(?:facebook|fb|instagram|insta|ig|tik ?tok|telegram)';
// «la portada y el logo de mi Facebook», «portada y perfil de Facebook»: that logo is its profile picture.
const ITS_COVER_AND_PROFILE_RE = new RegExp(`\\b(portadas?|covers?) (?:y|e|and) (?:(?:el|la|un|una|mi|the|my) )?(?:perfil|logo|profile|(?:foto|imagen) de perfil|profile (?:photo|picture|pic)) ((?:de|para|for|of) (?:(?:mi|el|la|my|the) )?(?:(?:pagina|cuenta|perfil) (?:de|en) )?${NETWORK})\\b`, 'g');
const NETWORKS = `${NETWORK}(?:(?:,? (?:y|e|and) |, | ?[/&+] ?)${NETWORK}){0,5}`;
// «síguenos en», «encuéntrame en», «visita mi»: and not «5000 seguidores en TikTok» nor «estoy en TikTok y necesito portadas».
const FOLLOW_US = '\\b(?:s[ei]gu?(?:e|i|an?|en?)(?:d?(?:me|nos))?|busc(?:a|ame|anos|anme|annos|ar?me|arnos)|encuentr(?:a|an|en)?(?:me|nos)?|encuentranos|visit(?:a|an|en)?(?:me|nos)?|contact(?:a|an|e|en)?(?:me|nos)|escrib(?:e|an|i)?(?:me|nos)|estamos|follow|find)(?: (?:us|me))?'
  + ' (?:(?:en|a|al|por|on|at)(?: (?:el|mis?|las|nuestr[oa]s?|our|my))?|mis?|nuestr[oa]s?|our|my)';
// «con mi Facebook y mi WhatsApp», «mi Instagram es luna.dibuja»: in «quiero renovar mi Facebook», «una portada pa mi TikTok» it is the place.
const WRITTEN_ON = '(?:banner|flyer|volante|afiche|poster|cartel|letrero|lona|anuncio|post|diseno|imagen)';
const WITH_MINE = `(?:\\b(?:con|with|salga|tenga|lleve|diga siguenos en)|\\b(?:al?|en) (?:(?:el|la|mi) )?${WRITTEN_ON}) (?:mi|la|nuestra|my|our) (?:pagina|cuenta|page) (?:de|en|on) ${NETWORK}`
  + `|\\b(?:mi|la|nuestra|my|our|the) (?:pagina|cuenta|page) (?:de|en|on) ${NETWORK}(?= (?:al|(?:en|a|on|to) (?:el|la|the)) ${WRITTEN_ON}\\b)|\\b(?:con|with|incluy\\w*|agreg\\w*|anad\\w*|pon(?:le|er|erle|ga|gan)?) (?:mi|nuestro|my|our|(?:mis|nuestras) redes(?: sociales)?:?) (?:${NETWORK}|whats ?app)(?:(?:,? (?:y|e|and) |, | ?[/&+] ?| )(?:(?:mi|my) )?(?:${NETWORK}|whats ?app)){0,5}|\\b(?:mi|my) ${NETWORKS}(?= (?:es|is|son|se llama)\\b(?! (?:de|sobre|para|about)\\b))`;
// «un flyer con Facebook, Instagram y WhatsApp», «con los logos de Facebook e Instagram», «agrega el QR de WhatsApp», «with Instagram and TikTok icons»: they are seen on it. Not «un flyer para Facebook e Instagram».
const A_NETWORK = `(?:${NETWORK}|face|messenger|whats ?app|whatsap|wasap|wsp|wpp|youtube|twitter|linkedin|pinterest)`;
const THEIR_NETWORKS = `${A_NETWORK}(?:(?:,? (?:y|e|o|and|or) |, | ?[/&+|] ?| )(?:(?:mi|el|la|nuestro|my|our) )?${A_NETWORK}){0,7}`;
const SIGNS_OF = '(?:logos?|logotipos?|iconos?|icons?|simbolos?|boton(?:es)?|codigos? qr|qrs?|usuarios?|enlaces?|links?|arrobas?|numeros?)';
const THE = '(?:(?:el|la|los|las|mis?|sus?|nuestr[oa]s?|the|my|our) )?';
const ITS_REDES = '(?:(?:redes(?: sociales)?|contactos?):? (?:(?:de|como|en) )?)?';
const SHOWN_ON_IT = `\\b(?:con|with|incluy\\w*|agreg\\w*|anad\\w*|pon(?:le|er|erle|ga|gan)?|add|put|quit\\w*|borr\\w*|elimin\\w*|remove) ${THE}(?:${SIGNS_OF} (?:(?:de|del|of) )?${THE})?${ITS_REDES}${THEIR_NETWORKS}(?: (?:icons?|logos?|links?|handles?|buttons?|qr codes?|usernames?))?`
  + `|\\b${SIGNS_OF} (?:de|del|of) ${THE}${ITS_REDES}${THEIR_NETWORKS}|\\b${THEIR_NETWORKS} (?:icons?|logos?|links?|handles?|buttons?|qr codes?|usernames?)|${FOLLOW_US} redes(?: sociales)?:? ${THEIR_NETWORKS}`;
// «con mi logo y mi Instagram», «con mi foto, mi teléfono y mi Facebook»: one more thing on it. Not «… y mi portada de Facebook» nor «… para mi web y mi Instagram».
const AND_MINE = `(?:,|y|e|and) (?:mis?|nuestr[oa]s?|my|our) (?:redes(?: sociales)?:? )?${THEIR_NETWORKS}(?! (?:stor|post|feed|reel|page|profile|cover|banner|ad\\b|portada|historia|estado))`;
const WITH_THINGS_RE = /\b(?:con|with|incluy\w*|incluyendo|including|teng\w*|llev\w*|has|having)(?: (?!(?:para|pa|for|en|on|una?|an?|otr[oa]s?|another)\b)[^ .;:]+){1,12} ?$/;
const IS_SHOWN_RE = new RegExp(`^(?:${SHOWN_ON_IT})$`);
const A_SIGN_RE = new RegExp(`^(${SIGNS_OF}) (?:de|del|of) |^${THEIR_NETWORKS} (icons?|logos?)$`);
// «una tarjeta con nombre, teléfono, correo e Instagram», «un flyer con dirección y redes sociales»: how to find them.
const HOW_TO_FIND_RE = /^(?:(?:el|la|los|las|mis?|sus?|nuestr[oa]s?|the|my|our|una?) )?(?:nombres?|apellidos?|telefonos?|celular(?:es)?|cel|movil|correos?|e-?mails?|mail|direccion(?:es)?|ubicacion(?:es)?|numeros?|horarios?|cargo|datos|contactos?|pagina web|web|website|phone|name|address|numbers?|hours|whats\w*|wsp|wpp)\b/;
const TELLS_RE = /^.*(?:\b(?:con|with|incluy\w*|teng\w*|llev\w*|dig\w*|agreg\w*|anad\w*|pon\w*|add|espacios? para|space for)\b|:) ?/;
const A_NETWORK_ALONE_RE = new RegExp(`^${THE}(?:${THEIR_NETWORKS}|redes(?: sociales)?)(?: (?:con|with|y|abajo|arriba|al final|por favor|porfa|please)\\b.*)?$`);
const A_NETWORK_FIRST_RE = new RegExp(`^\\(?${THE}${A_NETWORK}\\b`);
const ITS_NAME_ON_IT_RE = /^(?:con|with|incluy|agreg|anad|pon|salga|tenga|lleve|mi|my|nuestr|our)|\b(?:pagina|cuenta|page) (?:de|en|on) /; // «ponle al banner mi página de Facebook»
const WHERE_ON_IT_RE = /^ (?:abajo|arriba|debajo|encima|al|a la|en (?:el|la|una?)|at|on|in) ?\b/;
const TO_CALL_RE = new RegExp(`\\b(?:(?:numeros? (?:(?:de|del) )?)?(?:${PHONE}|whats(?: ?app)?|wasap|wsp|wpp|telf?|fono)(?: (?:numero|nro|num|al?|es))*\\.? ?[:#]? ?(?!\\d{3,4}[ -]\\d{3,4}(?![ -]?\\d))\\+?\\d[\\d ()-]{5,}\\d${NO_SIZE}`
  + `|(?:www\\.)?(?:facebook|fb|instagram|tiktok|wa|t)\\.(?:com|me)/[\\w.@/-]*\\w|${FOLLOW_US} ${NETWORKS}\\b(?! ?[@:])|(?:${WITH_MINE}|${SHOWN_ON_IT}|${AND_MINE})\\b(?! ?[@:])|\\bpor (?:el |nuestro |mi )?(?:${NETWORK}|messenger|whats ?app|whatsap|wsp|wpp)\\b(?:(?:,| ?/| (?:y|e|o|and|or))(?: por)?(?: (?:el|mi|nuestro))? (?:${NETWORK}|messenger|whats ?app|whatsap|wsp|wpp|correo|email|redes)\\b)*`
  + `|${NETWORKS}(?:(?: es)?\\.? ?:? ?@[\\w.]*\\w| ?:(?= ?(?!(?:${PLACES.map(([, re]) => re.source).join('|')})|una?\\b|foto|imagen|video|version|formato|tamano|cuadrad|vertical|horizontal)[a-z])))`, 'g');
// «un flyer con mi foto, mi logo y mis redes», «with my photo, our logo and phone»: what that flyer shows, and no other picture. «…, un logo y una tarjeta» may be.
const THEIR = '(?:mis?|nuestr[oa]s?|sus?|tus?|el|la|l[ao]s|my|our|your|the)';
const SHOWN_THING_RE = new RegExp(`^(?:(${THEIR}) )?(?:(logos?|logotipos?|isotipos?|imagotipos?|iconos?|icons?|fotos? de perfil|redes(?: sociales)?|social media|(?:pagina|sitio) web|web(?:site)?|e-?mails?|correos?|(?:numeros? (?:de|del) )?(?:telefonos?|celular(?:es)?|phone(?: number)?)|(?:codigos? )?qr(?: codes?)?|menus?)|(${A_NETWORK})|(canal(?: de ${A_NETWORK})?|pagina(?: de ${A_NETWORK})?))(?: (?:de|del|of) (?:${THEIR} )?(?!(?:en|a|al|abajo|arriba)\\b)[a-z]+(?: (?!(?:en|a|al|abajo|arriba)\\b)[a-z]+)?)?(?=$| (?:en|al?|abajo|arriba|centrad[oa]s?|grandes?|pequen[oa]s?|visibles?|at|on|in|big|small)\\b)`);
const A_BARE_PIECE_RE = new RegExp(`^(?!logos?\\b|menus?\\b)${LISTED}\\b`);
const AN_ARTICLE = '(?:una?|otr[oa]s?|an?|another|\\d{1,2}|dos|tres|cuatro|cinco)';
const ENDS_ITS_LIST_RE = new RegExp(`^${AN_ARTICLE} (?:[a-z]+ )?${LISTED}\\b|\\b(?:haz(?:me|nos|l[ao]s?)?|hacer?(?:me)?|hagas?|crea(?:me|r|rme)?|genera(?:me|r|rme)?|disena(?:me|r|rme)?|dibuja(?:me|r|rme)?|quier[oe]|queremos|necesit(?:o|amos)|dame|make|create|need|want)\\b`);
const WITH_A_LIST_RE = /\b(?:con|with|incluyendo|including|que (?:tenga|lleve|incluya)) /g;
const HELPS_WITH_RE = /\b(?:ayud\w*|apoy\w*|help(?: (?:me|us))?|empe[zc]\w*|comen[zc]\w*|start)(?: \w+)? $/;
const LONGEST_LIST = 300;
// «con mi logo, para Facebook y TikTok», «con mi logo en formato Facebook y TikTok»: where it goes is no part of the list.
const SAYS_WHERE_RE = new RegExp(`^(?:para|pa|for)\\b|^ (?:.* )?(?:formato|format|version|tamano|size|${A_NETWORK})\\b`);
const OF_ITS_NETWORK_RE = new RegExp(`^ (?:para|pa|de|a|for|to) (?:(?:mis?|el|la|nuestr[oa]|my|our) )?${A_NETWORK}\\b`); // «un QR para mi WhatsApp»
function withoutShown(message) {
  const text = String(message ?? '').normalize('NFC');
  const folded = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (folded.length !== text.length) return text;
  const cuts = [];
  let skip = 0; // where the last list ended
  for (const { 0: opens, index } of folded.matchAll(WITH_A_LIST_RE)) {
    if (index < skip || HELPS_WITH_RE.test(justBefore(folded, index))) continue;
    let at = index + opens.length;
    const [list] = folded.slice(at, at + LONGEST_LIST).split(/[.;:\n()|!?"«»]/, 1);
    const isIntroduced = folded[at + list.length] === ':'; // «con mis redes: Instagram y TikTok»
    const items = list.split(/(,? (?:y|e|and) |, ?| ?[&+] ?)/);
    const hasAPiece = items.some((item) => A_BARE_PIECE_RE.test(item));
    for (let next = 0; next < items.length; next += 2) {
      const item = items[next];
      if (ENDS_ITS_LIST_RE.test(item) || SAYS_WHERE_RE.test(item)) break;
      const [thing] = item.split(/ (?:para|pa|for|que|donde|that|where) /, 1);
      const [said = '', theirs, one, network] = (!(isIntroduced && next + 1 >= items.length) && SHOWN_THING_RE.exec(thing)) || [];
      // «con mi foto, Instagram» may be for that place, and «con fondo azul, logo y tarjeta» three pieces.
      if (theirs || (one && !hasAPiece) || (network && items.length > 1 && (next + 1 < items.length || / (?:y|e|and) $/.test(items[next - 1])))) {
        const [itsNetwork = ''] = /\b(?:qr|icon)/.test(said) ? OF_ITS_NETWORK_RE.exec(item.slice(said.length)) || [] : [];
        cuts.push([at, at + said.length + itsNetwork.length]);
        if (itsNetwork) { at += item.length + (items[next + 1] || '').length; continue; }
      }
      if (thing !== item || SAYS_WHERE_RE.test(said ? item.slice(said.length) : ` ${item}`)) break;
      at += item.length + (items[next + 1] || '').length;
    }
    skip = at;
  }
  if (!cuts.length) return text;
  let [rest, done] = ['', 0];
  for (const [from, to] of cuts) {
    rest += `${text.slice(done, from)}detalles`;
    done = to;
  }
  return rest + text.slice(done);
}

// «para nuestro | Instagram @luna», «para Facebook, Instagram y | TikTok @luna»
const FOR = '\\b(?:para|for|en|on|in|de|del|of|(?:sub|pon|public|post|compart|upload|share)\\w* (?:a|al|to)|formato|tamano|version|vertical|fondos?|pantallas?|wallpapers?)';
const ITS_PLACE = `(?: (?:mis?|el|las?|los|tu|su|nuestr[oa]s?|my|our|the|una?|pagina|cuenta|canal|perfil|muro|tienda|y|e|and|tambien|also|[/&+]|redes(?: sociales)?[:,]?|(?:${PLATFORMS.map(({ re }) => re.source).join('|')}),?))* $`;
const FOR_A_PLACE_RE = new RegExp(`${FOR}${ITS_PLACE}`);
const FOR_ITSELF_RE = new RegExp(`(?:${FOR}(?: (?:mis?|el|la|los|tu|su|una?|estados?|historias?|status))*|\\bestados?) $`); // in «síguenos en Facebook WhatsApp 987654321» that number is for nothing else
const A_PHONE_RE = /\d(?:[ ()-]*\d){5}/;
const SHARED_BY_RE = /\b(?:compart|envi|mand|pas|difund|public)\w*(?: \w+){0,3} $/; // «para enviar por WhatsApp», and not «pedidos por WhatsApp»
// «una historia Instagram @luna», and not «una historia WhatsApp 987654321» nor «fotos de mis productos. Instagram @luna»
const OF_A_PLACE_RE = new RegExp(`(?:${FOR}|${PLACES.map(([, re]) => re.source.replace('|catalogo|productos?|listing', '')).join('|')})${ITS_PLACE}`);
// «necesito la portada de mi página, Facebook: @mibar», «una miniatura para mi video, TikTok @luna»: a cover, and not the one of a book, may be for the network that has its own size.
const ONLY_TO_CALL_RE = new RegExp(`^(?:${FOLLOW_US}|por) |[.](?:com|me)/|${A_PHONE_RE.source}`); // «síguenos en Instagram», «facebook.com/mibar», a phone
const COVER_RE = /\b(?:portadas?|covers?|cabeceras?|miniaturas?|minaturas?|thumb(?:nail)?s?|caratulas?)(?! (?:de|del|para) (?:(?:mi|un|una|el|la) )?(?:libro|cuento|novela|revista|disco|album|cuaderno|informe|trabajo|tesis|monografia))\b/;
const ITS_NETWORK_RE = new RegExp(`^(?:(?:${FOLLOW_US} |(?:con|with) (?:mi|my) (?:pagina de )?)?(?:facebook|fb|tik ?tok)|por (?:(?:el|mi|nuestro) )?${NETWORK})(?!(?:,? (?:y|e|and) |, | ?[/&+] ?)${NETWORK})`); // not «Facebook e Instagram: @mibar»
const A_STICKER_RE = /\b(?:stickers?|pegatinas?)\b/; // «un sticker de buenos días por WhatsApp» has the size of those
const DAY = '(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)';
// «promo 2x1», «happy hour: 3x2», «los martes 2x1»: what they sell. Not «un banner promo 2x1 metros»; «promo 3x1» may be a shape, and
// «promociones: 2x1, 3x2 y envío gratis» three pictures.
const OFFER_RE = new RegExp(`\\b((?:promo(?:s|cion(?:es)?)?|ofertas?|combos?|happy hour|${DAY})(?: (?:de|del|en|con|la|el|gran|especial|hoy))*[ :]*)(?:2 ?x ?1|3 ?x ?2)\\b(?![.,]\\d| ?(?:${UNITS})\\b| ?(?:,|y|e|o|and|or|\\+|/) ?\\d)`, 'g');
// «2x1 los martes», «…, 3x2 en zapatos», and not «una lona 2x1 en vinil» nor «una foto 3x2 en acuarela»: what is on offer is named in plural, or here.
const OFFER_GONE_RE = /\b((?:promo\w*|ofertas?|combos?)\b.{0,60}?\b(?:en vez de|en lugar de|instead of) (?:la |el |un |the )?(?:de )?)(?:2 ?x ?1|3 ?x ?2)\b/;
const GOODS = '(?:tod[oa]s?|all|cervezas?|birras?|chelas?|pizzas?|pollos?|hamburguesas?|helados?|cafe|ropa|calzado|shampoo|matriculas?|mensualidad|membresia|cortes?|sushi|comida|bebida|manicure|pedicure|depilacion|delivery)';
const NO_GOODS = '(?:tonos|colou?res|pixeles|pulgadas|centimetros|metros|redes|capas|partes|grises|lineas|trazos|acuarelas|dimensiones|montanas|playas|bosques|calles|nubes|alturas|canvas|pixels|inches|colou?rs|tones|layers|mountains|clouds)';
const OFFER_OF_RE = new RegExp(`\\b(?:2 ?x ?1|3 ?x ?2)\\b(?= (?:(?:(?:todos )?los|el|cada|hoy|solo|hasta el) )*(?:${DAY}|dias?|fines? de semana|semana)\\b| (?:en|on) (?:${GOODS}|(?!${NO_GOODS}\\b)[a-z]{3,}s)\\b)`, 'g');
// «…, 3x2 en pizzas», «con 3x2 en pizzas», «ponle 3x2 en pizzas»: in «un paisaje 3x2 en montañas» it may be the shape that photographs have.
const OFFERED_RE = /(?:^|[^\w ] *|\b(?:con|y|e|o|el|del|al|un|hay|ten(?:go|emos|ga)|tienen?|aprovech\w*|llev\w*|disfrut\w*|pon(?:le|er|ga|gan|me)?|agreg\w*|anad\w*|dig[ao]|dice|texto|titulo|gran|super|especial|with|the|and|get|enjoy|says) )$/;
const GOODS_NEXT_RE = new RegExp(`^ ?(?:(?:en|on) ${GOODS}|(?:todos )?los (?:${DAY}|dias?|fines? de semana)|cada (?:${DAY}|dia|semana))\\b`);
// «una lona para la promo de 3x2 con los nombres del salón», and not «un banner con la promo 2x1» nor «un banner de 2x1 en cervezas»
const HANGS_FOR_RE = new RegExp(`\\b${HANGS}(?!.*\\b(?:con|dig[ao]n?|dicen?|anunci\\w*|with|says?)\\b)`);
const WHAT_HANGS_RE = new RegExp(`\\b(?:${HANGS}|backings?|backdrops?|telon(?:es)?)\\b`);
// «la necesito de 3x2 el sábado», «hazla en 3x2»
const HAS_THAT_SIZE_RE = /\b(?:l[ao]s? (?:necesit|quier|ocup|dese|prefier)\w*|(?:haz|pon|pasa|deja|convierte|cambia|adapta)(?:me)?l[ao]) (?:de|en|a|como) $|\b(?:cambi|ajust|corrig|pon)\w* (?:el|la|los|las) (?:medidas?|tamanos?|dimension(?:es)?) (?:(?:a|en|de) )?$/;
const PICTURE_NOUN_RE = /^(?:en|a|in|imagen|foto|fotografia|ilustracion|dibujo|diseno|arte|cuadro|mural|pintura|retrato|paisaje|lamina|render|image|photo|picture|illustration|drawing|design|painting|portrait|landscape)$/; // and «en 2x1 en»
// «DJ en vivo, cover 100 pesos», «cover free», and not «un cover gratis para mi Facebook», «cover 4k» nor «cover Free Fire»
const ENTRY_RE = new RegExp(`\\bcover ?:? ?(?=${PRICE}|\\d{2,3} ?(?:$|[,.;])|(?:gratis|libre|free)\\b(?! (?:para|for|de|del|fire)\\b))`, 'g');
// «una imagen con la promo 2x1 y una historia» are two, and only that 2x1 tells them apart.
const OF_A_PICTURE_RE = /\b(?:imagen|foto|fotografia|ilustracion|dibujo|diseno|arte|anuncio|publicidad|image|photo|picture|ad)\b[^,;]*$/;
const AND_ANOTHER_RE = /^[^,;]*(?:[,;+]|\b(?:y|e|and)\b) ?(?:un[oa]?|an?|otr[oa]|another) /;
const FOLLOW_US_RE = new RegExp(`${FOLLOW_US} $`);
/** What is said beside a word: enough to know what it is of, however long the message is. */
const BESIDE = 120;
const justBefore = (text, at) => text.slice(Math.max(0, at - BESIDE), at);
const justAfter = (text, at) => text.slice(at, at + BESIDE);
/**
 * «una valla, tel 987654321 6x3 metros»: a word stays there, and it is still one of 6x3. `calls` receives what was taken away, in its order.
 * «Un post, TikTok @luna» may be for that place: with `isSure` only what was said to be for one stays.
 */
function withoutCalls(text, calls = [], isSure = false) {
  const tellsThemApart = (at, said, all) => OF_A_PICTURE_RE.test(justBefore(all, at)) && AND_ANOTHER_RE.test(justAfter(all, at + said.length));
  const isItsShape = (before, said, after) => {
    if (GOODS_NEXT_RE.test(after)) return CALLED_SHAPE_RE.test(before);
    const last = /\w ?$/.test(before) ? before.trim().replace(/ (?:de|of)$/, '').split(' ').pop() : '';
    return CALLED_SHAPE_RE.test(before) || HAS_THAT_SIZE_RE.test(before) || PICTURE_NOUN_RE.test(last) || PIECE_RE.test(last) || (/^3.*? (?:en|on) $/.test(`${said}${after.slice(0, 4)}`) && !OFFERED_RE.test(before));
  };
  // «lona para la kermés 3x2 sábado 20 de junio»: its size and then the day, and not «lona 3x2 los martes».
  const isBeforeItsDay = (at, said, all) => WHAT_HANGS_RE.test(justBefore(all, at)) && new RegExp(`^ (?:este |el )?${DAY}${said.startsWith('3') ? '' : ' (?:\\d|a las|desde las)'}`).test(justAfter(all, at + said.length));
  const isOfWhatHangs = (at, said, all) => HANGS_FOR_RE.test(justBefore(all, at)) && !GOODS_NEXT_RE.test(justAfter(all, at + said.length));
  const value = text.replace(OFFER_GONE_RE, '$1oferta').replace(OFFER_RE, (said, word, at, all) => (tellsThemApart(at, said, all) || isOfWhatHangs(at, said, all) ? said : `${word}oferta`))
    .replace(OFFER_OF_RE, (said, at, all) => (tellsThemApart(at, said, all) || isBeforeItsDay(at, said, all) || isItsShape(justBefore(all, at), said, justAfter(all, at + said.length)) ? said : 'oferta')).replace(ENTRY_RE, 'entrada ');
  const rest = value.replace(TO_CALL_RE, ' ');
  const mayBeOfIt = !isSure && (COVER_RE.test(value) || /\bbanners?\b.{0,120}?\bpor /.test(value)) && !PLATFORMS.some(({ re }) => re.test(rest)); // not «una portada para Facebook, … TikTok @luna»
  let [placeEnds, opensUntil] = [-1, -1];
  /** Whether nothing but «crea», «quiero», «un», «los» is said before that place. */
  const isItsOpening = (at) => {
    if (opensUntil < 0) {
      opensUntil = value.length;
      for (const { 0: word, index } of value.matchAll(/[a-z\d]+/g)) if (!OPENING.has(word) && !ALSO_OPENING.has(word)) { opensUntil = index; break; }
    }
    return at <= opensUntil;
  };
  return value.replace(TO_CALL_RE, (said, at) => {
    const [joins] = /^(?:,|y|e|and) /.exec(said) || [];
    if (joins) {
      if (!WITH_THINGS_RE.test(justBefore(value, at))) return said;
      calls.push(said.slice(joins.length));
      return `${joins}${CALL}`;
    }
    if (mayBeOfIt && ITS_NETWORK_RE.test(said)) return said;
    if (/^por .*(?:whats|wsp|wpp|telegram)/.test(said) && A_STICKER_RE.test(value)) return said;
    // «para Instagram @luna, Facebook @luna y TikTok @luna»
    const isNext = placeEnds >= 0 && said.includes('@') && /^[\s,/]*(?:(?:y|e|and)\b[\s,/]*)?$/.test(value.slice(placeEnds, at));
    const before = justBefore(value, at);
    if (said.startsWith('por ') && SHARED_BY_RE.test(before)) return said.replace(/(?:,| ?\/| (?:y|e|o|and|or)) .*$/, ''); // «para enviar por WhatsApp y Facebook» is one picture
    // «los logos de Facebook e Instagram en dorado»: those are the picture.
    const [, sign, signs] = A_SIGN_RE.exec(said) || [];
    if ((sign || signs) && isItsOpening(at)) return `${sign || signs} ${CALL}`;
    const itsPlace = /: ?$/.test(said) ? OF_A_PLACE_RE : said.includes('@') ? (isSure ? FOR_A_PLACE_RE : OF_A_PLACE_RE) : A_PHONE_RE.test(said) ? FOR_ITSELF_RE : FOR_A_PLACE_RE;
    if (!isNext && (!itsPlace.test(before) || OF_A_CLASS_RE.test(before.replace(/historia $/, '')) || FOLLOW_US_RE.test(before) || (!said.includes('@') && /, ?$/.test(before)))) {
      // «un cartel con mi página de Facebook abajo»: that is where they want it, and the sign is not in the scene.
      const isPutThere = /^(?:con|with) /.test(said) && WHERE_ON_IT_RE.test(justAfter(value, at + said.length));
      calls.push(isPutThere ? said.replace(/^\w+ /, '') : said);
      return isPutThere ? ` con ${CALL} ` : ` ${CALL} `;
    }
    placeEnds = at + said.length;
    return said;
  });
}
// «una portada para mi novela, para Amazon», «un icono para mi app, para Facebook»: where it goes does not change it.
const KEEPS_ITS_SIZE_RE = /^(?:portada de (?:libro|álbum|revista)|icono)/;
const IS_ITS_COVER_RE = /^portada (?:de (?:libro|álbum|revista)|A4)$/;
const WHERE_IT_GOES_RE = /^(?:para|en|formato|tamano|de tamano|for|in|as)\b/;
/** «un flyer para mi bar, formato historia» goes there, and «…, formato historia, formato post» in two places. */
const saysItsPlace = (words) => [...words.slice(-BESIDE).matchAll(/\b(?:para|en|formato|tamano|for|in|as) (?=.*$)/g)].some(({ index }) => asksOnlyForFormat(words.slice(-BESIDE).slice(index)));
const IT_IS_RE = /^(?:es|son|va|seria|it['’ ]?s)(?: (?:es|que es))? (?=(?:para|en|for)\b)/; // «…, es para Facebook»
const ON_A_SCREEN_RE = new RegExp(`\\b(?:${WALLPAPER}|${A_BACKGROUND})\\b`);
const A_SCREEN_RE = new RegExp(`\\b(?:${PHONE}|${DESKTOP}|tablet|ipad)\\b`);
/** «un flyer, para historias de Instagram», «un banner, en 9:16»: a comma, and that is where the flyer goes. «Una invitación, para WhatsApp y para imprimir» are two. */
function withItsPlace(value, readOne) {
  if (/\b(?:impri|impres|print)/.test(value)) return value;
  const parts = value.split(NEXT_PART_RE);
  const said = parts.length;
  for (let at = 2; at < parts.length; at += 2) {
    const [before, part] = [parts[at - 2], parts[at].replace(IT_IS_RE, '')];
    if (parts[at - 1] !== ',' || !WHERE_IT_GOES_RE.test(part) || ONLY_PIXELS_RE.test(part) || sheet(part)) continue;
    // «una portada con un bosque, es para mi libro»: the cover of that book.
    const cover = readOne(before)?.name === 'portada' && readOne(`portada ${part}`);
    if (cover && IS_ITS_COVER_RE.test(cover.name)) {
      parts.splice(at - 2, 3, `${before.replace(ITS_COVER_RE, (said) => `${said} ${part}`)}`);
      at -= 2;
      continue;
    }
    const isItsScreen = ON_A_SCREEN_RE.test(before) && A_SCREEN_RE.test(part);
    if (isItsScreen && A_SCREEN_RE.test(before)) continue; // «un fondo para PC, para celular»
    if (!isItsScreen && !(readOne(part) && asksOnlyForFormat(part))) continue;
    if (!(spokenShape(part) || measured(part) || [...PLATFORMS.map(({ re }) => re), ...PLACES.map(([, re]) => re)].some((re) => part.search(re) >= 0) || isItsScreen)) continue; // not «un logo para mi app, para celular»
    if (saysItsPlace(before) && (spokenShape(part) || measured(part) || PLACES.some(([, re]) => part.search(re) >= 0))) continue;
    if (KEEPS_ITS_SIZE_RE.test(readOne(before)?.name) && !spokenShape(part) && !measured(part)) continue;
    if (!readOne(before)?.name || measured(before) || sheet(before) || spokenShape(before) || PLATFORMS.some(({ re }) => re.test(before))) continue;
    const [there, itself] = [readOne(part), readOne(`${before} ${part}`)];
    if (!isItsScreen && !(itself && (ONLY_TURNS_RE.test(part) ? orientationOf(there) === orientationOf(itself) : sameShape(there, itself) || PLATFORMS.some(({ name }) => itself.name.endsWith(` de ${name}`))))) continue;
    parts.splice(at - 2, 3, `${before} ${part}`);
    at -= 2;
  }
  return parts.length === said ? value : parts.join(' ').replace(/ ,/g, ',');
}
const saysTheSheet = (part) => /^(?:hoja|papel|a[0-7])\b/.test(part) || ONLY_ITS_FORMAT_RE.test(part);
/** «un diploma, tamaño A4»: the same sheet, that a diploma has lying down. */
const isTheSheetOf = (sheetSaid, piece) => Boolean(sheetSaid.dpi && piece.dpi) && sheetSaid.width === piece.height && sheetSaid.height === piece.width;

const AN_ITEM_RE = /\b(?:una?|an?|one|otr[oa]|another|\d{1,2}|dos|tres|two|three) [a-z]/;
const OF_THEM_ALL_RE = /^(?:(?:(?:para|for|en|in) )?(?:(?:los|las) (?:dos|tres|cuatro)|amb[ao]s|tod[ao]s|both|all)(?: (?:of them|de ell[ao]s))? )(?=[a-z\d])/;
const ONLY_FOR_NETWORKS_RE = /^(?:para|pa|for) (?:(?:mis?|l[ao]s?|nuestras?|tod[ao]s|my|our|the) )*(?:redes(?: sociales)?|social (?:media|networks?))$/;
/** «un menú y un flyer, para redes sociales», «…, horizontales», «…, tamaño A4»: said at the end, it is of the pieces before it, and no other picture. */
function saidAtTheEnd(parts, readOne, message) {
  const at = parts.length - 1;
  if (at < 4 || parts[at - 1] !== ',' || parts.filter((part, index) => index % 2 === 0 && index < at && AN_ITEM_RE.test(part) && readOne(part)?.name).length < 2) return null;
  const said = parts[at].replace(OF_THEM_ALL_RE, '').replace(/\b(cuadrad[ao]|apaisad[ao])s$/, '$1');
  if (ONLY_FOR_NETWORKS_RE.test(said)) return (formats) => formats;
  const isOfAll = said !== parts[at] || /(?:vertical|horizontal)es\W*$|(?:cuadrad|apaisad)[ao]s\W*$/i.test(message);
  if (ONLY_TURNS_RE.test(said)) return (formats) => formats.map((format, index) => (isOfAll || index === formats.length - 1 ? tidy(turned(format, spokenShape(said))) : format));
  if (!asksOnlyForFormat(said) || PIECE_RE.test(said)) return null;
  const size = sheet(said) || measured(said);
  if (!size?.exact || size.isEitherWay) return null;
  const sized = (format) => tidy({ ...format, ...(size.dpi && format.width > format.height ? turned(size, 'landscape') : size), name: [format.name, size.name].filter(Boolean).join(', ') });
  const isPrinted = ({ dpi }) => Boolean(dpi);
  return (formats) => (sheet(said) || isOfAll ? formats.map((format) => (isOfAll || isPrinted(format) ? sized(format) : format)) : [...formats.slice(0, -1), sized(formats[formats.length - 1])]);
}

/**
 * Every format of a message: «en historia, post y portada de Facebook», «16:9 y
 * 1:1», «en todos los formatos». The parts of a list open with their format:
 * «un logo y una tarjeta para mi bodega» are two, «una foto de un gato y un
 * afiche en la pared» is one scene.
 *
 * @param {string} text
 * @param {(part: string) => PictureFormat|null} reader  readFormat, or readNewFormat for a picture that exists
 * @param {boolean} [editing]  a picture that exists changes
 * @returns {PictureFormat[]}
 */
function readFormats(message, reader, editing = reader !== readFormat) {
  const text = listed(withoutShown(editing ? changeIn(message) : message));
  const readOne = remembering(reader);
  const opens = once((words) => opensWithFormat(words, readOne));
  const said = punctuated(plain(text));
  const calls = [];
  const quiet = withoutCalls(said, calls);
  // «historia con flores, Instagram @mibar» is a story by that name.
  const isInAPlace = PLACES.some(([, re]) => (calls.some((call) => ITS_NAME_ON_IT_RE.test(call)) ? said.replace(/\bbanners?\b/g, ' ') : said).search(re) >= 0);
  const value = withItsPlace(withArticles(!readOne(quiet) && isInAPlace ? said : quiet, readOne), readOne);
  const parts = value.split(NEXT_PART_RE);
  const saidOfThem = saidAtTheEnd(parts, readOne, String(message ?? ''));
  if (saidOfThem) parts.splice(-2);
  // «dámela en full HD y en 4K», «en 4K y en A4» are two files of it.
  const areFiles = (asksOnlyForFormat(text) && (Boolean(sheet(value)) || parts.filter((part) => PIXELS_RE.test(part)).length > 1))
    || parts.some((part, at) => at % 2 === 0 && /^(?:y|e|and)$/.test(parts[at - 1]) && ONLY_PIXELS_RE.test(part) && PIXELS_RE.test(parts[at - 2]));
  const [formats, bare] = [[], new Set()]; // `bare`: said with nothing else
  let [place, describes, isDescribed, inScene, owed, isOnlyACall, wasRead, readPlace, onScreens, isAfterElse, isSold, isALogo, areBoth, adds, tells] = ['', false, false, false, '', false, 0, '', false, false, false, false, false, false, false];
  const those = { format: null, words: '', said: 0, own: 0, isOneOfThem: false }; // the pieces that were counted, and how many were told one by one
  const isRead = (words) => words === readPlace || formats.some(({ name }) => name.includes(words.replace(/s$/, '')) || name.includes(readOne(words)?.name));
  for (let at = 0; at < parts.length; at += 2) {
    const [part, sign = ''] = [parts[at], parts[at - 1]];
    const isPutToo = adds && !/otr|another|tambien|ademas|also/.test(sign) && PUT_ON_IT_RE.test(part);
    adds = ADDS_RE.test(part) || (adds && !HAS_ITS_ORDER_RE.test(part));
    if (isPutToo) continue;
    const told = part.replace(TELLS_RE, '');
    tells = tells || ((inScene || told !== part) && HOW_TO_FIND_RE.test(told));
    if (tells && A_NETWORK_ALONE_RE.test(part) && !COVER_RE.test(value)) continue;
    isAfterElse = isAfterElse || (at > 0 && isSomethingElse(parts[at - 2]));
    // «una portada en jpg y pdf», «un flyer para mi bar, en 4K» are one format.
    if (!part || ONLY_A_FILE_RE.test(part) || (ONLY_PIXELS_RE.test(part) && !areFiles) || (isSold && WARES_RE.test(part))) continue;
    isSold = isSold || tellsWhatTheySell(part);
    // «un post para mi estudio, fotos de perfil a 60 soles»: what they sell.
    if (sign === ',' && formats.length && /^[a-z]+s\b/.test(part) && PRICED_RE.test(part)) continue;
    if (WHERE_IT_GOES_RE.test(part) && /\bamazon\b/.test(part) && formats.some(({ name }) => name === 'portada de libro')) continue;
    // «una portada, para mi menú», «un logo para TikTok y reels»: that one, wherever it goes.
    if (formats.length && WHERE_IT_GOES_RE.test(part) && MENU_RE.test(part)) continue;
    if (sign === ',' && WHERE_IT_GOES_RE.test(part) && !ITS_COVER_RE.test(part) && formats.some(({ name }) => /^portada de /.test(name)) && IS_ITS_COVER_RE.test(readOne(`portada ${part}`)?.name)) continue; // «una portada de Facebook, para mi libro»
    if (isALogo === 'logo' && A_NETWORK_FIRST_RE.test(part) && !PIECE_RE.test(part)) continue; // «un logo para mis redes, Instagram y Facebook»
    if (isALogo && (/^(?:(?:para|en|mis?|l[ao]s?|for|my) )*(?:reels?|historias?|stories|estados?|shorts|redes)\b/.test(part) || WHERE_A_LOGO_GOES_RE.test(part))) continue;
    const isAnother = /otr|another/.test(sign);
    const isOneOfThem = Boolean(those.format) && (isAnother || ONE_OF_THEM_RE.test(part));
    if (isOneOfThem) those.said += 1;
    const named = PLACES.map(([, re]) => part.match(re)?.[0]).find(Boolean);
    // «portada de Facebook y LinkedIn», «para Facebook, Instagram y TikTok».
    // In «4 fotos de perfil para WhatsApp, una con gafas y una seria», these say how each one is.
    const isNext = parts[at - 2] === ''; // «una miniatura con fondo azul, y un diploma»
    inScene = inScene && !isNext;
    // «un post para Instagram y un logo», «historia, post y flyer» are other pieces, «una portada para Facebook y una para Instagram» are both covers, and «un banner con un gato y un logo» is one.
    // «logo, banner y tarjetas de presentación para mi bar» are three; in «un banner para mi imprenta, tarjetas, volantes» they are sold.
    const isInList = wasRead === at - 2 && (Boolean(readOne(part.match(/^[a-z]*[^s\W](?=\W|$)/)?.[0] || '')) || (ENDS_WITH_A_PIECE_RE.test(parts[at - 2]) && PIECES_RE.test(part) && !isWhatItIsAbout(parts[at - 2], readOne)));
    const isByItself = !inScene && (ITS_OWN_RE.test(part) || isInList) && Boolean(readOne(part)?.name);
    inScene = inScene || hasScene(part);
    // «un logo con un león para mi Instagram y una tarjeta de presentación»: that card is no photo of the profile.
    const isOfThePlace = (words) => !named && Boolean(place) && formats.length > 0 && !words.startsWith(CALL) && !(isALogo && ITS_OWN_RE.test(part) && PIECE_RE.test(part)) && (!/^(?:fotos|imagenes|fotografias)\b/.test(place) || PLATFORMS.some(({ re }) => re.test(words)));
    // «un fondo de pantalla para celular y PC», «… para mi celular y otro para mi PC»
    const [itsScreen] = onScreens ? part.match(ANOTHER_SCREEN_RE) || [] : [];
    // «dos afiches, uno vertical y otro horizontal»: each one is a poster.
    const isForANetwork = PLATFORMS.some(({ re }) => re.test(part));
    const turnsOne = isOneOfThem && !PIECE_RE.test(part) && (isForANetwork ? LOGO_RE.test(those.words) : Boolean(spokenShape(part) || measured(part)));
    const attemptsWith = (words) => [...(turnsOne ? [`haz ${those.words} ${words}`] : []), ...(itsScreen ? [`fondo de pantalla ${itsScreen}`] : []), ...(isOfThePlace(words) && !isByItself ? [`${place} de ${words}`] : []), words, ...(ANOTHER_SCREEN_RE.test(words) ? [] : [`para ${words}`]), ofOneDesign(words), ...(isOfThePlace(words) && isByItself ? [`${place} de ${words}`] : [])];
    const isGood = (attempt) => Boolean(readOne(attempt)) && (!formats.length || opens(attempt));
    // «una portada de Facebook con flores y velas»: «portada de velas» is no other cover. It is in «…y para mi web», «…, una para mi grupo», «YouTube y Kick».
    const isNoOther = !isByItself && isOfThePlace(part) && (isOneOfThem || (!isAnother && !/s$/.test(place) && !ANOTHER_ONE_RE.test(part) && !(ANOTHER_PICTURE_RE.test(part) && (isNext || FOR_SOMETHING_OF_THEIRS_RE.test(part))) && !(/^(?:y|e|and)$/.test(sign) && ENDS_WITH_A_NETWORK_RE.test(parts[at - 2]))))
      && !spokenShape(part) && !measured(part) && isRead(place) && isGood(`${place} de ${part}`) && isSame(readOne(`${place} de ${part}`), readOne(place));
    const found = (words) => (isNoOther ? undefined : attemptsWith(words).find(isGood));
    const attempts = attemptsWith(part);
    if (named && !/^(?:productos?|catalogo|listing)$/.test(named) && !found(part) && isAskedAlone(part.slice(0, part.indexOf(named)))) owed = named;
    // «un flyer, WhatsApp 987654321» is that flyer, and «un flyer y una historia de mi bar, WhatsApp 987654321» are two.
    const withCalls = part.replace(new RegExp(CALL, 'g'), () => calls.shift());
    const byCall = withCalls !== part && readOne(found(withCalls));
    if (byCall && !readOne(part) && !found(part)) {
      if (formats.some((one) => isSameSize(one, byCall))) continue;
      const its = owed && (readOne(`para mi ${owed}`) || readOne(`${owed} de ${withCalls}`));
      if (its && !formats.some((one) => isSameSize(one, its))) formats.push(its);
      isOnlyACall = true;
      owed = '';
      continue;
    }
    // «una portada de Facebook, con flores, velas y una luna»: no other place.
    describes = !isAnother && !/^(?:un[oa]?|one|an?) /.test(part) && (DESCRIBES_RE.test(part) || (describes && !FOR_IT_RE.test(part)));
    if (attempts.length > 2 && describes && isRead(place) && isSame(readOne(attempts[0]), readOne(place))) {
      isDescribed = true;
      continue;
    }
    // «una tarjeta y un flyer, la tarjeta 9x5 cm, el flyer 14x21»: the size of that one.
    const itsSize = /^(?:el|la|los|las|the) /.test(part) && !isAnother && (measured(part)?.exact ? measured(part) : sheet(part));
    const its = itsSize ? formats.findIndex(({ name }) => name && name === PIECES.find(({ re }) => part.search(re) >= 0)?.format.name) : -1;
    if (its >= 0) {
      formats[its] = tidy({ ...itsSize, name: `${formats[its].name}, ${itsSize.name}` });
      wasRead = at;
      continue;
    }
    place = named || place;
    // «una portada de Facebook, con fondo azul, y un anuncio para mi tienda» are two; «un flyer con lluvia y un anuncio de neón» may be one.
    const asked = found(part) || (isDescribed && AN_AD_RE.test(part) && 'un post');
    if (!asked) continue;
    [describes, wasRead] = [false, at];
    if (isOneOfThem) those.own += 1;
    // «una carátula para mi disco con mi foto y un arpa»: the word of that cover, whatever its name is.
    if (named && PIECES.map(({ re }) => part.match(re)?.[0]).find(Boolean)?.includes(named)) readPlace = named;
    const format = readOne(asked);
    // «una portada con una niña y un perro para mi libro de cuentos»: it is said at the end what that cover is of.
    const itsCover = IS_ITS_COVER_RE.test(format.name) && !ITS_COVER_RE.test(part) && !isAnother && !/^una? (?:para|de|for)\b/.test(part) ? formats.findIndex(({ name }) => name === 'portada') : -1;
    if (itsCover >= 0) {
      formats[itsCover] = format;
      continue;
    }
    if (isAfterElse && !formats.length && MENU_RE.test(part) && A_MENU_RE.test(part)) continue;
    onScreens = onScreens || (ON_A_SCREEN_RE.test(part) && ON_A_DEVICE_RE.test(format.name));
    isALogo = !named && (format.name.startsWith('foto de perfil de ') || (format.name === 'logo' && FOR_NETWORKS_RE.test(part) && 'logo'));
    if (isALogo === true) place = 'foto de perfil'; // «un logo para Facebook e Instagram»
    const onlyTurns = ONLY_TURNS_RE.test(part) && !isAnother;
    // One picture serves two places that publish the same size; «9:16» adds nothing to a story, nor «vertical» to a flyer.
    const last = formats[formats.length - 1];
    // «una portada y un flyer para mi bar, Facebook @mibar»: that cover may be the one of the page.
    const itself = new RegExp(`^${NETWORKS}`).test(part) && part.includes('@') ? formats.findIndex((one) => one.name && format.name.startsWith(`${one.name} de `)) : -1;
    if (itself >= 0) {
      formats[itself] = format;
      continue;
    }
    // «un flyer y un afiche, en A5 y A3», «una tarjeta y un logo, tarjeta de 9x5 cm»: the sizes of those two. «Un banner cuadrado y un logo» are two.
    const same = formats.find((one) => (isSameSize(one, format) && !areTwoDesigns(one, format) && !(isByItself && areTwo(one, format) && !areAlike(one, format) && !sheet(part) && !measured(part)))
      || (!format.name && !format.exact && !isAnother && one.name && sameShape(one, format) && !A_PICTURE_RE.test(part))
      || (onlyTurns && one === last && one.name && orientationOf(one) === orientationOf(format))
      || (isTheSheetOf(format, one) && !isAnother && !spokenShape(part) && !measured(part)?.exact && saysTheSheet(part)));
    if (!those.format && COUNTED_RE.test(part)) Object.assign(those, { format: same || format, words: part.replace(FIRST_OF_THEM_RE, '$1').slice(PIECE_RE.exec(part)?.index || 0), isOneOfThem: FIRST_OF_THEM_RE.test(part) }); // «3 banners: uno para Facebook, otro…»
    if (!same) {
      // «una foto de ceviche para el menú de mi restaurante y otra para Facebook» are two.
      if (!formats.length && at > 0 && WHERE_IT_GOES_RE.test(part) && (isAnother || /^y$/.test(sign))) {
        const before = parts[at - 2];
        const itsPiece = isAnother && PIECE_RE.exec(before);
        const first = GOES_IN_A_MENU_RE.test(isAnother ? `${before} de ` : before) ? readOne('un menu')
          : itsPiece ? readOne(`un ${before.slice(itsPiece.index)}`) : isAnother && A_PICTURE_FOR_RE.test(before) && shape('', ...SHAPES.square);
        if (first && !isSameSize(first, format)) formats.push(first);
        areBoth = formats.length > 0;
      }
      formats.push(format);
      if (ITS_OWN_RE.test(part)) inScene = hasScene(part); // «un post con precio, una historia y un flyer» are three
      if (part.split(' ').every((word) => OPENING.has(word) || ALSO_OPENING.has(word) || PIECE_RE.test(word))) bare.add(format);
    } else if (!onlyTurns && !same.name.includes(format.name)) same.name = [same.name, format.name].filter(Boolean).join(', ');
  }
  if (!those.isOneOfThem && those.own > 1 && those.own === those.said && formats.length > those.own) formats.splice(formats.indexOf(those.format), 1);
  // «un menú, para redes sociales», «un menú, tipo post»: it is seen there, and not printed.
  if (formats.length === 2 && !areBoth && formats[0].name === 'menú' && !/\b(?:impri|impres|print)/.test(value) && /^(?:tipo|estilo|modo|como)\b/.test(parts[wasRead].replace(WHERE_IT_GOES_RE, 'como')) && asksOnlyForFormat(parts[wasRead])) formats.shift();
  // «portada y foto de perfil para mi Facebook»: both are for that page. «Un banner y una portada de Facebook» are two.
  const itsNetwork = formats.length > 1 && PLATFORMS.find(({ name }) => formats[formats.length - 1].name.endsWith(` de ${name}`));
  if (itsNetwork && itsNetwork.cover !== STORY && /^(?:portada|foto de perfil|miniatura) de /.test(formats[formats.length - 1].name)) {
    for (const one of formats.filter((format) => bare.has(format) && ['portada', 'foto de perfil', 'miniatura'].includes(format.name))) {
      const there = readOne(`${one.name} de ${itsNetwork.name}`.toLowerCase());
      const isThere = there && formats.some((other) => isSame(other, there));
      if (there && !(isThere && (PIECE_RE.test(parts[wasRead]) || /otr|another/.test(parts[wasRead - 1]) || ANOTHER_ONE_RE.test(parts[wasRead])))) formats.splice(formats.indexOf(one), 1, ...(isThere ? [] : [there]));
    }
  }
  // «un flyer, corte 2x1 los martes, teléfono 987654321», «un flyer, WhatsApp 987654321, en 9:16», «ponle 2x1 en pizzas y hazla 3x1»
  const whole = readOne(value === said ? value : withoutDoubtful(value, formats, ({ unit }) => !unit))
    || (formats.length ? formats.find(({ name }) => parts.some((part) => (!name || (saysTheSheet(part) && !/\baudi\b/.test(value))) && asksOnlyForFormat(part))) : null) || readOne(ofOneDesign(value));
  // «un flyer para mi bar, horizontal», «un flyer para mi bar, letras grandes, tamaño A4» are that flyer; «un flyer vertical, horizontal» are two.
  const isSure = !doubtfulWords(value, formats).length && !SELLS_RE.test(value); // «un flyer para vender una alfombra, 160x230 cm»
  const isMeasured = isSure && Boolean(measured(value)?.exact || sheet(value));
  const [only, second] = formats;
  const [turn, ...turns] = parts.map((part, at) => (at % 2 === 0 && (spokenShape(part) || measured(part) || sheet(part)) ? at : null)).filter((at) => at !== null);
  const isIts = (name) => !name || name === only.name || only.name.startsWith(`${name} de `);
  // «hazme un banner, medidas 2x1 metros»: it says nothing else that could be so large.
  const isAll = isMeasured || (turn > 0 && Boolean(measured(parts[turn])?.exact) && asksOnlyForFormat(text));
  const isAShape = turn > 0 && A_RATIO_ALONE_RE.test(parts[turn].trim()) && !doubtfulWords(value, formats).length; // «un post para vender polos, 4:5»: nothing for sale measures that
  // «hazme un post, 1:1» is one, and «en historia, 1:1», «pásala a historia, 4:5» are two.
  const isOrdered = () => /\b(?:una?|one|1|(?:make|create|design|generate|draw|need|want|me) an?) (?:[a-z]+ )?$/.test(parts[0].slice(0, PIECE_RE.exec(parts[0])?.index || 0));
  // «un flyer, formato historia, formato cuadrado» are two: what goes to a story is not square.
  const isForAStory = turn > 1 && Boolean(only) && sameShape(only, { width: STORY[0], height: STORY[1] }) && saysItsPlace(parts[turn - 2]);
  const isAnotherPiece = turn > 1 && Boolean(only) && PIECES.some(({ re, format }) => format.name !== only.name && parts[turn].search(re) >= 0); // «un logo, flyer A5»
  const isTurned = formats.length === 2 && !turns.length && !isForAStory && !isAnotherPiece && (parts[turn - 1] === ',' || (parts[turn - 1] === 'y' && /^que (?:sea|quede|este) /.test(parts[turn]))) && Boolean(only.name) && !A_PICTURE_RE.test(parts[turn])
    && (ONLY_TURNS_RE.test(parts[turn]) ? isIts(second.name) && whole?.name === only.name
      : (isSure || isAll || isAShape) && (!spokenShape(parts[turn]) || measured(parts[turn])) && (isIts(second.name) || [measured(parts[turn])?.name, sheet(parts[turn])?.name].includes(second.name)) && (isAll || whole?.name === only.name) && (measured(parts[turn])?.exact || sheet(parts[turn]) || !asksOnlyForFormat(text) || isOrdered()));
  if (formats.length > 1 && !isTurned) return (saidOfThem ? saidOfThem(formats) : formats).slice(0, MOST_FORMATS);
  if (formats.length === 1 && isOnlyACall && !isMeasured && !(whole && (only.name ? whole.name.includes(only.name) : !whole.name))) return formats;
  if (!whole && wantsEveryFormat(value)) return EVERY_FORMAT;
  // «un banner para mi web de diseño, logos, tarjetas» is that banner.
  if (formats.length === 1 && only.name && whole?.name && !whole.name.includes(only.name) && !measured(value) && !sheet(value) && (isSold || only.name.includes(' de ') || PIECES.some(({ format }) => format.name === whole.name))) return formats;
  return whole ? [formats[0]?.name.includes(whole.name) ? { ...whole, name: formats[0].name } : whole] : [];
}

// ── File types ────────────────────────────────────────────────────────────

const FILE_TYPES = 'png|jpe?g|webp|avif|gif|tiff?|ico|svg|pdf';
const FILE_RE = new RegExp(`\\b(?:en|formato|archivo|como|a|extension|version|tipo|un|una|as|in|to)\\s+(?:(?:formato|archivo|un|una|a|an)\\s+){0,4}\\.?(${FILE_TYPES})\\b|\\.(${FILE_TYPES})\\b|\\b(${FILE_TYPES})\\s*(?:por favor|porfavor|porfa|please|transparente|sin fondo)?\\s*[.!]?$`);

const ALSO_FILE_RE = new RegExp(`\\b(${FILE_TYPES})\\s*(?:,|y|e|and|o|\\+|/)\\s*(?:(?:en|un|a|tambien)\\s+){0,4}(?=\\.?(?:${FILE_TYPES})\\b)|(?<=\\b(?:${FILE_TYPES})\\s*(?:,|y|e|and|o|\\+|/)\\s*(?:(?:en|un|a|tambien)\\s+){0,4}\\.?)(${FILE_TYPES})\\b`, 'g');

const VECTOR_RE = /\ben (?:formato |archivo )?vector(?:es|ial(?:es)?|izad[oa]s?)?\b|\b(?:formato|archivo) vectorial\b|\bvectori(?:za|zar|zado|zada|zalo|zala|ce|zame|zamelo|zamela|zarlo|zarla)\b|\bvectori[sz]e\b/;
// Types that are not made here, and the one that the same programs open.
const SAME_USE = { ai: 'svg', eps: 'svg', cdr: 'svg', psd: 'png', bmp: 'png', heic: 'jpg', heif: 'jpg' };
const OTHER_FILE_RE = new RegExp(`(?:\\b(?:en|formato|archivo|extension)\\s+(?:(?:formato|archivo)\\s+)?\\.?|\\.|,\\s*|\\b(?:${FILE_TYPES})\\s+(?:y|e|o)\\s+)(${Object.keys(SAME_USE).join('|')})\\b`, 'g');
const ONLY_A_FILE_RE = new RegExp(`^(?:(?:en|un|una|a|tambien|formato|archivo)\\s+)*\\.?(?:${FILE_TYPES}|${Object.keys(SAME_USE).join('|')})(?:\\s+(?:por favor|porfavor|porfa|please))?[.!]?$`);
const otherFiles = (value) => [...new Set([...value.matchAll(OTHER_FILE_RE)].map(([, type]) => type))];

/** «dámela en jpg» → ['jpg']; «el logo en png, svg y pdf» → the three; «en psd» → ['png']. */
function readFileTypes(text) {
  const value = plain(text);
  if (/\bgifs? animad[oa]s?\b|\banimated gifs?\b/.test(value)) return [];
  const match = value.match(FILE_RE);
  const named = match ? [match[1] || match[2] || match[3], ...[...value.matchAll(ALSO_FILE_RE)].map((also) => also[1] || also[2])] : [];
  if (VECTOR_RE.test(value)) named.push('svg');
  named.push(...otherFiles(value).map((type) => SAME_USE[type]));
  return [...new Set(named.map((type) => type.replace('jpeg', 'jpg').replace('tiff', 'tif')))];
}

/** Said under the picture: «SVG en lugar de AI». */
const replacedFiles = (text) => otherFiles(plain(text)).map((type) => `${SAME_USE[type].toUpperCase()} en lugar de ${type.toUpperCase()}`).join(', ');

/** What the image model has to know of the files that will be made from its picture. */
const fileNote = (types) => (types.includes('svg')
  ? 'It is delivered as a vector: flat solid colours, clean closed shapes and crisp edges, with no gradients, shadows, textures or photographic detail.'
  : '');

// What is left of a message once its format and its courtesies are gone.
// The ways to ask for it: «pásamela», «descargarla», «¿me la das?».
const ASKING_RE = /^(?:(?:pas|dej|cambi|transform|adapt|export|descarg|baj|guard|entreg|mand|envi|sac|us|redimension|ajust|recort|public|coloc|prepar|necesit)(?:a|as|ar|e|es)|da|das|dar|pon|poner|haz|hacer|convierte|convertir|sube|subir|imprime|imprimir|tener|tienes|puedes|podrias)(?:me|te|nos|le|les)?(?:la|lo|las|los)?$/;
const FILLER = words('ahora pero ya la lo las los el un una uno unos de del en a al para por con y e o que sea sean este esta esto estas esa ese eso misma mismo imagen imagenes foto fotos fotografia diseno picture image photo it this that same formato tamano medida medidas dimension dimensiones version archivo tipo extension proporcion relacion aspecto calidad quiero quisiera queria prefiero gustaria necesito puede impresion favor porfavor porfa please gracias perfecto perfecta genial excelente bien listo ok vale me gusta ultima ultimo asi solo tambien mejor como mi mis su se i want need give make turn into as the in to my for change convert export resize tan perfectamente todo quede quedo');

const everywhere = (re) => new RegExp(re.source, 'g');
/** All that a format is said with, in this order. */
const SAID_OF_A_FORMAT = [
  EVERY_FORMAT_RE, FINEST_RE, STORY_OF_RE, MEASURES_RE, RATIO_RE, new RegExp(`\\.?\\b(?:${FILE_TYPES}|${Object.keys(SAME_USE).join('|')})\\b`, 'g'), everywhere(VECTOR_RE),
  ...PLATFORMS.map(({ re }) => everywhere(re)), ...PLACES.map(([, re]) => re), ...PIECES.map(({ re }) => everywhere(re)), ...SHAPE_WORDS.map(([, re]) => re),
  everywhere(PIXELS_RE), new RegExp(`\\b(?:hoja|papel|carta|oficio|legal|tabloide|a[0-7]|redes|sociales|video|videos|canal|pagina|cuenta|perfil|rectangulo|${UNITS})\\b`, 'g'),
];
const LONGEST_FORMAT_REQUEST = 300;
/** «en 4:5», «dámela en jpg», «en 4K», «en todos los formatos»: nothing about what the picture shows. */
function asksOnlyForFormat(text, saidWith = SAID_OF_A_FORMAT) {
  if (String(text ?? '').length > LONGEST_FORMAT_REQUEST) return false;
  const value = plain(text);
  if (withoutAdded(value) !== value) return false; // «ponle las medidas y hazla vertical»
  if (!readNewFormat(text) && !readFileTypes(text).length && !readQuality(text) && !SCREEN_RE.test(value) && !wantsEveryFormat(value)) return false;
  return saidWith.reduce((rest, re) => rest.replace(re, ' '), value).replace(/[^a-z0-9 ]/g, ' ').split(' ').every((word) => !word || FILLER.has(word) || ASKING_RE.test(word));
}
// «fondo de pantalla del real madrid para mi compu»: the pattern of that piece reads through what it shows. «Tarjeta para mi mamá» and «menú para mi
// restaurante» say who it is for.
const SAID_PLAINLY = [everywhere(EATERY_MENU_RE), ...[GREETS_SOMEONE_RE, ...SAID_OF_A_FORMAT].map((re) => new RegExp(re.source.replace(/([^a-z])\\w\+/g, `$1(?:${[...FILLER].join('|')})`), 'g')), /\b(?:menus?|cartas?)\b/g];

const showsNothing = (text) => asksOnlyForFormat(text, SAID_PLAINLY);

const BY_ITS_SIZE = '\\d+(?:[.,]\\d+)? ?(?:x|por|by) ?\\d+(?:[.,]\\d+)?';
const PRINTED = `(?:${LISTED}|${HANGS}|cuadros?|murales|mural|vinil(?:o|es)?|postcards?)`;
const A_PIECE_OF_ITS_SIZE_RE = new RegExp(`^(?:(?:una?|el|la|mis?|an?|the|my|\\d{1,2}) )*(?:(?:menus?|caratulas?|brochures?|trifolds?|leaflets?|certificates?)\\b|${BY_ITS_SIZE} ${PRINTED}\\b|${PRINTED} (?:\\w+ ){0,2}?${BY_ITS_SIZE}\\b)`);
/** Whether the words say what the picture that there is has to be: «menú para mi local» and «banner 3x6 para mi taquería» are another one, with its own size. */
const changesTheCanvas = (text) => Boolean(readNewFormat(text)) && !A_PIECE_OF_ITS_SIZE_RE.test(plain(text));

/**
 * Whether the picture stays as it is, with every pixel, in another file or size:
 * «pásala a JPG», «en 1920 × 1080». «En 4K» asks for detail that it does not have.
 * @param {object|null} format  one of the formats of the message
 * @param {{ width: number, height: number }} current  the picture
 */
const onlyConverts = (text, format, current) => showsNothing(text) && (format
  ? !format.redesign && sameShape(format, current) && (!format.exact || format.width <= 2 * current.width)
  : readFileTypes(text).length > 0);

// ── What other code needs to know of a format ─────────────────────────────

const KNOWN_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9'];

/** The ratio of a list that is closest to these proportions. */
function nearestRatio({ width, height }, ratios = KNOWN_RATIOS) {
  const wanted = Math.log(width / height);
  const distance = (ratio) => {
    const [w, h] = ratio.split(':').map(Number);
    return Math.abs(Math.log(w / h) - wanted);
  };
  return ratios.reduce((best, ratio) => (distance(ratio) < distance(best) ? ratio : best));
}

// ── Quality ───────────────────────────────────────────────────────────────

/** '4K', '1K' (a draft) or null. «Comida rápida» says nothing of the picture. */
function readQuality(text) {
  const value = plain(text);
  if (RESOLUTION_RE.test(value) || FINEST_RE.test(value)) return '4K';
  return DRAFT_RE.test(value) ? '1K' : null;
}

/** The shape that suits the picture, with as many pixels as «4K» asks for. */
function withPixelsOf(fine, { width, height }) {
  const scale = fine.width / Math.max(width, height);
  return { name: fine.name, width: Math.round(width * scale), height: Math.round(height * scale), exact: true };
}

const orientationOf = ({ width, height }) => (width === height ? 'square' : width > height ? 'landscape' : 'portrait');

/** Whether a picture fills the other without losing more than a hair of it. */
const sameShape = (a, b) => Math.abs(Math.log((a.width / a.height) / (b.width / b.height))) < 0.02;

const divisor = (a, b) => (b ? divisor(b, a % b) : a);

/** The exact ratio in whole numbers: «4:5» for 1080 × 1350. */
function wholeRatio({ width, height }) {
  const scale = Number.isInteger(width) && Number.isInteger(height) ? 1 : 100;
  const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
  const by = divisor(w, h);
  return `${w / by}:${h / by}`;
}

/** The ratio as people say it: «16:9», «2.63:1». */
function ratioName({ width, height }) {
  const known = nearestRatio({ width, height }, [...KNOWN_RATIOS, '4:5', '5:4', '21:9', '1:2', '2:1', '3:1', '4:1']);
  const [w, h] = known.split(':').map(Number);
  if (Math.abs(Math.log(width / height / (w / h))) < 0.015) return known;
  const long = (value) => String(Math.round(value * 100) / 100);
  return width > height ? `${long(width / height)}:1` : `1:${long(height / width)}`;
}

const SHAPE_NAMES = { square: 'square', portrait: 'vertical', landscape: 'horizontal' };

/** For an image model: «horizontal 16:9 (miniatura de YouTube)». */
const canvasName = (format) => `${SHAPE_NAMES[orientationOf(format)]} ${ratioName(format)}${format.name ? ` (${format.name})` : ''}`;

/** For a person: «miniatura de YouTube · 1280 × 720». A plain ratio is seen by itself. */
function formatLabel(format) {
  if (!format?.name && !format?.exact) return '';
  if (format.anyShape) return format.name; // its shape is not known yet
  return [format.name, format.exact ? `${format.width} × ${format.height}` : ratioName(format)].filter(Boolean).join(' · ');
}

// ── More than one way to read it ──────────────────────────────────────────

// «2x1» and «lleva 3x2» are offers as often as shapes, «ganó 3:1» a score, «Juan 3:5» a verse and «misa 9:20» a time.
const OFFERS = new Set(['2:1', '3:1', '4:1', '3:2', '4:3']);
const ALSO_SAID = new Set(['1:2', '2:1', '1:3', '3:1', '1:4', '4:1', '3:5', '5:3', '5:7', '7:5', '5:8', '8:5', '9:18', '9:20', '10:16', '16:10']);
const CALLED_SHAPE_RE = /\b(?:formato|proporcion|relacion|aspecto|ratio|tamano|medidas?|mid[ae]n?|dimension(?:es)?|size|aspect|horizontal|vertical|sea)(?: (?:de|es|en|sea|of|aspecto|ratio))*[ :]*$/;
const TURNED_RE = new RegExp(`^ ?(?:horizontal|vertical|apaisad[oa]|panoramic[oa]|landscape|portrait|${UNITS})\\b`);
const PRINT_RE = /\b(?:vallas?|gigantografias?|lonas?|pancartas?|pasacalles?|banners?|posters?|afiches?|carteles|cartel|letreros?|cuadros?|murales|mural|lienzos?|impresion(?:es)?)(?: \w+)? (?:de|en) $/; // «una lona de 3x2 metros»
const ITS_OWN_SIZE_RE = new RegExp(`\\b${HANGS}(?: de)? $`); // «una pancarta de 3x1», «un banner 2x1 clases de zumba»
const SOLD_RE = /\b(?:vend|alquil|remat|sell)\w* (?:[a-z]+ ){1,5}(?:de|of)? ?$/; // «vendo cuadros de 20x30 cm»
const SWAPPED_RE = /\b(?:cambia|reemplaza|sustituye|change|replace)\w* (?:el |la |the )?(?:promo(?:cion)? |oferta |offer )?\d ?x ?\d (?:por|a|con|to|with|for) (?:el |un |the |a )?\d ?x ?\d\b|\b(?:pon|agreg|anad|cambi|quit|borr|add|put|remove)\w* (?:el|the) \d ?x ?\d$/; // «cambia el 2x1 por 3x1», «ponle el 2x1»; and not «prefiero el 4x3»

// «fondo de pantalla para celular» is a wallpaper; «una foto de un celular en la mesa» shows a phone.
const DEVICE_RE = new RegExp(`\\b(?:${PHONE}|${DESKTOP}|tablet|ipad|tv|televisor|television|tele)\\b`, 'g');
const FOR_A_DEVICE_RE = /\b(?:(?:fondos?|wallpapers?|pantallas?|lock ?screens?)(?: de (?:pantalla|escritorio|bloqueo))?|para|for|formato|tamano)(?: (?:de|del|para|for|el|la|mi|tu|un|una|my|the|a))* $/;
const ON_A_DEVICE_RE = /^(?:fondo de (?:celular|escritorio|tableta)|pantalla)\b/;

/** What these rules take as a format and may be words of the design, the size of what it sells («un terreno de 10x20 metros») or something seen in it. */
function doubtfulWords(text, read) {
  const value = plain(text);
  const found = (re, format, isDoubtful) => [...value.matchAll(re)].map((match) => ({ index: match.index, said: match[0], ...format(match) }))
    .filter((one) => isDoubtful(one, justBefore(value, one.index), justAfter(value, one.index + one.said.length)));
  const metres = found(MEASURES_RE, (match) => ({ width: number(match[1]), height: number(match[3]), unit: match[4] || match[2] }), ({ unit }, before) => unit && !PRINT_RE.test(before) && (unitOf(unit) === 'm' || (unitOf(unit) !== 'px' && SOLD_RE.test(before) && !CALLED_SHAPE_RE.test(before))));
  const ratios = found(RATIO_RE, (match) => ({ width: number(match[1]), height: number(match[2]) }), ({ width, height, said }, before, after) => (
    RATIOS.has(`${width}:${height}`) && (said.includes(':') ? ALSO_SAID : OFFERS).has(`${width}:${height}`) && !CALLED_SHAPE_RE.test(before) && !HAS_THAT_SIZE_RE.test(before) && !TURNED_RE.test(after) && !(ITS_OWN_SIZE_RE.test(before) && !GOODS_NEXT_RE.test(after))));
  const [screen] = read.filter(({ name }) => ON_A_DEVICE_RE.test(name));
  const devices = screen ? found(DEVICE_RE, () => ({ width: screen.width, height: screen.height, isDevice: true }), (one, before, after) => !FOR_A_DEVICE_RE.test(before) && !/^ (?:backgrounds?|wallpapers?)\b/.test(after)) : [];
  return [...(metres.length ? metres : ratios), ...devices].sort((one, other) => one.index - other.index);
}

/** The message without its doubtful words, or only without the ones that are no format. */
function withoutDoubtful(text, read, isWritten = () => true) {
  const value = plain(text);
  const cuts = doubtfulWords(text, read).filter(isWritten);
  return [...cuts, { index: value.length }].map(({ index }, at) => value.slice(at ? cuts[at - 1].index + cuts[at - 1].said.length : 0, index)).join(' ');
}

const ONLY_ITS_FORMAT_RE = /^(?:para|for|en|in|formato|format|tamano|size|como|as|version|que sea|hazl[ao]|ponl[ao])\b/;
const GREETS_RE = /^(?:hola|holi|buen[oa]s?|dias|tardes|noches|que tal|saludos|gracias|por favor|porfa(?:vor)?|please|hi|hello|hey|[ .!¡])+$/;
const ORDERS_RE = /^(?:(?:por favor|porfa(?:vor)?|please|me|nos|i|we|can you|could you|puedes?|podrias?) )*(?:quier|quisier|neces|ocup|dese|haz|hac|crea|gener|disen|dibuj|elabor|prepar|dame|want|need|make|create|design|draw|give)/;
/** «una mujer con un sombrero y un cartel», «ponle globos y una tarjeta»: what only a later part names may be in the scene. */
function isNamedLater([only], text, readOne) {
  const reads = (part) => [part, `para ${part}`, ofOneDesign(part)].some((said) => Boolean(readOne(said)));
  const [opening, ...rest] = withoutCalls(plain(text)).split(NEXT_PART_RE).filter((part, at) => part && at % 2 === 0 && !GREETS_RE.test(part) && !ONLY_PIXELS_RE.test(part));
  return Boolean(only.name && !/^(?:[48]K|(?:Full )?HD)$/.test(only.name) && opening) && !reads(opening) && !rest.some((part) => reads(part) && (ORDERS_RE.test(part) || (ONLY_ITS_FORMAT_RE.test(part) && asksOnlyForFormat(part))));
}

// «usa esta foto para un flyer»: they have that one.
const THEY_HAVE_RE = /\b(?:est[aeo]s?|es[aeo]s?|el|l[ao]s?|mis?|tus?|the|this|these|that|my|your|te (?:mando|envio|paso|dejo|adjunto|comparto)|adjunto|subi) (?:(?:\d{1,2}|dos|tres|cuatro|cinco|una?|nuev[oa]s?|mism[oa]s?) )?[a-z]+/g;
/** «un logo para mi flyer», «3 fotos para mi afiche»: these rules take the flyer, and what they want may be the logo that goes there. */
const isWhereItGoes = ([only], quiet) => Boolean(only?.dpi && only.redesign && !only.name.startsWith('portada'))
  && PIECES.some(({ re, format }) => format.name === only.name && isAPicture(whatIsForThat(quiet, re).replace(THEY_HAVE_RE, ' ')));
const AND_A_TALE_RE = /(?:,|\b(?:y|e|mas)) (?:una|otra) historia (?:del?|sobre)\b/; // «un afiche y una historia del Día de la Madre»

/**
 * Every canvas that the words name, also where these rules do not count it: «haceme un flyer y una historia», «3 historias y 1 post».
 * They are only offered: whoever is asked leaves out what is seen or sold.
 */
function namedAnywhere(text) {
  let value = withoutCalls(plain(text)).replace(/\bhistorias?\b(?! (?:de|del|sobre|acerca)\b)/g, 'reel');
  const places = PLACES.flatMap(([, re]) => value.match(re)?.[0] || []);
  const onNetworks = PLATFORMS.flatMap(({ re }) => { const [network] = re.exec(value) || []; return network ? places.map((place) => onPlatform(`${place} de ${network}`)) : []; });
  const pieces = PIECES.flatMap(({ re, when, format, redesign }) => {
    if (when && !when(value)) return [];
    const rest = value.replace(re, ' ');
    if (rest === value) return [];
    value = rest; // «tarjeta de presentación» is no other «tarjeta»
    return [{ ...format, ...(redesign ? { redesign } : {}) }];
  });
  return [...onNetworks.filter(Boolean).map(tidy), ...pieces];
}

const OF_THE_LOGO_RE = /\b(?:el|mi|este|the|my|this) (?:(?:mismo|same) )?logo (?:mas )?(?:vertical|horizontal|cuadrado|apaisado|square)\b/;
// «hazla cuadrada, para Instagram» may be one; «en historia y 1:1» are two.
const AND_RE = /\b(?:y|e|and|mas|plus|tambien|ademas|also)\b|[+&/;]/;
const sameCanvas = (one, other) => (areTwo(one, other) || (one.exact && other.exact && !(one.name && one.name === other.name)) ? isSameSize(one, other) && !areTwoDesigns(one, other) : sameShape(one, other)); // a story in 4K is that story

/** «un flyer, tamaño A4, para Facebook»: a piece, and then only its size and its place. */
function isOnePiece(value) {
  const [piece, ...rest] = value.split(NEXT_PART_RE);
  return PIECE_RE.test(piece) && rest.length > 0 && rest.every((part, at) => (at % 2 === 0 ? part === ',' : WHERE_IT_GOES_RE.test(part)));
}

/**
 * The formats of a message (`read`: a picture is painted on each) and, when the sentence may mean something
 * else, every canvas that it may be about (`all`, first those): «un flyer y un post» are two, «un flyer, 2x1 en
 * cervezas» is one, «happy hour 2x1» may be an offer. Whoever understands it says which (format-judge.js).
 *
 * @returns {{ read: PictureFormat[], all: PictureFormat[]|null, whole: PictureFormat|null }}
 *   `all` is null when nothing is open; `whole`: the message read as one picture, which knows the name of its shape
 */
function formatReadings(message, reader, editing = reader !== readFormat) {
  const text = listed(withoutShown(editing ? changeIn(message) : message));
  const readOne = remembering(reader);
  const read = readFormats(text, readOne, editing);
  const [said, calls] = [plain(text), []];
  const quiet = withoutCalls(said, calls);
  const whole = readOne(quiet);
  const isShapeOfOne = read.length === 2 && read.some(({ name }) => !name) && read.some(({ name }) => name) && !AND_RE.test(plain(text));
  // «un banner con mi logo y un flyer»: that flyer may be another one.
  const isMissing = (part) => { const its = ITS_OWN_RE.test(part) && readOne(part); return Boolean(its?.name) && !read.some((one) => sameCanvas(one, its) || one.name.includes(its.name)); };
  const goesThere = read.length === 1 && isWhereItGoes(read, quiet);
  const open = doubtfulWords(text, read);
  // «una historia de mi barbería, en 1080p», «un afiche y una historia del Día de la Madre», «una infografía para historia»: told, or the one of the phone
  const saysNoPiece = read.every(({ name }) => !name || /^(?:Full HD|[48]K)$/.test(name));
  const mayBeAStory = !read.some(({ name }) => name.startsWith('historia')) && (STORY_OF_RE.test(quiet) || (saysNoPiece ? TALE_RE.test(quiet) : AND_A_TALE_RE.test(quiet) || FOR_A_CLASS_RE.test(quiet)));
  const isSeen = open.some(({ isDevice }) => isDevice) && !ON_A_SCREEN_RE.test(said.replace(/\bcon (?:el |un )?fondo\b/g, ' ')); // «un flyer con la foto de un celular»
  if (read === EVERY_FORMAT || (read.length && asksOnlyForFormat(text) && !isShapeOfOne && !goesThere && !isSeen && !SWAPPED_RE.test(plain(text)) && !mayBeAStory && !(read.length > 1 && isOnePiece(quiet)) && !quiet.split(NEXT_PART_RE).some((part, at) => at > 0 && at % 2 === 0 && isMissing(part)))) return { read, all: null, whole };
  const mayBeOfWhatIsAdded = read.length === 1 && new RegExp(`${EACH} (?:para|for) `).test(quiet);
  const isOpen = open.length > 0;
  const without = isOpen ? readFormats(withoutDoubtful(text, read), readOne, editing) : [];
  // Each part, sentence and line by itself: «Crea un flyer. También quiero un post», «- Un logo⏎- Un flyer», «un flyer más una historia».
  const inPlace = withItsPlace(quiet, readOne);
  const sentences = (inPlace === quiet && !quiet.includes(EACH) && !calls.some((call) => IS_SHOWN_RE.test(call)) ? String(text) : inPlace).split(/\n+|[.,;+]{1,8}(?=\s|$)|\s(?:y|e|and|m[aá]s(?=\s+(?:una?|\d{1,2}|dos|tres|cuatro|cinco)\s))\s/i).map((part) => withoutCalls(plain(part.replace(/^[^\p{L}\d]+/u, ''))).replace(/\b(?:\d{1,2}|dos|tres|cuatro|cinco|seis) (?=historias\b)/, 'una '));
  const parts = sentences.filter((part) => !ONLY_PIXELS_RE.test(part))
    .flatMap((part) => [readOne(part), AN_AD_RE.test(part) ? readOne('un post') : null, isOpen ? readOne(withoutDoubtful(part, read)) : null].filter((one) => one && !(read.length === 1 && saysTheSheet(part) && isTheSheetOf(one, read[0]))))
    .filter((one) => one && (one.name || !read.some((format) => orientationOf(format) === orientationOf(one))));
  const all = [...read];
  // «un banner para mi bar, Facebook: @mibar» may be the one of that page.
  const ofTheirPages = PLATFORMS.filter(({ re }) => !re.test(quiet) && calls.some((call) => re.test(call) && !ONLY_TO_CALL_RE.test(call))).flatMap(({ name }) => read.filter((one) => one.name === 'portada' || (one.name === 'publicación' && name === 'TikTok')).map((one) => readOne(`${one.name} de ${name}`)));
  // «un flyer para mi bar, horizontal» offers no standing one.
  const itsOwn = read.length === 1 && spokenShape(said) ? read[0] : null;
  const forNoPlace = readOne(withoutCalls(said, [], true)); // «un post, TikTok @luna»
  const itsStory = mayBeAStory ? readOne('una historia') : null;
  const [, forHistory] = MAY_BE_A_CLASS_RE.exec(quiet) || [];
  const itself = forHistory ? readOne(quiet.replace(forHistory, '')) : null;
  // «un letrero de 3 por 2 para mi lavandería»: that offer, or the size of the sign.
  const bySize = OFFER_SAID_RE.test(quiet) ? readOne(quiet.replace(OFFER_SAID_RE, '$1x$2')) : null;
  // «una portada de Facebook para mi tienda y un diseño para bolsas»: one more picture, or what that cover shows.
  const [itsPlace] = read.length === 1 ? /^(?:portada|publicación)\b/.exec(read[0].name) || [] : [];
  const beside = itsPlace && quiet.split(NEXT_PART_RE).some((part, at) => at > 0 && at % 2 === 0 && (ANOTHER_PICTURE_RE.test(part) || (ITS_OWN_RE.test(part) && FOR_SOMETHING_OF_THEIRS_RE.test(part)))) ? readOne(itsPlace === 'portada' ? 'una portada' : 'un post') : null;
  // «pon el logo horizontal»: something in the picture, or its new shape
  const saidShape = read.length < 2 && (spokenShape(quiet, true, true) || (editing && OF_THE_LOGO_RE.exec(plain(message))?.[0] && spokenShape(OF_THE_LOGO_RE.exec(plain(message))[0], true, true)));
  const itsShape = saidShape ? tidy(turned(read[0] || shape('', ...SHAPES[saidShape]), saidShape)) : null;
  // «hazla para mi menú», «la necesito para mi carátula»: that sheet, or a photo that goes there
  const itsSheet = !read.length ? [MENU_RE, SCHOOL_COVER_RE].filter((re) => FOR_THAT_RE.test(justBefore(quiet, Math.max(quiet.search(re), 0))) && !isAPicture(whatIsForThat(quiet, re))).map((re) => readOne(`en ${quiet.match(re)[0]}`))[0] : null;
  for (const other of [...without, ...parts, whole, ...ofTheirPages, forNoPlace, itsStory, itself, itsSheet, itsShape, bySize, beside].filter(Boolean)) {
    if (!(itsOwn?.name.includes(other.name) && isTheSheetOf(itsOwn, other)) && !all.some((one) => sameCanvas(one, other))) all.push(other);
  }
  if (read.length ? all.length < 2 && !(isOpen && !without.length) && !goesThere && !mayBeOfWhatIsAdded && !isNamedLater(read, text, readOne) : !all.length) return { read, all: null, whole };
  // «ponles un sombrero y un cartel, en 4K»: that size, with no poster.
  const inPixels = sentences.filter((part) => ONLY_PIXELS_RE.test(part)).map(readOne).filter(Boolean);
  for (const other of [...inPixels, ...namedAnywhere(text)]) if (!all.some((one) => sameCanvas(one, other) || (other.name && one.name.startsWith(`${other.name} de `)))) all.push(other);
  return { read, all: all.slice(0, 2 * MOST_FORMATS), whole };
}

/** The formats that they want, of `all`: one alone has the name of its piece («volante · 9:16») and lies as it does. */
function formatsPicked(picks, { all, whole }) {
  const picked = picks.map((at) => all[at]).filter(Boolean);
  const [only] = picked;
  return picked.length === 1 && whole && (sameCanvas(only, whole) || (only.name === whole.name && isTheSheetOf(only, whole))) ? [whole] : picked;
}

// The ones that take the longest to prepare, for warm-readers.js.
const COSTLY = [ENDS_WITH_A_PIECE_RE, AT_ITS_PIECE_RE, PIECE_RE, ...PUTS_A_SHAPE, APART_RE, MADE_OF_IT_RE, FROM_THIS_RE, HOW_IT_IS_RE, TO_CALL_RE, SHAPES_IT_RE, WANTED_FOR_RE, LISTED_STORY_RE, ADDS_RE, FORMAT_TO_RE, SHAPE_OF_A_THING_RE, ENDS_IN_A_SHAPE_RE,
  ENDS_ITS_LIST_RE, THE_NEXT_ONE_RE, IN_SEVERAL_PLACES_RE, FROM_ONE_RE, STORY_OF_RE, HANGS_EXACTLY_RE, HOW_TO_FIND_RE, TURN_THIS_RE, TO_THEIR_PAGE_RE, THIS_AS_RE, ANOTHER_SCREEN_RE, PUT_ON_IT_RE, COUNTED_RE, THE_ONE_OF_A_NETWORK_RE, ...PIECES.map(({ re }) => re), ...WHERE_IT_IS_SEEN.map(({ re }) => re)];

module.exports = {
  readFormat, readNewFormat, readFormats, readFileTypes, replacedFiles, fileNote, readQuality, asksOnlyForFormat: showsNothing, changesTheCanvas, onlyConverts, formatReadings, formatsPicked, withoutDoubtful, changeIn, withPixelsOf,
  nearestRatio, sameShape, wholeRatio, orientationOf, canvasName, formatLabel, KNOWN_RATIOS,
  // How it reads, for format-doubts.js.
  READER: { COSTLY, plain, withoutShown, BOOKS, sameCanvas, namedAnywhere, OPENING, ALSO_OPENING, FILLER, SHAPE_WORDS, MEASURES_RE, RATIO_RE, RATIOS, PIECES, PLACES, PLATFORMS, PIECE_RE, PHONE, DESKTOP },
};
