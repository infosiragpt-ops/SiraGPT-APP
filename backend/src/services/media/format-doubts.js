'use strict';

/**
 * Words that name a canvas and may be about something else: «vendo puertas de 90x210, hazme un anuncio», «un flyer para mi auto con techo
 * panorámico», «tarjetas madre, hazme un post», «flyer con menú y logo». picture-format.js reads the words of a canvas and knows nothing
 * of what people sell or show, and no list of things would ever be whole. What is said where nobody asks for a canvas becomes a question
 * for the model that the person chose (format-judge.js); without its answer the picture is the one that the rules read.
 */

const pictureFormats = require('./picture-format');
const { readFormat, readFormats, changeIn, READER } = pictureFormats;
const { plain, withoutShown, BOOKS, sameCanvas, namedAnywhere, OPENING, ALSO_OPENING, FILLER, SHAPE_WORDS, MEASURES_RE, RATIO_RE, RATIOS, PIECES, PLACES, PLATFORMS, PIECE_RE, PHONE, DESKTOP } = READER;

const OTHER = 'otra_cosa';
const anywhere = (re) => new RegExp(re.source, 'g');
const NETWORKS_RE = new RegExp(PLATFORMS.map(({ re }) => re.source).join('|'));
const GOODS_NEXT_RE = /^ (?:\d+ )?(?:(?:pro|max|plus|ultra|mini) )*(?:usad|nuev[oa]s?\b|seminuev|sellad|reacondicionad|en venta|a la venta|liberad|de \d+ ?gb|\d+ ?gb|\$|s\/)/;
const NETWORKS = PLATFORMS.map(({ re }) => anywhere(re));
const NAMED = [...PLACES.map(([, re]) => re), ...PIECES.map(({ re }) => anywhere(re)), /\bredes(?: sociales)?\b/g];

const PICTURE_RE = /^(?:fotos?|fotografias?|imagen(?:es)?|images?|pictures?|photos?|disenos?|designs?|dibujos?|drawings?|ilustracion(?:es)?|illustrations?|fondos?|backgrounds?|wallpapers?|cuadros?|lienzos?|canvas|plantillas?|templates?|laminas?|hojas?|papel|paper|sheets?|prints?|artes?|publicidad|anuncios?|avisos?|ads?|pinturas?|paintings?|retratos?|portraits?|paisajes?|landscapes?|renders?|collages?|pantallas?|screens?|etiquetas?|labels?|murales|mural|vinil(?:es|os?)?|backings?|telon(?:es)?|pendon(?:es)?|rotulos?|mantas?|roll|ups?|cards?|a[0-7]|carta|oficio|marcos?|frames?)$/;
const says = (word) => PICTURE_RE.test(word) || NETWORKS_RE.test(word) || PIECE_RE.test(word) || PIECE_RE.test(`un ${word}`);

