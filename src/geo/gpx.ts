/** Reads GPX files and answers questions about a route: length, climb, walking time, good stops. */
import { bearing, toUtm33, type LatLon } from './projection';

export interface RoutePoint extends LatLon {
  /** Metres above sea level, when known. */
  ele: number | null;
  /** First point after a break in the recording; the stretch before it was not walked. */
  gap?: boolean;
}

export interface GpxRoute {
  name: string;
  points: RoutePoint[];
}

const MOST_POINTS = 4000;
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, d, h, n) => (d || h ? String.fromCodePoint(Math.min(0x10ffff, parseInt(d ?? h, d ? 10 : 16))) : (entities[n] ?? all)))
    .trim();

/** GPX is a small, fixed vocabulary, so a few patterns read it without an XML library. */
export function parseGpx(text: string, fallback: string): GpxRoute {
  const xml = text.replace(/<!--[\s\S]*?-->/g, '');
  if (!/<(?:\w+:)?gpx[\s>]/i.test(xml)) throw new Error('Filen er ikke en GPX-fil.');
  const read = (list: string, item: string) => {
    const points: RoutePoint[] = [];
    for (const [, body] of xml.matchAll(new RegExp(`<(?:\\w+:)?${list}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${list}>`, 'g'))) {
      let first = points.length > 0;
      for (const [, attributes, , inner = ''] of body.matchAll(new RegExp(`<(?:\\w+:)?${item}\\s([^>]*?)(/>|>([\\s\\S]*?)</(?:\\w+:)?${item}>)`, 'g'))) {
        const value = (k: string) => Number(new RegExp(`\\b${k}\\s*=\\s*["']\\s*([-\\d.eE+]+)`).exec(attributes)?.[1] ?? NaN);
        const [lat, lon] = [value('lat'), value('lon')];
        if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) continue;
        const ele = Number(/<(?:\w+:)?ele>\s*([-\d.eE+]+)/.exec(inner)?.[1] ?? NaN);
        points.push({ lat, lon, ele: Number.isFinite(ele) ? ele : null, ...(first && { gap: true }) });
        first = false;
      }
    }
    return points;
  };
  let points = read('trkseg', 'trkpt');
  if (points.length < 2) points = read('rte', 'rtept');
  if (points.length < 2) throw new Error('Filen har ingen rute. Den må inneholde et spor eller en rute, ikke bare enkeltpunkter.');
  const title = /<(?:\w+:)?(?:trk|rte|metadata)>\s*(?:<(?!(?:\w+:)?(?:trkseg|rtept))[^>]*>[^<]*<\/[^>]*>\s*)*?<(?:\w+:)?name>([\s\S]*?)<\/(?:\w+:)?name>/;
  return { name: (plain(title.exec(xml)?.[1] ?? '') || fallback).slice(0, 60), points: simplify(points) };
}

