/**
 * Renders the view from one point by tracing every compass direction outwards through the elevation
 * levels. Visibility, earth curvature and atmospheric refraction are exact per column, and the result
 * is an ordinary 360° image, so it displays smoothly even on modest phones.
 */
import { lightAt, type Light, type RGB, type SunPosition } from '../geo/sun';
import { canopyAt, CANOPY_UNIT, crownMap, HOUSE_MARK } from '../geo/canopy';
import { classAt, Cover, type CoverImage } from '../geo/landcover';
import { directionProjector, type LatLon } from '../geo/projection';
import { heightAt, type Level } from '../geo/terrain';

const DEG = 180 / Math.PI;
const EARTH_RADIUS = 6371000;
const REFRACTION = 0.13;
/** Apparent drop below the tangent plane is DROP * distance². */
export const DROP = (1 - REFRACTION) / (2 * EARTH_RADIUS);
const MAX_RANGE = 250000;
const MIN_PITCH = -90;
/** Below this pitch the picture is stored at reduced vertical resolution. */
const FINE_FROM = -25;
const COARSE = 0.4;

export type Style = 'natural' | 'digital' | 'map';

export interface Options {
  eyeHeight: number;
  style: Style;
  /** Trees and buildings stand up from the ground at their measured height. */
  trees: boolean;
  /** Colours trees by height instead of by species. */
  treeHeights: boolean;
  /** Where the sun stands, or null for a fixed, pleasant light. */
  sun: SunPosition | null;
}

export const DEFAULTS: Options = { eyeHeight: 1.7, style: 'natural', trees: true, treeHeights: false, sun: null };

/** Colour scale for tree heights: metres and RGB. */
export const TREE_SCALE: [number, number, number, number][] = [
  [0, 68, 40, 120],
  [6, 52, 96, 160],
  [12, 34, 150, 138],
  [18, 110, 196, 88],
  [24, 250, 220, 60],
  [30, 240, 110, 50],
];

export interface MapImage {
  size: number;
  rgba: Uint8ClampedArray;
}

export interface SceneData {
  origin: LatLon;
  levels: Level[];
  /** Same order and extent as `levels`. */
  covers: (CoverImage | null)[];
  maps: (MapImage | null)[];
  /** Tree and building heights, where loaded. */
  canopies?: (Uint8Array | null)[];
  species?: (CoverImage | null)[];
}

export interface Layout {
  width: number;
  coarseRows: number;
  rows: number;
  topPitch: number;
}

export function layoutFor(width: number, topPitch: number): Layout {
  const perDeg = width / 360;
  const coarseRows = Math.round((FINE_FROM - MIN_PITCH) * perDeg * COARSE);
  const rows = coarseRows + Math.ceil((topPitch - FINE_FROM) * perDeg);
  return { width, coarseRows, rows, topPitch: FINE_FROM + (rows - coarseRows) / perDeg };
}

/** Continuous row, counted from the bottom, for a pitch in degrees. Mirrored in the display shader. */
export const rowAt = (l: Layout, pitch: number) =>
  pitch < FINE_FROM
    ? ((pitch - MIN_PITCH) / (FINE_FROM - MIN_PITCH)) * l.coarseRows
    : l.coarseRows + ((pitch - FINE_FROM) * l.width) / 360;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Value of a grid at a position, blended between the four nearest cells and held at the edges. */
function sample(l: Level, m: Float32Array, x: number, y: number): number {
  const fx = Math.min(l.size - 1.001, Math.max(0, (x - l.west) / l.res - 0.5));
  const fy = Math.min(l.size - 1.001, Math.max(0, (l.north - y) / l.res - 0.5));
  const i = (fy | 0) * l.size + (fx | 0);
  const [ax, ay] = [fx % 1, fy % 1];
  return (m[i] * (1 - ax) + m[i + 1] * ax) * (1 - ay) + (m[i + l.size] * (1 - ax) + m[i + l.size + 1] * ax) * ay;
}

function hash(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let ax = x - ix;
  let ay = y - iy;
  ax = ax * ax * (3 - 2 * ax);
  ay = ay * ay * (3 - 2 * ay);
  const a = hash(ix, iy);
  const b = hash(ix + 1, iy);
  const c = hash(ix, iy + 1);
  const d = hash(ix + 1, iy + 1);
  return a + (b - a) * ax + (c - a + (a - b - c + d) * ax) * ay;
}

/**
 * Two-octave noise with a feature size that follows `size`. Blending between fixed powers of two
 * keeps the pattern anchored to the ground; a continuously varying scale would smear it radially.
 */