/** What a word hangs on: «mesa» in «una mesa cuadrada». Empty when only the order comes before, or when a new part starts there. */
function hangsOn(before) {
  const words = before.trimEnd().split(/\s+/).filter(Boolean);
  while (words.length) {
    const word = words.pop();
    if (/[,;.:|()+/]$/.test(word)) return '';
    if (!(OPENING.has(word) || ALSO_OPENING.has(word) || FILLER.has(word) || /^[\d.,:x]+$/.test(word) || /^(?:y|e|and|o|x|mide|miden|mida|aprox\w*|de|tamano)$/.test(word))) return word;
    // «un diseño moderno horizontal», «una foto cuadrada»
    if (PICTURE_RE.test(word)) return '';
  }
  return '';
}
// «en vertical», «formato 1:1», «que sea cuadrada», «hazla panorámica»
const CALLED_RE = /(?:^|[^a-z])(?:en|a|formato|format|proporcion|relacion|aspecto|aspect|ratio|orientacion|orientation|modo|version|sea|quede|into|to|in|(?:haz|hac|pon|deja|vuelv|pas|conviert|quier|necesit|pod|pued)\w*|mas|todo)(?: (?:de|en|a|la|lo|el|un|una|formato|modo|aspecto))* ?:? ?$/;
const AT_THE_END_RE = /^ ?(?:$|[,.;:!?)]|(?:por favor|porfa\w*|please|gracias)\b)/;
const IS_THE_SIZE_RE = /\b(?:tamano|medidas?|size|dimension(?:es)?)(?: (?:de|es|son))? ?:? ?$/;
const PIECE_NEXT = PIECES.map(({ re }) => re.source).join('|');
const OF_A_PIECE_RE = new RegExp(`^ ?(?:(?:cm|in|inch|inches|ft|feet|m) )?(?:(?:${PLATFORMS.map(({ re }) => re.source).join('|')}|[a-z]+) )?(?:${PIECE_NEXT}|(?:images?|pictures?|photos?|prints?|portraits?|ads?|canvas|designs?)\\b)`); // «square instagram post», «16x20 canvas print»
/** «una lona de 3x2», «imagen vertical», «…, 9:16»: what comes before or after says that it is the canvas. */
const isOfThePicture = (before, after) => !/\bunas $/.test(before) && (CALLED_RE.test(before) || (IS_THE_SIZE_RE.test(before) && (AT_THE_END_RE.test(after) || !SOLD_RE.test(before))) || !hangsOn(before) || says(hangsOn(before)) || OF_A_PIECE_RE.test(after)); // «uñas cuadradas»
// «un letrero para mi bar 100x50 cm», «etiquetas redondas de 4x4 cm», «póster científico de 90x120»: what is printed is said with its size, close to it or at the end.
const PRINTED = 'vallas?|gigantografias?|lonas?|mantas?|pendon(?:es)?|pancartas?|rotulos?|letreros?|banners?|cartel(?:es)?|afiches?|posters?|cuadros?|murales|mural|vinil(?:o|es)?|roll ?ups?|signs?|stickers?|pegatinas?|etiquetas?|labels?|tarjet(?:a|ita)s?|invitacion(?:es)?|postal(?:es)?|calendarios?|diplomas?|certificados?|separador(?:es)?|recuerdos?|laminas?|menus?|boletos?|cupon(?:es)?|vales?';
const HANGS_RE = /^(?:(?:hazme|crea|creame|disena|disename|quiero|necesito|haz|dame|una?|la|el|mi|an?|the|make|design) ){0,4}(?:vallas?|gigantografias?|lonas?|mantas?|pendon(?:es)?|pancartas?|rotulos?|letreros?|banners?|cartel(?:es)?|afiches?|posters?|cuadros?|murales|mural|vinil(?:o|es)?|roll ?ups?|signs?)\b/;
const PRINTED_NEAR_RE = new RegExp(`\\b(?:${PRINTED})(?: (?!(?:para|for|con|with|y|que)\\b)[a-z]+){0,4} $`);
const PRICE = '(?:(?:\\$|s\\/\\.?) ?\\d|\\d+(?:[.,]\\d+)? ?(?:soles|pesos|dolares|euros|lucas|bs|bolivianos)\\b)';
// By its last digit: a long number is looked at once.
const SOLD_RE = /\b(?:vend\w*|ventas?|alquil\w*|remat\w*|oferta|precios?|sell\w*|sale|rent\w*)\b|(?:\$|s\/\.?) ?\d|\d ?(?:soles|pesos|dolares|euros|lucas|bs|bolivianos)\b/;
// «flyer de cuadros personalizados 30x40 a 45 soles», «flyer fotos 10x15 a 1 sol»: the size of each one. «Un letrero de 60x40 $10 el agua» is that sign.
const PRICED_NEXT_RE = new RegExp(`^ ?(?:(?:cm|in|pulgadas|m|mts?) ?)?(?:(?:c/u|cada un[oa]|mil|unidades|impres[oa]s?|a|por|desde|solo|x) ?){0,4}(?:${PRICE}|\\d+ sol\\b)`);
const THEIRS_BEFORE_RE = /\b(?:flyers?|volantes?|afiches?|posts?|publicacion|publicidad|anuncios?|historia|cartel(?:es)?|letreros?|imagen)\b(?: (?:de|con|para|mis?|l[ao]s))* (?!(?:tamano|medidas?|formato|publicitari\w*|digital|impreso|vertical|horizontal|cuadrado|size)\b)[a-z]{4,}(?: [a-z]+){0,4} $/;
// «un flyer con QR para WhatsApp», «flyer: edición de videos para YouTube», «campañas en Facebook»: the network is of that thing.
const OF_THEIR_THING_RE = /\b(?:flyers?|volantes?|afiches?|posts?|publicacion|publicidad|anuncios?|cartel(?:es)?|letreros?|tarjetas?|lonas?|banners?|imagen)\b.*\b(?:qr|codigo|link|enlace|boton|icono|videos|contenidos?|campanas?|seguidores|likes|cursos?|clases|asesorias?|edicion|manejo|gestion|administracion|marketing)(?: (?!(?:para|de)\b)[a-z]+){0,2} (?:de|para|a|al|del|en)(?: (?:mi|el|la|su|tu|nuestr[oa]|tus|mis))? $/;
/** «overlay para stream 1920x1080»: only screens have those, and their pictures. */
const isInPixels = (match, before) => Math.min(Number(match[1]), Number(match[3])) >= 300 && !/\b(?:monitor(?:es)?|laptops?|pantallas?|fhd|tvs?|televisor(?:es)?|camaras?|resolucion|colchon(?:es)?|lote|terreno)\b[^.,;]{0,40}$/.test(before);
// «cartel 2x1 en cañas», «flyer del 2x1», «que la promo sea 3x2»: an offer. «Un cartel de 2x1», «lona 2x1 en vinil» may be its size.
const OFFER_NEXT_RE = /^ (?:en|on) (?!(?:vinil\w*|lona|tela|papel|acrilico|madera|mdf|carton|foam\w*|horizontal|vertical|metros?|mts?|m|blanco|negro|color(?:es)?|formato|total|full|(?:azul|roj|verde|rosa|dorad|platead|celeste|morad|lila|amarill|naranja|gris|beige|turquesa|fucsia|vino|pastel|tono|negr|blanc)\w*|alta|el|la|los|las|mis?|una?|honor|memoria|venta)\b)[a-z]{3,}/;
const OFFER_BEFORE_RE = /\b(?:del|el|al|la|promo\w*|ofertas?|descuentos?|combos?|dig[ao]|dice|pon(?:le|er|erle)?|agreg\w*|anad\w*|quit\w*|cambi\w*)(?: (?:de|del|el|la|un|una|sea|a|por))* $/;
// Nobody makes a post twice as wide as it is high: «un post de 2x1», «historia para WhatsApp 2x1».
const NEVER_THAT_WIDE_RE = /\b(?:posts?|publicacion|historias?|estados?|flyers?|volantes?|anuncios?)(?: (?:de|para|en|del?|mi|instagram|facebook|whats\w*)){0,3} $/;
const isAnOffer = (said, before, after) => /^[2-4] ?x ?[1-3]$/.test(said) && !/\b(?:formato|hazl[ao]|ponl[ao]|pasal[ao]|dejal[ao]|proporcion|tamano|medidas?)(?: (?:de|en|a))* $/.test(before) && (OFFER_NEXT_RE.test(after) || OFFER_BEFORE_RE.test(before) || NEVER_THAT_WIDE_RE.test(before));

