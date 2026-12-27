import { useEffect, useRef, useState } from 'react';
import { bearing, type LatLon } from '../geo/projection';
import { TILE_LAYERS } from '../geo/tiles';
import { download, plan, removeArea } from '../store/area';
import { all, onStoreChange, put, remove, type Area, type MapPicture } from '../store/db';
import { Icon } from './icons';

const size = (b: number) => `${b < 1e9 ? Math.max(1, Math.round(b / 1e6)) : (b / 1e9).toFixed(1).replace('.', ',')} ${b < 1e9 ? 'MB' : 'GB'}`;

/** Centre and larger side, in kilometres, of a piece of the map. */
export function extent(b: { west: number; south: number; east: number; north: number }): { centre: LatLon; side: number } {
  const centre = { lat: (b.north + b.south) / 2, lon: (b.west + b.east) / 2 };
  const across = bearing({ lat: centre.lat, lon: b.west }, { lat: centre.lat, lon: b.east }).dist;
  const down = bearing({ lat: b.south, lon: centre.lon }, { lat: b.north, lon: centre.lon }).dist;
  return { centre, side: Math.max(across, down) / 1000 };
}

interface Props {
  pictures: MapPicture[];
  /** What the map shows now. */
  shown: { centre: LatLon; side: number };
  layer: number;
  onFile: (f: File) => void;
  onPlace: (m: MapPicture) => void;
  onTerrain: (m: MapPicture) => void;
  onGo: (at: LatLon, side: number) => void;
  onClose: () => void;
  say: (s: string) => void;
}

export function Library({ pictures, shown, layer, onFile, onPlace, onTerrain, onGo, onClose, say }: Props) {
  const file = useRef<HTMLInputElement>(null);
  const [areas, setAreas] = useState<Area[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [sure, setSure] = useState('');
  const [used, setUsed] = useState(0);
  const running = useRef<AbortController | null>(null);
  const waiting = useRef(0);

  useEffect(() => {
    let gone = false;
    const read = () => {
      all('areas').then(
        (a) => !gone && setAreas(a),
        () => {},
      );
      void navigator.storage?.estimate?.().then((e) => !gone && setUsed(e.usage ?? 0));
    };
    read();
    const stop = onStoreChange(read);
    return () => {
      gone = true;
      stop();
      running.current?.abort();
    };
  }, []);

  const fetchArea = async (where: { centre: LatLon; side: number }, name: string) => {
    const c = new AbortController();
    running.current = c;
    setProgress(0);
    try {
      await download(plan(where.centre, where.side), name, TILE_LAYERS[layer][0], c.signal, setProgress);
      say(`«${name}» virker nå uten nett.`);
    } catch (e) {
      say(c.signal.aborted ? 'Nedlastingen er avbrutt.' : (e as Error).message);
    } finally {
      running.current = null;
      setProgress(null);
    }
  };

  const drop = (id: string, f: () => Promise<void>) => {
    if (sure !== id) return setSure(id);
    setSure('');
    f().catch((e: Error) => say(e.message));
  };
  const change = (m: MapPicture, c: Partial<MapPicture>) => put('maps', { ...m, ...c }).catch((e: Error) => say(e.message));

  const here = plan(shown.centre, shown.side);
  const tooBig = shown.side > 45;
  return (
    <section className="panel library" role="dialog" aria-label="Mine kart og nedlastede områder">
      <header>
        <h2>Mine kart</h2>
        <button onClick={onClose} aria-label="Lukk">
          <Icon name="close" />
        </button>
      </header>
      <input
        ref={file}
        type="file"
        accept="image/*,application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onFile(f);
        }}
      />
      <button className="primary" autoFocus onClick={() => file.current?.click()}>
        Legg til bilde eller PDF
      </button>
      {!pictures.length && <p className="fine">Ta bilde av et papirkart eller en infotavle, eller velg et skjermbilde, en skanning eller en PDF. Kartene lagres bare på denne enheten.</p>}
      <ul>
        {pictures.map((m) => (
          <li key={m.id}>
            <div className="line">
              <input type="checkbox" checked={m.visible} aria-label={`Vis ${m.name} på kartet`} onChange={() => void change(m, { visible: !m.visible })} />
              <input
                className="name"
                defaultValue={m.name}
                aria-label="Navn på kartet"
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (name && name !== m.name) void change(m, { name });
                  else e.target.value = m.name;
                }}
              />
              <input
                type="range"
                min={0.2}
                max={1}
                step={0.05}
                defaultValue={m.opacity}
                disabled={!m.visible}
                aria-label="Gjennomsiktighet"
                onChange={(e) => {
                  // The whole picture is stored again each time, so wait until the hand is still.
                  const opacity = Number(e.target.value);
                  clearTimeout(waiting.current);
                  waiting.current = window.setTimeout(() => void change(m, { opacity }), 120);
                }}
              />
            </div>
            <p className="fine">
              {m.terrain ? (m.checked === null ? 'Terreng fra høydekurver er klart' : `Terreng fra høydekurver, typisk avvik ${Math.max(1, Math.round(m.checked))} m`) : 'Uten eget terreng'}
            </p>
            <div className="line">
              <button className="quiet" onClick={() => onGo(extent(m.corners).centre, extent(m.corners).side)}>
                Vis
              </button>
              <button className="quiet" onClick={() => onTerrain(m)}>
                Terreng
              </button>
              <button className="quiet" onClick={() => onPlace(m)}>
                Flytt
              </button>
              <button className="quiet" disabled={progress !== null} onClick={() => void fetchArea(extent(m.corners), m.name)} title="Henter målt terreng og kart for området">
                Last ned
              </button>
              <button className="quiet" data-bad={sure === m.id} onClick={() => drop(m.id, () => remove('maps', m.id))}>
                {sure === m.id ? 'Slett for godt' : 'Slett'}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <h2>Uten nett</h2>
      <p className="fine">Utsikter du har åpnet, er allerede lagret. Last ned et område for å åpne nye punkter der uten nett.</p>
      {progress === null ? (
        <button className="quiet wide" disabled={tooBig} onClick={() => void fetchArea(shown, `Område ${areas.length + 1}`)}>
          {tooBig ? 'Zoom inn for å laste ned området' : `Last ned ${Math.round(here.side)} × ${Math.round(here.side)} km rundt kartutsnittet, ca. ${size(here.bytes)}`}
        </button>
      ) : (
        <div className="loading" role="status">
          <span>Laster ned, {Math.round(progress * 100)} %</span>
          <button className="quiet" onClick={() => running.current?.abort()}>
            Avbryt
          </button>
          <i style={{ transform: `scaleX(${progress})` }} />
        </div>
      )}
      <ul>
        {areas.map((a) => (
          <li key={a.id} className="line">
            <button className="go" onClick={() => onGo(a.centre, a.side)}>
              {a.name}
              <span>
                {Math.round(a.side)} × {Math.round(a.side)} km, {size(a.bytes)}
              </span>
            </button>
            <button className="quiet" data-bad={sure === a.id} onClick={() => drop(a.id, () => removeArea(a.id))}>
              {sure === a.id ? 'Slett for godt' : 'Slett'}
            </button>
          </li>
        ))}
      </ul>
      {used > 5e6 && <p className="fine">Appen bruker {size(used)} på enheten.</p>}
    </section>
  );
}
