import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import mapWorker from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LatLon } from '../geo/projection';
import { insideNorway } from '../geo/terrain';
import { Icon } from './icons';
import { nameNear, recentPlaces, remember, search, type Place } from './places';

maplibregl.setWorkerUrl(mapWorker);

const STYLES = [
  ['topo', 'Norgeskart'],
  ['toporaster', 'Turkart'],
  ['topograatone', 'Gråtone'],
] as const;

const tiles = (layer: string) => `https://cache.kartverket.no/v1/wmts/1.0.0/${layer}/default/webmercator/{z}/{y}/{x}.png`;

const POSITION = 'utsikt.map';
const LONG_PRESS = 450;
const typing = () => document.activeElement instanceof HTMLInputElement;

interface Props {
  hidden: boolean;
  focus: LatLon | null;
  onPoint: (p: LatLon | null) => void;
  onOpen: (p: LatLon) => void;
}

export function MapScreen({ hidden, focus, onPoint, onOpen }: Props) {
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
  const [notice, setNotice] = useState('');

  const say = useCallback((s: string) => {
    setNotice(s);
    setTimeout(() => setNotice((n) => (n === s ? '' : n)), 4000);
  }, []);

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
      style: {
        version: 8,
        sources: Object.fromEntries(
          STYLES.map(([id]) => [id, { type: 'raster', tiles: [tiles(id)], tileSize: 256, maxzoom: 18, attribution: '©Kartverket' }]),
        ),
        layers: STYLES.map(([id], i) => ({ id, type: 'raster', source: id, layout: { visibility: i ? 'none' : 'visible' } })),
      },
    });
    m.touchZoomRotate.disableRotation();
    map.current = m;

    const at = (e: { lngLat: maplibregl.LngLat }): LatLon => ({
      lat: Math.round(e.lngLat.lat * 1e5) / 1e5,
      lon: Math.round(e.lngLat.lng * 1e5) / 1e5,
    });
    let timer = 0;
    let pressed = 0;
    const cancel = () => clearTimeout(timer);
    m.on('touchstart', (e) => {
      cancel();
      if (e.points.length !== 1) return;
      timer = window.setTimeout(() => {
        pressed = Date.now();
        navigator.vibrate?.(15);
        latest.current(at(e), 'open');
      }, LONG_PRESS);
    });
    for (const ev of ['touchmove', 'touchend', 'touchcancel', 'movestart'] as const) m.on(ev, cancel);
    m.on('click', (e) => {
      if (Date.now() - pressed > 800) latest.current(at(e), 'show');
    });
    m.on('contextmenu', (e) => {
      cancel();
      if (Date.now() - pressed > 800) {
        pressed = Date.now();
        latest.current(at(e), 'open');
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
      marker.current = null;
    };
  }, []);

  function locate(report = true) {
    if (!navigator.geolocation) return say('Enheten kan ikke finne posisjonen.');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const m = map.current;
        if (!m) return;
        if (!insideNorway(coords.latitude, coords.longitude)) return report && say('Du er utenfor området kartet dekker.');
        if (!me.current) {
          const dot = document.createElement('div');
          dot.className = 'me';
          me.current = new maplibregl.Marker({ element: dot });
        }
        me.current.setLngLat([coords.longitude, coords.latitude]).addTo(m);
        m.flyTo({ center: [coords.longitude, coords.latitude], zoom: 13 });
      },
      () => report && say('Fikk ikke tilgang til posisjonen.'),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  }

  useEffect(() => {
    STYLES.forEach(([id], i) => {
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
    nameNear(point, c.signal)
      .then((n) => {
        const label = n ?? `${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}`;
        setName(label);
        remember({ ...point, name: label, detail: 'Nylig' });
      })
      .catch(() => !c.signal.aborted && setName(`${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}`));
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
      if (typing() || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        input.current?.focus();
      } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
        const c = map.current!.getCenter();
        const visible = point && map.current!.getBounds().contains([point.lon, point.lat]);
        choose(visible ? point : { lat: Math.round(c.lat * 1e5) / 1e5, lon: Math.round(c.lng * 1e5) / 1e5 }, 'open');
      } else if (e.key === 'Escape') {
        marker.current?.remove();
        setPoint(null);
        onPoint(null);
      } else if (e.key.toLowerCase() === 'k') setLayer((l) => (l + 1) % STYLES.length);
      else if (e.key.startsWith('Arrow') && !box.current?.contains(document.activeElement)) {
        const d = 120;
        const by = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
        if (by) map.current!.panBy(by as [number, number]);
      } else if (e.key === '+') map.current!.zoomIn();
      else if (e.key === '-') map.current!.zoomOut();
      else return;
    };
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, [hidden, point, choose, onPoint]);

  return (
    <main className="map-screen" inert={hidden}>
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
        <button onClick={() => setLayer((l) => (l + 1) % STYLES.length)} aria-label={`Kartlag: ${STYLES[layer][1]}. Bytt`}>
          <Icon name="layers" />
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
          <button className="primary" onClick={() => choose(point, 'open')}>
            Se utsikten
          </button>
        </section>
      ) : (
        <p className="hint">
          <span className="touch">Hold fingeren på kartet for å se utsikten derfra</span>
          <span className="desk">Høyreklikk på kartet, eller trykk Enter for å se utsikten fra midten</span>
        </p>
      )}
      <div role="status" className="toast" data-show={!!notice}>
        {notice}
      </div>
    </main>
  );
}
