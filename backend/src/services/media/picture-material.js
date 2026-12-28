'use strict';

/**
 * One picture made with several: which one changes, and what each of the others gives.
 *
 * «ponle a la segunda el sombrero de la primera», «fusiona estas 20»: the words
 * and the pictures say it together, so whoever words the change says it too, in
 * lines of their own with the number of each picture (picture-instruction.js).
 * An image model gets what it needs and nothing else: the one that changes,
 * whole, and of each of the others the part that is taken, close up. When they
 * are more than it takes at once, the last ones share a sheet.
 */

const sharp = require('sharp');
const { asSent } = require('./image-source');
const { shapeOf } = require('./picture-file');
const { placeTogether } = require('./picture-sheet');

const LARGE_SIDE = 1536; // of what is taken, when there is little
const SMALL_SIDE = 1024;
const LEAST_SIDE = 512; // a small part is enlarged: a model barely looks at a tiny picture
const FEW = 4;
const ON_A_SHEET = 4; // more only when they do not fit otherwise
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWX';
const AROUND = 0.08; // of a part, on each side
const AS_IT_IS = new Set(['image/png', 'image/jpeg', 'image/webp']);

/** How whoever sees them says it. `sure`: the number of the one that changes, when the person already pointed at it. */
const severalPictures = ({ sure = null } = {}) => `They sent several pictures, each after its number. Before the instruction, say where each thing comes from, one line for each:
BASE 2 for the picture that changes and keeps its framing and its people. BASE NEW when none of them does, because a new picture is made with what they have («fusiónalas», «una sola foto con todos», «un afiche con estas fotos»): then add the line CANVAS 1536x1024 with the size that suits it.${sure ? ` Here it is BASE ${sure}: the person chose it.` : ''}
USE 5 x,y,w,h: the straw hat, for what another picture gives, in a few words, with the box around it in percent of that picture from its top left corner, loose enough to have all of it. The most important first, one line for each thing. Without a box when the whole picture is used. A picture that gives nothing has no line, and no picture that the person wants in it is left out.
In the instruction name each thing with the number of its picture in brackets, «the straw hat of [5]», and say where it goes and how large it is there. It can be as long as it takes to place everything. People stay who they are: the face, hair, skin, build and age of each one exactly as in their picture, once each. In a photo everything has the light, the scale, the perspective and the shadows of one single shot.
When the person wants several results and each is a change of one picture, each piece of the SET starts with the number of its picture in brackets, followed, when only a part of that one changes, by ONLY, its box and THING, or TEXT when nothing but letters changes in it: «2. Con gorro | [4] ONLY 38,2,20,15 THING The same cat, now with…».`;

/**
 * The boxes that a line of numbers says, in percent. Some models count up to a thousand or up to one, or say the opposite corner.
 * «10,80,30,6 TEXT»: what changes in it is something written; `isThing` is only there when it was said.
 */
function readBoxes(line) {
  const said = line.split('|');
  const groups = said.map((group) => (group.match(/\d+(?:\.\d+)?/g) || []).map(Number));
  const lists = groups.every((group) => group.length === 4) ? groups : [];
  const all = groups.flat();
  if (!lists.length && all.length % 4 === 0) for (let i = 0; i < all.length; i += 4) lists.push(all.slice(i, i + 4));
  const largest = Math.max(...lists.flat());
  const scale = largest > 100 ? 10 : largest <= 1 ? 0.01 : 1;
  return lists.map((list, index) => {
    const [what] = (lists === groups && said[index].match(/\b(?:TEXT|THING)\b/)) || [];
    let [x, y, width, height] = list.map((value) => value / scale);
    if ((x + width > 102 || y + height > 102) && width > x && height > y) [width, height] = [width - x, height - y];
    [x, y] = [Math.min(100, x), Math.min(100, y)];
    return { x, y, width: Math.min(width, 100 - x), height: Math.min(height, 100 - y), ...(what && { isThing: what === 'THING' }) };
  }).filter(({ width, height }) => width >= 0.5 && height >= 0.5);
}

