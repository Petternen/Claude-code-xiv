/**
 * Builds terrain from the contour lines of a printed map.
 *
 * The lines are found by colour, thinned and joined across small gaps. Heights come from points the
 * user knows. Between two known heights the number of lines crossed must agree with the contour
 * interval; only then are the lines in between given a height, so a miscount can never pass unnoticed.
 */
import { CANOPY_UNIT } from './canopy';
import { apply, type Matrix } from './fit';
import { Cover, Species } from './landcover';
import type { XY } from './projection';
import { VOID, type Patch } from './terrain';

export interface Picture {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** North-up picture in UTM33 with square pixels. Alpha is 0 outside the photographed map. */
export interface Sheet extends Picture {
  west: number;
  north: number;
  res: number;
}

export interface Known {
  utm: XY;
  height: number;
}

export interface TerrainOptions {
  /** Metres between contour lines. */
  interval: number;
  /** 0–1: how faint a line may be. */
  sensitivity: number;
  /** Height given to trees in areas printed as forest; 0 for none. */
  treeHeight: number;
  species: Species;
}

/** Longest side worked on, in pixels. More costs time without finding more lines. */
const MAX_SIDE = 3200;

/** Ground covered by the picture, from its corners. */
export function footprint(p: { width: number; height: number }, toUtm: Matrix): { west: number; south: number; east: number; north: number } {
  const c = ([[0, 0], [p.width, 0], [0, p.height], [p.width, p.height]] as XY[]).map((q) => apply(toUtm, q));
  const [xs, ys] = [c.map((q) => q[0]), c.map((q) => q[1])];
  return { west: Math.min(...xs), south: Math.min(...ys), east: Math.max(...xs), north: Math.max(...ys) };
}

/** Straightens the picture: each output pixel is looked up in the photo with smooth interpolation. */
export function rectify(p: Picture, toPx: Matrix, toUtm: Matrix): Sheet {
  const f = footprint(p, toUtm);
  const span = Math.max(f.east - f.west, f.north - f.south);
  const native = Math.sqrt(((f.east - f.west) * (f.north - f.south)) / (p.width * p.height));
  const res = Math.max(native, span / MAX_SIDE);
  const width = Math.ceil((f.east - f.west) / res);
  const height = Math.ceil((f.north - f.south) / res);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, o = 0; y < height; y++)
    for (let x = 0; x < width; x++, o += 4) {
      const [u, v] = apply(toPx, [f.west + (x + 0.5) * res, f.north - (y + 0.5) * res]);
      const [fx, fy] = [u - 0.5, v - 0.5];
      const [ix, iy] = [Math.floor(fx), Math.floor(fy)];
      if (ix < 0 || iy < 0 || ix >= p.width - 1 || iy >= p.height - 1) continue;
      const [ax, ay] = [fx - ix, fy - iy];
      const i = (iy * p.width + ix) * 4;
      const w = p.width * 4;
      for (let k = 0; k < 3; k++)
        rgba[o + k] = (p.rgba[i + k] * (1 - ax) + p.rgba[i + 4 + k] * ax) * (1 - ay) + (p.rgba[i + w + k] * (1 - ax) + p.rgba[i + w + 4 + k] * ax) * ay;
      rgba[o + 3] = p.rgba[i + 3];
    }
  const sheet = { width, height, rgba, west: f.west, north: f.north, res };
  balance(sheet);
  return sheet;
}

const BLOCK = 8;

/**
 * Evens out the light of a photo and takes away the tint of a lamp, so white paper is white again.
 * Open ground is printed cream and glaciers white, about a tenth bluer. Which one the most common
 * colour is, shows in whether there is more paper on the blue or on the yellow side of it.
 */