function detail(x: number, y: number, size: number): number {
  const lod = Math.log2(size);
  const k = Math.floor(lod);
  const f = lod - k;
  const s = 2 ** k;
  const a = noise(x / s, y / s);
  const b = noise(x / (2 * s), y / (2 * s));
  const c = noise(x / (4 * s), y / (4 * s));
  return (a * (1 - f) + b + c * f) / 2;
}

/** The fixed light: afternoon sun, low enough for shadows to show the shape of the land. */
export const SUN: SunPosition = { az: 225, el: 32 };
/** Tree crowns depend only on the measurements, so they survive a change of light or height. */
const crownMaps = new WeakMap<Uint8Array, Uint8Array>();
const SPECIES_COLOUR: readonly (readonly number[])[] = [
  [78, 100, 54], // unknown
  [62, 78, 44], // spruce: dark green
  [94, 102, 60], // pine: greyer, warmer
  [122, 134, 60], // broadleaf: light yellow-green
];
const HOUSE = [176, 160, 146] as const;

const GAME = {
  water: [38, 150, 214],
  snow: [246, 250, 255],
  cliff: [122, 112, 134],
  peak: [206, 208, 222],
  rock: [160, 152, 164],
  heath: [178, 176, 92],
  grass: [128, 200, 84],
  field: [238, 210, 92],
  town: [226, 188, 160],
  floor: [96, 158, 72],
  trees: [
    [232, 116, 84], // house
    [28, 122, 88],
    [84, 142, 70],
    [156, 204, 64],
  ],
  haze: [168, 218, 246],
} as const;

/** Colours of the game-like sky. They take on the evening colours too, but keep some of their own. */
export function gameSky(el: number): { haze: RGB; top: RGB } {
  const light = lightAt(el);
  const evening = 0.75 * (1 - clamp01((el - 2) / 18));
  const mix = (a: readonly number[], b: RGB) => a.map((v, k) => v + (b[k] - v) * evening) as RGB;
  return { haze: mix(GAME.haze, light.haze), top: mix([41, 117, 237], light.top) };
}

/**
 * The most rewarding direction to look first: far views and a varied skyline across a 40° window.
 * Takes the horizon as evenly spaced samples and returns an azimuth in degrees.
 */
export function bestDirection(pitch: Float32Array, dist: Float32Array): number {
  const n = pitch.length;
  const half = Math.round(n / 18);
  let best = 0;
  let top = -Infinity;
  for (let c = 0; c < n; c++) {
    let [far, sum, sq] = [0, 0, 0];
    for (let o = -half; o <= half; o++) {
      const i = (c + o + n) % n;
      far += Math.log(Math.max(100, dist[i]));
      sum += pitch[i];
      sq += pitch[i] ** 2;
    }
    const m = 2 * half + 1;
    const score = far / m + 0.8 * Math.min(2, Math.sqrt(Math.max(0, sq / m - (sum / m) ** 2)));
    if (score > top) [top, best] = [score, c];
  }
  return ((best + 0.5) / n) * 360;
}

export class Panorama {
  readonly ground: number;
  readonly eye: number;
  private readonly x0: number;
  private readonly y0: number;
  private readonly project: (az: number, d: number) => [number, number];
  private readonly sun: [number, number, number];
  private readonly highest: number;
  private readonly treeline: number;
  private probe?: ReturnType<Panorama['steps']>;
  private quick?: ReturnType<Panorama['steps']>;
  private readonly out = new Float64Array(3);
  private readonly shadows: (Float32Array | null)[] = [];
  private readonly style: Style;
  private readonly trees: boolean;
  private readonly treeHeights: boolean;
  private readonly light: Light;
  private readonly air: RGB;
  /** Strength of direct sunlight per colour, with the eye's adjustment to the light included. */
  private readonly beam: RGB;

  constructor(
    private readonly data: SceneData,
    options: Partial<Options> = {},
  ) {
    const { eyeHeight, style, trees, treeHeights, sun } = { ...DEFAULTS, ...options };
    this.style = style;
    this.trees = trees && !!data.canopies?.some(Boolean);
    this.treeHeights = treeHeights;
    this.project = directionProjector(data.origin);
    [this.x0, this.y0] = this.project(0, 0);
    this.ground = heightAt(data.levels[0], this.x0, this.y0);
    this.eye = this.ground + eyeHeight;
    let top = -Infinity;
    for (const l of data.levels) for (let i = 0; i < l.heights.length; i++) if (l.heights[i] > top) top = l.heights[i];
    this.highest = top + (this.trees ? 50 : 0);
    this.treeline = 1100 - (Math.max(0, data.origin.lat - 61.5) / 9) * 850;
    const { az, el } = sun ?? SUN;
    this.light = lightAt(el);
    this.air = style === 'digital' ? gameSky(el).haze : this.light.haze;
    const gain = Math.sqrt(Math.sin(SUN.el / DEG) / Math.max(0.2, Math.sin(el / DEG)));
    this.beam = this.light.sun.map((v) => v * gain) as RGB;
    const [sx, sy] = this.project(az, 1000);
    const len = Math.hypot(sx - this.x0, sy - this.y0);
    const c = Math.cos(el / DEG);
    this.sun = [((sx - this.x0) / len) * c, ((sy - this.y0) / len) * c, Math.sin(el / DEG)];
  }

