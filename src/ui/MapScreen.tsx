import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import mapWorker from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { LatLon } from '../geo/projection';
import { insideNorway } from '../geo/terrain';
import { TILE_LAYERS } from '../geo/tiles';
import type { MapPicture, StoredRoute } from '../store/db';
import { importGpx, isGpx, summary } from '../store/routes';
import { Icon } from './icons';
import { openFile, type Imported } from './importPicture';
import { extent, Library } from './Library';
import { mapStyle } from './mapStyle';
import { useMapPictures, useOverlays } from './overlay';
import { nameNear, recentPlaces, remember, search, type Place } from './places';
import { useRouteLines } from './routes';
import { useNotice } from './useNotice';

maplibregl.setWorkerUrl(mapWorker);

// Only needed when a map picture is added, so they stay out of the first download.
const PlaceMap = lazy(() => import('./PlaceMap').then((m) => ({ default: m.PlaceMap })));
const ContourEditor = lazy(() => import('./ContourEditor').then((m) => ({ default: m.ContourEditor })));

type Dialog = { kind: 'library' } | { kind: 'place'; from: Imported | MapPicture; start: LatLon } | { kind: 'terrain'; map: MapPicture };

const POSITION = 'utsikt.map';
const LONG_PRESS = 450;
const at = (p: maplibregl.LngLat): LatLon => ({ lat: Math.round(p.lat * 1e5) / 1e5, lon: Math.round(p.lng * 1e5) / 1e5 });
const typing = () => document.activeElement instanceof HTMLInputElement;

interface Props {
  hidden: boolean;
  focus: LatLon | null;
  onPoint: (p: LatLon | null) => void;
  onOpen: (p: LatLon) => void;
  routes: StoredRoute[];
  onWalk: (r: StoredRoute) => void;
}

