/** Finds the interval and a set of known heights by holding the contour lines against measured ground. */
import type { Known, Lines, Sheet } from './contours';
import type { XY } from './projection';

/** Measured heights in a square grid; 0 and below count as unknown. */
export interface Measured {
  west: number;
  north: number;
  res: number;
  size: number;
  heights: Float32Array;
}

export const measuredAt = (m: Measured, x: number, y: number): number | null => {
  const [i, j] = [Math.floor((x - m.west) / m.res), Math.floor((m.north - y) / m.res)];
  const h = i >= 0 && j >= 0 && i < m.size && j < m.size ? m.heights[j * m.size + i] : 0;
  return h > 0 ? h : null;
};

const MOST = 24;

/** `intervals` are the ones to choose from. Returns null when the lines do not follow the ground at all. */
export function seed(l: Lines, s: Pick<Sheet, 'west' | 'north' | 'res'>, m: Measured, intervals: number[]): { interval: number; known: Known[] } | null {
  const at = (i: number): [number, number] => [s.west + ((i % l.width) + 0.5) * s.res, s.north - (((i / l.width) | 0) + 0.5) * s.res];
  const pixels = new Map<number, number[]>();
  for (let i = 0; i < l.id.length; i++) {
    if (!l.id[i] || l.length[l.id[i]] < 150) continue;
    const list = pixels.get(l.id[i]);
    if (list) list.push(i);
    else pixels.set(l.id[i], [i]);
  }
  const level: { height: number; spot: number; length: number }[] = [];
  for (const p of pixels.values()) {
    const h = p.filter((_, k) => k % 4 === 0).flatMap((i) => measuredAt(m, ...at(i)) ?? []).sort((a, b) => a - b);
    if (h.length < 20) continue;
    const height = h[h.length >> 1];
    // A line that climbs is a stream, a road or two contours grown together.
    if (h[Math.floor(h.length * 0.9)] - h[Math.floor(h.length * 0.1)] > 12) continue;
    level.push({ height, spot: p[p.length >> 1], length: p.length });
  }
  if (level.length < 6) return null;
  const off = (h: number, v: number) => Math.abs(h / v - Math.round(h / v));
  const total = level.reduce((t, e) => t + e.length, 0);
  // How well the heights gather around whole steps: 1 is perfect, and a wrong step gives about 0.
  // Every 20 m line is also a 10 m line, so the largest interval that fits is the right one.
  const fits = (v: number) => level.reduce((t, e) => t + e.length * Math.cos((2 * Math.PI * e.height) / v), 0) / total;
  const interval = [...intervals].sort((a, b) => b - a).find((v) => fits(v) > 0.4);
  if (!interval) return null;
  const good = level.filter((e) => off(e.height, interval) < 0.2).sort((a, b) => b.length - a.length);
  const chosen: typeof good = [];
  const apart = Math.hypot(l.width, l.height) / 14;
  for (const e of good) {
    if (chosen.length >= MOST) break;
    if (chosen.every((c) => Math.hypot((c.spot % l.width) - (e.spot % l.width), ((c.spot / l.width) | 0) - ((e.spot / l.width) | 0)) > apart)) chosen.push(e);
  }
  return { interval, known: chosen.map((e) => ({ utm: at(e.spot), height: Math.round(e.height / interval) * interval })) };
}

/**
 * Finds how the map must be moved to lie right. Along a contour line the measured height is constant,
 * so where it is not, the slope of the ground tells which way the line is displaced. The displacement
 * may vary evenly across the sheet, which covers shift, turn, scale and skew.
 * Returns points with their old and new position, or null when nothing gets better.
 */