// «Juan 1:1», «mi hijo Mateo 9:16»: a photo of them, or a verse.
const BOOK_OF_RE = new RegExp(`\\b(?:${BOOKS}|juan|marcos|pedro|santiago|daniel|samuel|judas|numeros|reyes|job|joel|amos|tito|ester|rut|jonas|john|mark|luke|james|peter|ruth|esther|jude|acts|kings|titus) $`);
/** A ratio says one more thing than a shape: «un gato astronauta 9:16» is no cat of that size. 1:1 is also what they call a good copy. */
const isRatioOfThePicture = (said, before, after) => (!/^1\s?:\s?1$/.test(said) && !BOOK_OF_RE.test(before) && said.includes(':')) || (!BOOK_OF_RE.test(before) && isOfThePicture(before, after));

// ── What they tell before they ask ────────────────────────────────────────

const ASKS = '(?:haz(?:me|nos)?|hace(?:me|nos)?|hac[ea]r(?:me|nos)?|haga[ns]?(?:me)?|crea(?:me|nos|r|rme|s)?|cree[ns]?|genera(?:me|r|rme|s)?|genere[ns]?|disen(?:a|e|ar|as|es|en)(?:me|nos)?|elabor(?:a|e|ar)(?:me)?|prepar(?:a|e|ar)(?:me)?|arma(?:me)?|dibuja(?:me)?|realiza(?:me)?|necesit(?:o|amos)|quier(?:o|e)|queremos|quisier(?:a|amos)|ocup(?:o|amos)|dame|danos|make|create|design|generate|draw|need|want)';
const THEN_THEY_ASK_RE = new RegExp(`\\b${ASKS}(?: (?:me|us|nos|que|hagas?|hacer(?:me)?|crear(?:me)?|crees|generes|por favor|porfa(?:vor)?|please|ahora|entonces|tambien))* (?:una?|el|la|los|las|mi|unos|unas|otr[oa]|(?:\\d{1,2}|dos|tres|cuatro|cinco|varias|unas)(?! (?:opciones|versiones|variaciones|variantes|propuestas|ideas|alternativas|disenos|modelos|options|versions)\\b)|an?|the|some|imagen|foto|publicidad|anuncio|flyer|post|afiche|cartel|historia)\\b`);
const ENDS_WITH_IT_RE = /^(.{4,}?) (?:imagen|foto|publicidad|anuncio|aviso|diseno|arte|flyer|volante|afiche|poster|cartel|letrero|post|image|picture|ad)[ .!]*$/;
const isOnlyAnOrder = (words) => words.split(/[^a-z\d]+/).every((word) => !word || OPENING.has(word) || ALSO_OPENING.has(word));
/** How much of the message comes before they ask: «tarjetas madre gigabyte | hazme un post», «certificados médicos $50 | imagen». */
function toldFirst(value) {
  const order = THEN_THEY_ASK_RE.exec(value);
  if (order) return isOnlyAnOrder(value.slice(0, order.index)) ? 0 : order.index;
  const [, told = ''] = ENDS_WITH_IT_RE.exec(value) || [];
  // «un flyer y un post» ends with one more.
  return told && !(isOnlyAnOrder(told.split(' ').pop()) || /^(?:y|e|and|con|with|sin|o)$/.test(told.split(' ').pop())) && !/^(?:(?:una?|el|la|mi|an?|the) )?(?:imagen|foto|dibujo|diseno|image|photo|picture|drawing)\b/.test(told) ? told.length : 0;
}

