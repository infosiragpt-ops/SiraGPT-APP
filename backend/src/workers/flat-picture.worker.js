'use strict';

/**
 * A logo, an icon or some letters as clean shapes (services/media/flat-picture.js):
 * one for each patch of flat colour, with its exact colour and an outline that
 * is right to a part of a point.
 *
 * Where two colours meet, the points of a picture are a mix of both: each one
 * goes to the colour that it is nearer to, and the outline passes where the mix
 * is even. A shape that has another one drawn on it continues below it.
 */

const { isMainThread, parentPort, workerData } = require('node:worker_threads');

const EVEN = 12; // the most that a flat colour changes from one side of a point to the other, in levels of 255
const SAME = 7; // the points of a flat colour are this near to it
const ALIKE = 30; // two colours this near are one
const MOST_COLOURS = 24;
const MOST_SHAPES = 1500;
const LEAST = 0.0004; // of what is seen that a colour takes to be one of the drawing
const APART = 60; // a colour that is not a mix of the others, for a line that has no even part
const NEAREST = 0.3; // how far from the points of the picture an outline may pass…
const NEAR = 0.16; // …for each time that the picture was enlarged
const NEAR_CUT = 0.4; // the same of a picture that was cut out, whose edge trembles more
const CORNER = (38 * Math.PI) / 180;
const NOTHING = 255; // the label of what is not painted

const far = (data, i, [r, g, b]) => Math.hypot(data[i] - r, data[i + 1] - g, data[i + 2] - b);

// ── The colours ─────────────────────────────────────────────────────────────

/** Whether a point and the ones `near` it have the same colour. */
function isEven({ data, width, height, near }, x, y) {
  const left = (y * width + Math.max(0, x - near)) * 4;
  const right = (y * width + Math.min(width - 1, x + near)) * 4;
  const up = (Math.max(0, y - near) * width + x) * 4;
  const down = (Math.min(height - 1, y + near) * width + x) * 4;
  if (data[left + 3] < 128 || data[right + 3] < 128 || data[up + 3] < 128 || data[down + 3] < 128) return false;
  for (let k = 0; k < 3; k += 1) {
    if (Math.abs(data[left + k] - data[right + k]) > EVEN || Math.abs(data[up + k] - data[down + k]) > EVEN) return false;
  }
  return true;
}

const addTo = (cells, key, data, i) => {
  const cell = cells.get(key) || cells.set(key, { count: 0, sum: [0, 0, 0] }).get(key);
  cell.count += 1;
  for (let k = 0; k < 3; k += 1) cell.sum[k] += data[i + k];
};

/** How much of one colour there is in a mix with another, and how far the mix is from being one of them. */
function mixOf(data, i, a, b) {
  const span = b.map((value, k) => value - a[k]);
  const t = Math.max(0, Math.min(1, span.reduce((sum, value, k) => sum + value * (data[i + k] - a[k]), 0) / span.reduce((sum, value) => sum + value * value, 1e-6)));
  return { t, off: far(data, i, a.map((value, k) => value + span[k] * t)) };
}