export function refine(l: Lines, s: Pick<Sheet, 'west' | 'north' | 'res'>, m: Measured): { from: XY; to: XY }[] | null {
  const [w, h] = [l.width, l.height];
  const lines = new Map<number, [x: number, y: number][]>();
  for (let i = 0; i < l.id.length; i++) {
    if (!l.id[i] || l.length[l.id[i]] < 100 || (i * 7) % 5) continue;
    const list = lines.get(l.id[i]);
    const p: [number, number] = [(i % w) / w - 0.5, ((i / w) | 0) / h - 0.5];
    if (list) list.push(p);
    else lines.set(l.id[i], [p]);
  }
  const at = (x: number, y: number): XY => [s.west + (x + 0.5) * w * s.res, s.north - (y + 0.5) * h * s.res];
  const basis = (x: number, y: number) => [1, x, y, x * y];
  const N = 8;
  let c = new Array<number>(N).fill(0);
  const move = (x: number, y: number): XY => {
    const [ux, uy] = at(x, y);
    const b = basis(x, y);
    return [ux + b.reduce((t, v, k) => t + v * c[k], 0), uy + b.reduce((t, v, k) => t + v * c[k + 4], 0)];
  };
  const smooth = (x: number, y: number): number | null => {
    const [fx, fy] = [(x - m.west) / m.res - 0.5, (m.north - y) / m.res - 0.5];
    const [i, j] = [Math.floor(fx), Math.floor(fy)];
    if (i < 0 || j < 0 || i >= m.size - 1 || j >= m.size - 1) return null;
    const o = j * m.size + i;
    const [a, b, d, e] = [m.heights[o], m.heights[o + 1], m.heights[o + m.size], m.heights[o + m.size + 1]];
    if (Math.min(a, b, d, e) <= 0) return null;
    const [ax, ay] = [fx - i, fy - j];
    return (a * (1 - ax) + b * ax) * (1 - ay) + (d * (1 - ax) + e * ax) * ay;
  };
  let first = 0;
  let last = Infinity;
  let kept = c;
  for (let turn = 0; turn < 14; turn++) {
    const A = Array.from({ length: N }, () => new Float64Array(N + 1));
    const off: number[] = [];
    const wide = turn < 5 ? 12 : 5;
    for (const p of lines.values()) {
      const rows: { r: number; g: number[] }[] = [];
      for (const [x, y] of p) {
        const [ux, uy] = move(x, y);
        const v = smooth(ux, uy);
        const e = m.res * 1.5;
        const [x1, x2, y1, y2] = [smooth(ux - e, uy), smooth(ux + e, uy), smooth(ux, uy - e), smooth(ux, uy + e)];
        if (v === null || x1 === null || x2 === null || y1 === null || y2 === null) continue;
        const [gx, gy] = [(x2 - x1) / (2 * e), (y2 - y1) / (2 * e)];
        const b = basis(x, y);
        rows.push({ r: v, g: [...b.map((q) => q * gx), ...b.map((q) => q * gy)] });
      }
      if (rows.length < 15) continue;
      const middle = rows.map((q) => q.r).sort((a, b) => a - b)[rows.length >> 1];
      // Streams, roads and joined contours climb, and must not pull the map with them.
      const weight = rows.map((q) => 1 / (1 + ((q.r - middle) / wide) ** 2));
      const sum = weight.reduce((a, b) => a + b, 0);
      const mean = rows.reduce((t, q, k) => t + weight[k] * q.r, 0) / sum;
      const slope = Array.from({ length: N }, (_, n) => rows.reduce((t, q, k) => t + weight[k] * q.g[n], 0) / sum);
      rows.forEach((q, k) => {
        off.push(Math.abs(q.r - middle));
        const g = q.g.map((v, n) => v - slope[n]);
        for (let i = 0; i < N; i++) {
          for (let j = 0; j < N; j++) A[i][j] += weight[k] * g[i] * g[j];
          A[i][N] -= weight[k] * g[i] * (q.r - mean);
        }
      });
    }
    if (off.length < 500) return null;
    off.sort((a, b) => a - b);
    const miss = off[off.length >> 1];
    if (!turn) first = miss;
    if (miss < last) [last, kept] = [miss, c];
    // A weak pull towards standing still keeps flat ground from sliding away.
    for (let i = 0; i < N; i++) A[i][i] += 1e-3 * off.length * 0.01;
    for (let i = 0; i < N; i++) {
      let p = i;
      for (let r = i + 1; r < N; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      [A[i], A[p]] = [A[p], A[i]];
      for (let r = 0; r < N; r++) {
        if (r === i) continue;
        const f = A[r][i] / A[i][i];
        for (let k = i; k <= N; k++) A[r][k] -= f * A[i][k];
      }
    }
    const step = A.map((r, i) => r[N] / r[i]);
    if (!step.every(Number.isFinite)) break;
    c = c.map((v, i) => v + step[i]);
  }
  if (last > first * 0.95) return null;
  c = kept;
  const out: { from: XY; to: XY }[] = [];
  for (const y of [-0.45, 0, 0.45]) for (const x of [-0.45, 0, 0.45]) out.push({ from: at(x, y), to: move(x, y) });
  return out;
}
