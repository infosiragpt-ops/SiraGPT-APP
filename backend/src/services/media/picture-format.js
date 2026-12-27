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

const plain = (text) => String(text ?? '')
  // What goes in quotes is written in the picture, it does not describe it.
  .replace(/"[^"]*"|«[^«»]*»|“[^“”]*”/g, ' ')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase()
  .replace(/[¡¿]/g, ' ')
  .replace(/\s+/g, ' ')
  // A space that slipped one letter, and the usual misspellings.
  .replace(/\bpara? a?p[oa]rtadas?\b/g, 'para portada')
  .replace(/\bmin(?:i|u)a?tu[rt]a(s?)\b|\bminitura(s?)\b/g, 'miniatura$1$2')
  .replace(/\bo?h?orizontal\w*|\borisontal\w*/g, 'horizontal')
  .replace(/\bvert(?:ial|cal|ica)\b/g, 'vertical')
  .replace(/\brect?an?gulo\b/g, 'rectangulo')
  .trim();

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

// ── Sizes said with numbers ───────────────────────────────────────────────

const CENTIMETRES = { cm: 1, mm: 0.1, m: 100, in: 2.54 };
const UNITS = 'pixeles|pixels|pixel|px|centimetros|centimetro|cms?|milimetros|milimetro|mm|metros|metro|mts?|m|pulgadas|pulgada|pulg|inches|inch|in';
const unitOf = (word) => {
  if (!word) return '';
  if (/^p(?:x|ix)/.test(word)) return 'px';
  if (/^c/.test(word)) return 'cm';
  if (/^mi|^mm/.test(word)) return 'mm';
  return /^m/.test(word) ? 'm' : 'in';
};
const MEASURES_RE = new RegExp(`(?<![\\d.,:])(\\d{1,5}(?:[.,]\\d{1,2})?)\\s?(${UNITS})?\\s?(?:x|×|\\*|por|by)\\s?(\\d{1,5}(?:[.,]\\d{1,2})?)(?:\\s?(${UNITS})\\b)?(?![\\d:])`, 'g');
const RATIOS = new Set(['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '5:7', '7:5', '9:16', '16:9', '10:16', '16:10', '9:21', '21:9',
  '9:19.5', '19.5:9', '9:20', '20:9', '9:18', '18:9', '1:2', '2:1', '1:3', '3:1', '1:4', '4:1', '3:5', '5:3', '5:8', '8:5', '2.35:1', '2.39:1', '1.91:1', '32:9']);
const RATIO_RE = /(?<![\d:.,])(\d{1,2}(?:[.,]\d{1,2})?)\s?[:x]\s?(\d{1,2}(?:[.,]\d)?)(?![\d:])/g;
const SPOKEN_RATIO_RE = /\b(?:proporcion|relacion|aspecto|ratio|formato)\s+(?:de\s+)?(?:aspecto\s+)?(?:de\s+)?(\d{1,2})\s?(?:a|\/|por|x|:|to)\s?(\d{1,2})\b/;
// Prints of a photo are asked for without a unit: «una foto de 10x15».
const PHOTO_PRINTS = new Set(['9x13', '10x15', '13x18', '15x20', '15x21', '18x24', '20x25', '20x30', '24x30', '30x40', '30x45', '40x50', '40x60', '50x60', '50x70', '60x80', '60x90', '70x100']);
const number = (text) => Number(String(text).replace(',', '.'));
const sane = (width, height) => width > 0 && height > 0 && Math.max(width / height, height / width) <= 10;

const MOST_SIDE = 8192;
function pixels(width, height) {
  const scale = Math.min(1, MOST_SIDE / Math.max(width, height));
  return px('', Math.round(width * scale), Math.round(height * scale));
}