// ── Pieces ────────────────────────────────────────────────────────────────

// «un flyer con menú y logo», «una lona con fotos, precios y logo»: with no article, one more thing that goes in it.
const IN_ITS_LIST_RE = /\b(?:con|with|incluy\w*|llev\w*|teng\w*|agreg\w*|anad\w*|pon\w*|acept\w+|add|include)\b[^.;:]{0,120}?(?:,| y| e| and| ?&| \+) ?$/;
// «un flyer de banners y gigantografías», «publicidad de polos, gorras y stickers»: what they sell.
const OF_THEIR_GOODS_RE = /\b(?:flyers?|volantes?|afiches?|carteles|cartel|posters?|banners?|letreros?|posts?|publicacion|publicidad|anuncio|historia|imagen) (?:de |para (?!(?:mis?|el|la|una?|facebook|instagram|whats\w*)\b)[^.;:]{0,80}?s(?:,| y| e| and) ?|de [^.;:]{0,80}?s(?:,| y| e| and) ?)$/;
const OFFERS_PAPERS_RE = /(?:\$|s\/|\b(?:soles|pesos|imagen|publicidad|anuncio|consultorio|abogad[oa]s?|tramit\w+|citas?)\b)/;
const A_STUDIO_RE = /\b(?:estudio|copias|al instante|minutos|plastificad\w+|hacemos|ofrec\w+|tomamos|dig[ao]|dice|para colegios)\b/;
const POWER_POINT_RE = /\b(?:power ?point|ppt\w*|diapositivas?|slides?|canva|keynote|expo\w*)\b/;
const IS_ORDERED_RE = new RegExp(`(?:^(?:una?|mi|otra|an?|my|\\d{1,2}) |\\b${ASKS} (?:me |nos )?(?:que )?(?:(?:una?|mi|otra|an?|my|\\d{1,2}) )?)(?:[a-z]+ )?$`);
const WATCHED_RE = /\b(?:youtube|canal|channel|videos?|vlog|stream|tik ?tok|insta\w*|reels?|facebook|podcast|tutorial|curso|portadas?|covers?|thumbnails?)\b/;
/** Pieces that have the name of something else: a girl's «presentación», «shorts» to wear, toy «miniaturas», the paper that a doctor signs. */
const MAY_BE_ELSE = [
  [/\bpresentacion(?:es)?\b/g, ({ before, message }) => !/\b(?:tarjet\w+|cartas?|folletos?|carpetas?|tarjetas personales) (?:de )?$/.test(before) && !message.hasSlides && !IS_ORDERED_RE.test(before)],
  [/\bpasacalles?\b/g, ({ before, after }) => (!IS_ORDERED_RE.test(before) && !/^ (?:de )?(?:feliz|cumple\w*|bienvenid|que dig|con|para)/.test(after)) || /^ (?:por|del?|escolar|folklorico|de la) (?!feliz|cumple|bienvenid)/.test(after)],
  [/\bshorts?\b/g, ({ said, before, message }) => !message.isWatched && !(said === 'short' && /\b(?:un|mi|el|para) $/.test(before))],
  [/\bstor(?:y|ies)\b/g, ({ before, after, message }) => !message.isWatched && !IS_ORDERED_RE.test(before) && !/\b(?:for|in|on|as|mis?|my|our|para)(?: (?:my|our|mis?|the|an?))? $/.test(before) && !/^ (?:format|size|post|version|template|highlight)/.test(after)],
  [/\bhistorias?\b/g, ({ before }) => /\b(?:personajes?|escenas?|ilustracion(?:es)?|mapas?|dibujos?|protagonistas?)\b[^.,;]{0,40}$/.test(before)],
  [/\bminiaturas\b/g, ({ message }) => !message.isWatched],
  [/\b(?:certificad[oa]s?|constancias?|reconocimientos?|diplomas?)\b/g, ({ after, message }) => message.offersPapers && /^ (?:medic|deportiv|de (?:salud|situacion|paternidad|antecedentes|no adeudo|trabajo|estudios?)|fiscal)/.test(after)],
  [/\bfotos? (?:(?:tamano|tipo|de|para) )*(?:carnet|carne|pasaporte|visa|dni)\b/g, ({ message }) => message.isAStudio],
];
// «covers para iPhone», «control para celular»: goods. «Un león para mi celular» is what that phone shows.
const FOR_A_PHONE_RE = new RegExp(`\\b(?:para|for) ((?:(?:mis?|el|la|un|una|tu|my|the|a) )*)(?:${PHONE}|${DESKTOP})\\b`, 'g');
const ON_A_SCREEN_RE = /\b(?:fondos?|wallpapers?|backgrounds?|pantallas?|lock ?screens?|salvapantallas)\b/;
const isOnTheScreen = (theirs, before, after) => {
  const thing = hangsOn(before);
  if (GOODS_NEXT_RE.test(after) || /\b(?:anuncios?|avisos?|publicidad|posts?|publicacion|flyers?|ads?) $/.test(before)) return ON_A_SCREEN_RE.test(before);
  return ON_A_SCREEN_RE.test(before) || !thing || (/\b(?:mis?|my|el|tu|the)\b/.test(theirs) ? !(PIECE_RE.test(`un ${thing}`) || /\b(?:invitacion(?:es)?|stickers?|iconos?|icons?|logos?|widgets?|tarjetas?)\b/.test(before)) : PICTURE_RE.test(thing));
};

