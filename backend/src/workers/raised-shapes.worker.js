'use strict';

/**
 * Flat shapes made solid (services/media/raised-shapes.js): each one gets its
 * depth, with rounded edges that catch the light, and what is drawn on another
 * shape stands out from it.
 */

const { isMainThread, parentPort, workerData } = require('node:worker_threads');
const earcut = require('earcut');

const FINE = 0.0003; // how far from its curve an edge may be, in parts of the whole
const ROUND = 3; // steps of a rounded edge
const CORNER = Math.cos((30 * Math.PI) / 180); // beyond this turn, the two sides of a corner have their own light
const LONGEST_MITER = 2;
const APART = 0.0006; // two points nearer than this are one: the way from one to the other says nothing
const STRETCH = 0.003; // of a ring, that tells the way that it goes at one of its points
const CLOSED = 1e-3; // what the triangles of a face may leave out of it
const SUNK = 0.004; // how much of a raised shape is inside the one below
const COVER = 0.012; // the sides take their colour from this far inside, where the picture is of the shape

const unit = ([x, y]) => { const long = Math.hypot(x, y) || 1e-9; return [x / long, y / long]; };
const lengthOf = (ring) => ring.reduce((sum, [x, y], at) => { const [nx, ny] = ring[(at + 1) % ring.length]; return sum + Math.hypot(nx - x, ny - y); }, 0);
const areaOf = (ring) => ring.reduce((sum, [x, y], at) => { const [nx, ny] = ring[(at + 1) % ring.length]; return sum + x * ny - nx * y; }, 0) / 2;

/** The points of an outline, more of them where it bends more. `long`: how long the whole drawing is. */
function ringOf(outline, place, long) {
  const points = outline.flatMap((curve) => {
    if (curve.length === 2) return [curve[0]];
    const [a, b, c, d] = curve;
    const ways = [[a, b], [b, c], [c, d]].map(([[px, py], [qx, qy]]) => Math.atan2(qy - py, qx - px));
    const turn = [0, 1].reduce((sum, i) => sum + Math.abs(Math.atan2(Math.sin(ways[i + 1] - ways[i]), Math.cos(ways[i + 1] - ways[i]))), 0);
    const round = Math.hypot(d[0] - a[0], d[1] - a[1]) / (2 * Math.sin(Math.min(turn, Math.PI) / 2) || 1e-9) / long;
    const step = Math.min(0.32, Math.max(0.06, 2 * Math.acos(Math.max(0, 1 - FINE / round))));
    const pieces = Math.max(1, Math.min(48, Math.ceil(turn / step)));
    return Array.from({ length: pieces }, (_, i) => {
      const [t, s] = [i / pieces, 1 - i / pieces];
      return [0, 1].map((k) => s * s * s * a[k] + 3 * s * s * t * b[k] + 3 * s * t * t * c[k] + t * t * t * d[k]);
    });
  }).map(place);
  const kept = [];
  for (const point of points) if (!kept.length || Math.hypot(point[0] - kept.at(-1)[0], point[1] - kept.at(-1)[1]) > APART) kept.push(point);
  while (kept.length > 3 && Math.hypot(kept[0][0] - kept.at(-1)[0], kept[0][1] - kept.at(-1)[1]) <= APART) kept.pop();
  return kept;
}

/** The triangles between some rings, each side of a ring in one of them: a solid to print has no opening. */
function fill(rings) {
  const holes = [];
  const flat = [];
  for (const ring of rings) {
    if (flat.length) holes.push(flat.length / 2);
    for (const [x, y] of ring) flat.push(x, y);
  }
  const triangles = earcut(flat, holes);
  const whole = earcut.deviation(flat, holes, 2, triangles) < CLOSED;
  // A point in line with the ones beside it is left out: it gets a triangle as thin as that.
  const used = new Set(triangles);
  let first = 0;
  for (const { length } of rings) {
    const next = (at) => first + ((at - first + 1) % length);
    for (let at = first; at < first + length; at += 1) {
      if (!used.has(at)) continue;
      for (let out = next(at); !used.has(out); out = next(out)) triangles.push(at, out, next(out));
    }
    first += length;
  }
  return { flat, triangles, whole };
}