  /** Index of the finest level that covers a position with `margin` cells to spare, or -1. */
  private levelAt(x: number, y: number, from: number): number {
    const { levels } = this.data;
    const dx = Math.abs(x - this.x0);
    const dy = Math.abs(y - this.y0);
    const m = dx > dy ? dx : dy;
    for (let i = from; i < levels.length; i++) if (m < levels[i].half - 2 * levels[i].res) return i;
    return -1;
  }

  /** Height with a soft transition from each level to the next, so level edges never show as steps. */
  private height(x: number, y: number, li: number): number {
    const { levels } = this.data;
    const l = levels[li];
    const h = heightAt(l, x, y);
    if (li + 1 >= levels.length) return h;
    const m = Math.max(Math.abs(x - this.x0), Math.abs(y - this.y0)) / l.half;
    if (m < 0.8) return h;
    const t = smooth(0.8, 0.98, m);
    return h + (heightAt(levels[li + 1], x, y) - h) * t;
  }

  /** Height of trees and buildings at a position, or 0 when they are off or out of range. */
  private canopy(x: number, y: number, li: number, d: number): number {
    const c = this.data.canopies?.[li];
    if (!this.trees || !c || d < 2) return 0;
    const l = this.data.levels[li];
    // Never let the viewer stand inside a trunk.
    const room = d < 6 ? (d - 2) / 4 : 1;
    if (this.style !== 'digital' || l.res > 3) {
      const h = canopyAt(l, c, x, y);
      if (h < 2 || l.res > 3 || d > 600 || this.crown(x, y, li) === HOUSE_MARK) return h * room;
      // Branches: the laser grid only knows the crown's outline at 1–2 m, so break its edge up.
      const f = 1 - d / 600;
      return h * room * (1 - f * (0.22 * noise(x / 0.45, y / 0.45) + 0.16 * noise(x / 1.1, y / 1.1)));
    }
    if (this.crown(x, y, li) === HOUSE_MARK) return canopyAt(l, c, x, y) * room;
    // Game look: one clean cone per 5 m cell, as tall as the tallest thing measured in that cell.
    const cell = 5;
    const gx = Math.floor(x / cell);
    const gy = Math.floor(y / cell);
    let best = 0;
    const px = x / cell - gx < 0.5 ? -1 : 1;
    const py = y / cell - gy < 0.5 ? -1 : 1;
    for (const [i, j] of [[gx, gy], [gx + px, gy], [gx, gy + py], [gx + px, gy + py]]) {
      const cx = (i + 0.3 + 0.4 * hash(i, j)) * cell;
      const cy = (j + 0.3 + 0.4 * hash(j, i + 99)) * cell;
      const tall = Math.max(canopyAt(l, c, cx, cy), canopyAt(l, c, cx + 1.2, cy), canopyAt(l, c, cx - 1.2, cy), canopyAt(l, c, cx, cy + 1.2), canopyAt(l, c, cx, cy - 1.2));
      if (tall < 2) continue;
      const reach = Math.min(3, 0.9 + tall * 0.13);
      const r = Math.hypot(x - cx, y - cy) / reach;
      if (r < 1) best = Math.max(best, tall * (1 - r));
    }
    return best * room;
  }