// «un post para vender cuadros, tamaño 50x70»: what they sell is printed too, and that is its size.
const PRINTS_FOR_SALE_RE = /\b(?:vend[a-z]*|ventas?|sell[a-z]*|sale)(?: (?:de|of|mis|los|las|estos|estas|my|our)){0,2} [a-z]{4,}(?: [a-z]+){0,3},? (?:(?:de|en|tamano|medidas?|of|size) ){0,2}$/;
/** What is said beside a word is enough to know what it is of, however long the message is. */
const BESIDE = 200;
/** «vendo puertas de 90x210», «flyer fotos 10x15 a 1 sol», «cartel 2x1 en copas». */
function isASizeElsewhere({ said, before, after, match, message }) {
  if (isAnOffer(said, before, after) || PRINTS_FOR_SALE_RE.test(before) || (PRICED_NEXT_RE.test(after) && THEIRS_BEFORE_RE.test(before))) return true;
  if (isOfThePicture(before, after) || isInPixels(match, before)) return false;
  return message.isSold || !(PRINTED_NEAR_RE.test(before.replace(/ (?:de|en|a|tamano|medidas?|of)(?= $)/, '')) || (AT_THE_END_RE.test(after) && message.hangs));
}

const TURNS_IT_ROUND_RE = /\b(?:gir|rot)[a-z]*(?: [a-z]+){0,4} $/; // «gira la foto horizontalmente»: the other way round, or lying down
const justBeside = (value, index) => `${index > BESIDE ? '… ' : ''}${value.slice(Math.max(0, index - BESIDE), index)}`;
/** Every word of a canvas that is said where nobody asks for one. */
function saidElsewhere(value, editing) {
  const told = editing ? 0 : toldFirst(value);
  const message = { isSold: SOLD_RE.test(value), hangs: HANGS_RE.test(value), hasSlides: POWER_POINT_RE.test(value), isWatched: WATCHED_RE.test(value), offersPapers: OFFERS_PAPERS_RE.test(value), isAStudio: A_STUDIO_RE.test(value) };
  const found = [];
  const look = (re, isElsewhere) => {
    for (const match of value.matchAll(re)) {
      const [index, said] = [match.index, match[0]];
      const before = justBeside(value, index);
      const after = value.slice(index + said.length, index + said.length + BESIDE);
      if (said.trim() && (index < told || isElsewhere({ said, before, after, match, message }))) found.push({ index, said });
    }
  };
  for (const [, re] of SHAPE_WORDS) look(re, ({ before, after }) => !isOfThePicture(before, after) || (editing && TURNS_IT_ROUND_RE.test(before)));
  look(MEASURES_RE, isASizeElsewhere);
  look(RATIO_RE, ({ said, before, after, match }) => isAnOffer(said, before, after) || (RATIOS.has(`${Number(match[1])}:${Number(match[2])}`) && !isRatioOfThePicture(said, before, after)));
  look(/\bultra ?(?:wide|panoramic[oa])\b/g, ({ before, after }) => !isOfThePicture(before, after));
  look(FOR_A_PHONE_RE, ({ before, after, match }) => !isOnTheScreen(match[1], before, after));
  if (!editing) {
    for (const re of NAMED) look(re, ({ said, before }) => IN_ITS_LIST_RE.test(before) || (/s$/.test(said) && OF_THEIR_GOODS_RE.test(before)));
    for (const [re, isElse] of MAY_BE_ELSE) look(re, isElse);
    for (const re of NETWORKS) look(re, ({ before }) => OF_THEIR_THING_RE.test(before));
  }
  return found.sort((one, other) => one.index - other.index || other.said.length - one.said.length);
}

