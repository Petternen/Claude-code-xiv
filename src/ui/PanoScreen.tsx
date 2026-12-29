import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { minutesTo } from '../geo/gpx';
import { clock, DISC, horizonAt, sunAt, utcOf, type Moment } from '../geo/sun';
import type { Engine, Status } from '../render/engine';
import type { Style } from '../render/panorama';
import type { StoredRoute } from '../store/db';
import { tagAs360 } from '../view/exif360';
import type { ModelView } from '../view/ModelView';
import { PanoView } from '../view/PanoView';
import type { Layers } from '../view/overlay';
import { Compass } from './Compass';
import { Icon } from './icons';
import { saveView, toHash, type View } from './link';
import { NEAR, nextStop, RoutePanel } from './RoutePanel';
import { locateOn, stand } from './routes';
import { dateText, firstMoment, shift, shiftDay, SunPanel } from './SunPanel';
import { TreePanel } from './TreePanel';
import { useNotice } from './useNotice';

const HEIGHTS = [1.7, 5, 10, 25, 50, 100, 250, 500];
const CREDIT = '©Kartverket, NIBIO · Laget med Utsikt';
const STYLES: [Style, string][] = [
  ['natural', 'Naturtro'],
  ['digital', 'Digital'],
  ['map', 'Kart'],
];
const TOGGLES: [keyof Layers, string][] = [
  ['peaks', 'Fjelltopper'],
  ['water', 'Vann og breer'],
  ['towns', 'Byer og tettsteder'],
  ['huts', 'Turisthytter'],
  ['north', 'Nord'],
  ['trees', 'Trær'],
  ['treeHeights', 'Farge etter trehøyde'],
  ['sunPath', 'Solbane og klokkeslett'],
  ['route', 'Rute'],
];
const decimal = (h: number) => String(h).replace('.', ',');
const format = (h: number) => `${decimal(h)} m`;

type Panel = 'height' | 'share' | 'show' | 'trees' | 'sun' | 'route';

interface Props {
  engine: Engine;
  view: View;
  routes: StoredRoute[];
  /** Opens another viewpoint in place of this one. */
  onMove: (v: View) => void;
  onClose: () => void;
  onRetry: () => void;
}

