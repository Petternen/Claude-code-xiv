import type { StyleSpecification } from 'maplibre-gl';
import { TILE_LAYERS, tileUrl } from '../geo/tiles';

/** Kartverket's map series as layers, with only the chosen one shown. */
export const mapStyle = (shown: number): StyleSpecification => ({
  version: 8,
  sources: Object.fromEntries(
    TILE_LAYERS.map(([id]) => [id, { type: 'raster', tiles: [tileUrl(id, '{z}', '{x}', '{y}')], tileSize: 256, maxzoom: 18, attribution: '©Kartverket' }]),
  ),
  layers: TILE_LAYERS.map(([id], i) => ({ id, type: 'raster', source: id, layout: { visibility: i === shown ? 'visible' : 'none' } })),
});
