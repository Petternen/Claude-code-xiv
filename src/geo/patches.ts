/** Turns stored terrain (downloaded areas or paper maps) into the levels the renderer works with. */
import { CANOPY_UNIT } from './canopy';
import type { CoverImage } from './landcover';
import type { LatLon } from './projection';
import { toUtm33 } from './projection';
import { FULL_LEVELS, VOID, type Level, type LevelSpec, type Patch } from './terrain';

export interface Scenery {
  levels: Level[];
  covers: (CoverImage | null)[];
  canopies: (Uint8Array | null)[];
  species: (CoverImage | null)[];
}

const covers = (p: Patch, x: number, y: number) => x >= p.west && y <= p.north && x < p.west + 2 * p.half && y > p.north - 2 * p.half;
const cell = (p: Patch, x: number, y: number) =>
  Math.min(p.size - 1, ((p.north - y) / p.res) | 0) * p.size + Math.min(p.size - 1, ((x - p.west) / p.res) | 0);

/** Height at a position, or VOID. Next to unknown ground the nearest known cell is used, never a blend. */
function height(p: Patch, x: number, y: number): number {
  const m = p.size - 1.001;
  const fx = Math.min(m, Math.max(0, (x - p.west) / p.res - 0.5));
  const fy = Math.min(m, Math.max(0, (p.north - y) / p.res - 0.5));
  const i = (fy | 0) * p.size + (fx | 0);
  const h = p.heights;
  const [a, b, c, d] = [h[i], h[i + 1], h[i + p.size], h[i + p.size + 1]];
  if (Math.min(a, b, c, d) <= VOID) return h[cell(p, x, y)];
  const [ax, ay] = [fx % 1, fy % 1];
  return (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay;
}

const hash = (x: number, y: number) => {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** Single trees of varying height in a wood whose usual height is known. */
function tree(x: number, y: number, usual: number): number {
  const s = 5;
  const [gx, gy] = [Math.floor(x / s), Math.floor(y / s)];
  const tall = usual * (0.65 + 0.6 * hash(gx, gy));
  const cx = (gx + 0.35 + 0.3 * hash(gy, gx + 7)) * s;
  const cy = (gy + 0.35 + 0.3 * hash(gx + 13, gy)) * s;
  const d = Math.hypot(x - cx, y - cy) / (1.1 + tall * 0.12);
  return d < 1 ? tall * (1 - 0.75 * d) : 0;
}

export const hasGround = (patches: Patch[], at: LatLon): boolean => {
  const [x, y] = toUtm33(at.lat, at.lon);
  return patches.some((p) => covers(p, x, y) && p.heights[cell(p, x, y)] > VOID);
};

/** Builds every level around a viewpoint, always from the most detailed patch that covers a cell. */
export function sceneryFrom(patches: Patch[], at: LatLon, specs: LevelSpec[] = FULL_LEVELS): Scenery {
  const [cx, cy] = toUtm33(at.lat, at.lon);
  const sorted = [...patches].sort((a, b) => a.res - b.res);
  const out: Scenery = { levels: [], covers: [], canopies: [], species: [] };
  for (const { half, size } of specs) {
    const [west, north, res] = [cx - half, cy + half, (2 * half) / size];
    const near = sorted.filter((p) => p.west < cx + half && p.north > cy - half && p.west + 2 * p.half > cx - half && p.north - 2 * p.half < cy + half);
    const heights = new Float32Array(size * size).fill(VOID);
    const wooded = half <= 5120;
    const canopy = wooded ? new Uint8Array(size * size) : null;
    const cs = size >> 1;
    const cover = new Uint8Array(cs * cs);
    const species = new Uint8Array(cs * cs);
    let known = 0;
    for (let y = 0, i = 0; y < size; y++) {
      const wy = north - (y + 0.5) * res;
      for (let x = 0; x < size; x++, i++) {
        const wx = west + (x + 0.5) * res;
        for (const p of near) {
          if (!covers(p, wx, wy)) continue;
          const h = height(p, wx, wy);
          if (h <= VOID) continue;
          heights[i] = h;
          known++;
          const c = cell(p, wx, wy);
          if (canopy && p.canopy[c]) {
            const usual = p.canopy[c] * CANOPY_UNIT;
            canopy[i] = Math.min(250, Math.round((res > 2.5 ? usual : tree(wx, wy, usual)) / CANOPY_UNIT));
          }
          if (!(x & 1) && !(y & 1)) {
            cover[(y >> 1) * cs + (x >> 1)] = p.cover[c];
            species[(y >> 1) * cs + (x >> 1)] = p.species[c];
          }
          break;
        }
      }
    }
    if (!known) break;
    out.levels.push({ half, size, res, west, north, heights });
    out.covers.push({ size: cs, classes: cover });
    out.species.push({ size: cs, classes: species });
    out.canopies.push(canopy);
  }
  return out;
}
