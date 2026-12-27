/** Elevation levels: concentric squares around the viewpoint, fine near and coarse far away. */
import { fromUtm33, toUtm33 } from './projection';
import { tileX, tileY } from './tiles';

export interface LevelSpec {
  /** Half the side of the square, metres. */
  half: number;
  /** Samples per side. */
  size: number;
}

export interface Level extends LevelSpec {
  /** UTM33 coordinates of the west and north edges. */
  west: number;
  north: number;
  res: number;
  /** Row-major from the north-west corner. */
  heights: Float32Array;
}

/** Height where nothing is known, such as beyond the edge of a paper map. Far too low to ever be seen. */
export const VOID = -1e5;

/** Stored terrain with everything that stands on it. Classes and canopy have the same cells as the heights. */
export interface Patch extends Level {
  cover: Uint8Array;
  canopy: Uint8Array;
  species: Uint8Array;
}

export const FULL_LEVELS: LevelSpec[] = [
  { half: 256, size: 512 },
  { half: 1024, size: 1024 },
  { half: 5120, size: 1024 },
  { half: 20480, size: 1024 },
  { half: 81920, size: 1024 },
  { half: 256000, size: 1024 },
];

/** About 3 MB in total: enough for a first picture within seconds on 4G. */
export const PREVIEW_LEVELS: LevelSpec[] = [
  { half: 1024, size: 512 },
  { half: 5120, size: 512 },
  { half: 20480, size: 512 },
  { half: 81920, size: 512 },
  { half: 256000, size: 512 },
];

export type BBox = [west: number, south: number, east: number, north: number];

export const boundsAround = (x: number, y: number, half: number): BBox => [x - half, y - half, x + half, y + half];

/** `dtm` is bare ground; `dom` is the surface including trees and buildings. */
export function elevationUrl(bbox: BBox, size: number, model: 'dtm' | 'dom' = 'dtm'): string {
  const q = new URLSearchParams({
    service: 'WCS',
    version: '1.0.0',
    request: 'GetCoverage',
    coverage: `nhm_${model}_topo_25833`,
    crs: 'EPSG:25833',
    bbox: bbox.join(','),
    width: String(size),
    height: String(size),
    format: 'GeoTIFF',
  });
  return `https://wcs.geonorge.no/skwms1/wcs.hoyde-${model}-nhm-25833?${q}`;
}

/** Reads the uncompressed single-band float32 GeoTIFF that Kartverket's WCS returns. */
export function parseElevationTiff(buf: ArrayBuffer): { width: number; height: number; data: Float32Array } {
  const v = new DataView(buf);
  if (buf.byteLength < 8) throw new Error('Tomt svar fra høydetjenesten');
  const le = v.getUint16(0) === 0x4949;
  if ((!le && v.getUint16(0) !== 0x4d4d) || v.getUint16(2, le) !== 42) throw new Error('Høydetjenesten svarte ikke med høydedata');
  const ifd = v.getUint32(4, le);
  const tags = new Map<number, number[]>();
  for (let i = 0, n = v.getUint16(ifd, le); i < n; i++) {
    const o = ifd + 2 + i * 12;
    const type = v.getUint16(o + 2, le);
    const count = v.getUint32(o + 4, le);
    if (type !== 3 && type !== 4) continue;
    const bytes = type === 3 ? 2 : 4;
    const at = bytes * count <= 4 ? o + 8 : v.getUint32(o + 8, le);
    tags.set(
      v.getUint16(o, le),
      Array.from({ length: count }, (_, k) => (type === 3 ? v.getUint16(at + k * 2, le) : v.getUint32(at + k * 4, le))),
    );
  }
  const one = (tag: number, fallback: number) => tags.get(tag)?.[0] ?? fallback;
  const width = one(256, 0);
  const height = one(257, 0);
  if (one(259, 1) !== 1 || one(258, 0) !== 32 || one(339, 1) !== 3 || one(277, 1) !== 1) throw new Error('Ukjent høydeformat');
  const tiled = tags.has(324);
  const tw = tiled ? one(322, 0) : width;
  const th = tiled ? one(323, 0) : one(278, height);
  const offsets = tags.get(tiled ? 324 : 273) ?? [];
  const across = Math.ceil(width / tw);
  const data = new Float32Array(width * height);
  offsets.forEach((off, i) => {
    if (!off) return; // Sparse file: tiles without data (open sea) are left out entirely.
    const x0 = (i % across) * tw;
    const y0 = Math.floor(i / across) * th;
    const w = Math.min(tw, width - x0);
    for (let y = 0; y < Math.min(th, height - y0); y++) {
      let o = off + y * tw * 4;
      let p = (y0 + y) * width + x0;
      for (let x = 0; x < w; x++, o += 4) data[p++] = v.getFloat32(o, le);
    }
  });
  return { width, height, data };
}

