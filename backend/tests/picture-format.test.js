'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const formats = require('../src/services/media/picture-format');
const { formatReadings: readingsOf } = require('../src/services/media/format-doubts');

const { readFormat, readNewFormat, readFormats, readFileTypes, replacedFiles, readQuality, asksOnlyForFormat, onlyConverts } = formats;
/** «name width×height», or «name w:h» when it is only a ratio. */
const shown = (format) => format && `${format.name} ${format.exact ? `${format.width}×${format.height}` : formats.wholeRatio(format)}`.trim();
const each = (cases, read) => { for (const [words, expected] of Object.entries(cases)) assert.equal(shown(read(words)), expected, words); };
const none = (cases, read) => { for (const words of cases.split(' | ')) assert.equal(shown(read(words)), null, words); };

// Luis, 2026-12-24: a square picture came back.
test('the reported message asks for a YouTube thumbnail', () => {
  const format = readNewFormat('Está perfecto esta última ahora quiero que sea una miniatura para youtube');
  assert.equal(shown(format), 'miniatura de YouTube 1280×720');
  assert.match(format.note, /bottom-right corner has no words/);
  assert.equal(formats.formatLabel(format), 'miniatura de YouTube · 1280 × 720');
  assert.equal(formats.canvasName(format), 'horizontal 16:9 (miniatura de YouTube)');
});

test('each place of each network has the size it publishes', () => each({
  'ahora para historia de instagram': 'historia de Instagram 1080×1920',
  'portada de Facebook': 'portada de Facebook 1640×624',
  'que sea rectángulo par aportada de Facebook': 'portada de Facebook 1640×624',
  'para la portada de mi video de YouTube': 'miniatura de YouTube 1280×720',
  'banner para mi canal de YouTube': 'portada de YouTube 2560×1440',
  'un post para Instagram': 'publicación de Instagram 1080×1350',
  'para LinkedIn': 'LinkedIn 1200×627',
  'portada de LinkedIn de mi empresa': 'portada de empresa de LinkedIn 2256×382',
  'encabezado para X': 'portada de X 1500×500',
  'hazla para TikTok': 'TikTok 1080×1920',
  'una portada para mi podcast en Spotify': 'portada de Spotify 3000×3000',
  'para el estado de WhatsApp': 'historia de WhatsApp 1080×1920',
  'para mis redes sociales': 'redes sociales 1080×1350',
  'an Instagram story': 'historia de Instagram 1080×1920',
}, readNewFormat));

test('paper comes with the pixels to print it at its real size', () => {
  const centimetres = {
    'en A4': 'A4 21×29.7',
    'tamaño carta': 'carta 21.6×27.9',
    'un afiche para mi bodega': 'afiche 29.7×42',
    'un afiche horizontal para mi bodega': 'afiche 42×29.7',
    'diseña mi tarjeta de presentación': 'tarjeta de presentación 9×5',
    'un cartel de 60 x 90 cm': '60 × 90 cm 60×90',
    'una foto de 10x15': '10 × 15 cm 10×15',
    'un volante en A5': 'A5 14.8×21',
  };
  for (const [words, expected] of Object.entries(centimetres)) {
    const { name, width, height, dpi } = readFormat(words);
    assert.equal(`${name} ${[width, height].map((pixels) => Math.round(pixels / dpi * 25.4) / 10).join('×')}`, expected, words);
    assert.ok(dpi <= 300 && width * height <= 9_100_000, `${words}: ${width}×${height}`);
  }
});

test('pixels, ratios and shapes said with words', () => each({
  'hazla de 1200x628': '1200×628',
  'en 1920 por 1080 pixeles': '1920×1080',
  'un banner de 728x90': '728×90',
  'en 16:9': '16:9',
  'relación 4 a 5': '4:5',
  'hazla vertical': '3:4',
  'que quede cuadrada': '1:1',
  'más ancha que alta': '16:9',
  'formato cine': '7:3',
}, readNewFormat));

test('the shape said wins over the usual one of the piece', () => {
  assert.equal(shown(readFormat('una historia cuadrada')), 'historia 1080×1080');
  assert.equal(shown(readFormat('un post horizontal para facebook')), 'publicación de Facebook 1200×630');
});

test('a piece counts when it is asked for, not when it is in the scene', () => {
  none(['una chica con un afiche en la mano', 'un gato leyendo una revista', 'un hombre mirando su celular', 'un jardín vertical', 'un audi A4 en la playa', 'el tren sale a las 9:16', 'una mesa rectangular de madera',
    'la historia del Perú', 'una historia de terror', 'una madre con su tarjeta de crédito', 'un perro en la playa'].join(' | '), readFormat);
  none(['ponle un banner atrás', 'el logo más grande', 'la portada en azul', 'dibuja un rectángulo rojo', 'cambia el color', 'agrega un afiche en la pared', 'quita el icono', 'ponle un sombrero'].join(' | '), readNewFormat);
  // What it has to say is written in the picture.
  assert.equal(readNewFormat('que diga «Portada de Facebook»'), null);
});

test('several formats in one message are all of them', () => {
  const read = (words, readOne = readNewFormat) => readFormats(words, readOne).map(shown);
  assert.deepEqual(read('dámela en historia, post y portada de Facebook'), ['historia 1080×1920', 'publicación 1080×1350', 'portada de Facebook 1640×624']);
  assert.deepEqual(read('en 16:9, 1:1 y 9:16'), ['16:9', '1:1', '9:16']);
  assert.deepEqual(read('miniatura para YouTube y portada de Facebook'), ['miniatura de YouTube 1280×720', 'portada de Facebook 1640×624']);
  assert.deepEqual(read('portada de Facebook y LinkedIn'), ['portada de Facebook 1640×624', 'portada de LinkedIn 1584×396']);
  assert.deepEqual(read('un logo y una tarjeta para mi empresa', readFormat), ['logo 1:1', 'tarjeta 1063×591']);
  assert.equal(read('dámela en todos los formatos').length, 4);
  assert.deepEqual(read('portada de Facebook en jpg, png y pdf'), ['portada de Facebook 1640×624']);
  // One picture serves two places of the same size.
  assert.deepEqual(readFormats('un post para Facebook e Instagram', readFormat).map(formats.formatLabel), ['publicación de Facebook, publicación de Instagram · 1080 × 1350']);
  // A list of things in the scene is one picture.
  assert.deepEqual(read('una foto de un gato y un afiche en la pared', readFormat), []);
  assert.deepEqual(read('un gato y un perro', readFormat), []);
});

test('what describes or turns the piece before it is no other picture', () => {
  const several = (words, readOne = readFormat) => readFormats(words, readOne).map(shown).join(' | ') || null;
  // «crea una portada de Facebook para mi tienda, con fondo azul» painted two pictures, and both were paid for.
  for (const [words, all] of Object.entries({
    'crea una portada de Facebook para mi tienda, con fondo azul': 'portada de Facebook 1640×624', 'create a LinkedIn banner, with my logo': 'portada de LinkedIn 1584×396',
    'crea una portada para mi libro, estilo vintage': 'portada de libro 1600×2560', 'una portada para mi libro de poemas, con una luna, velas y el mar': 'portada de libro 1600×2560', 'haz un banner para mi página web, estilo moderno': 'banner web 1920×640',
    'Crea un flyer para mi bar. También quiero un banner, con mi logo': 'volante 1748×2480 | portada 16:9', 'crea un banner para Facebook, con flores, para LinkedIn y para mi web': 'portada de Facebook 1640×624 | portada de LinkedIn 1584×396 | banner web 1920×640', 'crea foto de perfil y portada para Facebook, con mi logo': 'foto de perfil 1:1 | portada de Facebook 1640×624',
    'make a cover for Facebook, LinkedIn and Twitter, with my logo': 'portada de Facebook 1640×624 | portada de LinkedIn 1584×396 | portada de X 1500×500',
    'crea un banner para Facebook con globos y serpentinas': 'portada de Facebook 1640×624', 'haz un sticker para WhatsApp, un perrito saludando': 'sticker de WhatsApp 512×512', 'design a YouTube banner, gaming style': 'portada de YouTube 2560×1440',
    'Quiero un banner para Facebook\nDulce Luna\nTortas y cupcakes\nWhatsApp 987654321\nInstagram @dulceluna': 'portada de Facebook 1640×624', 'crea un banner para mi web de diseño, logos, tarjetas, flyers': 'banner web 1920×640',
    'crea una portada para Facebook y para mi página web': 'portada de Facebook 1640×624 | portada 16:9', 'crea un banner para YouTube, Twitch y Kick': 'portada de YouTube 2560×1440 | portada de Twitch 1200×480 | portada 16:9', 'crea un banner de YouTube, otro para mi tienda': 'portada de YouTube 2560×1440 | portada 16:9',
    // A list of pieces, and what is seen in one of them.
    'un post para Instagram y un logo': 'publicación de Instagram 1080×1350 | logo 1:1', 'historia, post y flyer para mi barbería': 'historia 1080×1920 | publicación 1080×1350 | volante 1748×2480', 'quiero un sticker, una postal de mi barbería': 'sticker 1:1 | postal 1772×1181',
    'crea un post más una historia': 'publicación 1080×1350 | historia 1080×1920', 'quiero un banner con mi foto y un logo': 'portada 16:9', 'me ayudas con una miniatura, fondo negro, y un diploma para mi escuela': 'miniatura 1280×720 | diploma 3508×2480',
    // The size said later is the one of that piece, and not the size of what it sells.
    'crea un flyer para mi gimnasio, tamaño A4, con precios': 'A4 2480×3508', 'crea un flyer para mi pollería, formato 9:16': 'volante 9:16', 'un post, fondo rojo, 1080x1080': 'publicación 1080×1080', 'gafete para evento, 8x12 cm': '8 × 12 cm 945×1417',
    'create a flyer selling a rug, 160x230 cm': 'volante 1748×2480 | 160 × 230 cm 2457×3531', 'crea un afiche del concierto de rock, 20:09': 'afiche 2514×3555', 'crea un post del partido, 16:10': 'publicación 1080×1350 | publicación 8:5',
    // However they ask for it, and whatever they tell first.
    'me gustaría un banner y una tarjeta para mi negocio': 'portada 16:9 | tarjeta 1063×591', 'buenas tardes, ocupo un logo': 'logo 1:1', 'haceme un afiche para la feria': 'afiche 2514×3555', 'Mi negocio se llama Dulce Luna\nquiero una publicación': 'publicación 1080×1350',
    'un cartel que diga quiero un logo': 'afiche 2514×3555', 'busco un hombre con un logo en la camisa': null,
    // How the piece lies.
    'crea un flyer para mi bar, horizontal': 'volante 2480×1748', 'crea un flyer para mi pollería y que sea vertical': 'volante 1748×2480', 'quiero un flyer para la fiesta, vertical y cuadrado': 'volante 1748×2480 | 1:1',
    'crea un flyer en 2 versiones, vertical y horizontal': 'volante 1748×2480 | 16:9', 'crea un flyer vertical, horizontal': 'volante 1748×2480 | 16:9', 'vertical, horizontal': '3:4 | 16:9',
    'necesito una tarjeta y una invitación, en vertical': 'tarjeta 1063×591 | invitación 1500×2100', 'crea una historia para mi bar, 9:16': 'historia 9:16', 'crea un anuncio para Instagram, en 4:5 y en historia': 'publicación de Instagram 1080×1350 | historia 1080×1920',
    'crea una historia para mi bar y otra en 9:16': 'historia 1080×1920 | historia 9:16', 'una historia con el precio y una 9:16 sin el precio': 'historia 1080×1920 | 9:16', 'crea un banner para mi web, 1920x600, 1200x400': 'banner web 1920×640 | 1920×600 | 1200×400',
    // Diplomas and leaflets lie on the sheet that is named.
    'crea un certificado para mi curso, tamaño A4': 'diploma, A4 3508×2480', 'un diploma A4 para mis alumnos': 'A4 3508×2480', 'un diploma A4 vertical': 'A4 2480×3508', 'crea un tríptico sobre el dengue en A4': 'A4 3508×2480',
    'Plan de clase y un diploma tamaño A4': 'A4 3508×2480', 'crea un menú para mi restaurante y un tríptico': 'menú 2480×3508 | tríptico 3508×2480',
    'crea un tríptico y un flyer en A4 para mi clínica': 'tríptico 3508×2480 | A4 2480×3508', 'necesito un diploma y un afiche en A4 para mi escuela': 'diploma 3508×2480 | A4 2480×3508',
    // Another piece, or another one of the same, is no description of the first.
    'crea una portada de Facebook, con fondo azul, y un anuncio para mi tienda': 'portada de Facebook 1640×624 | publicación 1080×1350', 'crea una portada de Facebook que diga Feliz Navidad y otra que diga Feliz Año Nuevo': 'portada de Facebook 1640×624 | portada 16:9',
    'crea una tarjeta de presentación y un anuncio horizontal para mi negocio': 'tarjeta de presentación 1063×591 | 16:9', 'crea un flyer, un anuncio y una historia para mi bar': 'volante 1748×2480 | historia 1080×1920',
    'crea un flyer, un anuncio de mi bar': 'volante 1748×2480', 'an instagram story, an ad for my shop': 'historia de Instagram 1080×1920',
    // A letter stands on it.
    'crea una constancia de trabajo en A4': 'A4 2480×3508', 'certificado médico en A4': 'A4 2480×3508', 'certificado laboral tamaño carta': 'carta 2550×3300', 'crea una constancia de estudios para mi colegio, tamaño A4': 'diploma, A4 2480×3508', 'constancia de participación en A4': 'A4 3508×2480', 'constancia de posesión tamaño A4': 'A4 2480×3508', 'certificado de soltería tamaño A4': 'A4 2480×3508',
    // The one that a course gives does not turn its poster.
    'flyer A5 del curso de Excel con certificado incluido': 'A5 1748×2480', 'comunicado en A4: el certificado se recoge en secretaría': 'A4 2480×3508', 'Afiche tamaño A3 para la feria:\n1. Danza\n2. Entrega de diplomas': 'A3 2514×3555', 'A4 leaflet for my cleaning company': 'A4 2480×3508',
    // «1 flyer» is «un flyer», unless there are more of some: those are counted.
    'quiero 1 flyer y 1 post para mi pollería': 'volante 1748×2480 | publicación 1080×1350', 'necesito 1 post, 1 historia y 1 tarjeta': 'publicación 1080×1350 | historia 1080×1920 | tarjeta 1063×591',
    '1 flyer para mi pollería, 1 sticker gratis por compra': 'volante 1748×2480',
    'quiero 2 flyers y 1 banner para mi negocio': 'volante 1748×2480', 'create a flyer with 2x1 burgers': 'volante 2:1', 'create a flyer with 2 x 1 burgers': 'volante 2:1',
    'crea dos fotos de perfil, una para Instagram y otra para WhatsApp': 'foto de perfil 1:1 | foto de perfil de Instagram, foto de perfil de WhatsApp 1080×1080', 'hazme 3 imágenes para mi cuenta de Instagram': 'Instagram 1080×1350',
    // What is inside the design is no other piece, and another picture is, also when it has the same shape.
    'hazme un flyer con 1 foto de mi local y 1 logo de mi empresa': 'volante 1748×2480', 'afiche de la rifa, premios: 1 televisor, 1 celular y 1 canasta': 'afiche 2514×3555', 'necesito una lámina tamaño A1 y un sticker': 'A1 2502×3543 | sticker 1:1',
    'una historia para Instagram y una imagen 9:16 de un perro con lentes': 'historia de Instagram 1080×1920 | 9:16',
    // Several designs of one piece, unless each has its shape or they are of the one that is there.
    '3 opciones de flyer': 'volante 1748×2480', '3 ideas de historia para mi spa': 'historia 1080×1920', '3 opciones de flyer, tamaño carta': 'carta 2550×3300', 'crea dos versiones del afiche, una en 9:16 y otra en 1:1': '9:16 | 1:1', 'quiero 3 variaciones del logo': null,
    'dibujo de un dragón, tipo historia medieval': null,
  })) assert.equal(several(words), all, words);
  // How to call them: «teléfono 987654321» was a phone wallpaper beside the business card, and both were paid for.
  for (const [words, all] of Object.entries({
    'crea una tarjeta de presentación para un abogado, Juan Pérez, teléfono 987654321': 'tarjeta de presentación 1063×591', 'crea un flyer para mi pollería, WhatsApp: +51 987 654 321, instagram @donpepe': 'volante 1748×2480',
    'crea un flyer de mi taller y mi número de celular es 987654321': 'volante 1748×2480', 'create a flyer for my bakery, phone 555-123-4567': 'volante 1748×2480',
    'crea un post para Instagram @luna, Facebook @luna y TikTok @luna': 'publicación de Instagram, publicación de Facebook 1080×1350 | publicación de TikTok 1080×1920',
    'crea un banner para mi bar, Facebook: @mibar': 'portada 16:9', 'crea una portada de libro, facebook @autor': 'portada de libro 1600×2560',
    'crea un post para Instagram @mibar': 'publicación de Instagram 1080×1350', 'crea una portada para mi Facebook @mitienda': 'portada de Facebook 1640×624', 'historia instagram @mibar, fondo rojo': 'historia de Instagram 1080×1920',
    'historia con flores, Instagram @mibar': 'historia de Instagram 1080×1920', 'crea un volante para mi pollería, Facebook: Pollería Don Pepe': 'volante 1748×2480', 'crea un flyer para mi bar\nfacebook.com/mibar': 'volante 1748×2480', 'crea un banner, síguenos en Facebook, Instagram y TikTok': 'portada 16:9',
    'una historia para Instagram, cel. 999 888 777': 'historia de Instagram 1080×1920', 'Facebook: portada, Instagram: historia': 'portada de Facebook 1640×624 | historia de Instagram 1080×1920', 'una portada y un flyer, facebook @luna': 'portada de Facebook 1640×624 | volante 1748×2480', 'portada facebook 1640 624': 'portada de Facebook 1640×624', 'fondo celular 1080 1920 de anime': 'fondo de celular 1290×2796', 'estado whatsapp 1080 1920': 'historia de WhatsApp 1080×1920',
  })) assert.equal(several(words), all, words);
  // The size after a phone number stays, and so do the networks where it goes.
  for (const [words, all] of Object.entries({
    'Flyer para mi pollería\nWhatsApp: 987654321\n1080x1350 px': '1080×1350', 'etiqueta para mis mermeladas, wsp 987654321 8x5 cm': '8 × 5 cm 945×591', 'crea un flyer para mi bar, whatsapp 987654321 1080x1080': 'volante 1080×1080',
    'crea un post para Instagram y TikTok @luna': 'publicación de Instagram 1080×1350 | publicación de TikTok 1080×1920', 'crea una imagen de una torta de chocolate para subir a mi Instagram @dulcesana': 'Instagram 1080×1350', 'una portada para nuestro tiktok @lunabar': 'portada de TikTok 1080×1920',
    'crea un post para mi bar. TikTok @luna': 'publicación 1080×1350', 'crea un flyer para mi bar, pedidos al WhatsApp 987654321': 'volante 1748×2480',
  })) assert.equal(several(words), all, words);
  // What is published in a profile is no avatar.
  for (const [words, all] of Object.entries({
    'crea 5 imágenes para mi perfil de Instagram de repostería': 'Instagram 1080×1350', 'crea 5 iconos para mi perfil de instagram: precios, envíos y contacto': 'Instagram 1080×1350', 'una imagen para mi perfil de Instagram': 'foto de perfil de Instagram 1080×1080',
    'crea 4 fotos de perfil para whatsapp, una con gafas, una con sombrero, una sonriendo y una seria': 'foto de perfil de WhatsApp 1080×1080',
  })) assert.equal(several(words), all, words);
  // A number that they do not give yet was that wallpaper too, and it took the whole picture with it.
  for (const [words, all] of Object.entries({
    'un post con mi número de celular': 'publicación 1080×1350', 'una tarjeta con mi número de teléfono y mi correo': 'tarjeta 1063×591', 'un afiche de se busca con número de teléfono': 'afiche 2514×3555', 'un flyer de reparación de celular': 'volante 1748×2480',
    'un post con mis redes: Instagram, Facebook y TikTok': 'publicación 1080×1350', 'una tarjeta con nuestras redes sociales: instagram @luna y tiktok @luna': 'tarjeta 1063×591',
    'un fondo para mi celular con mi número de teléfono': 'fondo de celular 1290×2796', 'un fondo de celular': 'fondo de celular 1290×2796', 'publicaciones para mis redes: Instagram y TikTok': 'publicación de Instagram 1080×1350 | publicación de TikTok 1080×1920',
  })) assert.equal(several(words), all, words);
  for (const [words, all] of Object.entries({
    'agrega mi número de teléfono': null, 'quita el número de celular': null, 'quita el cuadrado': null, 'hazla un cuadrado': '1:1', 'cambia el número de teléfono a 999888777': null, 'quita el número de teléfono y corrige el texto\npara Facebook': 'Facebook 1080×1350', 'cambia el número de teléfono y pásala a post de Instagram': 'publicación de Instagram 1080×1350',
  })) assert.equal(several(words, readNewFormat), all, words);
  each({ 'hazla historia': 'historia 1080×1920', 'pásala a historia': 'historia 1080×1920', 'adapta estas imágenes para mi cuenta de Instagram': 'Instagram 1080×1350' }, readNewFormat);
  assert.equal(several('hazla historia y post', readNewFormat), 'historia 1080×1920 | publicación 1080×1350');
  assert.equal(several('ponle 2x1 en pizzas y hazla 3x1', readNewFormat), '3:1');
  assert.equal(several('pon el instagram @lunabar. convierte en un flyer', readNewFormat), 'volante 1748×2480', 'the full stop is not in the handle');
  // «misa 9:20 am» is a time.
  none('misa a las 9:16 | misa 9:20 am | reunión 4:05 pm | concierto 9:16 hrs', readFormat);
});