  /**
   * For every cell, the height below which it lies in shadow. Swept once across the level along the
   * sun's direction, so each cell only looks at its neighbours nearer the sun. Shadows from outside
   * the level come from the next, wider one.
   */
  private shadowMap(li: number): Float32Array {
    const l = this.data.levels[li];
    const c = this.trees ? this.data.canopies?.[li] : null;
    const { size: n, heights } = l;
    const out = new Float32Array(n * n).fill(-1e4);
    const [sx, sy, sz] = this.sun;
    const flat = Math.hypot(sx, sy);
    const alongX = Math.abs(sx) > Math.abs(sy);
    // Step one cell along the dominant axis towards the sun; grid rows run north to south.
    const major = alongX ? Math.sign(sx) : -Math.sign(sy);
    const minor = alongX ? -sy / Math.abs(sx) : sx / Math.abs(sy);
    const drop = l.res * Math.hypot(1, minor) * Math.max(0.005, sz / flat);
    const wider = this.data.levels[li + 1] ? (this.shadows[li + 1] ??= this.shadowMap(li + 1)) : null;
    const at = (a: number, b: number) => (alongX ? b * n + a : a * n + b);
    const outside = (a: number, b: number) => {
      const [i, j] = alongX ? [a, b] : [b, a];
      return wider ? sample(this.data.levels[li + 1], wider, l.west + (i + 0.5) * l.res, l.north - (j + 0.5) * l.res) : -1e4;
    };
    for (let b = 0; b < n; b++) out[at(major > 0 ? n - 1 : 0, b)] = outside(major > 0 ? n - 1 : 0, b);
    for (let s = 1; s < n; s++) {
      const a = major > 0 ? n - 1 - s : s;
      const from = a + major;
      for (let b = 0; b < n; b++) {
        const q = b + minor;
        const q0 = Math.floor(q);
        if (q0 < 0 || q0 >= n - 1) {
          out[at(a, b)] = outside(a, b);
          continue;
        }
        const f = q - q0;
        const i = at(from, q0);
        const j = at(from, q0 + 1);
        const top = (k: number) => Math.max(out[k], heights[k] + (c ? c[k] * CANOPY_UNIT : 0));
        out[at(a, b)] = top(i) * (1 - f) + top(j) * f - drop;
      }
    }
    return out;
  }

  /** 0 in full sun, 1 in shadow, with a soft edge. */
  private shadowAt(x: number, y: number, h: number, li: number): number {
    // With the sun down there is no direct light to block.
    if (!this.beam[0]) return 0;
    const m = (this.shadows[li] ??= this.shadowMap(li));
    const l = this.data.levels[li];
    return smooth(0, 0.6 + l.res * 0.25, sample(l, m, x, y) - h);
  }

  private classAt(images: (CoverImage | null)[] | undefined, x: number, y: number, li: number): number {
    return classAt(this.data.levels, images, x, y, li);
  }

  private crown(x: number, y: number, li: number): number {
    const l = this.data.levels[li];
    const c = this.data.canopies?.[li];
    if (!c) return 0;
    let m = crownMaps.get(c);
    if (!m) crownMaps.set(c, (m = crownMap(l, c, (a, b) => this.classAt(this.data.species, a, b, li))));
    const ix = Math.floor((x - l.west) / l.res);
    const iy = Math.floor((l.north - y) / l.res);
    return ix < 0 || iy < 0 || ix >= l.size || iy >= l.size ? 0 : m[iy * l.size + ix];
  }

  private mapAt(x: number, y: number, li: number): boolean {
    for (let i = li; i < this.data.maps.length; i++) {
      const m = this.data.maps[i];
      if (!m) continue;
      const l = this.data.levels[i];
      const s = m.size / (2 * l.half);
      const fx = Math.min(m.size - 1.001, Math.max(0, (x - l.west) * s - 0.5));
      const fy = Math.min(m.size - 1.001, Math.max(0, (l.north - y) * s - 0.5));
      const o = ((fy | 0) * m.size + (fx | 0)) * 4;
      if (m.rgba[o + 3] < 128) continue;
      const [ax, ay] = [fx % 1, fy % 1];
      const w = m.size * 4;
      for (let k = 0; k < 3; k++) {
        const top = m.rgba[o + k] * (1 - ax) + m.rgba[o + 4 + k] * ax;
        const bot = m.rgba[o + w + k] * (1 - ax) + m.rgba[o + w + 4 + k] * ax;
        this.out[k] = top * (1 - ay) + bot * ay;
      }
      return true;
    }
    return false;
  }