function balance(s: Sheet): void {
  const bg = paper(s);
  const cells: [x: number, y: number, light: number, tint: number][] = [];
  for (let y = 0; y < bg.h; y += 2)
    for (let x = 0; x < bg.w; x += 2) {
      const i = (y * bg.w + x) * 3;
      if (s.rgba[(y * BLOCK * s.width + x * BLOCK) * 4 + 3] < 128) continue;
      const [r, b] = [bg.rgb[i], bg.rgb[i + 2]];
      if (r > 60) cells.push([x / bg.w - 0.5, y / bg.h - 0.5, r, b / r]);
    }
  if (cells.length < 100) return;
  // A slope through the brightest paper; what lies well below it is forest, water or the table.
  let plane = [0, 0, cells.map((c) => c[2]).sort((a, b) => a - b)[Math.floor(cells.length * 0.8)]];
  const at = (x: number, y: number) => plane[0] * x + plane[1] * y + plane[2];
  for (let turn = 0; turn < 12; turn++) {
    const near = cells.filter((c) => c[2] > at(c[0], c[1]) * (turn < 4 ? 0.8 : 0.92));
    const m = [0, 1, 2].map((i) => [0, 1, 2, 3].map((j) => near.reduce((t, c) => t + [c[0], c[1], 1][i] * [c[0], c[1], 1, c[2]][j], 0)));
    for (let c = 0; c < 3; c++)
      for (let r = 0; r < 3; r++) {
        if (r === c) continue;
        const f = m[r][c] / m[c][c];
        for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k];
      }
    const next = m.map((r, i) => r[3] / r[i]);
    if (!next.every(Number.isFinite)) break;
    plane = next;
  }
  const bright = cells.filter((c) => c[2] > at(c[0], c[1]) * 0.85).map((c) => c[3]);
  const share = (from: number, to: number) => bright.filter((t) => t >= from && t < to).length / bright.length;
  let [usual, most] = [1, 0];
  for (let t = 0.6; t < 1.3; t += 0.01) if (share(t - 0.015, t + 0.015) > most) [usual, most] = [t, share(t - 0.015, t + 0.015)];
  const cream = share(usual * 1.06, usual * 1.18) >= share(usual * 0.85, usual * 0.94) || usual < 0.93;
  const tint = Math.min(1.8, 1 / (usual * (cream ? 1.09 : 1)));
  // A clean scan needs nothing, and is left exactly as it is.
  const uneven = Math.abs(plane[0]) + Math.abs(plane[1]);
  if (uneven < 12 && plane[2] > 238 && Math.abs(tint - 1) < 0.05) return;
  for (let y = 0, o = 0; y < s.height; y++)
    for (let x = 0; x < s.width; x++, o += 4) {
      const f = 250 / Math.max(60, at(x / s.width - 0.5, y / s.height - 0.5));
      s.rgba[o] *= f;
      // Green lies between red and blue in the colour of lamps and daylight.
      s.rgba[o + 1] *= f * tint ** 0.3;
      s.rgba[o + 2] *= f * tint;
    }
}

/** Colour of the paper around each block, from its brightest pixels, so uneven light and shading cancel out. */
function paper(s: Sheet): { w: number; h: number; rgb: Float32Array } {
  const w = Math.ceil(s.width / BLOCK);
  const h = Math.ceil(s.height / BLOCK);
  const raw = new Float32Array(w * h * 3);
  const bins = new Uint16Array(256);
  for (let by = 0; by < h; by++)
    for (let bx = 0; bx < w; bx++)
      for (let k = 0; k < 3; k++) {
        bins.fill(0);
        let n = 0;
        for (let y = by * BLOCK; y < Math.min(s.height, (by + 1) * BLOCK); y++)
          for (let x = bx * BLOCK; x < Math.min(s.width, (bx + 1) * BLOCK); x++) {
            const o = (y * s.width + x) * 4;
            if (s.rgba[o + 3] > 127) [bins[s.rgba[o + k]]++, n++];
          }
        let v = 255;
        for (let left = n * 0.12; v > 0 && (left -= bins[v]) > 0; ) v--;
        raw[(by * w + bx) * 3 + k] = n ? v : 0;
      }
  const rgb = new Float32Array(raw.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let k = 0; k < 3; k++) {
        let [sum, n] = [0, 0];
        for (let j = -1; j <= 1; j++)
          for (let i = -1; i <= 1; i++) {
            if (x + i < 0 || y + j < 0 || x + i >= w || y + j >= h) continue;
            const v = raw[((y + j) * w + x + i) * 3 + k];
            if (v) [sum, n] = [sum + v, n + 1];
          }
        rgb[(y * w + x) * 3 + k] = n ? sum / n : 255;
      }
  return { w, h, rgb };
}

/** Marks pixels printed in contour brown, or in glacier blue where the paper around is white. */
function ink(s: Sheet, bg: ReturnType<typeof paper>, sensitivity: number): Uint8Array {
  const out = new Uint8Array(s.width * s.height);
  const limit = 0.34 - 0.24 * sensitivity;
  for (let y = 0, i = 0; y < s.height; y++)
    for (let x = 0; x < s.width; x++, i++) {
      const o = i * 4;
      if (s.rgba[o + 3] < 128) continue;
      const b = (((y / BLOCK) | 0) * bg.w + ((x / BLOCK) | 0)) * 3;
      const [pr, pg, pb] = [bg.rgb[b], bg.rgb[b + 1], bg.rgb[b + 2]];
      const dr = 1 - s.rgba[o] / pr;
      const dg = 1 - s.rgba[o + 1] / pg;
      const db = 1 - s.rgba[o + 2] / pb;
      // Brown takes most out of blue and least out of red. Black takes all three, red ink spares only red.
      const brown = db > limit && dr < 0.62 * db && dg < 0.93 * db && dg > dr + 0.03;
      const ice = pb > pr - 5 && pr > 200;
      const blue = ice && dr > limit && db < 0.45 * dr;
      if (brown || blue) out[i] = 1;
    }
  return out;
}

