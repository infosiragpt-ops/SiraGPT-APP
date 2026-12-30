/**
 * Tests for services/agents/image-directive.js — the deterministic parser
 * that turns spoken image requests ("dame una imagen vertical",
 * "en la imagen cambia el cielo…") into concrete generation / edit
 * directives, including typo tolerance and selection scoping.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const directive = require('../src/services/agents/image-directive');

// ── Frames ────────────────────────────────────────────────────────────────

test('detectImageFrame: vertical → 3:4 portrait', () => {
  assert.deepEqual(directive.detectImageFrame('dame una imagen vertical de un perro'), {
    frame: '3:4',
    orientation: 'portrait',
  });
});

test('detectImageFrame: typo-tolerant horizontal ("orisailntal") → 16:9', () => {
  assert.deepEqual(directive.detectImageFrame('hazme una imagen orisailntal para la portada'), {
    frame: '16:9',
    orientation: 'landscape',
  });
});

test('detectImageFrame: explicit ratio tokens win over shape words', () => {
  assert.equal(directive.detectImageFrame('una imagen vertical pero en 16:9').frame, '16:9');
  assert.equal(directive.detectImageFrame('genera algo 9x16').frame, '9:16');
});

test('detectImageFrame: stories / logos map to their frames', () => {
  assert.equal(directive.detectImageFrame('imagen para historia de instagram').frame, '9:16');
  assert.equal(directive.detectImageFrame('un logo cuadrado').frame, '1:1');
});

test('detectImageFrame: a wallpaper takes the shape of its screen', () => {
  for (const text of ['hazme un wallpaper para celular de goku', 'crea un fondo de pantalla para mi teléfono', 'una imagen para el móvil']) {
    assert.equal(directive.detectImageFrame(text).frame, '9:16', text);
  }
  for (const text of ['crea un wallpaper de escritorio de un bosque', 'un fondo de pantalla para mi laptop']) {
    assert.equal(directive.detectImageFrame(text).frame, '16:9', text);
  }
  assert.equal(directive.detectImageFrame('crea una imagen de una persona usando su celular'), null);
});

test('detectImageFrame: no shape described → null', () => {
  assert.equal(directive.detectImageFrame('creame una imagen de un perro'), null);
  assert.equal(directive.detectImageFrame(''), null);
});

// ── Quality / count / style / type ────────────────────────────────────────

test('detectImageQuality understands ES quality words', () => {
  assert.equal(directive.detectImageQuality('en alta calidad'), '2K');
  assert.equal(directive.detectImageQuality('calidad 4k por favor'), '4K');
  assert.equal(directive.detectImageQuality('un perro'), null);
});

test('detectImageCount covers digits, words, pairs and "varias"', () => {
  assert.equal(directive.detectImageCount('hazme 5 imágenes de paisajes'), 5);
  assert.equal(directive.detectImageCount('dame tres fotos de perros'), 3);
  assert.equal(directive.detectImageCount('un par de imágenes'), 2);
  assert.equal(directive.detectImageCount('hazme varias imágenes de gatos'), 3);
  assert.equal(directive.detectImageCount('créame una imagen de un gato'), null);
  assert.equal(directive.detectImageCount('crea una imagen de varias personas en la playa'), null);
  assert.equal(directive.detectImageCount('crea 12 imágenes de un gato'), 5, 'what the route makes at once');
});

test('each line is read by itself: the number of a model is not how many', () => {
  assert.equal(directive.detectImageCount('Vendo iPhone\n12 fotos', 20), 12);
  assert.equal(directive.detectImageCount('Vendo iPhone 12 fotos', 20), null);
});

test('detectImageStyle + detectImageType', () => {
  assert.equal(directive.detectImageStyle('estilo realista'), 'realistic');
  assert.deepEqual(directive.detectImageType('un logo para mi marca'), {
    type: 'logo',
    descriptor: 'minimal logo design, vector style, centered, no background clutter',
  });
});

// ── Command stripping ─────────────────────────────────────────────────────

test('canonicalizes screenshot typos "cre aun aimgen de un gato"', () => {
  assert.equal(
    directive.canonicalizeImageTypos('cre aun aimgen de un gato'),
    'crea una imagen de un gato'
  );
  assert.equal(
    directive.canonicalizeImageTypos('aun no tengo foto'),
    'aun no tengo foto',
    'aún/aun meaning still must not become una'
  );
});

test('stripImageCommand removes the spoken wrapper but keeps the subject', () => {
  assert.equal(
    directive.stripImageCommand('dma euna imagen vertical de un perro'),
    'vertical de un perro'
  );
  assert.equal(
    directive.stripImageCommand('Por favor, créame una foto de un gato astronauta'),
    'un gato astronauta'
  );
});

// ── Generation resolver ───────────────────────────────────────────────────

test('resolveGenerationDirective: spoken frame fills the gap, explicit args win', () => {
  const spoken = directive.resolveGenerationDirective('dma euna imagen orisailntal de un perro para la portada', {});
  assert.equal(spoken.frame, '16:9');
  assert.equal(spoken.aspectRatio, 'wide');
  assert.match(spoken.prompt, /Image framing requirement/);

  const explicit = directive.resolveGenerationDirective('una imagen vertical de un perro', { aspectRatio: 'square' });
  assert.equal(explicit.aspectRatio, 'square');
  assert.equal(explicit.frame, '3:4');
});

test('resolveGenerationDirective: spoken count and style are extracted', () => {
  const r = directive.resolveGenerationDirective('dame 3 imágenes estilo anime de gatos', {});
  assert.equal(r.count, 3);
  assert.equal(r.style, 'anime');
});

// ── Edit parsing ──────────────────────────────────────────────────────────

test('parseImageEdit: "en la imagen cambia el cielo…" targets the sky', () => {
  const r = directive.parseImageEdit('en la imagen cambia el cielo a un atardecer naranja');
  assert.equal(r.operation, 'change');
  assert.match(r.target, /cielo/);
  assert.match(r.replacement, /atardecer/);
});

test('parseImageEdit: "solo los ojos" scopes to the target only', () => {
  const r = directive.parseImageEdit('cambia solo los ojos a color verde');
  assert.match(r.target, /ojos/);
  assert.equal(r.scope, 'target-only');
});

test('parseImageEdit: background removal is detected', () => {
  const r = directive.parseImageEdit('quítale el fondo a esta foto');
  assert.equal(r.operation, 'remove-background');
});

// ── Selection normalisation ───────────────────────────────────────────────

test('normalizeImageSelection: fractions become 0..100 boxes', () => {
  const r = directive.normalizeImageSelection({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.selection, { kind: 'box', x: 25, y: 25, width: 50, height: 50 });
});

test('normalizeImageSelection: {0,0,1,1} reads as the full frame', () => {
  const r = directive.normalizeImageSelection({ x: 0, y: 0, width: 1, height: 1 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.selection, { kind: 'box', x: 0, y: 0, width: 100, height: 100 });
});

test('normalizeImageSelection: named regions, labels and bad boxes', () => {
  assert.equal(directive.normalizeImageSelection('center').selection.label, 'center');
  assert.equal(directive.normalizeImageSelection({ kind: 'label', label: 'el cielo' }).selection.label, 'el cielo');
  assert.equal(directive.normalizeImageSelection({ x: 80, y: 80, width: 50, height: 50 }).ok, false);
});

// ── Edit resolver ─────────────────────────────────────────────────────────

test('resolveEditDirective scopes the provider prompt and preserves the rest', () => {
  const r = directive.resolveEditDirective('cambia solo los ojos a color verde', {});
  assert.match(r.prompt, /ojos/);
  assert.match(r.prompt, /conserva el resto de la imagen exactamente igual/);
  assert.equal(r.scope, 'target-only');
});

test('resolveEditDirective honours an explicit selection box', () => {
  const r = directive.resolveEditDirective('cambia el cielo', {
    selection: { x: 0, y: 0, width: 100, height: 40 },
  });
  assert.equal(r.scope, 'selection');
  assert.match(r.prompt, /x=0, y=0, width=100, height=40/);
  assert.match(r.prompt, /fuera de esa región/);
});

test('canonicalizeImageTypos: fuzzy media tokens and split create verbs', () => {
  const { canonicalizeImageTypos, normalizeImageText, fuzzyMediaToken, osaDistanceLe } = require('../src/services/agents/image-directive');
  const canon = (t) => canonicalizeImageTypos(normalizeImageText(t));
  assert.equal(canon('cre aun aimgen de un gato'), 'crea una imagen de un gato');
  assert.equal(canon('crea me una imgaen'), 'creame una imagen');
  assert.equal(canon('genera un vidio'), 'genera un video');
  assert.equal(canon('que es una imagen raster'), 'que es una imagen raster');
  assert.equal(canon('quiero una moto roja'), 'quiero una moto roja');
  assert.equal(fuzzyMediaToken('aimgen'), 'imagen');
  assert.equal(fuzzyMediaToken('raster'), null);
  assert.equal(fuzzyMediaToken('moto'), null);
  assert.equal(fuzzyMediaToken('imagen'), null);
  assert.equal(osaDistanceLe('aimgen', 'imagen', 2), 2);
  assert.equal(osaDistanceLe('imgaen', 'imagen', 2), 1);
  assert.equal(osaDistanceLe('foto', 'moto', 1), 1);
});

// ── Image context: reference / previous-image cues, reframe precision ──────

test('canonicalizeImageTypos keeps clitic edit verbs ("ponle" is not "ponme")', () => {
  const canon = (t) => directive.canonicalizeImageTypos(directive.normalizeImageText(t));
  assert.equal(canon('ponle este logo a la camiseta'), 'ponle este logo a la camiseta');
  assert.equal(canon('ponla en vertical'), 'ponla en vertical');
  // The spoken subject survives command stripping.
  assert.equal(directive.stripImageCommand('ponle este logo a la camiseta'), 'ponle este logo a la camiseta');
});

test('detectReferenceCue: the attachment as material, never a plain mention', () => {
  for (const text of [
    'genera una imagen como esta pero con fondo azul', 'crea un banner con este logo', 'usa esta foto de referencia',
    'genera una imagen basada en esta foto', 'haz una ilustración a partir de esta imagen', 'genera una imagen de este logo en 3d',
    'make a poster like this', 'draw this photo in anime style',
  ]) assert.equal(directive.detectReferenceCue(text), true, text);
  for (const text of [
    'describe esta imagen', 'lee el texto de esta imagen', 'resume este dibujo', 'quítale el fondo',
    'crea un logo de referencia para la marca', 'haz un poster basado en la película Alien',
  ]) assert.equal(directive.detectReferenceCue(text), false, text);
});

test('detectPreviousImageCue: the chat\'s last image is the canvas, the upload a reference', () => {
  for (const text of [
    'ponle este logo a la imagen anterior', 'hazla como esta foto', 'ponle este logo a la que generaste',
    'ponle este logo a la camiseta', 'put this logo on the previous image', 'cambia el fondo de la imagen anterior por este',
  ]) assert.equal(directive.detectPreviousImageCue(text), true, text);
  for (const text of ['quítale el fondo', 'genera una imagen como esta', 'edita esta foto', 'ponle un sombrero']) {
    assert.equal(directive.detectPreviousImageCue(text), false, text);
  }
});

test('a reframe needs a spoken orientation; visual-type words no longer reframe', () => {
  assert.equal(directive.detectImageReframe('la misma imagen pero con el logo más grande'), null);
  assert.equal(directive.detectImageReframe('la misma imagen pero para la portada'), null);
  assert.equal(directive.detectImageReframe('la misma imagen pero vertical').frame, '3:4');
  assert.equal(directive.detectImageReframe('hazla horizontal').frame, '16:9');
});

test('resolveReframeDirective carries the rest of the request into the reframe', () => {
  const extra = directive.resolveReframeDirective('hazla vertical y más luminosa').prompt;
  assert.match(extra, /luminosa/);
  assert.match(extra, /same scene/i);
  assert.match(extra, /3:4/);
  const plain = directive.resolveReframeDirective('ahora la misma imagen pero vertical porfavor').prompt;
  assert.doesNotMatch(plain, /Besides the new frame/);
});

test('resolveEditDirective binds a single reference to its subject on creation phrasings', () => {
  const guided = directive.resolveEditDirective('genera una imagen como esta pero con fondo azul');
  assert.match(guided.prompt, /^genera una imagen como esta pero con fondo azul/);
  assert.match(guided.prompt, /conserva su sujeto, identidad, composición y estilo/);
  assert.match(directive.resolveEditDirective('make an image like this but at night').prompt, /keep its subject, identity, composition and style/);
  // A framed deliverable built from the attachment gets the material clause
  // (identity + colours kept, a new composition around it) and its frame.
  const banner = directive.resolveEditDirective('crea un banner con este logo');
  assert.match(banner.prompt, /Usa la imagen adjunta como material/);
  assert.match(banner.prompt, /banner \(16:9\)/);
  assert.doesNotMatch(banner.prompt, /conserva su sujeto, identidad, composición y estilo/);
  assert.match(directive.resolveEditDirective('make a poster like this').prompt, /Use the attached image as material[\s\S]*poster composition \(3:4\)/);
  assert.match(directive.resolveEditDirective('haz una historia con esta foto').prompt, /historia \(9:16\)/);
  // Scoped edits keep their own clause and never get the reference one.
  const scoped = directive.resolveEditDirective('cambia solo los ojos a color verde');
  assert.doesNotMatch(scoped.prompt, /referencia/);
  assert.doesNotMatch(directive.resolveEditDirective('quítale el fondo').prompt, /referencia/);
});

test('parseImageEdit never turns a comparison or the previous image into the edit target', () => {
  assert.equal(directive.parseImageEdit('hazla como esta foto').target, null);
  assert.doesNotMatch(directive.resolveEditDirective('hazla como esta foto').prompt, /Enfoca el cambio en como/);
  assert.equal(directive.parseImageEdit('ponle este logo a la imagen anterior').target, 'este logo');
});

// ── Round 2: review findings I1, I2, I5, I6, R4, HYG-3/6 ──────────────────

test('bare nouns («retrato», «historia») are not orientations; orientation phrases still are', () => {
  for (const text of ['mejora la calidad del retrato', 'quítale el fondo al retrato', 'ponle el texto de la historia de la empresa', 'cuenta la historia del logo']) {
    assert.equal(directive.detectSpokenImageFrame(text), null, text);
    assert.equal(directive.detectImageReframe(text), null, text);
  }
  assert.equal(directive.detectSpokenImageFrame('hazla en formato retrato').frame, '3:4');
  assert.equal(directive.detectSpokenImageFrame('una imagen para historias de instagram').frame, '9:16');
  assert.equal(directive.detectSpokenImageFrame('para reels').frame, '9:16');
  assert.equal(directive.detectSpokenImageFrame('hazla vertical').frame, '3:4');
  assert.equal(directive.detectSpokenImageFrame('en 16:9').frame, '16:9');
  assert.equal(directive.detectImageReframe('la misma imagen pero para historias').frame, '9:16');
});

test('detectReferenceCue: greetings, indirect questions and text deliverables are not references', () => {
  for (const text of [
    'hola, ¿cómo estás?', 'buenas, como estas', 'dime como esta la imagen', 'i like this',
    'genera una descripción de esta imagen', 'hazme un resumen de esta imagen', 'crea una tabla con los datos de esta imagen',
    'genera 5 ideas de post con esta imagen', 'write a summary of this photo',
  ]) assert.equal(directive.detectReferenceCue(text), false, text);
  for (const text of ['genera una imagen como esta', 'crea una imagen como esta, pero de noche', 'make one like this but darker', 'crea un banner con este logo']) {
    assert.equal(directive.detectReferenceCue(text), true, text);
  }
});

test('detectReferenceDeliverableFrame: banner / historia / avatar frames, nothing else', () => {
  assert.deepEqual(directive.detectReferenceDeliverableFrame('crea un banner con este logo'), { frame: '16:9', orientation: 'landscape', deliverable: 'banner' });
  assert.equal(directive.detectReferenceDeliverableFrame('haz una historia con esta foto').frame, '9:16');
  assert.equal(directive.detectReferenceDeliverableFrame('crea un avatar con esta foto').frame, '1:1');
  assert.equal(directive.detectReferenceDeliverableFrame('make a poster like this').frame, '3:4');
  assert.equal(directive.detectReferenceDeliverableFrame('genera una imagen como esta pero con fondo azul'), null);
  assert.equal(directive.detectReferenceDeliverableFrame('quítale el fondo'), null);
  assert.equal(directive.detectReferenceDeliverableFrame('crea un banner horizontal con este logo').frame, '16:9');
});

test('detectPreviousImageCue: «la primera imagen» is not the previous image; clitic forms are', () => {
  assert.equal(directive.detectPreviousImageCue('ponle este logo a la primera imagen'), false);
  for (const text of ['ponle este logo a la última imagen', 'hazla igual a esta', 'ponlo en la imagen anterior', 'déjala como esta foto']) {
    assert.equal(directive.detectPreviousImageCue(text), true, text);
  }
});

test('resolveReframeDirective returns its trimmed instruction once; the filler list has no duplicate tokens', () => {
  const out = directive.resolveReframeDirective('  hazla vertical  ');
  assert.equal(out.instruction, 'hazla vertical');
  const source = require('fs').readFileSync(require.resolve('../src/services/agents/image-directive'), 'utf8');
  const filler = source.match(/const REFRAME_FILLER_RE = \/\\b\(\?:([^)]+)\)/)[1].split('|');
  assert.equal(new Set(filler).size, filler.length, 'no duplicate filler token');
  // The creation verbs come from media-intent (one list for routing and rendering).
  assert.match(source, /REFERENCE_CREATE_VERB_RE = new RegExp\(`\\\\b\(\?:\$\{require\('\.\/media-intent'\)\._internal\.CREATE_VERB_SOURCE\}/);
  assert.match(directive.resolveEditDirective('créame una imagen como esta pero de noche').prompt, /conserva su sujeto/);
});

test('detectPreviousImageCue strict mode: with several uploads only the explicit words reach the chat\'s previous image', () => {
  for (const text of ['ponle este logo a la foto', 'ponle este logo a la camiseta', 'hazla como esta foto']) {
    assert.equal(directive.detectPreviousImageCue(text), true, `${text} (one upload)`);
    assert.equal(directive.detectPreviousImageCue(text, { strict: true }), false, `${text} (two uploads)`);
  }
  for (const text of ['ponle este logo a la imagen anterior', 'ponlos en la que generaste', 'put this logo on the previous image', 'la última imagen con este sello']) {
    assert.equal(directive.detectPreviousImageCue(text, { strict: true }), true, text);
  }
});

test('«en la misma posición / esquina» is a place inside the picture, never the previous image', () => {
  for (const text of ['ponlo en la misma posición que antes', 'déjalo en la misma esquina', 'colócalo sobre la misma línea', 'put it in the same corner']) {
    assert.equal(directive.detectPreviousImageCue(text), false, text);
    assert.equal(directive.detectPreviousImageCue(text, { strict: true }), false, text);
  }
  assert.equal(directive.detectPreviousImageCue('ponle el sello a la misma'), true);
  assert.equal(directive.detectPreviousImageCue('ponlo sobre la que generaste'), true);
});

// The name of a look alone gives back nearly the same photo.
test('a look for the whole picture says what it is made of', () => {
  const edit = (text, options) => directive.resolveEditDirective(text, options).prompt;
  const looks = {
    '3D render': ['quiero que estas zapatillas estén en 3d', 'hazlo en tres dimensiones', 'este dibujo en 3D', 'make it 3d'],
    'anime illustration': ['pásalo a anime'],
    cartoon: ['hazme una caricatura', 'conviérteme en caricatura'],
    'watercolour painting': ['en acuarela'],
    photograph: ['convierte este boceto en una imagen realista', 'pasa esta caricatura a foto real', 'turn this sketch into a realistic photo'],
  };
  for (const [look, texts] of Object.entries(looks)) {
    for (const text of texts) assert.match(edit(text), new RegExp(`Redraw the whole picture as an? (?:polished )?${look}`), text);
  }
  // A part of it, what it already is, or what is not wanted.
  for (const text of ['ponle un título en 3d', 'cambia el fondo a acuarela', 'solo la cara en caricatura', 'agrega un perro de caricatura',
    'que no parezca 3d', 'quítale el efecto 3d', 'la caricatura con sombrero', 'cambia el color de la caricatura a rojo', 'las zapatillas de color morado']) {
    assert.doesNotMatch(edit(text), /Redraw the whole picture/, text);
  }
  assert.doesNotMatch(edit('en 3d', { selection: { kind: 'box', x: 1, y: 1, width: 20, height: 20 } }), /Redraw the whole picture/);
});
