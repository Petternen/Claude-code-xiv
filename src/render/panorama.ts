/**
 * Renders the view from one point by tracing every compass direction outwards through the elevation
 * levels. Visibility, earth curvature and atmospheric refraction are exact per column, and the result
 * is an ordinary 360° image, so it displays smoothly even on modest phones.
 */
import { Cover } from '../geo/landcover';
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

export type Style = 'natural' | 'map';

export interface CoverImage {
  size: number;
  classes: Uint8Array;
}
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

const SUN = { az: 215, el: 40 };
/** Colour of distant air; must match the horizon colour in the display shader. */
export const HAZE = [186, 207, 227] as const;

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
  private readonly out = new Float64Array(3);

  constructor(
    private readonly data: SceneData,
    eyeHeight: number,
    private readonly style: Style = 'natural',
  ) {
    this.project = directionProjector(data.origin);
    [this.x0, this.y0] = this.project(0, 0);
    this.ground = heightAt(data.levels[0], this.x0, this.y0);
    this.eye = this.ground + eyeHeight;
    let top = -Infinity;
    for (const l of data.levels) for (let i = 0; i < l.heights.length; i++) if (l.heights[i] > top) top = l.heights[i];
    this.highest = top;
    this.treeline = 1100 - (Math.max(0, data.origin.lat - 61.5) / 9) * 850;
    const [sx, sy] = this.project(SUN.az, 1000);
    const len = Math.hypot(sx - this.x0, sy - this.y0);
    const c = Math.cos(SUN.el / DEG);
    this.sun = [((sx - this.x0) / len) * c, ((sy - this.y0) / len) * c, Math.sin(SUN.el / DEG)];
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

  private coverAt(x: number, y: number, li: number): number {
    for (let i = li; i < this.data.covers.length; i++) {
      const c = this.data.covers[i];
      const l = this.data.levels[i];
      if (!c) continue;
      const s = c.size / (2 * l.half);
      const px = Math.floor((x - l.west) * s);
      const py = Math.floor((l.north - y) * s);
      if (px >= 0 && py >= 0 && px < c.size && py < c.size) return c.classes[py * c.size + px];
    }
    return Cover.Open;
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
  private shade(x: number, y: number, h: number, li: number, d: number, sinDown: number): void {
    const out = this.out;
    const l = this.data.levels[li];
    const e = Math.max(l.res, d * 0.0008);
    let gx = (this.height(x + e, y, li) - this.height(x - e, y, li)) / (2 * e);
    let gy = (this.height(x, y + e, li) - this.height(x, y - e, li)) / (2 * e);

    // Jittered lookup gives land-cover borders a natural, irregular edge instead of map pixels.
    const j = Math.min(60, Math.max(3, l.res * 1.5));
    const nx = noise(x / j, y / j) - 0.5;
    const ny = noise(x / j + 91.7, y / j - 37.3) - 0.5;
    const cover = this.coverAt(x + nx * j, y + ny * j, li);

    const slope = Math.sqrt(gx * gx + gy * gy);
    const isMap = this.style === 'map' && this.mapAt(x, y, li);
    if (!isMap && cover === Cover.Water && slope < 0.25) {
      const f = 0.04 + 0.9 * (1 - Math.min(1, Math.abs(sinDown))) ** 5;
      const ripple = (detail(x, y * 2, Math.max(0.3, d * 0.008)) - 0.5) * 14;
      out[0] = 34 + (150 - 34) * f + ripple;
      out[1] = 66 + (180 - 66) * f + ripple;
      out[2] = 88 + (208 - 88) * f + ripple;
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
          case Cover.Forest:
            out[0] = 58 + 26 * n2 + 14 * n3;
            out[1] = 80 + 24 * n2 + 10 * n3;
            out[2] = 42 + 14 * n2;
            break;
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
            out[0] = (128 + 14 * n3) * v * (1 - rock) + (142 + 26 * n1) * rock;
            out[1] = (128 + 4 * n3) * v * (1 - rock) + (138 + 24 * n1) * rock;
            out[2] = 76 * v * (1 - rock) + (132 + 22 * n1) * rock;
          }
        }
      }
      const inv = 1 / Math.sqrt(1 + gx * gx + gy * gy);
      const [sx, sy, sz] = this.sun;
      const direct = Math.max(0, (-gx * sx - gy * sy + sz) * inv);
      const sky = 0.36 + 0.14 * inv;
      const k = isMap ? 0.45 + 0.75 * direct : 1;
      out[0] *= isMap ? k : sky * 0.92 + direct * 1.05;
      out[1] *= isMap ? k : sky + direct * 1.0;
      out[2] *= isMap ? k : sky * 1.14 + direct * 0.9;
    }
    const air = 1 - Math.exp(-d / (isMap ? 160000 : 75000));
    for (let k = 0; k < 3; k++) {
      const v = out[k] > 255 ? 255 : out[k];
      out[k] = v + (HAZE[k] - v) * air;
    }
  }

  /** Distances sampled along every ray, with the position on the coarser grid of projected knots. */
  private steps(growth: number) {
    const d: number[] = [];
    for (let v = 0.4; v < MAX_RANGE; v += Math.max(0.25, v * growth)) d.push(v);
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
    visit: (t: number, d: number, x: number, y: number, h: number, li: number, adjacent: boolean) => void,
  ): void {
    const kx = s.knots.map((k) => this.project(az, k));
    let best = -Infinity;
    let last = -2;
    let li = 0;
    const rise = this.highest - this.eye;
    for (let i = 0; i < s.d.length; i++) {
      const d = s.d[i];
      if (rise / d - d * DROP < best && -rise < d * d * DROP) break;
      const a = kx[s.seg[i]];
      const b = kx[s.seg[i] + 1];
      const f = s.frac[i];
      const x = a[0] + (b[0] - a[0]) * f;
      const y = a[1] + (b[1] - a[1]) * f;
      li = this.levelAt(x, y, li);
      if (li < 0) break;
      const h = this.height(x, y, li);
      const t = (h - this.eye) / d - d * DROP;
      if (t > best) {
        visit(t, d, x, y, h, li, last === i - 1);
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
      this.march(((from + c + 0.5) / l.width) * 360, s, (t, d, x, y, h, li, adjacent) => {
        const pitch = Math.atan(t) * DEG;
        const end = Math.min(l.rows, rowAt(l, pitch));
        if (end <= row) return;
        this.shade(x, y, h, li, d, t / Math.sqrt(1 + t * t));
        if (!adjacent) [r, g, b] = out;
        const span = end - row;
        for (let p = row | 0; p < end; p++) {
          const lo = p > row ? p : row;
          const hi = p + 1 < end ? p + 1 : end;
          const cov = hi - lo;
          const m = ((lo + hi) / 2 - row) / span;
          col[p * 4] += (r + (out[0] - r) * m) * cov;
          col[p * 4 + 1] += (g + (out[1] - g) * m) * cov;
          col[p * 4 + 2] += (b + (out[2] - b) * m) * cov;
          col[p * 4 + 3] += cov * 255;
        }
        [r, g, b] = out;
        row = end;
      });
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
        this.shade(x, y, heightAt(l, x, y), li, 900, -0.7);
        img[o] = this.out[0];
        img[o + 1] = this.out[1];
        img[o + 2] = this.out[2];
        img[o + 3] = 255;
      }
    return img;
  }
}
