import type { Picture } from './contours';

const BLOCK = 16;

/**
 * Makes the table, floor or wall around a photographed sheet transparent. Starts at the edge of the
 * picture and eats inwards as long as the surface is much darker or more coloured than the paper.
 * Returns the share removed; a picture without such a frame is left untouched.
 */
export function trim(p: Picture): number {
  const [w, h] = [Math.ceil(p.width / BLOCK), Math.ceil(p.height / BLOCK)];
  const rgb = new Float32Array(w * h * 3);
  const top = [new Uint16Array(256), new Uint16Array(256), new Uint16Array(256)];
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      top.forEach((t) => t.fill(0));
      let n = 0;
      for (let y = j * BLOCK; y < Math.min(p.height, (j + 1) * BLOCK); y++)
        for (let x = i * BLOCK; x < Math.min(p.width, (i + 1) * BLOCK); x++, n++) for (let k = 0; k < 3; k++) top[k][p.rgba[(y * p.width + x) * 4 + k]]++;
      for (let k = 0; k < 3; k++) {
        let v = 255;
        for (let left = n * 0.12; v > 0 && (left -= top[k][v]) > 0; ) v--;
        rgb[(j * w + i) * 3 + k] = v;
      }
    }
  const middle = (f: (i: number) => number) => {
    const list: number[] = [];
    for (let j = h >> 2; j < h - (h >> 2); j++) for (let i = w >> 2; i < w - (w >> 2); i++) list.push(f(j * w + i));
    return list.sort((a, b) => a - b)[list.length >> 1];
  };
  const light = (i: number) => Math.max(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
  const tint = (i: number) => rgb[i * 3 + 2] / Math.max(1, rgb[i * 3]);
  const [paper, usual] = [middle(light), middle(tint)];
  const table = (i: number) => light(i) < paper * 0.6 || (tint(i) < usual * 0.68 && rgb[i * 3] > rgb[i * 3 + 1] * 1.08);
  const gone = new Uint8Array(w * h);
  const queue: number[] = [];
  const visit = (x: number, y: number) => {
    const i = y * w + x;
    if (x < 0 || y < 0 || x >= w || y >= h || gone[i] || !table(i)) return;
    gone[i] = 1;
    queue.push(i);
  };
  for (let i = 0; i < w; i++) [visit(i, 0), visit(i, h - 1)];
  for (let j = 0; j < h; j++) [visit(0, j), visit(w - 1, j)];
  for (let q = 0; q < queue.length; q++) {
    const [x, y] = [queue[q] % w, (queue[q] / w) | 0];
    [visit(x + 1, y), visit(x - 1, y), visit(x, y + 1), visit(x, y - 1)];
  }
  const share = queue.length / gone.length;
  if (share < 0.01 || share > 0.7) return 0;
  // The blocks along the edge hold both table and paper.
  for (const i of [...queue]) {
    const [x, y] = [i % w, (i / w) | 0];
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (x + a >= 0 && x + a < w && y + b >= 0 && y + b < h) gone[(y + b) * w + x + a] = 1;
  }
  for (let y = 0, o = 3; y < p.height; y++) for (let x = 0; x < p.width; x++, o += 4) if (gone[((y / BLOCK) | 0) * w + ((x / BLOCK) | 0)]) p.rgba[o] = 0;
  return share;
}