export function MapScreen({ hidden, focus, onPoint, onOpen, routes, onWalk }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const marker = useRef<maplibregl.Marker | null>(null);
  const me = useRef<maplibregl.Marker | null>(null);
  const [point, setPoint] = useState<LatLon | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [layer, setLayer] = useState(0);
  const [text, setText] = useState('');
  const [hits, setHits] = useState<Place[] | null>(null);
  const [active, setActive] = useState(0);
  /** The text the current hits belong to, and whether Enter was pressed before they arrived. */
  const found = useRef('');
  const eager = useRef(false);
  const [notice, say] = useNotice(6000);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  /** A route just added, whose start is the chosen point. */
  const [start, setStart] = useState<StoredRoute | null>(null);
  const [ready, setReady] = useState<maplibregl.Map | null>(null);
  const pictures = useMapPictures();
  useOverlays(ready, pictures);
  useRouteLines(ready, routes);
  const watching = useRef<number | null>(null);
  useEffect(() => () => void (watching.current !== null && navigator.geolocation.clearWatch(watching.current)), []);

  const place = useCallback((p: LatLon) => {
    if (!map.current) return;
    marker.current ??= new maplibregl.Marker({ color: '#ff5a36' });
    marker.current.setLngLat([p.lon, p.lat]).addTo(map.current);
    setPoint((q) => (q?.lat === p.lat && q.lon === p.lon ? q : p));
  }, []);

  const choose = useCallback(
    (p: LatLon, then: 'show' | 'open') => {
      if (!insideNorway(p.lat, p.lon)) return say('Kartdataene dekker bare Norge.');
      place(p);
      onPoint(p);
      setStart(null);
      if (then === 'open') onOpen(p);
    },
    [onOpen, onPoint, place, say],
  );
  const latest = useRef(choose);
  latest.current = choose;

  // A panorama opened from a link still needs its point on the map underneath.
  useEffect(() => {
    if (!focus) return;
    place(focus);
    const m = map.current;
    if (m && !m.getBounds().contains([focus.lon, focus.lat])) m.jumpTo({ center: [focus.lon, focus.lat], zoom: 12 });
  }, [focus, place]);

  useEffect(() => {
    let start: { center: [number, number]; zoom: number } = { center: [9.2, 61.4], zoom: 6 };
    let known = false;
    try {
      const saved = JSON.parse(localStorage.getItem(POSITION) ?? 'null');
      if (saved) [start, known] = [saved, true];
    } catch {
      // Unreadable storage: use the default position.
    }
    const m = new maplibregl.Map({
      container: box.current!,
      ...start,
      minZoom: 4,
      maxZoom: 18,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: { compact: false },
      style: mapStyle(0),
    });
    m.touchZoomRotate.disableRotation();
    map.current = m;
    m.once('style.load', () => setReady(m));

    let timer = 0;
    let pressed = 0;
    const cancel = () => clearTimeout(timer);
    m.on('touchstart', (e) => {
      cancel();
      if (e.points.length !== 1) return;
      timer = window.setTimeout(() => {
        pressed = Date.now();
        navigator.vibrate?.(15);
        latest.current(at(e.lngLat), 'open');
      }, LONG_PRESS);
    });
    for (const ev of ['touchmove', 'touchend', 'touchcancel', 'movestart'] as const) m.on(ev, cancel);
    m.on('click', (e) => {
      if (Date.now() - pressed > 800) latest.current(at(e.lngLat), 'show');
    });
    m.on('contextmenu', (e) => {
      cancel();
      if (Date.now() - pressed > 800) {
        pressed = Date.now();
        latest.current(at(e.lngLat), 'open');
      }
    });
    m.on('moveend', () => {
      const c = m.getCenter();
      try {
        localStorage.setItem(POSITION, JSON.stringify({ center: [c.lng, c.lat], zoom: m.getZoom() }));
      } catch {
        // Not essential.
      }
    });
    // Start where the user is, but only ask automatically if permission was already given.
    if (!known) void navigator.permissions?.query({ name: 'geolocation' }).then((p) => p.state === 'granted' && locate(false));
    return () => {
      cancel();
      m.remove();
      map.current = null;
      setReady(null);
      marker.current = null;
    };
  }, []);

  function locate(report = true) {
    if (!navigator.geolocation) return say('Enheten kan ikke finne posisjonen.');
    // Keeps following, so the dot also moves along on your own map. Only the first answer moves the view.
    if (watching.current !== null) navigator.geolocation.clearWatch(watching.current);
    let first = true;
    watching.current = navigator.geolocation.watchPosition(
      ({ coords }) => {
        const m = map.current;
        if (!m) return;
        if (!insideNorway(coords.latitude, coords.longitude)) return first && report && say('Du er utenfor området kartet dekker.');
        if (!me.current) {
          const dot = document.createElement('div');
          dot.className = 'me';
          me.current = new maplibregl.Marker({ element: dot });
        }
        me.current.setLngLat([coords.longitude, coords.latitude]).addTo(m);
        if (first) m.flyTo({ center: [coords.longitude, coords.latitude], zoom: 13 });
        first = false;
      },
      () => first && report && say('Fikk ikke tilgang til posisjonen.'),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 10000 },
    );
  }

  useEffect(() => {
    TILE_LAYERS.forEach(([id], i) => {
      const m = map.current;
      if (!m) return;
      const set = () => m.setLayoutProperty(id, 'visibility', i === layer ? 'visible' : 'none');
      if (m.getLayer(id)) set();
      else m.once('load', set);
    });
  }, [layer]);

  useEffect(() => {
    setName(null);
    if (!point) return;
    const c = new AbortController();
    const position = `${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}`;
    nameNear(point, c.signal)
      .then((n) => {
        const label = n ?? position;
        setName(label);
        remember({ ...point, name: label, detail: 'Nylig' });
      })
      .catch(() => !c.signal.aborted && setName(position));
    return () => c.abort();
  }, [point]);

  useEffect(() => {
    if (hits === null) return;
    if (text.trim().length < 2) {
      setHits(recentPlaces());
      setActive(0);
      found.current = text;
      return;
    }
    const c = new AbortController();
    const t = setTimeout(() => {
      search(text, { lat: map.current!.getCenter().lat, lon: map.current!.getCenter().lng }, c.signal)
        .then((r) => {
          found.current = text;
          if (eager.current && r[0]) return pickRef.current(r[0]);
          eager.current = false;
          setHits(r);
          setActive(0);
          if (!r.length) say('Fant ingen steder med det navnet.');
        })
        .catch(() => !c.signal.aborted && say('Søket er ikke tilgjengelig akkurat nå.'));
    }, 180);
    return () => {
      clearTimeout(t);
      c.abort();
    };
    // `hits` only gates the list being open; including it would search again after every answer.
  }, [text, hits === null, say]);

  const pick = (p: Place) => {
    eager.current = false;
    setHits(null);
    setText('');
    input.current?.blur();
    map.current?.jumpTo({ center: [p.lon, p.lat], zoom: 13 });
    choose({ lat: p.lat, lon: p.lon }, 'show');
  };

  const pickRef = useRef(pick);
  pickRef.current = pick;

  useEffect(() => {
    if (hidden) return;
    const on = (e: KeyboardEvent) => {
      if (dialog) {
        if (dialog.kind === 'library' && e.key === 'Escape') setDialog(null);
        return;
      }
      if (typing() || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        input.current?.focus();
      } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
        const visible = point && map.current!.getBounds().contains([point.lon, point.lat]);
        if (visible && start) return onWalk(start);
        choose(visible ? point : at(map.current!.getCenter()), 'open');
      } else if (e.key === 'Escape') {
        marker.current?.remove();
        setPoint(null);
        onPoint(null);
      } else if (e.key.toLowerCase() === 'k') setLayer((l) => (l + 1) % TILE_LAYERS.length);
      else if (e.key.toLowerCase() === 'b') setDialog({ kind: 'library' });
      else if (e.key.startsWith('Arrow') && !box.current?.contains(document.activeElement)) {
        const d = 120;
        const by = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
        if (by) map.current!.panBy(by as [number, number]);
      } else if (e.key === '+') map.current!.zoomIn();
      else if (e.key === '-') map.current!.zoomOut();
    };
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, [hidden, point, choose, onPoint, dialog, start, onWalk]);

  const go = (at: LatLon, side: number) => {
    const w = Math.min(box.current!.clientWidth, box.current!.clientHeight);
    const metres = (side * 1000) / (w * 0.9);
    map.current?.jumpTo({ center: [at.lon, at.lat], zoom: Math.log2((78271.5 * Math.cos((at.lat * Math.PI) / 180)) / metres) });
  };
  const showRoute = (r: StoredRoute) => {
    const [lats, lons] = [r.points.map((p) => p.lat), r.points.map((p) => p.lon)];
    const low = (v: number[]) => v.reduce((a, b) => Math.min(a, b));
    const high = (v: number[]) => v.reduce((a, b) => Math.max(a, b));
    map.current?.fitBounds([low(lons), low(lats), high(lons), high(lats)], { padding: { top: 90, bottom: 130, left: 40, right: 80 }, maxZoom: 15, animate: false });
  };
  /** Pictures are placed by hand; a route already knows where it belongs. */
  const addFile = (f: File) => {
    if (isGpx(f)) {
      importGpx(f).then(
        (r) => {
          setDialog(null);
          showRoute(r);
          // One more key press or tap shows the view from the start.
          choose({ lat: Math.round(r.points[0].lat * 1e5) / 1e5, lon: Math.round(r.points[0].lon * 1e5) / 1e5 }, 'show');
          setStart(r);
          say(`${r.name}: ${summary(r)}.`);
        },
        (e: Error) => say(e.message),
      );
      return;
    }
    const c = map.current!.getCenter();
    openFile(f).then(
      (from) => setDialog({ kind: 'place', from, start: point ?? { lat: c.lat, lon: c.lng } }),
      (e: Error) => say(e.message),
    );
  };
  const shown = () => {
    const b = map.current!.getBounds();
    return extent({ west: b.getWest(), east: b.getEast(), south: b.getSouth(), north: b.getNorth() });
  };

  return (
    <main
      className="map-screen"
      inert={hidden}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const f = e.dataTransfer.files[0];
        if (f && (!dialog || dialog.kind === 'library')) addFile(f);
      }}
    >
      <div ref={box} className="map" />
      <div className="cross" aria-hidden="true" />
      <form
        className="search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          // Never act on hits for an earlier, half-typed text.
          if (found.current !== text) eager.current = true;
          else if (hits?.[active]) pick(hits[active]);
        }}
      >
        <Icon name="search" />
        <input
          ref={input}
          type="text"
          enterKeyHint="search"
          autoComplete="off"
          aria-label="Søk etter sted eller koordinater"
          placeholder="Søk etter fjell eller sted"
          value={text}
          onChange={(e) => {
            eager.current = false;
            setText(e.target.value);
          }}
          onFocus={() => setHits((h) => h ?? recentPlaces())}
          onBlur={() => setTimeout(() => setHits(null), 150)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') input.current?.blur();
            const n = hits?.length ?? 0;
            if (n && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              e.preventDefault();
              setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
            }
          }}
        />
        {text && (
          <button type="button" aria-label="Tøm søket" onMouseDown={(e) => e.preventDefault()} onClick={() => setText('')}>
            <Icon name="close" />
          </button>
        )}
        {!!hits?.length && (
          <ul>
            {hits.map((h, i) => (
              <li key={`${h.lat},${h.lon},${h.name}`}>
                <button type="button" data-active={i === active} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(h)}>
                  <strong>{h.name}</strong>
                  <span>{h.detail}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>
      <div className="map-tools">
        <button onClick={() => setLayer((l) => (l + 1) % TILE_LAYERS.length)} aria-label={`Kartlag: ${TILE_LAYERS[layer][1]}. Bytt`}>
          <Icon name="layers" />
        </button>
        <button onClick={() => setDialog((d) => (d ? null : { kind: 'library' }))} aria-expanded={dialog?.kind === 'library'} aria-label="Mine kart og bruk uten nett">
          <Icon name="picture" />
        </button>
        <button onClick={() => locate()} aria-label="Finn posisjonen min">
          <Icon name="locate" />
        </button>
      </div>
      {point ? (
        <section className="card">
          <div>
            <h1>{name ?? 'Valgt punkt'}</h1>
            <p>
              {point.lat.toFixed(4)}° N, {point.lon.toFixed(4)}° Ø
            </p>
          </div>
          <button className="primary" onClick={() => (start ? onWalk(start) : choose(point, 'open'))}>
            {start ? 'Start turen' : 'Se utsikten'}
          </button>
        </section>
      ) : dialog ? null : (
        <p className="hint">
          <span className="touch">Hold fingeren på kartet for å se utsikten derfra</span>
          <span className="desk">
            Høyreklikk på kartet, eller trykk <kbd>Enter</kbd> for å se utsikten fra midten
          </span>
        </p>
      )}
      {dialog?.kind === 'library' && map.current && (
        <Library
          pictures={pictures}
          shown={shown()}
          layer={layer}
          say={say}
          onClose={() => setDialog(null)}
          onGo={(at, side) => {
            go(at, side);
            if (matchMedia('(max-width: 700px)').matches) setDialog(null);
          }}
          onPlace={(m) => setDialog({ kind: 'place', from: m, start: extent(m.corners).centre })}
          onTerrain={(m) => setDialog({ kind: 'terrain', map: m })}
          onFile={addFile}
          routes={routes}
          onShowRoute={(r) => {
            showRoute(r);
            if (matchMedia('(max-width: 700px)').matches) setDialog(null);
          }}
          onWalk={(r) => {
            setDialog(null);
            onWalk(r);
          }}
        />
      )}
      <Suspense>
        {dialog?.kind === 'place' && (
          <PlaceMap
            from={dialog.from}
            start={dialog.start}
            layer={layer}
            onClose={() => setDialog({ kind: 'library' })}
            onDone={(m) => {
              const e = extent(m.corners);
              go(e.centre, e.side);
              setDialog({ kind: 'library' });
              say('Kartet er lagt på. Velg «Terreng» for å bruke høydekurvene uten nett.');
            }}
          />
        )}
        {dialog?.kind === 'terrain' && (
          <ContourEditor
            map={dialog.map}
            onClose={() => setDialog({ kind: 'library' })}
            onDone={(s) => {
              setDialog({ kind: 'library' });
              say(s);
            }}
          />
        )}
      </Suspense>
      <div role="status" className="toast" data-show={!!notice}>
        {notice}
      </div>
    </main>
  );
}
