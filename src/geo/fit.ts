/** Places a photographed map: finds the transform from map coordinates (UTM33) to pixels in the picture. */
import type { XY } from './projection';

/** One place marked both in the picture and on the national map. */
export interface Tie {
  px: XY;
  utm: XY;
}

/** Row-major 3×3 matrix. */
export type Matrix = number[];

export const apply = (m: Matrix, [x, y]: XY): XY => {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
};

const multiply = (a: Matrix, b: Matrix): Matrix =>
  Array.from({ length: 9 }, (_, i) => [0, 1, 2].reduce((s, k) => s + a[((i / 3) | 0) * 3 + k] * b[k * 3 + (i % 3)], 0));

export function invert(m: Matrix): Matrix {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det);
}

/** Least squares by the normal equations; the inputs are normalised, so this is accurate enough. */
function solve(rows: number[][], rhs: number[]): number[] | null {
  const n = rows[0].length;
  const m = Array.from({ length: n }, (_, i) => [
    ...Array.from({ length: n }, (_, j) => rows.reduce((s, r) => s + r[i] * r[j], 0)),
    rows.reduce((s, r, k) => s + r[i] * rhs[k], 0),
  ]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-9) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((r, i) => r[n] / r[i]);
}

/** Centres the points and scales them to about 1, with the matrix that does so. */
function normalise(p: XY[]): { q: XY[]; m: Matrix } {
  const cx = p.reduce((s, v) => s + v[0], 0) / p.length;
  const cy = p.reduce((s, v) => s + v[1], 0) / p.length;
  const s = 1 / Math.max(1e-9, Math.sqrt(p.reduce((a, v) => a + (v[0] - cx) ** 2 + (v[1] - cy) ** 2, 0) / p.length));
  return { q: p.map(([x, y]) => [(x - cx) * s, (y - cy) * s]), m: [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1] };
}

/**
 * Two points give position, scale and rotation; three also allow skew; four or more correct the
 * perspective of a photo taken at an angle. Returns null when the points cannot decide it.
 */
export function fit(ties: Tie[], kind = Math.min(4, ties.length)): Matrix | null {
  if (kind < 2) return null;
  const a = normalise(ties.map((t) => t.utm));
  const b = normalise(ties.map((t) => t.px));
  const rows: number[][] = [];
  const rhs: number[] = [];
  a.q.forEach(([x, y], i) => {
    const [u, v] = b.q[i];
    if (kind === 2) {
      // Rows count downwards in a picture while north is up, so the turn is mirrored.
      rows.push([x, y, 1, 0], [-y, x, 0, 1]);
    } else if (kind === 3) rows.push([x, y, 1, 0, 0, 0], [0, 0, 0, x, y, 1]);
    else rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]);
    rhs.push(u, v);
  });
  const s = solve(rows, rhs);
  if (!s) return null;
  const h = kind === 2 ? [s[0], s[1], s[2], s[1], -s[0], s[3], 0, 0, 1] : kind === 3 ? [...s, 0, 0, 1] : [...s, 1];
  const m = multiply(invert(b.m), multiply(h, a.m));
  return m.every(Number.isFinite) ? m : null;
}

export interface Quality {
  /** Typical distance in metres between the marked points and the finished placement. Null when nothing can check it. */
  error: number | null;
  /** The point that fits worst, when the others agree much better without it. */
  worst: number | null;
}

/** Typical miss per point, allowing for how much the points were free to bend the fit to themselves. */
function spread(ties: Tie[], kind: number): number {
  const free = 2 * ties.length - [4, 6, 8][kind - 2];
  const m = free > 0 ? fit(ties, kind) : null;
  if (!m) return Infinity;
  const back = invert(m);
  const sum = ties.reduce((s, t) => {
    const [x, y] = apply(back, t.px);
    return s + (x - t.utm[0]) ** 2 + (y - t.utm[1]) ** 2;
  }, 0);
  return Math.sqrt((2 * sum) / free);
}

/**
 * With just enough points any placement fits exactly, which proves nothing. Three or four points are
 * therefore checked as if the picture were taken straight on, and only trusted when that nearly fits.
 */
export function quality(ties: Tie[]): Quality {
  const n = ties.length;
  if (n < 3) return { error: null, worst: null };
  if (n < 5) {
    const e = Math.min(spread(ties, 2), n > 3 ? spread(ties, 3) : Infinity);
    const wide = Math.max(...ties.map((a) => Math.max(...ties.map((b) => Math.hypot(a.utm[0] - b.utm[0], a.utm[1] - b.utm[1])))));
    return { error: e < wide / 100 ? e : null, worst: null };
  }
  const error = spread(ties, 4);
  if (n < 6) return { error, worst: null };
  const without = ties.map((_, i) => spread(ties.filter((_, k) => k !== i), 4));
  const least = Math.min(...without);
  return { error, worst: error > 40 && least < error / 3 ? without.indexOf(least) : null };
}