test('how many pixels it has is no other picture, and full HD has the shape that was asked for', () => {
  const several = (words, readOne = readFormat) => readFormats(words, readOne).map(shown).join(' | ') || null;
  // «crea un flyer para mi bar, en 4K» painted the flyer and a landscape, and «una historia en full HD» lay down.
  for (const [words, all] of Object.entries({
    'crea un flyer para mi bar, en 4K': 'volante 1748×2480', 'crea una historia para mi bar, letras grandes, calidad 4K': 'historia 2160×3840', 'una foto de mi abuela, 9:16, en 4K': '4K 2160×3840', 'una foto de mi abuela, hiperrealista 4K, vertical': '4K 2880×3840',
    'crea un post, full HD, para mi tienda': 'publicación 1080×1350', 'crea un flyer y una historia para mi bar, en ultra HD': 'volante 1748×2480 | historia 1080×1920', 'crea un logo, 4K, y un post para mi bar': 'logo 1:1 | publicación 1080×1350',
    'una historia en full HD': 'historia 1080×1920', 'una foto 9:16 en full HD': 'Full HD 1080×1920', 'una imagen vertical en 1080p': 'Full HD 1080×1920', 'un flyer full HD': 'volante 1748×2480', 'un banner full HD': 'portada 1920×1080',
    'una imagen de un gato en full HD': 'Full HD 1920×1080', 'un fondo de pantalla full HD': 'fondo de escritorio 1920×1080', 'un fondo de pantalla 4K': 'fondo de escritorio 3840×2160', 'una imagen de un gato en 4K': '4K 3840×2160', 'una imagen de un gato en 720p': 'HD 1280×720',
    'una foto de mi abuela, A4': 'A4 2480×3508', 'foto de un Audi, A4, rojo': null,
    // The shape of a photograph, and not an offer.
    'crea una imagen 3x2 en acuarela de un gato': '3:2', 'una foto 3x2 en primer plano': '3:2', 'un paisaje 3x2 en montañas nevadas': '3:2', 'un cuadro de Lima en 2x1 en tonos azules': '2:1',
  })) assert.equal(several(words), all, words);
  // A picture that exists keeps its shape.
  const tall = (words) => several(words, (part) => readNewFormat(part, { width: 900, height: 1600 }));
  assert.deepEqual(['hazla en full HD', 'hazla vertical y en 4K', 'en historia y en 4K', 'dámela en full HD y en 4K', 'en 4K y en A4'].map(tall),
    ['Full HD 1080×1920', '4K 2880×3840', 'historia 2160×3840', 'Full HD 1080×1920 | 4K 2160×3840', '4K 2160×3840 | A4 2480×3508']);
  assert.ok(['hazla en full HD', 'en 1080p', 'dámela en 4K y en 8K', 'tarjeta para mi mamá', 'menú para mi restaurante', 'cartel 90x120'].every(formats.asksOnlyForFormat));
  assert.equal(formats.asksOnlyForFormat('fondo de pantalla del real madrid para mi compu'), false);
  for (const words of ['crea un flyer para mi bar, en 4K', 'crea una historia para mi bar, en 4K', 'un post, full HD, para mi tienda']) assert.equal(formats.formatReadings(words, readFormat).all, null, words);
});

// 2,300 messages written as people write them were read by hand (2026-12-29): these are what they had in common.
const painted = (words, readOne = readFormat) => formats.formatReadings(words, readOne).read.map(shown).join(' | ') || null;
const allPainted = (cases, readOne) => { for (const [words, expected] of Object.entries(cases)) assert.equal(painted(words, readOne), expected, words); };

test('a piece is painted for the place where they say that it is seen', () => {
  allPainted({
    'me haces un flyer formato historia para mi cumple': 'historia 1080×1920', 'una invitación para mi estado': 'historia 1080×1920', 'hazme un flyer para historia de mi fiesta': 'historia 1080×1920', 'una infografía para diapositiva': 'diapositiva 1920×1080',
    'un banner, en 9:16': 'portada 9:16', 'un flyer, para historias de Instagram': 'historia de Instagram 1080×1920', 'una portada con la foto de mis hijos, es para Facebook': 'portada de Facebook 1640×624',
    'una portada de reel que diga 3 tips': 'portada de reel 1080×1920', 'un fondo de pantalla de un bosque para mi compu': 'fondo de escritorio 3840×2160', 'un fondo de pantalla, es para mi laptop': 'fondo de escritorio 3840×2160',
    'fondo de pantalla para celular y PC de un paisaje': 'fondo de celular 1290×2796 | fondo de escritorio 3840×2160', 'un post y una historia de Navidad': 'publicación 1080×1350 | historia 1080×1920',
    // Two places, or something that only sounds like one.
    'una invitación, para WhatsApp y para imprimir': 'invitación 1500×2100 | WhatsApp 1080×1920', 'una infografía para el estado de Jalisco': 'infografía 2:3', 'un afiche para la historia de la danza peruana': 'afiche 2514×3555', 'un flyer para la publicación de mi libro': 'volante 1748×2480', 'una imagen de mi estado de ánimo': null,
  });
  allPainted({ 'hazla portada, para Facebook': 'portada de Facebook 1640×624', 'pásala a mi estado': 'estado 1080×1920', 'agrega el estado de Veracruz abajo': null }, readNewFormat);
});

test('the network of somebody is where it goes, unless it says how to find them', () => allPainted({
  'un logo para mi Instagram': 'foto de perfil de Instagram 1080×1080', 'un logo para mis redes': 'logo 1:1', 'portada y foto de perfil para mi Facebook': 'portada de Facebook 1640×624 | foto de perfil de Facebook 1080×1080',
  'quiero renovar mi Facebook, hazme una portada con flores': 'portada de Facebook 1640×624', 'una portada pa mi face con mi familia': 'portada de Facebook 1640×624', 'una portada para mi YouTube, mi Facebook y mi TikTok': 'portada de YouTube 2560×1440 | portada de Facebook 1640×624 | portada de TikTok 1080×1920',
  'una portada para celebrar mis 5000 seguidores en TikTok': 'portada de TikTok 1080×1920', 'un banner que diga síganme en Instagram @lucho.dibuja': 'portada 16:9', 'un flyer con mi Facebook y mi WhatsApp': 'volante 1748×2480', 'un banner de cumpleaños de TikTok para Valeria': 'portada 16:9',
  'cover 4K para Facebook de Naruto': 'portada de Facebook 3840×1461', 'un flyer para una fiesta, DJ en vivo, cover 50 soles': 'volante 1748×2480',
}));

