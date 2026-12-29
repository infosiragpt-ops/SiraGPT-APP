'use strict';

/**
 * Puts what was repainted back on the original picture, away from the thread
 * that answers people (services/media/exact-edit.js).
 *
 * An image model that is asked for one change paints the whole picture again: a
 * face, a text or a texture that nobody mentioned comes back a little different,
 * a little moved and softer. Here the new picture is laid exactly over the
 * original, what really changed is found, and only that is taken from it.
 *
 * Laying one over the other by what did not change, forgiving a shift of a few
 * pixels, reading the light around the change and letting it grow only from its
 * own zone come from ComfyUI-jvXimage-editor (MIT, © 2026 javawock7618;
 * THIRD_PARTY_NOTICES.md).
 */

const { parentPort, workerData, isMainThread } = require('node:worker_threads');

const SIDE = 1024; // the size where the change is looked for
const REGISTER_SIDE = 512;
const FIND_SIDE = 200;
const TONE_SIDE = 128;
const SOFTNESS = 2.2; // of the edge between both pictures, at SIDE
const FAINT = 1 / 255;
const STRIP = 256; // rows put together at a time, so that the photo of a phone fits in memory
const WEIGHTS = [0.6, 0.5, 0.4]; // of the light, of the red and of the blue in a difference
const SLACK = 3; // the shift that is forgiven, at SIDE
const BURNT = 252;

let cv;

/** Runs `work` and frees every matrix that it makes with `keep`. */
function tidy(work) {
  const made = [];
  try { return work((mat) => { made.push(mat); return mat; }); } finally { for (const mat of made) if (!mat.isDeleted()) mat.delete(); }
}

function matOf(keep, { width, height, data }, type) {
  const mat = keep(new cv.Mat(height, width, type));
  (type === cv.CV_32FC1 ? mat.data32F : mat.data).set(data);
  return mat;
}

/** What an operation of OpenCV makes of a plane of numbers. */
const plane = (data, size, work) => tidy((keep) => {
  const out = keep(new cv.Mat());
  work(matOf(keep, { ...size, data }, cv.CV_32FC1), out, keep);
  return Float32Array.from(out.data32F);
});
const blur = (data, size, sigma) => plane(data, size, (from, to) => cv.GaussianBlur(from, to, new cv.Size(0, 0), sigma, sigma, cv.BORDER_REPLICATE));
const resize = (data, size, to, how) => plane(data, size, (from, out) => cv.resize(from, out, new cv.Size(to.width, to.height), 0, 0, how));
const square = (keep, radius) => keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(2 * radius + 1, 2 * radius + 1)));
const row = (keep, radius) => keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(2 * radius + 1, 1)));
const disc = (keep, radius) => keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(2 * radius + 1, 2 * radius + 1)));