/** How far an edge can go in at each point of some rings without meeting the other side. */
function roomIn(rings, most) {
  const cell = Math.max(most * 2.5, 0.004);
  const grid = new Map();
  const key = (x, y) => Math.floor(x / cell) * 73856093 + Math.floor(y / cell);
  rings.forEach((ring, r) => ring.forEach(([ax, ay], at) => {
    const [bx, by] = ring[(at + 1) % ring.length];
    const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / cell);
    let last = null;
    for (let i = 0; i <= steps; i += 1) {
      const t = steps ? i / steps : 0;
      const k = key(ax + (bx - ax) * t, ay + (by - ay) * t);
      if (k !== last) { (grid.get(k) || grid.set(k, []).get(k)).push([r, at, ax, ay, bx, by]); last = k; }
    }
  }));
  return rings.map((ring, r) => ring.map(([x, y], at) => {
    const [px, py] = ring[(at + ring.length - 1) % ring.length];
    const [nx, ny] = ring[(at + 1) % ring.length];
    const [wx, wy] = unit([nx - px, ny - py]);
    let room = most * 2.4;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (const [ring_, side, ax, ay, bx, by] of grid.get(key(x + dx * cell, y + dy * cell)) || []) {
          const apart = Math.abs(side - at);
          if (ring_ === r && (apart < 2 || apart > ring.length - 3)) continue;
          const [sx, sy] = [bx - ax, by - ay];
          const t = Math.max(0, Math.min(1, ((x - ax) * sx + (y - ay) * sy) / (sx * sx + sy * sy || 1)));
          const [ox, oy] = [ax + sx * t - x, ay + sy * t - y];
          const off = Math.hypot(ox, oy);
          // Only what is in front of it: what is solid is on the left of the way it goes.
          if (off > 1e-6 && (wx * oy - wy * ox) / off > 0.6) room = Math.min(room, off);
        }
      }
    }
    return Math.min(most, room / 2.4);
  })).map((rooms) => {
    // Little by little from one point to the next.
    const least = rooms.map((_, at) => [-2, -1, 0, 1, 2].reduce((low, k) => Math.min(low, rooms[(at + k + rooms.length * 2) % rooms.length]), Infinity));
    return least.map((_, at) => [-1, 0, 1].reduce((sum, k) => sum + least[(at + k + rooms.length) % rooms.length], 0) / 3);
  });
}

/** How a ring comes to each of its points and how it goes on, over a stretch of it that ends in no corner. */
function waysOf(ring) {
  const count = ring.length;
  const sides = ring.map(([x, y], at) => { const [nx, ny] = ring[(at + 1) % count]; return [nx - x, ny - y]; });
  const isCorner = ring.map((_, at) => { const [a, b] = [unit(sides[(at + count - 1) % count]), unit(sides[at])]; return a[0] * b[0] + a[1] * b[1] <= CORNER; });
  const over = (at, back) => {
    const way = [0, 0];
    for (let k = 0; k < count; k += 1) {
      const side = (at + (back ? -1 - k : k) + count * 2) % count;
      way[0] += sides[side][0]; way[1] += sides[side][1];
      if (Math.hypot(...way) >= STRETCH || isCorner[back ? side : (side + 1) % count]) break;
    }
    return unit(way);
  };
  return ring.map((_, at) => [over(at, true), over(at, false)]);
}