function measured(text) {
  for (const [, a, unitA, b, unitB] of text.matchAll(MEASURES_RE)) {
    const [width, height] = [number(a), number(b)];
    if (!sane(width, height)) continue;
    const unit = unitOf(unitB || unitA);
    // «728x90» is the size of an advert; «una cuadrícula de 5x5» is not a size.
    if (unit === 'px' || (!unit && Math.max(width, height) >= 200 && Math.min(width, height) >= 50)) {
      if (Math.min(width, height) >= 16) return pixels(width, height);
    } else if (unit) {
      return paper(`${a} × ${b} ${unit}`, width * CENTIMETRES[unit], height * CENTIMETRES[unit]);
    } else if (PHOTO_PRINTS.has(`${Math.min(width, height)}x${Math.max(width, height)}`)) {
      return paper(`${a} × ${b} cm`, width, height);
    }
  }
  if (/\b(?:1080p|full ?hd|fhd)\b/.test(text)) return px('Full HD', 1920, 1080);
  if (/\b720p\b/.test(text)) return px('HD', 1280, 720);
  for (const match of text.matchAll(RATIO_RE)) {
    const [width, height] = [number(match[1]), number(match[2])];
    // «a las 9:16» is a time.
    if (RATIOS.has(`${width}:${height}`) && !/\b(?:las?|hora|at)\s*$/.test(text.slice(0, match.index))) return shape('', width, height);
  }
  const spoken = text.match(SPOKEN_RATIO_RE);
  return spoken && RATIOS.has(`${spoken[1]}:${spoken[2]}`) ? shape('', number(spoken[1]), number(spoken[2])) : null;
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
  { re: /\b(?:facebook|facebok|facebbok|facbook|feisbuk|feisbook|fb)\b/, name: 'Facebook', use: 'post', thumb: [1280, 720], cover: [1640, 624], story: STORY, profile: SQUARE, post: POST, event: [1920, 1005], group: [1640, 856], wide: [1200, 630], notes: { cover: 'sides' } },
  { re: /\b(?:tik ?toks?|tic ?toc)\b/, name: 'TikTok', use: 'story', thumb: STORY, cover: STORY, story: STORY, profile: SQUARE, post: STORY, wide: [1920, 1080] },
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
  ['cover', /\b(?:portadas?|postadas?|covers?|banners?|cabeceras?|encabezados?|headers?|hero)\b/g, 'portada'],
  ['thumb', /\b(?:miniaturas?|minaturas?|thumb(?:nail)?s?|caratulas?)\b/g, 'miniatura'],
  ['story', /\b(?:histori(?:a|as)|story|stories|estados?|status|reels?|shorts?)\b/g, 'historia'],
  ['sticker', /\b(?:stickers?|pegatinas?|emotes?|emojis?)\b/g, 'sticker'],
  ['profile', /\b(?:foto|imagen|fotografia|logo|icono) (?:de|para|del) (?:mi |el |tu |la )?(?:perfil|canal|cuenta|grupo)\b|\bprofile (?:picture|photo|pic|image)\b|\bavatar(?:es)?\b|\bpfp\b/g, 'foto de perfil'],
  ['post', /\b(?:posts?|publicacion(?:es)?|feed|carrusel(?:es)?|carousels?|anuncios?|ads?|pin(?:es|s)?|catalogo|productos?|listing)\b/g, 'publicación'],
];
const PLATFORM_USE_RE = /\b(?:para|for|formato|tamano|medidas?|version|modo|dimension(?:es)?|size)\s+(?:(?:de|del|en|of|on|para|mi|mis|tu|el|la|los|las|un|una|my|the|canal|pagina|cuenta|perfil|muro|red|redes|tienda|subir(?:l[ao]s?)?|publicar(?:l[ao]s?)?|usar(?:l[ao]s?)?|poner(?:l[ao]s?)?|compartir(?:l[ao]s?)?|a|al)\s+)*$/;