  /** Writes the colour of the ground at a position to `this.out`. `sinDown` is the sine of the pitch. */
  private shade(x: number, y: number, h: number, li: number, d: number, sinDown: number, tree: number): void {
    if (this.style === 'digital') return this.shadeDigital(x, y, h, li, d, tree);
    const { out, beam } = this;
    const amb = this.light.sky;
    const l = this.data.levels[li];
    const e = Math.max(l.res, d * 0.0008);
    let gx = (this.height(x + e, y, li) - this.height(x - e, y, li)) / (2 * e);
    let gy = (this.height(x, y + e, li) - this.height(x, y - e, li)) / (2 * e);

    // Jittered lookup gives land-cover borders a natural, irregular edge instead of map pixels.
    const j = Math.min(60, Math.max(3, l.res * 1.5));
    const nx = noise(x / j, y / j) - 0.5;
    const ny = noise(x / j + 91.7, y / j - 37.3) - 0.5;
    const cover = this.classAt(this.data.covers, x + nx * j, y + ny * j, li);

    const slope = Math.sqrt(gx * gx + gy * gy);
    const isMap = this.style === 'map' && this.mapAt(x, y, li);
    const shadow = this.shadowAt(x, y, h + tree, li);
    if (tree > 1 && !isMap) {
      this.shadeTree(x, y, li, d, shadow);
    } else if (!isMap && cover === Cover.Water && slope < 0.25) {
      const f = 0.04 + 0.9 * (1 - Math.min(1, Math.abs(sinDown))) ** 5;
      const ripple = (detail(x, y * 2, Math.max(0.3, d * 0.008)) - 0.5) * 14;
      out[0] = 34 + (150 - 34) * f + ripple;
      out[1] = 66 + (180 - 66) * f + ripple;
      out[2] = 88 + (208 - 88) * f + ripple;
      for (let k = 0; k < 3; k++) out[k] *= amb[k];
    } else {
      const fine = Math.max(0.03, d * 0.004);
      const n1 = detail(x, y, fine);
      const n2 = detail(x + 131, y - 77, fine * 6);
      const n3 = noise(x / 170, y / 170 + 7);
      if (!isMap) {
        const rough = cover === Cover.Forest ? 0.9 : cover === Cover.Glacier ? 0.05 : 0.28;
        gx += (n1 - 0.5) * rough;
        gy += (detail(x + 57, y - 11, fine) - 0.5) * rough;
        switch (cover) {
          case Cover.Forest: {
            if (this.treeHeights || (this.trees && this.data.canopies?.[li])) {
              // Forest floor between the measured trees.
              [out[0], out[1], out[2]] = [74 + 22 * n2, 78 + 20 * n2, 44 + 12 * n2];
              break;
            }
            const [r, g, b] = SPECIES_COLOUR[this.classAt(this.data.species, x + nx * j, y + ny * j, li)];
            const v = 0.75 + 0.5 * n2 + 0.15 * n3;
            [out[0], out[1], out[2]] = [r * v, g * v, b * v];
            break;
          }
          case Cover.Glacier:
            out[0] = 232 + 10 * n3;
            out[1] = 239 + 8 * n3;
            out[2] = 247;
            break;
          case Cover.Farmland:
            out[0] = 142 + 22 * n3;
            out[1] = 156 + 14 * n3;
            out[2] = 82 + 10 * n2;
            break;
          case Cover.Urban:
            out[0] = 150 + 26 * n1;
            out[1] = 146 + 22 * n1;
            out[2] = 134 + 20 * n1;
            break;
          default: {
            // Heath and grass give way to scree and rock with altitude and steepness.
            const rock = clamp01(
              smooth(this.treeline + 150, this.treeline + 750, h + (n3 - 0.5) * 350 + (n2 - 0.5) * 220) +
                smooth(0.65, 1.25, slope + (n2 - 0.5) * 0.35),
            );
            const v = 0.7 + 0.35 * n2 + 0.25 * n1;
            out[0] = (120 + 14 * n3) * v * (1 - rock) + (142 + 26 * n1) * rock;
            out[1] = (117 + 5 * n3) * v * (1 - rock) + (138 + 24 * n1) * rock;
            out[2] = 80 * v * (1 - rock) + (132 + 22 * n1) * rock;
          }
        }
      }
      const inv = 1 / Math.sqrt(1 + gx * gx + gy * gy);
      const [sx, sy, sz] = this.sun;
      const direct = Math.max(0, (-gx * sx - gy * sy + sz) * inv) * (1 - 0.92 * shadow);
      const sky = 0.36 + 0.14 * inv;
      const map = 0.45 * direct;
      out[0] *= isMap ? 0.62 * amb[0] + map * beam[0] : sky * 0.92 * amb[0] + direct * 1.05 * beam[0];
      out[1] *= isMap ? 0.62 * amb[1] + map * beam[1] : sky * amb[1] + direct * beam[1];
      out[2] *= isMap ? 0.62 * amb[2] + map * beam[2] : sky * 1.14 * amb[2] + direct * 0.9 * beam[2];
    }
    this.haze(d, isMap ? 160000 : 75000);
  }