/** The colours of the even parts, from the one that covers most, and whether the picture is made of them. */
function coloursOf(picture) {
  const { data, width, height } = picture;
  const cells = new Map();
  const rest = new Map();
  let seen = 0;
  let even = 0;
  for (let y = 0, i = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1, i += 4) {
      if (data[i + 3] < 128) continue;
      seen += 1;
      if (!isEven(picture, x, y)) { if (data[i + 3] > 250) addTo(rest, ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4), data, i); continue; }
      even += 1;
      addTo(cells, ((data[i] >> 2) << 12) | ((data[i + 1] >> 2) << 6) | (data[i + 2] >> 2), data, i);
    }
  }
  const groups = [];
  for (const { count, sum } of [...cells.values()].sort((a, b) => b.count - a.count)) {
    const rgb = sum.map((value) => value / count);
    const group = groups.find(({ first }) => far(rgb, 0, first) < ALIKE);
    if (!group) groups.push({ first: rgb, count, own: count, sum: [...sum] });
    else {
      group.count += count;
      if (far(rgb, 0, group.first) >= SAME) continue;
      group.own += count;
      for (let k = 0; k < 3; k += 1) group.sum[k] += sum[k];
    }
  }
  const kept = groups.filter(({ count }) => count >= seen * LEAST);
  const own = kept.reduce((all, group) => all + group.own, 0);
  const colours = kept.slice(0, MOST_COLOURS).map((group) => group.sum.map((value) => Math.round(value / group.own)));
  // The colour of thin lines is the farthest from being a mix of those that are known.
  let left = [...rest.values()].map(({ count, sum }) => ({ count, rgb: sum.map((value) => value / count) }));
  while (colours.length && colours.length < MOST_COLOURS) {
    left = left.map((one) => ({ ...one, off: colours.reduce((least, a, m) => colours.slice(m + 1).reduce((low, b) => Math.min(low, mixOf(one.rgb, 0, a, b).off), Math.min(least, far(one.rgb, 0, a))), Infinity) })).filter(({ off }) => off > ALIKE);
    if (left.reduce((sum, { count }) => sum + count, 0) < seen * LEAST) break;
    const [farthest] = left.filter(({ count }) => count >= Math.max(6, seen * 1e-5)).sort((a, b) => b.off - a.off);
    if (!farthest || farthest.off < APART) break;
    colours.push(farthest.rgb.map(Math.round));
  }
  return {
    colours,
    // A photograph has soft changes everywhere: few of its points are of the colour of their group.
    flat: kept.length > 0 && kept.length <= MOST_COLOURS && even >= seen * 0.45 && own >= even * 0.85,
  };
}

/** Which of the colours are around each block of points, as bits. */
function around(picture, colours, block) {
  const { data, width, height } = picture;
  const [w, h] = [Math.ceil(width / block), Math.ceil(height / block)];
  let grid = new Uint32Array(w * h);
  for (let y = 0, i = 0; y < height; y += 1) {
    const row = Math.floor(y / block) * w;
    for (let x = 0; x < width; x += 1, i += 4) {
      if (data[i + 3] < 128 || !isEven(picture, x, y)) continue;
      const at = colours.findIndex((colour) => far(data, i, colour) < ALIKE);
      if (at >= 0) grid[row + Math.floor(x / block)] |= 1 << at;
    }
  }
  for (let round = 0; round < 2; round += 1) {
    const next = new Uint32Array(grid);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const at = y * w + x;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) if (x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) next[at] |= grid[at + dy * w + dx];
        }
      }
    }
    grid = next;
  }
  return { grid, w };
}

const nearest = (data, i, colours, some) => some.reduce((best, at) => { const d = far(data, i, colours[at]); return d < best.d ? { at, d } : best; }, { at: some[0], d: Infinity });

/** Whether a colour is a mix of two of these. */
const isMix = (data, i, colours, some) => some.some((m, at) => some.slice(at + 1).some((n) => mixOf(data, i, colours[m], colours[n]).off < ALIKE));

/** The colour of each point, how much of it there is (0 to 255) and which one is the rest. */
function labelsOf(picture, colours, block) {
  const { data, width, height } = picture;
  const { grid, w } = around(picture, colours, block);
  const all = colours.map((_, index) => index);
  const seen = new Map(); // bits -> the colours that they are
  const labels = new Uint8Array(width * height).fill(NOTHING);
  const shares = new Uint8Array(width * height).fill(255);
  const others = new Uint8Array(width * height).fill(NOTHING);
  for (let y = 0, i = 0; y < height; y += 1) {
    const row = Math.floor(y / block) * w;
    for (let x = 0; x < width; x += 1, i += 4) {
      const alpha = data[i + 3];
      if (!alpha) continue;
      const bits = grid[row + Math.floor(x / block)];
      const some = seen.get(bits) || seen.set(bits, all.filter((index) => bits & (1 << index))).get(bits);
      let { at, d } = nearest(data, i, colours, some.length ? some : all);
      // A line so thin that no point of it is even has a colour that is not between those around it.
      if (some.length && d > ALIKE && !isMix(data, i, colours, some)) ({ at, d } = nearest(data, i, colours, all));
      const point = i >> 2;
      if (alpha < 128) { shares[point] = 255 - alpha; others[point] = at; continue; }
      labels[point] = at;
      if (alpha < 250) { shares[point] = alpha; continue; }
      if (d < 3 || some.length < 2) continue;
      let best = { t: 0, off: Infinity, other: at };
      for (const other of some) {
        if (other === at) continue;
        const mix = mixOf(data, i, colours[at], colours[other]);
        if (mix.off < best.off) best = { ...mix, other };
      }
      if (best.off > ALIKE) continue;
      shares[point] = Math.max(128, Math.round(255 * (1 - best.t)));
      others[point] = best.other;
    }
  }
  return { labels, shares, others };
}

