import type { GeoJSONSource, Map as MapView } from 'maplibre-gl';
import { useEffect, useState } from 'react';
import { along, distances, nearest, type RoutePoint } from '../geo/gpx';
import { bearing, type LatLon } from '../geo/projection';
import { all, onStoreChange, type StoredRoute } from '../store/db';
import { completeRoutes } from '../store/routes';
import { ROUTE } from '../view/overlay';

/** The stored routes, kept up to date. */
export function useRoutes(): StoredRoute[] {
  const [list, setList] = useState<StoredRoute[]>([]);
  useEffect(() => {
    let gone = false;
    const read = () =>
      void all('routes').then(
        (r) => {
          if (gone) return;
          setList(r);
          void completeRoutes(r).catch(() => {});
        },
        () => {}, // Private browsing without storage: there are simply no routes.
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

/** Splits a route where the recording was paused. */
export function pieces(points: RoutePoint[]): [number, number][][] {
  const out: [number, number][][] = [];
  for (const p of points) {
    if (!out.length || p.gap) out.push([]);
    out[out.length - 1].push([p.lon, p.lat]);
  }
  return out.filter((l) => l.length > 1);
}

/** Draws the visible routes on the map. */
export function useRouteLines(map: MapView | null, routes: StoredRoute[]): void {
  useEffect(() => {
    if (!map) return;
    const data = {
      type: 'FeatureCollection' as const,
      features: routes
        .filter((r) => r.visible)
        .map((r) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'MultiLineString' as const, coordinates: pieces(r.points) } })),
    };
    const source = map.getSource<GeoJSONSource>('ruter');
    if (source) return void source.setData(data);
    map.addSource('ruter', { type: 'geojson', data });
    const layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
    map.addLayer({ id: 'rute-kant', type: 'line', source: 'ruter', layout, paint: { 'line-color': '#fff', 'line-width': 7 } });
    map.addLayer({ id: 'rute', type: 'line', source: 'ruter', layout, paint: { 'line-color': ROUTE, 'line-width': 4 } });
  }, [map, routes]);
}

export interface OnRoute {
  route: StoredRoute;
  dist: Float64Array;
  /** Metres from the start. */
  metres: number;
  /** Metres between the route and the viewpoint. */
  off: number;
}

/** Where a viewpoint is on the routes: on the one it was opened from, or else the nearest. */
export function locateOn(routes: StoredRoute[], at: LatLon, known?: { id: string; metres: number }): OnRoute | null {
  let best: OnRoute | null = null;
  for (const route of routes) {
    const dist = distances(route.points);
    if (known?.id === route.id) return { route, dist, metres: Math.min(known.metres, route.length), off: 0 };
    const n = nearest(route.points, dist, at);
    if (!best || n.off < best.off) best = { route, dist, ...n };
  }
  return best;
}

const AHEAD = 150;
/** A place on the route, facing the way you walk. Null direction at the end, where there is nowhere left to go. */
export function stand(r: OnRoute, metres: number): { at: LatLon; az: number | null } {
  const round = (p: LatLon) => ({ lat: Math.round(p.lat * 1e5) / 1e5, lon: Math.round(p.lon * 1e5) / 1e5 });
  const at = round(along(r.route.points, r.dist, metres));
  if (metres > r.route.length - AHEAD) return { at, az: null };
  return { at, az: bearing(at, along(r.route.points, r.dist, metres + AHEAD)).az };
}
