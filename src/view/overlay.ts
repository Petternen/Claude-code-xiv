/** Draws names, the north line, the compass rose and the tree legend on top of a picture. */
import type { Kind, Label } from '../render/labels';
import { TREE_SCALE } from '../render/panorama';
import type { TrailPoint } from '../render/trail';

export interface Layers {
  peaks: boolean;
  water: boolean;
  towns: boolean;
  huts: boolean;
  north: boolean;
  trees: boolean;
  treeHeights: boolean;
  /** The sun's way across the sky on the chosen day. */
  sunPath: boolean;
  route: boolean;
}

export interface SunPath {
  /** Every few minutes through the day. */
  points: { az: number; el: number; minutes: number; seen: boolean }[];
  now: { az: number; el: number };
}

interface Extras {
  sunPath: SunPath | null;
  trails: TrailPoint[][];
}

export const LAYERS: Layers = { peaks: true, water: true, towns: true, huts: true, north: true, trees: true, treeHeights: false, sunPath: true, route: true };

export interface Frame {
  width: number;
  height: number;
  /** Size of a CSS pixel in this picture. */
  scale: number;
  /** Position of a direction, or null when it is behind the viewer. */
  project: (az: number, el: number) => [number, number] | null;
  /** Free space for names: distance from the top, and for the rose and legend from the bottom. */
  top: number;
  bottom: number;
  /** Where the viewer looks, for the rose; null when the rose is drawn on the ground instead. */
  heading: number | null;
}

export interface Placed {
  label: Label;
  x: number;
  y: number;
  /** Left and top of the box. */
  left: number;
  boxTop: number;
  width: number;
}

const KEYS = ['peaks', 'water', 'towns', 'huts'] as const;
const COLOURS: Record<Kind, string> = { 0: '#ffd9a0', 1: '#8fd6ff', 2: '#ffffff', 3: '#ffa58c' };
const NORTH = '#ff5a36';
export const ROUTE = '#0a6cff';
const INK = 'rgb(22 34 43 / 0.76)';
const FONT = 'system-ui, sans-serif';
const BOX = 36;

export function distanceText(m: number): string {
  if (m < 950) return `${Math.round(m / 50) * 50} m`;
  const km = m / 1000;
  return `${km < 9.95 ? km.toFixed(1).replace('.', ',') : Math.round(km)} km`;
}

export const detailText = (l: Label) =>
  l.height === undefined ? distanceText(l.dist) : `${distanceText(l.dist)} · ${Math.round(l.height)} moh.`;

/** Picks and positions names so none overlap; the most important are placed first. */
export function placeLabels(labels: Label[], layers: Layers, f: Frame, widthOf: (l: Label) => number): Placed[] {
  const { scale: s } = f;
  const placed: Placed[] = [];
  const box = BOX * s;
  const most = Math.round(6 + f.width / s / 45);
  for (const label of labels) {
    if (placed.length >= most) break;
    if (!layers[KEYS[label.kind]]) continue;
    const p = f.project(label.az, label.el);
    if (!p) continue;
    const [x, y] = p;
    if (x < 0 || x > f.width || y < f.top + 10 * s || y > f.height - f.bottom) continue;
    const width = widthOf(label);
    const left = Math.min(f.width - width - 4 * s, Math.max(4 * s, x - width / 2));
    // Raise the name step by step until it is clear of the others.
    for (let k = 0; k < 6; k++) {
      const boxTop = y - (18 + k * (BOX + 4)) * s - box;
      if (boxTop < f.top) break;
      const free = placed.every((o) => {
        const boxes = left < o.left + o.width + 4 * s && o.left < left + width + 4 * s && boxTop < o.boxTop + box + 3 * s && o.boxTop < boxTop + box + 3 * s;
        // Leader lines must not run through another name.
        const mine = x > o.left - 2 * s && x < o.left + o.width + 2 * s && o.boxTop > boxTop && o.boxTop < y;
        const theirs = o.x > left - 2 * s && o.x < left + width + 2 * s && boxTop > o.boxTop && boxTop < o.y;
        return !boxes && !mine && !theirs;
      });
      if (free) {
        placed.push({ label, x, y, left, boxTop, width });
        break;
      }
    }
  }
  return placed;
}

function symbol(g: CanvasRenderingContext2D, kind: Kind, x: number, y: number, r: number): void {
  g.fillStyle = COLOURS[kind];
  g.strokeStyle = COLOURS[kind];
  g.lineWidth = r * 0.45;
  g.beginPath();
  if (kind === 0) {
    g.moveTo(x, y - r);
    g.lineTo(x + r, y + r * 0.8);
    g.lineTo(x - r, y + r * 0.8);
    g.fill();
  } else if (kind === 1) {
    for (const dy of [-0.4, 0.5]) {
      g.moveTo(x - r, y + dy * r);
      g.quadraticCurveTo(x - r / 2, y + (dy - 0.7) * r, x, y + dy * r);
      g.quadraticCurveTo(x + r / 2, y + (dy + 0.7) * r, x + r, y + dy * r);
    }
    g.stroke();
  } else if (kind === 2) {
    g.arc(x, y, r * 0.75, 0, 7);
    g.fill();
  } else {
    g.moveTo(x - r, y);
    g.lineTo(x, y - r);
    g.lineTo(x + r, y);
    g.lineTo(x + r * 0.7, y);
    g.lineTo(x + r * 0.7, y + r);
    g.lineTo(x - r * 0.7, y + r);
    g.lineTo(x - r * 0.7, y);
    g.fill();
  }
}