// ── The patches ─────────────────────────────────────────────────────────────

/** Where in a point its place is: enlarging a picture moves it half a point, to the corner of each. */
const centreOf = (scale) => (scale > 1 ? 0 : 0.5);

/** Each patch of one colour, also those where nothing is painted. Specks and slivers join what is around them. */
function patchesOf({ labels, shares }, width, height, { near, scale }) {
  const ids = new Int32Array(labels.length).fill(-1);
  const stack = new Int32Array(labels.length);
  const patches = [];
  const least = Math.max(12, labels.length * 6e-6, near * near * 4);
  const each = (at, visit) => {
    const x = at % width;
    if (x > 0) visit(at - 1);
    if (x < width - 1) visit(at + 1);
    if (at >= width) visit(at - width);
    if (at + width < labels.length) visit(at + width);
  };
  for (let start = 0; start < labels.length; start += 1) {
    if (ids[start] >= 0) continue;
    const label = labels[start];
    const patch = { id: patches.length, label, area: 0, box: [width, height, 0, 0], run: 0, at: [0, 0] };
    let top = 0;
    stack[top++] = start;
    ids[start] = patch.id;
    const next = (at) => { if (ids[at] < 0 && labels[at] === label) { ids[at] = patch.id; stack[top++] = at; } };
    let done = 0;
    let border = 0;
    while (done < top) {
      const at = stack[done++];
      const [x, y] = [at % width, Math.floor(at / width)];
      patch.box = [Math.min(patch.box[0], x), Math.min(patch.box[1], y), Math.max(patch.box[2], x), Math.max(patch.box[3], y)];
      each(at, next);
      each(at, (beside) => { if (labels[beside] !== label) border += 1; });
    }
    patch.area = top;
    if (top >= least && (2 * top) / (border * 0.8 || 1) >= near * 0.8) { patches.push(patch); continue; }
    // Too small or too thin to be of the drawing: it is of the patch that it touches most.
    const touched = new Map();
    for (let i = 0; i < top; i += 1) each(stack[i], (at) => { if (labels[at] !== label) touched.set(labels[at], (touched.get(labels[at]) || 0) + 1); });
    const [into = NOTHING] = [...touched].sort((a, b) => b[1] - a[1])[0] || [];
    for (let i = 0; i < top; i += 1) { labels[stack[i]] = into; shares[stack[i]] = 255; ids[stack[i]] = -1; }
    // A patch that is already known takes it now; one that comes later finds it with its own colour.
    const known = new Set();
    for (let i = 0; i < top; i += 1) each(stack[i], (at) => { if (ids[at] >= 0 && labels[at] === into) known.add(ids[at]); });
    if (known.size) { const [id] = known; for (let i = 0; i < top; i += 1) ids[stack[i]] = id; patches[id].area += top; }
  }
  // The middle of its longest row is a point that is surely inside.
  const centre = centreOf(scale);
  for (let y = 0, from = 0; y < height; y += 1, from = y * width) {
    for (let at = from, end = from + width; at < end; at += 1) {
      if (at + 1 < end && ids[at + 1] === ids[at]) continue;
      const patch = patches[ids[at]];
      if (patch && at - from + 1 > patch.run) { patch.run = at - from + 1; patch.at = [(from + at) / 2 - y * width + centre, y + centre]; }
      from = at + 1;
    }
  }
  return { ids, patches };
}

// ── The outlines ────────────────────────────────────────────────────────────

