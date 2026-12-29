import { useMemo } from 'react';
import type { LatLon } from '../geo/projection';
import { clock, DISC, momentOf, sunAt, sunHours, utcOf, type Moment } from '../geo/sun';

/** Shorter breaks are trees and small bumps, not worth a line of their own. */
const BREAK = 10;
const DAY = 1440;

export interface SunDay {
  /** Stretches with sun at the point, and the same for a level horizon. */
  here: [number, number][];
  open: [number, number][];
  highest: number;
}

export function sunDay(day: string, at: LatLon, horizon: Float32Array | null): SunDay {
  const joined: [number, number][] = [];
  for (const h of sunHours(day, at, horizon)) {
    const last = joined[joined.length - 1];
    if (last && h[0] - last[1] < BREAK) last[1] = h[1];
    else joined.push([...h]);
  }
  let [highest, top] = [720, -90];
  for (let m = 600; m < 900; m++) {
    const { el } = sunAt(utcOf({ day, minutes: m }), at);
    if (el > top) [highest, top] = [m, el];
  }
  return { here: joined, open: sunHours(day, at, null), highest };
}

/** Now if the sun shines here, otherwise the middle of today's longest sunny stretch, or noon. */
export function firstMoment(at: LatLon, horizon: Float32Array | null): Moment {
  const now = momentOf(Date.now());
  const { here, highest } = sunDay(now.day, at, horizon);
  if (here.some(([a, b]) => now.minutes >= a && now.minutes < b)) return now;
  const longest = [...here].sort((a, b) => b[1] - b[0] - (a[1] - a[0]))[0];
  if (!longest || (highest >= longest[0] && highest < longest[1])) return { day: now.day, minutes: highest };
  return { day: now.day, minutes: Math.floor((longest[0] + longest[1]) / 2) };
}

/** Moves the clock, over midnight when needed. */
export const shift = (m: Moment, minutes: number): Moment => momentOf(utcOf(m) + minutes * 60e3);
export const shiftDay = (m: Moment, days: number): Moment => ({
  day: new Date(Date.parse(`${m.day}T12:00:00Z`) + days * 864e5).toISOString().slice(0, 10),
  minutes: m.minutes,
});

export const dateText = (m: Moment) => new Date(`${m.day}T12:00:00Z`).toLocaleDateString('nb', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

function describe({ here, open }: SunDay): string {
  if (!open.length) return 'Mørketid. Sola er under horisonten hele døgnet.';
  if (!here.length) return 'Sola når ikke over terreng og trær her denne dagen.';
  const total = here.reduce((s, [a, b]) => s + b - a, 0);
  if (total >= DAY - 1) return 'Midnattssol. Sol her hele døgnet.';
  const long = `${Math.floor(total / 60)} t ${total % 60} min`;
  if (here.length > 3) return `Sol her i ${long} mellom ${clock(here[0][0])} og ${clock(here[here.length - 1][1])}, med skygge innimellom`;
  return `Sol her ${here.map(([a, b]) => `${clock(a)}–${clock(b)}`).join(' og ')} (${long})`;
}

interface Props {
  at: LatLon;
  moment: Moment | null;
  horizon: Float32Array | null;
  onChange: (m: Moment | null) => void;
}

export function SunPanel({ at, moment, horizon, onChange }: Props) {
  const day = moment?.day ?? momentOf(Date.now()).day;
  const sun = useMemo(() => sunDay(day, at, horizon), [day, at, horizon]);
  const minutes = moment?.minutes ?? sun.highest;
  const now = sunAt(utcOf({ day, minutes }), at);
  const bar = (list: [number, number][], colour: string) =>
    list.map(([a, b]) => <i key={`${colour}${a}`} style={{ left: `${(a / DAY) * 100}%`, width: `${((b - a) / DAY) * 100}%`, background: colour }} />);
  const first = sun.here[0]?.[0];
  const last = sun.here[sun.here.length - 1]?.[1];
  const presets: [string, Moment | null | undefined][] = [
    ['Nå', momentOf(Date.now())],
    ['Første sol', first === undefined ? undefined : { day, minutes: Math.min(first + 2, DAY - 1) }],
    ['Høyest', { day, minutes: sun.highest }],
    ['Siste sol', last === undefined ? undefined : { day, minutes: Math.max(0, last - 3) }],
    ['Fast lys', null],
  ];
  return (
    <div className="panel sun" role="group" aria-label="Sol og skygge">
      <div className="when">
        <button className="quiet" aria-label="Dagen før" onClick={() => onChange(shiftDay({ day, minutes }, -1))}>
          ‹
        </button>
        <input
          type="date"
          value={day}
          min="1950-01-01"
          max="2100-12-31"
          required
          aria-label="Dato"
          onChange={(e) => e.target.validity.valid && e.target.value && onChange({ day: e.target.value, minutes })}
        />
        <button className="quiet" aria-label="Dagen etter" onClick={() => onChange(shiftDay({ day, minutes }, 1))}>
          ›
        </button>
        <output>{moment ? clock(minutes) : 'Fast lys'}</output>
      </div>
      <input
        type="range"
        autoFocus
        min={0}
        max={DAY - 1}
        step={1}
        value={minutes}
        aria-label="Klokkeslett"
        aria-valuetext={clock(minutes)}
        onKeyDown={(e) => {
          const by = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageDown: -60, PageUp: 60 }[e.key];
          if (!by) return;
          e.preventDefault();
          onChange({ day, minutes: Math.min(DAY - 1, Math.max(0, minutes + by)) });
        }}
        onChange={(e) => onChange({ day, minutes: Number(e.target.value) })}
      />
      <div className="daylight" aria-hidden="true">
        {bar(sun.open, '#b9b8a6')}
        {horizon && bar(sun.here, '#f2b01e')}
      </div>
      <div className="ticks" aria-hidden="true">
        {[0, 6, 12, 18, 24].map((h) => (
          <span key={h}>{h}</span>
        ))}
      </div>
      <p>{horizon ? describe(sun) : 'Finner ut når sola når over terrenget'}</p>
      <p className="fine">
        {now.el + DISC > 0 ? `Sola står ${Math.max(0, Math.round(now.el))}° over horisonten` : `Sola står ${Math.round(-now.el)}° under horisonten`}. Norsk tid, klar himmel.
      </p>
      <div className="presets">
        {presets.map(([name, m]) => (
          <button key={name} className="quiet" disabled={m === undefined} aria-pressed={m === null ? !moment : !!m && moment?.day === m.day && moment.minutes === m.minutes} onClick={() => onChange(m ?? null)}>
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}
