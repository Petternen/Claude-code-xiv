import { useCallback, useEffect, useRef, useState } from 'react';
import type { ContourRequest, Found, Help } from '../geo/contour.worker';
import { footprint, type Known, type TerrainOptions } from '../geo/contours';
import { measuredAt, type Measured } from '../geo/seed';
import { apply, invert } from '../geo/fit';
import { Species } from '../geo/landcover';
import { get } from '../geo/load';
import { fromUtm33, type XY } from '../geo/projection';
import { boundsAround, elevationUrl, parseElevationTiff, VOID, type Patch } from '../geo/terrain';
import { readPicture } from '../render/drape';
import { put, type MapPicture } from '../store/db';
import { Icon } from './icons';
import { straighten } from './overlay';
import { loadCatalogue, municipalityAt } from './trees';
import { Viewer, type ViewerHandle } from './Viewer';

const INTERVALS = [5, 10, 20, 25, 30, 40, 50, 100];
/** With fewer heights than this, whole slopes can still come out wrong. */
const ENOUGH = 12;
const SPECIES: [Species, string][] = [
  [Species.Spruce, 'Gran'],
  [Species.Pine, 'Furu'],
  [Species.Broadleaf, 'Løvtrær'],
];

/** One request at a time; the picture stays in the worker between them. */
class Contours {
  private readonly worker = new Worker(new URL('../geo/contour.worker.ts', import.meta.url), { type: 'module' });
  private last: Promise<unknown> = Promise.resolve();
  ask<T>(m: ContourRequest, transfer: Transferable[] = []): Promise<T> {
    const next = this.last.then(
      () =>
        new Promise<T>((ok, no) => {
          this.worker.onmessage = ({ data }) => (data.error ? no(new Error(data.error)) : ok(data.result));
          this.worker.onerror = (e) => no(new Error(e.message || 'Beregningen stoppet uventet'));
          this.worker.postMessage(m, transfer);
        }),
    );
    this.last = next.catch(() => {});
    return next;
  }
  dispose = () => this.worker.terminate();
}

/** Kartverket's measured ground under the whole map, or null without a connection. */
async function measure(map: MapPicture): Promise<Measured | null> {
  const f = footprint(map, invert(map.toPx));
  const half = Math.max(f.east - f.west, f.north - f.south) / 2;
  const size = 1024;
  const box = boundsAround((f.west + f.east) / 2, (f.south + f.north) / 2, half);
  try {
    const { data } = parseElevationTiff((await get(elevationUrl(box, size), AbortSignal.timeout(20000))).body);
    return { west: box[0], north: box[3], res: (2 * half) / size, size, heights: Float32Array.from(data) };
  } catch {
    return null;
  }
}

/** Typical difference between the finished terrain and the measured one. */
function compare(p: Patch, m: Measured): number | null {
  const off: number[] = [];
  for (let y = 0; y < p.size; y += 3)
    for (let x = 0; x < p.size; x += 3) {
      const h = p.heights[y * p.size + x];
      const real = h > VOID ? measuredAt(m, p.west + (x + 0.5) * p.res, p.north - (y + 0.5) * p.res) : null;
      if (real !== null) off.push(Math.abs(h - real));
    }
  off.sort((a, b) => a - b);
  return off.length ? off[off.length >> 1] : null;
}

interface Props {
  map: MapPicture;
  onDone: (message: string) => void;
  onClose: () => void;
}

interface Draft {
  utm: XY;
  text: string;
  /** The app's own suggestion, which only needs a yes. */
  suggested: boolean;
}