/** The lines where a patch ends, all around it and around its holes, with what is solid on their left. */
function linesOf({ shares, others }, ids, { width, height, scale }, { id, label, box: [left, top, right, bottom] }) {
  const pad = 4;
  const [w, h] = [right - left + 1 + pad * 2, bottom - top + 1 + pad * 2];
  const field = new Float32Array(w * h);
  for (let y = Math.max(0, top - 2); y <= Math.min(height - 1, bottom + 2); y += 1) {
    for (let x = Math.max(0, left - 2); x <= Math.min(width - 1, right + 2); x += 1) {
      const at = y * width + x;
      const own = ids[at] === id;
      if (own || others[at] === label) field[(y - top + pad) * w + x - left + pad] = (own ? shares[at] : 255 - shares[at]) / 255;
    }
  }
  const smooth = new Float32Array(field);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1, at = y * w + 1; x < w - 1; x += 1, at += 1) {
      smooth[at] = (field[at] * 4 + (field[at - 1] + field[at + 1] + field[at - w] + field[at + w]) * 2 + field[at - w - 1] + field[at - w + 1] + field[at + w - 1] + field[at + w + 1]) / 16;
    }
  }
  field.set(smooth);
  // Each crossing, on its way right (2n) or down (2n + 1) from a point, leads to the next one.
  const next = new Map();
  for (let y = 0; y < h - 1; y += 1) {
    for (let x = 0; x < w - 1; x += 1) {
      const at = y * w + x;
      const [a, b, c, d] = [field[at], field[at + 1], field[at + w + 1], field[at + w]];
      const kind = (a > 0.5 ? 8 : 0) | (b > 0.5 ? 4 : 0) | (c > 0.5 ? 2 : 0) | (d > 0.5 ? 1 : 0);
      if (kind === 0 || kind === 15) continue;
      const [up, rightward, down, leftward] = [at * 2, (at + 1) * 2 + 1, (at + w) * 2, at * 2 + 1];
      const full = (a + b + c + d) / 4 > 0.5;
      const join = {
        1: [[leftward, down]], 2: [[down, rightward]], 3: [[leftward, rightward]], 4: [[rightward, up]], 6: [[down, up]], 7: [[leftward, up]],
        8: [[up, leftward]], 9: [[up, down]], 11: [[up, rightward]], 12: [[rightward, leftward]], 13: [[rightward, down]], 14: [[down, leftward]],
        5: full ? [[leftward, up], [rightward, down]] : [[leftward, down], [rightward, up]],
        10: full ? [[up, rightward], [down, leftward]] : [[up, leftward], [down, rightward]],
      }[kind];
      for (const [from, to] of join) next.set(from, to);
    }
  }
  // What ends with the picture ends right at its edge.
  const centre = centreOf(scale);
  const on = (index, t, size) => (t === null ? index + centre : index < 0 ? 0 : index === size - 1 ? size : index + centre + t);
  const place = (crossing) => {
    const at = crossing >> 1;
    const [x, y] = [at % w, Math.floor(at / w)];
    const [a, b] = [field[at], field[crossing & 1 ? at + w : at + 1]];
    const t = (0.5 - a) / (b - a);
    return [on(x - pad + left, crossing & 1 ? null : t, width), on(y - pad + top, crossing & 1 ? t : null, height)];
  };
  const lines = [];
  while (next.size) {
    const [start] = next.keys();
    const line = [];
    for (let at = start; next.has(at);) { line.push(place(at)); const to = next.get(at); next.delete(at); at = to; }
    if (line.length > 8) lines.push(line);
  }
  return lines;
}

const areaOf = (line) => line.reduce((sum, [x, y], at) => { const [nx, ny] = line[(at + 1) % line.length]; return sum + x * ny - nx * y; }, 0) / 2;
const unit = ([x, y]) => { const long = Math.hypot(x, y) || 1e-9; return [x / long, y / long]; };
const minus = ([ax, ay], [bx, by]) => [ax - bx, ay - by];
const turnOf = ([ax, ay], [bx, by]) => Math.atan2(ax * by - ay * bx, ax * bx + ay * by);

