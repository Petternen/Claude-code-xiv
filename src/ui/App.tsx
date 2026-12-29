import { useCallback, useEffect, useRef, useState } from 'react';
import type { LatLon } from '../geo/projection';
import { Engine } from '../render/engine';
import { DEFAULT_LOOK, savedView, fromHash, toHash, type View } from './link';
import { MapScreen } from './MapScreen';
import { PanoScreen } from './PanoScreen';
import { locateOn, stand, useRoutes } from './routes';
import type { StoredRoute } from '../store/db';

const maxTexture = (() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const n: number = gl?.getParameter(gl.MAX_TEXTURE_SIZE) ?? 0;
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return n;
})();

export function App() {
  const [view, setView] = useState<View | null>(null);
  const engine = useRef<Engine | null>(null);

  /** Starts loading as soon as a point is chosen, so the picture is on its way before it is opened. */
  const prepare = useCallback((at: LatLon | null): Engine | null => {
    const same = at && engine.current?.origin.lat === at.lat && engine.current.origin.lon === at.lon;
    if (!same) {
      engine.current?.dispose();
      engine.current = at ? new Engine(at, maxTexture) : null;
    }
    return engine.current;
  }, []);

  const open = useCallback(
    (at: LatLon) => {
      const v: View = { at, eyeHeight: 1.7, look: { ...DEFAULT_LOOK }, ...savedView(), fresh: true };
      prepare(at);
      history.pushState(null, '', toHash(v));
      setView(v);
    },
    [prepare],
  );

  /** Moves to another viewpoint without filling up the browser's history. */
  const move = useCallback(
    (v: View) => {
      prepare(v.at);
      history.replaceState(null, '', toHash(v));
      setView(v);
    },
    [prepare],
  );

  /** Opens the view from the start of a route, with the route panel ready. */
  const walk = useCallback(
    (route: StoredRoute) => {
      const known = { id: route.id, metres: 0 };
      const { at, az } = stand(locateOn([route], route.points[0], known)!, 0);
      const saved = savedView();
      const v: View = { at, eyeHeight: 1.7, look: { ...DEFAULT_LOOK, az: az ?? 0 }, ...saved, layers: { ...saved.layers, route: true }, route: { ...known, panel: true } };
      prepare(at);
      history.pushState(null, '', toHash(v));
      setView(v);
    },
    [prepare],
  );
  const routes = useRoutes();

  useEffect(() => {
    const sync = () => {
      const v = fromHash(location.hash);
      if (v) prepare(v.at);
      setView(v);
    };
    const linked = fromHash(location.hash);
    if (linked) {
      // Put the map underneath, so Back from a shared link leads to the map.
      const hash = location.hash;
      history.replaceState(null, '', location.pathname + location.search);
      history.pushState(null, '', hash);
      sync();
    }
    addEventListener('popstate', sync);
    return () => removeEventListener('popstate', sync);
  }, [prepare]);

  const restart = useCallback(() => {
    if (!view) return;
    const { at } = view;
    prepare(null);
    prepare(at);
    setView({ ...view });
  }, [view, prepare]);

  return (
    <>
      <MapScreen hidden={!!view} focus={view?.at ?? null} onPoint={prepare} onOpen={open} routes={routes} onWalk={walk} />
      {view && engine.current && (
        <PanoScreen key={`${view.at.lat},${view.at.lon}`} engine={engine.current} view={view} routes={routes} onMove={move} onClose={() => history.back()} onRetry={restart} />
      )}
    </>
  );
}