test('each piece is what people call by that name', () => allPainted({
  'una portada para mi novela, para Amazon': 'portada de libro 1600×2560', 'portada de libro para Amazon Kindle': 'portada de libro 1600×2560', 'una portada para mi álbum, para Instagram': 'portada de álbum 3000×3000 | portada de Instagram 1080×1920',
  'una tarjeta para el día de la madre': 'tarjeta 1500×2100', 'mi papá cumple 60 años, quiero una tarjeta': 'tarjeta 1500×2100', 'una tarjeta para mi mejor amiga que se va de viaje': 'tarjeta 1500×2100', 'una tarjeta para mi negocio de tortas': 'tarjeta 1063×591', 'una tarjeta de regalo para el día de la madre, spa Bella': 'tarjeta 1063×591',
  'una carátula para geografía': 'portada A4 2480×3508', 'una portada para mi libreta de ciencias': 'portada A4 2480×3508', 'una carátula para mi presentación': 'diapositiva 1920×1080', 'una carátula para mi disco con mi foto y un arpa': 'portada de álbum 3000×3000', 'una portada para mi historia de Wattpad': 'portada de libro 1600×2560',
  'un folleto tríptico del dengue': 'tríptico 3508×2480', 'un folleto para mi clínica': 'volante 1748×2480', '100 tarjetas para mi tienda': 'tarjeta 1063×591',
}));

test('what is made to go somewhere, or only written there, is not that piece', () => {
  allPainted({
    'un logo para mi menú': 'logo 1:1', 'un post para el menú del día': 'publicación 1080×1350', '3 fotos de comida para mi menú, ceviche y causa': null, 'un logo para la carátula': 'logo 1:1', 'un diseño para mi menú': 'menú 2480×3508',
    '3 fotos para el menú de mi restaurante': null, 'un logo para la carta de mi cevichería': 'logo 1:1', 'una imagen horizontal y una vertical de un café para mi menú': '16:9 | 3:4', 'un sticker para el estado': 'sticker 1:1', 'un menú para historia': 'historia 1080×1920',
    'hazme un flyer para mi imprenta: 100 tarjetas por 25 soles': 'volante 1748×2480', 'un flyer para mi restaurante: menú ejecutivo, parrillas y postres': 'volante 1748×2480', 'un afiche para mi imprenta: 1000 volantes por 80 soles': 'afiche 2514×3555',
    'necesito para mi marca: logos, tarjetas y volantes': 'logo 1:1 | tarjeta 1063×591 | volante 1748×2480', 'menú de 15 soles, foto de un ceviche': null, 'menú del día 12: foto del plato': null,
    'una imagen para Instagram con 6 fotos de perfil en círculos': 'Instagram 1080×1350', 'una imagen para ponerla a mi Facebook @zapas': 'Facebook 1080×1350', 'flyer estado WhatsApp 987654321, vendo tortas': 'historia de WhatsApp 1080×1920',
    'una publicación para mi taller, síguenos en Facebook WhatsApp 987 654 321': 'publicación 1080×1350', 'crea una imagen\nFormato: historia\nFondo: azul': 'historia 1080×1920', 'I need a cover letter': null,
    'título: Gran apertura, crea un flyer': 'volante 1748×2480', 'texto: feliz día mamá, hazme una tarjeta para ella': 'tarjeta 1500×2100', 'necesito diseños para mi cafetería: logo, menú y flyers': 'logo 1:1 | menú 2480×3508 | volante 1748×2480',
  });
  allPainted({
    'agrega abajo: 1000 volantes por 80 soles': null, 'ponle: 50 tarjetas por 25 soles': null, 'ponle el texto: menú del día': null, 'cambia el texto a: tarjetas y volantes desde 20 soles': null, 'ponle abajo: un cartelito que diga oferta': null,
    'ponle formato: historia': 'historia 1080×1920', 'hazla más apetitosa para mi menú': null,
  }, readNewFormat);
  // The photo of a dish that goes in it, or the menu itself: whoever understands it says which.
  assert.deepEqual(formats.formatReadings('hazla para mi menú', readNewFormat).all.map(shown), ['menú 2480×3508']);
});

test('how it is typed changes nothing: in lines, joined with «&» or without the space after a comma', () => {
  allPainted({
    // The shape in a line and its place in the next one are of one picture.
    'crea una imagen cuadrada\npara Instagram': 'Instagram 1080×1080', 'necesito una imagen horizontal\npara Facebook': 'Facebook 1200×630', 'crea una imagen 9:16\npara Facebook': 'Facebook 9:16', 'crea una imagen\npara Instagram\nun logo': 'foto de perfil de Instagram 1080×1080',
    'un afiche\npara TikTok\ntamaño A5': 'A5 1748×2480', 'quiero\nun flyer': 'volante 1748×2480', 'un afiche\nun post\ngracias': 'afiche 2514×3555 | publicación 1080×1350', 'formato historia\nformato post': 'historia 1080×1920 | publicación 1080×1350',
    'un logo & un banner, para mi bar': 'logo 1:1 | portada 16:9', 'un logo - un post, para mi bar': 'logo 1:1 | publicación 1080×1350', 'necesito un logo junto con un banner, colores rojo y negro': 'logo 1:1 | portada 16:9',
    'quiero un post además de una historia, WhatsApp 987654321': 'publicación 1080×1350 | historia 1080×1920', 'un flyer así como una historia, WhatsApp 987654321': 'volante 1748×2480 | historia 1080×1920', 'un banner para Café & Carta': 'portada 16:9',
    'crea un anuncio para facebook,instagram y tiktok @luna.shop': 'publicación de Facebook, publicación de Instagram 1080×1350 | publicación de TikTok 1080×1920', 'crea un anuncio para facebook; instagram y tiktok @luna.shop': 'publicación de Facebook, publicación de Instagram 1080×1350 | publicación de TikTok 1080×1920',
    'crea un post para Instagram y también TikTok @luna': 'publicación de Instagram 1080×1350 | publicación de TikTok 1080×1920', 'una portada de Facebook con flores y una etiqueta para mis frascos': 'portada de Facebook 1640×624 | portada 16:9',
    'un flyer & un estado para mi negocio, WhatsApp 987654321': 'volante 1748×2480 | estado 1080×1920', 'necesito mi logo en:\ntarjetas\nstickers\nvolantes': 'tarjeta 1063×591 | sticker 1:1 | volante 1748×2480', 'quiero mi menú en: historia, post y banner': 'historia 1080×1920 | publicación 1080×1350 | portada 16:9',
    'un flyer para mi bar,9x5 cm': '9 × 5 cm 1063×591', 'un afiche para mi pollería 🍗,50x70 cm': '50 × 70 cm 2520×3528', 'una lona de 1,5 x 2 m': '1,5 × 2 m 2539×3386',
  });
  allPainted({ 'hazla cuadrada\npara Instagram': 'Instagram 1080×1080', 'conviértela a 1:1\npara Facebook': 'Facebook 1:1', 'ahora hazla vertical\npara YouTube': 'YouTube 720×1280', 'ponla en 16:09': '16:9' }, readNewFormat);
  // It may be one more, or something in the first: whoever understands it says which.
  for (const [words, all] of Object.entries({
    'un logo para mi bar & un banner': ['logo 1:1', 'portada 16:9'], 'una portada de Facebook para mi tienda y un diseño para bolsas': ['portada de Facebook 1640×624', 'portada 16:9'],
    'necesito un flyer, tamaño A4, para Facebook': ['volante 1748×2480', 'A4 2480×3508', 'Facebook 1080×1350'],
  })) assert.deepEqual(formats.formatReadings(words, readFormat).all.map(shown), all, words);
});

test('what sounds like a place, a size or another piece is read for what it is', () => {
  allPainted({
    // With their logo it still goes to the networks, and a logo for them is that logo.
    'hazme un flyer para redes sociales con mi logo': 'redes sociales 1080×1350', 'un logo para redes sociales': 'logo 1:1', 'anuncio con fondo tecnológico para servicio de reparación de pc': null, 'curso de excel, fondo verde, imagen de una laptop': null,
    'un fondo de pantalla con flores para mi laptop': 'fondo de escritorio 3840×2160', 'crea una hamburguesa realista para mi menú': null, 'el menú de una app de comida': 'menú 2480×3508', 'una app con menú lateral': null, 'una carátula para mi blog': null, 'una carátula para historia': 'portada A4 2480×3508', 'hazme la carátula de mi nuevo disco': 'portada de álbum 3000×3000', 'una carátula para mi banda de rock': null,
    'un banner cuadrado para facebook': 'portada de Facebook 1080×1080', 'hazme un logo en horizontal': 'logo 16:9', 'quiero que mi logo sea horizontal, se llama Moda Luna': 'logo 16:9', 'mi nombre en vertical con flores': '3:4', 'un flyer con el logo en vertical': 'volante 1748×2480', 'un flyer con el título en horizontal': 'volante 1748×2480',
    // A card for the barbershop of a brother is no greeting to him.
    'tarjeta para la barbería de mi hermano, corte a 15 soles': 'tarjeta 1063×591', 'tarjeta para fotógrafa de bodas y bautizos': 'tarjeta 1063×591', 'tarjetas para los recuerdos del bautizo de mi hija': 'tarjeta 1063×591', 'una tarjeta para la graduación de mi hermana': 'tarjeta 1500×2100',
    'usa este logo para: tarjetas, flyers y un banner': 'tarjeta 1063×591 | volante 1748×2480 | portada 16:9', 'un flyer para mi imprenta: tarjetas, volantes y stickers': 'volante 1748×2480',
    'historia de cumpleaños de instagram para mi amiga': 'historia de Instagram 1080×1920', 'portada de cumpleaños de facebook': 'portada de Facebook 1640×624', 'banner de cumpleaños de TikTok para mi hija': 'portada 16:9', 'foto para amazon de una funda para kindle': 'Amazon 2000×2000',
    // The subject, the shorts and the magazine are no story.
    'infografía para historia, imperio incaico': 'infografía 2:3', 'infografía para los estados del agua': 'infografía 2:3', 'flyer para shorts deportivos a 20 soles': 'volante 1748×2480', 'una infografía para publicación en revista': 'infografía 2:3', 'portada para estados financieros 2025': 'portada 16:9', 'infografía formato historia sobre el agua': 'historia 1080×1920', 'una tarjeta para historias clínicas': 'tarjeta 1063×591', 'un post sobre cultura e historia del Perú': 'publicación 1080×1350',
    // An offer, an open door and a size that comes with its price.
    'hazme un letrero de 2x10 tacos al pastor': 'afiche 2514×3555', 'letrero 24x7 para mi farmacia': 'afiche 2514×3555', 'un cartel de 2 por 1 en ceviche': 'afiche 2514×3555', 'banner de 3 por 2 en tela para los 15 de mi hija': 'portada 3:2', 'un banner para mi web, 1920x600 px': 'banner web 1920×600', 'quiero un cuadrado publicitario para mi tienda': '1:1', 'una lona de 3x2 para mi negocio': 'valla 3:2', 'letrero de 60x40 cm $10 el agua de coco': '60 × 40 cm 3661×2441', 'puertas de 80x210 cm a 250 soles, hazme un afiche': 'afiche 2514×3555',
    'menú para televisor full hd': 'menú 1920×1080', 'hazme un menú digital horizontal para la tv de mi cafetería': 'menú 1920×1080',
    'Vendo ropa por Facebook, necesito una portada para mi página': 'portada de Facebook 1640×624', 'un flyer de mi negocio, pedidos por Facebook': 'volante 1748×2480', 'sticker de buenos días por whatsapp': 'sticker de WhatsApp 512×512',
  });
  allPainted({
    'hazla para redes sociales sin logo': 'redes sociales 1080×1350', 'ponle fondo blanco a esta mochila para laptop': null, 'necesito este logo en horizontal': 'logo 16:9', 'que el título esté en vertical': null, 'con este flyer hazme: posts, historias y un banner': 'publicación 1080×1350 | historia 1080×1920 | portada 16:9',
    'ponme la foto cuadrada para instagram': 'Instagram 1080×1080', 'ponme la imagen horizontal': '16:9', 'ponle una foto horizontal abajo': null, 'agrega un árbol vertical': null, 'ahora pon la promo de 3x2 en vez de 2x1': null,
  }, readNewFormat);
  // The class of History or a story of the phone: whoever understands it says which.
  assert.deepEqual(formats.formatReadings('infografía para historia', readFormat).all.map(shown), ['infografía 2:3', 'historia 1080×1920']);
  assert.deepEqual(formats.formatReadings('necesito un letrero de 3 por 2 para mi lavandería', readFormat).all.map(shown), ['afiche 2514×3555', 'afiche 3:2']); // that offer, or its size
});