/** The same line with its points one unit apart. */
function evenly(line) {
  const longs = line.map((point, at) => Math.hypot(...minus(line[(at + 1) % line.length], point)));
  const total = longs.reduce((sum, value) => sum + value, 0);
  const count = Math.max(8, Math.round(total));
  const points = [];
  let [at, gone] = [0, 0];
  for (let i = 0; i < count; i += 1) {
    const goal = (i / count) * total;
    while (gone + longs[at] < goal && at < line.length - 1) { gone += longs[at]; at += 1; }
    const t = Math.min(1, (goal - gone) / (longs[at] || 1));
    const [[x, y], [nx, ny]] = [line[at], line[(at + 1) % line.length]];
    points.push([x + (nx - x) * t, y + (ny - y) * t]);
  }
  return points;
}

/** The corners of a line: where it turns at once, and not little by little. */
function cornersOf(points) {
  const count = points.length;
  const at = (i) => points[(i + count * 2) % count];
  const [close, wide] = count < 48 ? [1, 4] : [2, 6];
  const turns = points.map((_, i) => Math.abs(turnOf(minus(at(i - close), at(i - wide)), minus(at(i + wide), at(i + close)))));
  const corners = [];
  for (let i = 0; i < count; i += 1) {
    if (turns[i] < CORNER) continue;
    let peak = true;
    for (let k = 1; k <= wide && peak; k += 1) peak = turns[i] >= turns[(i + k) % count] - 1e-9 && turns[i] > turns[(i - k + count) % count] + 1e-9;
    if (peak) corners.push(i);
  }
  return corners;
}

/** A stretch without the tremor of its points: they go to where those next to them say, without it getting smaller. */
function steady(stretch, closed) {
  const count = stretch.length;
  if (count < 5) return stretch;
  let points = stretch;
  for (let round = 0; round < 48; round += 1) {
    const part = round % 2 ? -0.52 : 0.5;
    points = points.map(([x, y], at) => {
      if (!closed && (at === 0 || at === count - 1)) return [x, y];
      const [[px, py], [nx, ny]] = [points[(at + count - 1) % count], points[(at + 1) % count]];
      return [x + part * ((px + nx) / 2 - x), y + part * ((py + ny) / 2 - y)];
    });
  }
  return points;
}

/**
 * The way that a stretch goes at one of its points: that of the parabola closest
 * to the points around it, as many as there are before it turns.
 */
function wayAt(stretch, at, { closed = false, reach = 16 } = {}) {
  const count = stretch.length - (closed ? 1 : 0);
  const pick = (i) => stretch[closed ? ((i % count) + count) % count : i];
  const least = closed ? -Infinity : -at;
  const most = closed ? Infinity : count - 1 - at;
  let [from, to] = [Math.max(least, -4), Math.min(most, 4)];
  for (let r = 6; r <= reach; r += 2) {
    const [a, b] = [Math.max(least, -r), Math.min(most, r)];
    const [before, after] = [pick(at + a), pick(at + b)];
    const middle = pick(at + Math.round((a + b) / 2));
    if (Math.abs(turnOf(minus(middle, before), minus(after, middle))) > 0.3) break;
    [from, to] = [a, b];
  }
  const sums = [0, 0, 0, 0, 0];
  const with0 = [0, 0];
  const with1 = [0, 0];
  const with2 = [0, 0];
  for (let i = from; i <= to; i += 1) {
    const point = minus(pick(at + i), pick(at));
    for (let power = 0, value = 1; power < 5; power += 1, value *= i) sums[power] += value;
    for (const k of [0, 1]) { with0[k] += point[k]; with1[k] += i * point[k]; with2[k] += i * i * point[k]; }
  }
  const [n, s1, s2, s3, s4] = sums;
  // Of the three equations of the closest parabola, the one of its slope here.
  const det = n * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s2 * s3) + s2 * (s1 * s3 - s2 * s2);
  if (Math.abs(det) < 1e-6) return unit(minus(pick(at + to), pick(at + from)));
  return unit([0, 1].map((k) => (n * (with1[k] * s4 - s3 * with2[k]) - with0[k] * (s1 * s4 - s2 * s3) + s2 * (s1 * with2[k] - with1[k] * s2)) / det));
}

const bezierAt = ([a, b, c, d], t) => {
  const s = 1 - t;
  return [0, 1].map((k) => s * s * s * a[k] + 3 * s * s * t * b[k] + 3 * s * t * t * c[k] + t * t * t * d[k]);
};