/** The size where a picture is compared. */
function sizeAt({ width, height }) {
  const scale = Math.min(1, SIDE / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

function shrink(picture, to) {
  const { data, width, height } = picture;
  if (width === to.width && height === to.height) return picture;
  return tidy((keep) => {
    const small = keep(new cv.Mat());
    cv.resize(matOf(keep, { data, width, height }, cv.CV_8UC3), small, new cv.Size(to.width, to.height), 0, 0, cv.INTER_AREA);
    return { width: to.width, height: to.height, data: Uint8Array.from(small.data) };
  });
}

// ── Masks: a byte for each point, zero outside ──────────────────────────────

/** Grows (radius > 0) or shrinks (radius < 0) a mask. By much, only as a square: a large disc takes a minute. */
function spread(mask, size, radius, shape = disc) {
  return tidy((keep) => {
    const out = keep(new cv.Mat());
    (radius > 0 ? cv.dilate : cv.erode)(matOf(keep, { ...size, data: mask }, cv.CV_8UC1), out, shape(keep, Math.abs(radius)), new cv.Point(-1, -1), 1, cv.BORDER_REPLICATE, cv.morphologyDefaultBorderValue());
    return Uint8Array.from(out.data);
  });
}
const closed = (mask, size, radius, shape = disc) => spread(spread(mask, size, radius, shape), size, -radius, shape);
const opposite = (mask) => mask.map((v) => (v ? 0 : 255));
const count = (mask) => { let on = 0; for (let i = 0; i < mask.length; i += 1) if (mask[i]) on += 1; return on; };

/** Boxes in percent, as a mask. */
function boxesMask(boxes, { width, height }, grow = 0) {
  const mask = new Uint8Array(width * height);
  for (const box of boxes) {
    const left = Math.max(0, Math.floor((box.x * width) / 100) - grow);
    const right = Math.min(width, Math.ceil(((box.x + box.width) * width) / 100) + grow);
    const top = Math.max(0, Math.floor((box.y * height) / 100) - grow);
    const bottom = Math.min(height, Math.ceil(((box.y + box.height) * height) / 100) + grow);
    for (let y = top; y < bottom; y += 1) mask.fill(255, y * width + left, y * width + right);
  }
  return mask;
}

/** The separate pieces of a mask, and which one each point belongs to. */
function pieces(mask, { width, height }) {
  return tidy((keep) => {
    const [labels, stats, centres] = [keep(new cv.Mat()), keep(new cv.Mat()), keep(new cv.Mat())];
    const total = cv.connectedComponentsWithStats(matOf(keep, { data: mask, width, height }, cv.CV_8UC1), labels, stats, centres, 8, cv.CV_32S);
    const found = Array.from({ length: total - 1 }, (_, i) => {
      const [left, top, w, h, area] = [0, 1, 2, 3, 4].map((column) => stats.intAt(i + 1, column));
      return { id: i + 1, area, top, bottom: top + h, left, right: left + w, inside: left > 0 && top > 0 && left + w < width && top + h < height };
    });
    return { found, labels: Int32Array.from(labels.data32S) };
  });
}

/** Only the pieces that `wanted` accepts. */
function select(mask, size, wanted) {
  const { found, labels } = pieces(mask, size);
  const ids = new Set(found.filter((piece) => wanted(piece, labels)).map(({ id }) => id));
  return ids.size === found.length ? mask : mask.map((v, i) => (v && ids.has(labels[i]) ? 255 : 0));
}

/** The pieces that touch `seeds`. */
function reached(mask, seeds, size) {
  const { labels } = pieces(mask, size);
  const touched = new Set();
  for (let i = 0; i < mask.length; i += 1) if (seeds[i] && labels[i]) touched.add(labels[i]);
  return mask.map((v, i) => (v && touched.has(labels[i]) ? 255 : 0));
}

/** Closes the holes that `closes` accepts. What reaches the edge of the picture is not a hole. */
function fillHoles(mask, size, closes) {
  const holes = select(opposite(mask), size, (hole, labels) => hole.inside && closes(hole, labels));
  return mask.map((v, i) => (v || holes[i] ? 255 : 0));
}

/** The level that a part of the points of `among` does not pass. */
function percentile(values, among, part) {
  const levels = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < values.length; i += 1) if (among[i]) { levels[Math.min(255, Math.max(0, Math.round(values[i])))] += 1; total += 1; }
  let seen = 0;
  for (let level = 0; level < 256; level += 1) { seen += levels[level]; if (seen >= total * part) return level; }
  return 255;
}
const between = (least, value, most) => Math.min(most, Math.max(least, value));

// ── One picture over the other ──────────────────────────────────────────────

/**
 * Where each point of the original is in the repainted one, as a 2×3 matrix. It
 * is measured only in `among`: what was asked for would pull it. `from`: where
 * to start looking. A repaint may be a little larger or moved; `far`, by much.
 */
function register(original, painted, among, from = null, far = false) {
  const scale = Math.min(1, REGISTER_SIDE / Math.max(original.width, original.height));
  const shape = new cv.Size(Math.max(32, Math.round(original.width * scale)), Math.max(32, Math.round(original.height * scale)));
  const [fx, fy] = [shape.width / original.width, shape.height / original.height];
  return tidy((keep) => {
    const small = (picture) => {
      const [grey, out] = [keep(new cv.Mat()), keep(new cv.Mat())];
      cv.cvtColor(matOf(keep, picture, cv.CV_8UC3), grey, cv.COLOR_RGB2GRAY);
      cv.resize(grey, out, shape, 0, 0, cv.INTER_AREA);
      return out;
    };
    const [still, moved, mask, lying] = [small(original), small(painted), keep(new cv.Mat()), keep(new cv.Mat())];
    cv.resize(matOf(keep, { ...original, data: among }, cv.CV_8UC1), mask, shape, 0, 0, cv.INTER_NEAREST);
    // Only the details say where something is: in another light, a sky or a gradient seems to be a little further on.
    const detailsOf = (grey) => {
      const [all, wide, details] = [keep(new cv.Mat()), keep(new cv.Mat()), keep(new cv.Mat())];
      grey.convertTo(all, cv.CV_32FC1);
      // Moving a picture by part of a point takes its noise away too: it would seem to lie better there.
      cv.GaussianBlur(all, all, new cv.Size(0, 0), 1.5, 1.5, cv.BORDER_REPLICATE);
      cv.GaussianBlur(all, wide, new cv.Size(0, 0), 6, 6, cv.BORDER_REPLICATE);
      cv.subtract(all, wide, details);
      return details;
    };
    const [stillDetails, movedDetails] = [detailsOf(still), detailsOf(moved)];
    const error = (matrix) => {
      cv.warpAffine(movedDetails, lying, matrix, shape, cv.INTER_LINEAR | cv.WARP_INVERSE_MAP, cv.BORDER_REPLICATE, new cv.Scalar());
      const [a, b, m] = [stillDetails.data32F, lying.data32F, mask.data];
      let sum = 0; let points = 0;
      for (let i = 0; i < m.length; i += 1) if (m[i]) { sum += Math.abs(a[i] - b[i]); points += 1; }
      return points ? sum / points : Infinity;
    };
    const start = from ? [from[0], (from[1] * fx) / fy, from[2] * fx, (from[3] * fy) / fx, from[4], from[5] * fy] : [1, 0, 0, 0, 1, 0];
    let best = keep(cv.matFromArray(2, 3, cv.CV_32FC1, start));
    let least = error(best);
    const furthest = Math.max(shape.width, shape.height) * (far ? 0.6 : 0.15);
    const [smallest, largest] = far ? [0.5, 2] : [0.8, 1.25];
    for (const motion of [cv.MOTION_TRANSLATION, cv.MOTION_AFFINE]) {
      const matrix = keep(cv.matFromArray(2, 3, cv.CV_32FC1, [...best.data32F]));
      try {
        cv.findTransformECC(still, moved, matrix, motion, new cv.TermCriteria(cv.TermCriteria_EPS | cv.TermCriteria_COUNT, 80, 1e-4), mask, 5);
      } catch { continue; } // it did not converge: what there was stays
      // A model may paint everything a little larger or moved, never squeezed: that is what is read on something flat.
      const [a, b, x, c, d, y] = matrix.data32F;
      const sane = [a, d].every((v) => v > smallest && v < largest) && Math.abs(a - d) < 0.04 && Math.max(Math.abs(b), Math.abs(c)) < 0.04 && Math.max(Math.abs(x), Math.abs(y)) <= furthest;
      const left = sane ? error(matrix) : Infinity;
      if (left < least * 0.97 - 0.02) { best = matrix; least = left; }
    }
    const [a, b, x, c, d, y] = best.data32F;
    return [a, (b * fy) / fx, x / fx, (c * fx) / fy, d, y / fy];
  });
}

/**
 * Where a picture that gained sides was painted, as a 2×3 matrix: larger, smaller
 * or in another place, to make room for the rest. Null when it is not seen there.
 */
function find(original, painted, kept) {
  const box = boundsOf(kept, original);
  const scale = FIND_SIDE / Math.max(original.width, original.height);
  const size = { width: Math.round(original.width * scale), height: Math.round(original.height * scale) };
  return tidy((keep) => {
    const grey = (picture) => {
      const [flat, out] = [keep(new cv.Mat()), keep(new cv.Mat())];
      cv.cvtColor(matOf(keep, shrink(picture, size), cv.CV_8UC3), flat, cv.COLOR_RGB2GRAY);
      cv.GaussianBlur(flat, out, new cv.Size(0, 0), 1, 1, cv.BORDER_REPLICATE);
      return out;
    };
    const [still, seen] = [grey(original), grey(painted)];
    // Its middle: painted larger, its edges are out of the picture.
    const [w, h] = [Math.round((box.width * size.width * 0.6) / 100), Math.round((box.height * size.height * 0.6) / 100)];
    if (Math.min(w, h) < 12) return null;
    const [left, top] = [Math.round(((box.x + box.width * 0.2) * size.width) / 100), Math.round(((box.y + box.height * 0.2) * size.height) / 100)];
    const middle = keep(still.roi(new cv.Rect(left, top, Math.min(w, size.width - left), Math.min(h, size.height - top))));
    let best = { score: 0.6 };
    for (let zoom = 0.6; zoom <= 1.62; zoom *= 1.05) {
      const to = new cv.Size(Math.round(middle.cols * zoom), Math.round(middle.rows * zoom));
      if (to.width >= size.width || to.height >= size.height) break;
      const [part, scores] = [keep(new cv.Mat()), keep(new cv.Mat())];
      cv.resize(middle, part, to, 0, 0, cv.INTER_AREA);
      cv.matchTemplate(seen, part, scores, cv.TM_CCOEFF_NORMED);
      const { maxVal: score, maxLoc: { x, y } } = cv.minMaxLoc(scores);
      if (score > best.score) best = { score, matrix: [zoom, 0, x - zoom * left, 0, zoom, y - zoom * top] };
    }
    return best.matrix?.map((v, i) => (i === 2 ? (v * original.width) / size.width : i === 5 ? (v * original.height) / size.height : v)) || null;
  });
}

/** The repainted picture in the frame of the original. */
const lay = (painted, matrix, { width, height }) => tidy((keep) => {
  const out = keep(new cv.Mat());
  cv.warpAffine(matOf(keep, painted, cv.CV_8UC3), out, keep(cv.matFromArray(2, 3, cv.CV_64FC1, matrix)), new cv.Size(width, height), cv.INTER_CUBIC | cv.WARP_INVERSE_MAP, cv.BORDER_REPLICATE, new cv.Scalar());
  return { width, height, data: Uint8Array.from(out.data) };
});

/**
 * The light of the original over the one of the repaint: a gain and a shift for
 * each channel, read in what is the same in both (the points that agree most).
 */
function lightBetween(original, painted, among) {
  const picked = [];
  const step = Math.max(1, Math.floor(count(among) / 20_000));
  for (let i = 0, seen = 0; i < among.length; i += 1) if (among[i] && (seen += 1) % step === 0) picked.push(3 * i);
  const gain = [1, 1, 1];
  const shift = [0, 1, 2].map((k) => median(picked.map((at) => original.data[at + k] - painted.data[at + k])));
  for (let round = 0; round < 8; round += 1) {
    const off = picked.map((at) => [0, 1, 2].reduce((sum, k) => sum + Math.abs(original.data[at + k] - gain[k] * painted.data[at + k] - shift[k]), 0));
    const most = Math.max(18, median(off) * 1.3);
    const agree = picked.filter((_, i) => off[i] <= most);
    if (agree.length < 200) break;
    for (let k = 0; k < 3; k += 1) {
      // What is burnt or black in one of them says nothing about the light.
      const clear = agree.filter((at) => [original, painted].every(({ data }) => data[at + k] > 4 && data[at + k] < 251));
      if (clear.length >= 100) [gain[k], shift[k]] = line(clear.map((at) => painted.data[at + k]), clear.map((at) => original.data[at + k]));
    }
  }
  return { gain, shift };
}
const median = (values) => (values.length ? values.slice().sort((a, b) => a - b)[values.length >> 1] : 0);
/**
 * y ≈ g·x + o. Both vary by themselves from point to point, so the gain is how much one varies for the other. What
 * barely has contrast says little of it.
 */
function line(x, y) {
  const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;
  const [mx, my] = [mean(x), mean(y)];
  const varies = (list, middle) => list.reduce((sum, v) => sum + (v - middle) ** 2, 0) / list.length;
  const [vx, vy] = [varies(x, mx), varies(y, my)];
  const g = between(0.6, Math.sqrt((vy + 300) / (vx + 300)), 1.6);
  return [g, my - g * mx];
}
const under = ({ data, ...size }, { gain, shift }) => ({ ...size, data: data.map((v, i) => between(0, Math.round(gain[i % 3] * v + shift[i % 3]), 255)) });

/**
 * How much lighter or redder the original is, by channel and place: read where
 * both are the same and carried from there, up to `most` levels.
 * @param {boolean} afar  whether what is far from there takes it too
 */
function toneBetween(original, painted, among, { most = 16, afar = true } = {}) {
  const n = among.length;
  const scale = Math.min(1, TONE_SIDE / Math.max(original.width, original.height));
  const small = { width: Math.max(8, Math.round(original.width * scale)), height: Math.max(8, Math.round(original.height * scale)) };
  const wide = Math.max(2, Math.min(small.width, small.height) * 0.11);
  const near = wide * 0.35;
  const weight = resize(Float32Array.from(among, (v) => (v ? 1 : 0)), original, small, cv.INTER_AREA);
  const [far, close] = [blur(weight, small, wide), blur(weight, small, near)];
  return [0, 1, 2].map((channel) => {
    const off = new Float32Array(n);
    for (let i = 0; i < n; i += 1) if (among[i]) off[i] = between(-most - 2, original.data[3 * i + channel] - painted.data[3 * i + channel], most + 2);
    const read = resize(off, original, small, cv.INTER_AREA);
    const [wideOff, nearOff] = [blur(read, small, wide), blur(read, small, near)];
    const field = read.map((_, i) => {
      const trust = Math.min(1, close[i] / 0.14);
      const around = afar && far[i] > 1e-4 ? wideOff[i] / far[i] : 0;
      return between(-most, (nearOff[i] / (close[i] + 1e-6)) * trust + around * (1 - trust), most);
    });
    return resize(field, small, original, cv.INTER_LINEAR);
  });
}

/**
 * Light and colour apart, each one sharp and blurred: between the white of an eye
 * and its pupil there is every light, but no green.
 */
function planesOf({ data, width, height }, tone = null) {
  const n = width * height;
  const apart = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const [light, red, blue] = apart;
  for (let i = 0, k = 0; i < n; i += 1, k += 3) {
    const r = data[k] + (tone ? tone[0][i] : 0);
    const b = data[k + 2] + (tone ? tone[2][i] : 0);
    light[i] = 0.299 * r + 0.587 * (data[k + 1] + (tone ? tone[1][i] : 0)) + 0.114 * b;
    red[i] = r - light[i];
    blue[i] = b - light[i];
  }
  return apart.map((values) => {
    const sharp = blur(values, { width, height }, 1.2);
    return { sharp, wide: blur(sharp, { width, height }, 5) };
  });
}

/** The original, read once: its planes and, around each point, the least and the most that there is. */
const readingOf = (original) => planesOf(original).map((values) => ({
  ...values,
  most: plane(values.sharp, original, (from, to, keep) => cv.dilate(from, to, disc(keep, SLACK))),
  least: plane(values.sharp, original, (from, to, keep) => cv.erode(from, to, disc(keep, SLACK))),
}));

/**
 * Three readings of how different both are at each point. `loose` forgives a
 * shift of a few pixels, so only what is really new stands out; `soft` sees the
 * slight changes that cover a surface; `plain`, the smallest ones.
 */
function difference(reading, painted, tone) {
  const n = painted.width * painted.height;
  const [plain, loose, soft] = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  planesOf(painted, tone).forEach(({ sharp, wide }, k) => {
    const before = reading[k];
    const weight = WEIGHTS[k];
    for (let i = 0; i < n; i += 1) {
      const v = sharp[i];
      plain[i] += weight * Math.abs(before.sharp[i] - v);
      soft[i] += weight * Math.abs(before.wide[i] - wide[i]);
      loose[i] += weight * Math.max(0, v - before.most[i], before.least[i] - v);
    }
  });
  return { plain, soft, loose: blur(loose, painted, 1) };
}

// ── What changed, and who stays ─────────────────────────────────────────────

const TALL = 10; // percent of the picture: a box that is higher has its line in it, although it was said a little too high or too low
const ROOM = 4; // percent too: how much higher than its line a box may be
const FEW = 6; // points, at SIDE: with no more than these, a line did not change
/** Whether a piece is as high as a line that a box would be about, and not what the box is only a part of. */
const isLineFor = (box, { top, bottom }, size) => bottom - top <= (1.6 * box.height * size.height) / 100;
/**
 * The piece that a box is about, by its number: the one in it with most of what is new or, without any, the one in its middle. With nothing
 * new in it, it was said too high or too low, and is about the line beside it, that it has a part of. What changed beside a line that did
 * change is a slip of whoever painted, unless this one is far lower: small print under a title always comes a little different.
 * @param {{ seeds: Uint8Array, fresh: Uint8Array, isFaint: boolean }|null} [changed]  what is new, and what plainly is and did not only move.
 *   `isFaint`: nothing stands out in the boxes, and `seeds` is what came a little different
 */
function aboutIn(box, { found, labels }, size, changed = null) {
  const [middle, half] = [box.y + box.height / 2, Math.max(box.height, 1) / 2];
  /** The piece with most of a map up to a distance from the middle of the box, where what is nearer counts more. Its number is 0 when there is none. */
  const most = (map, far, isWanted = () => true) => {
    const has = new Float64Array(found.length + 1);
    boxesMask([{ ...box, y: middle - far, height: 2 * far }], size).forEach((v, i) => {
      if (v && labels[i] && (!map || map[i])) has[labels[i]] += Math.max(0, 1 - Math.abs(((Math.floor(i / size.width) + 0.5) * 100) / size.height - middle) / far);
    });
    const id = has.reduce((best, v, one) => (v > has[best] && isWanted(found[one - 1]) ? one : best), 0);
    return { id, much: has[id] };
  };
  const inMiddle = most(null, half).id;
  if (!changed) return inMiddle;
  const inIt = most(changed.fresh, half);
  const own = inIt.id || inMiddle;
  if (inIt.id && box.height > TALL) return own;
  const [from, to] = [box.y - 2, box.y + box.height + 2].map((y) => (y * size.height) / 100);
  const beside = most(changed.fresh, 3 * half, (piece) => isLineFor(box, piece, size)
    && Math.min(to, piece.bottom) - Math.max(from, piece.top) > (piece.bottom - piece.top) * 0.4);
  if (!beside.id || beside.id === own || !own) return beside.id || own;
  const { top, bottom, area } = found[own - 1];
  if (((bottom - top) * 100) / size.height < (box.height - ROOM) * 0.6) return beside.much > 10 * inIt.much ? beside.id : own;
  const isNew = count(boxesMask([box], size).map((v, i) => (v && changed.seeds[i] && labels[i] && labels[i] !== beside.id ? 255 : 0)));
  if (inIt.id) return isNew > FEW ? own : beside.id;
  // Nothing plainly new in it: it is about this one if its middle is there, with more than what a whole line comes different by.
  const isThere = middle * size.height >= top * 100 && middle * size.height <= bottom * 100;
  return isThere && isNew > (changed.isFaint ? Math.max(FEW, area * 0.01) : FEW) ? own : beside.id;
}

/**
 * A line that is written again, whole: point by point, strokes of the old letters would stay among the new ones. It is whatever is not
 * the same in its zone, without forgiving any shift, with what is between, and it is followed to its end when the zone leaves a part out.
 * What else there is in a loose zone (a face beside the title, the grain of a photo) stays as it was, and so does another line that the
 * zone has only a part of: they would come half old and half new.
 * A box that is about a thing (`isThing`) has no rows: it is whatever changed in it, with what is between.
 * `isBeside`: nothing changed in the boxes, and `seeds` is what did near them. `isFaint`: as in aboutIn.
 * @returns {{ line: Uint8Array, others: Uint8Array, undone: Box[] }}  `undone`: the boxes where something new was left out
 */
function lineIn({ plain, size, only, near, calm, seeds, plainly, isBeside, isFaint }) {
  const { width, height } = size;
  const [reach, margin] = [Math.round(SIDE * 0.03), Math.round(SIDE * 0.02)];
  const moved = blur(plain, size, 3);
  const fresh = spread(spread(plainly, size, -1), size, 1); // what only moved leaves threads, and what was written again is thicker
  const [letters, rest, within, thing] = [0, 1, 2, 3].map(() => new Uint8Array(plain.length));
  for (const box of only) {
    const [zone, around] = [boxesMask([box], size), boxesMask([box], size, margin)];
    /** What stands out of what the repaint moves by itself. */
    const limit = (map, isLow) => {
      const [own, most] = [percentile(map, calm, 0.99) * 1.2 + 2, percentile(map, zone, 0.98)];
      return Math.max(most * 0.1, isLow ? Math.min(own, Math.max(most * 0.3, 12)) : own);
    };
    const changed = (least, into) => { for (let i = 0; i < zone.length; i += 1) if (zone[i] && (seeds[i] || moved[i] > least)) into[i] = 255; };
    if (box.isThing) { changed(limit(moved, false), thing); continue; }
    /** The letters, without what the blur spreads, joined along each line and not with the one below. */
    const lettersOver = (isLow) => {
      const [least, inked] = [limit(moved, isLow), limit(plain, isLow)];
      const ink = Uint8Array.from(plain, (v) => (v > inked ? 255 : 0));
      const joined = (far) => pieces(closed(ink, size, far, row), size);
      const all = joined(reach);
      return { least, joined, all, line: all.found[aboutIn(box, all, size, { seeds, fresh, isFaint }) - 1] };
    };
    // Where there are hard edges everywhere, that is as much as the letters do. A lower limit finds them, unless it joins half of the picture.
    const low = lettersOver(true);
    const { least, joined, all, line } = low.line && low.line.bottom - low.line.top > height / 4 ? lettersOver(false) : low;
    changed(least, within);
    if (isBeside) {
      // Far taller than a line, it is something else that the repaint changed: the title over it.
      const tall = new Set(all.found.filter((piece) => !isLineFor(box, piece, size)).map(({ id }) => id));
      all.labels.forEach((id, i) => { if (tall.has(id)) rest[i] = 255; });
    }
    if (!line) {
      // What changed in it is too faint for its shape to be found: what stands out right beside it is something else.
      const isThere = zone.some((v, i) => v && within[i]);
      const beside = new Set(all.labels.filter((id, i) => isThere && around[i]));
      all.labels.forEach((id, i) => { if (id && beside.has(id)) rest[i] = 255; });
      continue;
    }
    // Words are as far apart as their letters are tall, more or less. What is farther is something else: a face, another column.
    const { found, labels } = joined(between(3, Math.round((line.bottom - line.top) * 0.6), reach));
    const about = aboutIn(box, { found, labels: labels.map((id, i) => (all.labels[i] === line.id ? id : 0)) }, size, { seeds, fresh, isFaint });
    // Its rows are the ones of its letters, wherever the box is, unless it goes on into something taller.
    const its = found[about - 1] || line; // there may be only a gap between words in the box
    const own = isLineFor(box, its, size) ? [{ y: (its.top * 100) / height, height: ((its.bottom - its.top) * 100) / height }] : [];
    const rows = boxesMask([box, ...own].map((one) => ({ ...one, x: 0, width: 100 })), size, margin);
    // How much of each one there is in the zone, also of the whole row that it is a part of, and how much of that row is new.
    const [inside, insideRow, rowOf] = [new Uint32Array(found.length + 1), new Uint32Array(all.found.length + 1), new Uint32Array(found.length + 1)];
    const isNew = new Uint32Array(all.found.length + 1);
    for (let i = 0; i < zone.length; i += 1) {
      if (around[i] || all.labels[i] === line.id) rowOf[labels[i]] = all.labels[i];
      if (zone[i]) { inside[labels[i]] += 1; insideRow[all.labels[i]] += 1; }
      if (fresh[i]) isNew[all.labels[i]] += 1;
    }
    // Only at the edges of the zone, which has more room than what was said, and with nothing new: another line, that only moved.
    const middle = aboutIn(box, all, size);
    const [from, to] = [(box.y * height) / 100 + margin, ((box.y + box.height) * height) / 100 - margin];
    const onlyMoved = ({ id, area, top, bottom }) => id !== middle && (top < from || bottom > to) && isNew[id] <= area * 0.002;
    // An accent, or the tops of some letters: a low piece among the ones of the line, or a short and new one right over them. They go with it.
    const high = its.bottom - its.top;
    const isLine = isLineFor(box, its, size) && high >= (0.35 * box.height * height) / 100 && its.right - its.left >= 2 * high;
    const onTop = new Set(!isLine ? [] : all.found.filter(({ id, top, bottom, left, right }) => id !== line.id && bottom - top <= high / 2 && bottom <= its.top + high / 2
      && (bottom > its.top || (its.top - bottom <= high * 0.35 && right - left <= high * 1.5 && isNew[id] > 0)) && left >= line.left - high && right <= line.right + high).map(({ id }) => id));
    if (onTop.size) all.labels.forEach((id, i) => { if (onTop.has(id)) letters[i] = 255; });
    const otherRows = new Set();
    for (const { id, area, top, bottom } of found) {
      const itsRow = all.found[rowOf[id] - 1];
      if (!itsRow || onTop.has(itsRow.id)) continue;
      const each = (work) => { for (let i = top * width; i < bottom * width; i += 1) if (labels[i] === id) work(i, i % width); };
      // Another row comes whole or not at all, with what is between its letters.
      if (itsRow !== line && (insideRow[itsRow.id] < itsRow.area / 2 || onlyMoved(itsRow))) { otherRows.add(itsRow.id); continue; }
      if (itsRow === line && id !== about && inside[id] < area / 2) { each((i) => { rest[i] = 255; }); continue; }
      // Where it is taller than the zone it goes on into something else, and the line ends where that begins.
      const taller = new Uint8Array(width);
      each((i, x) => { if (!rows[i]) taller[x] = 255; });
      if (!count(taller)) { each((i) => { letters[i] = 255; }); continue; }
      const beside = closed(taller, { width, height: 1 }, reach, row);
      const [left, right] = [Math.floor((box.x * width) / 100), Math.ceil(((box.x + box.width) * width) / 100)];
      const isAll = count(beside.subarray(left, right)) > (right - left) / 2; // then the zone is a part of it
      each((i, x) => { if (isAll ? near[i] : !beside[x]) letters[i] = 255; });
      if (!isAll) for (let i = 0; i < rows.length; i += 1) if (rows[i] && beside[i % width]) rest[i] = 255;
    }
    if (otherRows.size) all.labels.forEach((id, i) => { if (otherRows.has(id)) rest[i] = 255; });
  }
  const [room, things] = [spread(letters, size, 3), closed(thing, size, reach, square)];
  const others = spread(rest, size, 8).map((v, i) => (room[i] || things[i] ? 0 : v));
  const whole = closed(letters.map((v, i) => ((v || within[i]) && !others[i] ? 255 : 0)), size, reach, square);
  const line = seeds.map((v, i) => ((v || whole[i] || things[i]) && !others[i] ? 255 : 0));
  const taken = spread(line, size, 3);
  // In the middle: at its edges there may be another line that was written again.
  const undone = only.filter((box) => {
    const isNew = boxesMask([{ ...box, y: box.y + box.height / 4, height: box.height / 2 }], size).map((v, i) => (v && fresh[i] ? 255 : 0));
    return count(isNew.map((v, i) => (taken[i] ? 0 : v))) > Math.max(12, count(isNew) * 0.05);
  });
  return { line, others, undone };
}

/**
 * What of the repainted picture is taken: what changed, from its zones outwards when they are known.
 * @returns {{ mask: Uint8Array, inside: boolean, plainly: Uint8Array }}  `inside`: it stood out where it was said to be. `plainly`: whatever stands out, taken or not
 */
function changedIn({ maps: { plain, loose, soft }, size, only, calm, trust, elsewhere = false, inOnePiece = false }) {
  const n = size.width * size.height;
  // What the repaint moves by itself, where nothing was asked for, says how much a change has to stand out.
  const strong = between(11, percentile(loose, calm, 0.97) * 1.6 + 6, 34);
  const weak = between(4, percentile(loose, calm, 0.9) + 2, strong);
  const slight = between(4, percentile(soft, calm, 0.9) * 1.2 + 1, 16);
  const near = only && boxesMask(only, size, Math.round(SIDE * 0.02));
  const any = loose.map((v, i) => (v > strong || (near ? near[i] && (v > weak || soft[i] > slight) : v > weak) ? 255 : 0));
  const over = (map, least, where) => map.map((v, i) => (v > least && (!where || where[i]) ? 255 : 0));
  const plainly = over(loose, strong);
  let seeds = plainly;
  let inside = false;
  let others = null;
  if (only) {
    const zone = boxesMask(only, size);
    const tries = trust ? [] : [
      [loose, strong, zone],
      [soft, slight * 1.5, zone],
      // Whoever said where it was may have missed, by a little or by much.
      [loose, strong, boxesMask(only, size, Math.round(SIDE * 0.1))],
      [loose, strong, null],
      [plain, percentile(plain, calm, 0.95) + 3, zone],
    ];
    const which = tries.findIndex(([map, least, where]) => count(over(map, least, where)) >= Math.max(12, where ? count(zone) * 0.002 : n * 0.001));
    inside = which === 0 || which === 1;
    // Too slight to be told apart, or already asked for twice: the zone is taken as it came.
    seeds = which < 0 ? zone.map((v, i) => (v || (trust && seeds[i]) ? 255 : 0)) : over(...tries[which]);
    if (inOnePiece && which >= 0 && which < 3) {
      const asLines = (boxes) => lineIn({ plain, size, only: boxes, near, calm, seeds, plainly, isBeside: which === 2, isFaint: which === 1 });
      let found = asLines(only);
      // Nobody said what those are, and a line leaves nothing new out: they are things.
      const isUndone = ({ isThing }, i) => isThing === undefined && found.undone.includes(only[i]);
      if (only.some(isUndone)) found = asLines(only.map((box, i) => (isUndone(box, i) ? { ...box, isThing: true } : box)));
      ({ line: seeds, others } = found);
      for (let i = 0; i < n; i += 1) if (others[i]) any[i] = 0;
    }
    if (elsewhere) seeds = seeds.map((v, i) => (v || (plainly[i] && !others?.[i]) ? 255 : 0));
  }
  let mask = reached(closed(Uint8Array.from(any, (v, i) => (v || seeds[i] ? 255 : 0)), size, 3), seeds, size);
  mask = select(mask, size, ({ area }) => area >= n * 0.00006);
  mask = spread(fillHoles(mask, size, ({ area }) => area <= n * 0.0004), size, 6);
  return { mask: others ? mask.map((v, i) => (others[i] ? 0 : v)) : mask, inside, plainly };
}

/** The part of the repainted picture that is left out when it is laid over the original. */
function leftOut([a, , x, , d, y], { width, height }) {
  const seen = (from, long, size) => (Math.min(size, from + long) - Math.max(0, from)) / size;
  return 1 - seen(x, a * width, width) * seen(y, d * height, height);
}
/** The part of the original where nothing was painted. */
function missing([a, , x, , d, y], { width, height }) {
  const there = (from, long, size) => (Math.min(size, from + long) - Math.max(0, from)) / long;
  return 1 - there(x, a * width, width) * there(y, d * height, height);
}
const SHORT = 12; // points, at SIDE: a strip at a side that is no wider goes on from what is beside it
/**
 * A repaint often comes some points short at a side, and there its last ones are repeated. For each point, by its number, the nearest one that
 * was painted: itself, when it was; -1 when it is too far. Null when nothing is missing.
 */
function paintedAt(matrix, size) {
  if (missing(matrix, size) < 0.001) return null;
  const [a, b, x, c, d, y] = matrix;
  const { width, height } = size;
  const nearest = new Int32Array(width * height);
  for (let i = 0; i < nearest.length; i += 1) {
    const [u, v] = [i % width, Math.floor(i / width)];
    const [s, t] = [a * u + b * v + x, c * u + d * v + y];
    const [right, down] = [between(0, s, width - 1) - s, between(0, t, height - 1) - t]; // back to its side
    if (Math.abs(right) < 1 && Math.abs(down) < 1) { nearest[i] = i; continue; }
    const [across, along] = [(d * right - b * down) / (a * d - b * c), (a * down - c * right) / (a * d - b * c)];
    nearest[i] = Math.hypot(across, along) > SHORT ? -1 : between(0, Math.round(v + along), height - 1) * width + between(0, Math.round(u + across), width - 1);
  }
  return nearest;
}
/** What was never painted says nothing of what changed. */
const onlyPainted = (maps, nearest) => (nearest ? Object.fromEntries(Object.entries(maps).map(([name, map]) => [name, map.map((v, i) => (nearest[i] === i ? v : 0))])) : maps);
const withStrips = (mask, nearest) => (nearest ? mask.map((v, i) => (nearest[i] === i ? v : mask[nearest[i]] || 0)) : mask);
/** Whether the boxes leave room around them, in one direction and in the other. */
const hasRoom = (boxes) => [['x', 'width'], ['y', 'height']].every(([from, long]) => (
  Math.max(...boxes.map((box) => box[from] + box[long])) - Math.min(...boxes.map((box) => box[from])) < 80));

/**
 * Who stays when all the rest is painted again: inside their boxes, what is
 * still the same. A detail that came back different in the middle of it (the
 * eyes, the mouth) is the original's; what is seen through it (between an arm
 * and the body) is the new background.
 */
function stayedIn({ maps: { loose, soft }, size, zone, calm }) {
  const strong = between(10, percentile(loose, calm, 0.75) * 1.6 + 6, 26);
  const slight = between(8, percentile(soft, calm, 0.75) * 1.6 + 3, 18);
  let same = zone.map((v, i) => (v && loose[i] <= strong && soft[i] <= slight ? 255 : 0));
  same = spread(spread(same, size, -3), size, 3);
  let largest = 0;
  same = select(same, size, (piece) => { largest = Math.max(largest, piece.area); return true; });
  same = closed(select(same, size, ({ area }) => area >= largest * 0.05), size, 6);
  same = fillHoles(same, size, ({ id, area }, labels) => {
    let sum = 0;
    for (let i = 0; i < soft.length; i += 1) if (labels[i] === id) sum += soft[i];
    return sum / area <= slight * 1.8;
  });
  return spread(same, size, -2);
}

/** How well both fit just outside what is taken: there they have to be the same. */
function seam(mask, maps, size) {
  const [far, close] = [spread(mask, size, 7), spread(mask, size, 2)];
  const ring = far.map((v, i) => (v && !close[i] ? 255 : 0));
  return count(ring) ? percentile(maps.loose, ring, 0.9) : 0;
}

/**
 * @param {{ original: Picture, painted: Picture, only?: Box[]|null, stays?: Box[]|null, trust?: boolean, elsewhere?: boolean, inOnePiece?: boolean }} edit
 *   `only`: where the change is. `stays`: who does not change when the rest does. Without them, whatever changed.
 *   `trust`: the zone is taken as it came, with whatever else changed. `elsewhere`: so is what plainly changed out of it, and the zone is read
 *   as always. `inOnePiece`: what changed in it is a line of words, or a thing where the box says so (`isThing`), and is taken whole.
 * @returns {{ mask: Uint8Array, matrix: number[], light: { gain: number[], shift: number[] }, tone: Float32Array[], size: Size, taken: number, seam: number, relit?: boolean }|null}
 */
function match({ original, painted, only = null, stays = null, trust = false, elsewhere = false, inOnePiece = false }) {
  const size = sizeAt(original);
  const n = size.width * size.height;
  const still = shrink(original, size);
  const seen = shrink(painted, size);
  const reading = readingOf(still);
  const done = (mask, matrix, tone, maps, more) => ({ mask, matrix, tone, size, taken: count(mask) / n, seam: seam(mask, maps, size), ...more });
  if (stays) {
    const zone = boxesMask(stays, size, Math.round(SIDE * 0.02));
    let calm = boxesMask(stays, size);
    let matrix = register(still, seen, calm);
    let laid; let light; let tone; let same; let maps;
    for (let round = 0; round < 2; round += 1) {
      laid = lay(seen, matrix, size);
      light = lightBetween(still, laid, calm);
      laid = under(laid, light);
      tone = round ? toneBetween(still, laid, calm, { afar: false }) : null;
      maps = difference(reading, laid, tone);
      same = stayedIn({ maps, size, zone, calm });
      if (count(same) < count(zone) * 0.15) return null; // it was painted again in another way
      calm = same;
      if (!round) matrix = register(still, seen, same, matrix);
    }
    tone = toneBetween(still, laid, same, { afar: false });
    // A new scene has its own light («en la playa, al atardecer»): who stays takes it, with every detail.
    const moved = [0, 1, 2].map((k) => {
      let sum = 0;
      for (let i = 0; i < n; i += 1) if (same[i]) sum += Math.abs(still.data[3 * i + k] - (still.data[3 * i + k] - tone[k][i] - light.shift[k]) / light.gain[k]);
      return sum / count(same);
    });
    return done(opposite(same), matrix, tone, maps, { light, relit: Math.max(...moved) > 16 });
  }
  const zoneless = only ? opposite(boxesMask(only, size, Math.round(SIDE * 0.02))) : null;
  const calm = zoneless && count(zoneless) > n * 0.08 ? zoneless : new Uint8Array(n).fill(255);
  let matrix = null; let laid; let light; let nearest;
  /** Lays the repaint over the original by what is in `among`. False when most of a zone at a side was never painted: the new thing would come cut, with what is left of the old one beside it. */
  const place = (among) => {
    matrix = register(still, seen, among, matrix);
    laid = lay(seen, matrix, size);
    light = lightBetween(still, laid, among);
    laid = under(laid, light);
    nearest = paintedAt(matrix, size);
    const zone = nearest && only && boxesMask(only, size);
    return !zone || count(zone.map((v, i) => (v && nearest[i] < 0 ? 255 : 0))) <= count(zone) * 0.25;
  };
  if (!place(calm)) return null;
  let tone = toneBetween(still, laid, calm);
  let maps = onlyPainted(difference(reading, laid, tone), nearest);
  const first = changedIn({ maps, size, only, calm, trust, elsewhere, inOnePiece });
  let { mask, inside } = first;
  const quiet = opposite(spread(mask, size, 6));
  if (count(quiet) > n * 0.05) {
    // Read again, now that it is known what did not change. What did and is not taken would give its tone to what is beside it.
    const other = spread(spread(first.plainly, size, -1), size, 7);
    const same = quiet.map((v, i) => (other[i] ? 0 : v));
    // Nor does it say where the rest lies, when it is much: a title that came in other letters.
    if (count(calm.map((v, i) => (v && !same[i] ? 255 : 0))) > n * 0.03 && !place(same)) return null;
    tone = toneBetween(still, laid, same);
    maps = onlyPainted(difference(reading, laid, tone), nearest);
    ({ mask, inside } = changedIn({ maps, size, only, calm: quiet, trust, elsewhere, inOnePiece }));
  }
  // Everything came smaller or moved. By accident, or to make room for what was asked for: a frame, a band below.
  if (leftOut(matrix, size) > 0.04 && !(inside && hasRoom(only))) return null;
  return done(withStrips(mask, nearest), matrix, tone, maps, { light });
}

/** The original with what was taken in its place, at full size. The rest keeps every byte. */
function compose({
  original, painted, size, mask, matrix, tone, light: { gain, shift }, relit = false,
  alpha = blur(Float32Array.from(mask, (v) => (v ? 1 : 0)), size, SOFTNESS), beyond = cv.BORDER_REPLICATE,
}) {
  const { width, height } = original;
  const [fx, fy] = [width / size.width, height / size.height];
  // Painted larger than it goes: it is brought down first, so that nothing flickers.
  const source = painted.width > width * 1.2 ? shrink(painted, { width, height }) : painted;
  const [px, py] = [source.width / size.width, source.height / size.height];
  const [a, b, x, c, d, y] = matrix;
  const [cx, cy] = [0.5 / fx - 0.5, 0.5 / fy - 0.5];
  // From a point of the original to the same point of what was painted, and to the smaller size of the mask.
  const across = [(a * px) / fx, (b * px) / fy, (a * cx + b * cy + x + 0.5) * px - 0.5, (c * py) / fx, (d * py) / fy, (c * cx + d * cy + y + 0.5) * py - 0.5];
  const inside = [1 / fx, 0, cx, 0, 1 / fy, cy];
  const box = relit ? { left: 0, right: size.width - 1, top: 0, bottom: size.height - 1 } : { left: size.width, right: -1, top: size.height, bottom: -1 };
  for (let row = 0, i = 0; row < size.height; row += 1) {
    for (let column = 0; column < size.width; column += 1, i += 1) {
      if (alpha[i] < FAINT) continue;
      if (column < box.left) box.left = column;
      if (column > box.right) box.right = column;
      if (row < box.top) box.top = row;
      if (row > box.bottom) box.bottom = row;
    }
  }
  const { data } = original;
  const lit = [0, 0, 0];
  if (box.right < 0) return data;
  const left = Math.max(0, Math.floor(box.left * fx) - 1);
  const wide = Math.min(width, Math.ceil((box.right + 1) * fx) + 1) - left;
  const last = Math.min(height, Math.ceil((box.bottom + 1) * fy) + 1);
  tidy((keep) => {
    const seen = matOf(keep, source, cv.CV_8UC3);
    const fields = [alpha, ...tone].map((values) => matOf(keep, { ...size, data: values }, cv.CV_32FC1));
    for (let top = Math.max(0, Math.floor(box.top * fy) - 1); top < last; top += STRIP) {
      const high = Math.min(STRIP, last - top);
      tidy((hold) => {
        const warp = (mat, [m, q, o, r, s, t], how, border = cv.BORDER_REPLICATE) => {
          const out = hold(new cv.Mat());
          const from = hold(cv.matFromArray(2, 3, cv.CV_64FC1, [m, q, o + m * left + q * top, r, s, t + r * left + s * top]));
          cv.warpAffine(mat, out, from, new cv.Size(wide, high), how | cv.WARP_INVERSE_MAP, border, new cv.Scalar());
          return out;
        };
        const strip = warp(seen, across, cv.INTER_CUBIC, beyond).data;
        const [much, ...around] = fields.map((field) => warp(field, inside, cv.INTER_LINEAR).data32F);
        for (let i = 0; i < wide * high; i += 1) {
          const part = Math.min(1, much[i]);
          if (part < FAINT && !relit) continue;
          const at = 3 * ((top + Math.floor(i / wide)) * width + left + (i % wide));
          if (!relit) for (let k = 0; k < 3; k += 1) lit[k] = gain[k] * strip[3 * i + k] + shift[k] + around[k][i];
          for (let k = 0; k < 3; k += 1) {
            const [was, came] = [data[at + k], strip[3 * i + k]];
            // What is burnt has no light of its own to correct: a white stays white.
            const now = !relit && came >= BURNT ? Math.max(lit[k], Math.min(lit[(k + 1) % 3], lit[(k + 2) % 3])) : lit[k];
            const value = relit ? ((was - around[k][i] - shift[k]) / gain[k]) * (1 - part) + came * part : was * (1 - part) + now * part;
            data[at + k] = between(0, Math.round(value), 255);
          }
        }
      });
    }
  });
  return data;
}

/**
 * What stays was said by whoever asked: outside of the zone that they marked, or
 * the whole picture when it gains new sides. What was painted is laid over it by
 * what surrounds each opening, takes its light there and meets it without a line.
 *
 * @param {{ original: Picture, painted: Picture, kept: Uint8Array, grew?: boolean, inOnePiece?: boolean }} edit
 *   `kept`: what stays, at SIDE. `grew`: what is open are new sides, and in the original there is nothing under them.
 *   `inOnePiece`: what changed in what is open is a line of words, and is taken whole.
 * @returns {{ data: Uint8Array|null, taken: number, seam: number }}  no data when what came with the new sides is another picture
 */
function meet({ original, painted, kept, grew = false, inOnePiece = false, placed = false }) {
  const size = sizeAt(original);
  const n = size.width * size.height;
  const still = shrink(original, size);
  const seen = shrink(painted, size);
  const all = register(still, seen, kept, grew ? find(still, seen, kept) : null, grew);
  // It came larger or moved, and part of the new sides was never painted: the picture goes where it was painted.
  if (grew && !placed && missing(all, size) > 0.02) return meet({ ...inTheFrameOf(all, { original, kept, size }), painted, grew, placed: true });
  const reading = readingOf(still);
  const open = opposite(kept);
  let [taken, worst] = [0, 0];
  for (const opening of openingsOf(open, size)) {
    // A model does not move everything alike: next to each side, it is read again.
    const reach = grew ? SIDE * 0.14 : between(SIDE * 0.06, Math.sqrt(count(opening)) * 0.6, SIDE * 0.2);
    const around = shared(kept, spread(opening, size, Math.round(reach), square));
    const beside = count(around) > n * 0.005 ? around : kept;
    const matrix = register(still, seen, beside, all, grew);
    let laid = lay(seen, matrix, size);
    const light = lightBetween(still, laid, beside);
    laid = under(laid, light);
    const tone = toneBetween(still, laid, beside);
    const nearest = grew ? null : paintedAt(matrix, size);
    const maps = onlyPainted(difference(reading, laid, tone), nearest);
    const loose = seam(opening, maps, size);
    if (grew && loose > 3 * LOOSE_SEAM) return { data: null, taken: 0, seam: loose };
    const fits = loose <= LOOSE_SEAM;
    let alpha;
    if (grew) {
      // Both fade into each other over the last points of the picture: under the new side there is nothing to fade with.
      const soft = fits ? SOFTNESS : SIDE * 0.012;
      alpha = blur(Float32Array.from(spread(opening, size, Math.round(2 * soft), square), (v) => (v ? 1 : 0)), size, soft).map((v, i) => (opening[i] ? 1 : v));
    } else {
      const { mask } = changedIn({ maps, size, only: [boundsOf(opening, size)], calm: beside, trust: !fits, inOnePiece });
      const changed = shared(withStrips(mask, nearest), opening);
      const what = fits && count(changed) >= Math.max(12, count(opening) * 0.002) ? changed : opening;
      const within = spread(opening, size, -Math.round(2 * SOFTNESS));
      const inside = shared(what, within);
      // A stroke is thinner than its own edge: it goes whole.
      const fade = count(inside) > count(shared(what, opening)) * 0.3 ? inside : what;
      alpha = blur(Float32Array.from(fade, (v) => (v ? 1 : 0)), size, SOFTNESS).map((v, i) => (opening[i] ? v : 0));
    }
    compose({ original, painted, size, matrix, tone, light, alpha, ...(grew ? { beyond: cv.BORDER_REFLECT_101 } : {}) });
    taken += count(opening) / n;
    worst = Math.max(worst, loose);
  }
  return { data: original.data, taken, seam: worst };
}
const LOOSE_SEAM = 10; // how different both may be next to what is new, in levels of 255
const MOST_OPENINGS = 4;
const shared = (mask, where) => mask.map((v, i) => (v && where[i] ? 255 : 0));

/** The original, and what of it stays, as large and where it was painted. */
function inTheFrameOf([a, b, x, c, d, y], { original, kept, size }) {
  const { width, height } = original;
  const [fx, fy] = [width / size.width, height / size.height];
  const whole = a * d - b * c;
  const [p, q, r, s] = [d / whole, -b / whole, -c / whole, a / whole];
  const back = [p, q, -(p * x + q * y), r, s, -(r * x + s * y)];
  return tidy((keep) => {
    const move = (mat, [m, n, o, u, v, w], { width: wide, height: high }, how, border) => {
      const out = keep(new cv.Mat());
      cv.warpAffine(mat, out, keep(cv.matFromArray(2, 3, cv.CV_64FC1, [m, n, o, u, v, w])), new cv.Size(wide, high), how | cv.WARP_INVERSE_MAP, border, new cv.Scalar());
      return Uint8Array.from(out.data);
    };
    const [cx, cy] = [0.5 / fx - 0.5, 0.5 / fy - 0.5];
    const large = [back[0], (back[1] * fx) / fy, (back[0] * cx + back[1] * cy + back[2] + 0.5) * fx - 0.5, (back[3] * fy) / fx, back[4], (back[3] * cx + back[4] * cy + back[5] + 0.5) * fy - 0.5];
    return {
      original: { width, height, data: move(matOf(keep, original, cv.CV_8UC3), large, original, cv.INTER_CUBIC, cv.BORDER_REPLICATE) },
      kept: move(matOf(keep, { ...size, data: kept }, cv.CV_8UC1), back, size, cv.INTER_NEAREST, cv.BORDER_CONSTANT),
    };
  });
}

/** Each zone by itself; those that are close to each other, or too many, together. */
function openingsOf(open, size) {
  const { found, labels } = pieces(spread(open, size, Math.round(SIDE * 0.04), square), size);
  if (found.length < 2 || found.length > MOST_OPENINGS) return [open];
  return found.map(({ id }) => open.map((v, i) => (v && labels[i] === id ? 255 : 0)));
}

/** The box around a mask, in percent. */
function boundsOf(mask, { width, height }) {
  let [left, top, right, bottom] = [width, height, 0, 0];
  for (let i = 0; i < mask.length; i += 1) {
    if (!mask[i]) continue;
    const [x, y] = [i % width, Math.floor(i / width)];
    [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x + 1), Math.max(bottom, y + 1)];
  }
  return { x: (100 * left) / width, y: (100 * top) / height, width: (100 * (right - left)) / width, height: (100 * (bottom - top)) / height };
}