/** Zhang–Suen thinning to lines one pixel wide. */
function thin(a: Uint8Array, w: number, h: number): void {
  let live: number[] = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (a[y * w + x]) live.push(y * w + x);
  for (let x = 0; x < w; x++) a[x] = a[(h - 1) * w + x] = 0;
  for (let y = 0; y < h; y++) a[y * w] = a[y * w + w - 1] = 0;
  const ring = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1];
  for (let changed = true; changed; ) {
    changed = false;
    for (const pass of [0, 1]) {
      const drop: number[] = [];
      for (const i of live) {
        let [n, turns] = [0, 0];
        for (let k = 0; k < 8; k++) {
          const p = a[i + ring[k]];
          n += p;
          if (!p && a[i + ring[(k + 1) & 7]]) turns++;
        }
        if (n < 2 || n > 6 || turns !== 1) continue;
        const [N, E, S, W] = [a[i - w], a[i + 1], a[i + w], a[i - 1]];
        if (pass ? N && W && (E || S) : E && S && (N || W)) continue;
        drop.push(i);
      }
      if (drop.length) changed = true;
      for (const i of drop) a[i] = 0;
      live = live.filter((i) => a[i]);
    }
  }
}

/** Line number for every pixel (0 = none), and how many pixels each line has. */
export interface Lines {
  width: number;
  height: number;
  id: Int32Array;
  length: number[];
  /** Lines printed clearly thicker than the rest: every fifth contour. Null when the map does not show a difference. */
  thick: Uint8Array | null;
}

const REACH = 14;

/** Splits the thinned lines where they touch, drops specks and joins ends that point at each other. */
function trace(a: Uint8Array, w: number, h: number): Lines {
  const ring = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1];
  const cut: number[] = [];
  for (let i = w; i < a.length - w; i++) {
    if (!a[i]) continue;
    let turns = 0;
    for (let k = 0; k < 8; k++) if (!a[i + ring[k]] && a[i + ring[(k + 1) & 7]]) turns++;
    if (turns > 2) cut.push(i);
  }
  for (const i of cut) for (const k of [0, ...ring]) a[i + k] = 0;
  const id = new Int32Array(a.length);
  const parts: number[][] = [[]];
  for (let s = 0; s < a.length; s++) {
    if (!a[s] || id[s]) continue;
    const part = [s];
    id[s] = parts.length;
    for (let k = 0; k < part.length; k++)
      for (const r of ring) {
        const j = part[k] + r;
        if (a[j] && !id[j]) {
          id[j] = parts.length;
          part.push(j);
        }
      }
    if (part.length < 5) {
      for (const i of part) id[i] = 0;
    } else parts.push(part);
  }
  // Ends, with the direction the line was heading.
  const ends: { i: number; x: number; y: number; dx: number; dy: number; part: number }[] = [];
  for (let p = 1; p < parts.length; p++)
    for (const i of parts[p]) {
      let n = 0;
      for (const r of ring) if (id[i + r] === p) n++;
      if (n !== 1) continue;
      let [prev, at] = [-1, i];
      for (let k = 0; k < 9; k++) {
        const next = ring.map((r) => at + r).find((j) => id[j] === p && j !== prev && Math.max(Math.abs((j % w) - (prev % w)), Math.abs(((j / w) | 0) - ((prev / w) | 0))) !== (prev < 0 ? -1 : 1));
        if (next === undefined) break;
        [prev, at] = [at, next];
      }
      const [x, y] = [i % w, (i / w) | 0];
      const [bx, by] = [x - (at % w), y - ((at / w) | 0)];
      const len = Math.hypot(bx, by) || 1;
      ends.push({ i, x, y, dx: bx / len, dy: by / len, part: p });
    }
  const cell = new Map<number, number[]>();
  const key = (x: number, y: number) => ((y / REACH) | 0) * 100003 + ((x / REACH) | 0);
  ends.forEach((e, k) => cell.set(key(e.x, e.y), [...(cell.get(key(e.x, e.y)) ?? []), k]));
  const pairs: [number, number, number][] = [];
  ends.forEach((e, k) => {
    for (let j = -1; j <= 1; j++)
      for (let q = -1; q <= 1; q++)
        for (const o of cell.get(key(e.x + q * REACH, e.y + j * REACH)) ?? []) {
          if (o <= k) continue;
          const f = ends[o];
          const [vx, vy] = [f.x - e.x, f.y - e.y];
          const d = Math.hypot(vx, vy);
          if (d > REACH || !d) continue;
          const lead = (vx * e.dx + vy * e.dy) / d;
          const meet = -(vx * f.dx + vy * f.dy) / d;
          const least = d < 4 ? 0.3 : 0.8;
          if (lead < least || meet < least || -(e.dx * f.dx + e.dy * f.dy) < least - 0.1) continue;
          pairs.push([d * (3 - lead - meet), k, o]);
        }
  });
  const root = parts.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
  const used = new Set<number>();
  for (const [, p, q] of pairs.sort((x, y) => x[0] - y[0])) {
    if (used.has(p) || used.has(q)) continue;
    used.add(p).add(q);
    const [e, f] = [ends[p], ends[q]];
    const n = Math.max(Math.abs(f.x - e.x), Math.abs(f.y - e.y));
    // Never hop across, or run along, another line: on steep ground that would tie two heights together.
    let clear = true;
    for (let t = 1; t < n && clear; t++) {
      const i = Math.round(e.y + ((f.y - e.y) * t) / n) * w + Math.round(e.x + ((f.x - e.x) * t) / n);
      for (const r of [0, ...ring]) if (id[i + r] && id[i + r] !== e.part && id[i + r] !== f.part) clear = false;
    }
    if (!clear) continue;
    root[find(e.part)] = find(f.part);
    for (let t = 1; t < n; t++) {
      const i = Math.round(e.y + ((f.y - e.y) * t) / n) * w + Math.round(e.x + ((f.x - e.x) * t) / n);
      if (!id[i]) id[i] = e.part;
    }
  }
  const number = new Map<number, number>();
  const length = [0];
  for (let i = 0; i < id.length; i++) {
    if (!id[i]) continue;
    const r = find(id[i]);
    let n = number.get(r);
    if (n === undefined) {
      n = length.length;
      number.set(r, n);
      length.push(0);
    }
    id[i] = n;
    length[n]++;
  }
  return { width: w, height: h, id, length, thick: null };
}