/** How long the two handles of a curve are for it to pass as near as it can by the points in between. */
function handlesOver(stretch, from, to, out, back) {
  const [a, d] = [stretch[from], stretch[to]];
  const each = Math.max(1, Math.floor((to - from) / 24));
  const dot = -(out[0] * back[0] + out[1] * back[1]);
  let [aa, ab, bb, ax, bx] = [0, 0, 0, 0, 0];
  for (let i = from + each; i < to; i += each) {
    const t = (i - from) / (to - from);
    const s = 1 - t;
    const [b1, b2] = [3 * s * s * t, 3 * s * t * t];
    const [near, far] = [s * s * s + b1, t * t * t + b2];
    const gap = [0, 1].map((k) => stretch[i][k] - near * a[k] - far * d[k]);
    aa += b1 * b1; bb += b2 * b2; ab += b1 * b2 * dot;
    ax += b1 * (gap[0] * out[0] + gap[1] * out[1]);
    bx -= b2 * (gap[0] * back[0] + gap[1] * back[1]);
  }
  const det = aa * bb - ab * ab;
  return det > 1e-9 ? [(ax * bb - bx * ab) / det, (aa * bx - ab * ax) / det] : [0, 0];
}

/** The curve from one point of a stretch to another, if it passes by all those in between. */
function curveOver(stretch, from, to, ways, near) {
  const [a, d] = [stretch[from], stretch[to]];
  const chord = minus(d, a);
  const long = Math.hypot(...chord);
  let straight = true;
  for (let i = from + 1; i < to && straight; i += 1) straight = Math.abs(chord[0] * (stretch[i][1] - a[1]) - chord[1] * (stretch[i][0] - a[0])) <= near * long;
  if (straight) return [a, d];
  const [out, back] = [ways(from), ways(to)];
  const turn = Math.abs(turnOf(out, back));
  if (turn > 1.7) return null;
  let handles = handlesOver(stretch, from, to, out, back);
  // As long as the arc of a circle asks for, when no other fits.
  if (handles.some((handle) => handle < long * 0.05 || handle > long * 1.2)) handles = Array(2).fill(((to - from) * (turn > 0.01 ? (4 * Math.tan(turn / 4)) / turn : 1)) / 3);
  const curve = [a, [a[0] + out[0] * handles[0], a[1] + out[1] * handles[0]], [d[0] - back[0] * handles[1], d[1] - back[1] * handles[1]], d];
  const steps = Math.min(24, to - from);
  const around = Math.max(4, Math.ceil((to - from) / 20));
  for (let i = 1; i < steps; i += 1) {
    const [x, y] = bezierAt(curve, i / steps);
    const middle = from + Math.round(((to - from) * i) / steps);
    let best = Infinity;
    for (let k = Math.max(from, middle - around); k < Math.min(to, middle + around) && best > near; k += 1) {
      const [px, py] = stretch[k];
      const [sx, sy] = minus(stretch[k + 1], stretch[k]);
      const t = Math.max(0, Math.min(1, ((x - px) * sx + (y - py) * sy) / (sx * sx + sy * sy || 1)));
      best = Math.min(best, Math.hypot(x - px - sx * t, y - py - sy * t));
    }
    if (best > near) return null;
  }
  return curve;
}

/** A stretch in as few curves as it needs. */
function curvesOf(stretch, closed, near) {
  const known = new Map();
  const ways = (at) => known.get(at) || known.set(at, wayAt(stretch, at, { closed })).get(at);
  const curves = [];
  const last = stretch.length - 1;
  let before = 0;
  for (let from = 0; from < last;) {
    let [good, step] = [from + 1, 4];
    let curve = [stretch[from], stretch[good]];
    // Farther and farther while it fits, and then back to the farthest that does.
    let bad = last + 1;
    while (good < last) {
      const to = Math.min(last, Math.min(bad - 1, good + step));
      if (to <= good) break;
      const found = curveOver(stretch, from, to, ways, near);
      if (found) { good = to; curve = found; step *= 2; } else { bad = to; step = Math.max(1, Math.floor((to - good) / 2)); if (to - good <= 1) break; }
    }
    // The last one is only what was left: it shares its way with the one before.
    if (good === last && curves.length && last - from < (from - before) / 2) {
      const middle = Math.round((before + last) / 2);
      const pair = [curveOver(stretch, before, middle, ways, near), curveOver(stretch, middle, last, ways, near)];
      if (pair.every(Boolean)) { curves.splice(-1, 1, ...pair); break; }
    }
    curves.push(curve);
    [before, from] = [from, good];
  }
  return curves;
}