/** OpenCV has a `then` of its own: a promise that gave it back would never end. */
async function start() {
  cv = require('@techstark/opencv-js');
  if (!cv.Mat) await new Promise((resolve) => { cv.onRuntimeInitialized = () => resolve(); });
}

/** Whether what is taken goes on beyond a side where the picture does too. `cutAt`: where each of those sides is, from 0 to 1. */
function isCut(mask, { width, height }, cutAt) {
  return Object.entries(cutAt).some(([side, place]) => {
    if (place === null) return false;
    const upright = side === 'left' || side === 'right';
    const [size, long] = upright ? [width, height] : [height, width];
    const at = between(0, Math.round(place * size) - (side === 'right' || side === 'bottom' ? 1 : 0), size - 1);
    let on = 0;
    for (let i = 0; i < long; i += 1) if (mask[upright ? i * width + at : at * width + i]) on += 1;
    return on > long * 0.02;
  });
}

async function run({ seam: loosest, cutAt = {}, ...edit }) {
  await start();
  if (edit.kept) {
    const { data, ...found } = meet(edit);
    return parentPort.postMessage({ data, ...found }, data ? [data.buffer] : []);
  }
  const found = match(edit);
  if (!found) return parentPort.postMessage(null);
  const { taken, seam: loose } = found;
  // When almost all of it is new, it is another picture and not a change of this one.
  const fits = loose <= loosest && taken > 0 && taken < (edit.stays ? 0.995 : 0.75) && !isCut(found.mask, found.size, cutAt);
  const data = fits ? compose({ ...edit, ...found }) : null;
  return parentPort.postMessage({ data, taken, seam: loose }, data ? [data.buffer] : []);
}

// What it throws ends the thread, and whoever asked for it hears it.
if (!isMainThread && workerData?.original) run(workerData);

module.exports = { start, match, compose, meet, sizeAt };