/** Where each point of a ring looks at, and how it moves for the whole ring to shrink evenly. */
function edgesOf(ring, rooms) {
  const ways = waysOf(ring);
  return ring.map((point, at) => {
    const [before, after] = ways[at].map(([x, y]) => [y, -x]);
    const middle = [before[0] + after[0], before[1] + after[1]];
    const reach = Math.min(LONGEST_MITER, 1 / Math.max(0.2, Math.hypot(...middle) / 2));
    const look = unit(middle);
    const smooth = before[0] * after[0] + before[1] * after[1] > CORNER;
    return { point, move: [look[0] * reach, look[1] * reach], room: rooms[at], looks: smooth ? [look] : [before, after] };
  });
}

/** Points, where they look at and how they join, growing as they come. */
class Mesh {
  constructor() { this.position = []; this.normal = []; this.uv = []; this.index = []; }

  point([x, y, z], [nx, ny, nz], [u, v]) {
    this.position.push(x, y, z); this.normal.push(nx, ny, nz); this.uv.push(u, v);
    return this.position.length / 3 - 1;
  }
}

/** One shape from `back` to `front`, with round edges in front, and also behind when that is seen. */
function raise(mesh, rings, { back, front, edge, behind }) {
  const outlines = roomIn(rings, Math.max(edge, COVER)).map((rooms, at) => edgesOf(rings[at], rooms));
  const inset = ({ point: [x, y], move: [mx, my] }, by) => [x - mx * by, y - my * by];
  // A face whose edge would cross itself has less of it, or none, before the solid stays open.
  const faceOf = (into) => fill(outlines.map((outline) => outline.map((one) => inset(one, into * Math.min(edge, one.room)))));
  let inner = faceOf(1);
  for (let less = 0; less < 3 && !inner.whole; less += 1) { edge = less < 2 ? edge / 2 : 0; inner = faceOf(1); }
  const quarter = edge ? Array.from({ length: ROUND + 1 }, (_, step) => (step / ROUND) * (Math.PI / 2)) : [0];
  // From the back to the front: how far in and how deep, in edges, and how much it looks to the sides.
  const profile = [
    ...(behind && edge ? quarter.map((angle) => ({ into: 1 - Math.sin(angle), from: back, deep: 1 - Math.cos(angle), side: Math.sin(angle), face: -Math.cos(angle) })) : [{ into: 0, from: back, deep: 0, side: 1, face: 0 }]),
    ...quarter.map((angle) => ({ into: 1 - Math.cos(angle), from: front, deep: Math.sin(angle) - 1, side: Math.cos(angle), face: Math.sin(angle) })),
  ];
  for (const outline of outlines) {
    // One column of points where the ring goes on, and two where it has a corner.
    const columns = outline.map((one) => {
      const own = Math.min(edge, one.room);
      return one.looks.map(([lx, ly]) => profile.map(({ into, from, deep, side, face }) => mesh.point([...inset(one, into * own), from + deep * own], [lx * side, ly * side, face], inset(one, one.room))));
    });
    columns.forEach((column, at) => {
      const [here, there] = [column.at(-1), columns[(at + 1) % columns.length][0]];
      for (let i = 1; i < profile.length; i += 1) mesh.index.push(here[i - 1], there[i - 1], there[i], here[i - 1], there[i], here[i]);
    });
  }
  for (const [z, face, into] of [[front, 1, 1], [back, -1, behind ? 1 : 0]]) {
    const { flat, triangles } = into ? inner : faceOf(0);
    const first = mesh.position.length / 3;
    for (let i = 0; i < flat.length; i += 2) mesh.point([flat[i], flat[i + 1], z], [0, 0, face], [flat[i], flat[i + 1]]);
    for (let i = 0; i < triangles.length; i += 3) {
      const [a, b, c] = triangles.slice(i, i + 3);
      const turnsLeft = (flat[b * 2] - flat[a * 2]) * (flat[c * 2 + 1] - flat[a * 2 + 1]) - (flat[c * 2] - flat[a * 2]) * (flat[b * 2 + 1] - flat[a * 2 + 1]) > 0;
      mesh.index.push(first + a, ...(turnsLeft === (face > 0) ? [first + b, first + c] : [first + c, first + b]));
    }
  }
}

