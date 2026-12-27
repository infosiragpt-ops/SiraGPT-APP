'use strict';

/**
 * The colours of a picture, read in its pixels: which ones it has, with their
 * exact code, and whether it keeps to the ones that somebody asked for («solo
 * azul y blanco», «sin rojo», «no tomes en cuenta los colores de esta foto»).
 *
 * Whoever writes what is painted says those colours in a line of their own, so
 * «los de mi logo» or «los de la primera» are understood; here they are measured.
 */

const sharp = require('sharp');
const { inThread } = require('../../utils/in-thread');
const { foldRequest, negatedRanges } = require('../request-negation');
const storage = require('../object-storage');

const SIDE = 128; // enough to count what each colour covers
const MOST = 6;
const ALIKE = 0.075; // two colours that a person would call the same, in OKLab
const LEAST = 0.03; // of the picture that a colour covers to be one of its colours
// A small logo on a white page is what gives it its colour: the more vivid, the less it needs.
const ACCENTS = [[0.09, 0.006], [0.045, 0.012]];

// What people call each colour, in Spanish and in English, with a sample of it.
const NAMED = [
  ['negro', 'black', '#0B0B0C'], ['gris oscuro', 'dark grey', '#454649'], ['gris', 'grey', '#84868A'], ['gris claro', 'light grey', '#C6C8CB'],
  ['blanco', 'white', '#FFFFFF'], ['crema', 'cream', '#F7EFDC'], ['beige', 'beige', '#DCC6A0'], ['marrón claro', 'light brown', '#A9774A'],
  ['marrón', 'brown', '#744A2B'], ['marrón oscuro', 'dark brown', '#3C2619'], ['terracota', 'terracotta', '#B8573A'], ['rojo', 'red', '#DC1F26'],
  ['rojo oscuro', 'dark red', '#8B0000'], ['granate', 'maroon', '#7C1023'], ['coral', 'coral', '#FF7F50'], ['naranja', 'orange', '#F6821F'],
  ['mostaza', 'mustard', '#C9981C'], ['dorado', 'gold', '#C9A54B'], ['amarillo', 'yellow', '#FFD90F'], ['amarillo pálido', 'pale yellow', '#FFF0A0'],
  ['verde lima', 'lime green', '#9FD42F'], ['verde oliva', 'olive green', '#6D6F2C'], ['verde', 'green', '#2C9F4B'], ['verde oscuro', 'dark green', '#13502C'],
  ['verde menta', 'mint green', '#A6E3C4'], ['turquesa', 'turquoise', '#16B5AE'], ['cian', 'cyan', '#00E5F5'], ['verde azulado', 'teal', '#0F6A6C'],
  ['celeste', 'sky blue', '#7FC5F4'], ['azul', 'blue', '#1F62D6'], ['azul marino', 'navy blue', '#14234B'], ['azul grisáceo', 'slate blue', '#4F6E90'],
  ['lila', 'lilac', '#C5A9EA'], ['morado', 'purple', '#6D2FD4'], ['morado oscuro', 'dark purple', '#35155D'], ['fucsia', 'fuchsia', '#DB1C8C'],
  ['rosa', 'pink', '#F78FB3'], ['rosa pálido', 'pale pink', '#FAD4DF'],
];
const NEUTRAL = new Set(['black', 'grey', 'white']);
// Up to which hue, in degrees, a strong colour is called that way.
const HUES = [[9, 'pink'], [34, 'red'], [78, 'orange'], [114, 'yellow'], [172, 'green'], [218, 'turquoise'], [280, 'blue'], [340, 'purple'], [360, 'pink']];
const BESIDE = 7; // this near to where another one begins, it is called both ways

