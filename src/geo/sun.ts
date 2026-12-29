/** Where the sun stands, in Norwegian local time, and the light it gives. */
import type { LatLon } from './projection';

const RAD = Math.PI / 180;
const HOUR = 3600e3;

/** A moment on the clock in Norway: the day as YYYY-MM-DD and minutes after midnight. */
export interface Moment {
  day: string;
  minutes: number;
}

export interface SunPosition {
  /** Degrees clockwise from true north. */
  az: number;
  /** Degrees above the level horizon, lifted by the atmosphere as the eye sees it. */
  el: number;
}

const parts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Oslo',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** The clock in Norway, whatever time zone the device is set to. */
export function momentOf(utc: number): Moment {
  const p = Object.fromEntries(parts.formatToParts(utc).map((v) => [v.type, v.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

const offsets = new Map<number, number>();
/** Hours ahead of UTC, looked up once per hour because the calendar functions are slow. */
function offset(utc: number): number {
  const hour = Math.floor(utc / HOUR);
  let o = offsets.get(hour);
  if (o === undefined) {
    const m = momentOf(hour * HOUR);
    o = Math.round((Date.parse(`${m.day}T00:00:00Z`) + m.minutes * 60e3 - hour * HOUR) / HOUR);
    offsets.set(hour, o);
  }
  return o;
}

export function utcOf({ day, minutes }: Moment): number {
  const wall = Date.parse(`${day}T00:00:00Z`) + minutes * 60e3;
  // The summer-time hour that does not exist becomes the one after it.
  const first = wall - offset(wall - HOUR) * HOUR;
  return wall - offset(first) * HOUR;
}

/** Meeus' low-precision formulas, good to about 0.01° in our century. */
export function sunAt(utc: number, { lat, lon }: LatLon): SunPosition {
  const t = (utc / 86400e3 + 2440587.5 - 2451545) / 36525;
  const mean = 280.46646 + t * (36000.76983 + t * 0.0003032);
  const m = (357.52911 + t * (35999.05029 - 0.0001537 * t)) * RAD;
  const centre = Math.sin(m) * (1.914602 - t * 0.004817) + Math.sin(2 * m) * (0.019993 - 0.000101 * t) + Math.sin(3 * m) * 0.000289;
  const node = (125.04 - 1934.136 * t) * RAD;
  const along = (mean + centre - 0.00569 - 0.00478 * Math.sin(node)) * RAD;
  const tilt = (23.4392911 - 0.0130042 * t + 0.00256 * Math.cos(node)) * RAD;
  const right = Math.atan2(Math.cos(tilt) * Math.sin(along), Math.cos(along));
  const dec = Math.asin(Math.sin(tilt) * Math.sin(along));
  const sidereal = 280.46061837 + 360.98564736629 * (utc / 86400e3 + 2440587.5 - 2451545);
  const hour = (sidereal + lon) * RAD - right;
  const la = lat * RAD;
  const true_ = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(hour)) / RAD;
  const az = Math.atan2(-Math.cos(dec) * Math.sin(hour), Math.sin(dec) * Math.cos(la) - Math.cos(dec) * Math.sin(la) * Math.cos(hour)) / RAD;
  // Sæmundsson's refraction formula; meaningless below the horizon, so there it fades away.
  const h = Math.max(-1, true_);
  const lift = Math.max(0, 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * RAD) / 60) * Math.min(1, Math.max(0, (true_ + 3) / 2));
  return { az: (az + 360) % 360, el: true_ + lift };
}

/** Half the width of the sun's disc. */
export const DISC = 0.267;

/** Apparent horizon as evenly spaced samples from north; without one the horizon is level. */
export function horizonAt(horizon: Float32Array | null, az: number): number {
  if (!horizon) return 0;
  const n = horizon.length;
  const f = (az / 360) * n - 0.5;
  const i = Math.floor(f);
  return horizon[(i + n) % n] + (horizon[(i + 1 + n) % n] - horizon[(i + n) % n]) * (f - i);
}

/** The minutes of the day when any part of the sun is above the horizon, as [from, to) stretches. */
export function sunHours(day: string, at: LatLon, horizon: Float32Array | null): [number, number][] {
  const out: [number, number][] = [];
  for (let m = 0; m < 1440; m++) {
    const s = sunAt(utcOf({ day, minutes: m }), at);
    if (s.el + DISC < horizonAt(horizon, s.az)) continue;
    const last = out[out.length - 1];
    if (last?.[1] === m) last[1] = m + 1;
    else out.push([m, m + 1]);
  }
  return out;
}

export const clock = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(Math.floor(minutes % 60)).padStart(2, '0')}`;

export type RGB = [number, number, number];
export interface Light {
  /** Multiplies light from the sky, and from the sun itself. */
  sky: RGB;
  sun: RGB;
  /** Colours of the air at the horizon and of the sky higher up, 0–255. */
  haze: RGB;
  middle: RGB;
  top: RGB;
  /** How much of the daylight is left, for clouds and the game-like style. */
  day: number;
}

/** Sun elevation, then the values of `Light` in order. Between the rows everything is blended. */
const TABLE: [number, RGB, RGB, RGB, RGB, RGB, number][] = [
  [-14, [0.24, 0.27, 0.4], [0, 0, 0], [44, 54, 80], [22, 32, 58], [10, 16, 34], 0.16],
  [-6, [0.33, 0.35, 0.49], [0, 0, 0], [94, 98, 124], [46, 64, 104], [22, 36, 72], 0.28],
  [-1, [0.52, 0.52, 0.64], [0, 0, 0], [206, 164, 142], [118, 132, 168], [50, 74, 122], 0.58],
  [2, [0.72, 0.69, 0.76], [1.15, 0.62, 0.32], [228, 188, 154], [128, 150, 188], [54, 84, 138], 0.76],
  [8, [0.9, 0.89, 0.93], [1.3, 0.98, 0.68], [212, 206, 200], [122, 156, 200], [52, 92, 156], 0.93],
  [20, [1, 1, 1], [1.08, 1, 0.9], [188, 207, 226], [115, 158, 209], [51, 97, 168], 1],
  [32, [1, 1, 1], [1, 1, 1], [186, 207, 227], [115, 158, 209], [51, 97, 168], 1],
];

export function lightAt(el: number): Light {
  let i = 1;
  while (i < TABLE.length - 1 && TABLE[i][0] < el) i++;
  const [a, b] = [TABLE[i - 1], TABLE[i]];
  const f = Math.min(1, Math.max(0, (el - a[0]) / (b[0] - a[0])));
  const mix = (k: 1 | 2 | 3 | 4 | 5): RGB => [0, 1, 2].map((c) => a[k][c] + (b[k][c] - a[k][c]) * f) as RGB;
  return { sky: mix(1), sun: mix(2), haze: mix(3), middle: mix(4), top: mix(5), day: a[6] + (b[6] - a[6]) * f };
}