/** Drops points that lie within a few metres of the line between their neighbours (Douglas–Peucker). */
export function simplify(points: RoutePoint[], tolerance = 3): RoutePoint[] {
  const xy = points.map((p) => toUtm33(p.lat, p.lon));
  const keep = new Uint8Array(points.length);
  const starts = points.flatMap((p, i) => (i === 0 || p.gap ? [i] : []));
  starts.forEach((from, k) => {
    const to = (starts[k + 1] ?? points.length) - 1;
    keep[from] = keep[to] = 1;
    const stack: [number, number][] = [[from, to]];
    while (stack.length) {
      const [a, b] = stack.pop()!;
      const [dx, dy] = [xy[b][0] - xy[a][0], xy[b][1] - xy[a][1]];
      const len2 = dx * dx + dy * dy;
      let [worst, at] = [tolerance, -1];
      for (let i = a + 1; i < b; i++) {
        const [px, py] = [xy[i][0] - xy[a][0], xy[i][1] - xy[a][1]];
        const t = len2 ? Math.min(1, Math.max(0, (px * dx + py * dy) / len2)) : 0;
        const off = Math.hypot(px - t * dx, py - t * dy);
        if (off > worst) [worst, at] = [off, i];
      }
      if (at < 0) continue;
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  });
  const out = points.filter((_, i) => keep[i]);
  return out.length > MOST_POINTS ? simplify(points, tolerance * 2) : out;
}

/** Metres walked at every point. */
export function distances(points: RoutePoint[]): Float64Array {
  const d = new Float64Array(points.length);
  for (let i = 1; i < d.length; i++) d[i] = d[i - 1] + (points[i].gap ? 0 : bearing(points[i - 1], points[i]).dist);
  return d;
}

/** Position a number of metres along the route. */
export function along(points: RoutePoint[], dist: Float64Array, metres: number): RoutePoint {
  let [a, b] = [0, dist.length - 1];
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (dist[m] <= metres) a = m;
    else b = m;
  }
  const step = dist[b] - dist[a];
  const f = step > 0 ? Math.min(1, Math.max(0, (metres - dist[a]) / step)) : 0;
  const [p, q] = [points[a], points[b]];
  return { lat: p.lat + (q.lat - p.lat) * f, lon: p.lon + (q.lon - p.lon) * f, ele: p.ele === null || q.ele === null ? p.ele : p.ele + (q.ele - p.ele) * f };
}

/** The point of the route closest to a place: metres from the start, and metres away from it. */
export function nearest(points: RoutePoint[], dist: Float64Array, at: LatLon): { metres: number; off: number } {
  const [x, y] = toUtm33(at.lat, at.lon);
  const xy = points.map((p) => toUtm33(p.lat, p.lon));
  let best = { metres: 0, off: Math.hypot(xy[0][0] - x, xy[0][1] - y) };
  for (let i = 1; i < xy.length; i++) {
    const a = points[i].gap ? xy[i] : xy[i - 1];
    const [dx, dy] = [xy[i][0] - a[0], xy[i][1] - a[1]];
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / len2)) : 1;
    const off = Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y);
    if (off < best.off) best = { metres: dist[i - 1] + (dist[i] - dist[i - 1]) * t, off };
  }
  return best;
}

/** Heights at even steps along the route. */
export interface Profile {
  /** Metres between samples. */
  step: number;
  heights: number[];
}

/** Total climb. Rises under 5 m are ignored, since they are as likely to be noise as hills. */
export function climb(heights: number[]): number {
  let [sum, low, high] = [0, heights[0] ?? 0, heights[0] ?? 0];
  for (const h of heights) {
    if (h > high) high = h;
    else if (high - h > 5) {
      if (high - low > 5) sum += high - low;
      low = high = h;
    }
    if (h < low) low = high = h;
  }
  return sum + (high - low > 5 ? high - low : 0);
}

/** Naismith's rule: 5 km an hour, and an hour more for every 600 m climbed. */
export const walkingMinutes = (metres: number, climbed: number) => (metres / 5000) * 60 + climbed / 10;

export const minutesTo = (p: Profile, metres: number) => walkingMinutes(metres, climb(p.heights.slice(0, Math.floor(metres / p.step) + 1)));

/** Stops worth a look: the start, the end, and the highest places in between, well apart. */
export function stops(p: Profile): number[] {
  const n = p.heights.length;
  const length = p.step * (n - 1);
  const apart = Math.max(300, length / 10);
  const chosen = [0, length];
  const byHeight = p.heights.map((h, i) => [h, i * p.step]).sort((a, b) => b[0] - a[0]);
  for (const [, m] of byHeight) {
    if (chosen.length >= 9) break;
    if (chosen.every((c) => Math.abs(c - m) >= apart)) chosen.push(m);
  }
  return chosen.sort((a, b) => a - b);
}

export function heightAlong(p: Profile, metres: number): number {
  const f = Math.min(p.heights.length - 1, Math.max(0, metres / p.step || 0));
  const i = Math.min(p.heights.length - 2, Math.floor(f));
  return p.heights[i] + (p.heights[i + 1] - p.heights[i]) * (f - i);
}