test('pieces that are counted and then told one by one are those, and «uno …» beside a piece is another one', () => {
  allPainted({
    'dos banners, uno para Facebook y otro para YouTube': 'portada de Facebook 1640×624 | portada de YouTube 2560×1440', 'create two banners, one for Facebook and one for YouTube': 'portada de Facebook 1640×624 | portada de YouTube 2560×1440',
    '3 banners: uno para facebook, otro para youtube y otro para mi web': 'portada de Facebook 1640×624 | portada de YouTube 2560×1440 | banner web 1920×640', 'hazme 2 banners, uno 3x1 y otro 2x1': 'portada 3:1 | portada 2:1',
    // Each one is that piece, and what only describes it is no other canvas.
    'crea dos afiches, uno vertical y otro horizontal': 'afiche 2514×3555 | afiche 3555×2514', '2 posts para facebook, uno cuadrado y uno horizontal': 'publicación de Facebook 1080×1080 | publicación de Facebook 1200×630', 'crea 2 banners para mi web, uno horizontal y uno vertical': 'banner web 1920×640 | banner web 640×1920',
    '3 logos para mi canal de youtube, uno en azul, uno en rojo y uno en negro': 'foto de perfil de YouTube 800×800', 'quiero 2 portadas de Facebook, una azul y una roja': 'portada de Facebook 1640×624', 'hazme 2 banners 3x1, uno azul y uno rojo': 'portada 3:1',
    'crea dos flyers, uno vertical y el otro horizontal': 'volante 1748×2480 | volante 2480×1748', 'hazme 2 banners uno de 2x1 metros y otro de 3x1 metros': '2 × 1 m 4173×2087 | 3 × 1 m 5079×1693',
    'dos logos, uno para facebook y otro para youtube': 'foto de perfil de Facebook 1080×1080 | foto de perfil de YouTube 800×800', 'hazme 3 logos y una tarjeta vertical': 'logo 1:1 | tarjeta 591×1063',
    'dos afiches, uno A3 y otro A4': 'afiche 2514×3555 | A4 2480×3508', 'dos flyers, uno para Instagram y otro para imprimir': 'volante 1748×2480 | Instagram 1080×1350', 'un flyer y dos banners, uno para Facebook y otro para YouTube': 'volante 1748×2480 | portada de Facebook 1640×624 | portada de YouTube 2560×1440',
    'un banner 3x1 y uno 2x1': 'portada 3:1 | portada 2:1', 'un banner horizontal y uno para WhatsApp': 'portada 16:9 | portada de WhatsApp 1920×1080', 'un post en A4 y uno azul': 'A4 2480×3508 | publicación 1080×1350', 'un banner para mi web, uno tamaño oficio': 'banner web 1920×640 | oficio 2424×3703',
    'un menú para imprimir y para instagram': 'menú 2480×3508 | Instagram 1080×1350', 'una portada de Facebook con flores y una luna': 'portada de Facebook 1640×624', 'una tarjeta para mi papá y una invitación para el almuerzo': 'tarjeta 1500×2100 | invitación 1500×2100',
  });
  allPainted({
    // From the picture that is there it is the same.
    'crea dos afiches, uno vertical y otro horizontal': 'afiche 2514×3555 | afiche 3555×2514', 'hazme 2 banners, uno 3x1 y otro 2x1': 'portada 3:1 | portada 2:1',
    'and the square post too': '1:1', 'now the square instagram post': 'publicación de Instagram 1080×1080', 'ahora el cuadrado con el mismo texto': '1:1', 'y el cuadrado de instagram': '1:1', 'haz el cuadrado más grande': null, 'remove the square behind the text': null,
    'con el mismo texto en vertical': '3:4', 'same text in landscape': '16:9', 'con mi logo en cuadrado para el feed': 'publicación 1080×1080', 'pon las letras en vertical': null }, readNewFormat);
  // The logo in the picture, or the picture itself: the model that they chose says which.
  assert.deepEqual(formats.formatReadings('pon el logo horizontal', readNewFormat).all.map(shown), ['16:9']);
});

test('a tale, a meal, a game and a part of a name are not the piece that they sound like', () => {
  allPainted({
    'me haces una historia ilustrada de una princesa para mi hija': null, 'una historia para dormir con dibujos': null, 'una historia para mi hija, feliz cumpleaños': 'historia 1080×1920', 'hazme una historia para mi negocio': 'historia 1080×1920',
    'una foto del menú de hoy, tallarín verde con bistec': null, 'menú infantil en cajita con juguete, foto': null, 'un menú para mi bar con fotos de los platos': 'menú 2480×3508', 'crea un menú con foto de una hamburguesa': 'menú 2480×3508', 'menu for my horror game': null, 'menú para mi servidor de minecraft': null, 'menu screen for my game': null,
    'poster for my post punk band': 'afiche 2514×3555', 'a poster for my post-punk band': 'afiche 2514×3555', 'flyer para mi feed store': 'volante 1748×2480', 'poster para la post fiesta': 'afiche 2514×3555', 'flyer for my reels workshop': 'volante 1748×2480', 'flyer for my story': 'historia 1080×1920', 'flyer for my post about yoga': 'publicación 1080×1350', 'carátula de reloj con números romanos': null, 'carátula para mi apple watch': null,
    // What they print and sell, or only show, is not the picture.
    'hazme 20 stickers por 10 soles': 'sticker 1:1', '500 tarjetas por $350, imagen para mi imprenta': null, 'una foto de 200 invitaciones en una caja': null, 'necesito 100 invitaciones para la inauguración': 'invitación 1500×2100', 'vendo sofá en buen estado para face': 'Facebook 1080×1350', 'iphone 12 estado 10/10 para facebook': 'Facebook 1080×1350', 'imagen para mi estado de face': 'historia de Facebook 1080×1920',
    'un banner con la página de Facebook de mi negocio': 'portada 16:9', 'banner para mi página de Facebook': 'portada de Facebook 1640×624', 'para mi página de Facebook un logo de helados': 'foto de perfil de Facebook 1080×1080', 'para mi perfil de face quiero un logo de jugos': 'foto de perfil de Facebook 1080×1080',
    'un cartel con mi página de Facebook abajo': 'afiche 2514×3555', 'un flyer con mi facebook abajo': 'volante 1748×2480', 'tarjeta de invitación para el bautizo de Emma': 'invitación 1500×2100',
    // The cover of a subject, of a book of recipes, and a card that says thanks.
    'me haces una portada de matemáticas': 'portada A4 2480×3508', 'la portada del segundo bimestre': 'portada A4 2480×3508', 'una portada para mi recetario': 'portada de libro 1600×2560', 'una portada para mi academia de inglés': 'portada 16:9',
    'una tarjeta que diga gracias maestra': 'tarjeta 1500×2100', 'una tarjeta de gracias para el doctor de mi hijo': 'tarjeta 1500×2100', 'tarjetas para mis pedidos, que digan gracias por tu compra': 'tarjeta 1063×591',
    // Whichever side is said first, a banner hangs lying down.
    'banner 3x6 for my car wash': 'portada 2:1', 'banner 3x6 horizontal para mi taller': 'portada 2:1', 'una lona de 2x4 para la feria': 'valla 2:1', 'una lona vertical de 2x4 metros para mi local': '2 × 4 m 2047×4094', 'un pendón de 1x1.5 para mi grado': '2:3',
  });
  // The name of their page is written on the banner, that keeps its shape.
  allPainted({ 'flyer con mi facebook': 'volante 1748×2480', 'invitation card for my wedding': 'invitación 1500×2100', 'ponle al banner mi página de Facebook': null, 'y la página de face en el banner': null, 'que el banner tenga mi página de facebook': null, 'ahora un banner para mi página de Facebook': 'portada de Facebook 1640×624' }, readNewFormat);
  // A tale told in drawings, or a story of the phone: whoever understands it says which.
  assert.deepEqual(formats.formatReadings('un afiche y una historia de mi barbería', readFormat).all.map(shown), ['afiche 2514×3555', 'historia 1080×1920']);
  assert.deepEqual(formats.formatReadings('una historia de mi barbería, en 1080p', readFormat).all.map(shown), ['Full HD 1920×1080', 'historia 1080×1920']);
  assert.deepEqual(readFormats('✅ flyer ✅ historia ✅ post para mi barbería', readFormat).map(shown), ['volante 1748×2480', 'historia 1080×1920', 'publicación 1080×1350']);
  assert.deepEqual(readFormats('hazme un flyer ✅ corte 20 soles ✅ barba 15 soles', readFormat).map(shown), ['volante 1748×2480']);
  assert.deepEqual(readFormats('necesito 1) un logo 2) un flyer 3) una tarjeta', readFormat).map(shown), ['logo 1:1', 'volante 1748×2480', 'tarjeta 1063×591']);
  assert.deepEqual(readFormats('un post con 3 pasos: 1. Lava 2. Seca 3. Peina', readFormat).map(shown), ['publicación 1080×1350']);
  assert.deepEqual(formats.formatReadings('una historia de mi negocio y un volante', readFormat).all.map(shown), ['volante 1748×2480', 'historia 1080×1920']);
  assert.deepEqual(readFormats('una historia de mi negocio y un volante. Llámanos al 987 654 321', readFormat).map(shown), ['historia 1080×1920', 'volante 1748×2480']);
  for (const words of ['una historia en viñetas de un perro', 'una historia en imágenes de los incas']) assert.deepEqual([readFormats(words, readFormat), formats.formatReadings(words, readFormat).all.map(shown)], [[], ['historia 1080×1920']], words);
});

test('a message written in a hurry is read whole', () => {
  allPainted({
    // With no commas, and with the pieces as they are typed.
    'necesito un flyer una historia y un post': 'volante 1748×2480 | historia 1080×1920 | publicación 1080×1350', 'necesito historia, post y flyer': 'historia 1080×1920 | publicación 1080×1350 | volante 1748×2480',
    'quiero historia y post': 'historia 1080×1920 | publicación 1080×1350', 'necesito historia para mi clase': null, 'un baner para mi negocio': 'portada 16:9', 'una targeta para mi negocio': 'tarjeta 1063×591',
    'hola tengo una barberia en lima me puedes hacer un flyer': 'volante 1748×2480', 'tengo un negocio de tortas crea un flyer': 'volante 1748×2480',
    // The second thing they want, however they get to it.
    'hazme un logo para mi negocio y aparte una tarjeta de presentacion': 'logo 1:1 | tarjeta de presentación 1063×591', 'un flyer y de paso un post para mi bar': 'volante 1748×2480 | publicación 1080×1350',
    'necesito 3 opciones de logo y una tarjeta de presentacion para mi negocio': 'logo 1:1 | tarjeta de presentación 1063×591', 'necesito un menu y un flyer para mi restaurante': 'menú 2480×3508 | volante 1748×2480',
    'hazme un banner cuadrado para mi emprendimiento y un logo': 'portada 1:1 | logo 1:1', 'un banner y una portada de facebook para el colegio': 'portada 16:9 | portada de Facebook 1640×624',
    // How the first one goes is no second one.
    'necesito un post, cuadrado': 'publicación 1080×1080', 'necesito un cartel y que sea horizontal': 'afiche 3555×2514', 'un flyer y si se puede en a4': 'A4 2480×3508', 'necesito un banner de 2x1 metros, gracias': '2 × 1 m 4173×2087',
    'hazme un flyer con mi logo arriba': 'volante 1748×2480', 'banner para e-mail de navidad de mi tienda': 'cabecera de correo 1200×400', 'banner facebook: Pasteleria Rosita': 'portada de Facebook 1640×624',
    'hazme un post para instagram, cuadrado': 'publicación de Instagram 1080×1080', 'hazme un post, 1:1': 'publicación 1:1', 'un post para vender polos, 1:1': 'publicación 1:1', 'un flyer para vender mi auto, con precio, en 9:16': 'volante 9:16', 'hazme un banner, medidas 2x1 metros': '2 × 1 m 4173×2087', 'en historia, 1:1': 'historia 1080×1920 | 1:1',
    // Their sheets are no more pictures, and each piece has its own scene.
    'un flyer y un afiche en A5 y A3': 'volante, A5 1748×2480 | A3 2514×3555', 'crea un flyer para mi bar, dámelo en A4 y A5': 'volante, A5 1748×2480 | A4 2480×3508',
    'hazme un post con precio, una historia y un flyer con mapa': 'publicación 1080×1350 | historia 1080×1920 | volante 1748×2480',
    // A menu may be the picture, or be seen in it.
    'tengo un restaurante, hazme un menú': 'menú 2480×3508', 'un flyer, un menú y un logo': 'volante 1748×2480 | menú 2480×3508 | logo 1:1', 'somos El Muelle, un menú para nuestro local': 'menú 2480×3508',
    'una mesa, un menú y dos sillas': null, 'una vitrina con pasteles, un menú y velas': null, 'menú a 10 soles con sopa y refresco': null, 'un cartel para mi bar, menú del día 12,50 €': 'afiche 2514×3555',
    // Two places, two screens, two files, and two pieces when only one has its size.
    'un fondo de pantalla para PC, para celular': 'fondo de escritorio 3840×2160 | fondo de celular 1290×2796', 'dame un logo, flyer A5': 'logo 1:1 | A5 1748×2480',
    'una imagen para mi bar, formato post, formato historia': 'publicación 1080×1350 | historia 1080×1920', 'un flyer para mi bar, formato historia, formato cuadrado': 'historia 1080×1920 | 1:1',
    'un wallpaper de un tigre en Full HD y en 4K': 'fondo de escritorio 1920×1080 | 4K 3840×2160', 'quiero una tarjeta y un flyer, tarjeta de 9x5 cm, flyer A5': 'tarjeta, 9 × 5 cm 1063×591 | volante, A5 1748×2480',
    // Each line of a list is one of them, and what a flyer has to say is not.
    'necesito:\n- un flyer\n- un post para instagram': 'volante 1748×2480 | publicación de Instagram 1080×1350', 'hola, necesito lo siguiente:\n1. un logo\n2. una tarjeta\n3. un banner': 'logo 1:1 | tarjeta 1063×591 | portada 16:9',
    'Crea un flyer que tenga:\n- un logo\n- una foto de mi local\n- mi numero': 'volante 1748×2480', '2 afiches para el colegio': 'afiche 2514×3555', 'una imvitacion para la boda': 'invitación 1500×2100',
    // What somebody does in the scene is no order.
    'un diseñador crea un logo en su computadora': null, 'una mujer leyendo el menu en un restaurante': null, 'una app con un menu de navegacion': null,
  });
});

test('a size is of what is printed, and not of what is sold or drawn', () => {
  allPainted({
    'un letrero de 3 por 2': 'afiche 3:2', 'un banner de 3x2 en tela para los 15 de mi hija, cel 987654321': 'portada 3:2', 'una lona para la promo de 3x2 con los nombres del salón': 'valla 3:2', 'un banner de 2x1 en cervezas': 'portada 16:9',
    'un flyer para vender puertas de madera de 80x210 cm a 250 soles': 'volante 1748×2480', 'un flyer para alquilar un local de 5x8 m2': 'volante 1748×2480', 'un cuadrado para Instagram': 'Instagram 1080×1080', 'dibuja un cuadrado rojo sobre fondo blanco': null,
  });
  allPainted({
    'la necesito de 3x2 el sábado': '3:2', 'hazla de 3x2 en tela': '3:2', 'ponle 3x2 en pizzas': null, 'quítale el cuadrado blanco': null, 'ponle un cuadrado rojo con el precio': null, 'ponla en un cuadrado': '1:1', 'ponle un árbol vertical al costado': null, 'que el texto sea vertical': null, 'que sea vertical': '3:4', 'hazla A4': 'A4 2480×3508',
  }, readNewFormat);
});