export function PanoScreen({ engine, view, routes, onMove, onClose, onRetry }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const modelCanvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const pano = useRef<PanoView | null>(null);
  const model = useRef<ModelView | null>(null);
  const compass = useRef<(az: number, fov: number) => void>(() => {});
  const [status, setStatus] = useState<Status>({ phase: 'loading', progress: 0, ground: null });
  const [error, setError] = useState('');
  const [style, setStyle] = useState<Style>(view.style);
  const [layers, setLayers] = useState<Layers>(view.layers);
  const [height, setHeight] = useState(view.eyeHeight);
  const [motion, setMotion] = useState(false);
  const [showModel, setShowModel] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(view.route?.panel ? 'route' : null);
  const [moment, setMoment] = useState<Moment | null>(view.moment ?? null);
  const [notice, say] = useNotice(4500);
  const [busy, setBusy] = useState(false);

  const horizon = status.horizon ?? null;
  const shownRoutes = useMemo(() => routes.filter((r) => r.visible), [routes]);
  const here = useMemo(() => locateOn(shownRoutes, view.at, view.route), [shownRoutes, view]);

  const flip = (p: Panel) => {
    // Choosing the sun means wanting to see it, so it starts at once.
    if (p === 'sun' && panel !== 'sun' && !moment) setMoment(firstMoment(view.at, horizon));
    setPanel((open) => (open === p ? null : p));
  };
  const turnClock = (f: (m: Moment) => Moment) => setMoment((m) => (m ? f(m) : firstMoment(view.at, horizon)));

  const current = useRef({ height, style, layers, moment });
  current.current = { height, style, layers, moment };
  const options = () => {
    const { height: eyeHeight, style: st, layers: l, moment: m } = current.current;
    return { eyeHeight, style: st, trees: l.trees, treeHeights: l.trees && l.treeHeights, sun: m && sunAt(utcOf(m), view.at) };
  };
  const toggle = (key: keyof Layers) =>
    setLayers((l) => {
      const next = { ...l, [key]: !l[key] };
      // Colouring trees by height is meaningless without trees.
      if (key === 'treeHeights' && next.treeHeights) next.trees = true;
      return next;
    });
  const hash = useCallback(
    () => toHash({ at: view.at, eyeHeight: current.current.height, look: pano.current?.look ?? view.look, style: current.current.style, layers: current.current.layers, moment: current.current.moment ?? undefined }),
    [view],
  );

  useEffect(() => {
    let p: PanoView;
    try {
      p = new PanoView(canvas.current!, overlay.current!);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    pano.current = p;
    p.look = { ...view.look };
    p.layers = current.current.layers;
    p.undecided = !!view.fresh;
    let timer = 0;
    p.onLook = (l) => {
      // Zoomed out in portrait, the horizontal field is what the compass strip covers.
      const { clientWidth: w, clientHeight: h } = canvas.current!;
      const across = 2 * Math.atan((Math.tan((l.fov * Math.PI) / 360) * w) / Math.max(w, h)) * (180 / Math.PI);
      compass.current(l.az, across);
      clearTimeout(timer);
      // Keeps the address shareable; throttled because browsers limit history updates.
      timer = window.setTimeout(() => history.replaceState(null, '', hash()), 400);
    };
    p.onMotionLost = () => {
      setMotion(false);
      say('Fikk ingen signaler fra bevegelsessensoren.');
    };
    setError('');
    engine.onStatus = (s) => {
      setStatus(s);
      if (s.offer) setPanel(null);
    };
    engine.onError = (e) => {
      setPanel(null);
      setError(e.message);
    };
    engine.onLabels = (l) => {
      p.labels = l;
      p.paint();
    };
    engine.onTrails = (t) => {
      p.trails = t;
      p.paint();
    };
    p.sun = options().sun;
    engine.attach(p, options());
    return () => {
      clearTimeout(timer);
      engine.onStatus = () => {};
      engine.onError = () => {};
      engine.onLabels = () => {};
      engine.onTrails = () => {};
      engine.detach();
      p.dispose();
      pano.current = null;
    };
  }, [engine, view, hash, say]);

  useEffect(() => {
    const t = setTimeout(() => engine.change(options()), 120);
    if (pano.current) {
      pano.current.layers = layers;
      pano.current.sun = options().sun;
      pano.current.paint();
    }
    return () => clearTimeout(t);
  }, [engine, height, style, layers, moment]);
  useEffect(() => {
    const p = pano.current;
    if (!p) return;
    p.sunPath = null;
    if (moment) {
      const points = Array.from({ length: 145 }, (_, i) => {
        const minutes = i * 10;
        const s = sunAt(utcOf({ day: moment.day, minutes }), view.at);
        return { ...s, minutes, seen: s.el + DISC >= Math.max(0, horizonAt(horizon, s.az)) };
      });
      p.sunPath = { points, now: sunAt(utcOf(moment), view.at) };
    }
    p.paint();
  }, [moment, horizon, view]);
  useEffect(() => {
    engine.setRoutes(layers.route ? shownRoutes.map((r) => r.points.map((q) => [q.lat, q.lon, q.gap ? 1 : 0])) : []);
  }, [engine, shownRoutes, layers.route]);

  /** Walks to another place on the route. The clock, when in use, moves along with you. */
  const walkTo = (metres: number | null) => {
    if (!here || metres === null) return;
    const { at, az } = stand(here, metres);
    const { profile } = here.route;
    const later = profile && here.off <= NEAR ? Math.round(minutesTo(profile, metres) - minutesTo(profile, here.metres)) : 0;
    onMove({
      at,
      eyeHeight: height,
      look: { ...(pano.current?.look ?? view.look), ...(az !== null && { az, el: -5 }) },
      style,
      layers,
      moment: moment ? shift(moment, later) : undefined,
      fresh: az === null,
      route: { id: here.route.id, metres, panel: panel === 'route' },
    });
  };
  const first = useRef(true);
  useEffect(() => {
    // A link from a friend should not overwrite your own choices until you change something.
    if (first.current) first.current = false;
    else saveView(style, layers);
  }, [style, layers]);

  useEffect(() => {
    if (status.warning) say(status.warning);
  }, [status.warning, say]);

  const usable = status.phase !== 'loading';
  useEffect(() => {
    if (!showModel || !usable) return;
    let gone = false;
    void (async () => {
      try {
        const [{ ModelView: View3D }, m] = await Promise.all([import('../view/ModelView'), engine.model()]);
        if (gone) return;
        model.current ??= new View3D(modelCanvas.current!);
        model.current.show(m.level, m.rgba, m.size);
      } catch (e) {
        if (!gone && (e as Error).name !== 'AbortError') say('Modellen kunne ikke lages. Prøv igjen.');
      }
    })();
    return () => {
      gone = true;
    };
  }, [showModel, usable, status.phase === 'ready', style, layers.treeHeights, layers.trees, moment, engine, say]);
  useEffect(() => {
    if (!showModel) return;
    return () => {
      model.current?.dispose();
      model.current = null;
      // The compass is mounted afresh and only learns the direction from the next frame.
      pano.current?.paint();
    };
  }, [showModel]);

  const toggleMotion = async () => {
    const p = pano.current;
    if (!p) return;
    if (p.moving) {
      p.stopMotion();
      setMotion(false);
      return;
    }
    try {
      await p.startMotion();
      setMotion(true);
      say('Beveg mobilen for å se rundt. Dra sidelengs hvis retningen er feil.');
    } catch (e) {
      say((e as Error).message);
    }
  };

  const share = async (what: 'equirect' | 'view' | 'link') => {
    setPanel(null);
    // Printed maps are usually protected by copyright, so pictures with them on stay on the device.
    if (what !== 'link' && style === 'map' && status.draped) return say('Kartbildet ditt kan ha opphavsrett. Velg «Naturtro», eller skjul kartbildet, før du deler.');
    // On a computer, copying and downloading are quicker than the system's share dialog.
    const touch = matchMedia('(pointer: coarse)').matches;
    try {
      if (what === 'link') {
        const url = location.href.split('#')[0] + hash();
        if (touch && navigator.share) await navigator.share({ title: 'Utsikt', url });
        else {
          await navigator.clipboard.writeText(url);
          say('Lenken er kopiert.');
        }
        return;
      }
      setBusy(true);
      const credit = status.source?.kind === 'map' ? 'Terreng beregnet av høydekurver · Laget med Utsikt' : CREDIT;
      const c = pano.current!.snapshot(what, moment ? `${dateText(moment)} kl. ${clock(moment.minutes)} · ${credit}` : credit);
      const blob = await new Promise<Blob>((ok, no) =>
        c.toBlob((b) => (b ? ok(b) : no(new Error('Bildet kunne ikke lages.'))), 'image/jpeg', 0.92),
      );
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const file = new File([what === 'equirect' ? tagAs360(bytes, c.width, c.height) : bytes], what === 'equirect' ? 'utsikt-360.jpg' : 'utsikt.jpg', {
        type: 'image/jpeg',
      });
      if (touch && navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file] });
          return;
        } catch (e) {
          if ((e as Error).name === 'AbortError') return;
        }
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      say('Bildet er lastet ned.');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') say((e as Error).message || 'Deling mislyktes.');
    } finally {
      setBusy(false);
    }
  };

  const stepHeight = (d: number) =>
    setHeight((h) => {
      const i = HEIGHTS.findIndex((v) => v >= h);
      return HEIGHTS[Math.min(HEIGHTS.length - 1, Math.max(0, (i < 0 ? HEIGHTS.length - 1 : i) + d))];
    });

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const p = pano.current;
    const step = (p?.look.fov ?? 75) * (e.shiftKey ? 0.2 : 0.06);
    const actions: Record<string, () => void> = {
      ArrowLeft: () => (model.current ? model.current.nudge(-0.08, 0, 1) : p?.turn(-step, 0)),
      ArrowRight: () => (model.current ? model.current.nudge(0.08, 0, 1) : p?.turn(step, 0)),
      ArrowUp: () => (model.current ? model.current.nudge(0, -0.05, 1) : p?.turn(0, step)),
      ArrowDown: () => (model.current ? model.current.nudge(0, 0.05, 1) : p?.turn(0, -step)),
      '+': () => (model.current ? model.current.nudge(0, 0, 0.88) : p?.zoom(0.88)),
      '-': () => (model.current ? model.current.nudge(0, 0, 1.14) : p?.zoom(1.14)),
      PageUp: () => stepHeight(1),
      PageDown: () => stepHeight(-1),
      n: () => p?.set({ az: 0, el: -2 }),
      g: () => setStyle((s) => STYLES[(STYLES.findIndex(([v]) => v === s) + 1) % STYLES.length][0]),
      k: () => setStyle((s) => (s === 'map' ? 'natural' : 'map')),
      v: () => flip('show'),
      t: () => flip('trees'),
      h: () => flip('height'),
      m: () => setShowModel((s) => !s),
      e: () => flip('share'),
      s: () => flip('sun'),
      ',': () => turnClock((m) => shift(m, -15)),
      '.': () => turnClock((m) => shift(m, 15)),
      ';': () => turnClock((m) => shiftDay(m, -1)),
      ':': () => turnClock((m) => shiftDay(m, 1)),
      r: () => (here ? flip('route') : say('Legg til en GPX-fil under «Mine kart» først.')),
      f: () => here && walkTo(nextStop(here, 1)),
      b: () => here && walkTo(nextStop(here, -1)),
      Escape: () => (panel ? setPanel(null) : showModel ? setShowModel(false) : onClose()),
    };
    TOGGLES.forEach(([key], i) => (actions[String(i + 1)] = () => toggle(key)));
    const run = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    // Arrow keys and letters belong to a slider or list that has focus.
    const field = e.target instanceof HTMLSelectElement || (e.target instanceof HTMLInputElement && (/^(Arrow|Page)/.test(e.key) || e.target.type === 'date'));
    if (!run || (field && e.key !== 'Escape')) return;
    e.preventDefault();
    run();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, []);

  const working = !error && !status.offer && status.phase !== 'ready';
  const label =
    status.phase === 'loading' ? 'Henter terrenget' : status.phase === 'preview' ? 'Tegner utsikten' : 'Gjør bildet skarpere';

  return (
    <main className="pano-screen">
      <canvas ref={canvas} className="pano" aria-label="Utsikt i 360 grader. Dra for å se rundt." hidden={showModel} />
      <canvas ref={overlay} className="overlay" aria-hidden="true" hidden={showModel} />
      {showModel && <canvas ref={modelCanvas} className="pano" aria-label="Terrengmodell. Dra for å rotere." />}
      <header>
        <button className="round" onClick={onClose} aria-label="Tilbake til kartet">
          <Icon name="back" />
        </button>
        {!showModel && <Compass draw={compass} onNorth={() => pano.current?.set({ az: 0 })} />}
        <div className="altitude">
          {status.ground !== null && (
            <>
              <strong>{Math.round(status.ground)}</strong> moh.
              {moment && <time>kl. {clock(moment.minutes)}</time>}
            </>
          )}
        </div>
      </header>

      {working && (
        <div className="progress" data-big={status.phase === 'loading'} role="status">
          <span>{label}</span>
          <i style={status.phase === 'loading' ? undefined : { transform: `scaleX(${status.progress})` }} data-wait={status.phase === 'loading'} />
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          <p>{error}</p>
          <button autoFocus className="primary" onClick={onRetry}>
            Prøv igjen
          </button>
        </div>
      )}

      {status.offer && !error && (
        <div className="error" role="alertdialog" aria-label="Lag terreng av kartet ditt">
          <p>
            Får ikke kontakt med karttjenesten. Skal terrenget lages av høydekurvene på «{status.offer.name}»?
            <small>
              {status.offer.error !== null && `Typisk avvik er ${Math.max(1, Math.round(status.offer.error))} m. `}
              Utsikten slutter ved kartkanten.
            </small>
          </p>
          <button autoFocus className="primary" onClick={() => engine.accept()}>
            Lag terreng
          </button>
          <button className="quiet" onClick={onClose}>
            Tilbake
          </button>
        </div>
      )}

      {panel === 'height' && (
        <div className="panel" role="group" aria-label="Høyde over bakken">
          <label htmlFor="height">
            Høyde over bakken <strong>{format(height)}</strong>
          </label>
          <input
            id="height"
            type="range"
            min={0}
            max={HEIGHTS.length - 1}
            value={Math.max(0, HEIGHTS.findIndex((v) => v >= height))}
            onChange={(e) => setHeight(HEIGHTS[Number(e.target.value)])}
            aria-valuetext={format(height)}
          />
          <div className="ticks" aria-hidden="true">
            {HEIGHTS.map((h) => (
              <span key={h} data-on={h === height}>
                {decimal(h)}
              </span>
            ))}
          </div>
        </div>
      )}
      {panel === 'show' && (
        <div className="panel show" role="group" aria-label="Vis i bildet">
          <h2>
            Grafikk <kbd className="desk">G</kbd>
          </h2>
          <div className="segments">
            {STYLES.map(([value, name]) => (
              <button key={value} autoFocus={value === style} aria-pressed={value === style} onClick={() => setStyle(value)}>
                {name}
              </button>
            ))}
          </div>
          <h2>Vis i bildet</h2>
          <div className="toggles">
            {TOGGLES.map(([key, name], i) => (
              <button key={key} aria-pressed={layers[key] && (key !== 'treeHeights' || layers.trees)} onClick={() => toggle(key)}>
                <span>{name}</span>
                <kbd className="desk">{i + 1}</kbd>
                <i>
                  <Icon name="check" />
                </i>
              </button>
            ))}
          </div>
        </div>
      )}
      {panel === 'sun' && <SunPanel at={view.at} moment={moment} horizon={horizon} onChange={setMoment} />}
      {panel === 'route' && here && <RoutePanel here={here} onGo={walkTo} />}
      {panel === 'trees' && <TreePanel engine={engine} at={view.at} ready={status.phase === 'ready'} measured={!status.source} onClose={() => setPanel(null)} />}
      {panel === 'share' && (
        <div className="panel menu" role="group" aria-label="Del">
          <button autoFocus disabled={!usable} onClick={() => share('equirect')}>
            360°-bilde <span>Kan dras rundt i Google Foto og Facebook</span>
          </button>
          <button disabled={!usable || showModel} onClick={() => share('view')}>
            Bilde av det du ser <span>Vanlig bilde</span>
          </button>
          <button onClick={() => share('link')}>
            Lenke <span>Åpner samme utsikt</span>
          </button>
        </div>
      )}

      <footer>
        <nav aria-label="Visning">
          <button className="touch" aria-pressed={motion} disabled={showModel} onClick={toggleMotion}>
            <Icon name="motion" />
            Beveg
          </button>
          <button aria-expanded={panel === 'show'} onClick={() => flip('show')}>
            <Icon name="layers" />
            Vis
          </button>
          <button aria-expanded={panel === 'sun'} data-on={!!moment} onClick={() => flip('sun')}>
            <Icon name="sun" />
            Sol
          </button>
          {here && (
            <button aria-expanded={panel === 'route'} onClick={() => flip('route')}>
              <Icon name="route" />
              Rute
            </button>
          )}
          <button aria-expanded={panel === 'trees'} onClick={() => flip('trees')}>
            <Icon name="tree" />
            Trær
          </button>
          <button aria-pressed={showModel} onClick={() => setShowModel(!showModel)}>
            <Icon name="model" />
            Modell
          </button>
          <button aria-expanded={panel === 'height'} onClick={() => flip('height')}>
            <Icon name="height" />
            Høyde
          </button>
          <button aria-expanded={panel === 'share'} disabled={busy} onClick={() => flip('share')}>
            <Icon name="share" />
            Del
          </button>
        </nav>
        <small>
          {status.source?.kind === 'map' ? `Beregnet av høydekurver på «${status.source.name}». ` : status.source ? 'Uten nett, 10 m terreng. ©Kartverket, NIBIO. ' : '©Kartverket, NIBIO. '}
          Modell, viser ikke skredfare eller føre
        </small>
      </footer>
      <div role="status" className="toast" data-show={!!notice}>
        {notice}
      </div>
    </main>
  );
}