/**
 * @param {{ shapes: Array<{ label: number, level: number, outlines: number[][][][] }>, width: number, height: number, depth?: number }} drawing
 *   the shapes of a picture of that size. `depth`: how thick it is, 1 as usual
 * @returns {{ parts: Array<{ label: number, position: Float32Array, normal: Float32Array, uv: Float32Array, index: Uint32Array }>, size: number[] }}
 *   one unit long at most, with its middle at zero; `uv` says where each point is in the picture
 */
function raisedShapes({ shapes, width, height, depth = 1 }) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { outlines } of shapes) for (const curve of outlines[0]) for (const [x, y] of [curve[0], curve.at(-1)]) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
  const [wide, high] = [box[2] - box[0], box[3] - box[1]];
  const long = Math.max(wide, high);
  const place = ([x, y]) => [(x - (box[0] + box[2]) / 2) / long, ((box[1] + box[3]) / 2 - y) / long];
  const solids = shapes.map(({ label, level, outlines }) => {
    // Outside to the left, holes to the right: what is solid is always on the same side.
    const rings = outlines.map((outline) => ringOf(outline, place, long)).filter((ring) => ring.length > 2).map((ring, at) => ((areaOf(ring) > 0) === (at === 0) ? ring : ring.reverse()));
    return { label, level, rings };
  }).filter(({ rings }) => rings.length);
  const most = Math.min(0.12, Math.max(0.03, (0.24 * Math.min(wide, high)) / long)) * depth;
  // Small letters and thin lines are not as deep as the large shapes: each colour has the depth that suits its own.
  const middle = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const depths = new Map();
  for (const label of new Set(solids.map((one) => one.label))) {
    const own = solids.filter((one) => one.label === label && one.level === 0).map(({ rings }) => ({
      side: Math.min(...[0, 1].map((k) => rings[0].reduce((top, point) => Math.max(top, point[k]), -Infinity) - rings[0].reduce((low, point) => Math.min(low, point[k]), Infinity))),
      stroke: (2 * rings.reduce((sum, ring) => sum + areaOf(ring), 0)) / rings.reduce((sum, ring) => sum + lengthOf(ring), 0),
    }));
    if (own.length) depths.set(label, Math.max(0.008, Math.min(most, middle(own.map(({ side }) => side)) * 0.9 * depth, middle(own.map(({ stroke }) => stroke)) * 2.6 * depth)));
  }
  const levels = solids.reduce((top, { level }) => Math.max(top, level), 0);
  const step = levels ? Math.min(most * 0.26, (most * 0.8) / levels) : 0;
  const parts = new Map();
  for (const { label, level, rings } of solids) {
    // All in line in front, each one as deep as it is.
    const front = step * level;
    const deep = depths.get(label) || most;
    const mesh = parts.get(label) || parts.set(label, new Mesh()).get(label);
    raise(mesh, rings, { back: level ? front - step - SUNK : -deep, front, edge: Math.min(0.009, (level ? step : deep) * (level ? 0.6 : 0.14)), behind: !level });
  }
  const back = Math.max(...solids.filter(({ level }) => !level).map(({ label }) => depths.get(label)));
  const half = (back - step * levels) / 2;
  const [cx, cy] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  return {
    size: [wide / long, high / long, back + step * levels],
    parts: [...parts].map(([label, { position, normal, uv, index }]) => ({
      label, position: Float32Array.from(position, (value, at) => (at % 3 === 2 ? value + half : value)), normal: Float32Array.from(normal), index: Uint32Array.from(index),
      uv: Float32Array.from(uv, (value, at) => (at % 2 ? (cy - value * long) / height : (cx + value * long) / width)),
    })),
  };
}

if (!isMainThread && workerData?.shapes) {
  const made = raisedShapes(workerData);
  parentPort.postMessage(made, made.parts.flatMap(({ position, normal, uv, index }) => [position, normal, uv, index].map(({ buffer }) => buffer)));
}

module.exports = { raisedShapes };