const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
/** Where a colour is for the eye: light, and two axes of colour (OKLab, Björn Ottosson, public domain). */
function lab(red, green, blue) {
  const [r, g, b] = [red, green, blue].map((v) => linear(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const rgbOf = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const hexOf = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
const chromaOf = ([, a, b]) => Math.hypot(a, b);
// A tint is told by its colour before than by its light.
const apart = ([l, a, b], [m, c, d]) => Math.hypot((l - m) * 0.62, a - c, b - d);

/** The families of a colour: the one that most people would say and, near the edge of two, the other one. */
function familiesAt(at) {
  const [light, a, b] = at;
  const chroma = chromaOf(at);
  const neutral = light < 0.25 ? 'black' : light > 0.93 ? 'white' : 'grey';
  if (chroma < 0.03 || (chroma < 0.045 && neutral !== 'grey')) return [neutral];
  const hue = (Math.atan2(b, a) * 180) / Math.PI;
  const [family, ...beside] = [0, -BESIDE, BESIDE].map((more) => HUES.find(([end]) => (hue + more + 360) % 360 < end)[1]);
  const all = [family, ...beside];
  if (family === 'red' && light > 0.72) all.unshift('pink');
  if (family === 'yellow' && light < 0.65 && hue > 100) all.unshift('green');
  else if ((family === 'orange' || family === 'yellow') && (light < 0.6 || chroma < 0.1)) all.unshift('brown');
  return [...new Set(all)];
}
const SAMPLES = NAMED.map(([es, en, hex]) => { const at = lab(...rgbOf(hex)); return { es, en, at, family: familiesAt(at)[0] }; });

/** What a colour is called. */
function nameAt(at) {
  const [family] = familiesAt(at);
  const own = SAMPLES.filter((sample) => sample.family === family);
  return own.reduce((best, sample) => { const far = apart(at, sample.at); return far < best.far ? { sample, far } : best; }, { far: Infinity }).sample;
}
const nameOf = (rgb) => nameAt(lab(...rgb));

const open = (buffer) => sharp(buffer, { limitInputPixels: 80 * 1024 * 1024 });

/** The colours of all that can be seen, those that are nearly the same together. Not mixed with their neighbours: between a red and a white there is no pink. */
async function cellsOf(buffer) {
  const { data } = await open(buffer).rotate()
    .resize(SIDE, SIDE, { fit: 'inside', withoutEnlargement: true, kernel: 'nearest' }).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const cells = new Map();
  let all = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    all += 1;
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    const cell = cells.get(key) || cells.set(key, { count: 0, sum: [0, 0, 0] }).get(key);
    cell.count += 1;
    for (let k = 0; k < 3; k += 1) cell.sum[k] += data[i + k];
  }
  return [...cells.values()].map(({ count, sum }) => { const rgb = sum.map((v) => v / count); return { share: count / all, rgb, at: lab(...rgb) }; }).sort((a, b) => b.share - a.share);
}

/**
 * The colours of a picture, from the one that covers most to the one that covers least.
 * @param {Buffer} buffer
 * @returns {Promise<Array<{ hex: string, es: string, en: string, share: number }>>}
 */
async function paletteOf(buffer, { most = MOST } = {}) {
  const groups = [];
  // The largest ones pull the rest.
  for (const cell of await cellsOf(buffer)) {
    const near = groups.reduce((best, group) => { const far = apart(group.at, cell.at); return far < best.far ? { group, far } : best; }, { far: ALIKE });
    if (near.group) near.group.share += cell.share; else groups.push({ ...cell });
  }
  return groups
    .filter(({ share, at }) => share >= LEAST || ACCENTS.some(([vivid, least]) => chromaOf(at) >= vivid && share >= least))
    .sort((a, b) => b.share - a.share)
    .slice(0, most)
    .map(({ share, rgb, at }) => { const { es, en } = nameAt(at); return { hex: hexOf(rgb), es, en, share: Math.round(share * 1000) / 1000 }; });
}

/** «blue #1F62D6 (48 %), white #FFFFFF (40 %)» */
const inWords = (palette) => palette.map(({ en, hex, share }) => `${en} ${hex} (${Math.max(1, Math.round(share * 100))} %)`).join(', ');
/** The colours of each picture, in words; nothing for one that could not be read. */
const measured = (pictures) => Promise.all(pictures.map((picture) => paletteOf(picture).then(inWords, () => '')));

const ABOUT_COLOURS_RE = /\bcolou?r|\bpal[ei]t|\btono|\bhex|\b(?:mi|la|su|de|nuestra)\s+marca\b|\bbrand|\blogo|#[0-9a-f]{6}\b/i;

/** The colours of a file of the chat, wherever it is kept. */
async function coloursIn({ path }) {
  const file = await storage.toLocalTemp(await storage.resolveReadableRef(path));
  try {
    return inWords(await paletteOf(file.path));
  } finally {
    await file.cleanup();
  }
}

/**
 * «logo.png»: white #FFFFFF (80 %), red #E4002B (20 %). «photo.jpg»: …
 * @param {Array<{ path?: string, mimeType?: string, name?: string }>} files
 * @returns {Promise<string>}
 */
async function coloursOf(files) {
  const pictures = files.filter(({ path, mimeType }) => path && /^image\//.test(mimeType || ''));
  const palettes = await Promise.all(pictures.map((picture) => coloursIn(picture).catch(() => '')));
  return palettes.flatMap((palette, index) => (palette ? [`«${pictures[index].name}»: ${palette}`] : [])).join('. ');
}

/** For an answer about colours, or something made with them: those of the pictures of the message. */
async function coloursNote(files, words) {
  const colours = ABOUT_COLOURS_RE.test(words) && await coloursOf(files);
  return colours ? `The colours of the pictures of this message, measured in their pixels, with how much of the picture each one covers: ${colours}. An answer about the colours, or something made with them, uses exactly these codes, never estimated ones. Say each colour by its name in the language of the person, what has it in the picture, and its code between backticks (\`#1F62D6\`): the app shows the colour beside it.` : '';
}

// ── What was asked ──────────────────────────────────────────────────────────

const SAY_COLOURS = `When the person says which colours the whole picture may have, or which ones must not be in it, start with a line that says it: COLOURS ONLY #1F62D6 blue, #FFFFFF white (black, white and grey may always be there), or COLOURS NOT red, orange. NOT is also for the colours of a picture that they do not want followed («no tomes en cuenta estos colores»). When they mean the colours of a picture, use the codes that were measured in it, and say them in the text too, with what takes each one. What they said of it before in the chat still stands. A colour that is for one thing («la camisa roja») has no such line.`;
const COLOURS_RE = /^\W*COLOU?RS\s+(ONLY|NOT)\b[\s:*]*(.*)$/gm;
const WORDS = [
  ...SAMPLES.map(({ en, family }) => [en, family]),
  ...Object.entries({ gray: 'grey', violet: 'purple', magenta: 'pink', golden: 'yellow', burgundy: 'red', crimson: 'red', scarlet: 'red', navy: 'blue', silver: 'grey', ivory: 'white', lime: 'green', olive: 'green', tan: 'brown', salmon: 'pink' }),
].sort(([a], [b]) => b.length - a.length).map(([word, family]) => [new RegExp(`\\b${word}\\b`, 'i'), family]);

/** The colours that a list names, by their word or their code. */
const listed = (list) => String(list).split(/[,;|/]| and /i).flatMap((item) => {
  const hex = item.match(/#[0-9a-f]{6}\b/i)?.[0].toUpperCase() || null;
  const family = WORDS.find(([word]) => word.test(item))?.[1] || (hex && nameOf(rgbOf(hex)).family);
  return family ? [{ family, hex }] : [];
});

/**
 * The colours that a reply says, and the rest of it.
 * @returns {{ colours: { only: Array<{ family: string, hex: string|null }>, not: Array<{ family: string, hex: string|null }>, asked: string[], said: string }|null, text: string }}
 *   `asked`: the codes that the picture has to have, of the list or of the rest of the text.
 */
function takeColours(reply) {
  const colours = { only: [], not: [] };
  const lines = [];
  for (const [line, word, rest] of String(reply || '').matchAll(COLOURS_RE)) {
    const found = listed(rest);
    if (!found.length) continue;
    lines.push(line.replace(/[*`_]/g, '').trim());
    colours[word === 'ONLY' ? 'only' : 'not'].push(...found);
  }
  const text = String(reply || '').replace(COLOURS_RE, ' ');
  if (!lines.length) return { colours: null, text };
  const codes = (list) => list.flatMap(({ hex }) => hex || []);
  const asked = [...new Set([...codes(colours.only), ...codesIn(text)])].filter((code) => !codes(colours.not).includes(code));
  return { colours: { ...colours, asked, said: lines.join('; ') }, text };
}

const TRACE = 0.012; // the edge between two colours can look like a third one
const PLAIN = 0.05;
const VIVID = 0.13; // skin and wood are never this strong
const SHADES = 0.15; // a colour in the light and in the shade

/**
 * What the pixels say of the colours that were asked for.
 * @param {Buffer} buffer
 * @param {{ only: Array<{ family: string, hex?: string|null }>, not: Array<{ family: string, hex?: string|null }>, asked?: string[] }} colours
 * @returns {Promise<{ measured: string, extra: string[], plain: string[] }>}
 *   `extra`: what is there and should not, for whoever sees the picture to judge: skin, food or a plant have their own.
 *   `plain`: only what cannot be anything else, for when nobody sees it.
 */
async function check(buffer, { only, not, asked = [] }) {
  const may = new Set(only.map(({ family }) => family));
  const mustNot = new Set(not.flatMap(({ family, hex }) => (hex ? [] : family)));
  // One that is ruled out by its code is that colour, not all of its family; a code that was asked for is always right.
  const [right, wrong] = [asked, not.flatMap(({ hex }) => hex || [])].map((codes) => codes.map((code) => lab(...rgbOf(code))));
  const farFrom = (at, codes) => Math.min(...codes.map((code) => apart(at, code)));
  const shares = new Map();
  for (const { share, at } of await cellsOf(buffer)) {
    const families = familiesAt(at);
    const [family] = families;
    const its = shares.get(family) || shares.set(family, { all: 0, extra: 0, plain: 0 }).get(family);
    its.all += share;
    const [toRight, toWrong] = [farFrom(at, right), farFrom(at, wrong)];
    if (toRight < ALIKE && toRight <= toWrong) continue;
    const ruledOut = mustNot.has(family) || (toWrong < SHADES && toWrong < toRight);
    if (ruledOut || (may.size > 0 && !NEUTRAL.has(family) && !families.some((one) => may.has(one)))) its.extra += share;
    if (ruledOut && chromaOf(at) >= VIVID) its.plain += share;
  }
  const there = [...shares].sort(([, a], [, b]) => b.all - a.all);
  const say = (of, least) => there.filter(([, share]) => share[of] >= least).map(([family, share]) => `${family} (${Math.round(share[of] * 100)} %)`);
  return { measured: say('all', 0.01).join(', '), extra: say('extra', TRACE), plain: say('plain', PLAIN) };
}

// ── Exactly those ───────────────────────────────────────────────────────────

const CODE_RE = /#[0-9a-f]{6}\b/g;
// «evita el #E4002B», «#14234B en vez de #E4002B»
const AVOIDED_RE = /\b(?:evit\w*|avoid\w*|excepto|salvo|except|en (?:vez|lugar) de|instead of|rather than)\b[^.,;:!?#]{0,40}$/;
const ALSO_RE = /^[\s,/]*(?:(?:y|o|ni|and|or|nor)\s+)?$/;

/** The codes that the words ask for, without the ones that they rule out («sin #E4002B ni #F5C542»). */
function codesIn(words) {
  const text = foldRequest(words);
  const refused = negatedRanges(text);
  const asked = new Set();
  let after = -1; // where the last one ends, when it was ruled out
  for (const { 0: code, index } of text.matchAll(CODE_RE)) {
    const out = refused.some(({ start, end }) => index >= start && index < end)
      || AVOIDED_RE.test(text.slice(Math.max(0, index - 60), index)) || (after >= 0 && ALSO_RE.test(text.slice(after, index)));
    after = out ? index + code.length : -1;
    if (!out) asked.add(code.toUpperCase());
  }
  return [...asked];
}

const NEARLY = 0.13; // farther than this from a code, it was painted as another colour
const FLAT = 0.7; // of what looks like that colour: an even one, not the light and the shade of a thing
const LEAST_FLAT = 0.004;

/** What each code was painted as, also the ones that are right: they hold what is theirs. A photograph has none: it keeps its light. */
async function movesFor(buffer, codes) {
  const targets = codes.map((code) => ({ to: rgbOf(code), at: lab(...rgbOf(code)), cells: [] }));
  // What was painted is of the code that it looks like most.
  for (const cell of await cellsOf(buffer)) {
    targets.reduce((best, one) => (apart(cell.at, one.at) < apart(cell.at, best.at) ? one : best)).cells.push(cell);
  }
  const total = (some) => some.reduce((sum, { share }) => sum + share, 0);
  const right = (rgb, to) => to.every((value, k) => Math.abs(value - rgb[k]) <= 1);
  const found = targets.flatMap(({ to, at, cells }) => {
    const [most] = cells.filter((cell) => apart(cell.at, at) < NEARLY); // they go from the one that covers most
    if (!most) return [];
    if (right(most.rgb, to)) return [{ from: to, to }];
    const near = (far) => cells.filter((cell) => apart(cell.at, most.at) < far);
    const even = near(0.03);
    const share = total(even);
    if (share < LEAST_FLAT || share < total(near(0.09)) * FLAT) return [];
    return [{ from: [0, 1, 2].map((k) => even.reduce((sum, cell) => sum + cell.rgb[k] * cell.share, 0) / share), to }];
  });
  return found.every(({ from, to }) => right(from, to)) ? [] : found;
}

/**
 * A design with the exact colours that its words give by their code («#E4002B»).
 * @param {Buffer} buffer
 * @param {string} words  what was painted, with the codes in it
 * @param {{ not?: Array<{ hex: string|null }>, signal?: AbortSignal }} [options]  `not`: the ones that must not be there (takeColours)
 * @returns {Promise<Buffer|null>}  null when it has them already, or nothing flat has them
 */
async function inExactColours(buffer, words, { not = [], signal } = {}) {
  const codes = codesIn(words).filter((code) => !not.some(({ hex }) => hex === code)).slice(0, 12);
  const moves = codes.length ? await movesFor(buffer, codes) : [];
  if (!moves.length) return null;
  const { data: seen, info: { width, height, channels } } = await open(buffer).rotate().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  if (channels < 3) return null;
  const copy = new Uint8Array(seen);
  const { data } = await inThread(require.resolve('../../workers/exact-colours.worker.js'), { data: copy, channels, moves }, { signal, limitMs: 20_000, transferList: [copy.buffer] });
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}

/** What an image model answered, with the exact colours in its pictures. One stays as it was painted when that fails. */
async function withExactColours(result, words, { not, signal } = {}) {
  const images = await Promise.all(result.images.map(async (image) => {
    const exact = await inExactColours(Buffer.from(image.b64, 'base64'), words, { not, signal }).catch((error) => {
      signal?.throwIfAborted();
      console.warn('[images] exact colours failed:', error?.message || error);
    });
    return exact ? { ...image, b64: exact.toString('base64'), mime: 'image/png' } : image;
  }));
  return { ...result, images };
}

module.exports = { inExactColours, withExactColours, SAY_COLOURS, paletteOf, inWords, measured, coloursOf, coloursNote, takeColours, check, nameOf };