  private haze(d: number, reach: number): void {
    const { out, air: colour } = this;
    const thick = 1 - Math.exp(-d / reach);
    for (let k = 0; k < 3; k++) {
      const v = out[k] > 255 ? 255 : out[k];
      out[k] = v + (colour[k] - v) * thick;
    }
  }

  /** Colour from the height scale, for trees when "tree heights" is on. */
  private scaleColour(tall: number): void {
    const { out } = this;
    let i = 1;
    while (i < TREE_SCALE.length - 1 && TREE_SCALE[i][0] < tall) i++;
    const [a, b] = [TREE_SCALE[i - 1], TREE_SCALE[i]];
    const f = clamp01((tall - a[0]) / (b[0] - a[0]));
    for (let k = 0; k < 3; k++) out[k] = a[k + 1] + (b[k + 1] - a[k + 1]) * f;
  }

  private shadeTree(x: number, y: number, li: number, d: number, shadow: number): void {
    const { out } = this;
    const l = this.data.levels[li];
    const e = Math.max(l.res * 0.7, d * 0.001);
    const gx = (this.canopy(x + e, y, li, d) - this.canopy(x - e, y, li, d)) / (2 * e);
    const gy = (this.canopy(x, y + e, li, d) - this.canopy(x, y - e, li, d)) / (2 * e);
    const crown = this.crown(x, y, li);
    const house = crown === HOUSE_MARK;
    if (this.treeHeights && !house) this.scaleColour(crown * CANOPY_UNIT);
    else {
      const kind = this.classAt(this.data.species, x, y, li);
      const c = house ? HOUSE : SPECIES_COLOUR[kind];
      for (let k = 0; k < 3; k++) out[k] = c[k];
    }
    const each = noise(x / 6, y / 6);
    // Steep canopy sides get a softened normal: foliage scatters light instead of mirroring it.
    const inv = 1 / Math.sqrt(1 + 0.25 * (gx * gx + gy * gy));
    const [sx, sy, sz] = this.sun;
    const direct = Math.max(0, (-0.5 * gx * sx - 0.5 * gy * sy + sz) * inv) * (1 - 0.8 * shadow);
    const v = house ? 1 : 0.8 + 0.4 * each;
    const { beam } = this;
    const amb = this.light.sky;
    for (let k = 0; k < 3; k++) out[k] *= v * (0.42 * amb[k] + 0.95 * direct * beam[k]);
    out[2] *= 1.04;
  }

  /** Game look: flat facets, few and strong colours, light in steps. The geometry stays exact. */
  private shadeDigital(x: number, y: number, h: number, li: number, d: number, tree: number): void {
    const { out } = this;
    const s = 2 ** Math.ceil(Math.log2(Math.max(2.5, d * 0.012)));
    const ix = Math.floor(x / s);
    const iy = Math.floor(y / s);
    const upper = x / s - ix + (y / s - iy) > 1 ? 1 : 0;
    const [ax, ay] = [(ix + upper) * s, (iy + upper) * s];
    const w = upper ? -s : s;
    const h0 = this.height(ax, ay, li);
    const gx = (this.height(ax + w, ay, li) - h0) / w;
    const gy = (this.height(ax, ay + w, li) - h0) / w;
    const [cx, cy] = [ax + w / 3, ay + w / 3];
    const cover = this.classAt(this.data.covers, cx, cy, li);
    const slope = Math.sqrt(gx * gx + gy * gy);
    const each = hash(ix * 2 + upper, iy);
    const crown = tree > 0.6 ? this.crown(x, y, li) : 0;
    const house = crown === HOUSE_MARK;
    let c: readonly number[];
    if (tree > 0.6) {
      const kind = this.classAt(this.data.species, x, y, li);
      c = GAME.trees[house ? 0 : kind || (cover === Cover.Urban ? 3 : 1)];
    } else if (cover === Cover.Water && slope < 0.25) c = GAME.water;
    else if (cover === Cover.Glacier) c = GAME.snow;
    else if (slope > 0.95) c = GAME.cliff;
    else if (cover === Cover.Farmland) c = GAME.field;
    else if (cover === Cover.Urban) c = GAME.town;
    else if (cover === Cover.Forest) c = this.trees && this.data.canopies?.[li] ? GAME.floor : GAME.trees[this.classAt(this.data.species, cx, cy, li) || 1];
    else {
      const above = h0 - this.treeline + (each - 0.5) * 120;
      c = above > 1150 ? GAME.peak : above > 750 ? GAME.rock : above > 80 ? GAME.heath : GAME.grass;
    }
    if (tree > 0.6 && this.treeHeights && !house) this.scaleColour(crown * CANOPY_UNIT);
    else [out[0], out[1], out[2]] = c;
    const inv = 1 / Math.sqrt(1 + gx * gx + gy * gy);
    const [sx, sy, sz] = this.sun;
    const water = c === GAME.water;
    let direct = water ? 0.75 : tree > 0.6 ? 0.45 + 0.5 * Math.min(1, tree / 12) : Math.max(0, (-gx * sx - gy * sy + sz) * inv);
    direct = Math.round(direct * 4) / 4;
    direct *= 1 - 0.75 * smooth(0.25, 0.75, this.shadowAt(x, y, h + tree, li));
    const vary = (each - 0.5) * (water || c === GAME.snow ? 0.03 : 0.13);
    for (let k = 0; k < 3; k++) out[k] *= (0.5 + vary) * this.light.sky[k] + direct * 0.68 * this.beam[k];
    this.haze(d, 90000);
  }

