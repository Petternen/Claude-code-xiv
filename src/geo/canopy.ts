/** Trees and buildings: everything standing above the ground in the laser data. */
import { Cover, Species } from './landcover';
import type { Level } from './terrain';

/** Stored canopy heights are in quarter metres. */
export const CANOPY_UNIT = 0.25;
const LOWEST_TREE = 1.5;
const HIGHEST_TREE = 50;

/**
 * Height of trees and buildings above the ground. Lone cells are dropped: they are power lines, birds
 * and scanning noise rather than anything that stands on the ground.
 */
export function canopyFrom(ground: Level, surface: Float32Array): Uint8Array {
  const { size, heights } = ground;
  const raw = new Uint8Array(size * size);
  for (let i = 0; i < raw.length; i++) {
    const h = surface[i] - heights[i];
    if (h >= LOWEST_TREE && h <= HIGHEST_TREE && surface[i] !== 0) raw[i] = Math.round(h / CANOPY_UNIT);
  }
  const out = raw.slice();
  // A single tree covers several cells at 1–2 m, but may be alone in a 10 m cell.
  if (ground.res > 3) return out;
  for (let y = 1; y < size - 1; y++)
    for (let x = 1; x < size - 1; x++) {
      const i = y * size + x;
      if (!raw[i]) continue;
      let n = 0;
      for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) if (raw[i + j * size + k]) n++;
      if (n < 4) out[i] = 0;
    }
  return out;
}

type ClassAt = (x: number, y: number) => number;

/**
 * Removes what only looks like trees. In steep rock the two height models never line up exactly, so
 * their difference shows tall "trees" on bare cliffs; the forest and land-cover maps tell them apart.
 */
export function dropFalseTrees(l: Level, canopy: Uint8Array, coverAt: ClassAt, speciesAt: ClassAt): void {
  const { size: n, heights, res } = l;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      if (!canopy[i]) continue;
      const wx = l.west + (x + 0.5) * res;
      const wy = l.north - (y + 0.5) * res;
      const cover = coverAt(wx, wy);
      if (cover === Cover.Water || cover === Cover.Glacier) {
        canopy[i] = 0;
        continue;
      }
      if (cover === Cover.Forest || cover === Cover.Urban || speciesAt(wx, wy) !== Species.None) continue;
      const e = x < n - 1 ? 1 : -1;
      const s = y < n - 1 ? n : -n;
      const slope = Math.hypot(heights[i + e] - heights[i], heights[i + s] - heights[i]) / res;
      if (slope > (res > 3 ? 0.35 : 0.6)) canopy[i] = 0;
    }
}

/** Marks cells in the crown map that belong to a building. */
export const HOUSE_MARK = 255;

/**
 * For every cell, the height of the tree it belongs to (the highest point within a crown's radius), or
 * HOUSE_MARK for buildings. Roofs are told from crowns by being smooth.
 */
export function crownMap(l: Level, canopy: Uint8Array, speciesAt: ClassAt): Uint8Array {
  const n = l.size;
  const r = Math.min(3, Math.floor(3 / l.res));
  const rows = new Uint8Array(n * n);
  const out = new Uint8Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let m = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(n - 1, x + r); k++) m = Math.max(m, canopy[y * n + k]);
      rows[y * n + x] = m;
    }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let m = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(n - 1, y + r); k++) m = Math.max(m, rows[k * n + x]);
      out[y * n + x] = m;
    }
  if (l.res > 3) return out;
  const bend = (i: number) =>
    canopy[i - 1] && canopy[i + 1] && canopy[i - n] && canopy[i + n]
      ? Math.max(Math.abs(canopy[i - 1] + canopy[i + 1] - 2 * canopy[i]), Math.abs(canopy[i - n] + canopy[i + n] - 2 * canopy[i]))
      : -1;
  const roof = new Uint8Array(n * n);
  for (let y = 2; y < n - 2; y++)
    for (let x = 2; x < n - 2; x++) {
      const i = y * n + x;
      if (canopy[i] < 8) continue;
      let smooth = 0;
      let inner = 0;
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++) {
          const b = bend(i + j * n + k);
          if (b < 0) continue;
          inner++;
          if (b <= 2) smooth++;
        }
      if (inner >= 3 && smooth >= inner * 0.75) roof[i] = 1;
    }
  // Walls, chimneys and masts are not smooth, so the whole connected thing counts as built when enough
  // of it is roof. Things that merge with a wood fall back to the cells right beside a roof.
  const seen = new Uint8Array(n * n);
  const open = (i: number) => {
    const x = i % n;
    const y = (i - x) / n;
    if (x < 2 || y < 2 || x >= n - 2 || y >= n - 2 || !canopy[i]) return false;
    return speciesAt(l.west + (x + 0.5) * l.res, l.north - (y + 0.5) * l.res) === Species.None;
  };
  for (let first = 0; first < roof.length; first++) {
    if (!roof[first] || seen[first] || !open(first)) continue;
    const thing = [first];
    seen[first] = 1;
    let roofs = 0;
    for (let k = 0; k < thing.length; k++) {
      const i = thing[k];
      roofs += roof[i];
      for (let j = -1; j <= 1; j++)
        for (let q = -1; q <= 1; q++) {
          const o = i + j * n + q;
          if (!seen[o] && open(o)) {
            seen[o] = 1;
            thing.push(o);
          }
        }
    }
    const highest = thing.reduce((m, i) => Math.max(m, canopy[i]), 0) * CANOPY_UNIT;
    // Outside the mapped forest, something small and very tall with a roof on it is a tower or a mast.
    const built = roofs > thing.length * (l.res > 1.5 ? 0.12 : 0.2) || (highest > 18 && thing.length * l.res ** 2 < 2500);
    for (const i of thing) {
      let near = 0;
      if (!built) for (let j = -2; j <= 2; j++) for (let q = -2; q <= 2; q++) near += roof[i + j * n + q];
      if (built || near >= 5) roof[i] = HOUSE_MARK;
    }
  }
  // Walls slope down into the empty cells beside them, so those belong to the building too.
  for (let y = 1; y < n - 1; y++)
    for (let x = 1; x < n - 1; x++) {
      const i = y * n + x;
      let mark = roof[i] === HOUSE_MARK;
      if (!mark && !canopy[i]) for (let j = -1; j <= 1; j++) for (let q = -1; q <= 1; q++) mark ||= roof[i + j * n + q] === HOUSE_MARK;
      if (mark) out[i] = HOUSE_MARK;
    }
  return out;
}

export function canopyAt(l: Level, canopy: Uint8Array, x: number, y: number): number {
  const fx = (x - l.west) / l.res - 0.5;
  const fy = (l.north - y) / l.res - 0.5;
  if (fx < 0 || fy < 0 || fx >= l.size - 1 || fy >= l.size - 1) return 0;
  const ix = fx | 0;
  const iy = fy | 0;
  const i = iy * l.size + ix;
  const ax = fx - ix;
  const top = canopy[i] + (canopy[i + 1] - canopy[i]) * ax;
  const bot = canopy[i + l.size] + (canopy[i + l.size + 1] - canopy[i + l.size]) * ax;
  return (top + (bot - top) * (fy - iy)) * CANOPY_UNIT;
}