test('what is there already, what they refuse and what they sell is not the picture that they ask for', () => {
  allPainted({
    // The piece that they do not want.
    'no quiero un flyer, quiero una historia para Instagram': 'historia de Instagram 1080×1920', 'no quiero un banner, solo una foto de 3 perritos': null, 'no necesito flyer, necesito un post para mi página': 'publicación 1080×1350',
    'no quiero que sea flyer, quiero que sea historia': 'historia 1080×1920', 'que no sea historia sino post': 'publicación 1080×1350', 'quiero que sea historia de terror': null,
    'no quiero logo ni flyer, solo la foto de mis tortas': null, 'ya no quiero menú, solo la foto del plato': null,
    // Screens that are sold, and one where it is seen.
    'flyer de soportes para tv a $15 con instalación': 'volante 1748×2480', 'crea un afiche de descuentos en pantallas': 'afiche 2514×3555', 'flyer for my screen printing shop': 'volante 1748×2480', 'un flyer de reparación de televisores': 'volante 1748×2480',
    'un menú para la tele de mi local': 'menú 1920×1080', 'menú de helados para pantalla': 'menú 1920×1080', 'a menu for tv': 'menú 1920×1080', 'un afiche con las promociones para la tele del restaurante': 'afiche 1920×1080',
    // Pennsylvania, and «pa» for «para».
    'flyer para mi barber shop en Allentown PA teléfono 484 555 0132': 'volante 1748×2480', 'flyer for my food truck in Philadelphia PA instagram @tacosphilly': 'volante 1748×2480', 'un flyer pa mi bar': 'volante 1748×2480', 'HAZ UN FLYER PA MI HISTORIA': 'historia 1080×1920',
    // A menu, and a word of something else.
    'make a menu photo of a burger with fries': null, 'the menu is boring, make me a picture of a happy chef for it': null, 'menu for an rpg': null, 'new menu is here! post for my cafe': 'publicación 1080×1350', 'nuevo menú disponible, post para mi café': 'publicación 1080×1350',
    'post: nuevo menú de verano': 'publicación 1080×1350', 'story: new menu': 'historia 1080×1920', 'facebook: nuevo menú disponible': null, 'nuevo menú: ceviche 20, arroz 15': 'menú 2480×3508',
    'new menu for my pizzeria': 'menú 2480×3508', 'menu trifold for a chinese takeout': 'tríptico 3508×2480', 'new logo announcement for instagram': 'Instagram 1080×1350', 'logo cookies for my facebook': 'Facebook 1080×1350',
    // The size of the letters, and the sheet.
    'instagram story with bigger letter size, sale 30% off': 'historia de Instagram 1080×1920', 'poster with the legal size of fish in florida': 'afiche 2514×3555', 'ad for facebook: letter size flyers 100 for $25': 'publicación de Facebook 1080×1350',
    'half letter size flyer for our bake sale': 'half letter 1650×2550', 'letter size certificate for my students': 'letter 3300×2550', 'brochure in letter size for my school': 'letter 3300×2550',
    // One logo, wherever it is printed; the photo for the menu and the other one.
    'un logo para mi facebook y para las tarjetas': 'foto de perfil de Facebook 1080×1080', 'un logo para mi instagram y mis volantes': 'foto de perfil de Instagram 1080×1080', 'una foto de ceviche para el menú de mi restaurante y otra para facebook': 'menú 2480×3508 | Facebook 1080×1350',
    'historia de mi negocio en 5 fechas 1998 2005 2012 2020 2027': null,
  });
  allPainted({
    // In a change, the design that is there.
    'al menú quítale las bebidas': null, 'ese cartelito quítalo': null, 'mi logo ponlo más grande': null, 'my menu needs a dessert section': null, 'a este flyer ponle mi número': null, 'menú con fondo negro': null, 'necesito un menú igual con otros precios': null, 'mi tarjeta dice mal el número': null,
    'hazme esa portada pero para una revista': 'portada de revista 2516×3260', 'make it a flyer for the big game on the big screen': 'volante 1748×2480',
    'ponle el precio, un banner para Facebook y un post para Instagram': 'portada de Facebook 1640×624 | publicación de Instagram 1080×1350',
    'no quiero que sea un flyer sino una historia': 'historia 1080×1920', 'que sea historia': 'historia 1080×1920', 'no quiero un cartel, solo cambia el fondo': null,
    'conviértela en un menú': 'menú 2480×3508', 'quisiera un menú para mi restaurante con esta foto': 'menú 2480×3508', 'ahora un menú con el mismo estilo': 'menú 2480×3508', 'turn it into a menu': 'menú 2480×3508', 'hazme flyer, menú y tarjeta con este diseño': 'volante 1748×2480 | menú 2480×3508 | tarjeta 1063×591',
    'adapta este flyer a: historia, post y banner': 'historia 1080×1920 | publicación 1080×1350 | portada 16:9', 'ahora el logo para mi página de face': 'foto de perfil de Facebook 1080×1080', 'make the letter size bigger': null, 'make it half letter size': 'half letter 1650×2550',
    'al flyer ponle mi logo y un sticker': null, 'agrega mi logo y hazme un flyer': 'volante 1748×2480', 'ponle mi logo y conviértela en sticker': 'sticker 1:1',
  }, readNewFormat);
});

test('what is sold for a phone, a steak and a photo studio are no wallpaper nor official photo', () => {
  allPainted({
    'flyer de fundas para celular': 'volante 1748×2480', 'flyer de fundas y micas para celular desde 15 soles': 'volante 1748×2480', 'flyer for my phone repair shop': 'volante 1748×2480', 'post de audífonos para celular': 'publicación 1080×1350', 'logo for a phone store': 'logo 1:1',
    'flyer de iPhone 13 a 2500 soles': 'volante 1748×2480', 'un flyer con la foto de un celular': 'volante 1748×2480', 'una foto de un celular sobre una mesa': null, 'imagen de cargadores para celular, oferta': null, 'publicidad de iphone 15 en oferta': null,
    'un fondo para mi celular con montañas': 'fondo de celular 1290×2796', 'una foto de mi perro para mi celular': 'fondo de celular 1290×2796', 'fondo de celular con accesorios de moda': 'fondo de celular 1290×2796', 'un flyer en tamaño de celular': 'fondo de celular 1290×2796', 'diseño de funda para iphone': 'fondo de celular 1290×2796',
    'una foto de carne a la parrilla para mi menú': null, 'foto de carne asada con fondo negro': null, 'foto tamaño carné': 'foto carnet 827×1063', 'foto carné con fondo blanco': 'foto carnet 827×1063', 'foto carnet': 'foto carnet 827×1063',
    'letrero fotos carnet a 5 soles': 'afiche 2514×3555', 'flyer de pantallas led para eventos': 'volante 1748×2480', 'un diseño para pantalla led': 'pantalla 3840×2160', 'flyer para vender shorts y blusas': 'volante 1748×2480', 'youtube shorts': 'historia de YouTube 1080×1920',
    'credencial 8.5x5.5 para mi empresa': '8.5 × 5.5 cm 1004×650',
  });
  allPainted({ 'ponle una funda de celular': null, 'agrega un cargador de celular': null, 'hazla para celular': 'fondo de celular 1290×2796', 'ahora ese logo para mi página de face': 'foto de perfil de Facebook 1080×1080' }, readNewFormat);
});

test('a card is for who they greet or for their work', () => allPainted({
  'hazme una tarjeta con mi nombre Juan Pérez soldador 987 654 321 gracias': 'tarjeta 1063×591', 'tarjeta para mi tío albañil 987 654 321': 'tarjeta 1063×591', 'tarjetas para mi estética gracias': 'tarjeta 1063×591', 'tarjeta guardería Mundo Feliz 612 345 678': 'tarjeta 1063×591',
  'tarjeta tortas para bodas desde 150': 'tarjeta 1063×591', 'tarjetas para mi papelería con globos': 'tarjeta 1063×591', 'tarjeta que diga feliz día seño': 'tarjeta 1500×2100', 'tarjeta con flores que diga gracias': 'tarjeta 1500×2100', 'tarjeta gracias para mis alumnos': 'tarjeta 1500×2100',
  'tarjeta para mi tía': 'tarjeta 1500×2100', 'tarjeta para la boda de mi hermana 15 08 2027': 'tarjeta 1500×2100',
}, readFormat));

test('a sheet has the size that they say, also with no unit', () => {
  allPainted({
    'menu 11x17 for my pizzeria': '11 × 17 in 2409×3723', '500 flyers 8.5x11 for our church': '8.5 × 11 in 2550×3300', '4x6 postcard for my cafe': '4 × 6 in 1800×1200', 'a 24x36 poster for my gym': '24 × 36 in 2448×3672', 'un volante de 14x21': '14 × 21 cm 1654×2480',
    'un flyer horizontal 8.5x11': '8.5 × 11 in 3300×2550', 'tarjetas 9x5 feliz día mamá para los chocolates': '9 × 5 cm 1063×591', 'tarjeta 8.5x5.5 para mi estudio': '8.5 × 5.5 cm 1004×650',
    'quiero una tarjeta y un flyer, la tarjeta 9x5, el flyer 14x21': 'tarjeta, 9 × 5 cm 1063×591 | volante, 14 × 21 cm 1654×2480',
    // Said at the end, as nothing but paper has it; and what lies down, also in inches.
    'make a menu for my diner 8.5x14': '8.5 × 14 in 2338×3850', 'flyer for my church bake sale 8.5x11': '8.5 × 11 in 2550×3300', 'un flyer 8.5x11 para mi imprenta': '8.5 × 11 in 2550×3300', 'real estate postcard 6x9 just sold in 5 days': '6 × 9 in 2700×1800', 'diploma 8.5x11 for my students': '8.5 × 11 in 3300×2550',
    'foto 6x9 para título con terno': '6 × 9 cm 709×1063', 'una etiqueta de 8x10 para miel': '8 × 10 cm 945×1181', '4x6 thank you card for my students': '4 × 6 in 1200×1800', '8x10 wedding sign': '8 × 10 in 2400×3000',
    // Of what they sell, or of what the photo shows.
    'instagram post: we print 11x17 posters': 'publicación de Instagram 1080×1350', 'instagram post custom canvas prints 16x20 for $35': 'publicación de Instagram 1080×1350', 'fb post for my print shop: flyers 8.5x11 100 for $25': 'publicación de Facebook 1080×1350', 'photo of a 8.5x11 frame on a wall': null,
    // Hours, prices, lots and what is far larger than a sheet.
    'un letrero 24x7 para mi farmacia': 'afiche 2514×3555', 'menu 4x6 soles': 'menú 2480×3508', 'un flyer de lotes de 6x9': 'volante 1748×2480', 'una mesa 4x6 para foto': null, 'letrero 4x6 para mi tienda': 'afiche 2:3',
    // The size of a banner, and then its day or its price.
    'lona para la kermés 3x2 sábado 20 de junio': 'valla 3:2', 'cartel para la feria 3x2 sábado': 'afiche 3:2', 'lona 3x2 los martes': 'valla 4134×2067', 'a 3x6 banner for my car wash': 'portada 2:1', 'a 2x6 banner for a kids party': 'portada 3:1', 'banner para mi hostal 1 metro x 2 metros desde 15 dólares la noche': 'portada 1:2',
  });
});

test('the picture in view takes the size of the sheet that they name, and lies as it did', () => {
  allPainted({ 'hazlo 8.5x11': '8.5 × 11 in 2550×3300', 'make it 11x17 please': '11 × 17 in 2409×3723', 'print it 8x10': '8 × 10 in 2400×3000', 'hazlo horizontal 11x17': '11 × 17 in 3723×2409', 'hazlo 4x6': null, 'ponlo en 5x5': null }, readNewFormat);
  const lying = (words) => readNewFormat(words, { width: 1536, height: 1024 });
  allPainted({ 'hazlo 8.5x11': '8.5 × 11 in 3300×2550', 'make it a 24x36 poster': '24 × 36 in 3672×2448', 'hazlo vertical 8.5x11': '8.5 × 11 in 2550×3300', 'conviértelo en un menú 8.5x14': '8.5 × 14 in 2338×3850', 'hazlo A4': 'A4 3508×2480' }, lying);
});

// Five readers wrote 21,000 messages of shops, trades and families (2026-12-29): what follows is what the rules had read wrong.
test('a shape, a size or a figure of something else is no canvas', () => {
  allPainted({
    'hazme un flyer para vender mi auto, techo panorámico, pantalla táctil': 'volante 1748×2480', 'una foto de mi novia y yo en Times Square': null, 'una imagen con el versículo Proverbios 16:9 y un amanecer': null,
    'almuerzos a 8k, hazme un flyer': 'volante 1748×2480', 'smart TV 4K en oferta, hazme un post': 'publicación 1080×1350', 'tarjetas madre Gigabyte, hazme un post': 'publicación 1080×1350', 'square nails design': null,
    'flyer para ver el partido en pantalla gigante en mi bar': 'volante 1748×2480', 'a flyer for my two story house for rent': 'volante 1748×2480', 'all sizes available, dress sale': null,
    '8 íconos para mi web: casa, teléfono y menú': 'icono 1:1', '8 stickers de princesas en una hoja A4': 'A4 2480×3508',
  });
  allPainted({
    'ponle espejos 50x70 a 90 soles': null, 'agrega que tenemos vista panorámica': null, 'pon el precio en un cuadrado rojo': null, 'agrega las medidas y el precio': null, 'ponle un letrero de 2x1': null,
    'ponle cuaderno tamaño carta a $45': null, 'ponle que cuesta 4k': null, 'put a square around the price': null, 'agrega horario de 9:00 a 6:00': null,
  }, readNewFormat);
});