export function findLines(s: Sheet, sensitivity: number): Lines {
  const a = ink(s, paper(s), sensitivity);
  const full = a.slice();
  thin(a, s.width, s.height);
  const l = trace(a, s.width, s.height);
  return { ...l, thick: thickLines(full, l) };
}

/** Separates thick and thin lines by the ink around them, split where the two groups differ the most. */
function thickLines(full: Uint8Array, l: Lines): Uint8Array | null {
  const { width: w, id, length } = l;
  const sum = new Float64Array(length.length);
  for (let i = 3 * w + 3; i < id.length - 3 * w - 3; i++) {
    if (!id[i]) continue;
    // Distance to bare paper along the narrowest of four directions.
    let least = 9;
    for (const d of [1, w, w + 1, w - 1]) {
      let n = 1;
      for (let k = 1; k <= 3 && full[i + d * k]; k++) n++;
      for (let k = 1; k <= 3 && full[i - d * k]; k++) n++;
      least = Math.min(least, n * (d === 1 || d === w ? 1 : 1.41));
    }
    sum[id[i]] += least;
  }
  const all = length.map((n, i) => ({ i, n, v: n ? sum[i] / n : 0 })).filter((e) => e.n >= 25).sort((a, b) => a.v - b.v);
  const total = all.reduce((t, e) => t + e.n, 0);
  const mass = all.reduce((t, e) => t + e.n * e.v, 0);
  let [n, m, best, cut] = [0, 0, 0, -1];
  all.forEach((e, k) => {
    [n, m] = [n + e.n, m + e.n * e.v];
    if (n >= total) return;
    const gap = n * (total - n) * (m / n - (mass - m) / (total - n)) ** 2;
    if (gap > best) [best, cut] = [gap, k];
  });
  if (cut < 0) return null;
  const mean = (list: typeof all) => list.reduce((t, e) => t + e.n * e.v, 0) / list.reduce((t, e) => t + e.n, 0);
  const [thin, thick] = [all.slice(0, cut + 1), all.slice(cut + 1)];
  const share = thick.reduce((t, e) => t + e.n, 0) / total;
  if (mean(thick) < 1.3 * mean(thin) || share < 0.06 || share > 0.4) return null;
  const middle = (mean(thick) + mean(thin)) / 2;
  const room = (mean(thick) - mean(thin)) * 0.12;
  // 1 = thin, 2 = thick, 0 = too close to call.
  const out = new Uint8Array(length.length);
  for (const e of all) out[e.i] = e.v > middle + room ? 2 : e.v < middle - room ? 1 : 0;
  return out;
}

/** Lines met on the way from one pixel to another, in order, without repeats of the same line in a row. */
function crossings(l: Lines, x0: number, y0: number, x1: number, y1: number, where?: number[]): number[] {
  const n = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 1.5);
  const out: number[] = [];
  let [px, py] = [Math.round(x0), Math.round(y0)];
  const add = (x: number, y: number) => {
    const v = l.id[y * l.width + x];
    if (v && out[out.length - 1] !== v) {
      out.push(v);
      where?.push(Math.hypot(x - x0, y - y0));
    }
  };
  add(px, py);
  for (let i = 1; i <= n; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / n);
    const y = Math.round(y0 + ((y1 - y0) * i) / n);
    if (x === px && y === py) continue;
    // A diagonal step could slip between two diagonal pixels of a line.
    if (x !== px && y !== py && !l.id[y * l.width + x]) add(x, py);
    add(x, y);
    [px, py] = [x, y];
  }
  return out;
}

export interface Levelled {
  /** Height per line, NaN when unknown. */
  height: Float64Array;
  /** How many uncertain steps each height rests on; 0 for those counted between two known heights. */
  depth: Uint16Array;
  /** Share of the total line length that has a height. */
  share: number;
  /** For each known point: the line it sits on (0 for a spot height) and how many counts agree with it. */
  points: { line: number; agree: number; differ: number }[];
}