function onPlatform(text) {
  for (const platform of PLATFORMS) {
    const found = platform.re.exec(text);
    if (!found) continue;
    const at = found.index;
    const end = at + found[0].length;
    let place = null;
    for (const [key, re, label] of PLACES) {
      if (!platform[key]) continue;
      for (const match of text.matchAll(re)) {
        const distance = match.index < at ? at - (match.index + match[0].length) : match.index - end;
        if (!place || distance < place.distance) place = { key, label, distance };
      }
    }
    const about = (words) => new RegExp(`\\b(?:${words})\\b`).test(text);
    if (place?.key === 'cover') {
      // «la portada de mi video de YouTube» is its thumbnail.
      if (about('videos?') && platform.name === 'YouTube') place = { key: 'thumb', label: 'miniatura' };
      else if (platform.event && about('eventos?|event')) place = { key: 'event', label: 'portada de evento' };
      else if (platform.group && about('grupos?|group')) place = { key: 'group', label: 'portada de grupo' };
      else if (platform.company && about('empresa|compania|company|negocio|marca')) place = { key: 'company', label: 'portada de empresa' };
    }
    if (!place && !PLATFORM_USE_RE.test(text.slice(0, at))) continue;
    const key = place?.key || platform.use;
    const note = NOTES[platform.notes?.[key]] || (platform[key] === STORY ? NOTES.story : NOTES[key]);
    return {
      ...px(place ? `${place.label} de ${platform.name}` : platform.name, ...platform[key]),
      ...(note ? { note } : {}),
      ...(key === 'sticker' ? { redesign: true } : {}),
      wide: key === platform.use || key === 'post' ? platform.wide : null,
    };
  }
  return /\b(?:para|for)\s+(?:(?:mis|las|mi|la|my|the)\s+)?(?:redes(?: sociales)?|red social|social media|social networks?)\b/.test(text)
    ? { ...px('redes sociales', ...POST), wide: [1200, 630] } : null;
}

// ── Pieces: what a designer is asked for ──────────────────────────────────

const PHONE = '(?:movil|celular|cel|telefono|iphone|android|smartphone|samsung|xiaomi|phone|cell ?phone)';
const DESKTOP = '(?:escritorio|pc|computador|computadora|laptop|notebook|portatil|ordenador|monitor|mac|macbook|desktop|windows|computer)';
const WALLPAPER = '(?:fondos? de pantalla|fondos? de escritorio|wallpapers?|fondos?|pantallas? de bloqueo|lock ?screens?)';
const A_SERIES = [[84.1, 118.9], [59.4, 84.1], [42, 59.4], [29.7, 42], [21, 29.7], [14.8, 21], [10.5, 14.8], [7.4, 10.5]];
const SHEET_BEFORE = '(?:tamano|hoja|papel|formato|size|paper|imprimir|impresion|impreso|print)(?: (?:de|en|en hoja|en papel|tamano|on|size))?';

