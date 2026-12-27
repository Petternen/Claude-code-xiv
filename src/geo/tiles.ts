/** Kartverket's map tiles, and which of them cover an area. */
export const TILE_LAYERS = [
  ['topo', 'Norgeskart'],
  ['toporaster', 'Turkart'],
  ['topograatone', 'Gråtone'],
] as const;

export const tileUrl = (layer: string, z: number | '{z}', x: number | '{x}', y: number | '{y}') =>
  `https://cache.kartverket.no/v1/wmts/1.0.0/${layer}/default/webmercator/${z}/${y}/${x}.png`;

export const tileX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
export const tileY = (lat: number, z: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z;
export const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
export const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Every tile inside the bounds, from the whole country down to `deepest`. */
export function tilesIn(b: Bounds, deepest: number): [z: number, x: number, y: number][] {
  const out: [number, number, number][] = [];
  for (let z = 4; z <= deepest; z++)
    for (let y = Math.floor(tileY(b.north, z)); y <= Math.floor(tileY(b.south, z)); y++)
      for (let x = Math.floor(tileX(b.west, z)); x <= Math.floor(tileX(b.east, z)); x++) out.push([z, x, y]);
  return out;
}