const SNAP = 9;
const LEAST_GUESS = 12;

/** Gives heights to lines by counting between known ones. */
export function level(l: Lines, s: { west: number; north: number; res: number }, known: Known[], interval: number): Levelled {
  const { width: w, height: h, id, length, thick } = l;
  const n = length.length;
  /** Every fifth line is printed thick, which exposes a missed or extra line in a count. */
  const suits = (line: number, v: number) => !thick?.[line] || (Math.round(v / interval) % 5 === 0) === (thick[line] === 2);
  const height = new Float64Array(n).fill(NaN);
  const depth = new Uint16Array(n);
  let steps = 0;
  const at = known.map((k) => {
    const x = Math.min(w - 1, Math.max(0, Math.round((k.utm[0] - s.west) / s.res - 0.5)));
    const y = Math.min(h - 1, Math.max(0, Math.round((s.north - k.utm[1]) / s.res - 0.5)));
    let [line, near] = [0, SNAP + 1];
    if (Math.abs(k.height / interval - Math.round(k.height / interval)) < 1e-6)
      for (let j = -SNAP; j <= SNAP; j++)
        for (let i = -SNAP; i <= SNAP; i++) {
          const d = Math.hypot(i, j);
          if (d < near && x + i >= 0 && y + j >= 0 && x + i < w && y + j < h && id[(y + j) * w + x + i]) [line, near] = [id[(y + j) * w + x + i], d];
        }
    return { x, y, line, agree: 0, differ: 0 };
  });
  known.forEach((k, i) => at[i].line && (height[at[i].line] = k.height));

  const votes = new Map<number, Map<number, number>>();
  const vote = (line: number, v: number, weight = 1) => {
    const m = votes.get(line) ?? new Map<number, number>();
    m.set(v, (m.get(v) ?? 0) + weight);
    votes.set(line, m);
  };
  /** Fills in the lines between two heights when their number is exactly right and none repeats. */
  const between = (a: number, b: number, mid: number[], weight = 1): boolean | null => {
    if (new Set(mid).size !== mid.length) return null;
    const up = b > a ? 1 : -1;
    const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
    const first = Math.floor(lo / interval + 1e-6) + 1;
    const last = Math.ceil(hi / interval - 1e-6) - 1;
    if (last - first + 1 !== mid.length || (a === b && mid.length)) return false;
    const values = mid.map((_, i) => (up > 0 ? first + i : last - i) * interval);
    if (!mid.every((line, i) => suits(line, values[i]))) return false;
    mid.forEach((line, i) => vote(line, values[i], weight));
    return true;
  };
  const settle = (least: number): boolean => {
    let any = false;
    for (const [line, m] of votes) {
      if (!Number.isNaN(height[line])) continue;
      let [sum, best, top] = [0, 0, 0];
      for (const [v, c] of m) {
        sum += c;
        if (c > top) [best, top] = [v, c];
      }
      if (top >= least && top >= 0.8 * sum) [height[line], depth[line], any] = [best, steps, true];
    }
    return any;
  };

  const pixels: number[][] = at.map((p) => (p.line ? [] : [p.y * w + p.x]));
  const wanted = new Map<number, number[]>();
  at.forEach((p, i) => p.line && wanted.set(p.line, pixels[i]));
  for (let i = 0; i < id.length; i++) wanted.get(id[i])?.push(i);
  at.forEach((p, i) => (pixels[i] = p.line ? wanted.get(p.line)! : pixels[i]));

  // Straight counts between every pair of known points, from many places along the lines they sit on.
  for (let a = 0; a < at.length; a++)
    for (let b = a + 1; b < at.length; b++) {
      if (at[a].line && at[a].line === at[b].line) {
        if (known[a].height !== known[b].height) [at[a].differ, at[b].differ] = [at[a].differ + 1, at[b].differ + 1];
        continue;
      }
      let [yes, no] = [0, 0];
      const [pa, pb] = pixels[a].length > 1 || pixels[b].length <= 1 ? [pixels[a], pixels[b]] : [pixels[b], pixels[a]];
      const swap = pa !== pixels[a];
      const step = Math.max(1, Math.floor(pa.length / 60));
      const stepB = Math.max(1, Math.floor(pb.length / 400));
      for (let k = 0; k < pa.length; k += step) {
        const [x, y] = [pa[k] % w, (pa[k] / w) | 0];
        let [to, d] = [pb[0], Infinity];
        for (let q = 0; q < pb.length; q += stepB) {
          const e = (pb[q] % w) - x;
          const f = ((pb[q] / w) | 0) - y;
          if (e * e + f * f < d) [to, d] = [pb[q], e * e + f * f];
        }
        const [la, lb] = swap ? [at[b].line, at[a].line] : [at[a].line, at[b].line];
        const list = crossings(l, x, y, to % w, (to / w) | 0).filter((v) => v !== la && v !== lb);
        const r = between(known[swap ? b : a].height, known[swap ? a : b].height, list);
        if (r) yes++;
        else if (r === false) no++;
      }
      if (yes > 0 && yes >= 0.15 * (yes + no)) [at[a].agree, at[b].agree] = [at[a].agree + 1, at[b].agree + 1];
      else if (yes + no) [at[a].differ, at[b].differ] = [at[a].differ + 1, at[b].differ + 1];
    }
  settle(1);
  votes.clear();

  // Then sweep the whole map in four directions until nothing new can be concluded.
  const paths: [number, number, number, number][] = [];
  for (let y = 0; y < h; y += 2) paths.push([0, y, w - 1, y]);
  for (let x = 0; x < w; x += 2) paths.push([x, 0, x, h - 1]);
  for (let c = -h; c < w; c += 3) {
    const [x0, x1] = [Math.max(0, c), Math.min(w - 1, c + h - 1)];
    if (x1 > x0) paths.push([x0, x0 - c, x1, x1 - c], [x0, h - 1 - (x0 - c), x1, h - 1 - (x1 - c)]);
  }
  const sweeps = paths.map((p) => {
    const where: number[] = [];
    return { list: crossings(l, ...p, where), where };
  });
  /**
   * Continues past the last known line in the direction the ground was heading, up to the next thick
   * line. That line must come exactly where the interval says, and the lines must be evenly spaced:
   * over a ridge or a valley floor the slope turns, and there the gap is wider.
   */
  const onward = ({ list, where }: { list: number[]; where: number[] }, i: number, d: 1 | -1) => {
    const h0 = height[list[i]];
    const before = height[list[i - d]];
    if (Math.abs(Math.abs(h0 - before) - interval) > 1e-6) return;
    const step = h0 - before;
    const gaps = [Math.abs(where[i] - where[i - d])];
    const lines: number[] = [];
    for (let k = i + d; k >= 0 && k < list.length && lines.length < 6; k += d) {
      const line = list[k];
      const v = h0 + step * (lines.length + 1);
      if (line === list[i] || line === list[i - d] || lines.includes(line) || !suits(line, v)) return;
      if (!Number.isNaN(height[line]) && height[line] !== v) return;
      gaps.push(Math.abs(where[k] - where[k - d]));
      lines.push(line);
      if (thick![line] !== 2) continue;
      const usual = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
      if (Math.max(...gaps) > 2.5 * usual + 3) return;
      lines.forEach((q, n) => vote(q, h0 + step * (n + 1)));
      return;
    }
  };
  const own = new Set(at.map((p) => p.line));
  // Whatever is taken away below gets another chance, now counted from the heights that held up.
  for (let turn = 0; turn < 4; turn++) {
    // Counting between two known heights is safest, so it always goes first; `onward` only when that is exhausted.
    let guess = false;
    for (let round = 0; round < 150; round++) {
      votes.clear();
      for (const s of sweeps) {
        const { list } = s;
        let from = -1;
        for (let i = 0; i < list.length; i++) {
          if (Number.isNaN(height[list[i]])) continue;
          if (from >= 0 && i - from > 1) between(height[list[from]], height[list[i]], list.slice(from + 1, i));
          if (guess && thick && i > 0 && Number.isNaN(height[list[i + 1]])) onward(s, i, 1);
          if (guess && thick && i < list.length - 1 && Number.isNaN(height[list[i - 1]])) onward(s, i, -1);
          from = i;
        }
      }
      for (const [i, p] of at.entries()) {
        if (p.line) continue;
        for (let k = 0; k < 48; k++) {
          const a = (k / 48) * 2 * Math.PI;
          const r = Math.min(400, w, h);
          const x = Math.min(w - 1, Math.max(0, p.x + Math.cos(a) * r));
          const y = Math.min(h - 1, Math.max(0, p.y + Math.sin(a) * r));
          const list = crossings(l, p.x, p.y, x, y);
          const j = list.findIndex((v) => !Number.isNaN(height[v]));
          if (j > 0) between(known[i].height, height[list[j]], list.slice(0, j));
        }
      }
      // The best supported guesses first: they often settle the doubtful ones by plain counting.
      const most = guess ? Math.max(0, ...[...votes.values()].map((m) => Math.max(...m.values()))) : 0;
      if (guess) steps++;
      const tries = guess ? [0.5, 0.25, 0.1, 0].map((f) => Math.max(LEAST_GUESS, most * f)) : [3];
      if (tries.some((least) => settle(least))) guess = false;
      else if (guess || !thick) break;
      else guess = true;
    }
    // Neighbours more than one interval apart cannot both be right. Lines that mostly disagree lose their height.
    for (let round = 0; round < 8; round++) {
      const good = new Float64Array(n);
      const bad = new Float64Array(n);
      for (const { list, where } of sweeps)
        for (let i = 1; i < list.length; i++) {
          const [a, b] = [list[i - 1], list[i]];
          const d = Math.abs(height[a] - height[b]);
          if (Number.isNaN(d) || where[i] - where[i - 1] < 4) continue;
          const t = d > interval * 1.01 ? bad : good;
          t[a]++;
          t[b]++;
        }
      let any = false;
      for (let i = 1; i < n; i++)
        if (!own.has(i) && !Number.isNaN(height[i]) && bad[i] > 0.4 * (good[i] + bad[i])) [height[i], any] = [NaN, true];
      if (!any) break;
    }
  }
  let [sum, done] = [0, 0];
  for (let i = 1; i < n; i++) {
    sum += length[i];
    if (!Number.isNaN(height[i])) done += length[i];
  }
  return { height, depth, share: sum ? done / sum : 0, points: at.map(({ line, agree, differ }) => ({ line, agree, differ })) };
}

