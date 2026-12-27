/** Lays map tiles and the user's own map pictures over the terrain levels. */
import { apply } from '../geo/fit';
import { fromUtm33 } from '../geo/projection';
import type { Level } from '../geo/terrain';
import { tileUrl, tileX, tileY } from '../geo/tiles';
import type { MapPicture } from '../store/db';
import type { MapImage } from './panorama';

export async function readPicture(blob: Blob): Promise<ImageData> {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  [c.width, c.height] = [bmp.width, bmp.height];
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  bmp.close();
  return g.getImageData(0, 0, c.width, c.height);
}

export async function drape(levels: Level[], base: (MapImage | null)[], own: MapPicture[]): Promise<{ maps: (MapImage | null)[]; draped: boolean }> {
  const maps = [...base];
  let draped = false;
  // The first in the list lies on top, so it is painted last.
  for (const m of [...own].reverse()) {
    let photo: ImageData | null = null;
    for (const [i, l] of levels.entries()) {
      const size = maps[i]?.size ?? 1024;
      const step = (2 * l.half) / size;
      let out: Uint8ClampedArray | null = null;
      for (let y = 0, o = 0; y < size; y++)
        for (let x = 0; x < size; x++, o += 4) {
          const [u, v] = apply(m.toPx, [l.west + (x + 0.5) * step, l.north - (y + 0.5) * step]);
          if (!(u >= 0 && v >= 0 && u < m.width && v < m.height)) continue;
          photo ??= await readPicture(m.image);
          out ??= maps[i]?.rgba.slice() ?? new Uint8ClampedArray(size * size * 4);
          const p = ((v | 0) * m.width + (u | 0)) * 4;
          if (photo.data[p + 3] < 128) continue;
          for (let k = 0; k < 4; k++) out[o + k] = photo.data[p + k];
        }
      if (out) [maps[i], draped] = [{ size, rgba: out }, true];
    }
  }
  return { maps, draped };
}

/** The ground of one level drawn from map tiles, for use without a connection. Missing tiles are left open. */
export async function tileImage(l: Level, size: number, signal: AbortSignal): Promise<MapImage> {
  const step = (2 * l.half) / size;
  const mid = fromUtm33(l.west + l.half, l.north - l.half);
  const z = Math.min(15, Math.round(Math.log2((156543 * Math.cos((mid.lat * Math.PI) / 180)) / step)));
  const tiles = new Map<string, Promise<ImageData | null>>();
  const load = (x: number, y: number) =>
    fetch(tileUrl('topo', z, x, y), { signal })
      .then((r) => (r.ok ? r.blob().then(readPicture) : null))
      .catch(() => null);
  const at: [string, number][] = [];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const p = fromUtm33(l.west + (x + 0.5) * step, l.north - (y + 0.5) * step);
      const [tx, ty] = [tileX(p.lon, z), tileY(p.lat, z)];
      const key = `${tx | 0}/${ty | 0}`;
      if (!tiles.has(key)) tiles.set(key, load(tx | 0, ty | 0));
      at.push([key, ((((ty % 1) * 256) | 0) * 256 + (((tx % 1) * 256) | 0)) * 4]);
    }
  const ready = new Map(await Promise.all([...tiles].map(async ([k, t]) => [k, await t] as const)));
  const rgba = new Uint8ClampedArray(size * size * 4);
  at.forEach(([key, p], i) => {
    const t = ready.get(key);
    if (t) for (let k = 0; k < 4; k++) rgba[i * 4 + k] = t.data[p + k];
  });
  return { size, rgba };
}
