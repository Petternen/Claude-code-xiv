/** Land cover and map images from Kartverket's topographic WMS, aligned with the elevation levels. */
import type { BBox, Level } from './terrain';

export const enum Cover {
  Open = 0,
  Water = 1,
  Forest = 2,
  Glacier = 3,
  Farmland = 4,
  Urban = 5,
}

const SCALES = ['N50', 'N100', 'N250', 'N500', 'N1000', 'N2000', 'N5000'];
const COVER_LAYERS = SCALES.flatMap((s) => [`${s}Arealdekkeflate`, `${s}Vannflate`]).join(',');

function wms(layers: string, bbox: BBox, size: number): string {
  const q = new URLSearchParams({
    service: 'WMS',
    version: '1.3.0',
    request: 'GetMap',
    crs: 'EPSG:25833',
    layers,
    styles: '',
    format: 'image/png',
    transparent: 'true',
    bbox: bbox.join(','),
    width: String(size),
    height: String(size),
  });
  return `https://wms.geonorge.no/skwms1/wms.topo?${q}`;
}

/** The server draws whichever map series suits the scale, so all of them can be requested at once. */
export const coverUrl = (bbox: BBox, size: number) => wms(COVER_LAYERS, bbox, size);
export const mapUrl = (bbox: BBox, size: number) => wms('topo', bbox, size);

export const enum Species {
  None = 0,
  Spruce = 1,
  Pine = 2,
  Broadleaf = 3,
}

/** Dominant tree species from NIBIO's forest resource map SR16 (16 m cells, NLOD licence). */
export function speciesUrl(bbox: BBox, size: number): string {
  const q = new URLSearchParams({
    service: 'WMS',
    version: '1.3.0',
    request: 'GetMap',
    crs: 'EPSG:25833',
    layers: 'SRRTRESLAG',
    styles: '',
    format: 'image/png',
    transparent: 'true',
    bbox: bbox.join(','),
    width: String(size),
    height: String(size),
  });
  return `https://wms.nibio.no/cgi-bin/sr16?${q}`;
}

export function classifySpecies(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, o = 0; i < out.length; i++, o += 4)
    if (rgba[o + 3] > 127) out[i] = rgba[o] > 230 ? Species.Broadleaf : rgba[o] > 150 ? Species.Pine : Species.Spruce;
  return out;
}

const PALETTE: [Cover, number, number, number][] = [
  [Cover.Water, 224, 254, 254],
  [Cover.Forest, 210, 230, 124],
  [Cover.Glacier, 254, 254, 254],
  [Cover.Open, 254, 254, 230],
  [Cover.Farmland, 254, 247, 163],
  [Cover.Urban, 250, 217, 188],
];

export function classifyCover(rgba: Uint8ClampedArray, size: number): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, o = 0; i < out.length; i++, o += 4) {
    if (rgba[o + 3] < 128) continue;
    let best = 700;
    for (const [c, r, g, b] of PALETTE) {
      const d = (rgba[o] - r) ** 2 + (rgba[o + 1] - g) ** 2 + (rgba[o + 2] - b) ** 2;
      if (d < best) {
        best = d;
        out[i] = c;
      }
    }
  }
  return despeckle(out, size);
}

const MIN_GLACIER = 150;

/** Drops hatching (bogs) and outline pixels, which otherwise read as slivers of water or glacier. */
function despeckle(src: Uint8Array, size: number): Uint8Array {
  const out = src.slice();
  for (let y = 1; y < size - 1; y++)
    for (let x = 1; x < size - 1; x++) {
      const i = y * size + x;
      const c = src[i];
      if (c !== Cover.Water && c !== Cover.Glacier) continue;
      let same = 0;
      for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) if (src[i + j * size + k] === c) same++;
      if (same < 6) out[i] = Cover.Open;
    }
  // What is left of the hatching is small white patches; real glaciers cover far more pixels.
  const seen = new Uint8Array(out.length);
  for (let start = 0; start < out.length; start++) {
    if (out[start] !== Cover.Glacier || seen[start]) continue;
    const patch = [start];
    seen[start] = 1;
    for (let k = 0; k < patch.length; k++) {
      const i = patch[k];
      const x = i % size;
      for (const j of [x ? i - 1 : -1, x < size - 1 ? i + 1 : -1, i - size, i + size])
        if (j >= 0 && j < out.length && !seen[j] && out[j] === Cover.Glacier) {
          seen[j] = 1;
          patch.push(j);
        }
    }
    if (patch.length < MIN_GLACIER) for (const i of patch) out[i] = Cover.Open;
  }
  return out;
}

export interface Classes {
  size: number;
  classes: Uint8Array;
}

/** Looks a position up in the finest class image that covers it, starting at level `from`. */
export function classAt(levels: Level[], images: (Classes | null)[] | undefined, x: number, y: number, from: number): number {
  if (!images) return 0;
  for (let i = from; i < images.length; i++) {
    const c = images[i];
    if (!c) continue;
    const l = levels[i];
    const s = c.size / (2 * l.half);
    const ix = Math.floor((x - l.west) * s);
    const iy = Math.floor((l.north - y) * s);
    if (ix >= 0 && iy >= 0 && ix < c.size && iy < c.size) return c.classes[iy * c.size + ix];
  }
  return 0;
}