/** Smoothest surface through the fixed cells, solved coarse to fine. `fixed` is NaN where the height is unknown. */
export function interpolate(fixed: Float32Array, inside: Uint8Array, w: number, h: number): Float32Array {
  let start: Float32Array;
  const [cw, ch] = [(w + 1) >> 1, (h + 1) >> 1];
  if (Math.min(w, h) > 8) {
    const f = new Float32Array(cw * ch).fill(NaN);
    const m = new Uint8Array(cw * ch);
    const c = new Uint8Array(cw * ch);
    for (let y = 0, i = 0; y < h; y++)
      for (let x = 0; x < w; x++, i++) {
        const o = (y >> 1) * cw + (x >> 1);
        if (inside[i]) m[o] = 1;
        if (Number.isNaN(fixed[i])) continue;
        f[o] = c[o] ? f[o] + (fixed[i] - f[o]) / (c[o] + 1) : fixed[i];
        c[o]++;
      }
    const coarse = interpolate(f, m, cw, ch);
    start = new Float32Array(w * h);
    for (let y = 0, i = 0; y < h; y++)
      for (let x = 0; x < w; x++, i++) {
        const [gx, gy] = [Math.max(0, x / 2 - 0.25), Math.max(0, y / 2 - 0.25)];
        const [ix, iy] = [Math.min(cw - 1, gx | 0), Math.min(ch - 1, gy | 0)];
        const [jx, jy] = [Math.min(cw - 1, ix + 1), Math.min(ch - 1, iy + 1)];
        const [ax, ay] = [gx - ix, gy - iy];
        start[i] = (coarse[iy * cw + ix] * (1 - ax) + coarse[iy * cw + jx] * ax) * (1 - ay) + (coarse[jy * cw + ix] * (1 - ax) + coarse[jy * cw + jx] * ax) * ay;
      }
  } else {
    let [sum, n] = [0, 0];
    for (const v of fixed) if (!Number.isNaN(v)) [sum, n] = [sum + v, n + 1];
    start = new Float32Array(w * h).fill(n ? sum / n : 0);
  }
  for (let i = 0; i < fixed.length; i++) if (!Number.isNaN(fixed[i])) start[i] = fixed[i];
  const rounds = w * h > 4e5 ? 40 : 80;
  for (let r = 0; r < rounds; r++) {
    const over = r < 4 ? 1 : 1.6;
    for (const odd of [0, 1])
      for (let y = 0; y < h; y++)
        for (let x = (y + odd) & 1; x < w; x += 2) {
          const i = y * w + x;
          if (!inside[i] || !Number.isNaN(fixed[i])) continue;
          let [sum, n] = [0, 0];
          if (x > 0 && inside[i - 1]) [sum, n] = [sum + start[i - 1], n + 1];
          if (x < w - 1 && inside[i + 1]) [sum, n] = [sum + start[i + 1], n + 1];
          if (y > 0 && inside[i - w]) [sum, n] = [sum + start[i - w], n + 1];
          if (y < h - 1 && inside[i + w]) [sum, n] = [sum + start[i + w], n + 1];
          if (n) start[i] += over * (sum / n - start[i]);
        }
  }
  return start;
}

