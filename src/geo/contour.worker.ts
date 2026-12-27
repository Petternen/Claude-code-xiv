/** Keeps the heavy work on a map picture away from the screen. One worker per picture being edited. */
import { doubtful, findLines, level, rectify, terrainFrom, type Known, type Levelled, type Lines, type Picture, type Sheet, type TerrainOptions } from './contours';
import { apply, fit, invert, type Matrix } from './fit';
import type { XY } from './projection';
import { refine, seed, type Measured } from './seed';

export type ContourRequest =
  | { type: 'open'; picture: Picture; toPx: Matrix; toUtm: Matrix }
  | { type: 'level'; known: Known[]; options: TerrainOptions }
  | { type: 'at'; utm: XY }
  | { type: 'seed'; measured: Measured; intervals: number[]; sensitivity: number }
  | { type: 'finish'; known: Known[]; options: TerrainOptions };

/** What the measured ground could tell about a map picture. */
export interface Help {
  interval: number;
  known: Known[];
  /** The adjusted placement, and how far it was moved in metres. */
  toPx: Matrix;
  moved: number;
}

export interface Found {
  /** The straightened map with the lines drawn on it, coloured by height. */
  image: ImageData;
  sheet: { west: number; north: number; res: number };
  /** Number of metres of contour line, to tell an ordinary picture from a contour map. */
  metres: number;
  share: number;
  points: Levelled['points'];
  doubt: { utm: XY; height: number } | null;
}

let picture: Picture;
let toPx: Matrix;
let sheet: Sheet;
let lines: Lines | null = null;
let looked = -1;
let levelled: Levelled;

/** Blue in the valley through green and yellow to red on the top; violet where the height is missing. */
function colour(t: number): [number, number, number] {
  const stops = [[30, 90, 200], [0, 140, 130], [60, 150, 40], [225, 160, 0], [200, 30, 20]];
  const k = Math.min(3.999, Math.max(0, t * 4));
  const [a, b, f] = [stops[k | 0], stops[(k | 0) + 1], k % 1];
  return [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * f) as [number, number, number];
}

function paint(): ImageData {
  const { width: w, height: h, rgba } = sheet;
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    for (let k = 0; k < 3; k++) out[i + k] = 140 + rgba[i + k] * 0.45;
    out[i + 3] = rgba[i + 3];
  }
  const known = [...levelled.height].filter((v) => !Number.isNaN(v));
  const low = known.reduce((a, b) => Math.min(a, b), Infinity);
  const high = known.reduce((a, b) => Math.max(a, b), -Infinity);
  const tint = [...levelled.height].map((v) => (Number.isNaN(v) ? ([170, 60, 200] as const) : colour(high > low ? (v - low) / (high - low) : 0.5)));
  const { id } = lines!;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const v = id[y * w + x];
      if (!v) continue;
      for (const o of [0, 1, w, w + 1]) {
        const p = (y * w + x + o) * 4;
        [out[p], out[p + 1], out[p + 2], out[p + 3]] = [...tint[v], 255];
      }
    }
  return new ImageData(out, w, h);
}

const place = (x: number, y: number): XY => [sheet.west + (x + 0.5) * sheet.res, sheet.north - (y + 0.5) * sheet.res];

function find(sensitivity: number): Lines {
  if (!lines || looked !== sensitivity) [lines, looked] = [findLines(sheet, sensitivity), sensitivity];
  return lines;
}

function measure(known: Known[], o: TerrainOptions): void {
  const lines = find(o.sensitivity);
  levelled = level(lines, sheet, known, o.interval);
}

/** Moves the map into place by the measured ground, then reads the heights of the lines from it. */
function help(measured: Measured, intervals: number[], sensitivity: number): Help | null {
  const before = { sheet, lines: find(sensitivity), toPx };
  let moved = 0;
  const better = refine(before.lines, sheet, measured);
  const next = better && fit(better.map((p) => ({ utm: p.to, px: apply(toPx, p.from) })));
  if (better && next) {
    moved = better.reduce((t, p) => t + Math.hypot(p.to[0] - p.from[0], p.to[1] - p.from[1]), 0) / better.length;
    [toPx, lines] = [next, null];
    sheet = rectify(picture, toPx, invert(toPx));
  }
  const found = seed(find(sensitivity), sheet, measured, intervals);
  if (found) return { ...found, toPx, moved };
  // The lines never matched the ground, so the adjustment cannot be trusted either.
  [sheet, lines, toPx] = [before.sheet, before.lines, before.toPx];
  return null;
}

function handle(m: ContourRequest): unknown {
  if (m.type === 'open') {
    [picture, toPx] = [m.picture, m.toPx];
    sheet = rectify(picture, toPx, m.toUtm);
    lines = null;
    return null;
  }
  if (m.type === 'at') {
    if (!lines) return null;
    const x = Math.round((m.utm[0] - sheet.west) / sheet.res - 0.5);
    const y = Math.round((sheet.north - m.utm[1]) / sheet.res - 0.5);
    let [best, near] = [0, 13];
    for (let j = -12; j <= 12; j++)
      for (let i = -12; i <= 12; i++) {
        const v = x + i >= 0 && x + i < sheet.width ? lines.id[(y + j) * sheet.width + x + i] : 0;
        const d = Math.hypot(i, j);
        if (v && d < near) [best, near] = [v, d];
      }
    return best && !Number.isNaN(levelled.height[best]) ? levelled.height[best] : null;
  }
  if (m.type === 'seed') return help(m.measured, m.intervals, m.sensitivity);
  measure(m.known, m.options);
  if (m.type === 'finish') return terrainFrom(sheet, lines!, levelled, m.known, m.options);
  const doubt = doubtful(lines!, levelled, new Set(levelled.points.map((p) => p.line)));
  return {
    image: paint(),
    sheet: { west: sheet.west, north: sheet.north, res: sheet.res },
    metres: lines!.length.reduce((a, b) => a + b, 0) * sheet.res,
    share: levelled.share,
    points: levelled.points,
    doubt: doubt && { utm: place(doubt.x, doubt.y), height: doubt.height },
  } satisfies Found;
}

self.onmessage = ({ data }: MessageEvent<ContourRequest>) => {
  try {
    self.postMessage({ result: handle(data) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : String(e) });
  }
};