test('a size is read however they say it', () => {
  allPainted({
    'una lona de 3 metros de largo por 2 de alto': '3 × 2 m 3661×2441', 'un banner de 2 metros de alto por 80 cm de ancho': '80 × 200 cm 1890×4724', 'letrero de 3 mts x 80 cm para mi tienda': '300 × 80 cm 5787×1543',
    'un banner araña 80x180': '80 × 180 cm 1984×4465', 'gigantografía para mi pollería 5x2': 'valla 5:2', 'a 3x6 ft banner for my car wash': '6 × 3 ft 4176×2088', '4 fotos de 10x15 en una hoja A4': 'A4 2480×3508',
    // An official photo is printed fine, and only the one of two inches is not in centimetres.
    'foto para visa americana': 'foto carnet 1200×1200', 'foto carnet 2x2 fondo blanco': 'foto carnet 1200×1200', 'foto carnet 4x4': 'foto carnet 945×945', 'foto para pasaporte': 'foto carnet 827×1063', '3.5 x 4.5 foto para pasaporte': 'foto carnet 827×1063',
    // With decimals they are metres, and «3 x 1.50» is a price where nothing has that size.
    'manta vinílica 2 x 1.50': '4:3', 'un cuadro 1 x 1.20 para mi consultorio': '5:6', 'backing de 3x2.40 para mi evento': '5:4', 'lona para mi puesto, medida 4x1.50': 'valla 8:3', 'flyer de colchones, medidas 1.05x1.90, 350 soles': 'volante 1748×2480', 'imagen de churros 3 x 1.50': null, 'flyer empanadas 2 x 1.50': 'volante 1748×2480', 'cuadros 1 x 1.20 a 90 soles': null,
    // Neither is a price by the metre, nor a piece of land.
    'pintura $500 por 100 metros, flyer': 'volante 1748×2480', 'terreno de 100 x 200 metros, imagen': null, 'portada KDP 6x9': '6 × 9 in 1800×2700', '6x9 cover for my novel': '6 × 9 in 1800×2700', 'roll up 0.80 x 2.00 para mi academia': 'roll up 1941×4567',
  });
  allPainted({
    'hazlo de 60 cm de ancho por 90 de alto': '60 × 90 cm 2433×3650', 'make it a 5.5x8.5 flyer': '5.5 × 8.5 in 1650×2550', 'resize to 8x10': '8 × 10 in 2400×3000', 'hazla tamaño carnet, fondo blanco': 'foto carnet 827×1063',
    'que mida 2 x 1.50': '4:3', 'ponle 2 x 1.50': null,
  }, readNewFormat);
});

test('a verse is no shape, and the shape of a picture with a verse is', () => {
  const { formatReadings } = require('../src/services/media/format-doubts');
  allPainted({ 'imagen con Proverbios 3:5': null, 'una taza con Filipenses 4:13': null, 'la cita Mateo 5:4 con flores': null, 'crea una imagen con el versículo Génesis 1:1': null }, readFormat);
  allPainted({ 'ponle Proverbios 16:9 abajo': null, 'cambia el versículo por Génesis 1:1': null, 'tiene que verse 9:16': '9:16' }, readNewFormat);
  for (const words of ['una imagen con un versículo 9:16', 'debe verse 16:9', 'Miles Morales estilo Spider Verse 16:9']) assert.equal(formatReadings(words, readFormat).all, null, words);
  // Either: it is asked, and without an answer it is the shape.
  for (const words of ['gladiadores romanos 16:9', 'una foto de mi hijo Mateo 9:16', 'un Hyundai Génesis 16:9', 'imagen de Proverbios 16:9']) {
    const { read, all } = formatReadings(words, readFormat);
    assert.deepEqual([read.map(shown), Boolean(all)], [[words.match(/\d+:\d+/)[0]], true], words);
  }
});

test('a cover and a card are the ones of what they are for', () => allPainted({
  'la portada del menú de mi cevichería': 'portada A4 2480×3508', 'portada en formato APA': 'portada A4 2480×3508', 'portada de cuaderno de matemáticas': 'portada A4 2480×3508', 'cover for a recipe book': 'portada de libro 1600×2560',
  'tarjeta digital para mi casamiento': 'tarjeta 1500×2100', 'una tarjeta con flores que diga gracias': 'tarjeta 1500×2100', 'tarjeta de descuento por Navidad para mis clientes': 'tarjeta 1063×591', 'tarjetas para decoradora de cumpleaños': 'tarjeta 1063×591', 'tarjeta: hacemos piñatas para cumpleaños': 'tarjeta 1063×591',
  'foto profesional para LinkedIn con traje azul': 'foto de perfil de LinkedIn 1080×1080', 'icon for my Discord server': 'foto de perfil de Discord 1024×1024',
  'la portada y el logo de mi Facebook': 'portada de Facebook 1640×624 | foto de perfil de Facebook 1080×1080',
}));

test('how it is sent is no canvas, and where it is seen is', () => allPainted({
  'flyer para enviar por WhatsApp y Facebook': 'volante 1748×2480', 'un flyer con mi logo y WhatsApp, gracias': 'volante 1748×2480', 'un volante para stories de mis clases de zumba': 'historia 1080×1920', 'menú para dos pantallas de TV': 'menú 1920×1080',
  'imagen para mi canal de WhatsApp, promo de uñas': 'WhatsApp 1080×1080', 'imagen para el grupo de WhatsApp del colegio': null,
  'phone and desktop wallpaper of a sunset': 'fondo de celular 1290×2796 | fondo de escritorio 3840×2160',
  'necesito esta promo en todas las medidas': 'publicación 1080×1350 | publicación cuadrada 1080×1080 | historia 1080×1920 | horizontal 1920×1080',
}));

test('a change of the picture in view goes to the shape that they want, and not to the one that it has', () => allPainted({
  'pásalo de vertical a horizontal': '16:9', 'no la quiero vertical, hazla horizontal': '16:9', 'la quiero de post a historia': 'historia 1080×1920', 'convierte esto en historia': 'historia 1080×1920', 'ahora hazme la historia': 'historia 1080×1920',
  'con este diseño hazme una tarjeta de presentación': 'tarjeta de presentación 1063×591', 'la quiero de portada a mi Facebook': 'portada de Facebook 1640×624', 'para subir a mi estado': 'estado 1080×1920', 'mejor ponlo en 2x1': '2:1',
  // The picture, and not what is put on it.
  'ponme en la playa en vertical': '3:4', 'agrega un gato en horizontal': '16:9', 'put me on the beach in portrait mode': '3:4', 'ponle el título en vertical': null, 'ponle un letrero vertical': null,
}, readNewFormat));

test('the shape, the size and the place of the design that is there are its new canvas, and those of a thing in it are not', () => allPainted({
  'pon el flyer horizontal': '16:9', 'pon la misma foto pero vertical': '3:4', 'ponme la portada horizontal': '16:9', 'pon la imagen rectangular': '16:9', 'me falta el cuadrado': '1:1', 'agrega una vertical': '3:4', 'add a square post': '1:1',
  'pon el cartel vertical a la izquierda': null, 'agrega un árbol vertical': null, 'ponle techo panorámico y aros 18': null, 'quita el cuadrado blanco': null, 'pon el texto pero vertical': null,
  'cambia las medidas a 90x50': '90 × 50 cm 4004×2224', 'cambia la medida a 40x60': '40 × 60 cm 2441×3661', 'pon la medida 60x40': '60 × 40 cm 3661×2441', 'cambia las dimensiones a 1080x1080': '1080×1080', 'ponle 9:16': '9:16', 'ponle 20x30': '20 × 30 cm 2362×3543',
  'agrega las medidas 90x50': null, 'cambia las medidas de la mesa a 90x50': null, 'ponle 2x1': null, 'ponle 9:16 pm': null, 'ponle 10x15 soles': null,
  'haz este post en historia': 'historia 1080×1920', 'del flyer hazme una historia': 'historia 1080×1920', 'de flyer a historia': 'historia 1080×1920', 'haz este flyer en vertical': 'volante 1748×2480', 'del flyer quiero 2 fotos más grandes': null, 'quiero esta foto para mi menú': null,
  'adapta este flyer a mi página de Facebook': 'Facebook 1080×1350', 'adapta el banner a mi página de Facebook': 'portada de Facebook 1640×624', 'pon las fotos para mi cuenta de Facebook': 'Facebook 1080×1350', 'tengo una página de Facebook, necesito una portada': 'portada de Facebook 1640×624',
  'pon 4 fotos iguales en una hoja A4': 'A4 2480×3508', 'adáptala a pantalla led': 'pantalla 3840×2160', 'agrega también un banner horizontal para mi web': '16:9', 'agrega un banner horizontal arriba que diga oferta': null,
  'arregla la portada de Facebook': 'portada de Facebook 1640×624', 'cambia la portada para Facebook': 'portada de Facebook 1640×624', 'dame el afiche': null, 'necesito el afiche para el viernes': null, 'ahora el afiche': 'afiche 2514×3555',
  'pon la tarjeta en A5': 'A5 1748×2480', 'pon el afiche de 20x30 cm': '20 × 30 cm 2362×3543', 'pon mi foto para celular': 'fondo de celular 1290×2796', 'haz este flyer a historia': 'historia 1080×1920', 'pon el logo en un cuadrado blanco': null, 'pon el logo de 5x5 cm': null,
}, readNewFormat));

test('each order of a change is read apart: in lines, dictated without a comma or in infinitive', () => allPainted({
  'cambia el fondo a azul\nhazla vertical': '3:4', 'quítale el texto\n\nponla en a4': 'A4 2480×3508', 'remove the text\nmake it square': '1:1', 'cambia el fondo a azul hazla vertical': '3:4', 'add my logo make it vertical': '3:4',
  'cambiar fondo a azul y hacer vertical': '3:4', 'ponle mi logo y azla cuadrada': '1:1', 'agregar precio y dejar en a4': 'A4 2480×3508', 'puedes ponerle mi logo y pasarla a historia': 'historia 1080×1920', 'cambia a historia y ponle el precio': 'historia 1080×1920',
  // What is written on it in lines is not its shape.
  'ponle este texto:\nlogos\nflyers\ntarjetas': null, 'agrega:\n- 2x1 en pizzas\n- delivery': null,
}, readNewFormat));

test('what a change is for is its canvas, wherever it is said', () => allPainted({
  'ajusta el diseño para un flyer': 'volante 1748×2480', 'ajusta la imagen para una lona': 'valla 4134×2067', 'ajusta la foto para fondo de pantalla': 'fondo de pantalla 1290×2796', 'ajusta mi foto a tamaño carnet': 'foto carnet 827×1063',
  'agrega el precio para imprimirla en a4': 'A4 2480×3508', 'quita el texto para usarla de portada en facebook': 'portada de Facebook 1640×624', 'corrige la fecha para un afiche a3': 'A3 2514×3555', 'quita el texto a 1080x1920': '1080×1920',
  'change the background to white for a business card': 'tarjeta de presentación 1063×591', 'cambia la forma a cuadrada': '1:1', 'cambia a imagen cuadrada y agrega mi teléfono': '1:1', 'pon la foto en formato historia': 'historia 1080×1920',
  'can you make it 11x17': '11 × 17 in 2409×3723', 'make it 11x17 for the window': '11 × 17 in 2409×3723',
  'agrega espacio para tarjetas': null, 'pon la foto para el flyer': null, 'agrega un cargador para mi celular': null,
}, readNewFormat));

test('a flip and the shape of something in the picture keep the canvas', () => allPainted({
  'voltea la imagen horizontalmente': null, 'flip it horizontally please': null, 'que la puerta sea más ancha': null, 'que el botón sea cuadrado': null, 'pon la botella en vertical': null, 'pon al costado los ingredientes en vertical': null, 'encierra el precio en un cuadrado rojo': null,
  'que la foto sea vertical': '3:4', 'que el flyer sea cuadrado': '1:1', 'quiero que sea más ancha': '16:9', 'ponme en la playa en vertical': '3:4', 'voltéala a horizontal': '16:9',
}, readNewFormat));

test('a size in pixels is the one of the picture, whatever is put on it', () => {
  allPainted({
    'ponle fondo blanco 1000x1000': '1000×1000', 'pon el producto en un fondo blanco 1000x1000': '1000×1000', 'cambia el fondo a blanco, 1080x1080': '1080×1080', 'quita el fondo y pon fondo blanco, 1000x1000': '1000×1000', 'ponle fondo blanco 1000x1000 para mercado libre': '1000×1000',
    'add a white background 1000x1000': '1000×1000', 'ponle fondo blanco 1:1': '1:1', 'cambia el fondo a negro 9:16': '9:16', 'pon esta foto en un lienzo de 1080x1080': '1080×1080', 'pon las dos fotos en una sola imagen vertical': '3:4', 'put these photos into a square post': '1:1',
    // What is written or seen in it.
    'agrega el texto 1920x1080': null, 'ponle un marco de 20x30': null, 'pon el producto en una caja de 30x40': null, 'pon la foto en un cuadro vertical en la pared': null, 'agrega una mesa cuadrada': null,
  }, readNewFormat);
  // «…, 4:5»: it may be of the picture, and whoever understands the message says it.
  const asked = (words) => readingsOf(words, readNewFormat).all?.map(shown);
  assert.deepEqual(['pon el precio y 1080x1080', 'pon mi nombre 4:5 porfa', 'agrega Mateo 9:16'].map(asked), [['1080×1080'], ['4:5'], undefined]);
});

test('what is said after several pieces is of them, and no other picture', () => allPainted({
  'un menú y un flyer para mi cafetería, para redes sociales': 'menú 2480×3508 | volante 1748×2480', 'un flyer y un menú, horizontales': 'volante 2480×1748 | menú 3508×2480', 'un logo y un flyer, horizontal': 'logo 1:1 | volante 2480×1748',
  'hazme un flyer y un afiche, tamaño A4': 'volante, A4 2480×3508 | afiche, A4 2480×3508', 'un flyer y un diploma, tamaño A4': 'volante, A4 2480×3508 | diploma, A4 3508×2480', 'un logo y un letrero, 2x1 metros': 'logo 1:1 | afiche, 2 × 1 m 4173×2087',
  'a logo and a flyer, both square': 'logo 1:1 | volante 1748×1748', 'un flyer y un afiche, en A5 y A3': 'volante, A5 1748×2480 | afiche, A3 2514×3555',
}, readFormat));

test('one logo goes to every network, and what is asked for beside it is another piece', () => allPainted({
  'hazme un logo para mis redes sociales, Instagram y Facebook': 'logo 1:1', 'un logo para mis redes sociales (Facebook e Instagram)': 'logo 1:1', 'un logo para mis redes: Instagram, Facebook y TikTok': 'logo 1:1', 'un logo para mis redes sociales, Instagram y Facebook de mi barbería': 'logo 1:1',
  'un logo para mis redes sociales y un post para Instagram': 'logo 1:1 | publicación de Instagram 1080×1350', 'un logo con un león para mi Instagram y una tarjeta de presentación': 'foto de perfil de Instagram 1080×1080 | tarjeta de presentación 1063×591',
}, readFormat));

test('one more piece is heard however it is joined', () => allPainted({
  'Hazme un logo para mi gimnasio, además una tarjeta de presentación': 'logo 1:1 | tarjeta de presentación 1063×591', 'Create a logo for my gym. Also a business card': 'logo 1:1 | tarjeta de presentación 1063×591', 'Make a flyer for my gym, also a story': 'volante 1748×2480 | historia 1080×1920',
  'Hazme una miniatura. También un cartel, horizontal': 'miniatura 1280×720 | afiche 3555×2514',
}, readFormat));