export function makeLevel(x: number, y: number, spec: LevelSpec, heights: Float32Array): Level {
  if (heights.length !== spec.size ** 2) throw new Error('Høydedata har feil størrelse');
  for (let i = 0; i < heights.length; i++) if (!(heights[i] > -500 && heights[i] < 9000)) heights[i] = 0;
  return { ...spec, west: x - spec.half, north: y + spec.half, res: (2 * spec.half) / spec.size, heights };
}

/** Bilinear height at UTM33 position; positions outside are clamped to the edge. */
export function heightAt(l: Level, x: number, y: number): number {
  const m = l.size - 1.001;
  const fx = Math.min(m, Math.max(0, (x - l.west) / l.res - 0.5));
  const fy = Math.min(m, Math.max(0, (l.north - y) / l.res - 0.5));
  const ix = fx | 0;
  const iy = fy | 0;
  const i = iy * l.size + ix;
  const h = l.heights;
  const ax = fx - ix;
  const top = h[i] + (h[i + 1] - h[i]) * ax;
  const bot = h[i + l.size] + (h[i + l.size + 1] - h[i + l.size]) * ax;
  return top + (bot - top) * (fy - iy);
}

/** East of these longitudes an empty (0 m) cell is Sweden, Finland or Russia, not open sea. */
const eastOfCoast = (lat: number, lon: number) => lon > (lat < 63 ? 11 : lat < 66 ? 12.5 : lat < 68.5 ? 15 : lat < 70 ? 20 : 27.5);

const LATTICE = 16;

/**
 * The national model ends at the border, which would turn Swedish mountains into sea.
 * Fills those cells from the open global Terrain Tiles data set (about 30 m).
 */
export async function fillAbroad(level: Level, loadTile: (url: string) => Promise<Uint8ClampedArray>): Promise<number> {
  const { size, res, west, north, heights } = level;
  const n = Math.ceil(size / LATTICE) + 1;
  const pos = new Array<{ lat: number; lon: number }>(n * n);
  let needed = false;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const p = fromUtm33(west + i * LATTICE * res, north - j * LATTICE * res);
      pos[j * n + i] = p;
      const c = Math.min(size - 1, j * LATTICE) * size + Math.min(size - 1, i * LATTICE);
      if (heights[c] === 0 && eastOfCoast(p.lat, p.lon)) needed = true;
    }
  if (!needed) return 0;
  const midLat = pos[(n * n) >> 1].lat;
  const z = Math.max(4, Math.min(12, Math.round(Math.log2((156543 * Math.cos((midLat * Math.PI) / 180)) / res))));
  const tiles = new Map<string, Promise<Uint8ClampedArray | null>>();
  const cells: { i: number; px: number; py: number; key: string }[] = [];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (heights[i] !== 0) continue;
      const gx = x / LATTICE;
      const gy = y / LATTICE;
      const k = (gy | 0) * n + (gx | 0);
      const [ax, ay] = [gx % 1, gy % 1];
      const mix = (f: 'lat' | 'lon') =>
        (pos[k][f] * (1 - ax) + pos[k + 1][f] * ax) * (1 - ay) + (pos[k + n][f] * (1 - ax) + pos[k + n + 1][f] * ax) * ay;
      const lat = mix('lat');
      const lon = mix('lon');
      if (!eastOfCoast(lat, lon)) continue;
      const tx = tileX(lon, z);
      const ty = tileY(lat, z);
      const key = `${z}/${tx | 0}/${ty | 0}`;
      if (!tiles.has(key))
        tiles.set(key, loadTile(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${key}.png`).catch(() => null));
      cells.push({ i, px: ((tx % 1) * 256) | 0, py: ((ty % 1) * 256) | 0, key });
    }
  const ready = new Map(await Promise.all([...tiles].map(async ([k, p]) => [k, await p] as const)));
  let filled = 0;
  for (const c of cells) {
    const t = ready.get(c.key);
    if (!t) continue;
    const o = (c.py * 256 + c.px) * 4;
    const h = t[o] * 256 + t[o + 1] + t[o + 2] / 256 - 32768;
    // Low values near the coast are mostly noise in the global data; keep them as sea.
    if (h > 20) {
      heights[c.i] = h;
      filled++;
    }
  }
  return filled;
}

export const insideNorway = (lat: number, lon: number): boolean => {
  const [x, y] = toUtm33(lat, lon);
  return lat > 57.5 && lat < 71.6 && lon > 3.5 && lon < 32 && x > -100000 && x < 1150000 && y > 6400000 && y < 8000000;
};