// `loose` pieces are told apart by their own words; the others only count when
// the message asks for them (isAskedFor).
const PIECES = [
  { re: new RegExp(`\\b${WALLPAPER}(?: \\w+){0,4}? ${PHONE}\\b|\\b(?:para|for|de|formato) (?:el |mi |tu |un |my |the |a )?${PHONE}\\b|\\bpantallas? de bloqueo\\b|\\block ?screens?\\b`), format: { ...px('fondo de celular', 1290, 2796), note: NOTES.clock }, loose: true },
  { re: new RegExp(`\\b${WALLPAPER}(?: \\w+){0,4}? ${DESKTOP}\\b|\\bfondos? de escritorio\\b|\\bdesktop (?:background|wallpaper)\\b|\\b(?:fondos? de pantalla|wallpapers?)(?: \\w+){0,4}? (?:[48]k|uhd)\\b`), format: px('fondo de escritorio', 3840, 2160), loose: true },
  { re: new RegExp(`\\b${WALLPAPER}(?: \\w+){0,4}? (?:tablet|ipad)\\b`), format: px('fondo de tableta', 2048, 2732), loose: true },
  { re: new RegExp(`\\b${WALLPAPER}(?: \\w+){0,4}? (?:tv|televisor|television|tele)\\b|\\bpantallas? (?:led|gigantes?|de tv)\\b`), format: px('pantalla', 3840, 2160), loose: true },
  { re: /\bfondos?(?: \w+){0,3}? (?:zoom|google meet|meet|teams|videollamadas?|videoconferencias?)\b|\b(?:zoom|teams|meet) background\b/, format: px('fondo de videollamada', 1920, 1080), loose: true },
  { re: /\b(?:fondos? de pantalla|wallpapers?)\b/, format: { ...px('fondo de pantalla', 1290, 2796), note: NOTES.clock } },

  { re: /\btarjetas? (?:de presentacion|de visita|de negocios?|personal(?:es)?|corporativas?|profesional(?:es)?)\b|\b(?:business|visiting) cards?\b/, format: paper('tarjeta de presentación', 9, 5), redesign: true },
  { re: /\btarjetas?(?: \w+){0,2}? (?:cumpleanos|felicitacion|navidad|navidena|invitacion|agradecimiento|boda|bautizo|amor|aniversario|condolencias|graduacion|san valentin|madre|padre|mama|papa|novi[ao]|espos[ao]|amig[ao]|abuel[ao]|hij[ao]|herman[ao]|maestr[ao]|profesora?)\b|\b(?:greeting|birthday|christmas|invitation|thank you) cards?\b|\binvitacion(?:es)?\b|\binvitations?\b/, format: paper('tarjeta', 12.7, 17.78), redesign: true },
  { re: /\btarjetas?\b(?! (?:de )?(?:credito|debito|grafica|madre|sim|amarilla|roja|bancaria|video|embarque|memoria))/, format: paper('tarjeta', 9, 5), redesign: true },
  { re: /\bpostal(?:es)?\b|\bpostcards?\b/, format: paper('postal', 15, 10) },
  { re: /\b(?:portadas?|caratulas?|tapas?|covers?)(?: \w+){0,2}? (?:de |para |del |of |for )(?:un |una |mi |el |la |my |a )?(?:libros?|novelas?|ebooks?|e-books?|cuentos?|books?|kindle)\b|\b(?:book|ebook|kindle) covers?\b/, format: px('portada de libro', 1600, 2560), redesign: true },
  { re: /\b(?:portadas?|tapas?|covers?)(?: \w+){0,2}? (?:de |para |del |of |for )(?:un |una |mi |el |la |my |a )?(?:revistas?|magazines?)\b|\bmagazine covers?\b/, format: paper('portada de revista', 21.3, 27.6), redesign: true },
  { re: /\b(?:portadas?|caratulas?|covers?|arte)(?: \w+){0,2}? (?:de |para |del |of |for )(?:un |una |mi |el |la |my |a )?(?:disco|album|cancion(?:es)?|single|sencillo|podcast|playlist|ep|cd|vinilo|song|track)\b|\b(?:album|podcast|single) (?:covers?|art)\b/, format: px('portada de álbum', 3000, 3000), redesign: true },
  { re: /\b(?:portadas?|caratulas?)(?: \w+){0,2}? (?:de |para |del )(?:un |una |mi |el |la )?(?:tesis|informe|trabajo|monografia|word|documento|cuaderno|proyecto|curso|tarea|ensayo)\b/, format: paper('portada A4', 21, 29.7), redesign: true },
  { re: /\b(?:banners?|cabeceras?|encabezados?|headers?)(?: \w+){0,3}? (?:de |para |del |for )(?:mi |el |un |my )?(?:correos?|emails?|e-mails?|mail|mailing|newsletters?|boletin(?:es)?)\b/, format: px('cabecera de correo', 1200, 400) },
  { re: /\b(?:banners?|cabeceras?|encabezados?|headers?|sliders?)(?: \w+){0,2}? (?:web|de |para |del |for )(?:mi |el |la |un |una |my )?(?:web|sitio(?: web)?|pagina web|landing(?: page)?|tienda (?:online|virtual)|ecommerce|website|blog)\b|\bbanners? web\b|\bweb banners?\b/, format: px('banner web', 1920, 640) },
  { re: /\bimagen(?:es)? destacadas?\b|\bfeatured images?\b|\bog ?:? ?image\b|\bopen graph\b|\bvista previa del? enlace\b/, format: px('imagen destacada', 1200, 630), loose: true },
  { re: /\bfavicons?\b/, format: { ...px('favicon', 512, 512), note: NOTES.icon }, redesign: true },
  { re: /\biconos? (?:de |para |del )(?:mi |la |una |el )?(?:app|aplicacion|apps)\b|\bapp icons?\b/, format: { ...px('icono de app', 1024, 1024), note: NOTES.icon }, redesign: true },
  { re: /\bfotos? (?:tamano |tipo |de |para ){0,4}(?:el |la |mi )?(?:carnet|carne|pasaporte|visa|dni|documento de identidad)\b|\bpassport photos?\b/, format: { ...paper('foto carnet', 3.5, 4.5), width: 827, height: 1063, dpi: 600, note: 'An official photo: face and shoulders from the front, centred, plain white background, even light, no smile.' }, loose: true },
  { re: /\b(?:roll ?ups?|roller ?ups?|banners? (?:de pie|parados?|vertical con estructura))\b/, format: paper('roll up', 85, 200) },
  { re: /\b(?:vallas?(?: publicitarias?)?|gigantografias?|espectacular(?:es)? publicitarios?|billboards?|lonas?|pancartas?|pasacalles?)\b/, format: paper('valla', 300, 150) },
  { re: /\b(?:diplomas?|certificados?|reconocimientos?|constancias?|certificates?)\b/, format: paper('diploma', 29.7, 21), redesign: true },
  { re: /\b(?:tripticos?|dipticos?|brochures?|leaflets?)\b/, format: paper('tríptico', 29.7, 21), redesign: true },
  { re: /\b(?:credencial(?:es)?|carnets?|fotochecks?|gafetes?|id cards?|badges?)\b/, format: paper('credencial', 5.4, 8.56), redesign: true },
  { re: /\b(?:separador(?:es)? (?:de libros?|de paginas?)|marca ?paginas?|bookmarks?)\b/, format: paper('separador', 5, 15), redesign: true },
  { re: /\bmenus?(?: \w+){0,3}? (?:de |para |del )(?:mi |el |la |un |una )?(?:restaurante?|cafeteria|cafe|bar|pizzeria|comida|cevicheria|polleria|negocio|food)\b|\b(?:restaurant|food|cafe) menus?\b|\bcartas? (?:de|del|para) (?:mi |el |la |un |una )?(?:restaurante?|cafeteria|bar|platos|comidas|bebidas|tragos)\b/, format: paper('menú', 21, 29.7), redesign: true },
  { re: /\bcalendarios?\b|\balmanaques?\b|\bcalendars?\b/, format: paper('calendario', 29.7, 42), redesign: true },
  { re: /\b(?:flyers?|volantes?|folletos?|octavillas?)\b/, format: paper('volante', 14.8, 21), redesign: true },
  { re: /\b(?:posters?|afiches?|carteles|cartel|letreros?)\b/, format: paper('afiche', 29.7, 42), redesign: true },
  { re: /\binfografias?\b|\binfographics?\b/, format: shape('infografía', 2, 3), redesign: true },
  { re: /\b(?:diapositivas?|slides?|powerpoint|ppt|(?<!tarjetas? de )presentacion(?:es)?|keynote)\b/, format: px('diapositiva', 1920, 1080) },
  { re: /\bminiaturas?\b|\bminaturas?\b|\bthumbnails?\b/, format: { ...px('miniatura', 1280, 720), note: NOTES.length } },
  { re: /\breels?\b|\bstor(?:y|ies)\b|\bshorts?\b/, format: { ...px('historia', ...STORY), note: NOTES.story } },
  // «la historia del Perú», «una historia de terror» tell something.
  { re: /(?<=\b(?:una|mis?|formato|tamano|modo|para|como|en)(?: (?:una|mis?|de)){0,3} )histori(?:a|as)\b(?! (?:de|del|sobre|acerca|que)\b)/, format: { ...px('historia', ...STORY), note: NOTES.story } },
  { re: /(?<=\bmis? )estados?\b(?! de\b)/, format: { ...px('estado', ...STORY), note: NOTES.story } },
  { re: /\b(?:posts?|publicacion(?:es)?|feed|carrusel(?:es)?)\b/, format: px('publicación', ...POST) },
  { re: /\b(?:portadas?|postadas?|covers?|banners?|cabeceras?|encabezados?|headers?)\b/, format: shape('portada', 16, 9) },
  { re: /\b(?:logos?|logotipos?|isotipos?|imagotipos?|emblemas?|insignias?|monogramas?|escudos?)\b/, format: shape('logo', 1, 1), redesign: true },
  { re: /\b(?:stickers?|pegatinas?)\b/, format: shape('sticker', 1, 1), redesign: true },
  { re: /\b(?:avatar(?:es)?|fotos? de perfil|profile (?:picture|photo|pic)s?)\b/, format: { ...shape('foto de perfil', 1, 1), note: NOTES.profile } },
  { re: /\b(?:iconos?|icons?|emojis?)\b/, format: shape('icono', 1, 1), redesign: true },
];

