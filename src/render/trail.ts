/** Finds where a walking route appears in the panorama, and which parts of it can be seen. */
import { bearing, fromUtm33, toUtm33 } from '../geo/projection';
import { heightAt, VOID } from '../geo/terrain';
import type { Panorama, SceneData } from './panorama';

/** Latitude, longitude, and 1 for the first point after a break. */
export type Line = [number, number, 0 | 1][];

export interface TrailPoint {
  az: number;
  el: number;
  /** In plain sight, rather than behind a hill or trees. */
  seen: boolean;
  /** Not joined to the point before it. */
  gap: boolean;
}

const REACH = 40000;
const MOST = 1800;

export function trail(pano: Panorama, data: SceneData, line: Line): TrailPoint[] {
  const { origin, levels } = data;
  const [x0, y0] = toUtm33(origin.lat, origin.lon);
  const xy = line.map(([lat, lon]) => toUtm33(lat, lon));
  const out: TrailPoint[] = [];
  // Coarser steps for long routes, so the work stays about the same.
  let fine = 0.012;
  const place = (scale: number) => {
    const points: { x: number; y: number; gap: boolean }[] = [];
    let away = true;
    for (let i = 0; i < xy.length; i++) {
      const from = i && !line[i][2] ? xy[i - 1] : xy[i];
      const [dx, dy] = [xy[i][0] - from[0], xy[i][1] - from[1]];
      const length = Math.hypot(dx, dy);
      if (line[i][2] || !i) away = true;
      for (let t = i && !line[i][2] ? 0 : 1; ; ) {
        const x = from[0] + dx * t;
        const y = from[1] + dy * t;
        const d = Math.hypot(x - x0, y - y0);
        if (d < REACH && d > 1.5) {
          points.push({ x, y, gap: away });
          away = false;
        } else away = true;
        if (t >= 1) break;
        t = Math.min(1, t + Math.max(1, d * scale) / Math.max(1e-6, length));
      }
      if (points.length > MOST) return null;
    }
    return points;
  };
  let points = place(fine);
  while (!points) points = place((fine *= 1.6));
  let gap = false;
  for (const p of points) {
    const m = Math.max(Math.abs(p.x - x0), Math.abs(p.y - y0));
    const l = levels.find((v) => m < v.half - 2 * v.res);
    const h = l ? heightAt(l, p.x, p.y) : VOID;
    if (!(h > VOID / 1e3)) {
      gap = true;
      continue;
    }
    const b = bearing(origin, fromUtm33(p.x, p.y));
    out.push({ az: b.az, ...pano.sees(b.az, b.dist, h + 0.6), gap: p.gap || gap });
    gap = false;
  }
  return out;
}
