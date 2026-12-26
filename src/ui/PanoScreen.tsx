import { useCallback, useEffect, useRef, useState } from 'react';
import type { Engine, Status } from '../render/engine';
import type { Style } from '../render/panorama';
import { tagAs360 } from '../view/exif360';
import type { ModelView } from '../view/ModelView';
import { PanoView } from '../view/PanoView';
import { Compass } from './Compass';
import { Icon } from './icons';
import { toHash, type View } from './link';

const HEIGHTS = [1.7, 5, 10, 25, 50, 100, 250, 500];
const CREDIT = '©Kartverket · Laget med Utsikt';
const format = (h: number) => `${String(h).replace('.', ',')} m`;

interface Props {
  engine: Engine;
  view: View;
  onClose: () => void;
  onRetry: () => void;
}

export function PanoScreen({ engine, view, onClose, onRetry }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const modelCanvas = useRef<HTMLCanvasElement>(null);
  const pano = useRef<PanoView | null>(null);
  const model = useRef<ModelView | null>(null);
  const compass = useRef<(az: number, fov: number) => void>(() => {});
  const [status, setStatus] = useState<Status>({ phase: 'loading', progress: 0, ground: null });
  const [error, setError] = useState('');
  const [style, setStyle] = useState<Style>(view.style);
  const [height, setHeight] = useState(view.eyeHeight);
  const [motion, setMotion] = useState(false);
  const [showModel, setShowModel] = useState(false);
  const [panel, setPanel] = useState<'height' | 'share' | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const say = useCallback((s: string) => {
    setNotice(s);
    setTimeout(() => setNotice((n) => (n === s ? '' : n)), 4500);
  }, []);

  const current = useRef({ height, style });
  current.current = { height, style };
  const hash = useCallback(
    () => toHash({ at: view.at, eyeHeight: current.current.height, look: pano.current?.look ?? view.look, style: current.current.style }),
    [view],
  );

  useEffect(() => {
    let p: PanoView;
    try {
      p = new PanoView(canvas.current!);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    pano.current = p;
    p.look = { ...view.look };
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
    engine.onStatus = setStatus;
    engine.onError = (e) => setError(e.message);
    engine.attach(p, current.current.height, current.current.style);
    return () => {
      clearTimeout(timer);
      engine.onStatus = () => {};
      engine.onError = () => {};
      engine.detach();
      p.dispose();
      pano.current = null;
    };
  }, [engine, view, hash, say]);

  useEffect(() => {
    const t = setTimeout(() => void engine.change(height, style), 120);
    pano.current?.paint();
    return () => clearTimeout(t);
  }, [engine, height, style]);

  useEffect(() => {
    if (status.warning) say(status.warning);
  }, [status.warning, say]);

  const usable = status.phase !== 'loading';
  useEffect(() => {
    if (!showModel || !usable) return;
    let gone = false;
    void (async () => {
      try {
        const [{ ModelView: View3D }, m] = await Promise.all([import('../view/ModelView'), engine.model(style)]);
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
  }, [showModel, usable, status.phase === 'ready', style, engine, say]);
  useEffect(() => {
    if (showModel) return;
    model.current?.dispose();
    model.current = null;
  }, [showModel]);
  useEffect(
    () => () => {
      model.current?.dispose();
      model.current = null;
    },
    [],
  );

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
      const c = pano.current!.snapshot(what, CREDIT);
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
      k: () => setStyle((s) => (s === 'map' ? 'natural' : 'map')),
      m: () => setShowModel((s) => !s),
      e: () => setPanel((v) => (v === 'share' ? null : 'share')),
      Escape: () => (panel ? setPanel(null) : showModel ? setShowModel(false) : onClose()),
    };
    const run = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (!run || (e.target instanceof HTMLInputElement && e.key.startsWith('Arrow'))) return;
    e.preventDefault();
    run();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, []);

  const working = !error && status.phase !== 'ready';
  const label =
    status.phase === 'loading' ? 'Henter terrenget' : status.phase === 'preview' ? 'Tegner utsikten' : 'Gjør bildet skarpere';

  return (
    <main className="pano-screen">
      <canvas ref={canvas} className="pano" aria-label="Utsikt i 360 grader. Dra for å se rundt." hidden={showModel} />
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
            </>
          )}
        </div>
      </header>

      {working && (
        <div className="progress" data-big={status.phase === 'loading'} role="status">
          <span>{label}</span>
          <i style={status.phase === 'loading' ? undefined : { width: `${status.progress * 100}%` }} data-wait={status.phase === 'loading'} />
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          <p>{error}</p>
          <button className="primary" onClick={onRetry}>
            Prøv igjen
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
        </div>
      )}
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
          <button aria-pressed={style === 'map'} onClick={() => setStyle(style === 'map' ? 'natural' : 'map')}>
            <Icon name="map" />
            Kart
          </button>
          <button aria-pressed={showModel} onClick={() => setShowModel(!showModel)}>
            <Icon name="model" />
            Modell
          </button>
          <button aria-expanded={panel === 'height'} onClick={() => setPanel(panel === 'height' ? null : 'height')}>
            <Icon name="height" />
            Høyde
          </button>
          <button aria-expanded={panel === 'share'} disabled={busy} onClick={() => setPanel(panel === 'share' ? null : 'share')}>
            <Icon name="share" />
            Del
          </button>
        </nav>
        <small>©Kartverket. Terrengmodell, viser ikke skredfare eller føre.</small>
      </footer>
      <div role="status" className="toast" data-show={!!notice}>
        {notice}
      </div>
    </main>
  );
}
