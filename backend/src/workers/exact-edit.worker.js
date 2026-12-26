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
const TONE_SIDE = 128;
const SOFTNESS = 2.2; // of the edge between both pictures, at SIDE
const FAINT = 1 / 255;
const STRIP = 256; // rows put together at a time, so that the photo of a phone fits in memory
const WEIGHTS = [0.6, 0.5, 0.4]; // of the light, of the red and of the blue in a difference
const SLACK = 3; // the shift that is forgiven, at SIDE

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
const disc = (keep, radius) => keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(2 * radius + 1, 2 * radius + 1)));

function shrink({ data, width, height }, to) {
  return tidy((keep) => {
    const small = keep(new cv.Mat());
    cv.resize(matOf(keep, { data, width, height }, cv.CV_8UC3), small, new cv.Size(to.width, to.height), 0, 0, cv.INTER_AREA);
    return { width: to.width, height: to.height, data: Uint8Array.from(small.data) };
  });
}

// ── Masks: a byte for each point, zero outside ──────────────────────────────

/** Grows (radius > 0) or shrinks (radius < 0) a mask. */
function spread(mask, size, radius) {
  return tidy((keep) => {
    const out = keep(new cv.Mat());
    (radius > 0 ? cv.dilate : cv.erode)(matOf(keep, { ...size, data: mask }, cv.CV_8UC1), out, disc(keep, Math.abs(radius)), new cv.Point(-1, -1), 1, cv.BORDER_REPLICATE, cv.morphologyDefaultBorderValue());
    return Uint8Array.from(out.data);
  });
}
const closed = (mask, size, radius) => spread(spread(mask, size, radius), size, -radius);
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
      return { id: i + 1, area, inside: left > 0 && top > 0 && left + w < width && top + h < height };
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
 * is measured only in `among`: what was asked for would pull it.
 */
function register(original, painted, among, from = null) {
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
    const error = (matrix) => {
      cv.warpAffine(moved, lying, matrix, shape, cv.INTER_LINEAR | cv.WARP_INVERSE_MAP, cv.BORDER_REPLICATE, new cv.Scalar());
      const [a, b, m] = [still.data, lying.data, mask.data];
      let sum = 0; let points = 0;
      for (let i = 0; i < m.length; i += 1) if (m[i]) { sum += Math.abs(a[i] - b[i]); points += 1; }
      return points ? sum / points : Infinity;
    };
    const start = from ? [from[0], (from[1] * fx) / fy, from[2] * fx, (from[3] * fy) / fx, from[4], from[5] * fy] : [1, 0, 0, 0, 1, 0];
    let best = keep(cv.matFromArray(2, 3, cv.CV_32FC1, start));
    let least = error(best);
    const furthest = Math.max(shape.width, shape.height) * 0.15;
    for (const motion of [cv.MOTION_TRANSLATION, cv.MOTION_AFFINE]) {
      const matrix = keep(cv.matFromArray(2, 3, cv.CV_32FC1, [...best.data32F]));
      try {
        cv.findTransformECC(still, moved, matrix, motion, new cv.TermCriteria(cv.TermCriteria_EPS | cv.TermCriteria_COUNT, 80, 1e-4), mask, 5);
      } catch { continue; } // it did not converge: what there was stays
      // A model may paint everything a little larger or moved, never squeezed: that is what is read on something flat.
      const [a, b, x, c, d, y] = matrix.data32F;
      const sane = [a, d].every((v) => v > 0.8 && v < 1.25) && Math.abs(a - d) < 0.04 && Math.max(Math.abs(b), Math.abs(c)) < 0.04 && Math.max(Math.abs(x), Math.abs(y)) <= furthest;
      const left = sane ? error(matrix) : Infinity;
      if (left < least * 0.97 - 0.02) { best = matrix; least = left; }
    }
    const [a, b, x, c, d, y] = best.data32F;
    return [a, (b * fy) / fx, x / fx, (c * fx) / fy, d, y / fy];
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

/**
 * What of the repainted picture is taken: what changed, from its zones outwards when they are known.
 * @returns {{ mask: Uint8Array, inside: boolean }}  `inside`: it stood out where it was said to be
 */
function changedIn({ maps: { plain, loose, soft }, size, only, calm, trust }) {
  const n = size.width * size.height;
  // What the repaint moves by itself, where nothing was asked for, says how much a change has to stand out.
  const strong = between(11, percentile(loose, calm, 0.97) * 1.6 + 6, 34);
  const weak = between(4, percentile(loose, calm, 0.9) + 2, strong);
  const slight = between(4, percentile(soft, calm, 0.9) * 1.2 + 1, 16);
  const near = only && boxesMask(only, size, Math.round(SIDE * 0.02));
  const any = loose.map((v, i) => (v > strong || (near ? near[i] && (v > weak || soft[i] > slight) : v > weak) ? 255 : 0));
  const over = (map, least, where) => map.map((v, i) => (v > least && (!where || where[i]) ? 255 : 0));
  let seeds = over(loose, strong);
  let inside = false;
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
  }
  let mask = reached(closed(Uint8Array.from(any, (v, i) => (v || seeds[i] ? 255 : 0)), size, 3), seeds, size);
  mask = select(mask, size, ({ area }) => area >= n * 0.00006);
  return { mask: spread(fillHoles(mask, size, ({ area }) => area <= n * 0.0004), size, 6), inside };
}