export function ContourEditor({ map, onDone, onClose }: Props) {
  const work = useRef<Contours | null>(null);
  const viewer = useRef<ViewerHandle>(null);
  const field = useRef<HTMLInputElement>(null);
  const [known, setKnown] = useState<Known[]>(map.known);
  const [options, setOptions] = useState<TerrainOptions>(map.options);
  const [found, setFound] = useState<Found | null>(null);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState('Finner høydekurvene');
  const [error, setError] = useState('');
  const [opened, setOpened] = useState(false);
  /** The lines do not follow the measured ground where the map lies. */
  const [astray, setAstray] = useState(false);
  const [help, setHelp] = useState<Help | null>(null);
  const measured = useRef<Measured | null>(null);

  useEffect(() => {
    const w = new Contours();
    work.current = w;
    let gone = false;
    void readPicture(map.image)
      .then((d) =>
        w.ask(
          { type: 'open', picture: { width: d.width, height: d.height, rgba: d.data }, toPx: map.toPx, toUtm: invert(map.toPx) },
          [d.data.buffer],
        ),
      )
      .then(async () => {
        // With a connection the heights can be read off the measured ground, so nothing has to be typed.
        measured.current = await measure(map);
        if (gone || !measured.current || map.known.length) return;
        const found = await w.ask<Help | null>({ type: 'seed', measured: measured.current, intervals: INTERVALS, sensitivity: map.options.sensitivity });
        if (gone) return;
        if (!found) return setAstray(true);
        setKnown(found.known);
        setOptions((o) => ({ ...o, interval: found.interval }));
        setHelp(found);
      })
      .then(
        () => !gone && setOpened(true),
        (e: Error) => !gone && setError(e.message),
      );
    return () => {
      gone = true;
      w.dispose();
    };
  }, [map]);

  // Usual tree height and species for the municipality, so forest looks right without typing anything.
  useEffect(() => {
    if (map.options.treeHeight) return;
    const { west, east, north, south } = map.corners;
    let gone = false;
    const set = (treeHeight: number, species: Species) => !gone && setOptions((o) => (o.treeHeight ? o : { ...o, treeHeight, species }));
    Promise.all([loadCatalogue(), municipalityAt({ lat: (north + south) / 2, lon: (west + east) / 2 })])
      .then(([rows, here]) => {
        const kinds = rows.find((r) => r[0] === here)?.[3] ?? [];
        const best = kinds.reduce((b, k, i) => ((k?.[0] ?? 0) > (kinds[b]?.[0] ?? 0) ? i : b), 0);
        set(Math.round(kinds[best]?.[1] ?? 10), SPECIES[best][0]);
      })
      .catch(() => set(10, Species.Broadleaf));
    return () => {
      gone = true;
    };
  }, [map]);

  const { interval, sensitivity } = options;
  const setHeightOf = useCallback((d: Draft | null) => {
    setDraft(d);
    if (d) setTimeout(() => field.current?.select());
  }, []);
  useEffect(() => {
    if (!opened) return;
    let gone = false;
    setBusy(known.length ? 'Teller kurvene' : 'Finner høydekurvene');
    const t = setTimeout(() => {
      work.current!.ask<Found>({ type: 'level', known, options: { interval, sensitivity, treeHeight: 0, species: Species.None } }).then(
        (f) => {
          if (gone) return;
          const c = document.createElement('canvas');
          [c.width, c.height] = [f.image.width, f.image.height];
          c.getContext('2d')!.putImageData(f.image, 0, 0);
          setCanvas(c);
          setFound(f);
          setBusy('');
          if (f.doubt && known.length > 1 && !measured.current) {
            const { west, north, res } = f.sheet;
            setHeightOf({ utm: f.doubt.utm, text: String(f.doubt.height), suggested: true });
            viewer.current?.show([(f.doubt.utm[0] - west) / res, (north - f.doubt.utm[1]) / res], Math.max(1, viewer.current.scale()));
          }
        },
        (e: Error) => {
          if (gone) return;
          setBusy('');
          setError(e.message);
        },
      );
    }, 150);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [opened, known, interval, sensitivity, setHeightOf]);

  const s = found?.sheet;
  const tap = ([x, y]: XY) => {
    if (!s || busy) return;
    const utm: XY = [s.west + x * s.res, s.north - y * s.res];
    const real = measured.current && measuredAt(measured.current, ...utm);
    setHeightOf({ utm, text: real ? String(Math.round(real / interval) * interval) : '', suggested: false });
    if (real) return;
    void work.current!.ask<number | null>({ type: 'at', utm }).then((h) => h !== null && setHeightOf({ utm, text: String(h), suggested: false }));
  };

  const accept = () => {
    if (!draft || busy) return;
    const height = Number(draft.text.replace(',', '.'));
    if (!draft.text.trim() || !Number.isFinite(height) || height < -50 || height > 2500) return setError('Skriv høyden i meter over havet, for eksempel 1200.');
    setError('');
    const reach = 12 * (s?.res ?? 5);
    setKnown([...known.filter((k) => Math.hypot(k.utm[0] - draft.utm[0], k.utm[1] - draft.utm[1]) > reach), { utm: draft.utm, height }]);
    setDraft(null);
  };

  const finish = async () => {
    if (busy || !found) return;
    setBusy('Lager terrenget');
    try {
      const terrain = await work.current!.ask<Patch>({ type: 'finish', known, options });
      const checked = measured.current && compare(terrain, measured.current);
      const { toPx } = help ?? map;
      const placed =
        help && help.moved > 0
          ? { toPx, ties: map.ties.map((t) => ({ ...t, utm: apply(invert(toPx), t.px) })), ...(await straighten(await readPicture(map.image), toPx, invert(toPx))) }
          : {};
      await put('maps', { ...map, ...placed, known, options, terrain, checked });
      if (checked !== null && checked > interval * 1.5) return onDone(`Terrenget er lagret, men avviker typisk ${Math.round(checked)} m fra målt terreng. Minst én høyde er trolig feil.`);
      onDone(checked === null ? 'Terrenget er lagret og virker uten nett.' : `Terrenget er lagret. Typisk avvik fra målt terreng: ${checked < 10 ? checked.toFixed(1).replace('.', ',') : Math.round(checked)} m.`);
    } catch (e) {
      setError((e as Error).message);
      setBusy('');
    }
  };

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      if (draft) setDraft(null);
      else onClose();
    } else if (e.key.toLowerCase() === 'l' && (found?.share ?? 0) > 0.3) void finish();
    else if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
      const by = ({ ArrowLeft: [-60, 0], ArrowRight: [60, 0], ArrowUp: [0, -60], ArrowDown: [0, 60] } as Record<string, XY>)[e.key];
      if (by) viewer.current?.nudge(...by);
      else if (e.key === '+' || e.key === '-') viewer.current?.nudge(0, 0, e.key === '+' ? 1.3 : 1 / 1.3);
      else if (e.key === 'Enter' && !draft && !(e.target instanceof HTMLButtonElement)) tap(viewer.current!.centre());
      else return;
    } else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, []);

  const share = Math.round((found?.share ?? 0) * 100);
  const wrong = found?.points.some((p) => p.differ > 0 && p.agree === 0) && known.length > 1 && share < 30;
  const at = (k: { utm: XY }): XY => [(k.utm[0] - s!.west) / s!.res, (s!.north - k.utm[1]) / s!.res];
  const place = (k: Known) => {
    const { lat, lon } = fromUtm33(...k.utm);
    return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  };
  const message = error
    ? error
    : busy
      ? busy
      : found && found.metres < 3000
        ? 'Fant nesten ingen høydekurver. Øk følsomheten, eller bruk et skarpere bilde.'
        : astray && known.length === 0
          ? 'Kurvene følger ikke terrenget der kartet ligger. Lukk og velg «Flytt» for å rette plasseringen, eller trykk på en kurve og skriv høyden'
        : known.length === 0
          ? 'Trykk på en tykk høydekurve med tall på, og skriv høyden'
          : known.length === 1
            ? 'Trykk på en kurve til, høyere eller lavere i samme li'
            : wrong
              ? 'Antall kurver mellom punktene stemmer ikke med høydene. Sjekk ekvidistansen, eller velg to punkter nærmere hverandre i samme li.'
              : help && known === help.known
                ? `Fant ${interval} m ekvidistanse og ${known.length} høyder hos Kartverket.${help.moved > 3 ? ` Kartet ble flyttet ${Math.round(help.moved)} m på plass.` : ''} ${share}\u00a0% av kurvene har fått høyde`
              : !measured.current && known.length < ENOUGH
                ? `${share}\u00a0% av kurvene har fått høyde, men få er kontrollert. Bekreft ${ENOUGH - known.length} til for et sikrere terreng`
              : `${share}\u00a0% av kurvene har fått høyde. Lilla kurver mangler. Trykk på en kurve for å rette den`;

  return (
    <section className="editor" role="dialog" aria-label="Terreng av høydekurver">
      <header>
        <button onClick={onClose} aria-label="Avbryt">
          <Icon name="close" />
        </button>
        <h2>Terreng av høydekurver</h2>
      </header>
      <div className="fields">
        <label>
          Ekvidistanse
          <input
            key={interval}
            type="number"
            inputMode="decimal"
            list="intervals"
            min={1}
            max={200}
            step="any"
            defaultValue={interval}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onBlur={(e) => {
              const v = Number(e.target.value);
              if (v >= 1 && v <= 200) setOptions((o) => ({ ...o, interval: v }));
              else e.target.value = String(interval);
            }}
          />
          m
          <datalist id="intervals">
            {INTERVALS.map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
        </label>
        <label>
          Følsomhet
          <input type="range" min={0.1} max={1} step={0.1} value={sensitivity} onChange={(e) => setOptions({ ...options, sensitivity: Number(e.target.value) })} />
        </label>
        <label>
          Trær
          <select value={options.species} onChange={(e) => setOptions({ ...options, species: Number(e.target.value) })}>
            {SPECIES.map(([v, n]) => (
              <option key={v} value={v}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          Trehøyde
          <input type="number" inputMode="numeric" min={0} max={40} value={options.treeHeight} onChange={(e) => setOptions({ ...options, treeHeight: Math.min(40, Math.max(0, Number(e.target.value))) })} />m
        </label>
      </div>
      <div className="split one">
        <div className="pane">
          {canvas && s ? (
            <Viewer
              handle={viewer}
              source={canvas}
              width={canvas.width}
              height={canvas.height}
              marks={[...known.map((k) => ({ at: at(k), text: String(k.height) })), ...(draft ? [{ at: at(draft), text: draft.text || '?', bad: true }] : [])]}
              label={`Kartet med høydekurver. Kjente høyder: ${known.map((k) => `${k.height} ved ${place(k)}`).join('; ') || 'ingen'}`}
              cross
              onTap={tap}
            />
          ) : (
            <p className="wait">{error || busy}</p>
          )}
        </div>
      </div>
      <footer>
        {draft && !busy ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              accept();
            }}
          >
            <label>
              {draft.suggested ? 'Stemmer høyden på den merkede kurven?' : 'Høyde her'}
              <span>
                <input ref={field} autoFocus inputMode="decimal" value={draft.text} aria-label="Meter over havet" onChange={(e) => setDraft({ ...draft, text: e.target.value })} /> moh.
              </span>
            </label>
            <button className="primary">
              {draft.suggested ? 'Stemmer' : 'Bruk'} <kbd className="desk">Enter</kbd>
            </button>
          </form>
        ) : null}
        <p role="status" data-bad={!!error || wrong || (astray && !known.length && !busy)}>
          {message}
        </p>
        <div>
          <button className="quiet" disabled={!known.length || !!busy} onClick={() => (setDraft(null), setKnown(known.slice(0, -1)))}>
            Angre
          </button>
          <button className={draft ? 'quiet' : 'primary'} disabled={!!busy || share < 30} onClick={() => void finish()}>
            Lag terreng <kbd className="desk">L</kbd>
          </button>
        </div>
      </footer>
    </section>
  );
}