/**
 * «agrega el horario 1080x1080», «pon mi nombre 4:5 porfa»: pixels or a ratio that the rules left to what is put in the picture,
 * and that may be the picture's own. Null when they are sure of it: «agrega Mateo 9:16».
 */
function sizeLeftOut(message) {
  const value = plain(message);
  const [last] = [MEASURES_RE, RATIO_RE].flatMap((re) => [...value.matchAll(re)].slice(0, 8)).filter((match) => {
    const before = justBeside(value, match.index);
    return match[0].includes(':') ? RATIOS.has(`${Number(match[1])}:${Number(match[2])}`) && isRatioOfThePicture(match[0], before, value.slice(match.index + match[0].length, match.index + match[0].length + BESIDE)) : isInPixels(match, before);
  }).sort((one, other) => other.index - one.index);
  return last ? readFormat(`imagen ${last[0].trim()}`) : null;
}

/** The message without those words. */
function without(value, words) {
  let [rest, at] = ['', 0];
  for (const { index, said } of words) {
    if (index < at) continue;
    rest += `${value.slice(at, index)} ${OTHER} `;
    at = index + said.length;
  }
  return `${rest}${value.slice(at)}`.replace(/ {2,}/g, ' ').trim();
}

// ── A cover of what, a card for whom ──────────────────────────────────────