/** The part of the repainted picture that is left out when it is laid over the original. */
function leftOut([a, , x, , d, y], { width, height }) {
  const seen = (from, long, size) => (Math.min(size, from + long) - Math.max(0, from)) / size;
  return 1 - seen(x, a * width, width) * seen(y, d * height, height);
}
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
 * @param {{ original: Picture, painted: Picture, only?: Box[]|null, stays?: Box[]|null, trust?: boolean }} edit
 *   `only`: where the change is. `stays`: who does not change when the rest does. Without them, whatever changed.
 *   `trust`: the zone is taken as it came, with whatever else changed.
 * @returns {{ mask: Uint8Array, matrix: number[], light: { gain: number[], shift: number[] }, tone: Float32Array[], size: Size, taken: number, seam: number, relit?: boolean }|null}
 */
function match({ original, painted, only = null, stays = null, trust = false }) {
  const scale = Math.min(1, SIDE / Math.max(original.width, original.height));
  const size = { width: Math.round(original.width * scale), height: Math.round(original.height * scale) };
  const n = size.width * size.height;
  const still = scale < 1 ? shrink(original, size) : original;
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
  const matrix = register(still, seen, calm);
  let laid = lay(seen, matrix, size);
  const light = lightBetween(still, laid, calm);
  laid = under(laid, light);
  let tone = toneBetween(still, laid, calm);
  let maps = difference(reading, laid, tone);
  let { mask, inside } = changedIn({ maps, size, only, calm, trust });
  const quiet = opposite(spread(mask, size, 6));
  if (count(quiet) > n * 0.05) {
    // Read again, now that it is known what did not change.
    tone = toneBetween(still, laid, quiet);
    maps = difference(reading, laid, tone);
    ({ mask, inside } = changedIn({ maps, size, only, calm: quiet, trust }));
  }
  // Everything came smaller or moved. By accident, or to make room for what was asked for: a frame, a band below.
  if (leftOut(matrix, size) > 0.04 && !(inside && hasRoom(only))) return null;
  return done(mask, matrix, tone, maps, { light });
}

/** The original with what was taken in its place, at full size. The rest keeps every byte. */
function compose({ original, painted, size, mask, matrix, tone, light: { gain, shift }, relit = false }) {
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
  const alpha = blur(Float32Array.from(mask, (v) => (v ? 1 : 0)), size, SOFTNESS);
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
        const warp = (mat, [m, q, o, r, s, t], how) => {
          const out = hold(new cv.Mat());
          const from = hold(cv.matFromArray(2, 3, cv.CV_64FC1, [m, q, o + m * left + q * top, r, s, t + r * left + s * top]));
          cv.warpAffine(mat, out, from, new cv.Size(wide, high), how | cv.WARP_INVERSE_MAP, cv.BORDER_REPLICATE, new cv.Scalar());
          return out;
        };
        const strip = warp(seen, across, cv.INTER_CUBIC).data;
        const [much, ...around] = fields.map((field) => warp(field, inside, cv.INTER_LINEAR).data32F);
        for (let i = 0; i < wide * high; i += 1) {
          const part = Math.min(1, much[i]);
          if (part < FAINT && !relit) continue;
          const at = 3 * ((top + Math.floor(i / wide)) * width + left + (i % wide));
          for (let k = 0; k < 3; k += 1) {
            const [was, came] = [data[at + k], strip[3 * i + k]];
            const value = relit ? ((was - around[k][i] - shift[k]) / gain[k]) * (1 - part) + came * part
              : was * (1 - part) + (gain[k] * came + shift[k] + around[k][i]) * part;
            data[at + k] = between(0, Math.round(value), 255);
          }
        }
      });
    }
  });
  return data;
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

module.exports = { start, match, compose };