  /** Distances sampled along every ray, with the position on the coarser grid of projected knots. */
  private steps(growth: number) {
    const d: number[] = [];
    for (let v = 0.4; v < MAX_RANGE; v += Math.max(Math.min(0.25, v * 0.02), v * growth)) d.push(v);
    const knots = [0];
    for (let k = 50; k < MAX_RANGE * 1.2; k *= 1.22) knots.push(k);
    const seg = new Uint8Array(d.length);
    const frac = new Float64Array(d.length);
    for (let i = 0, s = 0; i < d.length; i++) {
      while (knots[s + 1] <= d[i]) s++;
      seg[i] = s;
      frac[i] = (d[i] - knots[s]) / (knots[s + 1] - knots[s]);
    }
    return { d: Float64Array.from(d), knots, seg, frac };
  }

  /**
   * Walks outwards along one azimuth and reports every sample that is visible above everything nearer.
   * `t` is the tangent of the apparent elevation angle.
   */
  private march(
    az: number,
    s: ReturnType<Panorama['steps']>,
    visit: (t: number, d: number, x: number, y: number, h: number, li: number, adjacent: boolean, tree: number) => void,
    trees = this.trees,
    limit = Infinity,
  ): void {
    const kx = s.knots.map((k) => this.project(az, k));
    let best = -Infinity;
    let last = -2;
    let li = 0;
    const rise = this.highest - this.eye;
    for (let i = 0; i < s.d.length; i++) {
      const d = s.d[i];
      if (d > limit) break;
      if (rise / d - d * DROP < best && -rise < d * d * DROP) break;
      const a = kx[s.seg[i]];
      const b = kx[s.seg[i] + 1];
      const f = s.frac[i];
      const x = a[0] + (b[0] - a[0]) * f;
      const y = a[1] + (b[1] - a[1]) * f;
      li = this.levelAt(x, y, li);
      if (li < 0) break;
      const h = this.height(x, y, li);
      const tree = trees ? this.canopy(x, y, li, d) : 0;
      const t = (h + tree - this.eye) / d - d * DROP;
      if (t > best) {
        visit(t, d, x, y, h, li, last === i - 1, tree);
        best = t;
        last = i;
      }
    }
  }

  /** Apparent horizon: pitch in degrees and distance in metres for `n` evenly spaced directions. */
  horizon(n: number, growth = 0.004): { pitch: Float32Array; dist: Float32Array } {
    const pitch = new Float32Array(n);
    const dist = new Float32Array(n);
    const s = this.steps(growth);
    for (let c = 0; c < n; c++)
      this.march(((c + 0.5) / n) * 360, s, (t, d) => {
        pitch[c] = Math.atan(t) * DEG;
        dist[c] = d;
      });
    return { pitch, dist };
  }

  /** Highest visible pitch (degrees) within `tolerance` metres of a distance, or NaN when hidden. */
  visiblePitch(az: number, dist: number, tolerance: number): number {
    let pitch = NaN;
    this.march(az, (this.probe ??= this.steps(0.002)), (t, d) => {
      if (Math.abs(d - dist) < tolerance) pitch = Math.atan(t) * DEG;
    });
    return pitch;
  }

  /** Apparent height of a point at height `h`, and whether anything nearer hides it. */
  sees(az: number, dist: number, h: number): { el: number; seen: boolean } {
    let nearer = -Infinity;
    // The ground right beside the point must not count as being in front of it.
    this.march(az, (this.quick ??= this.steps(0.004)), (t) => (nearer = t), this.trees, dist - Math.max(1.5, dist * 0.01));
    const t = (h - this.eye) / dist - dist * DROP;
    return { el: Math.atan(t) * DEG, seen: t >= nearer - 0.0004 };
  }