/** Where two straight ways meet, for the tip of a corner. */
function meeting([ax, ay], [ux, uy], [bx, by], [vx, vy]) {
  const cross = ux * vy - uy * vx;
  if (Math.abs(cross) < 0.2) return null;
  const t = ((bx - ax) * vy - (by - ay) * vx) / cross;
  return [ax + ux * t, ay + uy * t];
}

/** An outline: its curves, one after the other. A curve is four points, and a straight line two. */
function outlineOf(line, near) {
  const points = evenly(line);
  const count = points.length;
  const corners = cornersOf(points);
  if (!corners.length) { const round = steady(points, true); return curvesOf([...round, round[0]], true, near); }
  const at = (i) => points[((i % count) + count) % count];
  const runs = corners.map((corner, index) => {
    const following = corners[(index + 1) % corners.length] + (index + 1 === corners.length ? count : 0);
    const inner = [];
    for (let i = corner + 3; i <= following - 3; i += 1) inner.push(at(i));
    return inner.length < 3 ? [] : steady(inner, false);
  });
  // A corner is as sharp as the lines that make it, and not as the points of a picture let it be.
  const tips = corners.map((corner, index) => {
    const [before, after] = [runs[(index + runs.length - 1) % runs.length], runs[index]];
    if (before.length < 3 || after.length < 3) return at(corner);
    const tip = meeting(before.at(-1), wayAt(before, before.length - 1), after[0], wayAt(after, 0));
    return tip && Math.hypot(...minus(tip, at(corner))) < 3.5 ? tip : at(corner);
  });
  return runs.flatMap((run, index) => {
    const [from, to] = [tips[index], tips[(index + 1) % tips.length]];
    return run.length ? curvesOf([from, ...run, to], false, near) : [[from, to]];
  });
}

/** The points of an outline, for what is measured with it. */
const pointsOf = (outline) => outline.flatMap((curve) => (curve.length === 2 ? [curve[0]] : [0, 1, 2, 3].map((step) => bezierAt(curve, step / 4))));

