import * as maplibregl from 'maplibre-gl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { apply, fit, invert, quality, type Tie } from '../geo/fit';
import { footprint } from '../geo/contours';
import { fromUtm33, toUtm33, type LatLon, type XY } from '../geo/projection';
import { trim } from '../geo/trim';
import { Species } from '../geo/landcover';
import { put, type MapPicture } from '../store/db';
import { readPicture } from '../render/drape';
import { Icon } from './icons';
import type { Imported } from './importPicture';
import { mapStyle } from './mapStyle';
import { straighten } from './overlay';
import { search } from './places';
import { Viewer, type ViewerHandle } from './Viewer';

interface Props {
  /** A new file, or a stored picture to place again. */
  from: Imported | MapPicture;
  start: LatLon;
  layer: number;
  onDone: (m: MapPicture) => void;
  onClose: () => void;
}

const stored = (f: Imported | MapPicture): f is MapPicture => 'image' in f;

/**
 * The picture and the national map side by side, each with a cross in the middle. The user puts the same
 * place under both crosses and presses once. From the second point on, the map follows the picture and only needs adjusting.
 */
export function PlaceMap({ from, start, layer, onDone, onClose }: Props) {
  const photo = useRef<ViewerHandle>(null);
  const box = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  // The arrow keys should work at once.
  useEffect(() => pane.current?.focus(), []);
  const map = useRef<maplibregl.Map | null>(null);
  const [picture, setPicture] = useState<HTMLCanvasElement | null>(null);
  const [page, setPage] = useState(1);
  const [ties, setTies] = useState<Tie[]>(stored(from) ? from.ties : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [text, setText] = useState('');

  useEffect(() => {
    let gone = false;
    setPicture(null);
    const read = stored(from)
      ? readPicture(from.image).then((d) => {
          const c = document.createElement('canvas');
          [c.width, c.height] = [d.width, d.height];
          c.getContext('2d')!.putImageData(d, 0, 0);
          return c;
        })
      : from.page(page);
    read.then(
      (c) => !gone && setPicture(c),
      (e: Error) => !gone && setError(e.message),
    );
    return () => {
      gone = true;
    };
  }, [from, page]);

  const toPx = useMemo(() => fit(ties), [ties]);
  const check = useMemo(() => quality(ties), [ties]);

  /**
   * From the second point on the map goes along when the picture is moved. Never the other way round:
   * then the two could not be adjusted against each other.
   */
  const follow = () => {
    const [p, g] = [photo.current, map.current];
    if (!toPx || !p || !g) return;
    const utm = apply(invert(toPx), p.centre());
    const { lat, lon } = fromUtm33(...utm);
    const [a, b] = [apply(toPx, utm), apply(toPx, [utm[0], utm[1] + 100])];
    const metres = 100 / (Math.hypot(a[0] - b[0], a[1] - b[1]) * p.scale());
    g.jumpTo({ center: [lon, lat], zoom: Math.log2((78271.5 * Math.cos((lat * Math.PI) / 180)) / metres) });
  };

  useEffect(() => {
    const m = new maplibregl.Map({
      container: box.current!,
      center: [start.lon, start.lat],
      zoom: 11,
      minZoom: 4,
      maxZoom: 18,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: { compact: false },
      style: mapStyle(layer),
    });
    m.touchZoomRotate.disableRotation();
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, [start, layer]);

  // Numbered marks on the map, matching those on the picture.
  useEffect(() => {
    const marks = ties.map((t, i) => {
      const el = document.createElement('div');
      el.className = 'tie';
      el.textContent = String(i + 1);
      if (i === check.worst) el.dataset.bad = 'true';
      const { lat, lon } = fromUtm33(...t.utm);
      return new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([lon, lat]).addTo(map.current!);
    });
    return () => marks.forEach((m) => m.remove());
  }, [ties, check.worst]);

  const add = () => {
    if (!picture || !photo.current || !map.current) return;
    const { lat, lng } = map.current.getCenter();
    const tie: Tie = { px: photo.current.centre(), utm: toUtm33(lat, lng) };
    const near = ties.findIndex((t) => Math.hypot(t.px[0] - tie.px[0], t.px[1] - tie.px[1]) < picture.width / 40);
    // Setting a point again in the same place corrects it.
    if (near >= 0) setTies(ties.map((t, i) => (i === near ? tie : t)));
    else setTies([...ties, tie]);
    setError('');
  };
  const undo = () => setTies(ties.slice(0, -1));

  const save = async () => {
    if (!picture || !toPx || busy) return;
    setBusy(true);
    setError('');
    try {
      const toUtm = invert(toPx);
      const size = footprint(picture, toUtm);
      const span = Math.max(size.east - size.west, size.north - size.south);
      const corner = ([[0, 0], [picture.width, 0], [0, picture.height], [picture.width, picture.height]] as XY[]).map((p) => {
        const [x, y] = apply(toUtm, p);
        return toPx[6] * x + toPx[7] * y + toPx[8] > 0;
      });
      if (!(span > 100 && span < 400000) || new Set(corner).size > 1) throw new Error('Punktene passer ikke sammen. Angre det siste, og spre punktene mot hjørnene.');
      const data = picture.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, picture.width, picture.height);
      if (!stored(from) && trim({ width: data.width, height: data.height, rgba: data.data })) picture.getContext('2d')!.putImageData(data, 0, 0);
      const image = stored(from) ? from.image : await new Promise<Blob>((ok, no) => picture.toBlob((b) => (b ? ok(b) : no(new Error('Kartbildet kunne ikke lagres.'))), 'image/webp', 0.92));
      const m: MapPicture = {
        id: crypto.randomUUID(),
        name: from.name,
        created: Date.now(),
        visible: true,
        opacity: 0.85,
        known: [],
        options: { interval: 20, sensitivity: 0.6, treeHeight: 0, species: Species.None },
        ...(stored(from) ? from : {}),
        image,
        width: picture.width,
        height: picture.height,
        ties,
        toPx,
        ...(await straighten(data, toPx, toUtm)),
        // Heights belong to positions that have now changed.
        terrain: null,
        checked: null,
      };
      await put('maps', m);
      onDone(m);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') return e.target instanceof HTMLInputElement ? e.target.blur() : onClose();
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) add();
    else if (e.key === 'Backspace') undo();
    else if (e.key.toLowerCase() === 'l') void save();
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, []);

  const size = picture && toPx ? footprint(picture, invert(toPx)) : null;
  const km = (v: number) => (v / 1000).toFixed(1).replace('.', ',');
  const status =
    ties.length === 0
      ? 'Legg samme sted under begge kryssene, for eksempel et veikryss eller et vann'
      : ties.length === 1
        ? 'Ett punkt til, langt fra det første'
        : ties.length === 2
          ? 'Flytt bildet til et nytt sted, så følger kartet med. Juster kartet, og sett et punkt til'
          : check.worst !== null
            ? `Punkt ${check.worst + 1} passer dårlig med de andre. Sett det på nytt`
            : check.error === null
              ? ties.length === 3
                ? 'Bildet ser ut til å være tatt på skrå. Sett minst fire punkter, gjerne i hvert hjørne'
                : 'Sett et femte punkt, så kan appen kontrollere plasseringen'
              : check.error > 100
                ? `Punktene spriker med ca. ${Math.round(check.error)} m. Angre, eller sett flere punkter`
                : `Punktene stemmer med hverandre innen ca. ${Math.max(1, Math.round(check.error))} m`;

  return (
    <section className="editor" role="dialog" aria-label="Plasser kartbildet">
      <header>
        <button onClick={onClose} aria-label="Avbryt">
          <Icon name="close" />
        </button>
        <h2>Plasser kartet</h2>
        {!stored(from) && from.pages > 1 && ties.length === 0 && (
          <label>
            Side
            <select value={page} onChange={(e) => setPage(Number(e.target.value))}>
              {Array.from({ length: from.pages }, (_, i) => (
                <option key={i}>{i + 1}</option>
              ))}
            </select>
          </label>
        )}
      </header>
      <div className="split">
        <div
          className="pane"
          tabIndex={0}
          ref={pane}
          aria-label="Kartbildet. Piler flytter, pluss og minus zoomer."
          onKeyDown={(e) => {
            const by = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, XY>)[e.key];
            const step = e.shiftKey ? 80 : 12;
            if (by) photo.current?.nudge(by[0] * step, by[1] * step);
            else if (e.key === '+' || e.key === '-') photo.current?.nudge(0, 0, e.key === '+' ? 1.3 : 1 / 1.3);
          }}
        >
          {picture ? (
            <Viewer
              handle={photo}
              source={picture}
              width={picture.width}
              height={picture.height}
              marks={ties.map((t, i) => ({ at: t.px, text: String(i + 1), bad: i === check.worst }))}
              label="Kartbildet ditt"
              cross
              onMove={follow}
            />
          ) : (
            <p className="wait">Åpner bildet</p>
          )}
        </div>
        <div className="pane">
          <div ref={box} className="map" />
          <div className="aim" aria-hidden="true" />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const c = map.current!.getCenter();
              search(text, { lat: c.lat, lon: c.lng }, new AbortController().signal).then(
                ([p]) => {
                  if (!p) return setError('Fant ingen steder med det navnet.');
                  setError('');
                  setText('');
                  (document.activeElement as HTMLElement)?.blur();
                  map.current?.jumpTo({ center: [p.lon, p.lat], zoom: Math.max(13, map.current.getZoom()) });
                },
                () => setError('Søket er ikke tilgjengelig akkurat nå.'),
              );
            }}
          >
            <input value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="search" aria-label="Søk etter sted eller koordinater" placeholder="Sted eller «32V 463400 6833500»" />
          </form>
        </div>
      </div>
      <footer>
        <p role="status" data-bad={!!error || check.worst !== null}>
          {error || status}
          {size && !error && (
            <small>
              Bildet dekker {km(size.east - size.west)} × {km(size.north - size.south)} km
            </small>
          )}
        </p>
        <div>
          <button className="quiet" disabled={!ties.length || busy} onClick={undo}>
            Angre
          </button>
          <button className={ties.length > 3 ? 'quiet' : 'primary'} disabled={!picture || busy} onClick={add}>
            Sett punkt {ties.length + 1} <kbd className="desk">Enter</kbd>
          </button>
          <button className={ties.length > 3 ? 'primary' : 'quiet'} disabled={!toPx || busy} onClick={() => void save()}>
            {busy ? 'Lagrer' : 'Lagre'} <kbd className="desk">L</kbd>
          </button>
        </div>
      </footer>
    </section>
  );
}
