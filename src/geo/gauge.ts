/**
 * Placing a map by what is printed on it: a scale with a measured distance, or the kilometre grid.
 * Both give the size of the picture on the ground, so one known place is enough. A grid corner with
 * its printed coordinates is such a place in itself.
 */
import { apply, fit, invert, type Matrix, type Tie } from './fit';
import { fromUtm, fromUtm33, toUtm, toUtm33, type LatLon, type XY } from './projection';

export interface Corner {
  zone: number;
  x: number;
  y: number;
}

export type Gauge =
  /** Two places and the distance between them. North is taken to be straight up. */
  | { kind: 'scale'; px: XY[]; metres: number | null }
  /** Corners of a rectangle in the grid: top left, top right, bottom right, bottom left. */
  | { kind: 'grid'; px: XY[]; across: number; down: number; corner: Corner | null };

/** The zone printed on maps of the place. Southern Norway uses 32 all the way to the west coast. */
export const zoneOf = ({ lat, lon }: LatLon): number => (lat < 64 && lon >= 3 && lon < 12 ? 32 : Math.min(36, Math.max(31, Math.floor(lon / 6) + 31)));

/** "50 000", "50.000" and "1:50 000" all mean 50000. */
export function parseScale(text: string): number | null {
  const v = Number(text.replace(/^\s*1\s*:/, '').replace(/[\s.]/g, ''));
  return Number.isFinite(v) && v >= 500 && v <= 5e6 ? v : null;
}

/** Reads the numbers along the edge of the map, in kilometres or metres: "32V 463 6834" or "463000 6834000". */
export function parseCorner(text: string, zone: number): Corner | null {
  const m = text.trim().match(/^(?:(3[1-6])\s*[VWX]?[\s,]+)?0?(\d{3,7})[\s,]+(\d{3,7})$/i);
  if (!m) return null;
  let [a, b] = [m[2], m[3]];
  // The northing is always one digit longer, so the order does not matter.
  if (a.length === b.length + 1) [a, b] = [b, a];
  const k = a.length === 3 && b.length === 4 ? 1000 : a.length === 6 && b.length === 7 ? 1 : 0;
  if (!k) return null;
  const c = { zone: Number(m[1] ?? zone), x: Number(a) * k, y: Number(b) * k };
  const { lat, lon } = fromUtm(c.zone, c.x, c.y);
  return lat > 57 && lat < 72 && lon > 3 && lon < 33 ? c : null;
}

/** The marks in metres from an arbitrary starting point, or null until there are enough of them. */
function local(g: Gauge): Tie[] | null {
  if (g.px.length < 2) return null;
  if (g.kind === 'grid') {
    const at: XY[] = [[0, 0], [g.across, 0], [g.across, -g.down], [0, -g.down]];
    return g.px.map((px, i) => ({ px, utm: at[i] }));
  }
  const long = Math.hypot(g.px[0][0] - g.px[1][0], g.px[0][1] - g.px[1][1]);
  if (!g.metres || long < 1) return null;
  const k = g.metres / long;
  return g.px.map((px) => ({ px, utm: [px[0] * k, -px[1] * k] }));
}

export interface Placement {
  toPx: Matrix | null;
  /** The points the placement rests on, the user's own first. */
  ties: Tie[];
  /** The stated distance held against the one the points give; 1 is a perfect match. */
  ratio: number | null;
}

/** Joins the user's own points with what the scale or the grid says. */
export function place(own: Tie[], g: Gauge | null): Placement {
  const alone = { toPx: fit(own), ties: own, ratio: null };
  const marks = g && local(g);
  const frame = marks && fit(marks);
  if (!g || !marks || !frame) return alone;
  const corner = g.kind === 'grid' ? g.corner : null;
  if (!corner && !own.length) return alone;
  const zone = corner?.zone ?? zoneOf(fromUtm33(...own[0].utm));
  // Where the starting point lies, as the average of what each known place says.
  let [x, y] = corner ? [corner.x, corner.y] : [0, 0];
  if (!corner)
    for (const t of own) {
      const { lat, lon } = fromUtm33(...t.utm);
      const [here, rel] = [toUtm(zone, lat, lon), apply(invert(frame), t.px)];
      [x, y] = [x + (here[0] - rel[0]) / own.length, y + (here[1] - rel[1]) / own.length];
    }
  const given = marks.map((t): Tie => {
    const { lat, lon } = fromUtm(zone, x + t.utm[0], y + t.utm[1]);
    return { px: t.px, utm: toUtm33(lat, lon) };
  });
  // Two marks alone say nothing the points do not say better, but they can still check them.
  const ties = own.length < 2 && !corner ? given : corner || given.length === 4 ? [...own, ...given] : own;
  const toPx = fit(ties);
  let ratio = null;
  if (toPx && own.length > 1) {
    const [a, b] = [0, 1].map((i) => apply(invert(toPx), g.px[i]));
    ratio = Math.hypot(a[0] - b[0], a[1] - b[1]) / Math.hypot(marks[0].utm[0] - marks[1].utm[0], marks[0].utm[1] - marks[1].utm[1]);
  }
  return { toPx, ties, ratio };
}

/** Where the next grid corner should be, so that it only needs a small adjustment. */
export function nextCorner(g: Gauge): XY | null {
  if (g.kind !== 'grid') return null;
  const [a, b, c] = g.px;
  if (g.px.length === 2) {
    const k = g.down / g.across;
    return [b[0] - (b[1] - a[1]) * k, b[1] + (b[0] - a[0]) * k];
  }
  return g.px.length === 3 ? [a[0] + c[0] - b[0], a[1] + c[1] - b[1]] : null;
}
