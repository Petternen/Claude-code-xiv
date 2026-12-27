import type { Map as MapView } from 'maplibre-gl';
import { useEffect, useState } from 'react';
import { apply, type Matrix } from '../geo/fit';
import { fromUtm33, toUtm33, type XY } from '../geo/projection';
import { latOf, lonOf, tileX, tileY, type Bounds } from '../geo/tiles';
import { all, onStoreChange, type MapPicture } from '../store/db';

const LONGEST = 2600;
const STEP = 32;

/** A copy of the picture straightened to the map's own projection, transparent around the edges. */
export async function straighten(image: ImageData, toPx: Matrix, toUtm: Matrix): Promise<{ overlay: Blob; corners: Bounds }> {
  const { width: w, height: h, data } = image;
  const edge = ([[0, 0], [w / 2, 0], [w, 0], [0, h / 2], [w, h / 2], [0, h], [w / 2, h], [w, h]] as XY[]).map((p) => fromUtm33(...apply(toUtm, p)));
  const [xs, ys] = [edge.map((p) => tileX(p.lon, 0)), edge.map((p) => tileY(p.lat, 0))];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.min(LONGEST, Math.max(w, h)) / Math.max(x1 - x0, y1 - y0);
  const c = document.createElement('canvas');
  [c.width, c.height] = [Math.ceil((x1 - x0) * k), Math.ceil((y1 - y0) * k)];
  // The projections bend very slowly, so exact positions are only needed now and then.
  const nx = Math.ceil(c.width / STEP) + 1;
  const knots: XY[] = [];
  for (let j = 0; j <= Math.ceil(c.height / STEP); j++)
    for (let i = 0; i < nx; i++) knots.push(toUtm33(latOf(y0 + ((j * STEP) / c.height) * (y1 - y0), 0), lonOf(x0 + ((i * STEP) / c.width) * (x1 - x0), 0)));
  const g = c.getContext('2d')!;
  const out = g.createImageData(c.width, c.height);
  for (let y = 0, o = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++, o += 4) {
      const [fx, fy] = [(x + 0.5) / STEP, (y + 0.5) / STEP];
      const q = (fy | 0) * nx + (fx | 0);
      const [ax, ay] = [fx % 1, fy % 1];
      const mix = (d: 0 | 1) => (knots[q][d] * (1 - ax) + knots[q + 1][d] * ax) * (1 - ay) + (knots[q + nx][d] * (1 - ax) + knots[q + nx + 1][d] * ax) * ay;
      const [u, v] = apply(toPx, [mix(0), mix(1)]);
      if (!(u >= 0 && v >= 0 && u < w && v < h)) continue;
      const p = ((v | 0) * w + (u | 0)) * 4;
      for (let n = 0; n < 4; n++) out.data[o + n] = data[p + n];
    }
  g.putImageData(out, 0, 0);
  const overlay = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('Kartbildet kunne ikke lagres.'))), 'image/webp', 0.9));
  return { overlay, corners: { west: lonOf(x0, 0), east: lonOf(x1, 0), north: latOf(y0, 0), south: latOf(y1, 0) } };
}

/** The stored map pictures, kept up to date. */
export function useMapPictures(): MapPicture[] {
  const [list, setList] = useState<MapPicture[]>([]);
  useEffect(() => {
    let gone = false;
    const read = () =>
      void all('maps').then(
        (m) => !gone && setList(m),
        () => {}, // Private browsing without storage: there are simply no pictures.
      );
    read();
    const stop = onStoreChange(read);
    return () => {
      gone = true;
      stop();
    };
  }, []);
  return list;
}

const PREFIX = 'eget-';

/** Shows the visible pictures on the map, the newest on top. */
export function useOverlays(map: MapView | null, pictures: MapPicture[]): void {
  useEffect(() => {
    if (!map) return;
    const sync = () => {
      const wanted = new Map(pictures.filter((p) => p.visible).map((p) => [`${PREFIX}${p.id}-${p.overlay.size}`, p]));
      for (const l of map.getStyle().layers)
        if (l.id.startsWith(PREFIX) && !wanted.has(l.id)) {
          map.removeLayer(l.id);
          map.removeSource(l.id);
        }
      for (const [id, p] of [...wanted].reverse()) {
        if (!map.getLayer(id)) {
          const { west, east, north, south } = p.corners;
          const url = URL.createObjectURL(p.overlay);
          map.addSource(id, { type: 'image', url, coordinates: [[west, north], [east, north], [east, south], [west, south]] });
          map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0 } });
          setTimeout(() => URL.revokeObjectURL(url), 30000);
        }
        map.setPaintProperty(id, 'raster-opacity', p.opacity);
      }
    };
    sync();
  }, [map, pictures]);
}