/** Reads forest, water and glacier from the paper colour, judged against the map's own open ground. */
function coverFrom(bg: ReturnType<typeof paper>): Uint8Array {
  const { w, h, rgb } = bg;
  const raw = new Uint8Array(w * h);
  for (let i = 0; i < raw.length; i++) {
    const [r, g, b] = [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]];
    if (b > r + 22 && b > 120) raw[i] = Cover.Water;
    else if (g > r + 6 && g > b + 28) raw[i] = Cover.Forest;
    else if (r > 215 && Math.abs(r - b) < 6 && Math.abs(r - g) < 6) raw[i] = Cover.Glacier;
  }
  // The most common answer among the neighbours removes text and symbols.
  const out = new Uint8Array(raw.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const n = new Uint8Array(6);
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (raw[(y + j) * w + x + i] !== undefined && x + i >= 0 && x + i < w) n[raw[(y + j) * w + x + i]]++;
      out[y * w + x] = n.indexOf(Math.max(...n));
    }
  // Borders of parks and municipalities are green too, but a forest has room for a whole 5 × 5 square.
  const wood = new Uint8Array(out.length);
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      let n = 0;
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) n += Number(out[(y + j) * w + x + i] === Cover.Forest);
      if (n >= 24) for (let j = -2; j <= 2; j++) wood.fill(1, (y + j) * w + x - 2, (y + j) * w + x + 3);
    }
  return out.map((c, i) => (c === Cover.Forest && !wood[i] ? Cover.Open : c));
}