function sheet(text) {
  // «un Audi A4» is a car.
  const series = text.match(new RegExp(`\\b${SHEET_BEFORE} a([0-7])\\b`)) || (!/\baudi\b/.test(text) && text.match(/(?:^|\b(?:en|afiche|poster|cartel|volante|flyer|menu|folleto|diploma|lamina|hoja|documento|imagen|version) )a([0-7])\b/));
  if (series) return paper(`A${series[1]}`, ...A_SERIES[Number(series[1])]);
  const named = text.match(new RegExp(`\\b${SHEET_BEFORE} (doble carta|media carta|carta|letter|oficio|legal|tabloide|tabloid)\\b`));
  if (!named) return null;
  const sizes = { carta: [21.59, 27.94], letter: [21.59, 27.94], 'media carta': [13.97, 21.59], 'doble carta': [27.94, 43.18], oficio: [21.6, 33], legal: [21.59, 35.56], tabloide: [27.94, 43.18], tabloid: [27.94, 43.18] };
  return paper(named[1], ...sizes[named[1]]);
}

// ── Is the piece what they ask for, or something in the scene? ────────────

const words = (list) => new Set(list.split(' '));
// «hazme un afiche», «quiero una miniatura», «diseña mi tarjeta»: only words
// like these come before what is asked for. «Una chica con un afiche» has others.
const OPENING = words('por favor porfavor porfa please hola oye ok vale bueno bien perfecto genial excelente listo gracias esta este esa ese ultima ultimo asi me nos te mejor solo tambien ahora luego entonces puedes podrias can could you ayudame a necesito que quiero quisiera deseo dame necesitamos queremos want need give i d like would to crea crear creame creas cree genera generar generame haz hazme hacer hacerme haga hagas hagame disena disenar disename elabora elaborar elaborame prepara preparame arma armame dibuja dibujame realiza realizar imagina pinta make create generate draw design build un una uno unos unas el la los las mi mis tu su the my an otro otra otros nuevo nueva nuevos nuevas another new dos tres cuatro cinco seis varios varias two three four five several bonito bonita lindo linda hermoso hermosa buen buena gran profesional profesionales moderno moderna elegante minimalista creativo creativa simple sencillo sencilla colorido colorida llamativo llamativa bello bella super muy pequeno pequena grande diseno arte modelo plantilla propuesta boceto idea imagen foto de para del of for sea seas quede quedes como formato tamano tipo version medidas en convierte conviertela conviertelo convertir convertirla convertirlo transforma transformala transformalo pasala pasalo pasame adapta adaptala adaptalo vuelvela vuelvelo hazla hazlo ponla ponlo dejala dejalo cambiala cambialo turn it into as sus digital impreso impresa vertical horizontal cuadrado cuadrada in al a');
const DEFINITE = words('el la los las the');
// «un banner atrás», «un afiche en la pared»: part of the scene.
const PLACED_RE = /^(?: \S+){0,4}? (?:atras|detras|arriba|abajo|encima|debajo|al fondo|en el fondo|de fondo|(?:en|sobre) (?:la|el|una|un) (?:pared|muro|mesa|escritorio|esquina|mano|calle|vitrina)|en sus manos|en la parte|a la izquierda|a la derecha|al lado|al costado|al centro|en el centro|behind|above|below|on (?:the|a) (?:wall|table|desk)|in the background|in the corner)\b/;