const isInside = ([x, y], line) => {
  let inside = false;
  for (let i = 0, j = line.length - 1; i < line.length; j = i, i += 1) {
    const [[ax, ay], [bx, by]] = [line[i], line[j]];
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};

// ── What is on what ─────────────────────────────────────────────────────────

/** The label that is almost all around the picture, if there is one. */
function paperOf(labels, width, height) {
  const counts = new Map();
  const add = (at) => counts.set(labels[at], (counts.get(labels[at]) || 0) + 1);
  for (let x = 0; x < width; x += 1) { add(x); add((height - 1) * width + x); }
  for (let y = 0; y < height; y += 1) { add(y * width); add(y * width + width - 1); }
  const [[label, count]] = [...counts].sort((a, b) => b[1] - a[1]);
  return label !== NOTHING && count >= (width + height) * 2 * 0.85 ? label : null;
}

/**
 * The shapes, from the ones below to the ones on top. A shape goes on below
 * what is drawn on it, and is open where nothing is painted or where what is
 * seen inside is the shape that it is drawn on, as in the hole of an «O».
 *
 * `paper`: null to keep it; or what is of its colour inside a shape: «empty»,
 * «painted» or, when nobody says, whichever its place tells.
 */
function shapesOf(picture, width, height, { near, scale, paper = null, precise = NEAR }) {
  const { ids, patches } = patchesOf(picture, width, height, { near, scale });
  if (patches.length > MOST_SHAPES) return null;
  const sheet = paper && paperOf(picture.labels, width, height);
  const known = patches.map((patch) => {
    const lines = linesOf(picture, ids, { width, height, scale }, patch).map((line) => ({ line, area: areaOf(line) })).sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
    if (!lines.length) return null;
    const [outside, ...holes] = lines.map(({ line, area }) => { const outline = outlineOf(line, Math.max(NEAREST, scale * precise)); return { outline, points: pointsOf(outline), area: Math.abs(area) }; });
    const onEdge = patch.box[0] === 0 || patch.box[1] === 0 || patch.box[2] === width - 1 || patch.box[3] === height - 1;
    return {
      ...patch, outside, holes: holes.map((hole) => ({ ...hole, inside: [], open: false })), level: 0, below: null,
      label: sheet !== null && patch.label === sheet && onEdge ? NOTHING : patch.label,
    };
  }).filter(Boolean).sort((a, b) => b.outside.area - a.outside.area);
  known.forEach((patch, index) => {
    // The smallest of the larger ones that has it inside is the one that it is in.
    for (let i = index - 1; i >= 0 && !patch.in; i -= 1) {
      const hole = known[i].holes.find(({ points, area }) => area > patch.outside.area * 0.97 - 8 && isInside(patch.at, points));
      if (hole) { patch.in = { patch: known[i], hole }; hole.inside.push(patch); }
    }
  });
  if (sheet !== null) {
    for (const patch of known) {
      const inside = patch.holes.flatMap((hole) => hole.inside);
      const white = inside.filter(({ label }) => label === sheet);
      if (patch.label === NOTHING || !white.length) continue;
      // Letters have a hole or two and nothing else inside; what has more is painted in the colour of the paper.
      if (paper === 'empty' || (paper !== 'painted' && !patch.in?.patch.in && white.length === inside.length && white.length <= 3)) for (const one of white) one.label = NOTHING;
    }
  }
  for (const patch of known) {
    if (patch.in) {
      const { patch: outer, hole } = patch.in;
      if (hole.sees) Object.assign(patch, { level: outer.level - 1, seen: true });
      else if (!hole.open && outer.label !== NOTHING) Object.assign(patch, { level: outer.level + 1, below: outer.label });
    }
    for (const hole of patch.holes) {
      if (hole.inside.some(({ label }) => label === NOTHING)) hole.open = true;
      else if (patch.below !== null && hole.inside.length && hole.inside.every(({ label }) => label === patch.below)) Object.assign(hole, { open: true, sees: true });
    }
  }
  // What is open goes through all that is below it.
  for (const patch of known) {
    if (patch.label !== NOTHING || !patch.in) continue;
    for (let up = patch.in; up; up = up.patch.in) if (!up.hole.open) up.patch.holes.push({ outline: [...patch.outside.outline], open: true, inside: [], area: patch.outside.area, points: patch.outside.points });
  }
  return known.filter(({ label, seen }) => label !== NOTHING && !seen).sort((a, b) => a.level - b.level || b.outside.area - a.outside.area)
    .map(({ label, level, outside, holes }) => ({ label, level, area: outside.area, outlines: [outside.outline, ...holes.filter(({ open }) => open).map(({ outline }) => outline)] }));
}

/**
 * @param {{ data: Uint8Array, width: number, height: number, scale: number, paper?: null|'auto'|'empty'|'painted', outline?: boolean }} asked
 *   a picture that was made `scale` times larger. `outline`: only the shape of what is seen, whatever its colours
 */
function flatShapes({ data, width, height, scale, paper, outline }) {
  const picture = { data, width, height, scale, near: Math.max(2, Math.round(scale * 1.5)) };
  if (outline) {
    const labels = new Uint8Array(width * height).fill(NOTHING);
    const shares = new Uint8Array(width * height);
    for (let i = 0; i < labels.length; i += 1) { const alpha = data[i * 4 + 3]; if (alpha >= 128) labels[i] = 0; shares[i] = alpha >= 128 ? alpha : 255 - alpha; }
    return { shapes: shapesOf({ labels, shares, others: new Uint8Array(width * height) }, width, height, { ...picture, precise: NEAR_CUT }), colours: [[0, 0, 0]] };
  }
  const { colours, flat } = coloursOf(picture);
  if (!flat) return { shapes: null };
  return { shapes: shapesOf(labelsOf(picture, colours, picture.near), width, height, { near: picture.near, scale, paper }), colours };
}

if (!isMainThread && workerData?.data) parentPort.postMessage(flatShapes(workerData));

module.exports = { flatShapes };