/** The finished terrain as a square, with nothing outside the edge of the map. */
export function terrainFrom(s: Sheet, l: Lines, lev: Levelled, known: Known[], o: TerrainOptions): Patch {
  const span = Math.max(s.width, s.height);
  const size = Math.min(1200, span);
  const k = span / size;
  const fixed = new Float32Array(size * size).fill(NaN);
  const count = new Uint8Array(size * size);
  const inside = new Uint8Array(size * size);
  const cover = new Uint8Array(size * size);
  const bg = paper(s);
  const classes = coverFrom(bg);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const [sx, sy] = [Math.floor((x + 0.5) * k), Math.floor((y + 0.5) * k)];
      if (sx >= s.width || sy >= s.height || s.rgba[(sy * s.width + sx) * 4 + 3] < 128) continue;
      inside[y * size + x] = 1;
      cover[y * size + x] = classes[((sy / BLOCK) | 0) * bg.w + ((sx / BLOCK) | 0)];
    }
  const put = (sx: number, sy: number, v: number, only = false) => {
    const i = Math.min(size - 1, Math.floor(sy / k)) * size + Math.min(size - 1, Math.floor(sx / k));
    if (only || !count[i]) fixed[i] = v;
    else fixed[i] += (v - fixed[i]) / (count[i] + 1);
    count[i] = Math.min(255, count[i] + 1);
  };
  for (let y = 0, i = 0; y < s.height; y++)
    for (let x = 0; x < s.width; x++, i++) {
      const v = lev.height[l.id[i]];
      if (l.id[i] && !Number.isNaN(v)) put(x + 0.5, y + 0.5, v);
    }
  known.forEach((p, i) => !lev.points[i].line && put((p.utm[0] - s.west) / s.res, (s.north - p.utm[1]) / s.res, p.height, true));
  const heights = interpolate(fixed, inside, size, size);
  flattenLakes(heights, cover, inside, size, o.interval);
  const canopy = new Uint8Array(size * size);
  const species = new Uint8Array(size * size);
  for (let i = 0; i < heights.length; i++) {
    if (!inside[i]) heights[i] = VOID;
    else if (cover[i] === Cover.Forest) {
      canopy[i] = Math.round(o.treeHeight / CANOPY_UNIT);
      species[i] = o.species;
    }
  }
  const res = s.res * k;
  return { half: (size * res) / 2, size, res, west: s.west, north: s.north, heights, cover, canopy, species };
}

/** A lake is level: give each one the lowest height found in it. Rivers, which slope, are left alone. */
function flattenLakes(h: Float32Array, cover: Uint8Array, inside: Uint8Array, n: number, interval: number): void {
  const seen = new Uint8Array(h.length);
  for (let s = 0; s < h.length; s++) {
    if (seen[s] || !inside[s] || cover[s] !== Cover.Water) continue;
    const lake = [s];
    seen[s] = 1;
    for (let k = 0; k < lake.length; k++) {
      const i = lake[k];
      const x = i % n;
      for (const j of [x ? i - 1 : -1, x < n - 1 ? i + 1 : -1, i - n, i + n])
        if (j >= 0 && j < h.length && !seen[j] && cover[j] === Cover.Water) {
          seen[j] = 1;
          lake.push(j);
        }
    }
    const z = lake.map((i) => h[i]).sort((a, b) => a - b);
    const low = z[Math.floor(z.length * 0.1)];
    if (z[Math.floor(z.length * 0.9)] - low < interval * 1.5) for (const i of lake) h[i] = low;
  }
}

/** The line whose height most needs a check: long, and resting on many uncertain steps. */
export function doubtful(l: Lines, lev: Levelled, skip: Set<number>): { line: number; x: number; y: number; height: number } | null {
  let [line, most] = [0, 0];
  for (let i = 1; i < l.length.length; i++) {
    if (Number.isNaN(lev.height[i]) || skip.has(i) || l.length[i] < 80 || !lev.depth[i]) continue;
    // Thick lines usually have their height printed on them.
    const v = lev.depth[i] * Math.sqrt(l.length[i]) * (l.thick?.[i] === 2 ? 3 : 1);
    if (v > most) [line, most] = [i, v];
  }
  if (!line) return null;
  const cells: number[] = [];
  l.id.forEach((v, i) => v === line && cells.push(i));
  // Pixels come row by row, so the middle one lies on the line and away from its ends.
  const at = cells[cells.length >> 1];
  return { line, x: at % l.width, y: (at / l.width) | 0, height: lev.height[line] };
}