const OF_A_PAGE_RE = /\b(?:web|pagina|sitio|site|blog|canal|channel|videos?|tienda|negocio|evento|event|correo|email|empresa|marca|banners?|cabeceras?|encabezados?|headers?|grupo|curso|live|stream|online|perfil|emprendimiento|restaurante|salon|bar|cafe\w*|presentacion(?:es)?|power ?point|uber\w*|rappi|didi|airbnb|google|musica|cancion|banda|dj)\b/;
const FOR_WORK_RE = /\b(?:presentacion|visita|negocios?|empresa\w*|tienda|personal(?:es)?|profesional(?:es)?|fidelidad|clientes?|regalo|descuentos?|emprendimiento|precios?|productos?|marca|salon|estudio|consultorio|abogad[oa]|doctora?|dentista|servicios?|contacto|whats\w*|telefono|business|company|shop|store)\b/;
const plainWords = (value) => value.split(/[^a-z\d_]+/).filter((word) => word && !(OPENING.has(word) || ALSO_OPENING.has(word) || FILLER.has(word) || PIECE_RE.test(word))).length;
/** «portada de historia de la música», «tarjeta para Ximena»: the piece is said, and its size depends on what for. */
function ofItsKind(read, value) {
  if (plainWords(value) < 2 || NETWORKS_RE.test(value)) return [];
  if (read.some(({ name }) => name === 'portada') && !OF_A_PAGE_RE.test(value)) return [readFormat('portada para mi cuaderno'), readFormat('portada para mi libro')];
  if (read.some(({ name, width, height }) => name === 'tarjeta' && width > height) && !FOR_WORK_RE.test(value)) return [readFormat('tarjeta de felicitacion'), readFormat('tarjeta de presentacion')];
  return [];
}

const saidOf = (formats) => JSON.stringify(formats.map(({ name, width, height }) => [name, width, height]));

/**
 * The readings of picture-format.js, with one more question when a word that they counted is said where nobody asks for a canvas.
 * @param {string} message
 * @param {(part: string) => object|null} reader  readFormat, or readNewFormat for a picture that exists
 * @returns {{ read: object[], all: object[]|null, whole: object|null }}
 */
function formatReadings(message, reader) {
  const editing = reader !== readFormat;
  const readings = pictureFormats.formatReadings(message, reader, editing);
  if (!readings.read.length) {
    const its = editing && !readings.all ? sizeLeftOut(message) : null;
    return its ? { ...readings, all: [its] } : readings;
  }
  const value = editing ? changeIn(message).replace(/\s+/g, ' ') : plain(withoutShown(message));
  if (editing && !readings.all && pictureFormats.asksOnlyForFormat(message)) return readings;
  const elsewhere = saidElsewhere(value, editing);
  const surely = elsewhere.length ? readFormats(without(value, elsewhere), reader, editing) : readings.read;
  const others = [...(saidOf(surely) === saidOf(readings.read) ? [] : [null, ...surely, ...namedAnywhere(value)]), ...(editing ? [] : ofItsKind(readings.read, value))];
  if (!others.length) return readings;
  const all = [...(readings.all || readings.read)];
  for (const other of others) if (other && !all.some((one) => sameCanvas(one, other) || (other.name && one.name.startsWith(`${other.name} de `)))) all.push(other);
  return { ...readings, all: all.slice(0, MOST_OFFERED) };
}
const MOST_OFFERED = 16;

/** «vendo puertas de 90x210, escribe el anuncio y haz una imagen»: every word of a canvas is of something else. */
function namesNoCanvas(message, reader) {
  const editing = reader !== readFormat;
  if (editing && pictureFormats.asksOnlyForFormat(message)) return false;
  const value = editing ? changeIn(message).replace(/\s+/g, ' ') : plain(withoutShown(message));
  const elsewhere = saidElsewhere(value, editing);
  return elsewhere.length > 0 && !readFormats(without(value, elsewhere), reader, editing).length;
}

module.exports = { formatReadings, namesNoCanvas };
