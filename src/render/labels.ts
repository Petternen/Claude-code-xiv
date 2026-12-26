/** Finds which known places can be seen from the viewpoint, with their direction and distance. */
import { CANOPY_UNIT } from '../geo/canopy';
import { Cover } from '../geo/landcover';
import { bearing, toUtm33, fromUtm33 } from '../geo/projection';
import { heightAt } from '../geo/terrain';
import type { Panorama, SceneData } from './panorama';

export const enum Kind {
  Peak = 0,
  Water = 1,
  Town = 2,
  Hut = 3,
}

/** name, kind, rank (0 = most important), latitude, longitude and, for peaks, height. */
export type PlaceRow = [string, Kind, number, number, number, number?];

export interface Label {
  name: string;
  kind: Kind;
  az: number;
  el: number;
  /** Metres. */
  dist: number;
  /** Metres above sea level, for peaks. */
  height?: number;
  /** Lower is more important. */
  order: number;
}

/** How far away each kind is worth naming, by rank. */
const REACH: Record<Kind, number[]> = {
  [Kind.Peak]: [140e3, 90e3, 55e3, 30e3],
  [Kind.Water]: [50e3, 35e3, 20e3, 10e3],
  [Kind.Town]: [50e3, 30e3, 18e3, 9e3],
  [Kind.Hut]: [30e3, 25e3, 20e3, 15e3],
};

export function visiblePlaces(pano: Panorama, data: SceneData, places: PlaceRow[]): Label[] {
  const { origin, levels, covers } = data;
  const [x0, y0] = toUtm33(origin.lat, origin.lon);
  const found: Label[] = [];
  for (const [name, kind, rank, lat, lon, listed] of places) {
    const reach = REACH[kind][rank];
    // Cheap test first: a degree of latitude is 111 km everywhere.
    if (Math.abs(lat - origin.lat) * 111000 > reach || Math.abs(lon - origin.lon) * 60000 > reach) continue;
    let [x, y] = toUtm33(lat, lon);
    const off = Math.max(Math.abs(x - x0), Math.abs(y - y0));
    const li = levels.findIndex((l) => off < l.half - 400);
    if (li < 0) continue;
    const l = levels[li];
    let height = listed;
    if (kind === Kind.Peak) {
      // Names are registered near the summit, not on it. Climb to the highest ground close by.
      if (l.res < 200) {
        const step = Math.max(l.res, 10);
        const around = Math.max(250, l.res);
        let top = heightAt(l, x, y);
        const [cx, cy] = [x, y];
        for (let j = -around; j <= around; j += step)
          for (let i = -around; i <= around; i += step) {
            const h = heightAt(l, cx + i, cy + j);
            if (h > top) [top, x, y] = [h, cx + i, cy + j];
          }
        height = Math.max(listed ?? 0, Math.round(top));
      }
      // "-tindane" names a group of summits, so one height would be wrong.
      if (/(ane|ene)$/i.test(name)) height = undefined;
    } else if (kind === Kind.Water) {
      // The middle of a winding fjord may be on land; then there is nothing sensible to point at.
      const c = covers[li];
      if (c) {
        const s = c.size / (2 * l.half);
        const at = c.classes[Math.floor((l.north - y) * s) * c.size + Math.floor((x - l.west) * s)];
        if (at !== Cover.Water && at !== Cover.Glacier) continue;
      }
    }
    const b = bearing(origin, fromUtm33(x, y));
    if (b.dist > reach || b.dist < (kind === Kind.Peak ? 300 : 150)) continue;
    const slack = Math.max(kind === Kind.Peak ? 150 : 250, l.res * 1.6, b.dist * 0.008);
    let el = NaN;
    let az = b.az;
    // A summit may hide just behind its own shoulder in one direction and show in the next.
    const spread = kind === Kind.Peak ? [0, -0.15, 0.15, -0.35, 0.35] : [0];
    for (const o of spread) {
      const p = pano.visiblePitch(b.az + o, b.dist, slack);
      if (!Number.isNaN(p) && (Number.isNaN(el) || p > el)) [el, az] = [p, b.az + o];
    }
    if (Number.isNaN(el)) continue;
    // Importance on the map counts most, then how large the place appears from here.
    const apparent = kind === Kind.Peak ? Math.min(3, (el + 3) * 0.35) : 0;
    found.push({ name, kind, az, el, dist: b.dist, height, order: rank * 1.1 + Math.log10(b.dist / 1000 + 1) * 1.6 - apparent });
  }
  // A summit the viewer stands on, or two names for one spot, would only add clutter.
  found.sort((a, b) => a.order - b.order);
  const kept: Label[] = [];
  for (const f of found)
    if (!kept.some((k) => k.kind === f.kind && Math.abs(k.az - f.az) < 0.12 && Math.abs(k.dist - f.dist) < 400)) kept.push(f);
  return kept;
}

export interface LocalTrees {
  /** Number of treetops found within about 1 km. */
  count: number;
  median: number;
  highest: number;
}

/** Measures every treetop in the 2 m laser grid around the viewpoint, by species. */
export function measureTrees(data: SceneData): (LocalTrees | null)[] {
  const li = data.levels.findIndex((l) => l.half >= 1000);
  const l = data.levels[li];
  const c = data.canopies?.[li];
  const si = data.species?.findIndex((s, i) => s && i >= li) ?? -1;
  const s = data.species?.[si];
  const tops: number[][] = [[], [], [], []];
  if (l && c && s) {
    const n = l.size;
    const from = data.levels[si];
    const k = s.size / (2 * from.half);
    const r = 2;
    for (let y = r; y < n - r; y++)
      for (let x = r; x < n - r; x++) {
        const h = c[y * n + x];
        if (h * CANOPY_UNIT < 3) continue; // Under 3 m it is as likely to be a shrub or a boulder.
        let top = true;
        for (let j = -r; j <= r && top; j++)
          for (let i = -r; i <= r; i++) {
            const o = c[(y + j) * n + x + i];
            if (o > h || (o === h && (j < 0 || (j === 0 && i < 0)))) {
              top = false;
              break;
            }
          }
        if (!top) continue;
        const wx = l.west + (x + 0.5) * l.res;
        const wy = l.north - (y + 0.5) * l.res;
        const kind = s.classes[Math.floor((from.north - wy) * k) * s.size + Math.floor((wx - from.west) * k)];
        if (kind) tops[kind].push(h * CANOPY_UNIT);
      }
  }
  return tops.slice(1).map((t) => {
    if (t.length < 20) return null;
    t.sort((a, b) => a - b);
    const q = (p: number) => t[Math.min(t.length - 1, Math.floor(p * t.length))];
    // The very highest value is often a mast or a bird, so report the 99.8th percentile.
    return { count: t.length, median: q(0.5), highest: q(0.998) };
  });
}
