'use strict';

/**
 * What the pixels of a finished picture say by themselves, before anybody looks at it:
 * that it is empty, that it has bands where there should be scene, that its transparency
 * is a painted checkerboard, that a change changed nothing.
 *
 * It takes a tenth of a second and no model. None of it is a verdict: a black square may
 * be what they asked for. Whoever looks at the picture is told, and decides.
 */

const sharp = require('sharp');

const SIDE = 256;
const MAX_PIXELS = 80 * 1024 * 1024;
const FLAT = 2; // how much a channel moves around its mean, in levels of 255
const EVEN = 6; // two points that are the same colour
const OTHER = 24; // and two that are not
const LEAST_BAND = 0.03; // of the picture, on each side
const LEAST_NEW = 0.0015; // of the picture; less is the noise of painting it again
const MOVED = 2; // points of the small copy: what a picture moves when it is painted again

const open = (buffer) => sharp(buffer, { limitInputPixels: MAX_PIXELS, failOn: 'none' }).rotate().toColourspace('srgb');

/** A small copy, opaque, as rows of red, green and blue. */
async function smallPixels(buffer, size = {}) {
  const { data, info } = await open(buffer).flatten({ background: '#ffffff' })
    .resize(size.width || SIDE, size.height || SIDE, { fit: size.width ? 'fill' : 'inside', withoutEnlargement: !size.width }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const far = (data, i, j) => Math.max(Math.abs(data[i] - data[j]), Math.abs(data[i + 1] - data[j + 1]), Math.abs(data[i + 2] - data[j + 2]));

/**
 * The bands of a film in a television: one colour from side to side at two opposite
 * edges, and between them a scene that reaches the other two. The margins of a poster
 * are not that: they go all around it, or have the background of the rest.
 * @returns {{ where: string, share: number }|null}
 */
function bandsOf({ data, width, height }, across = false) {
  const [long, wide] = across ? [width, height] : [height, width];
  const at = (line, along) => 3 * (across ? along * width + line : line * width + along);
  const plain = (line, like) => { for (let along = 0; along < wide; along += 1) if (far(data, at(line, along), like) > EVEN) return false; return true; };
  const reach = (from, step) => { let lines = 0; while (lines < long / 2 && plain(from + lines * step, at(from, 0))) lines += 1; return lines; };
  const [first, last] = [reach(0, 1), reach(long - 1, -1)];
  if (Math.min(first, last) < Math.max(2, long * LEAST_BAND) || Math.max(first, last) > 2 * Math.min(first, last) || first + last >= long * 0.8) return null;
  if (far(data, at(0, 0), at(long - 1, 0)) > EVEN) return null;
  // It goes down both sides too: a frame, however thin.
  const isSide = (along) => { for (let line = 0; line < long; line += 1) if (far(data, at(line, along), at(0, 0)) > EVEN) return false; return true; };
  if (isSide(0) && isSide(wide - 1)) return null;
  // One line further in, for the edge that shrinking the picture mixes.
  const fills = (line) => { let other = 0; for (let along = 0; along < wide; along += 1) if (far(data, at(line, along), at(0, 0)) > OTHER) other += 1; return other > wide * 0.9; };
  const inside = [first + 1, first + 2, long - last - 2, long - last - 3].filter((line) => line > first && line < long - last);
  if (!inside.length || !inside.every(fills)) return null;
  return { where: across ? 'at the left and the right' : 'at the top and the bottom', share: (first + last) / long };
}

/** Whether a line of light and dark takes turns evenly, and how long each turn is. */
function turnsIn(levels) {
  const inOrder = [...levels].sort((a, b) => a - b);
  const [low, high] = [0.05, 0.95].map((part) => inOrder[Math.floor(inOrder.length * part)]);
  if (high - low < 8 || high - low > 90) return null; // a chessboard has more contrast than a sign of «nothing here»
  const middle = (low + high) / 2;
  // The edge of a square is a point or two that are in between.
  if (levels.filter((level) => Math.min(level - low, high - level) > (high - low) * 0.3 + 3).length > levels.length * 0.2) return null;
  const runs = [];
  for (let i = 0, from = 0; i <= levels.length; i += 1) {
    if (i === levels.length || (i > 0 && (levels[i] > middle) !== (levels[i - 1] > middle))) { runs.push(i - from); from = i; }
  }
  const whole = runs.slice(1, -1).sort((a, b) => a - b); // the ends may be cut
  if (whole.length < 6) return null;
  const usual = whole[whole.length >> 1];
  return usual >= 4 && whole.filter((run) => Math.abs(run - usual) <= Math.max(1, usual * 0.2)).length >= whole.length * 0.85 ? usual : null;
}

/** The grey and white squares with which programs show that there is nothing, painted as if they were the background. */
async function paintedSquares(buffer) {
  const { data, info: { width, height } } = await open(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const long = Math.min(384, width, height);
  if (long < 64) return false;
  const line = (left, top, stepX, stepY) => {
    const levels = [];
    for (let i = 0; i < long; i += 1) {
      const p = 3 * ((top + i * stepY) * width + left + i * stepX);
      if (Math.max(data[p], data[p + 1], data[p + 2]) - Math.min(data[p], data[p + 1], data[p + 2]) > 14) return null; // it has colour
      levels.push(data[p + 1]);
    }
    return turnsIn(levels);
  };
  const margin = 3;
  // From two corners, along both edges: the subject is seldom in all of them.
  const corners = [[0, 0], [width - long, height - 1 - margin]];
  return corners.some(([left, top]) => {
    const along = line(left, top ? top : margin, 1, 0);
    const down = line(left ? width - 1 - margin : margin, top ? height - long : 0, 0, 1);
    return Boolean(along && down && Math.abs(along - down) <= Math.max(1, along * 0.2));
  });
}

/**
 * How much of a picture is new, from 0 to 1. A model gives back a picture a little moved
 * and with another light: what is somewhere near in the other one is not new.
 */
async function newShare(original, result) {
  const seen = await smallPixels(result);
  const before = await smallPixels(original, seen);
  const { width, height } = seen;
  const isNear = (a, i, b, x, y) => {
    for (let v = Math.max(0, y - MOVED); v <= Math.min(height - 1, y + MOVED); v += 1) {
      for (let u = Math.max(0, x - MOVED); u <= Math.min(width - 1, x + MOVED); u += 1) {
        const j = 3 * (v * width + u);
        if (Math.abs(a[i] - b[j]) <= OTHER && Math.abs(a[i + 1] - b[j + 1]) <= OTHER && Math.abs(a[i + 2] - b[j + 2]) <= OTHER) return true;
      }
    }
    return false;
  };
  let changed = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = 3 * (y * width + x);
      // Something that came, or something that is gone.
      if (!isNear(seen.data, i, before.data, x, y) || !isNear(before.data, i, seen.data, x, y)) changed += 1;
    }
  }
  return changed / (width * height);
}

/**
 * @param {Buffer} result
 * @param {{ original?: Buffer|null, had?: Buffer|null, cutOut?: boolean }} [made]  `original`: the picture that it was made from, when all of it had
 *   to change; `had`, also when only a part of it did. `cutOut`: what is behind it is one flat colour that is taken off
 * @returns {Promise<{ blank: boolean, facts: string[] }>}
 *   `facts`: what was measured, in words for whoever looks at it. `blank`: there is nothing in it.
 */
async function measurePicture(result, { original = null, had = null, cutOut = false } = {}) {
  const [{ channels }, small] = await Promise.all([open(result).removeAlpha().stats(), smallPixels(result)]);
  // No image model paints one so small that its copy is not smaller.
  if (channels.every(({ stdev }) => stdev < FLAT)) return { blank: Math.max(small.width, small.height) === SIDE, facts: ['the whole picture is one flat colour'] };
  const found = cutOut ? [] : [false, true].map((across) => ({ across, bands: bandsOf(small, across) })).filter(({ bands }) => bands);
  // The frame of a film that they sent has its own.
  const before = had && found.length ? await smallPixels(had) : null;
  const { bands } = found.find(({ across }) => !before || !bandsOf(before, across)) || {};
  const [squares, isNew] = await Promise.all([!cutOut && paintedSquares(result), original && newShare(original, result)]);
  return {
    blank: false,
    facts: [
      bands && `there are plain bands ${bands.where}, ${Math.round(bands.share * 100)} % of it, as if the scene did not fill the canvas`,
      squares && 'the background is a painted checkerboard of grey and white squares, the kind that stands for transparency, and it is not transparent',
      original && isNew < LEAST_NEW && 'at a glance nothing in the second image is new: it is the first one painted again, unless it is only a little light or colour, or something very small',
    ].filter(Boolean),
  };
}

module.exports = { measurePicture, paintedSquares, newShare, bandsOf, smallPixels };