/** A compass rose whose north arm points along `turn` degrees clockwise from straight up. */
export function drawRose(g: CanvasRenderingContext2D, x: number, y: number, r: number, turn: number): void {
  g.save();
  g.translate(x, y);
  g.fillStyle = INK;
  g.beginPath();
  g.arc(0, 0, r, 0, 7);
  g.fill();
  g.rotate((turn * Math.PI) / 180);
  for (let i = 0; i < 4; i++) {
    const arm = r * (i ? 0.56 : 0.66);
    for (const side of [-1, 1]) {
      g.fillStyle = i ? (side < 0 ? '#fff' : '#aab6be') : side < 0 ? NORTH : '#c93a17';
      g.beginPath();
      g.moveTo(0, i ? -arm : -arm + r * 0.06);
      g.lineTo(side * r * 0.17, -r * 0.17);
      g.lineTo(0, 0);
      g.fill();
    }
    g.rotate(Math.PI / 2);
  }
  g.fillStyle = '#fff';
  g.font = `600 ${r * 0.36}px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('N', 0, -r * 0.79);
  g.restore();
}

function drawNorthLine(g: CanvasRenderingContext2D, f: Frame): void {
  const { scale: s } = f;
  g.beginPath();
  let pen = false;
  let head: [number, number] | null = null;
  for (let el = -80; el <= 24; el += 2) {
    const p = f.project(0, el);
    if (!p) {
      pen = false;
      continue;
    }
    if (pen) g.lineTo(...p);
    else g.moveTo(...p);
    pen = true;
    if (p[1] > f.top + 14 * s) head = p;
  }
  g.lineCap = 'round';
  g.strokeStyle = 'rgb(255 255 255 / 0.75)';
  g.lineWidth = 4.5 * s;
  g.stroke();
  g.strokeStyle = NORTH;
  g.lineWidth = 2.5 * s;
  g.stroke();
  if (!head) return;
  const [x, y] = head;
  g.fillStyle = NORTH;
  g.beginPath();
  g.arc(x, y, 14 * s, 0, 7);
  g.fill();
  g.fillStyle = '#fff';
  g.font = `600 ${15 * s}px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('N', x, y + s);
}

function drawLegend(g: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  const [w, h] = [184 * s, 52 * s];
  g.fillStyle = INK;
  g.beginPath();
  g.roundRect(x, y - h, w, h, 8 * s);
  g.fill();
  const top = TREE_SCALE[TREE_SCALE.length - 1][0];
  const [bx, bw] = [x + 12 * s, w - 30 * s];
  const paint = g.createLinearGradient(bx, 0, bx + bw, 0);
  for (const [m, r, gr, b] of TREE_SCALE) paint.addColorStop(m / top, `rgb(${r} ${gr} ${b})`);
  g.fillStyle = paint;
  g.fillRect(bx, y - h + 24 * s, bw, 8 * s);
  g.fillStyle = '#fff';
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  g.font = `600 ${12 * s}px ${FONT}`;
  g.fillText('Trehøyde, inntil 5 km unna', bx, y - h + 17 * s);
  g.font = `400 ${12 * s}px ${FONT}`;
  g.textAlign = 'center';
  for (const [m] of TREE_SCALE) g.fillText(m === top ? `${m} m` : String(m), bx + (m / top) * bw, y - h + 44 * s);
}

/** Joins points into strokes, broken where the line leaves the picture or runs around its back. */
function strokes(f: Frame, points: { az: number; el: number; gap?: boolean }[], wanted: (i: number) => boolean): Path2D {
  const path = new Path2D();
  let last: [number, number] | null = null;
  points.forEach((q, i) => {
    const p = f.project(q.az, q.el);
    const far = !p || Math.abs(p[0]) > 4 * f.width || Math.abs(p[1]) > 4 * f.height;
    if (last && p && !far && !q.gap && wanted(i) && Math.abs(p[0] - last[0]) < f.width / 2) {
      path.moveTo(...last);
      path.lineTo(...p);
    }
    last = far ? null : p;
  });
  return path;
}

function drawTrail(g: CanvasRenderingContext2D, f: Frame, points: TrailPoint[]): void {
  const { scale: s } = f;
  const shown = strokes(f, points, (i) => points[i].seen);
  const hidden = strokes(f, points, (i) => !points[i].seen);
  g.lineCap = g.lineJoin = 'round';
  g.strokeStyle = 'rgb(120 200 255 / 0.55)';
  g.lineWidth = 2 * s;
  g.setLineDash([1 * s, 5 * s]);
  g.stroke(hidden);
  g.setLineDash([]);
  g.strokeStyle = '#fff';
  g.lineWidth = 6 * s;
  g.stroke(shown);
  g.strokeStyle = ROUTE;
  g.lineWidth = 3.5 * s;
  g.stroke(shown);
}