test('what a piece shows is no other picture, however many things it has', () => {
  allPainted({
    'hazme un flyer con mi logo y mi Instagram': 'volante 1748×2480', 'un flyer con mi foto, mi logo y mi teléfono': 'volante 1748×2480', 'una tarjeta de presentación con mi nombre, mi logo y mi WhatsApp': 'tarjeta de presentación 1063×591',
    'un flyer con mis redes facebook instagram y tiktok': 'volante 1748×2480', 'un flyer con QR para mi WhatsApp': 'volante 1748×2480', 'con mi logo en cuadrado para el feed': 'publicación 1080×1080', 'a flyer with my photo, our logo and my phone number': 'volante 1748×2480', 'un banner con mi web y whatsapp': 'portada 16:9', 'una portada de facebook con mi canal de youtube y mis redes': 'portada de Facebook 1640×624',
    // Other pictures, all the same.
    'un flyer con fondo azul, un logo y una tarjeta': 'volante 1748×2480 | logo 1:1 | tarjeta 1063×591', 'con mi logo, hazme un flyer y un post para instagram': 'volante 1748×2480 | publicación de Instagram 1080×1350', 'un post con mi logo para facebook y tiktok': 'publicación de Facebook 1080×1350 | publicación de TikTok 1080×1920',
    'un post con mi logo, para Facebook y TikTok': 'publicación de Facebook 1080×1350 | publicación de TikTok 1080×1920', 'una imagen con mi logo en formato Facebook y TikTok': 'Facebook 1080×1350 | TikTok 1080×1920', 'con esta foto, para Instagram y TikTok': 'Instagram 1080×1350 | TikTok 1080×1920',
  }, readFormat);
  // Two to four things on each of these: one canvas each time.
  const things = ['mi foto', 'fotos', 'mi logo', 'logo', 'mi teléfono', 'mi instagram', 'facebook', 'redes sociales', 'precios', 'mi dirección', 'código QR', 'el menú', 'mi página web', 'mi foto de perfil', 'iconos', 'un texto', 'mi canal de youtube'];
  let seed = 11;
  const pick = (list) => { seed = (seed * 48271) % 2147483647; return list[seed % list.length]; };
  for (let at = 0; at < 300; at += 1) {
    const its = [...new Set(Array.from({ length: 2 + (at % 3) }, () => pick(things)))];
    const words = `${pick(['un flyer', 'hazme un afiche', 'una tarjeta de presentación', 'un post para instagram', 'una lona'])} con ${its.slice(0, -1).join(', ') || pick(['ofertas'])} y ${its[its.length - 1]}`;
    assert.equal(readingsOf(words, readFormat).read.length, 1, words);
  }
});

test('a post about posters, a post-surgery girdle and a price are what they sell', () => allPainted({
  'post para instagram de afiches y volantes': 'publicación de Instagram 1080×1350', 'necesito diseño de afiches y volantes': 'afiche 2514×3555 | volante 1748×2480',
  'flyer fajas para post lipo': 'volante 1748×2480', 'un flyer para El Post Restobar': 'volante 1748×2480', 'un flyer para The Story Bar': 'volante 1748×2480', 'un afiche para historias de éxito de mi academia': 'afiche 2514×3555', 'un flyer para post de instagram': 'publicación de Instagram 1080×1350',
  'letrero de tacos 5 x 10': 'afiche 2514×3555', 'banner de empanadas 5x10': 'portada 16:9', 'letrero para mi pollería 5x2': 'afiche 5:2',
  'flyer para televisores samsung en oferta': 'volante 1748×2480', 'un menú para la tele de mi local': 'menú 1920×1080',
  'flyer clases de historia whatsapp 987654321': 'volante 1748×2480',
}, readFormat));

test('the place that they name is the one, and not a word of what it shows', () => allPainted({
  'historia para instagram de productos de limpieza': 'historia de Instagram 1080×1920', 'portada para facebook de productos de belleza': 'portada de Facebook 1640×624', 'post para instagram de historia del Perú': 'publicación de Instagram 1080×1350',
  'portada de youtube para mi canal de videos de cocina': 'portada de YouTube 2560×1440', 'portada para mi video de youtube': 'miniatura de YouTube 1280×720', 'portada de facebook para mi empresa de eventos': 'portada de Facebook 1640×624', 'portada de facebook para el evento de mi bar': 'portada de evento de Facebook 1920×1005',
  'facebook cover for my event planning business': 'portada de Facebook 1640×624', 'historia para instagram anuncio de mi panaderia': 'historia de Instagram 1080×1920', 'estado con mis productos para whatsapp': 'historia de WhatsApp 1080×1920',
  'un anuncio en historia y post': 'historia 1080×1920 | publicación 1080×1350', 'el mismo diseño en post, historia y portada de facebook': 'publicación 1080×1350 | historia 1080×1920 | portada de Facebook 1640×624', 'logo & business card for my gym': 'logo 1:1 | tarjeta de presentación 1063×591',
  'portada para mi curso de udemy': 'portada de curso 1920×1080', 'portada para mi trabajo del curso de historia': 'portada A4 2480×3508', 'fondo para reuniones de teams con mi logo': 'fondo de videollamada 1920×1080',
  'menú tamaño 15x25': '15 × 25 cm 1772×2953', 'póster científico 90x120 sobre la diabetes': '90 × 120 cm 2587×3449',
}, readFormat));

test('«4K» says how fine a new picture is, and nothing of its shape', () => {
  const portrait = readFormat('un retrato de mi abuela en 4K');
  assert.equal(portrait.anyShape, true);
  assert.equal(formats.formatLabel(portrait), '4K', 'its size is not known yet');
  assert.deepEqual(formats.withPixelsOf(portrait, { width: 3, height: 4 }), { name: '4K', width: 2880, height: 3840, exact: true });
  for (const words of ['un retrato vertical en 4K', 'una imagen 4K, 9:16', 'un post en 4K', 'un paisaje 4K para mi tele', 'un flyer en 4K']) assert.ok(!readFormat(words).anyShape, words);
  assert.ok(!readNewFormat('en 4K', { width: 1080, height: 1350 }).anyShape);
});

test('a word of a canvas that is said where nobody asks for one is asked about', () => {
  const { formatReadings } = require('../src/services/media/format-doubts');
  const asked = (words, readOne = readFormat) => formatReadings(words, readOne).all?.map(shown) || null;
  // [the message, the canvas that has to be among the ones that it may be about]
  for (const [words, offered] of [
    ['vendo puertas de 90x210 cm, hazme un post', 'publicación 1080×1350'], ['flyer: edición de videos para YouTube', 'volante 1748×2480'],
    ['un flyer de cuadros personalizados 30x40 a 45 soles', 'volante 1748×2480'], ['hazme un post de 2x1', 'publicación 1080×1350'], ['covers para iPhone 13, hazme un post', 'publicación 1080×1350'], ['una portada sobre los dinosaurios del Jurásico', 'portada A4 2480×3508'],
    ['crea un post para vender cuadros, tamaño 50x70, precio 200 soles', 'publicación 1080×1350'], ['un afiche de venta de láminas 30x40', 'afiche 2514×3555'],
  ]) assert.ok(asked(words)?.includes(offered), `${words}: ${asked(words)}`);
  // Without an answer the picture is the one that the rules read, whatever is asked.
  for (const words of ['hazme un post de 2x1', 'crea un flyer y un post para mi bar, letras grandes', 'un gato', 'un letrero para mi bar 100x50 cm']) {
    assert.deepEqual(formatReadings(words, readFormat).read, formats.formatReadings(words, readFormat).read, words);
  }
  // What is clear waits for nobody.
  for (const words of ['un flyer con QR para WhatsApp', 'flyer con menú y logo de mi restaurante', 'un letrero para mi bar 100x50 cm', 'etiquetas redondas de 4x4 cm para los dulces', 'tarjetas de presentación para mi negocio', 'una presentación de biología', 'miniatura para mi canal de cocina', 'un gato astronauta 9:16', 'imagen cuadrada de un perro', 'un wallpaper 1920x1080 de anime',
    'portada para mi web', 'un banner de 3x2 en azul', 'crea un flyer para mi pollería', 'un gato']) assert.equal(asked(words), null, words);
  for (const words of ['hazla cuadrada', 'ponla en 9:16', 'hazla horizontal para mi web', 'ponle un marco dorado']) assert.equal(asked(words, readNewFormat), null, words);
  const started = process.cpuUsage();
  for (const long of ['vendo mesa cuadrada de 90x210, '.repeat(900), 'flyer con menú y logo, '.repeat(1200), 'un gato 9:16 '.repeat(2000), `${'a '.repeat(20000)}hazme un post cuadrado`, 'para iphone '.repeat(3000), '2x1 en '.repeat(4000)]) formatReadings(long, readFormat);
  assert.ok(process.cpuUsage(started).user < 6_000_000, `${process.cpuUsage(started).user / 1000} ms`);
});

test('no order of the words stops the reading', () => {
  // «una foto de mi local y el menú en tamaño carta»: with no piece read, its size was looked up in none.
  for (const thing of ['una foto de mi local', '2x1 en pizzas']) for (const join of [' y ', ', ', ' y otra ', '\n']) for (const piece of ['el menú', 'un logo', 'la portada', 'una historia', 'mi tarjeta']) for (const how of ['en vertical', 'en tamaño carta', '1:1', '9x5', 'para la tele']) {
    for (const words of [`${thing}${join}${piece} ${how}`, `${piece} ${how}${join}${thing}`]) {
      assert.doesNotThrow(() => { formats.formatReadings(words, readFormat); formats.formatReadings(words, (part) => readNewFormat(part, { width: 1536, height: 1024 })); }, words);
    }
  }
});

test('a message is read at once, however many times it says the same', () => {
  const isQuick = (words, readOne) => {
    const started = process.cpuUsage(); // its own work, whatever else the machine does
    formats.formatReadings(words, readOne);
    const { user } = process.cpuUsage(started);
    assert.ok(user < 4_000_000, `${words.slice(0, 40)} ${Math.round(user / 1000)} ms`);
  };
  for (const again of ['.', ',', ';', '+', 'whatsapp logo ', 'promo 2x1 ', '2x1 los ', 'facebook: ', 'facebook, ', 'tel 987654321, ', 'foto carnet 4x4 ', '60 x ', 'un cuadrado ']) isQuick(`crea un flyer ${again.repeat(120_000 / again.length)}`, readFormat);
  // And a change: while one text is read, nobody else is served.
  for (const again of ['ponme en la playa en vertical ', 'pon abajo el ', 'un cuadrado ', '60 x ', 'agrega un gato en horizontal, ']) isQuick(again.repeat(120_000 / again.length), readNewFormat);
});