const BASE_RE = /^\W*BASE\b\W*(NEW|\d{1,2})\b.*$/m;
const USE_RE = /^\W*USE\b\W*(\d{1,2})\b(.*)$/gm;
const plainly = (text) => text.replace(/[*_`#«»"“”[\]]/g, '').replace(/\s+/g, ' ').replace(/^[\s:.,–—-]+|[\s:.,;–—-]+$/g, '');

/** «USE 5 10,5,40,60: the straw hat». What it says of the place ends at the colon, or where the words start. */
function readUse(number, rest) {
  const colon = rest.indexOf(':');
  const words = rest.search(/\p{L}{2}/u);
  const at = colon >= 0 && (words < 0 || colon < words || /\d/.test(rest.slice(0, colon))) ? colon : words < 0 ? rest.length : words;
  const what = plainly(rest.slice(at)).slice(0, 160);
  const boxes = readBoxes(rest.slice(0, at)).filter(({ width, height }) => width * height < 9000);
  return (boxes.length ? boxes : [null]).map((box) => ({ picture: Number(number), box, what }));
}

/**
 * Which picture changes and what the others give, in the lines of the reply of a model.
 * @returns {{ base: number|'new'|null, uses: Array<{ picture: number, box: Box|null, what: string }>, text: string }}
 */
function takeMaterial(reply, count) {
  const there = (number) => number >= 1 && number <= count;
  const [, word] = BASE_RE.exec(reply) || [];
  const uses = [...reply.matchAll(USE_RE)].flatMap(([, number, rest]) => (there(Number(number)) ? readUse(number, rest) : []));
  return {
    base: word === 'NEW' ? 'new' : there(Number(word)) ? Number(word) : null,
    uses,
    text: reply.replace(BASE_RE, ' ').replace(USE_RE, ' '),
  };
}

const NUMBERED_RE = /(?:\b(?:picture|image|photo)s?\s+)?\[\s*(\d{1,2})\s*\]/gi;
// Without brackets, only where it can be nothing else.
const NAMED_RE = /\b(?:picture|image|photo)\s+(\d{1,2})\b(?!\s+(?:people|persons?|times|pictures|images|photos))/gi;
const markOf = (text) => (text.search(NUMBERED_RE) < 0 ? NAMED_RE : NUMBERED_RE);
/** The numbers of the pictures that a text speaks of. */
const numbersIn = (text) => [...new Set([...text.matchAll(markOf(text))].map(([, number]) => Number(number)))];

/**
 * What goes with a result: what was said to go in it, and whatever it names besides.
 * @param {{ base: number|'new', uses: Use[] }} given
 * @param {string} text  the instruction, or the piece of a set
 * @param {{ piece?: boolean }} [of]  a piece of a set takes what it names, and all of it when it names nothing
 */
function usesOf({ base, uses }, text, count, { piece = false } = {}) {
  const named = numbersIn(text).filter((number) => number !== base && number >= 1 && number <= count);
  const said = uses.filter(({ picture }) => picture !== base && (!piece || !named.length || named.includes(picture)));
  const others = named.filter((number) => !said.some(({ picture }) => picture === number)).map((picture) => ({ picture, box: null, what: '' }));
  return [...said, ...others];
}

/** What is taken of a picture, close up. A small one that goes whole is sent as it is. */
async function takeFrom({ buffer, mimeType = 'image/png' }, box, side) {
  const shape = await shapeOf(buffer);
  if (!shape) return { buffer, mimeType };
  const { width, height } = shape;
  if (!box && Math.max(width, height) <= side && AS_IT_IS.has(mimeType)) return { buffer, mimeType };
  const ends = (from, long, size) => {
    const around = Math.max(long * AROUND, 1);
    const [start, end] = [from - around, from + long + around].map((value) => Math.min(size, Math.max(0, Math.round((value * size) / 100))));
    return [start, Math.max(1, end - start)];
  };
  const [left, wide] = box ? ends(box.x, box.width, width) : [0, width];
  const [top, high] = box ? ends(box.y, box.height, height) : [0, height];
  const longest = Math.max(wide, high);
  const scale = Math.min(side, Math.max(longest, LEAST_SIDE)) / longest;
  const picture = sharp(buffer, { limitInputPixels: 80 * 1024 * 1024 }).rotate()
    .extract({ left: Math.min(left, width - 1), top: Math.min(top, height - 1), width: Math.min(wide, width - left) || 1, height: Math.min(high, height - top) || 1 })
    .resize(Math.max(1, Math.round(wide * scale)), Math.max(1, Math.round(high * scale)), { fit: 'fill', kernel: 'lanczos3' });
  const { hasAlpha } = await sharp(buffer).metadata();
  return hasAlpha
    ? { buffer: await picture.png().toBuffer(), mimeType: 'image/png' }
    : { buffer: await picture.jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer(), mimeType: 'image/jpeg' };
}

/** How many go alone and how many share a sheet, so that there are no more than `room`. */
function shareOut(count, room) {
  if (count <= room) return { alone: count, sheets: [] };
  const sheets = Math.min(room, Math.ceil((count - room) / (ON_A_SHEET - 1)));
  // A sheet takes the place of one: what is on them is what does not fit, and one more for each.
  const shared = count - room + sheets;
  return { alone: count - shared, sheets: Array.from({ length: sheets }, (_, index) => Math.floor((shared + index) / sheets)).reverse() };
}

/**
 * What an image model is given besides the picture that changes, and how it is named there.
 *
 * @param {{ uses: Array<{ picture?: number, source: { buffer: Buffer, mimeType: string }, box?: Box|null, what?: string }>,
 *   base?: number|'new'|null, most: number, worded?: boolean }} material
 *   `most`: how many pictures the model takes at once, with the one that changes. `worded`: somebody who saw them said what each one gives.
 * @returns {Promise<{ images: Array<{ buffer: Buffer, mimeType: string }>, note: string, named: (text: string) => string, given: Array<{ buffer: Buffer, what: string }> }>}
 *   `named`: an instruction with the place that each picture has in what is sent, instead of its number. `given`: each thing, for whoever looks at the result.
 */
async function gather({ uses, base = null, most, worded = false }) {
  const first = base === 'new' ? 0 : 1;
  const { alone, sheets } = shareOut(uses.length, Math.max(1, most - first));
  const side = uses.length <= FEW ? LARGE_SIDE : SMALL_SIDE;
  const given = [];
  // One at a time: twenty photos of a phone, all open at once, do not fit in memory.
  for (const { source, box, what } of uses) given.push({ ...await takeFrom(box ? await asSent(source) : source, box, side), what: what || '' });
  const images = given.slice(0, alone).map(({ buffer, mimeType }) => ({ buffer, mimeType }));
  const places = new Map(first ? [[base, ['image 1']]] : []);
  const place = (index, name) => {
    const { picture } = uses[index];
    if (picture) places.set(picture, [...(places.get(picture) || []), name]);
  };
  const lines = first ? ['Image 1: the picture to change.'] : [];
  const called = ({ what }, { box }) => `${what || 'material for it'}${box ? ', taken out of a larger photo: nothing else of it is used' : ''}`;
  for (let index = 0; index < alone; index += 1) {
    const at = first + index + 1;
    lines.push(`Image ${at}: ${called(given[index], uses[index])}.`);
    place(index, `image ${at}`);
  }
  let next = alone;
  for (const size of sheets) {
    const shared = given.slice(next, next + size);
    const at = first + images.length + 1;
    const sheet = await placeTogether(shared.map(({ buffer }) => buffer), { labels: shared.map((_, index) => LETTERS[index]) });
    images.push({ buffer: await sharp(sheet).resize(2048, 2048, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer(), mimeType: 'image/jpeg' });
    lines.push(`Image ${at}: a sheet with ${size} pictures, each one with its letter under it. ${shared.map((one, index) => `${LETTERS[index]}, ${one.what || 'material for it'}`).join('; ')}. The sheet and its letters are only for you: they are never drawn.`);
    shared.forEach((_, index) => place(next + index, `image ${at} (${LETTERS[index]})`));
    next += size;
  }
  const named = (text) => text.replace(markOf(text), (mark, number) => {
    const where = places.get(Number(number));
    return where ? where.join(' and ') : mark;
  });
  return { images, given, named, note: (worded || sheets.length) && images.length ? ['The images, in the order they are supplied:', ...lines].join('\n') : '' };
}

module.exports = { severalPictures, readBoxes, takeMaterial, numbersIn, usesOf, takeFrom, shareOut, gather };
