'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const formats = require('../src/services/media/picture-format');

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

test('any text is read at once', () => {
  const started = performance.now();
  for (const text of ['más '.repeat(2000), 'portada '.repeat(1000), 'para '.repeat(1500), 'un '.repeat(3000), '9'.repeat(4000), 'en historia y '.repeat(300)]) {
    readFormats(text, readFormat); readFormats(text, readNewFormat); asksOnlyForFormat(text); readFileTypes(text); readQuality(text);
  }
  assert.ok(performance.now() - started < 3000, `${Math.round(performance.now() - started)} ms`);
});