function drawSunPath(g: CanvasRenderingContext2D, f: Frame, { points, now }: SunPath): void {
  const { scale: s } = f;
  g.lineCap = 'round';
  g.lineWidth = 2 * s;
  g.strokeStyle = 'rgb(255 214 90 / 0.95)';
  g.stroke(strokes(f, points, (i) => points[i].seen));
  g.strokeStyle = 'rgb(255 214 90 / 0.35)';
  g.stroke(strokes(f, points, (i) => !points[i].seen && points[i].el > -6));
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `600 ${12 * s}px ${FONT}`;
  for (const q of points) {
    if (q.minutes % 60 || !q.seen) continue;
    const p = f.project(q.az, q.el);
    if (!p || p[1] < f.top) continue;
    g.fillStyle = INK;
    g.beginPath();
    g.roundRect(p[0] - 12 * s, p[1] - 9 * s, 24 * s, 18 * s, 8 * s);
    g.fill();
    g.fillStyle = '#ffe08a';
    g.fillText(String(q.minutes / 60).padStart(2, '0'), p[0], p[1] + s);
  }
  const p = f.project(now.az, now.el);
  if (!p) return;
  g.strokeStyle = '#ffd65a';
  g.lineWidth = 2.5 * s;
  g.beginPath();
  g.arc(p[0], p[1], 15 * s, 0, 7);
  g.stroke();
}

export function drawOverlay(g: CanvasRenderingContext2D, f: Frame, labels: Label[], layers: Layers, extras: Extras): void {
  const { scale: s } = f;
  if (layers.sunPath && extras.sunPath) drawSunPath(g, f, extras.sunPath);
  if (layers.route) for (const t of extras.trails) drawTrail(g, f, t);
  if (layers.north) drawNorthLine(g, f);
  const big = `600 ${14 * s}px ${FONT}`;
  const small = `400 ${12 * s}px ${FONT}`;
  const widthOf = (l: Label) => {
    g.font = big;
    const a = g.measureText(l.name).width + 16 * s;
    g.font = small;
    return Math.max(a, g.measureText(detailText(l)).width) + 16 * s;
  };
  const placed = placeLabels(labels, layers, f, widthOf);
  for (const p of placed) {
    g.strokeStyle = COLOURS[p.label.kind];
    g.lineWidth = 1.4 * s;
    g.shadowColor = 'rgb(0 0 0 / 0.8)';
    g.shadowBlur = 3 * s;
    g.beginPath();
    g.moveTo(p.x, p.boxTop + BOX * s);
    g.lineTo(p.x, p.y - 2 * s);
    g.stroke();
    g.beginPath();
    g.arc(p.x, p.y, 2.2 * s, 0, 7);
    g.fillStyle = COLOURS[p.label.kind];
    g.fill();
    g.shadowBlur = 0;
  }
  for (const p of placed) {
    g.fillStyle = INK;
    g.beginPath();
    g.roundRect(p.left, p.boxTop, p.width, BOX * s, 8 * s);
    g.fill();
    symbol(g, p.label.kind, p.left + 13 * s, p.boxTop + 12 * s, 5 * s);
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillStyle = '#fff';
    g.font = big;
    g.fillText(p.label.name, p.left + 22 * s, p.boxTop + 16 * s);
    g.fillStyle = '#d5dde2';
    g.font = small;
    g.fillText(detailText(p.label), p.left + 8 * s, p.boxTop + 30 * s);
  }
  if (layers.north && f.heading !== null) drawRose(g, f.width - 46 * s, f.height - f.bottom - 34 * s, 34 * s, -f.heading);
  if (layers.trees && layers.treeHeights) drawLegend(g, 10 * s, f.height - f.bottom, s);
}

/** Lays the rose flat on the ground at the viewer's feet in a full 360° picture. */
export function drawGroundRose(g: CanvasRenderingContext2D, width: number, height: number): void {
  const n = 640;
  const flat = document.createElement('canvas');
  flat.width = flat.height = n;
  const f = flat.getContext('2d', { willReadFrequently: true })!;
  drawRose(f, n / 2, n / 2, n / 2, 0);
  const src = f.getImageData(0, 0, n, n).data;
  const reach = 20; // Degrees from straight down.
  const from = Math.floor(height * (1 - reach / 180));
  const img = g.getImageData(0, from, width, height - from);
  for (let y = 0; y < img.height; y++) {
    const r = (Math.tan(((height - from - y - 0.5) / height) * Math.PI) / Math.tan((reach * Math.PI) / 180)) * (n / 2 - 1);
    for (let x = 0; x < width; x++) {
      const a = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
      const i = (Math.floor(n / 2 - r * Math.cos(a)) * n + Math.floor(n / 2 + r * Math.sin(a))) * 4;
      const alpha = src[i + 3] / 255;
      const o = (y * width + x) * 4;
      for (let k = 0; k < 3; k++) img.data[o + k] += (src[i + k] - img.data[o + k]) * alpha;
    }
  }
  g.putImageData(img, 0, from);
}