  /**
   * Columns [from, to) as premultiplied RGBA, bottom row first. Rows are area-weighted, so ridges and
   * the skyline come out anti-aliased.
   */
  render(l: Layout, from: number, to: number): Uint8ClampedArray<ArrayBuffer> {
    const w = to - from;
    const img = new Uint8ClampedArray(w * l.rows * 4);
    const col = new Float64Array(l.rows * 4);
    const s = this.steps(Math.min(0.006, 20 / l.width));
    const out = this.out;
    for (let c = 0; c < w; c++) {
      col.fill(0);
      let row = 0;
      let [r, g, b] = [0, 0, 0];
      let reached = 0;
      const outline = this.style === 'digital' ? l.width / 5000 : 0;
      /** Darkens the last finished pixels, drawing the edge of whatever stands in front. */
      const edge = () => {
        for (let p = Math.max(0, Math.floor(row - outline)); p < row; p++) {
          const k = 1 - 0.6 * Math.min(1, p + 1 - (row - outline));
          for (let q = 0; q < 3; q++) col[p * 4 + q] *= k;
        }
      };
      const az = ((from + c + 0.5) / l.width) * 360;
      const [across, along] = [Math.cos(az / DEG), Math.sin(az / DEG)];
      let below = 0;
      this.march(az, s, (t, d, x, y, h, li, adjacent, tree) => {
        const pitch = Math.atan(t) * DEG;
        const end = Math.min(l.rows, rowAt(l, pitch));
        if (end <= row) return;
        this.shade(x, y, h, li, d, t / Math.sqrt(1 + t * t), tree);
        if (outline && !adjacent && d > reached * 1.12 + 3) edge();
        reached = d;
        if (!adjacent) [r, g, b] = out;
        const span = end - row;
        // One step can climb a whole tree, so foliage is drawn per pixel, by height above the ground.
        const leaves = tree > 1 && this.style === 'natural' && d < 4000 && this.crown(x, y, li) !== HOUSE_MARK;
        const [u, size] = [x * across - y * along, Math.max(0.1, d * 0.0022)];
        const from = adjacent ? below : Math.max(t - tree / d, below);
        below = t;
        for (let p = row | 0; p < end; p++) {
          const lo = p > row ? p : row;
          const hi = p + 1 < end ? p + 1 : end;
          const cov = hi - lo;
          const m = ((lo + hi) / 2 - row) / span;
          if (leaves) {
            const z = tree - (1 - m) * (t - from) * d;
            // Wider than tall, like layers of branches, and darker down among the trunks.
            const leaf = detail(u / 1.8 + 13 * Math.floor(x / 4), z + y * 0.3, size);
            const v = (0.45 + 1.15 * leaf) * (0.45 + 0.55 * clamp01(z / Math.min(tree + 2, 11))) * cov;
            for (let q = 0; q < 3; q++) col[p * 4 + q] += out[q] * v;
            col[p * 4 + 3] += cov * 255;
            continue;
          }
          col[p * 4] += (r + (out[0] - r) * m) * cov;
          col[p * 4 + 1] += (g + (out[1] - g) * m) * cov;
          col[p * 4 + 2] += (b + (out[2] - b) * m) * cov;
          col[p * 4 + 3] += cov * 255;
        }
        [r, g, b] = out;
        row = end;
      });
      if (outline) edge();
      for (let p = 0, o = c * 4; p < l.rows; p++, o += w * 4) {
        img[o] = col[p * 4] + 0.5;
        img[o + 1] = col[p * 4 + 1] + 0.5;
        img[o + 2] = col[p * 4 + 2] + 0.5;
        img[o + 3] = col[p * 4 + 3] + 0.5;
      }
    }
    return img;
  }

  /** The terrain of one level seen from straight above, used as texture on the rotating model. */
  overhead(li: number, size: number): Uint8ClampedArray<ArrayBuffer> {
    const l = this.data.levels[li];
    const img = new Uint8ClampedArray(size * size * 4);
    const step = (2 * l.half) / size;
    for (let j = 0, o = 0; j < size; j++)
      for (let i = 0; i < size; i++, o += 4) {
        const x = l.west + (i + 0.5) * step;
        const y = l.north - (j + 0.5) * step;
        this.shade(x, y, heightAt(l, x, y), li, 900, -0.7, this.canopy(x, y, li, 900));
        img[o] = this.out[0];
        img[o + 1] = this.out[1];
        img[o + 2] = this.out[2];
        img[o + 3] = 255;
      }
    return img;
  }
}
