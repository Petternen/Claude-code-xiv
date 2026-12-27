/** Downloads an area, so every point in it works without a connection. */
import { canopyFrom, dropFalseTrees } from '../geo/canopy';
import { classAt, classifyCover, classifySpecies, coverUrl, speciesUrl } from '../geo/landcover';
import { get, loadLevel, pixels } from '../geo/load';
import { fromUtm33, toUtm33, type LatLon } from '../geo/projection';
import { boundsAround, elevationUrl, parseElevationTiff, type LevelSpec, type Patch } from '../geo/terrain';
import { tilesIn, tileUrl, type Bounds } from '../geo/tiles';
import { pack, put, remove, type Area } from './db';

const FINE: LevelSpec = { half: 5120, size: 1024 };
/** Coarser surroundings, so distant mountains stand on the horizon. */
const WIDE: LevelSpec[] = [
  { half: 20480, size: 1024 },
  { half: 81920, size: 1024 },
  { half: 256000, size: 1024 },
];
const MOST_TILES = 1500;

export interface Plan {
  centre: LatLon;
  /** Whole terrain squares of about 10 km per side. */
  squares: number;
  side: number;
  tiles: [number, number, number][];
  bytes: number;
}

/** Works out what to fetch for a square of roughly `side` kilometres. */
export function plan(centre: LatLon, side: number): Plan {
  const squares = Math.min(3, Math.max(1, Math.ceil(side / 10.24 - 0.05)));
  const half = squares * FINE.half;
  const [x, y] = toUtm33(centre.lat, centre.lon);
  const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([i, j]) => fromUtm33(x + i * half, y + j * half));
  const b: Bounds = {
    west: Math.min(...corners.map((c) => c.lon)),
    east: Math.max(...corners.map((c) => c.lon)),
    south: Math.min(...corners.map((c) => c.lat)),
    north: Math.max(...corners.map((c) => c.lat)),
  };
  let tiles = tilesIn(b, 15);
  if (tiles.length > MOST_TILES) tiles = tilesIn(b, 14);
  return { centre, squares, side: (2 * half) / 1000, tiles, bytes: squares ** 2 * 8.5e6 + 13e6 + tiles.length * 60e3 };
}

const cacheName = (id: string) => `utsikt-omrade-${id}`;

/** Runs the jobs a few at a time, to go easy on Kartverket's open services. */
async function few(jobs: (() => Promise<void>)[], width: number): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < jobs.length) await jobs[next++]();
    }),
  );
}

export async function download(p: Plan, name: string, layer: string, signal: AbortSignal, onProgress: (share: number) => void): Promise<void> {
  const id = crypto.randomUUID();
  const [cx, cy] = toUtm33(p.centre.lat, p.centre.lon);
  const patches: Patch[] = [];
  const total = p.squares ** 2 * 6 + WIDE.length * 3 + p.tiles.length / 12;
  let done = 0;
  let bytes = 0;
  const tick = (n: number) => onProgress(Math.min(1, (done += n) / total));
  const square = async (x: number, y: number, spec: LevelSpec, detailed: boolean) => {
    const box = boundsAround(x, y, spec.half);
    const n = spec.size;
    const [ground, cover, species, surface] = await Promise.all([
      loadLevel(x, y, spec, signal),
      pixels(coverUrl(box, n), signal).then((c) => classifyCover(c.rgba, n)),
      detailed ? pixels(speciesUrl(box, n), signal).then((c) => classifySpecies(c.rgba)) : new Uint8Array(n * n),
      detailed ? get(elevationUrl(box, n, 'dom'), signal).then((r) => parseElevationTiff(r.body).data) : null,
    ]);
    const canopy = surface ? canopyFrom(ground, surface) : new Uint8Array(n * n);
    if (surface) {
      const at = (classes: Uint8Array) => (wx: number, wy: number) => classAt([ground], [{ size: n, classes }], wx, wy, 0);
      dropFalseTrees(ground, canopy, at(cover), at(species));
    }
    patches.push({ ...ground, cover, canopy, species });
    bytes += n * n * 5;
    tick(detailed ? 6 : 3);
  };
  const cache = await caches.open(cacheName(id));
  try {
    const jobs: (() => Promise<void>)[] = WIDE.map((w) => () => square(cx, cy, w, false));
    for (let j = 0; j < p.squares; j++)
      for (let i = 0; i < p.squares; i++) {
        const at = (k: number) => (k - (p.squares - 1) / 2) * 2 * FINE.half;
        jobs.push(() => square(cx + at(i), cy + at(j), FINE, true));
      }
    await few(jobs, 2);
    await few(
      p.tiles.map(([z, x, y]) => async () => {
        const url = tileUrl(layer, z, x, y);
        // `no-store` tells our own service worker to stay out of it.
        const r = await fetch(url, { signal, cache: 'no-store' }).catch((e) => (signal.aborted ? Promise.reject(e) : null));
        if (r?.ok) {
          bytes += Number(r.headers.get('content-length')) || 60e3;
          await cache.put(url, r);
        }
        tick(1 / 12);
      }),
      6,
    );
    await put('areas', { id, name, created: Date.now(), centre: p.centre, side: p.side, bytes, patches: patches.map(pack) } satisfies Area);
  } catch (e) {
    await caches.delete(cacheName(id));
    throw e;
  }
}

export async function removeArea(id: string): Promise<void> {
  await remove('areas', id);
  await caches.delete(cacheName(id));
}