test('a sentence that may mean something else offers every canvas that it may be about', () => {
  const { formatReadings, formatsPicked } = formats;
  const list = (all) => all && all.map(shown).join(' | ');
  const readings = (words, readOne) => { const { read, all } = formatReadings(words, readOne); return [list(read) || null, list(all)]; };
  // [the message, what is painted without an answer, what it may be about]
  for (const [words, read, all] of [
    ['crea un flyer y un post para mi bar, letras grandes', 'volante 1748×2480 | publicación 1080×1350', 'volante 1748×2480 | publicación 1080×1350'],
    ['crea un flyer para mi pollería, WhatsApp y Facebook Don Pepe', 'volante 1748×2480 | WhatsApp 1080×1920 | Facebook 1080×1350', 'volante 1748×2480 | WhatsApp 1080×1920 | Facebook 1080×1350'],
    ['crea un flyer con foto del producto, logo, precio y teléfono', 'volante 1748×2480', null],
    ['Crea un flyer para mi bar. También quiero un post', 'volante 1748×2480 | publicación 1080×1350', 'volante 1748×2480 | publicación 1080×1350'],
    ['hazme un banner con mi logo y un flyer', 'portada 16:9', 'portada 16:9 | volante 1748×2480'],
    ['crea 3 imágenes, 2 verticales y 1 horizontal', '3:4', '3:4 | 16:9'],
    // Pieces that the rules do not count, however they are asked for.
    ['haceme un flyer y una historia para mi emprendimiento', 'volante 1748×2480 | historia 1080×1920', 'volante 1748×2480 | historia 1080×1920'], ['para mi veterinaria necesito un logo y una tarjeta', 'logo 1:1 | tarjeta 1063×591', 'logo 1:1 | tarjeta 1063×591'],
    ['necesito 3 historias y 1 post para mi marca', 'publicación 1080×1350', 'publicación 1080×1350 | historia 1080×1920'], ['- Un logo de un gato\n- Un flyer para mi bar', null, 'logo 1:1 | volante 1748×2480'], ['crea un poster y ponme el logo arriba', null, 'afiche 2514×3555 | logo 1:1'],
    ['crea un banner para mi bar, Facebook: @mibar', 'portada 16:9', 'portada 16:9 | portada de Facebook 1640×624'], ['necesito la portada de mi página, Facebook: @mibar', 'portada de Facebook 1640×624', 'portada de Facebook 1640×624 | portada 16:9'],
    ['necesito portada para mi video, tiktok: @tortasana', 'portada de TikTok 1080×1920', 'portada de TikTok 1080×1920 | portada 16:9'], ['crea un post para mi bar, TikTok @luna', 'publicación 1080×1350', 'publicación 1080×1350 | publicación de TikTok 1080×1920'], ['1 flyer para mi pollería, 1 sticker gratis por compra', 'volante 1748×2480', 'volante 1748×2480 | sticker 1:1'],
    ['portada y foto de perfil para Facebook de mi panadería', 'portada de Facebook 1640×624 | foto de perfil de Facebook 1080×1080', 'portada de Facebook 1640×624 | foto de perfil de Facebook 1080×1080 | portada 16:9'],
    // An offer, a score or the size of what is sold.
    ['historia de Instagram: cervezas 2x1', 'historia de Instagram 2:1', 'historia de Instagram 2:1 | historia de Instagram 1080×1920'], ['un flyer promo 3x1 en tacos', 'volante 3:1', 'volante 3:1 | volante 1748×2480'], ['un banner promo 2x1 metros', '2 × 1 m 4173×2087', '2 × 1 m 4173×2087 | portada 16:9'],
    // The piece that is beside how to call them, and not one more for it.
    ['un flyer y un estado para mi negocio, WhatsApp 987654321', 'volante 1748×2480 | estado 1080×1920', 'volante 1748×2480 | estado 1080×1920'],
    ['quiero un post para Facebook y una historia de mi negocio, WhatsApp 987654321', 'publicación de Facebook 1080×1350 | historia 1080×1920', 'publicación de Facebook 1080×1350 | historia 1080×1920'],
    ['hola buenas tardes necesito un banner y un flyer para mi bar, tel 987654321', 'portada 16:9 | volante 1748×2480', 'portada 16:9 | volante 1748×2480'],
    ['Quiero un volante\nFerretería El Tornillo\nProductos: pinturas, tubos y cables\nFacebook e Instagram: @eltornillo', 'volante 1748×2480', null], ['vendo por Facebook, necesito un afiche con mis productos, WhatsApp 987654321', 'afiche 2514×3555', null],
    // An ad may be another piece or something in the design.
    ['crea un flyer y un anuncio para mi tienda', 'volante 1748×2480', 'volante 1748×2480 | publicación 1080×1350'], ['un afiche de una ciudad con lluvia y un anuncio de neón', 'afiche 2514×3555', 'afiche 2514×3555 | publicación 1080×1350'],
    ['necesito un flyer más una historia para mi tienda', 'volante 1748×2480 | historia 1080×1920', 'volante 1748×2480 | historia 1080×1920'], ['un logo más 3 posts para mi bar', 'logo 1:1', 'logo 1:1 | publicación 1080×1350'], ['una portada de Facebook, colores pastel, y una imagen de mi local', 'portada de Facebook 1640×624 | portada 16:9', 'portada de Facebook 1640×624 | portada 16:9'],
    ['crea una portada de Facebook para mi negocio, servicios: logos, tarjetas y flyers', 'portada de Facebook 1640×624', 'portada de Facebook 1640×624 | logo 1:1 | tarjeta 1063×591 | volante 1748×2480'],
    ['logo y anuncio para mi negocio, Instagram @minegocio', 'logo 1:1 | publicación de Instagram 1080×1350', 'logo 1:1 | publicación de Instagram 1080×1350'],
    ['crea un flyer para mi pizzería, 2x1, solo hoy', 'volante 1748×2480 | 2:1', 'volante 1748×2480 | 2:1'],
    ['Perú 2:1 Chile', '2:1', '2:1'], ['vendo un terreno de 10x20 metros, crea un afiche', '10 × 20 m 1969×3937', '10 × 20 m 1969×3937 | afiche 2514×3555'],
    // Seen in the picture, or not wanted in it.
    ['una imagen de mi celular', null, null], ['una mujer con un sombrero y un cartel', 'afiche 2514×3555', 'afiche 2514×3555'],
    ['un gato en la luna, sin texto, logos ni marcas de agua', 'logo 1:1', 'logo 1:1'],
    ['flyer para mi imprenta: hacemos tarjetas, banners, stickers y lonas', 'volante 1748×2480', 'volante 1748×2480 | portada 16:9 | sticker 1:1 | valla 4134×2067 | tarjeta 1063×591'], ['crea un flyer de mis servicios: posts, historias, portadas de Facebook', 'volante 1748×2480', 'volante 1748×2480 | portada de Facebook 1640×624 | historia de Facebook 1080×1920 | publicación de Facebook 1080×1350'],
    ['crea un banner de mi negocio de sublimación, tazas, polos, stickers, calendarios', 'portada 16:9 | sticker 1:1', 'portada 16:9 | sticker 1:1 | calendario 2514×3555'], ['un logo para mi marca: también tarjetas y volantes', 'tarjeta 1063×591 | volante 1748×2480', 'tarjeta 1063×591 | volante 1748×2480 | logo 1:1'],
    // What goes in a flyer may be all that they want, and beside a poster a story is no tale.
    ['un logo para mi flyer', 'volante 1748×2480', 'volante 1748×2480 | logo 1:1'], ['necesito 3 fotos para mi afiche', 'afiche 2514×3555', 'afiche 2514×3555'], ['un afiche y una historia del Día de la Madre', 'afiche 2514×3555', 'afiche 2514×3555 | historia 1080×1920'],
  ]) assert.deepEqual(readings(words, readFormat), [read, all], words);
  for (const [words, read] of [['hazla cuadrada, para Instagram', '1:1 | Instagram 1080×1350'], ['pásala a historia, 4:5', 'historia 1080×1920 | 4:5']]) {
    assert.deepEqual(readings(words, readNewFormat), [read, read], words);
  }
  // What is put on a picture is no picture of its own.
  for (const words of ['incluye una mesa y un menú', 'ponle un sombrero y un cartel que diga hola', 'agrega el precio y mi logo', 'agrégale mi logo, el precio y un sticker de oferta', 'ponle 2x1', 'quita el 2x1', 'cambia el 2x1 por 3x1', 'mejor pon 2x1']) assert.deepEqual(readings(words, readNewFormat), [null, null], words);
  for (const [words, read] of [['historia de Instagram: happy hour 2x1', 'historia de Instagram 1080×1920'], ['historia de Instagram: los martes 2x1', 'historia de Instagram 1080×1920'], ['flyer para la barbería, corte 2x1 los martes, teléfono 987654321', 'volante 1748×2480'], ['hazme un cartel, 3x2 en shampoo', 'afiche 2514×3555'], ['make a flyer for my nail salon, 2x1 on Mondays', 'volante 1748×2480'],
    ['una lona 2x1 en vinil', 'valla 2:1'], ['flyer para una fiesta, DJ en vivo, cover 100 pesos', 'volante 1748×2480'], ['quiero un afiche\nTienda Moda Bella\nFacebook: Moda Bella\nInstagram: @modabella', 'afiche 2514×3555'], ['haz un flyer de mi pollería, promo 2x1, teléfono 987654321', 'volante 1748×2480'], ['un flyer con la oferta de 3 x 2 en zapatos', 'volante 1748×2480'], ['un flyer con el estado de cuenta, WhatsApp 987654321', 'volante 1748×2480'],
    ['mi Instagram es @nailsbydani. hazme un flyer con mis precios', 'volante 1748×2480'], ['Quiero una portada para mi página de Facebook\nBarbería El Tigre\nTel +51 987654321\nInstagram @eltigre', 'portada de Facebook 1640×624'],
    ['un post para Instagram con fotos de perfil de mi equipo', 'publicación de Instagram 1080×1350'], ['Invitación digital 9:16\nHora: 3:00 pm', 'invitación 9:16']]) {
    assert.deepEqual(readings(words, readFormat), [read, null], words);
  }
  // Nothing to ask about.
  for (const words of ['crea un flyer para mi bar', 'Hola, soy Ana. Necesito un flyer para mi bar', '3 diseños de logo', 'una lona de 3x2 metros para mi feria', 'crea un flyer para mi pollería, WhatsApp 987654321', 'crea una portada de Facebook para mi tienda, con fondo azul', 'crea una imagen de un perro y un gato, para historia de Instagram', 'fondo de pantalla para celular', 'usa esta foto para un flyer', 'un fondo para mi tarjeta', 'un logo para mi menú', 'un gato 16:9', 'un banner 3x1 horizontal',
    'en formato 2x1', 'en historia, 4:5 y 1:1', 'en todos los formatos', 'misa 9:20 am', 'un gato', '']) assert.equal(formatReadings(words, readFormat).all, null, words);
  for (const words of ['en historia y 1:1', 'en 16:9, 1:1', 'en historia, post', 'dámela en historia, 9:16', 'hazla 2x1', 'hazla vertical', 'ponle un marco y hazla post', 'en 4K']) assert.equal(formatReadings(words, readNewFormat).all, null, words);

  // One alone has the name of its piece, and lies as it does.
  const flyer = formatReadings('crea un flyer para mi pollería y en 9:16', readFormat);
  assert.equal(list(flyer.all), 'volante 1748×2480 | 9:16');
  assert.deepEqual([[1], [0], [0, 1], []].map((picks) => list(formatsPicked(picks, flyer))), ['volante 9:16', 'volante 1748×2480', 'volante 1748×2480 | 9:16', '']);
  assert.equal(list(formatsPicked([0], formatReadings('hazla cuadrada, para Instagram', readNewFormat))), 'Instagram 1080×1080');
});

test('«en 4K» keeps the shape and asks for its pixels', () => {
  assert.equal(shown(readNewFormat('en 4K', { width: 1024, height: 1536 })), '4K 2560×3840');
  assert.equal(shown(readFormat('un paisaje en 4k')), '4K 3840×2160');
  assert.equal(shown(readFormat('un fondo de pantalla 4k para mi pc')), 'fondo de escritorio 3840×2160');
  assert.equal(readNewFormat('en 4K'), null, 'of a picture whose shape is not known');
  assert.deepEqual(['en alta resolución', 'un gato en 4k', 'un borrador rápido', 'un carro rápido', 'comida rápida', 'un gato'].map(readQuality), ['4K', '4K', '1K', null, null, null]);
});

test('the types of file', () => {
  const cases = {
    'dámela en jpg': ['jpg'], 'pásala a JPEG': ['jpg'], 'el logo en png, svg y pdf': ['png', 'svg', 'pdf'], 'descárgala en pdf': ['pdf'], 'en webp por favor': ['webp'],
    'un gato': [], 'un gif animado de un gato': [], 'ponle un marco': [],
    'el logo en vector': ['svg'], 'vectorízalo': ['svg'], 'en formato vectorial por favor': ['svg'], 'una ilustración estilo vectorial': [],
    'dámelo en ai y en png': ['png', 'svg'], 'en psd': ['png'], 'una imagen de una ai': [],
  };
  for (const [words, types] of Object.entries(cases)) assert.deepEqual(readFileTypes(words).sort(), types.sort(), words);
  // Another file than the one asked for is said.
  assert.equal(replacedFiles('dámelo en AI, y en PSD'), 'SVG en lugar de AI, PNG en lugar de PSD');
  assert.equal(replacedFiles('en vector'), '');
});

test('nothing but a format is asked', () => {
  for (const words of ['en A4', 'pásala a jpg', '¿me la das en png?', 'dámela en todos los formatos', 'en 4K', 'en alta resolución', 'la quiero para mi portada de Facebook', 'para imprimir en A3', 'dame esa misma en cuadrado y vertical', 'descárgala en pdf', '¿puedes pasarla a pdf?', '¿me la mandas en jpg?', 'la necesito en historia', 'vectoriza este diseño', 'dámelo en ai']) {
    assert.equal(asksOnlyForFormat(words), true, words);
  }
  for (const words of ['hazla vertical y en 3d', 'ponle un sombrero', 'en inglés', 'dame el informe en pdf', 'un afiche de mi pollería', 'portada de Facebook con mi teléfono', '', null, 'a'.repeat(5000)]) {
    assert.equal(asksOnlyForFormat(words), false, String(words).slice(0, 40));
  }
});

test('the same picture in another file or size is not painted again', () => {
  const current = { width: 1280, height: 720 };
  const converts = (words) => onlyConverts(words, readNewFormat(words, current), current);
  for (const words of ['pásala a jpg', 'en pdf', 'en 1920x1080', 'en 16:9', 'que sea una miniatura para youtube']) assert.equal(converts(words), true, words);
  for (const words of ['en 4K', 'en alta resolución', 'en historia', 'en jpg con el fondo azul', 'ponle un sombrero']) assert.equal(converts(words), false, words);
});

test('no message breaks the reading, and with it the request', () => {
  const isRead = (words) => assert.doesNotThrow(() => {
    for (const readOne of [readFormat, readNewFormat]) {
      const { read, all } = readingsOf(words, readOne);
      assert.ok([...read, ...(all || [])].every(({ width, height }) => width > 0 && height > 0));
    }
  }, words);
  for (const words of ['una foto de mi local y el menú en tamaño carta', 'post, formato post, formato', 'poda de pasto $200 por 100 metros']) isRead(words);
  const parts = ['un flyer', 'el menú', 'mi menú', 'post', 'una historia', 'un logo', 'una portada', 'portada de Facebook', 'una tarjeta', 'un diploma', 'tres stickers', 'una foto de mi local', 'un gato', 'un cuadro', 'formato', 'formato historia',
    'tamaño carta', 'en a4', 'en vertical', 'horizontal', 'cuadrado', 'en 4K', '9:16', '2x1', '2x1 en pizzas', '2 x 1.50', '90x60', '9x5 cm', '3 metros', 'para Facebook', 'para mi celular', 'para la tele', 'con mi logo', 'que diga Mateo 9:16', 'a 15 soles', 'WhatsApp 987654321', 'ponle', 'hazla', 'otra'];
  const joins = [' ', ' ', ', ', ', ', ' y ', ' y ', '\n', '. ', ' para ', ' de ', ' con ', ': '];
  let seed = 7;
  const pick = (list) => { seed = (seed * 48271) % 2147483647; return list[seed % list.length]; };
  for (let at = 0; at < 600; at += 1) {
    let words = pick(parts);
    for (let more = 1 + (at % 5); more > 0; more -= 1) words += pick(joins) + pick(parts);
    isRead(at % 7 ? words : `${words}, ${words}`);
  }
});

test('any text is read at once', () => {
  const started = process.cpuUsage(); // its own work, whatever else the machine does
  for (const text of ['más '.repeat(2000), 'portada '.repeat(1000), 'para '.repeat(1500), 'un '.repeat(3000), '9'.repeat(4000), 'en historia y '.repeat(300),
    'promo 2x1 '.repeat(800), '2:1, '.repeat(1500), `${' '.repeat(9000)}2x1`, 'medidas de '.repeat(900), 'vertical, '.repeat(800), 'un celular en la mesa. '.repeat(300), '1 '.repeat(3000), 'whatsapp 987654321 '.repeat(500), 'un diploma a4, '.repeat(660), '1 flyer y '.repeat(1000), `1 ${'abc '.repeat(2500)}`, '3 opciones de '.repeat(700), `whatsapp ${'9 '.repeat(5000)}`, 'para '.repeat(900) + 'whatsapp @a']) {
    formats.formatReadings(text, readFormat); formats.formatReadings(text, readNewFormat); asksOnlyForFormat(text); readFileTypes(text); readQuality(text);
  }
  const { user } = process.cpuUsage(started);
  assert.ok(user < 3_000_000, `${Math.round(user / 1000)} ms`);
});
