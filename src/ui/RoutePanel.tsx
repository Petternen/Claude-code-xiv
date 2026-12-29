import { useEffect, useMemo, useRef, useState } from 'react';
import { heightAlong, minutesTo, stops } from '../geo/gpx';
import { lengthText, summary, timeText } from '../store/routes';
import type { OnRoute } from './routes';

const [W, H] = [400, 88];
/** On the route, as opposed to looking at it from somewhere else. */
export const NEAR = 100;

/** Places worth stopping at; without heights, evenly spaced ones. */
export const stopsOf = ({ route }: OnRoute): number[] =>
  route.profile ? stops(route.profile) : Array.from({ length: 6 }, (_, i) => (route.length * i) / 5);

/** The stop after or before where you are now. */
export function nextStop(here: OnRoute, by: 1 | -1): number | null {
  if (here.off > NEAR) return 0;
  const list = stopsOf(here);
  const found = by > 0 ? list.find((m) => m > here.metres + 20) : [...list].reverse().find((m) => m < here.metres - 20);
  return found ?? null;
}

interface Props {
  here: OnRoute;
  onGo: (metres: number) => void;
}

export function RoutePanel({ here, onGo }: Props) {
  const { route } = here;
  const { profile } = route;
  const [metres, setMetres] = useState(here.off > NEAR ? 0 : here.metres);
  const waiting = useRef(0);
  useEffect(() => () => clearTimeout(waiting.current), []);
  const list = useMemo(() => stopsOf(here), [here]);
  const shape = useMemo(() => {
    if (!profile) return null;
    const low = Math.min(...profile.heights);
    const span = Math.max(50, Math.max(...profile.heights) - low);
    const y = (h: number) => H - 4 - ((h - low) / span) * (H - 16);
    const line = profile.heights.map((h, i) => `${((i / (profile.heights.length - 1)) * W).toFixed(1)},${y(h).toFixed(1)}`).join('L');
    return { y, line: `M${line}`, area: `M0,${H}L${line}L${W},${H}Z` };
  }, [profile]);

  const move = (m: number) => {
    setMetres(m);
    clearTimeout(waiting.current);
    // Opens the view when the hand has been still for a moment.
    waiting.current = window.setTimeout(() => onGo(m), 700);
  };
  const go = (m: number) => {
    clearTimeout(waiting.current);
    onGo(m);
  };
  const height = profile && heightAlong(profile, metres);
  const x = (metres / Math.max(1, route.length)) * W;
  const [back, on] = [nextStop(here, -1), nextStop(here, 1)];
  return (
    <div className="panel route" role="group" aria-label="Rute">
      <h2>{route.name}</h2>
      <p className="fine">{summary(route)}</p>
      <div className="profile">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          {shape && <path d={shape.area} className="area" />}
          {shape && <path d={shape.line} className="line" />}
          <path d={`M${x},0V${H}`} className="at" />
        </svg>
        {list.map((m) => (
          <button
            key={m}
            style={{ left: `${(m / route.length) * 100}%`, top: `${((shape && profile ? shape.y(heightAlong(profile, m)) : H / 2) / H) * 100}%` }}
            data-on={here.off <= NEAR && Math.abs(m - here.metres) < 20}
            aria-label={`Se utsikten etter ${lengthText(m)}`}
            onClick={() => go(m)}
          />
        ))}
      </div>
      <input
        type="range"
        autoFocus
        min={0}
        max={Math.round(route.length)}
        step={Math.max(10, Math.round(route.length / 400))}
        value={Math.round(metres)}
        aria-label="Sted langs ruten"
        aria-valuetext={lengthText(metres)}
        onChange={(e) => move(Number(e.target.value))}
      />
      <p>
        <strong>{lengthText(metres)}</strong> fra start
        {height !== null && `, ${Math.round(height)} moh.`}
        {profile && metres > 0 && `, etter ca. ${timeText(minutesTo(profile, metres))}`}
      </p>
      <div className="presets">
        <button className="quiet" disabled={back === null} onClick={() => back !== null && go(back)}>
          Forrige stopp <kbd className="desk">B</kbd>
        </button>
        <button className="quiet" disabled={on === null} onClick={() => on !== null && go(on)}>
          {here.off > NEAR ? 'Gå til start' : 'Neste stopp'} <kbd className="desk">F</kbd>
        </button>
      </div>
    </div>
  );
}
