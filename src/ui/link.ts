/** A view as a link: #lat,lon,height,direction,pitch,field-of-view[,style[,layers]] */
import type { LatLon } from '../geo/projection';
import type { Style } from '../render/panorama';
import type { Look } from '../view/PanoView';
import { LAYERS, type Layers } from '../view/overlay';

export interface View {
  at: LatLon;
  eyeHeight: number;
  look: Look;
  style: Style;
  layers: Layers;
  /** Opened from the map, so the app picks the first direction. */
  fresh?: boolean;
}

export const DEFAULT_LOOK: Look = { az: 0, el: -7, fov: 75 };

const STYLES: Record<Style, string> = { natural: 'natur', digital: 'digital', map: 'kart' };
const KEYS = Object.keys(LAYERS) as (keyof Layers)[];

const STORE = 'visning';
type Saved = Pick<View, 'style' | 'layers'>;

/** The graphics and layers used last, so they only have to be chosen once. */
export function savedView(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Partial<Saved>;
    const layers = { ...LAYERS };
    for (const k of KEYS) if (typeof s.layers?.[k] === 'boolean') layers[k] = s.layers[k];
    return { style: s.style && s.style in STYLES ? s.style : 'natural', layers };
  } catch {
    return { style: 'natural', layers: LAYERS };
  }
}

export function saveView(style: Style, layers: Layers): void {
  try {
    localStorage.setItem(STORE, JSON.stringify({ style, layers }));
  } catch {
    // Private browsing: the choice simply is not remembered.
  }
}

export function toHash(v: View): string {
  const n = [v.at.lat.toFixed(5), v.at.lon.toFixed(5), v.eyeHeight, v.look.az.toFixed(1), v.look.el.toFixed(1), v.look.fov.toFixed(0)];
  const bits = KEYS.reduce((b, k, i) => b | (v.layers[k] ? 1 << i : 0), 0);
  return `#${n.join(',')},${STYLES[v.style]},${bits}`;
}

export function fromHash(hash: string): View | null {
  const parts = hash.replace(/^#/, '').split(',');
  const [lat, lon, h = 1.7, az = 0, el = -7, fov = 75] = parts.slice(0, 6).map(Number);
  if (parts.length < 2 || ![lat, lon, h, az, el, fov].every(Number.isFinite)) return null;
  if (lat < 57 || lat > 72 || lon < 3 || lon > 33) return null;
  const style = (Object.keys(STYLES) as Style[]).find((k) => STYLES[k] === parts[6]) ?? 'natural';
  const bits = /^\d+$/.test(parts[7] ?? '') ? Number(parts[7]) : null;
  const layers = bits === null ? LAYERS : (Object.fromEntries(KEYS.map((k, i) => [k, !!(bits & (1 << i))])) as unknown as Layers);
  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  return {
    at: { lat, lon },
    eyeHeight: clamp(h, 0.5, 1000),
    look: { az: ((az % 360) + 360) % 360, el: clamp(el, -89, 89), fov: clamp(fov, 12, 100) },
    style,
    layers,
  };
}