function isAskedFor(text, match, { editing }) {
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length);
  const clause = before.split(/[.,;:!?]|\b(?:y|and|pero|but)\b/).pop().trim();
  const lead = clause ? clause.split(' ') : [];
  const framed = /\b(?:para|como|formato|tamano|version|medidas|sea|quede|into|as|for|convertir\w*|convierte\w*|transforma\w*|adapta\w*|pasal[ao]|vuelvel[ao]|hazl[ao])(?: (?:de|en|un|una|mi|mis|tu|el|la|a|an|my|the|formato|tamano|usarl[ao]|usar|que|sea))*$|^en$|\b(?:dame(?:l[ao])?|damel[ao]|pasamel[ao]|mandamel[ao]|ponl[ao]|ponmel[ao]|l[ao] (?:quiero|necesito)|versiones|tambien) en$/.test(clause);
  if (framed) return !(editing && /\b(?:agrega|anade|coloca|inserta|add|put|insert|pon(?!l[ao]\b|mel[ao]\b))\w*\b/.test(clause));
  if (!lead.every((word) => OPENING.has(word) || /^\d{1,2}$/.test(word)) || PLACED_RE.test(after)) return false;
  if (!editing) return true;
  // «la portada en azul», «el logo más grande»: the design that is there.
  return !DEFINITE.has(lead[lead.length - 1]) && (lead.length > 0 || !after.trim() || /^ (?:de|para|for|of|en|con|por|please)\b/.test(after));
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

function spokenShape(text) {
  for (const [name, re] of SHAPE_WORDS) {
    for (const match of text.matchAll(re)) {
      const previous = text.slice(Math.max(0, match.index - 40), match.index).trim().split(' ').pop();
      if (!NOT_A_FRAME.has(previous)) return name;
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
    const side = rest.exact ? Math.min(width, height) : 1;
    return { ...rest, width: side, height: side };
  }
  if (orientation === 'landscape' && wide && height >= width) return { ...rest, width: wide[0], height: wide[1] };
  const swap = (orientation === 'landscape' && height > width) || (orientation === 'portrait' && width > height);
  if (width === height) return { ...rest, ...shape(rest.name, ...SHAPES[orientation]) };
  return swap ? { ...rest, width: height, height: width } : rest;
}

const RESOLUTION_RE = /\b(?:(4k|uhd|ultra ?hd|2160p)|(8k|4320p))\b/;
const FINEST_RE = /\b(?:(?:maxima|mejor|mayor|ultra alta) (?:calidad|resolucion|definicion)|(?:alta|gran|altisima) resolucion|resolucion (?:alta|maxima)|high[- ]res(?:olution)?|gran formato)\b/;
const DRAFT_RE = /\b(?:baja (?:calidad|resolucion)|(?:calidad|resolucion) baja|low[- ]res|(?:borrador|boceto|version|prueba) rapid[oa]|quick (?:draft|sketch))\b/;

/** «en 4K»: the same shape with that many pixels. A sheet of paper has its own. */
function enlarged(format, value) {
  const said = value.match(RESOLUTION_RE);
  if (!said || format.dpi) return format;
  const scale = (said[1] ? 3840 : 7680) / Math.max(format.width, format.height);
  if (format.exact && scale <= 1) return format;
  return { ...format, name: format.name || (said[1] ? '4K' : '8K'), width: Math.round(format.width * scale), height: Math.round(format.height * scale), exact: true };
}

const tidy = ({ wide, ...format }) => format;

/** @param {{ width: number, height: number }|null} current  the shape of a picture that has to keep it */
function read(text, { editing, current = null }) {
  const value = plain(text);
  if (!value) return null;
  const measures = measured(value);
  const orientation = spokenShape(value);
  if (measures?.exact) return tidy(measures);
  const named = sheet(value) || onPlatform(value) || (() => {
    for (const piece of PIECES) {
      const match = piece.re.exec(value);
      if (!match) continue;
      if (piece.loose || isAskedFor(value, match, { editing })) return { ...piece.format, ...(piece.redesign ? { redesign: true } : {}) };
    }
    return null;
  })();
  if (measures) return enlarged({ ...tidy(measures), name: named?.name || '' }, value);
  if (named) return enlarged(tidy(turned(named, orientation)), value);
  const spoken = CINEMA_RE.test(value) ? [21, 9] : orientation ? SHAPES[orientation] : null;
  if (spoken) return enlarged(shape('', ...spoken), value);
  if (!RESOLUTION_RE.test(value) || (editing && !current)) return null;
  return enlarged(current ? shape('', current.width, current.height) : shape('', ...SHAPES.landscape), value);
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

const MOST_FORMATS = 8;
const EVERY_FORMAT_RE = /\b(?:en|a|para|los|las|mis|todos|varios|distintos|diferentes)\s+(?:(?:todos|todas|los|las|mis|varios|distintos|diferentes|principales)\s+){0,4}(?:formatos|tamanos|medidas)\b(?!\s+de\s+(?:archivo|imagen))|\btodas (?:las |mis )?redes\b|\bkit (?:de |para )?(?:mis |las )?redes\b|\b(?:all|every) (?:the )?(?:formats?|sizes?|social networks?)\b/;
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

/**
 * Every format of a message: «en historia, post y portada de Facebook», «16:9 y
 * 1:1», «en todos los formatos». The parts of a list open with their format:
 * «un logo y una tarjeta para mi bodega» are two, «una foto de un gato y un
 * afiche en la pared» is one scene.
 *
 * @param {string} text
 * @param {(part: string) => PictureFormat|null} readOne  readFormat, or readNewFormat for a picture that exists
 * @returns {PictureFormat[]}
 */
function readFormats(text, readOne) {
  const value = plain(text);
  const parts = value.split(/\s*(?:,|;|\+|\/(?!\d)|\be\b|\by\b(?: (?:tambien|ademas|otr[oa]))?|\band\b(?: (?:also|another))?)\s*/).filter(Boolean);
  const formats = [];
  let place = '';
  for (const part of parts) {
    if (ONLY_A_FILE_RE.test(part)) continue; // «una portada en jpg y pdf» is one format
    const named = PLACES.map(([, re]) => part.match(re)?.[0]).find(Boolean);
    // «portada de Facebook y LinkedIn», «para Facebook, Instagram y TikTok».
    const attempts = !named && place && formats.length ? [`${place} de ${part}`, part, `para ${part}`] : [part, `para ${part}`];
    place = named || place;
    const said = attempts.find((attempt) => readOne(attempt) && (!formats.length || opensWithFormat(attempt, readOne)));
    if (!said) continue;
    const format = readOne(said);
    // One picture serves two places that publish the same size.
    const same = formats.find(({ width, height }) => width === format.width && height === format.height);
    if (!same) formats.push(format);
    else if (!same.name.includes(format.name)) same.name = [same.name, format.name].filter(Boolean).join(', ');
  }
  if (formats.length > 1) return formats.slice(0, MOST_FORMATS);
  const whole = readOne(text);
  if (!whole && EVERY_FORMAT_RE.test(value)) return EVERY_FORMAT;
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

const LONGEST_FORMAT_REQUEST = 300;
/** «en 4:5», «dámela en jpg», «en 4K», «en todos los formatos»: nothing about what the picture shows. */
function asksOnlyForFormat(text) {
  if (String(text ?? '').length > LONGEST_FORMAT_REQUEST) return false;
  const value = plain(text);
  if (!readNewFormat(text) && !readFileTypes(text).length && !readQuality(text) && !EVERY_FORMAT_RE.test(value)) return false;
  let rest = [EVERY_FORMAT_RE, FINEST_RE].reduce((left, re) => left.replace(re, ' '), value).replace(MEASURES_RE, ' ').replace(RATIO_RE, ' ').replace(new RegExp(`\\.?\\b(?:${FILE_TYPES}|${Object.keys(SAME_USE).join('|')})\\b`, 'g'), ' ').replace(new RegExp(VECTOR_RE.source, 'g'), ' ');
  for (const { re } of PLATFORMS) rest = rest.replace(new RegExp(re.source, 'g'), ' ');
  for (const [, re] of PLACES) rest = rest.replace(re, ' ');
  for (const { re } of PIECES) rest = rest.replace(new RegExp(re.source, 'g'), ' ');
  for (const [, re] of SHAPE_WORDS) rest = rest.replace(re, ' ');
  rest = rest.replace(RESOLUTION_RE, ' ').replace(new RegExp(`\\b(?:hoja|papel|carta|oficio|legal|tabloide|a[0-7]|redes|sociales|video|videos|canal|pagina|cuenta|perfil|rectangulo|${UNITS})\\b`, 'g'), ' ');
  return rest.replace(/[^a-z0-9 ]/g, ' ').split(' ').every((word) => !word || FILLER.has(word) || ASKING_RE.test(word));
}

/**
 * Whether the picture stays as it is, with every pixel, in another file or size:
 * «pásala a JPG», «en 1920 × 1080». «En 4K» asks for detail that it does not have.
 * @param {object|null} format  one of the formats of the message
 * @param {{ width: number, height: number }} current  the picture
 */
const onlyConverts = (text, format, current) => asksOnlyForFormat(text) && (format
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
  return [format.name, format.exact ? `${format.width} × ${format.height}` : ratioName(format)].filter(Boolean).join(' · ');
}

module.exports = {
  readFormat, readNewFormat, readFormats, readFileTypes, replacedFiles, fileNote, readQuality, asksOnlyForFormat, onlyConverts,
  nearestRatio, sameShape, wholeRatio, orientationOf, canvasName, formatLabel, KNOWN_RATIOS,
};
